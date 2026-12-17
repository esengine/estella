// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    api.ts
 * @brief   Normalized mini-game host surface + per-vendor profile descriptor.
 *
 * Mini-game vendors expose near-identical globals; this models the subset the engine
 * uses, and each vendor's global is bound with one cast in its `profile.ts`.
 */

import type { MiniGameDeviceHost } from '../../device/minigame';
import type { PlatformAudioBackend } from '../../audio/PlatformAudioBackend';
import type { PlatformVideoBackend, VideoBackendContext } from '../../video/PlatformVideoBackend';
import type {
    PlatformPaymentRequest, PlatformSocket, PlatformSocketOptions, WasmInstantiateResult,
} from '../types';

// =============================================================================
// Normalized host primitives
// =============================================================================

export interface MiniGameCanvas {
    width: number;
    height: number;
    getContext(type: string, attributes?: unknown): unknown;
}

export interface MiniGameImage {
    width: number;
    height: number;
    src: string;
    onload: (() => void) | null;
    onerror: ((err: unknown) => void) | null;
}

export interface MiniGameFileSystemManager {
    readdir?(opts: { dirPath: string; success?: (res: { files: string[] }) => void; fail?: (err: { errMsg: string }) => void }): void;
    stat?(opts: { path: string; recursive?: boolean; success?: (res: { stats: { size: number; lastAccessedTime: number; isFile(): boolean } }) => void; fail?: (err: { errMsg: string }) => void }): void;
    unlink?(opts: { filePath: string; success?: () => void; fail?: (err: { errMsg: string }) => void }): void;
    rename?(opts: { oldPath: string; newPath: string; success?: () => void; fail?: (err: { errMsg: string }) => void }): void;
    readFileSync(path: string, encoding?: string): ArrayBuffer | string;
    readFile(opts: {
        filePath: string;
        encoding?: string;
        success?: (res: { data: ArrayBuffer | string }) => void;
        fail?: (err: { errMsg: string }) => void;
    }): void;
    access(opts: { path: string; success?: () => void; fail?: (err: { errMsg: string }) => void }): void;
    accessSync(path: string): void;
    writeFile(opts: {
        filePath: string;
        data: string | ArrayBuffer;
        encoding?: string;
        success?: () => void;
        fail?: (err: { errMsg: string }) => void;
    }): void;
}

export interface MiniGameRequestOptions {
    url: string;
    method?: string;
    data?: string | ArrayBuffer;
    header?: Record<string, string>;
    responseType?: 'text' | 'arraybuffer';
    timeout?: number;
    success?: (res: { statusCode: number; header?: Record<string, string>; data: string | ArrayBuffer }) => void;
    fail?: (err: { errMsg: string }) => void;
}

export interface MiniGameSystemInfo {
    pixelRatio?: number;
    language?: string;
    windowWidth?: number;
    windowHeight?: number;
    /** `ios`, `android`, `devtools`, …; in-game purchase is permitted on some only. */
    platform?: string;
    model?: string;
    memorySize?: number | string;
}

export interface MiniGameTouch {
    identifier: number;
    clientX: number;
    clientY: number;
}
export interface MiniGameTouchEvent {
    changedTouches: MiniGameTouch[];
}
export interface MiniGameKeyEvent {
    code: string;
}
export interface MiniGameStorageInfo {
    keys: string[];
}

/** Every host's `createInnerAudioContext()` has this shape, so audio is a family capability. */
export interface MiniGameInnerAudioContext {
    src: string;
    loop: boolean;
    volume: number;
    playbackRate: number;
    startTime: number;
    obeyMuteSwitch: boolean;
    readonly paused: boolean;
    readonly currentTime: number;
    readonly duration: number;
    play(): void;
    pause(): void;
    stop(): void;
    destroy(): void;
    onEnded(cb: () => void): void;
    // The narrow `{ errMsg }` keeps a vendor's richer callback assignable.
    onError(cb: (res: { errMsg: string }) => void): void;
}

