// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    types.ts
 * @brief   Platform adapter interface definitions.
 */

import type { AchievementProvider } from '../services/achievements';
import type { DeviceQualityInfo } from '../render/quality';

// =============================================================================
// Response Types
// =============================================================================

export interface PlatformResponse {
    ok: boolean;
    status: number;
    statusText: string;
    headers: Record<string, string>;
    json<T = unknown>(): Promise<T>;
    text(): Promise<string>;
    arrayBuffer(): Promise<ArrayBuffer>;
}

// =============================================================================
// Request Types
// =============================================================================

export interface PlatformRequestOptions {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD' | 'OPTIONS';
    headers?: Record<string, string>;
    body?: string | ArrayBuffer;
    responseType?: 'text' | 'arraybuffer' | 'json';
    timeout?: number;
}

// =============================================================================
// WASM Types
// =============================================================================

export interface WasmInstantiateResult {
    instance: WebAssembly.Instance;
    /** Some file-based mini-game loaders (OpenPaaS on iOS) return only an instance. */
    module?: WebAssembly.Module;
}

// =============================================================================
// Input Event Types
// =============================================================================

export interface InputEventCallbacks {
    /** Return true to cancel the host default (e.g. browser Tab traversal). */
    onKeyDown(code: string): boolean | void;
    onKeyUp(code: string): void;
    /** `dx`/`dy` are the movement since the last event; a locked pointer reports only these. */
    onPointerMove(x: number, y: number, dx?: number, dy?: number): void;
    onPointerDown(button: number, x: number, y: number): void;
    onPointerUp(button: number, x?: number, y?: number): void;
    /** End a held pointer button without a release or click. */
    onPointerCancel?(button: number): void;
    onWheel(deltaX: number, deltaY: number, x?: number, y?: number): void;
    onTouchStart?(id: number, x: number, y: number): void;
    onTouchMove?(id: number, x: number, y: number): void;
    onTouchEnd?(id: number, x?: number, y?: number): void;
    /** Primary identifies the synthesized mouse without cancelling another finger. */
    onTouchCancel?(id: number, primary?: boolean): void;
    /** Cancel held input and pending edges when the host loses focus or unbinds. */
    onInputCancel?(): void;
}

/**
 * A per-frame snapshot of one gamepad. With `mapping === 'standard'` indices follow
 * the W3C standard gamepad layout. `buttons[i]` is in [0,1], `axes[i]` in [-1,1].
 * Gamepads are polled, so the platform produces these each frame, not via callbacks.
 */
export interface GamepadSnapshot {
    index: number;
    connected: boolean;
    buttons: number[];
    axes: number[];
    mapping: string;
}

// =============================================================================
// Image Types
// =============================================================================

export interface ImageLoadResult {
    width: number;
    height: number;
    pixels: Uint8Array;
    /** Dimensions of the original image when these pixels were decoded at a smaller size. */
    sourceWidth?: number;
    sourceHeight?: number;
}

// =============================================================================
// Sockets
// =============================================================================

export type PlatformSocketReadyState = 'connecting' | 'open' | 'closing' | 'closed';

export interface PlatformSocketOptions {
    url: string;
    protocols?: string | string[];
}

export interface PlatformSocketEvents {
    open: [];
    message: [data: string | ArrayBuffer];
    close: [code: number, reason: string];
    error: [error: unknown];
}

/** The platform-neutral socket: multicast `on` returning an unsubscribe, sends queued until open. */
export interface PlatformSocket {
    /** Every platform socket is a WebSocket, so delivery is ordered and lossless;
     *  that is what lets a socket go straight to replication. */
    readonly delivery: 'reliable-ordered';
    readyState: PlatformSocketReadyState;
    on<K extends keyof PlatformSocketEvents>(
        event: K,
        handler: (...args: PlatformSocketEvents[K]) => void,
    ): () => void;
    connect(): void;
    send(data: string | ArrayBuffer): void;
    close(code?: number, reason?: string): void;
}

// =============================================================================
// Neutral Surfaces (DOM-free)
// =============================================================================
//
// Structural subsets of the DOM canvas and image types: DOM objects fit without casts and a native host can implement
// them. The neutral canvas is 2D-only; the render surface reaches C++ as a GL context or WebGPU device.

export interface PlatformImageData {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
}

