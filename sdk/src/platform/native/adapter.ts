// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    adapter.ts
 * @brief   The native PlatformAdapter, delegating every OS call to the injected {@link NativeBridge}.
 *
 * @beta   Pre-1.0: unshipped native host; the adapter surface will change with the
 *         shell. Public via the `esengine/native` entry.
 */

import type {
    PlatformAdapter,
    PlatformRequestOptions,
    PlatformResponse,
    WasmInstantiateResult,
    InputEventCallbacks,
    GamepadSnapshot,
    ImageLoadResult,
    PlatformCanvas,
    PlatformImage,
    PlatformGlyph,
    PlatformGlyphRequest,
    PlatformTextEditor,
    PlatformSocket,
    PlatformSocketOptions,
    PlatformNativeChannel,
    PlatformRewardedAd,
    PlatformInterstitialAd,
} from '../types';
import { NativeSocket } from './socket';
import { fitImagePixels } from '../imagePixels';
import { unavailableDevice } from '../../device/core';
import type { PlatformAudioBackend } from '../../audio/PlatformAudioBackend';
import type { PlatformVideoBackend, VideoBackendContext } from '../../video/PlatformVideoBackend';
import { WasmVideoBackend } from '../../video/WasmVideoBackend';
import { setPlatform } from '../base';
import { cancelPointer, createPrimaryPointer } from '../primaryPointer';
import { InputBinding } from '../listeners';
import { NativeAudioBackend } from '../../audio/NativeAudioBackend';
import { createNativeTextEditor } from './textEditor';
import {
    createNativeChannel, createNativeInterstitialAd, createNativeRewardedAd, nativeChannelHasAds,
} from './channel';
import { browserLanguageTag } from './languageTag';
import { createSteamAchievements } from './steamAchievements';
import type { AchievementProvider } from '../../services/achievements';
import type { NativeBridge, NativeInputListener } from './bridge';

export class NativePlatformAdapter implements PlatformAdapter {
    readonly name = 'native' as const;
    device() { return this.bridge_.device?.() ?? this.unavailableDevice_; }
    private readonly unavailableDevice_ = unavailableDevice();
    private readonly inputBinding_ = new InputBinding();

    constructor(private readonly bridge_: NativeBridge) {
        // Capabilities are assigned only when the host bound them, so presence checks
        // (`platformHasGlyphRasterizer()`, the Null audio fallback) answer truthfully.
        if (bridge_.audio) {
            const audio = bridge_.audio;
            this.createAudioBackend = () => new NativeAudioBackend(audio);
        }
        if (bridge_.rasterizeGlyph) {
            const rasterize = bridge_.rasterizeGlyph.bind(bridge_);
            this.rasterizeGlyph = (request) => rasterize(request);
        }
        // Ad factories exist only when this app's native code answers for ads. Asked
        // once: the app's plugins registered before the script started.
        if (bridge_.channel) {
            const channel = createNativeChannel(bridge_.channel);
            this.channel_ = channel;
            if (nativeChannelHasAds(channel)) {
                this.createRewardedAd = (adUnitId) => createNativeRewardedAd(channel, adUnitId);
                this.createInterstitialAd = (adUnitId) => createNativeInterstitialAd(channel, adUnitId);
            }
        }
    }

    private channel_: PlatformNativeChannel | null = null;

    nativeChannel(): PlatformNativeChannel | null {
        return this.channel_;
    }

    createRewardedAd?: (adUnitId: string) => PlatformRewardedAd | null;
    createInterstitialAd?: (adUnitId: string) => PlatformInterstitialAd | null;

    createAudioBackend?: () => PlatformAudioBackend;

    rasterizeGlyph?: (request: PlatformGlyphRequest) => PlatformGlyph | null;

