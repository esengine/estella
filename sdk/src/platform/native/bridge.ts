// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    bridge.ts
 * @brief   The contract a native host (embedded Dawn + JS engine, not a WebView) injects.
 *
 * WASM instantiation is not on the bridge (the host JS engine provides `WebAssembly`),
 * nor is the GPU surface (it reaches C++ as a device handle).
 *
 * @beta   Pre-1.0: the native host is unshipped; this contract will change as the
 *         shell (boot spike → full host) lands. Public via the `esengine/native` entry.
 */

import type {
    GamepadSnapshot, ImageLoadResult, PlatformGlyph, PlatformGlyphRequest, PlatformRequestOptions,
} from '../types';

/** Provide `text` or `arrayBuffer` (matching the responseType); the adapter derives the other. */
export interface NativeFetchResult {
    ok: boolean;
    status: number;
    statusText?: string;
    headers?: Record<string, string>;
    arrayBuffer?: ArrayBuffer;
    text?: string;
}

/**
 * The engine's input sink; the shell pushes events. Touch coordinates are logical px,
 * origin top-left. The adapter synthesizes the primary pointer from the first active
 * touch, as the web and mini-game adapters do.
 */
export interface NativeInputListener {
    onTouchStart(id: number, x: number, y: number): void;
    onTouchMove(id: number, x: number, y: number): void;
    onTouchEnd(id: number, x?: number, y?: number): void;
    onTouchCancel(id: number): void;
    /** A mouse or pen is the pointer itself and has a button (DOM order: 0 left,
     *  1 middle, 2 right); a touch only synthesizes one. */
    onPointerDown(button: number, x: number, y: number): void;
    /** Relative motion when the host supplies it, in the same pixel units as position. */
    onPointerMove(x: number, y: number, dx?: number, dy?: number): void;
    onPointerUp(button: number, x?: number, y?: number): void;
    /** Delta in pixels, positive-down; position in surface pixels. */
    onWheel(deltaX: number, deltaY: number, x?: number, y?: number): void;
    /** The DOM `KeyboardEvent.code` (physical key), which the SDK's input maps use. */
    onKeyDown(code: string): void;
    onKeyUp(code: string): void;
}

/**
 * The store's half of achievements on the desktop host. `init` is separate because
 * the app id lives in game.config.json, which the SDK reads; the host has no JSON parser.
 */
export interface NativeSteamBridge {
    init(appId: number): boolean;
    available(): boolean;
    /** The id is a string because 64 bits do not survive a double. */
    identity(): { id: string; name: string };
    unlock(id: string): boolean;
    unlocked(id: string): boolean;
    setStat(name: string, value: number): boolean;
    getStat(name: string): number;
    store(): boolean;
    reset(): boolean;
    /** One subscriber: the host pushes to one entry point and the services layer fans out. */
    onOverlay(listener: (covered: boolean) => void): void;
}

/** `state` carries the surface's whole value and selection (it owns them while focused);
 *  `composing` is absent on a host that cannot tell whether a preedit is in flight. */
export type NativeTextEditorPush =
    | {
        kind: 'state';
        value: string;
        selectionStart: number;
        selectionEnd: number;
        composing?: boolean;
    }
    | { kind: 'submit' }
    | { kind: 'cancel' };

/**
 * The OS soft keyboard and its IME. `focus` opens it on the field's value, `write`
 * pushes an edit the app made, and everything the user does comes back through
 * `subscribe`.
 */
export interface NativeTextEditorBridge {
    focus(
        value: string, selectionStart: number, selectionEnd: number,
        multiline: boolean, maxLength: number, password: boolean,
    ): void;
    blur(): void;
    write(value: string, selectionStart: number, selectionEnd: number): void;
    subscribe(handler: (push: NativeTextEditorPush) => void): () => void;
}

/**
 * The host's native audio engine. It owns decode, mixing and output; nothing
 * per-sample runs in JS, which the no-JIT budget forbids. A `bufferId` names a
 * loaded clip, a `voiceId` one playing instance; failures return null / -1.
 */
export interface NativeAudioBridge {
    /** `bins` byte magnitudes (0..Nyquist), or null with no analyser or nothing played. */
    spectrum?(bins: number): ArrayBuffer | null;
    /**
     * Decode compressed bytes to PCM now, or with `stream` keep the file and decode per
     * voice. `duration` is 0 when a streamed file does not say; `bytes` is what stays
     * resident. `streamed` is unset when the host decoded anyway. Null on decode failure.
     */
    load(bytes: ArrayBuffer, stream?: boolean): { id: number; duration: number; bytes: number; streamed?: boolean } | null;
    unload(bufferId: number): void;
    /**
     * Returns -1 for an unknown buffer. `loopStart` is where a loop returns to (older
     * hosts loop from 0). `start`/`end` trim the encoder's silence (end 0 = natural end).
     * `at` is a {@link time} moment (0 = now); voices given the same one start on one sample.
     */
    play(bufferId: number, volume: number, pan: number, loop: boolean, rate: number, loopStart?: number, start?: number, end?: number, at?: number): number;
    /** Seconds. Absent on older hosts, where voices begin as they are asked for. */
    time?(): number;
    stop(voiceId: number): void;
    pause(voiceId: number): void;
    resume(voiceId: number): void;
    setVolume(voiceId: number, volume: number): void;
    setPan(voiceId: number, pan: number): void;
    setLoop(voiceId: number, loop: boolean): void;
    setRate(voiceId: number, rate: number): void;
    /** Null once the voice has ended or was never known. */
    voiceState(voiceId: number): { playing: boolean; currentTime: number } | null;
    /** The app going to background and back. */
    suspendAll(): void;
    resumeAll(): void;
    /** A voice ended on its own. Returns an unsubscribe. */
    onEnded(callback: (voiceId: number) => void): () => void;
}