/**
 * Identical across hosts, so ads are a family capability. Older runtimes omit the
 * `onClose` record entirely; callers must treat that as completed.
 */
export interface MiniGameRewardedVideoAd {
    load(): Promise<void>;
    show(): Promise<void>;
    onLoad(cb: () => void): void;
    offLoad(cb: () => void): void;
    onError(cb: (err: { errMsg: string; errCode?: number }) => void): void;
    offError(cb: (err: { errMsg: string; errCode?: number }) => void): void;
    onClose(cb: (res?: { isEnded: boolean }) => void): void;
    offClose(cb: (res?: { isEnded: boolean }) => void): void;
}

/** Unlike rewarded ads (singletons), interstitials are destroyable. */
export interface MiniGameInterstitialAd {
    load(): Promise<void>;
    show(): Promise<void>;
    destroy(): void;
    onLoad(cb: () => void): void;
    offLoad(cb: () => void): void;
    onError(cb: (err: { errMsg: string; errCode?: number }) => void): void;
    offError(cb: (err: { errMsg: string; errCode?: number }) => void): void;
    onClose(cb: () => void): void;
    offClose(cb: () => void): void;
}

/** WeChat's GameRecorder. Outcomes arrive as events; `stop` carries `{ duration }`
 *  in ms and no file, because WeChat keeps the video. */
export interface MiniGameWxRecorder {
    start(opts: { duration?: number }): void;
    pause(): Promise<unknown>;
    resume(): Promise<unknown>;
    stop(): Promise<unknown>;
    abort(): Promise<unknown>;
    isFrameSupported?(): boolean;
    /** Kuaishou's share for the last recording; the callback gets an error only on failure. */
    publishVideo?(opts: { query?: string; callback?: (error?: unknown) => void }): void;
    on(event: 'start' | 'stop' | 'pause' | 'resume' | 'abort' | 'error', cb: (res?: unknown) => void): void;
    off(event: 'start' | 'stop' | 'pause' | 'resume' | 'abort' | 'error', cb: (res?: unknown) => void): void;
}

/** Douyin's GameRecorderManager. Calls are synchronous; `onStop` hands over the temp file. */
export interface MiniGameTtRecorder {
    start(opts: { duration?: number }): void;
    pause(): void;
    resume(): void;
    stop(): void;
    recordClip(opts: {
        timeRange: [number, number];
        success?: (res: { index: number }) => void;
        fail?: (err: { errMsg?: string }) => void;
    }): void;
    clipVideo(opts: {
        path: string;
        success?: (res: { videoPath: string }) => void;
        fail?: (err: { errMsg?: string }) => void;
    }): void;
    onStart(cb: () => void): void;
    onPause(cb: () => void): void;
    onResume(cb: () => void): void;
    onStop(cb: (res: { videoPath: string }) => void): void;
    onError(cb: (res: { errMsg?: string }) => void): void;
    /** Base library 1.6.1+. */
    onInterruptionBegin?(cb: () => void): void;
    onInterruptionEnd?(cb: () => void): void;
}

export interface MiniGameShareOptions {
    title?: string;
    imageUrl?: string;
    query?: string;
}

/**
 * The open data context seen from the main domain: a second JS runtime without
 * WebGL or wasm, and the only place friends can be read. It draws on `canvas`,
 * which the main domain samples; no host offers a channel back.
 */
export interface MiniGameOpenDataContext {
    postMessage(message: Record<string, unknown>): void;
    readonly canvas: MiniGameCanvas;
}

/** Writable only by the player themselves. */
export interface MiniGameKVData {
    key: string;
    value: string;
}

export interface MiniGameSocketTask {
    send(opts: { data: string | ArrayBuffer }): void;
    close(opts: { code?: number; reason?: string }): void;
    onOpen(cb: (res?: unknown) => void): void;
    onMessage(cb: (res: { data: string | ArrayBuffer }) => void): void;
    onClose(cb: (res: { code: number; reason: string }) => void): void;
    onError(cb: (err: unknown) => void): void;
}