    async fetch(url: string, options?: PlatformRequestOptions): Promise<PlatformResponse> {
        const r = await this.bridge_.fetch(url, options);
        const text = () =>
            Promise.resolve(r.text ?? new TextDecoder().decode(r.arrayBuffer ?? new ArrayBuffer(0)));
        return {
            ok: r.ok,
            status: r.status,
            statusText: r.statusText ?? '',
            headers: r.headers ?? {},
            json: async <T>() => JSON.parse(await text()) as T,
            text,
            arrayBuffer: () =>
                Promise.resolve(
                    r.arrayBuffer ?? (new TextEncoder().encode(r.text ?? '').buffer as ArrayBuffer),
                ),
        };
    }

    readFile(path: string): Promise<ArrayBuffer> {
        return this.bridge_.readFile(path);
    }

    async readTextFile(path: string): Promise<string> {
        return new TextDecoder().decode(await this.bridge_.readFile(path));
    }

    fileExists(path: string): Promise<boolean> {
        return this.bridge_.fileExists(path);
    }

    async loadImagePixels(path: string, maxEdge = 0): Promise<ImageLoadResult> {
        if (!(maxEdge > 0)) return this.bridge_.loadImagePixels(path);
        return fitImagePixels(await this.bridge_.loadImagePixels(path, maxEdge), maxEdge);
    }

    async instantiateWasm(
        pathOrBuffer: string | ArrayBuffer,
        imports: WebAssembly.Imports,
    ): Promise<WasmInstantiateResult> {
        const buffer = typeof pathOrBuffer === 'string' ? await this.bridge_.readFile(pathOrBuffer) : pathOrBuffer;
        const { instance, module } = await WebAssembly.instantiate(buffer, imports);
        return { instance, module };
    }

    // No offscreen DOM on native; fail loud rather than return a fake canvas.
    createCanvas(_width: number, _height: number): PlatformCanvas {
        throw new Error('[native] no offscreen 2D canvas — decode via loadImagePixels (Path 2)');
    }

    createImage(): PlatformImage {
        throw new Error('[native] no DOM images — decode via loadImagePixels');
    }

    createTextEditor(): PlatformTextEditor | null {
        const editor = this.bridge_.textEditor;
        return editor ? createNativeTextEditor(editor) : null;
    }

    now(): number {
        return this.bridge_.now?.() ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
    }

    devicePixelRatio(): number {
        return this.bridge_.devicePixelRatio();
    }

    safeAreaInsets(): { top: number; bottom: number; left: number; right: number } {
        return this.bridge_.safeAreaInsets?.() ?? { top: 0, bottom: 0, left: 0, right: 0 };
    }

    language(): string {
        // Reduced to the browser's spelling ('zh-CN') so games compare one tag everywhere.
        return browserLanguageTag(this.bridge_.language?.()) ?? 'en';
    }

    bindInputEvents(callbacks: InputEventCallbacks): void {
        const pointer = createPrimaryPointer(callbacks);
        const heldKeys = new Set<string>();
        const heldButtons = new Set<number>();
        const cancelInput = (retire = false): void => {
            for (const code of heldKeys) callbacks.onKeyUp(code);
            heldKeys.clear();
            pointer.cancelAll(retire);
            for (const button of heldButtons) cancelPointer(callbacks, button);
            heldButtons.clear();
            callbacks.onInputCancel?.();
        };
        const listener: NativeInputListener = {
            onTouchStart: pointer.start,
            onTouchMove: pointer.move,
            onTouchEnd: pointer.end,
            onTouchCancel: pointer.cancel,
            // Not via createPrimaryPointer: the touch synthesizer would drop every
            // mouse button but the first.
            onPointerDown: (button, x, y) => { heldButtons.add(button); callbacks.onPointerDown(button, x, y); },
            onPointerMove: (x, y, dx, dy) => callbacks.onPointerMove(x, y, dx, dy),
            onPointerUp: (button, x, y) => { if (heldButtons.delete(button)) callbacks.onPointerUp(button, x, y); },
            onWheel: (dx, dy, x, y) => callbacks.onWheel(dx, dy, x, y),
            onKeyDown: (code) => { heldKeys.add(code); callbacks.onKeyDown(code); },
            onKeyUp: (code) => { if (heldKeys.delete(code)) callbacks.onKeyUp(code); },
        };
        this.inputBinding_.bind(callbacks, scope => {
            scope.add(() => cancelInput(true));
            scope.add(this.bridge_.registerInput(listener));
            const offHide = this.bridge_.onHide?.(() => cancelInput());
            if (offHide) scope.add(offHide);
        });
    }