/** Text both ways: the host carries a method name and JSON without interpreting them. */
export interface NativeChannelBridge {
    has(method: string): boolean;
    /** Rejects when nothing answers, or with the native side's reason. */
    call(method: string, args: string): Promise<string>;
    /** Events native code raises on its own. Returns an unsubscribe. */
    subscribe(handler: (name: string, payload: string) => void): () => void;
}

/**
 * The host functions the native shell injects. Async where the call crosses to the
 * OS, sync where the native API is. Textures come from {@link NativeBridge.loadImagePixels}
 * (no offscreen canvas on native).
 */
export interface NativeBridge {
    device?(): import('../../device/types').DeviceBackend;
    /** A packaged project-relative path, or an absolute http(s) URL. */
    readFile(path: string): Promise<ArrayBuffer>;
    fileExists(path: string): Promise<boolean>;
    fetch(url: string, options?: PlatformRequestOptions): Promise<NativeFetchResult>;

    /** Top-first RGBA. A bridge that decodes at maxEdge reports the original dimensions. */
    loadImagePixels(path: string, maxEdge?: number): Promise<ImageLoadResult>;

    /** Absent on hosts built before the channel; the SDK then reports no native code. */
    channel?: NativeChannelBridge;

    /** Synchronous, because the glyph atlas fills cells during the frame that needs
     *  them. Absent until the host binds its font stack; `Text` then draws nothing. */
    rasterizeGlyph?(request: PlatformGlyphRequest): PlatformGlyph | null;

    /** NSUserDefaults / SharedPreferences, sync. `storageKeys()` lets the adapter
     *  implement `clearStorage(prefix)`. */
    getStorageItem(key: string): string | null;
    setStorageItem(key: string, value: string): void;
    removeStorageItem(key: string): void;
    storageKeys(): string[];

    /** Hot-update offline store. Absent: hot-updated assets refetch from the CDN. */
    readCacheFile?(key: string): Promise<ArrayBuffer | null>;
    writeCacheFile?(key: string, bytes: ArrayBuffer): Promise<void>;

    registerInput(listener: NativeInputListener): () => void;

    /** Polled like navigator.getGamepads(): a pad has a state, not events. */
    pollGamepads?(): GamepadSnapshot[];

    /** Design pixels. Absent where the app is given a screen (a phone). */
    setWindowSize?(width: number, height: number): void;

    /** Desktop only; present but unavailable when no client is running. */
    steam?: NativeSteamBridge;

    devicePixelRatio(): number;
    /** Surface pixels. Optional for older native hosts. */
    safeAreaInsets?(): { top: number; bottom: number; left: number; right: number };
    /** Falls back to `performance.now()`, then `Date.now()`, whose whole milliseconds
     *  read sub-millisecond spans as 0. */
    now?(): number;
    /** As the OS spells it ('zh-Hans-CN', 'zh_CN'); the adapter reduces it to
     *  language-region. Absent or empty falls back to 'en'. */
    language?(): string;

    /** Absent: the silent Null backend. */
    audio?: NativeAudioBridge;

    deviceName?(): string;

    isHandheld?(): boolean;

    /** Absent: `createSocket` is unavailable. */
    socket?: NativeSocketBridge;

    /** Absent: fields render but cannot be typed into. */
    textEditor?: NativeTextEditorBridge;

    /** Native has no DOM visibility, so the shell pushes these; the Lifecycle plugin
     *  pauses on hide. Absent: the app is always visible. */
    onShow?(callback: () => void): () => void;
    onHide?(callback: () => void): () => void;

    /** iOS didReceiveMemoryWarning / Android onLowMemory. */
    onMemoryWarning?(callback: () => void): () => void;

    /** QuickJS has no `window.onerror`, so the shell's exception callback pushes these;
     *  diagnostics records them as `unhandled`. */
    onUnhandledError?(callback: (error: unknown) => void): () => void;

    /** WebGPU `device.lost`, or an Android surface torn down. The surface belongs to the
     *  host binary, so only the shell can report it; nothing recovers from it yet. */
    onContextLost?(callback: () => void): () => void;
}

/** `close` is always the last event. */
export interface NativeSocketEvent {
    type: 'open' | 'message' | 'error' | 'close';
    data?: string | ArrayBuffer;
    code?: number;
    reason?: string;
}

export interface NativeSocketBridge {
    open(url: string, onEvent: (event: NativeSocketEvent) => void): {
        send(data: string | ArrayBuffer): boolean;
        close(code?: number, reason?: string): void;
    };
}