/** The subset of `TextMetrics` the glyph rasterizer reads. */
export interface PlatformTextMetrics {
    readonly width: number;
    readonly actualBoundingBoxLeft?: number;
    readonly actualBoundingBoxRight?: number;
    readonly actualBoundingBoxAscent?: number;
    readonly actualBoundingBoxDescent?: number;
}

// =============================================================================
// Text editing
// =============================================================================

/** Selection indices are UTF-16 code units, as every platform's text field counts them. */
export interface TextEditorState {
    value: string;
    selectionStart: number;
    selectionEnd: number;
    /** The caret sits at `selectionStart` (a shift-left / shift-up selection). */
    backward: boolean;
}

export interface TextEditorOptions {
    /** Enter inserts a newline instead of submitting. */
    multiline: boolean;
    /** 0 = unlimited. The plugin enforces it too; a surface that can, should. */
    maxLength: number;
    /** The field draws its own bullets; this tells the keyboard to skip autocorrect. */
    password: boolean;
}

export type TextEditorEvent =
    | { kind: 'change' }
    /** The IME preedit sits in `read().value` while composing. */
    | { kind: 'composition'; composing: boolean }
    /** Enter on a single-line field, or the keyboard's done/go key. */
    | { kind: 'submit' }
    /** Escape, or the keyboard was dismissed without committing. */
    | { kind: 'cancel' }
    /** The surface gave up focus on its own. */
    | { kind: 'blur' };

/**
 * The OS text-editing surface behind an editable field. It owns value and selection
 * while focused (caret motion, native selection, IME preedit), so the field renders
 * what {@link read} answers and pushes its own edits through {@link write}. A host
 * without one renders fields that cannot be typed into.
 */
export interface PlatformTextEditor {
    /** On a device this opens the soft keyboard. */
    focus(state: TextEditorState, options: TextEditorOptions): void;
    blur(): void;
    read(): TextEditorState;
    /** Push a state the app decided: setValue, click-to-caret, maxLength truncation. */
    write(state: TextEditorState): void;
    /** Caret position in CSS input coordinates, so the IME candidate window opens there.
     *  Absent where the IME is a fixed system panel. */
    setCaretAnchor?(left: number, top: number): void;
    subscribe(handler: (event: TextEditorEvent) => void): () => void;
    dispose(): void;
}

export interface PlatformCanvasContextAttributes {
    willReadFrequently?: boolean;
    alpha?: boolean;
}

/**
 * `object` is the only DOM-free supertype of lib.dom's `CanvasImageSource` union, so
 * the real `drawImage` stays assignable while callers pass an `ImageBitmap` or a
 * `PlatformImage` without casts.
 */
export type PlatformImageSource = object;

/** DOM-free supertype of `string | CanvasGradient | CanvasPattern`; callers only assign colors. */
export type PlatformCanvasPaint = string | object;

/**
 * The offscreen 2D context for image decode and glyph rasterization. Every member
 * exists on both `CanvasRenderingContext2D` and `OffscreenCanvasRenderingContext2D`
 * with compatible types, so both are assignable.
 */
export interface PlatformCanvas2DContext {
    drawImage(image: PlatformImageSource, dx: number, dy: number): void;
    drawImage(image: PlatformImageSource, dx: number, dy: number, dw: number, dh: number): void;
    getImageData(sx: number, sy: number, sw: number, sh: number): PlatformImageData;
    clearRect(x: number, y: number, w: number, h: number): void;
    font: string;
    textBaseline: string;
    textAlign: string;
    fillStyle: PlatformCanvasPaint;
    measureText(text: string): PlatformTextMetrics;
    fillText(text: string, x: number, y: number): void;
}

/** `HTMLCanvasElement` and `OffscreenCanvas` are assignable through their `'2d'` overload. */
export interface PlatformCanvas {
    width: number;
    height: number;
    getContext(
        contextId: '2d',
        options?: PlatformCanvasContextAttributes,
    ): PlatformCanvas2DContext | null;
}

/**
 * A glyph to rasterize through the OS text stack. `style` carries bold/italic bits
 * (1 | 2); `sdf` and `padding` pick the same encodings the Canvas2D rasterizer
 * implements, so both backends fill the same atlas.
 */
export interface PlatformGlyphRequest {
    codepoint: number;
    fontFamily: string;
    style: number;
    /** Em size in px. */
    pixelSize: number;
    /** Signed distance field (128 = edge, `padding` px per half byte-range) vs plain coverage. */
    sdf: boolean;
    /** The SDF spread around the ink, in px. */
    padding: number;
}