// =============================================================================
// The normalized mini-game global
// =============================================================================

/** Optional members are capabilities a vendor may lack; the adapter probes them at use time. */
export interface MiniGameGlobal extends MiniGameDeviceHost {
    /** The writable directory a game may keep files in. */
    env?: { USER_DATA_PATH?: string };
    createCanvas(): MiniGameCanvas;
    createImage(): MiniGameImage;
    getFileSystemManager(): MiniGameFileSystemManager;
    request(opts: MiniGameRequestOptions): void;
    createInnerAudioContext(): MiniGameInnerAudioContext;
    connectSocket(opts: { url: string; protocols?: string[] }): MiniGameSocketTask;
    getSystemInfoSync(): MiniGameSystemInfo;
    getDeviceInfo?(): MiniGameSystemInfo;

    onTouchStart(cb: (res: MiniGameTouchEvent) => void): void;
    onTouchMove(cb: (res: MiniGameTouchEvent) => void): void;
    onTouchEnd(cb: (res: MiniGameTouchEvent) => void): void;
    offTouchStart(cb: (res: MiniGameTouchEvent) => void): void;
    offTouchMove(cb: (res: MiniGameTouchEvent) => void): void;
    offTouchEnd(cb: (res: MiniGameTouchEvent) => void): void;
    onTouchCancel?(cb: (res: MiniGameTouchEvent) => void): void;
    offTouchCancel?(cb: (res: MiniGameTouchEvent) => void): void;

    onKeyDown?(cb: (res: MiniGameKeyEvent) => void): void;
    onKeyUp?(cb: (res: MiniGameKeyEvent) => void): void;
    offKeyDown?(cb: (res: MiniGameKeyEvent) => void): void;
    offKeyUp?(cb: (res: MiniGameKeyEvent) => void): void;

    // The only progress surface a mini-game has: the display canvas is already the
    // GL surface, so no 2D overlay can be drawn on it.
    showLoading?(opts: { title: string; mask?: boolean }): void;
    hideLoading?(): void;

    loadSubpackage?(opts: {
        name: string;
        success?: () => void;
        fail?: (err: unknown) => void;
        complete?: () => void;
    }): void;
    onMemoryWarning?(cb: () => void): void;
    offMemoryWarning?(cb: () => void): void;

    /** WeChat reports the script error as a string; unhandled rejections arrive
     *  separately, and only on newer bases. */
    onError?(cb: (error: string | { message?: string; stack?: string }) => void): void;
    offError?(cb: (error: string | { message?: string; stack?: string }) => void): void;
    onUnhandledRejection?(cb: (res: { reason?: unknown }) => void): void;
    offUnhandledRejection?(cb: (res: { reason?: unknown }) => void): void;

    onShow?(cb: () => void): void;
    onHide?(cb: () => void): void;
    offShow?(cb: () => void): void;
    offHide?(cb: () => void): void;
    /** The size it carries is authoritative: `getSystemInfoSync` beside it can
     *  still answer with the old one. */
    onWindowResize?(cb: (res: { windowWidth: number; windowHeight: number }) => void): void;

    createRewardedVideoAd?(opts: { adUnitId: string }): MiniGameRewardedVideoAd;
    createInterstitialAd?(opts: { adUnitId: string }): MiniGameInterstitialAd;
    shareAppMessage?(opts: MiniGameShareOptions & {
        channel?: 'video';
        desc?: string;
        extra?: { videoPath: string };
        success?: () => void;
        fail?: (err: { errMsg?: string }) => void;
    }): void;
    /** The host's own share menu calls `cb` at share time, not at registration. */
    onShareAppMessage?(cb: () => MiniGameShareOptions): void;

