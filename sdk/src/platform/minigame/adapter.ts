// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    adapter.ts
 * @brief   The one `PlatformAdapter` every mini-game vendor shares.
 *
 * Adding a vendor means one `MiniGameProfile`, not a parallel adapter.
 */

import type {
    PlatformAdapter,
    PlatformRequestOptions,
    PlatformResponse,
    WasmInstantiateResult,
    InputEventCallbacks,
    ImageLoadResult,
    PlatformCanvas,
    PlatformImage,
    PlatformSocket,
    PlatformSocketOptions,
    PlatformRewardedAd,
    PlatformRewardedAdResult,
    PlatformInterstitialAd,
    PlatformShareOptions,
    PlatformPaymentRequest,
    PlatformScreenRecorder,
} from '../types';
import type { PlatformAudioBackend } from '../../audio/PlatformAudioBackend';
import type { PlatformVideoBackend, VideoBackendContext } from '../../video/PlatformVideoBackend';
import { log } from '../../util/logger';
import { bootSink } from '../../runtime/bootStages';
import type {
    MiniGameGlobal, MiniGameProfile, MiniGameCanvas, MiniGameFileSystemManager, MiniGameTouchEvent,
    MiniGameOpenDataContext,
} from './api';
import { createPrimaryPointer } from '../primaryPointer';
import { InputBinding } from '../listeners';
import { miniGameEvents } from './events';
import { mgReadFile, mgReadFileSync, mgReadTextFileSync, mgFileExistsSync } from './fs';
import { cacheEntryName } from '../cacheEntryName';
import { mgLoadImagePixels } from './image';
import { mgFetch } from './fetch';
import { MiniGameAudioBackend } from '../../audio/MiniGameAudioBackend';
import { MiniGameSocket } from '../../net/MiniGameSocket';
import { WasmVideoBackend } from '../../video/WasmVideoBackend';
import { createMiniGameRecorder } from './recorder';
import { MiniGameDevice } from '../../device/minigame';

export class MiniGamePlatformAdapter implements PlatformAdapter {
    private device_: MiniGameDevice | null = null;
    device(): MiniGameDevice { return this.device_ ??= new MiniGameDevice(this.g_); }
    readonly name: PlatformAdapter['name'];
    readonly family = 'minigame' as const;

    private readonly profile_: MiniGameProfile;
    private readonly g_: MiniGameGlobal;
    private fs_: MiniGameFileSystemManager | null = null;
    private readonly inputBinding_ = new InputBinding();
    private pixelRatio_: number | null = null;
    private openDataCtx_: MiniGameOpenDataContext | null = null;
    private openDataResolved_ = false;
    private recorder_: PlatformScreenRecorder | null | undefined;
    private cacheWriteId_ = 0;
    private readonly subpackageMounts_ = new Map<string, Promise<void>>();

    constructor(profile: MiniGameProfile) {
        this.profile_ = profile;
        this.g_ = profile.global;
        this.name = profile.id;
    }

    /**
     * The host global, for capabilities only a mini-game has (the boot loading indicator).
     *
     * @internal Read-only: the adapter stays the one caller of what it abstracts.
     */
    get host(): MiniGameGlobal {
        return this.g_;
    }

    private fs(): MiniGameFileSystemManager {
        if (!this.fs_) this.fs_ = this.g_.getFileSystemManager();
        return this.fs_;
    }

    async fetch(url: string, options?: PlatformRequestOptions): Promise<PlatformResponse> {
        return mgFetch(this.g_, url, options);
    }

    async readFile(path: string): Promise<ArrayBuffer> {
        return mgReadFileSync(this.fs(), path, this.profile_.hostLabel);
    }

    async readTextFile(path: string): Promise<string> {
        return mgReadTextFileSync(this.fs(), path, this.profile_.hostLabel);
    }

    async fileExists(path: string): Promise<boolean> {
        return mgFileExistsSync(this.fs(), path);
    }

    async readCacheFile(key: string): Promise<ArrayBuffer | null> {
        const dir = this.g_.env?.USER_DATA_PATH;
        if (!dir) return null;
        try {
            return await mgReadFile(this.fs(), `${dir}/${cacheEntryName(key)}`, this.profile_.hostLabel);
        } catch {
            return null;
        }
    }