/**
 * An upload-ready RGBA8 tile (RGB = 255, A = coverage or SDF) plus metrics in
 * `pixelSize` units. Structurally the atlas' `RasterGlyph`, declared here so the
 * platform layer does not depend on ui/text.
 */
export interface PlatformGlyph {
    pixels: Uint8Array;
    width: number;
    height: number;
    advance: number;
    bearingX: number;
    bearingY: number;
}

/**
 * Callers only assign a handler; the parameter is `never` so, by contravariance,
 * the DOM `(ev: Event) => any`, the mini-game `() => void` and the SDK's own
 * handlers are all assignable without naming a DOM type.
 */
export type PlatformImageEventHandler = ((ev: never) => void) | null;

/**
 * A decodable image. `HTMLImageElement` and a mini-game image are both assignable;
 * `crossOrigin` is optional because mini-game images lack it. Native never creates one.
 */
export interface PlatformImage {
    width: number;
    height: number;
    src: string;
    crossOrigin?: string | null;
    onload: PlatformImageEventHandler;
    onerror: PlatformImageEventHandler;
}

// =============================================================================
// Platform Adapter Interface
// =============================================================================

/**
 * A platform's identity. Open so a game can ship an adapter for a host the engine
 * does not know. Capability checks read {@link PlatformAdapter.family}, never the
 * name, so an unknown name is never a degraded platform.
 */
export type PlatformName = 'web' | 'wechat' | 'douyin' | 'node' | 'native' | (string & {});

/**
 * A capability family. Code that means "no DOM, packaged filesystem, subpackages"
 * asks for the family (`isMiniGame()`), so a third-party mini-game host joins by
 * declaring it rather than by being enumerated in the SDK.
 */
export type PlatformFamily = 'minigame';

export interface PlatformAdapter {
    /** Lazy, so unused games bind no sensor/lifecycle listeners. */
    device?(): import('../device/types').DeviceBackend;
    deviceQualityInfo?(): DeviceQualityInfo;
    readonly name: PlatformName;

    /** Absent means the platform stands alone (web, node, native). */
    readonly family?: PlatformFamily;

    fetch(url: string, options?: PlatformRequestOptions): Promise<PlatformResponse>;

    readFile(path: string): Promise<ArrayBuffer>;

    readTextFile(path: string): Promise<string>;

    fileExists(path: string): Promise<boolean>;

    /** Top-first RGBA, optionally limited to a longest edge in texels. Zero requests the original. */
    loadImagePixels(path: string, maxEdge?: number): Promise<ImageLoadResult>;

    instantiateWasm(
        pathOrBuffer: string | ArrayBuffer,
        imports: WebAssembly.Imports
    ): Promise<WasmInstantiateResult>;

    createCanvas(width: number, height: number): PlatformCanvas;

    /**
     * Rasterize one glyph through the OS text stack, for a platform with no 2D canvas
     * (native). Synchronous: the atlas fills cells during the frame that needs them.
     * `null` means the font or glyph is unavailable, treated as a canvas miss.
     */
    rasterizeGlyph?(request: PlatformGlyphRequest): PlatformGlyph | null;

    /**
     * Make a shipped font file usable under `family`. No platform text stack can see
     * files inside the project, so the font asset loader hands each one over. Without
     * it a host has no project fonts and `Text` falls back to `fontFamily`.
     */
    registerFont?(family: string, bytes: ArrayBuffer): Promise<void>;

    /** Absent on hosts (headless, editor edit mode) whose fields render but cannot type. */
    createTextEditor?(canvas?: PlatformCanvas): PlatformTextEditor | null;

    now(): number;

    createImage(): PlatformImage;

    bindInputEvents(callbacks: InputEventCallbacks, target?: unknown): void;

    /** Answerable before the first touch, so on-screen controls need not wait for one.
     *  Absent means no. */
    hasTouch?(): boolean;

    /** With the callbacks from a bind, release only that binding. */
    unbindInputEvents?(owner?: InputEventCallbacks): void;

    /** Absent where there is no gamepad support; the input plugin then skips polling. */
    pollGamepads?(): GamepadSnapshot[];

    /** Null when no store client is running; the service then keeps its local provider. */
    steamAchievements?(appId: number): AchievementProvider | null;

    /** `id` is a string: a 64-bit account id does not survive a double. */
    steamIdentity?(): { id: string; name: string } | null;