    unbindInputEvents(owner?: InputEventCallbacks): void {
        this.inputBinding_.unbind(owner);
    }

    onAppShow(callback: () => void): () => void {
        return this.bridge_.onShow?.(callback) ?? (() => {});
    }

    onAppHide(callback: () => void): () => void {
        return this.bridge_.onHide?.(callback) ?? (() => {});
    }

    onMemoryWarning(callback: () => void): () => void {
        return this.bridge_.onMemoryWarning?.(callback) ?? (() => {});
    }

    onContextLost(callback: () => void): () => void {
        return this.bridge_.onContextLost?.(callback) ?? (() => {});
    }

    onUnhandledError(callback: (error: unknown) => void): () => void {
        return this.bridge_.onUnhandledError?.(callback) ?? (() => {});
    }

    getStorageItem(key: string): string | null {
        return this.bridge_.getStorageItem(key);
    }

    setStorageItem(key: string, value: string): void {
        this.bridge_.setStorageItem(key, value);
    }

    removeStorageItem(key: string): void {
        this.bridge_.removeStorageItem(key);
    }

    clearStorage(prefix: string): void {
        for (const k of this.bridge_.storageKeys()) {
            if (k.startsWith(prefix)) this.bridge_.removeStorageItem(k);
        }
    }

    async readCacheFile(key: string): Promise<ArrayBuffer | null> {
        return this.bridge_.readCacheFile ? this.bridge_.readCacheFile(key) : null;
    }

    hasCacheStorage(): boolean { return Boolean(this.bridge_.readCacheFile && this.bridge_.writeCacheFile); }

    async writeCacheFile(key: string, bytes: ArrayBuffer): Promise<void> {
        if (this.bridge_.writeCacheFile) await this.bridge_.writeCacheFile(key, bytes);
    }

    // The videodec runtime is compiled into the device binary (answered through
    // es_video_*); a device has no other video path.
    createVideoBackend(ctx: VideoBackendContext): PlatformVideoBackend {
        return new WasmVideoBackend(ctx);
    }

    pollGamepads(): GamepadSnapshot[] {
        return this.bridge_.pollGamepads?.() ?? [];
    }

    steamAchievements(appId: number): AchievementProvider | null {
        const steam = this.bridge_.steam;
        if (!steam || !steam.init(appId) || !steam.available()) return null;
        return createSteamAchievements(steam);
    }

    steamIdentity(): { id: string; name: string } | null {
        const steam = this.bridge_.steam;
        return steam?.available() ? steam.identity() : null;
    }

    setWindowSize(width: number, height: number): void {
        this.bridge_.setWindowSize?.(width, height);
    }

    onStoreOverlay(listener: (covered: boolean) => void): () => void {
        const steam = this.bridge_.steam;
        if (!steam) return () => {};
        let live = true;
        steam.onOverlay((covered) => { if (live) listener(covered); });
        return () => { live = false; };
    }

    isHandheld(): boolean {
        return this.bridge_.isHandheld?.() ?? false;
    }

    deviceName(): string {
        return this.bridge_.deviceName?.() ?? '';
    }

    createSocket(options: PlatformSocketOptions): PlatformSocket {
        const socket = this.bridge_.socket;
        if (!socket) throw new Error('this native host carries no socket client');
        return new NativeSocket(options.url, socket);
    }
}

/** The native shell calls this once at boot, before creating the App. */
export function installNativePlatform(bridge: NativeBridge): NativePlatformAdapter {
    const adapter = new NativePlatformAdapter(bridge);
    setPlatform(adapter);
    return adapter;
}