    async writeCacheFile(key: string, bytes: ArrayBuffer): Promise<void> {
        const dir = this.g_.env?.USER_DATA_PATH;
        if (!dir) throw new Error(`${this.profile_.hostLabel} names no user data directory`);
        const file = `${dir}/${cacheEntryName(key)}`;
        const fs = this.fs();
        const temp = fs.rename ? `${file}.${++this.cacheWriteId_}.tmp` : file;
        await new Promise<void>((resolve, reject) => fs.writeFile({
            filePath: temp, data: bytes,
            success: () => resolve(),
            fail: (err) => reject(new Error(err.errMsg)),
        }));
        if (fs.rename) {
            try {
                await new Promise<void>((resolve, reject) => fs.rename!({ oldPath: temp, newPath: file,
                    success: resolve, fail: err => reject(new Error(err.errMsg)) }));
            } catch (err) {
                fs.unlink?.({ filePath: temp });
                throw err;
            }
        }
    }

    canManageCache(): boolean {
        const fs = this.fs();
        return Boolean(this.g_.env?.USER_DATA_PATH && fs.readdir && fs.stat && fs.unlink && fs.rename);
    }

    hasCacheStorage(): boolean { return Boolean(this.g_.env?.USER_DATA_PATH); }

    async listCacheFiles(): Promise<{ name: string; size: number; lastAccess: number }[]> {
        if (!this.canManageCache()) throw Error('cache management unavailable');
        const fs = this.fs();
        const dir = this.g_.env!.USER_DATA_PATH!;
        const names = await new Promise<string[]>((resolve, reject) => fs.readdir!({ dirPath: dir,
            success: r => resolve(r.files), fail: e => reject(new Error(e.errMsg)) }));
        const result: { name: string; size: number; lastAccess: number }[] = [];
        for (const name of names.filter(n => /^[0-9a-f]{16}(?:\.\d+\.tmp)?$/.test(n))) {
            const stats = await new Promise<{ size: number; lastAccessedTime: number; isFile(): boolean }>((resolve, reject) =>
                fs.stat!({ path: `${dir}/${name}`, recursive: false,
                    success: r => resolve(r.stats), fail: e => reject(new Error(e.errMsg)) }));
            if (stats.isFile()) result.push({ name, size: stats.size, lastAccess: stats.lastAccessedTime * 1000 });
        }
        return result;
    }

    async removeCacheFile(name: string): Promise<void> {
        if (!this.canManageCache() || !/^[0-9a-f]{16}$/.test(name)) throw Error('invalid cache entry or unsupported host');
        await new Promise<void>((resolve, reject) => this.fs().unlink!({
            filePath: `${this.g_.env!.USER_DATA_PATH}/${name}`, success: resolve,
            fail: e => reject(new Error(e.errMsg)),
        }));
    }

    async loadImagePixels(path: string, maxEdge = 0): Promise<ImageLoadResult> {
        return mgLoadImagePixels(this.g_, this.cachedFileOf_(path) ?? path, maxEdge);
    }