    /** Window size in design pixels, for platforms that own a window. Best-effort:
     *  the host clamps to the display and only the first ask counts. */
    setWindowSize?(width: number, height: number): void;

    /** Fires when the store overlay covers the game and when it stops; the game
     *  pauses as for a fullscreen ad. Returns an unsubscribe. */
    onStoreOverlay?(listener: (covered: boolean) => void): () => void;

    /** Absent on hosts with no audio device; the audio system then uses the silent Null backend. */
    createAudioBackend?(): import('../audio/PlatformAudioBackend').PlatformAudioBackend;

    /** The backend choice is a static per-platform matrix, with no runtime fallback
     *  chain. Absent means the silent Null backend. */
    createVideoBackend?(
        ctx: import('../video/PlatformVideoBackend').VideoBackendContext
    ): import('../video/PlatformVideoBackend').PlatformVideoBackend;

    /** Absent on platforms with no subpackage concept; lazy groups then load from their URLs. */
    loadSubpackage?(name: string): Promise<void>;

    /**
     * Persistent content-addressed byte cache behind hot-update. `key` is an immutable
     * `<hash>.<ext>` url, so entries never go stale. Without these a read is a miss and
     * a write is a no-op.
     */
    readCacheFile?(key: string): Promise<ArrayBuffer | null>;
    writeCacheFile?(key: string, bytes: ArrayBuffer): Promise<void>;
    /** Entries are opaque safe names, never arbitrary paths; hosts must exclude application saves. */
    canManageCache?(): boolean;
    hasCacheStorage?(): boolean;
    listCacheFiles?(): Promise<{ name: string; size: number; lastAccess: number }[]>;
    removeCacheFile?(name: string): Promise<void>;

    /** Absent on platforms without networking (playable ads); `createSocket()` then fails loud. */
    createSocket?(options: PlatformSocketOptions): PlatformSocket;

    /** Residency caches subscribe to drop their evictable entries. */
    onMemoryWarning?(callback: () => void): () => void;

    /**
     * Errors nobody caught: a throw in a timer, an unawaited promise, a host callback.
     * The engine's own errors go through the logger. A platform without the signal
     * simply never fires.
     */
    onUnhandledError?(callback: (error: unknown) => void): () => void;

    /**
     * The GPU took the rendering context away. Nothing else reports it: frames just
     * go black. Web listens in the capture phase; native needs the shell to push it.
     * Mini-games cannot answer (their canvas has no listener API), so it stays unset.
     */
    onContextLost?(callback: () => void): () => void;

    /** Each registration returns its own unsubscribe. */
    onAppShow?(callback: () => void): () => void;
    onAppHide?(callback: () => void): () => void;

    /** WeChat reports 'zh_CN'-style tags; `platformLanguage()` normalizes underscores. */
    language?(): string;
    /** What a person would call this device in a list: phone model, or browser and system. */
    deviceName?(): string;
    /** Phone or tablet: small GPU, battery, very dense screen. Absent is no. The level
     *  such a device runs is the project's `quality.handheldMode`. */
    isHandheld?(): boolean;

    /** Absent where there is no ad system; null when this particular host lacks it.
     *  Both mean the services layer substitutes the mock or fails loud. */
    createRewardedAd?(adUnitId: string): PlatformRewardedAd | null;
    createInterstitialAd?(adUnitId: string): PlatformInterstitialAd | null;
    /** The app's own native code (Java or Objective-C beside the engine). Native only;
     *  null when the host binary predates the channel. */
    nativeChannel?(): PlatformNativeChannel | null;
    /** Fire-and-forget: no mini-game host reports whether the player actually shared. */
    share?(options: PlatformShareOptions): void;
    /** The card for the host's own share menu; asked at share time, so it can use live state. */
    onShareRequest?(provide: () => PlatformShareOptions): void;

    /** Record a bound canvas for its App's lifetime, or the host screen with no
     *  arguments. A null canvas is an App with no drawable. */
    screenRecorder?(canvas?: PlatformCanvas | null, lifetime?: AbortSignal): PlatformScreenRecorder | null;

    /** One way: no host offers a channel back from the open data context. */
    openDataPostMessage?(message: Record<string, unknown>): void;
    /** Null when the package declares no open data context. */
    openDataCanvas?(): PlatformCanvas | null;
    /** Resolves with the one-time code, never a session: the exchange needs the app
     *  secret, so it belongs to the game's own server. */
    login?(): Promise<string>;
    /** One family adapter serves every vendor and defines `login` regardless, so a
     *  family answers for the host it wraps; single-platform adapters may omit this. */
    canSignIn?(): boolean;