    /** WeChat's recorder (base 2.8.0), a singleton. Kuaishou copies the shape. */
    getGameRecorder?(): MiniGameWxRecorder;
    /** Shares WeChat's last recording; must run inside a tap (base 2.26.1). */
    operateGameRecorderVideo?(opts: {
        title?: string;
        desc?: string;
        query?: string;
        timeRange?: number[][];
        success?: () => void;
        fail?: (err: { errMsg?: string; errCode?: number }) => void;
    }): void;
    /** Douyin's recorder (base 1.6.1), a singleton. */
    getGameRecorderManager?(): MiniGameTtRecorder;

    /** The result is a one-time code the game's own server exchanges. */
    login?(opts: {
        success?: (res: { code: string }) => void;
        fail?: (err: unknown) => void;
        timeout?: number;
    }): void;
    /** Answers by which callback it calls, not by a value. */
    checkSession?(opts: { success?: () => void; fail?: (err: unknown) => void }): void;

    /** Present on every device; whether it may be called is a platform rule
     *  (see `MiniGamePlatformAdapter.canPay`). */
    requestMidasPayment?(opts: {
        mode: string;
        offerId: string;
        buyQuantity: number;
        zoneId?: string;
        currencyType?: string;
        platform?: string;
        env?: number;
        success?: () => void;
        fail?: (err: { errMsg?: string; errCode?: number }) => void;
    }): void;

    /** Absent without friend data, or when the package declares no context directory. */
    getOpenDataContext?(): MiniGameOpenDataContext;
    /** Only this player's rows; reading anyone's belongs to the open data context alone. */
    setUserCloudStorage?(opts: {
        KVDataList: MiniGameKVData[];
        success?: () => void;
        fail?: (err: unknown) => void;
        complete?: () => void;
    }): void;

    getStorageSync(key: string): unknown;
    setStorageSync(key: string, value: string): void;
    removeStorageSync(key: string): void;
    getStorageInfoSync(): MiniGameStorageInfo;
}

// =============================================================================
// Per-vendor profile
// =============================================================================

/** Open, so a game can describe a host the engine does not know. Identity only:
 *  nothing in the SDK branches on it. */
export type MiniGameVendor = 'wechat' | 'douyin' | 'kuaishou' | 'bilibili' | 'quickgame' | 'alipay' | 'huawei' | 'openpaas' | (string & {});

/**
 * A vendor described as data. The family adapter takes nearly every capability from
 * `global`; the optional overrides are only for where a vendor truly differs.
 */
export interface MiniGameProfile {
    readonly id: MiniGameVendor;
    /** Woven into filesystem error guidance ("WeChat" / "抖音"). */
    readonly hostLabel: string;
    readonly global: MiniGameGlobal;

    /** For hosts without standard `WebAssembly.instantiate` (WeChat's WXWebAssembly
     *  takes a package path). Omit or answer undefined and the family reads the file
     *  and instantiates it. */
    instantiateWasm?(pathOrBuffer: string | ArrayBuffer, imports: WebAssembly.Imports): Promise<WasmInstantiateResult> | undefined;

    /** Omit for the family backend over `global.createInnerAudioContext()`. */
    createAudioBackend?(): PlatformAudioBackend;
    /** Omit for the engine's own wasm video decoder. */
    createVideoBackend?(ctx: VideoBackendContext): PlatformVideoBackend;
    /** Omit for the family socket over `global.connectSocket()`. */
    createSocket?(options: PlatformSocketOptions): PlatformSocket;

    /** For vendors whose purchase call is not WeChat's `requestMidasPayment`, whose
     *  rules (Android only, Midas fields) would wrongly refuse other hosts. */
    pay?: {
        can(): boolean;
        request(request: PlatformPaymentRequest): Promise<void>;
    };

    /** Window size and touches arrive in physical pixels (vivo: 2340 wide at pixelRatio
     *  2.75); multiplying by pixelRatio again oversizes the screen and misplaces taps. */
    windowInPhysicalPixels?: boolean;

    /** For a vendor that shares another's recorder shape but not its limits. */
    recordingLimits?: { readonly minSeconds: number; readonly maxSeconds: number };
}
