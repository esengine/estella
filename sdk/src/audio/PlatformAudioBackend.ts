// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { AudioMixer } from './AudioMixer';
import type { AudioMixerConfig } from './AudioMixer';

export interface AudioHandle {
    readonly id: number;
    stop(): void;
    pause(): void;
    resume(): void;
    setVolume(volume: number): void;
    setPan(pan: number): void;
    setLoop(loop: boolean): void;
    setPlaybackRate(rate: number): void;
    readonly isPlaying: boolean;
    readonly currentTime: number;
    readonly duration: number;
    onEnd?: () => void;
}

/**
 * `decompress` decodes to PCM at load, `streaming` plays from the compressed file, `auto` lets the length
 * decide (audioStreaming.ts), the same rule on web and native. A backend with one way to play ignores it.
 */
export type AudioLoadType = 'auto' | 'decompress' | 'streaming';

/**
 * What re-encoding did to a clip: `seconds` is its real length, `lead` the encoder silence before it. A backend
 * plays from past the lead and ends or loops at lead + seconds, so a packaged loop stays seamless.
 */
export interface AudioClipTrim { seconds: number; lead: number }

/**
 * The clip's real span in decoded seconds. A decoder that already stripped the lead is recognised by the
 * decoded length, so the lead is not taken off twice.
 */
export function clipSpan(trim: AudioClipTrim | undefined, decodedSeconds: number): { lead: number; end: number } | null {
    if (!trim) return null;
    const lead = decodedSeconds > trim.seconds + trim.lead * 0.5 ? trim.lead : 0;
    return { lead, end: Math.min(decodedSeconds, lead + trim.seconds) };
}

export interface AudioLoadOptions {
    loadType?: AudioLoadType;
    trim?: AudioClipTrim;
}

export interface AudioBufferHandle {
    readonly id: number;
    readonly duration: number;
    /**
     * Played from the compressed file. `bytes` is then what the backend still keeps (nothing on web, the file
     * on native).
     */
    readonly streamed?: boolean;
    /** The PCM a streamed clip did not take, estimated from its length. */
    readonly savedBytes?: number;
    /** Resident size for the residency budget; 0 or undefined is untracked and never counts against it. */
    readonly bytes?: number;
}

export interface PlayConfig {
    volume?: number;
    pan?: number;
    loop?: boolean;
    playbackRate?: number;
    bus?: string;
    priority?: number;
    startOffset?: number;
    /**
     * With `loop`: seconds the clip comes back to at its end, for a piece with an introduction. Sample-exact
     * where decoded; a streamed clip (long clip on web, mini-game) is sent back when it ends, with an audible gap.
     */
    loopStart?: number;
    /**
     * Voices played with the same token (any object) begin on the same sample, as music layers need. A backend
     * with one player per clip (mini-game, streamed clip) starts them one after another instead.
     */
    together?: object;
}

export interface AudioBackendInitOptions {
    initialPoolSize?: number;
    mixerConfig?: AudioMixerConfig;
}

/**
 * `bytes` decodes a buffer the caller fetched; `url` hands the host a source it fetches itself (a mini-game).
 * A `url` backend must get a resolved source, never a cache key.
 */
export type AudioDelivery = 'bytes' | 'url';

export interface PlatformAudioBackend {
    readonly name: string;
    readonly mixer: AudioMixer | null;
    readonly isReady: boolean;
    readonly delivery: AudioDelivery;
    initialize(options?: AudioBackendInitOptions): Promise<void>;
    ensureResumed(): Promise<void>;
    /** @param src a resolved source the host can fetch, never a cache key. */
    loadBuffer(src: string, options?: AudioLoadOptions): Promise<AudioBufferHandle>;
    /** Load caller-owned bytes. A backend may use the resolved source and settings to reuse a buffer. */
    loadBufferFromData(src: string, data: ArrayBuffer, options?: AudioLoadOptions): Promise<AudioBufferHandle>;
    unloadBuffer(handle: AudioBufferHandle): void;
    /** Forget all cached load modes and trims for this resolved file. Existing handles remain valid until unloaded. */
    invalidateSource?(src: string): void;
    play(buffer: AudioBufferHandle, config: PlayConfig): AudioHandle;
    suspend(): void;
    resume(): void;
    dispose(): void;
    /** Master output magnitudes, 0-255 per bin, low to high. Absent without analysis; callers treat that as silence. */
    getFrequencyData?(out: Uint8Array): boolean;
}