    /** Whether purchase is permitted here; on WeChat it is Android-only though the API
     *  exists on iPhone, so a game asks before showing a shop. */
    canPay?(): boolean;
    /** Rejects with the host's own reason. */
    requestPayment?(request: PlatformPaymentRequest): Promise<void>;
    checkSession?(): Promise<boolean>;
    /** The writable half of a leaderboard; reading belongs to the open data context.
     *  Returns whether a store existed; the write is fire-and-forget. */
    setCloudKeyValues?(entries: Readonly<Record<string, string>>): boolean;

    devicePixelRatio(): number;

    /** Framebuffer pixels, independent of DPR. */
    safeAreaInsets?(): { top: number; bottom: number; left: number; right: number };

    /** Host audio policy; game volume/resume controls cannot override it. */
    onAudioMute?(handler: (muted: boolean) => void): () => void;

    /** Completion does not certify ranking acceptance. */
    submitScore?(score: number): Promise<void>;

    getStorageItem(key: string): string | null;
    setStorageItem(key: string, value: string): void;
    removeStorageItem(key: string): void;
    clearStorage(prefix: string): void;
    /** Absence implies synchronous storage only. */
    flushStorage?(): Promise<void>;
}

// =============================================================================
// Monetization / share services
// =============================================================================

/** Values cross as JSON. */
export interface PlatformNativeChannel {
    /** Synchronous: asked while a menu decides what to offer. */
    has(method: string): boolean;
    /** Rejects when nothing answers, or with the native side's reason. */
    call(method: string, args?: unknown): Promise<unknown>;
    on(event: string, handler: (data: unknown) => void): () => void;
}

export interface PlatformRewardedAdResult {
    completed: boolean;
}

/**
 * `show()` resolves when the ad closed, never while it covers the game; the
 * services layer wraps the span in pause/resume. Implementations own the host's
 * load/show dance (load on demand, one reload retry on a stale instance).
 */
export interface PlatformRewardedAd {
    preload(): Promise<void>;
    show(): Promise<PlatformRewardedAdResult>;
    destroy(): void;
}

export interface PlatformInterstitialAd {
    preload(): Promise<void>;
    show(): Promise<void>;
    destroy(): void;
}

export interface PlatformPaymentRequest {
    /** From the host's developer console. */
    offerId: string;
    /** Units of the host's in-game currency. */
    quantity: number;
    /** Hosts default to the first zone. */
    zoneId?: string;
    sandbox?: boolean;
}

/** `query` rides the launch options of whoever opens the card. */
export interface PlatformShareOptions {
    title?: string;
    imageUrl?: string;
    query?: string;
}

/** WeChat keeps the video and shares it itself, Douyin hands over a temp file, a
 *  browser hands over the encoded bytes. */
export interface PlatformRecording {
    readonly durationMs: number;
    readonly path?: string;
    /** A debug preview; no host can share it. */
    readonly blob?: Blob;
    /** Ranges in ms from the start, merged and in order. */
    readonly highlights: readonly (readonly [number, number])[];
}

export interface PlatformRecordingShareOptions {
    title?: string;
    desc?: string;
    query?: string;
}

/** Commands resolve when the host confirms them, so a refused start cannot leave a
 *  game showing "recording". */
export interface PlatformScreenRecorder {
    readonly limits: { readonly minSeconds: number; readonly maxSeconds: number };
    readonly canShare: boolean;
    /** `onFailure` hears a failure after the start was accepted; the recording is gone then. */
    start(maxSeconds: number, onFailure: (error: Error) => void): Promise<void>;
    pause(): Promise<void>;
    resume(): Promise<void>;
    stop(): Promise<PlatformRecording>;
    abort(): Promise<void>;
    highlight(beforeSeconds: number, afterSeconds: number): void;
    /** Hosts refuse unless this runs inside the player's tap. */
    share(recording: PlatformRecording, options: PlatformRecordingShareOptions): Promise<void>;
}

// =============================================================================
// Platform Detection
// =============================================================================

/**
 * @deprecated Use {@link PlatformName}. Kept as an alias so existing imports
 * keep compiling; it named a closed set that a third-party host could not join.
 */
export type PlatformType = PlatformName;