    /** Drawing from the CDN url instead would go blank on a launch without network. */
    private cachedFileOf_(url: string): string | null {
        const dir = this.g_.env?.USER_DATA_PATH;
        if (!dir || !/^https?:\/\//i.test(url)) return null;
        const file = `${dir}/${cacheEntryName(url)}`;
        return mgFileExistsSync(this.fs(), file) ? file : null;
    }

    async instantiateWasm(
        pathOrBuffer: string | ArrayBuffer,
        imports: WebAssembly.Imports,
    ): Promise<WasmInstantiateResult> {
        const own = this.profile_.instantiateWasm?.(pathOrBuffer, imports);
        if (own) return own;
        // Packages ship the binary as a file and there is no `fetch` to stream it from.
        const bytes = typeof pathOrBuffer === 'string' ? await this.readFile(pathOrBuffer) : pathOrBuffer;
        return WebAssembly.instantiate(bytes, imports);
    }

    createImage(): PlatformImage {
        return this.g_.createImage();
    }

    /** Share a platform mount across readers and retry only after a failed attempt. */
    loadSubpackage(name: string): Promise<void> {
        const existing = this.subpackageMounts_.get(name);
        if (existing) return existing;
        const load = this.g_.loadSubpackage;
        if (!load) return Promise.resolve();

        const pending = new Promise<void>((resolve, reject) => {
            load.call(this.g_, {
                name,
                success: resolve,
                fail: reject,
                complete: () => {},
            });
        }).catch((cause: unknown) => {
            this.subpackageMounts_.delete(name);
            const error = cause as { errMsg?: string; message?: string } | undefined;
            const detail = error?.errMsg ?? error?.message ?? (typeof cause === 'string' ? cause : 'host error');
            throw Object.assign(new Error(`loadSubpackage("${name}") failed: ${detail}`), { cause });
        });
        this.subpackageMounts_.set(name, pending);
        return pending;
    }

    createRewardedAd(adUnitId: string): PlatformRewardedAd | null {
        const create = this.g_.createRewardedVideoAd;
        if (!create) return null;
        const ad = create.call(this.g_, { adUnitId });
        return {
            preload: () => ad.load(),
            show(): Promise<PlatformRewardedAdResult> {
                let settle!: (r: PlatformRewardedAdResult) => void;
                const onClose = (res?: { isEnded: boolean }): void => {
                    ad.offClose(onClose);
                    // Older runtimes omit the record after granting the reward; only
                    // an explicit isEnded:false is an abandoned video.
                    settle({ completed: res?.isEnded !== false });
                };
                const closed = new Promise<PlatformRewardedAdResult>((r) => { settle = r; });
                ad.onClose(onClose);
                // show() rejects when no fill is loaded; one load()+show() retry is
                // the documented remedy, and a second failure means no ad right now.
                return ad.show()
                    .catch(() => ad.load().then(() => ad.show()))
                    .then(() => closed, (e) => { ad.offClose(onClose); throw e; });
            },
            // Rewarded ads are host singletons per unit.
            destroy: () => {},
        };
    }

    createInterstitialAd(adUnitId: string): PlatformInterstitialAd | null {
        const create = this.g_.createInterstitialAd;
        if (!create) return null;
        const ad = create.call(this.g_, { adUnitId });
        return {
            preload: () => ad.load(),
            show(): Promise<void> {
                let settle!: () => void;
                const onClose = (): void => { ad.offClose(onClose); settle(); };
                const closed = new Promise<void>((r) => { settle = r; });
                ad.onClose(onClose);
                return ad.show()
                    .catch(() => ad.load().then(() => ad.show()))
                    .then(() => closed, (e) => { ad.offClose(onClose); throw e; });
            },
            destroy: () => ad.destroy(),
        };
    }

    /** No-op without `shareAppMessage`: no host reports share outcomes, so the caller
     *  could not act on it anyway. */
    share(options: PlatformShareOptions): void {
        this.g_.shareAppMessage?.call(this.g_, options);
    }

    onAppShow(callback: () => void): () => void {
        return miniGameEvents.show(this.g_, callback);
    }

    onAppHide(callback: () => void): () => void {
        return miniGameEvents.hide(this.g_, callback);
    }

    onShareRequest(provide: () => PlatformShareOptions): void {
        this.g_.onShareAppMessage?.call(this.g_, provide);
    }

    /** The host hands out one recorder, so this does too. */
    screenRecorder(): PlatformScreenRecorder | null {
        if (this.recorder_ === undefined) {
            this.recorder_ = createMiniGameRecorder(this.g_, this.profile_.recordingLimits);
        }
        return this.recorder_;
    }

    /** This class defines `login` for every vendor; the answer is whether the host has one. */
    canSignIn(): boolean {
        return this.g_.login !== undefined;
    }

    /**
     * Paying inside a mini-game is Android-only: the call exists on an iPhone and the
     * platform refuses it, so the capability says so up front. Devtools counts, since
     * purchase flows are built there against the sandbox.
     */
    canPay(): boolean {
        if (this.profile_.pay) return this.profile_.pay.can();
        if (!this.g_.requestMidasPayment) return false;
        const where = this.g_.getSystemInfoSync().platform;
        // An unknown platform is allowed: refusing on silence would disable purchase on
        // unfamiliar vendors, and the host still has the final word at call time.
        return where === undefined || where === 'android' || where === 'devtools';
    }

    /** Rejects with the host's own reason, so a failure can be told apart from the
     *  player changing their mind. */
    requestPayment(request: PlatformPaymentRequest): Promise<void> {
        if (this.profile_.pay) return this.profile_.pay.request(request);
        const pay = this.g_.requestMidasPayment;
        if (!pay) return Promise.reject(new Error('this host sells nothing'));
        return new Promise<void>((resolve, reject) => {
            pay.call(this.g_, {
                mode: 'game',
                offerId: request.offerId,
                buyQuantity: request.quantity,
                zoneId: request.zoneId ?? '1',
                currencyType: 'CNY',
                platform: 'android',
                ...(request.sandbox ? { env: 1 } : {}),
                success: () => resolve(),
                fail: (err) => {
                    const e = new Error(err?.errMsg ?? 'payment failed') as Error & { code?: number };
                    // Carried, not interpreted: the codes differ between vendors.
                    e.code = err?.errCode;
                    reject(e);
                },
            });
        });
    }

    /** Rejects with the host's own words. */
    login(): Promise<string> {
        const begin = this.g_.login;
        if (!begin) return Promise.reject(new Error('this host has no sign-in'));
        return new Promise<string>((resolve, reject) => {
            begin.call(this.g_, {
                success: (res) => {
                    if (res?.code) resolve(res.code);
                    else reject(new Error('sign-in returned no code'));
                },
                fail: (err) => reject(new Error(`sign-in failed: ${JSON.stringify(err)}`)),
            });
        });
    }

    checkSession(): Promise<boolean> {
        const check = this.g_.checkSession;
        if (!check) return Promise.resolve(false);
        return new Promise<boolean>((resolve) => {
            check.call(this.g_, { success: () => resolve(true), fail: () => resolve(false) });
        });
    }

    /**
     * Resolved once, on first use rather than at boot: a host whose package declares
     * no context throws instead of answering null, and the throw is cached as absent.
     */
    private openData_(): MiniGameOpenDataContext | null {
        if (this.openDataResolved_) return this.openDataCtx_;
        this.openDataResolved_ = true;
        try {
            this.openDataCtx_ = this.g_.getOpenDataContext?.call(this.g_) ?? null;
        } catch {
            this.openDataCtx_ = null;
        }
        return this.openDataCtx_;
    }

    openDataPostMessage(message: Record<string, unknown>): void {
        this.openData_()?.postMessage(message);
    }

    /** The same cast {@link createCanvas} makes, for the same reason. */
    openDataCanvas(): PlatformCanvas | null {
        return (this.openData_()?.canvas as unknown as PlatformCanvas | undefined) ?? null;
    }

    /** Reports whether a store exists, not whether the write landed: no host
     *  distinguishes an offline failure. */
    setCloudKeyValues(entries: Readonly<Record<string, string>>): boolean {
        const set = this.g_.setUserCloudStorage;
        if (!set) return false;
        set.call(this.g_, {
            KVDataList: Object.entries(entries).map(([key, value]) => ({ key, value })),
        });
        return true;
    }

    onMemoryWarning(callback: () => void): () => void {
        const on = this.g_.onMemoryWarning;
        const off = this.g_.offMemoryWarning;
        if (!on) return () => {};
        const listener = () => callback();
        on.call(this.g_, listener);
        return () => off?.call(this.g_, listener);
    }

    /**
     * Each channel is subscribed only if this base library has it. WeChat reports
     * script errors as strings, not Errors, so diagnostics must tolerate non-Errors.
     */
    onUnhandledError(callback: (error: unknown) => void): () => void {
        const onError = this.g_.onError;
        const offError = this.g_.offError;
        const onRejection = this.g_.onUnhandledRejection;
        const offRejection = this.g_.offUnhandledRejection;
        const errorListener = (e: string | { message?: string; stack?: string }): void => { callback(e); };
        const rejectionListener = (res: { reason?: unknown }): void => { callback(res?.reason ?? res); };
        if (onError) onError.call(this.g_, errorListener);
        if (onRejection) onRejection.call(this.g_, rejectionListener);
        return () => {
            if (onError) offError?.call(this.g_, errorListener);
            if (onRejection) offRejection?.call(this.g_, rejectionListener);
        };
    }

    createCanvas(width: number, height: number): PlatformCanvas {
        // MiniGameCanvas.getContext returns `unknown`, so it is not assignable without a cast.
        const canvas = this.g_.createCanvas() as unknown as PlatformCanvas;
        canvas.width = width;
        canvas.height = height;
        return canvas;
    }

    /**
     * The on-screen canvas, sized to the viewport. The first `createCanvas()` of the
     * process is the display canvas, so the runtime calls this once at boot before
     * anything else touches createCanvas.
     */
    createScreenCanvas(): MiniGameCanvas {
        // A start screen of the project's own has already taken the first canvas.
        const canvas = (bootSink()?.canvas as MiniGameCanvas | undefined) ?? this.g_.createCanvas();
        this.sizeScreenCanvas_(canvas, this.g_.getSystemInfoSync());
        // Rotations and foldables resize the window; a canvas sized once would keep the
        // old space while touches arrive in the new one.
        this.g_.onWindowResize?.((res) => this.sizeScreenCanvas_(canvas, res));
        return canvas;
    }

    /** An incomplete measurement leaves the host's default: 0×0 would be worse. */
    private sizeScreenCanvas_(
        canvas: MiniGameCanvas,
        size: { windowWidth?: number; windowHeight?: number },
    ): void {
        this.pixelRatio_ = null;
        const dpr = this.profile_.windowInPhysicalPixels ? 1 : this.devicePixelRatio();
        if (size.windowWidth) canvas.width = size.windowWidth * dpr;
        if (size.windowHeight) canvas.height = size.windowHeight * dpr;
    }

    now(): number {
        return Date.now();
    }

    bindInputEvents(callbacks: InputEventCallbacks, _target?: unknown): void {
        const g = this.g_;

        const heldKeys = new Set<string>();
        const onKeyDown = (res: { code: string }) => {
            heldKeys.add(res.code);
            callbacks.onKeyDown(res.code);
        };
        const onKeyUp = (res: { code: string }) => {
            if (heldKeys.delete(res.code)) callbacks.onKeyUp(res.code);
        };

        const pointer = createPrimaryPointer(callbacks);
        const cancelInput = (retire = false) => {
            for (const code of heldKeys) callbacks.onKeyUp(code);
            heldKeys.clear();
            pointer.cancelAll(retire);
            callbacks.onInputCancel?.();
        };
        // Pointers are logical pixels scaled by pixelRatio later; physical-pixel hosts
        // would otherwise land every tap pixelRatio times too far out.
        const toLogical = this.profile_.windowInPhysicalPixels ? 1 / this.devicePixelRatio() : 1;

        const onTouchStart = (res: MiniGameTouchEvent) => {
            for (const touch of res.changedTouches) {
                pointer.start(touch.identifier, touch.clientX * toLogical, touch.clientY * toLogical);
            }
        };
        const onTouchMove = (res: MiniGameTouchEvent) => {
            for (const touch of res.changedTouches) {
                pointer.move(touch.identifier, touch.clientX * toLogical, touch.clientY * toLogical);
            }
        };
        const onTouchEnd = (res: MiniGameTouchEvent) => {
            for (const touch of res.changedTouches) {
                pointer.end(touch.identifier, touch.clientX * toLogical, touch.clientY * toLogical);
            }
        };
        const onTouchCancel = (res: MiniGameTouchEvent) => {
            for (const touch of res.changedTouches) pointer.cancel(touch.identifier);
        };

        this.inputBinding_.bind(callbacks, scope => {
            scope.add(() => cancelInput(true));
            if (typeof g.onKeyDown === 'function') {
                scope.add(miniGameEvents.keyDown(g, onKeyDown));
                scope.add(miniGameEvents.keyUp(g, onKeyUp));
            }
            g.onTouchStart(onTouchStart);
            scope.add(() => g.offTouchStart(onTouchStart));
            g.onTouchMove(onTouchMove);
            scope.add(() => g.offTouchMove(onTouchMove));
            g.onTouchEnd(onTouchEnd);
            scope.add(() => g.offTouchEnd(onTouchEnd));
            scope.add(miniGameEvents.touchCancel(g, onTouchCancel));
            scope.add(this.onAppHide(() => cancelInput()));
        });
    }

    unbindInputEvents(owner?: InputEventCallbacks): void {
        this.inputBinding_.unbind(owner);
    }

    createAudioBackend(): PlatformAudioBackend {
        return this.profile_.createAudioBackend?.() ?? new MiniGameAudioBackend(this.g_, this.profile_.hostLabel);
    }

    createVideoBackend(ctx: VideoBackendContext): PlatformVideoBackend {
        // Host video decoders are absent on desktop clients and unreliable on phones
        // (null frames, no playhead), so the engine's own decoder is the default.
        return this.profile_.createVideoBackend?.(ctx) ?? new WasmVideoBackend(ctx);
    }

    createSocket(options: PlatformSocketOptions): PlatformSocket {
        return this.profile_.createSocket?.(options) ?? new MiniGameSocket(options, this.g_);
    }

    /** The host returns `''` for both absent keys and stored empty strings; only that
     *  case needs the key list. */
    getStorageItem(key: string): string | null {
        try {
            const value = this.g_.getStorageSync(key);
            if (typeof value !== 'string') return null;
            if (value !== '') return value;
            return this.g_.getStorageInfoSync?.().keys.includes(key) ? '' : null;
        } catch {
            return null;
        }
    }

    setStorageItem(key: string, value: string): void {
        try {
            this.g_.setStorageSync(key, value);
        } catch (e) {
            log.warn(this.profile_.id, 'setStorageSync failed', e);
        }
    }

    removeStorageItem(key: string): void {
        try {
            this.g_.removeStorageSync(key);
        } catch (e) {
            log.warn(this.profile_.id, 'removeStorageSync failed', e);
        }
    }

    /** Cached until a resize: it is asked every frame, and on vivo each read is a
     *  synchronous bridge call. */
    devicePixelRatio(): number {
        if (this.pixelRatio_ !== null) return this.pixelRatio_;
        try {
            this.pixelRatio_ = this.g_.getSystemInfoSync?.()?.pixelRatio ?? 1;
        } catch {
            this.pixelRatio_ = 1;
        }
        return this.pixelRatio_;
    }

    deviceName(): string {
        try {
            // WeChat appends the hardware id, as in 'iPhone 13<iPhone14,5>'.
            return (this.g_.getSystemInfoSync?.()?.model ?? '').replace(/<.*>$/, '').trim();
        } catch {
            return '';
        }
    }

    /** The same mini-game opened in a PC or Mac client is not handheld. */
    isHandheld(): boolean {
        try {
            return /^(ios|android|ohos|harmony)/i.test(this.g_.getSystemInfoSync?.()?.platform ?? '');
        } catch {
            return false;
        }
    }

    deviceQualityInfo(): { model?: string; memoryGB?: number } {
        try {
            const info = this.g_.getDeviceInfo?.() ?? this.g_.getSystemInfoSync?.();
            const memory = Number(info?.memorySize);
            return {
                model: info?.model?.replace(/<.*>$/, '').trim(),
                ...(Number.isFinite(memory) && memory > 0 ? { memoryGB: memory / 1024 } : {}),
            };
        } catch {
            return {};
        }
    }

    language(): string {
        try {
            return this.g_.getSystemInfoSync?.()?.language ?? 'en';
        } catch {
            return 'en';
        }
    }

    clearStorage(prefix: string): void {
        try {
            const { keys } = this.g_.getStorageInfoSync();
            for (const k of keys) {
                if (k.startsWith(prefix)) {
                    this.g_.removeStorageSync(k);
                }
            }
        } catch (e) {
            log.warn(this.profile_.id, 'clearStorage failed', e);
        }
    }
}
