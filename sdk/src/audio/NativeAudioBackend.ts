// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NativeAudioBackend.ts
 * @brief   A PlatformAudioBackend over the native host's audio engine (miniaudio).
 *
 * Decode, mixing and output run natively, so nothing per-sample touches JS; `mixer` is null and per-voice
 * volume / pan / rate / loop are the whole surface. Which clips stream follows audioStreaming.ts, as on web.
 */
import type { AudioMixer } from './AudioMixer';
import type {
    AudioBackendInitOptions, AudioBufferHandle, AudioHandle,
    PlatformAudioBackend, PlayConfig,
} from './PlatformAudioBackend';
import type { NativeAudioBridge } from '../platform/native/bridge';
import type { AudioLoadOptions } from './PlatformAudioBackend';
import { clipSpan } from './PlatformAudioBackend';
import { decodedPcmBytes, shouldStream } from './audioStreaming';
import { platformReadFile } from '../platform/base';
import { scalar } from '../math/scalar';

class NativeAudioHandle implements AudioHandle {
    onEnd?: () => void;
    private done_ = false;

    constructor(
        readonly id: number,
        private readonly audio_: NativeAudioBridge,
        private readonly duration_: number,
        private readonly onDispose_: () => void,
    ) {}

    stop(): void {
        if (this.done_) return;
        this.done_ = true;
        try { this.audio_.stop(this.id); } finally { this.onDispose_(); }
    }

    /** @internal The host reported a natural end. Fires onEnd once; a later stop() is a no-op. */
    handleEnded_(): void {
        if (this.done_) return;
        this.done_ = true;
        this.onDispose_();
        this.onEnd?.();
    }

    pause(): void { if (!this.done_) this.audio_.pause(this.id); }
    resume(): void { if (!this.done_) this.audio_.resume(this.id); }
    setVolume(volume: number): void { if (!this.done_) this.audio_.setVolume(this.id, volume); }
    setPan(pan: number): void { if (!this.done_) this.audio_.setPan(this.id, scalar.clamp(pan, -1, 1)); }
    setLoop(loop: boolean): void { if (!this.done_) this.audio_.setLoop(this.id, loop); }
    setPlaybackRate(rate: number): void { if (!this.done_) this.audio_.setRate(this.id, rate); }

    get isPlaying(): boolean { return !this.done_ && (this.audio_.voiceState(this.id)?.playing ?? false); }
    get currentTime(): number { return this.done_ ? 0 : this.audio_.voiceState(this.id)?.currentTime ?? 0; }
    get duration(): number { return this.duration_; }
}

export class NativeAudioBackend implements PlatformAudioBackend {
    readonly name = 'native';
    readonly delivery = 'bytes' as const;
    readonly mixer: AudioMixer | null = null;
    readonly isReady = true;

    private readonly voices_ = new Map<number, NativeAudioHandle>();
    /** Real span of a re-encoded clip within what the host decoded, by buffer id. */
    private readonly spans_ = new Map<number, { lead: number; end: number }>();
    private readonly together_ = new WeakMap<object, number>();
    /** Reused: a visualizer asks every frame, and a fresh view each time is garbage at 60 Hz. */
    private spectrumView_: Uint8Array | null = null;
    private readonly offEnded_: () => void;

    constructor(private readonly audio_: NativeAudioBridge) {
        this.offEnded_ = audio_.onEnded((voiceId) => {
            this.voices_.get(voiceId)?.handleEnded_();
        });
    }

    // The host starts the engine at boot, and there is no user-gesture gate.
    async initialize(_options?: AudioBackendInitOptions): Promise<void> {}
    async ensureResumed(): Promise<void> {}

    async loadBuffer(url: string, options?: AudioLoadOptions): Promise<AudioBufferHandle> {
        // The ref resolver yields a packaged path here, read through the platform like any asset.
        return this.loadFromBytes_(await platformReadFile(url), options);
    }

    async loadBufferFromData(_url: string, data: ArrayBuffer, options?: AudioLoadOptions): Promise<AudioBufferHandle> {
        return this.loadFromBytes_(data, options);
    }

    private loadFromBytes_(bytes: ArrayBuffer, options?: AudioLoadOptions): AudioBufferHandle {
        const loaded = this.audio_.load(bytes, shouldStream(options?.loadType, bytes));
        if (!loaded) throw new Error('[native] audio decode failed');
        const span = clipSpan(options?.trim, loaded.duration);
        if (span) { this.spans_.set(loaded.id, span); loaded.duration = span.end - span.lead; }
        // What the host did, not what was asked: a file it could not stream was decoded, and its PCM counts.
        if (!loaded.streamed) return { id: loaded.id, duration: loaded.duration, bytes: loaded.bytes };
        return {
            id: loaded.id, duration: loaded.duration, bytes: loaded.bytes, streamed: true,
            savedBytes: Math.max(0, decodedPcmBytes(loaded.duration) - loaded.bytes),
        };
    }

    unloadBuffer(handle: AudioBufferHandle): void {
        this.spans_.delete(handle.id);
        this.audio_.unload(handle.id);
    }

    play(buffer: AudioBufferHandle, config: PlayConfig): AudioHandle {
        const span = this.spans_.get(buffer.id);
        // Voices sharing a `together` token start at one host-clock time 50 ms ahead: the calls arrive one by
        // one, and the device may run between them.
        let at = 0;
        if (config.together && this.audio_.time) {
            at = this.together_.get(config.together) ?? this.audio_.time() + 0.05;
            this.together_.set(config.together, at);
        }
        const voiceId = this.audio_.play(
            buffer.id,
            config.volume ?? 1,
            scalar.clamp(config.pan ?? 0, -1, 1),
            config.loop ?? false,
            config.playbackRate ?? 1,
            // Loop start, clip start and clip end in the decoded data (end 0 is the natural end).
            config.loop && config.loopStart && config.loopStart > 0 ? (span?.lead ?? 0) + config.loopStart : span?.lead ?? 0,
            span?.lead ?? 0,
            span?.end ?? 0,
            at,
        );
        const handle = new NativeAudioHandle(
            voiceId, this.audio_, buffer.duration, () => this.voices_.delete(voiceId),
        );
        this.voices_.set(voiceId, handle);
        return handle;
    }

    /** The host's analyser in getByteFrequencyData's layout, as on web. False when the host has no tap. */
    getFrequencyData(out: Uint8Array): boolean {
        const bytes = this.audio_.spectrum?.(out.length);
        if (!bytes) return false;
        if (!this.spectrumView_ || this.spectrumView_.buffer !== bytes) {
            this.spectrumView_ = new Uint8Array(bytes);
        }
        out.set(this.spectrumView_.subarray(0, out.length));
        return true;
    }

    suspend(): void { this.audio_.suspendAll(); }
    resume(): void { this.audio_.resumeAll(); }

    dispose(): void {
        for (const handle of this.voices_.values()) handle.stop();
        this.voices_.clear();
        this.offEnded_();
    }
}
