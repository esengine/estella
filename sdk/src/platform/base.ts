// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    base.ts
 * @brief   The current platform adapter and the safe wrappers the engine calls it through.
 */

import type { ImageLoadResult, PlatformAdapter, PlatformCanvas } from './types';
import type { App } from '../app/app';
import { currentRenderSurface, renderCanvasOf } from '../app/surface';
import { fitImagePixels } from './imagePixels';
import type { PlatformAudioBackend } from '../audio/PlatformAudioBackend';
import { NullAudioBackend } from '../audio/NullAudioBackend';
import { log } from '../util/logger';
import { contentCacheFor } from './contentCache';

let cacheWriteFailureReported = false;

// =============================================================================
// Platform Instance (set by entry point)
// =============================================================================

let currentPlatform: PlatformAdapter | null = null;

export function setPlatform(adapter: PlatformAdapter): void {
    currentPlatform = adapter;
}

/**
 * Add capabilities to the current platform (the editor's play realm stands in for
 * an open data context this way). `setPlatform({ ...getPlatform() })` would drop
 * every method an adapter holds on its prototype.
 *
 * @throws Error if no platform is set.
 */
export function extendPlatform(extra: Partial<PlatformAdapter>): void {
    Object.assign(getPlatform(), extra);
}

/** @throws Error if platform not initialized. */
export function getPlatform(): PlatformAdapter {
    if (!currentPlatform) {
        throw new Error(
            '[ESEngine] Platform not initialized. ' +
            'Import from "esengine" (web) or "esengine/wechat" (WeChat) instead of direct imports.'
        );
    }
    return currentPlatform;
}

export function isPlatformInitialized(): boolean {
    return currentPlatform !== null;
}

export function getPlatformType(): PlatformAdapter['name'] | null {
    return currentPlatform?.name ?? null;
}

/** Vendor identity only; prefer isMiniGame() for checks that hold for every mini-game host. */
export function isWeChat(): boolean {
    return currentPlatform?.name === 'wechat';
}

/**
 * Any mini-game host, including a vendor the game brought itself. Reads the declared
 * family rather than vendor names, so a new vendor never means editing this.
 */
export function isMiniGame(): boolean {
    return currentPlatform?.family === 'minigame';
}

export function isWeb(): boolean {
    return currentPlatform?.name === 'web';
}

/** Native has no DOM: offscreen canvas/image throw and textures come from loadImagePixels. */
export function isNative(): boolean {
    return currentPlatform?.name === 'native';
}

// =============================================================================
// Convenience Functions
// =============================================================================

export async function platformFetch(
    url: string,
    options?: import('./types').PlatformRequestOptions
): Promise<import('./types').PlatformResponse> {
    return getPlatform().fetch(url, options);
}

export async function platformReadFile(path: string): Promise<ArrayBuffer> {
    return getPlatform().readFile(path);
}

export async function platformReadTextFile(path: string): Promise<string> {
    return getPlatform().readTextFile(path);
}

export async function platformFileExists(path: string): Promise<boolean> {
    return getPlatform().fileExists(path);
}

export async function platformLoadImagePixels(path: string, maxEdge = 0): Promise<ImageLoadResult> {
    const platform = getPlatform();
    if (!(maxEdge > 0)) return platform.loadImagePixels(path);
    return fitImagePixels(await platform.loadImagePixels(path, maxEdge), maxEdge);
}

export async function platformInstantiateWasm(
    pathOrBuffer: string | ArrayBuffer,
    imports: WebAssembly.Imports
): Promise<import('./types').WasmInstantiateResult> {
    return getPlatform().instantiateWasm(pathOrBuffer, imports);
}

export function platformCreateCanvas(
    width: number,
    height: number,
): import('./types').PlatformCanvas {
    return getPlatform().createCanvas(width, height);
}

export function platformCreateImage(): import('./types').PlatformImage {
    return getPlatform().createImage();
}

/** The glyph atlas picks its rasterizer from this. Safe before a platform is set. */
export function platformHasGlyphRasterizer(): boolean {
    return isPlatformInitialized() && typeof getPlatform().rasterizeGlyph === 'function';
}

/** Null when the platform has no rasterizer or the font/glyph is unavailable. */
export function platformRasterizeGlyph(
    request: import('./types').PlatformGlyphRequest,
): import('./types').PlatformGlyph | null {
    if (!isPlatformInitialized()) return null;
    return getPlatform().rasterizeGlyph?.(request) ?? null;
}

/** Null where there is none (headless, editor edit mode). Safe before a platform is set. */
export function platformCreateTextEditor(canvas?: PlatformCanvas): import('./types').PlatformTextEditor | null {
    if (!isPlatformInitialized()) return null;
    return getPlatform().createTextEditor?.(canvas) ?? null;
}

export function platformNow(): number {
    return getPlatform().now();
}

/** No-op on a host that never bound input, or before a platform is set. */
export function platformUnbindInputEvents(): void {
    if (!isPlatformInitialized()) return;
    getPlatform().unbindInputEvents?.();
}

/** The single place the silent Null backend is chosen for a host with no audio device. */
export function platformCreateAudioBackend(): PlatformAudioBackend {
    return getPlatform().createAudioBackend?.() ?? new NullAudioBackend();
}

/** Resolves immediately on platforms with no subpackage concept. */
export function platformLoadSubpackage(name: string): Promise<void> {
    return currentPlatform?.loadSubpackage?.(name) ?? Promise.resolve();
}

/** Null on a miss, with no cache, before a platform is set, or on any read error:
 *  each means "fetch normally", so cache failures never break loading. */
export async function platformReadCacheFile(key: string): Promise<ArrayBuffer | null> {
    if (!isPlatformInitialized()) return null;
    const p = getPlatform();
    if (!p.readCacheFile) return null;
    try {
        return await contentCacheFor(p).read(key);
    } catch {
        return null;
    }
}

/** `failed` is also logged once; the caller decides what a failed write means for it. */
export async function platformWriteCacheFile(key: string, bytes: ArrayBuffer): Promise<'stored' | 'failed' | 'unsupported'> {
    if (!isPlatformInitialized()) return 'unsupported';
    const p = getPlatform();
    if (!p.writeCacheFile || p.hasCacheStorage?.() === false) return 'unsupported';
    try {
        await contentCacheFor(p).write(key, bytes);
        return 'stored';
    } catch (err) {
        if (!cacheWriteFailureReported) {
            cacheWriteFailureReported = true;
            log.warn('asset', `cache write failed, so updated assets will need the network next launch: ${String(err)}`);
        }
        return 'failed';
    }
}

export function platformOnMemoryWarning(callback: () => void): () => void {
    if (!isPlatformInitialized()) return () => {};
    const p = getPlatform();
    return p.onMemoryWarning ? p.onMemoryWarning(callback) : () => {};
}

export function platformOnUnhandledError(callback: (error: unknown) => void): () => void {
    if (!isPlatformInitialized()) return () => {};
    const p = getPlatform();
    return p.onUnhandledError ? p.onUnhandledError(callback) : () => {};
}

export function platformOnContextLost(callback: () => void): () => void {
    if (!isPlatformInitialized()) return () => {};
    const p = getPlatform();
    return p.onContextLost ? p.onContextLost(callback) : () => {};
}

export function platformOnAppShow(callback: () => void): () => void {
    if (!isPlatformInitialized()) return () => {};
    const p = getPlatform();
    return p.onAppShow ? p.onAppShow(callback) : () => {};
}

export function platformOnAppHide(callback: () => void): () => void {
    if (!isPlatformInitialized()) return () => {};
    const p = getPlatform();
    return p.onAppHide ? p.onAppHide(callback) : () => {};
}

/** Null when the key is absent or no platform is set; both mean "nothing stored". */
export function platformGetStorageItem(key: string): string | null {
    if (!isPlatformInitialized()) return null;
    return getPlatform().getStorageItem(key);
}

/** No-op before a platform is set, so persistence is best-effort everywhere. */
export function platformSetStorageItem(key: string, value: string): void {
    if (!isPlatformInitialized()) return;
    getPlatform().setStorageItem(key, value);
}

export function platformRemoveStorageItem(key: string): void {
    if (!isPlatformInitialized()) return;
    getPlatform().removeStorageItem(key);
}

export function platformNativeChannel(): import('./types').PlatformNativeChannel | null {
    if (!isPlatformInitialized()) return null;
    return getPlatform().nativeChannel?.() ?? null;
}

/** Asks without minting a unit: a mini-game host creates a real host object per unit. */
export function platformCanCreateAds(): boolean {
    return isPlatformInitialized() && getPlatform().createRewardedAd !== undefined;
}

/** Null is an answer, not an error: the services layer decides between its mock
 *  provider and failing loud. */
export function platformCreateRewardedAd(adUnitId: string): import('./types').PlatformRewardedAd | null {
    if (!isPlatformInitialized()) return null;
    return getPlatform().createRewardedAd?.(adUnitId) ?? null;
}

export function platformCreateInterstitialAd(adUnitId: string): import('./types').PlatformInterstitialAd | null {
    if (!isPlatformInitialized()) return null;
    return getPlatform().createInterstitialAd?.(adUnitId) ?? null;
}

export function platformCanShare(): boolean {
    return isPlatformInitialized() && getPlatform().share !== undefined;
}

/** False when this platform cannot share, so the caller can hide its share button. */
export function platformShare(options: import('./types').PlatformShareOptions): boolean {
    if (!isPlatformInitialized()) return false;
    const p = getPlatform();
    if (!p.share) return false;
    p.share(options);
    return true;
}

/** False when the platform has no passive share surface. */
export function platformOnShareRequest(provide: () => import('./types').PlatformShareOptions): boolean {
    if (!isPlatformInitialized()) return false;
    const p = getPlatform();
    if (!p.onShareRequest) return false;
    p.onShareRequest(provide);
    return true;
}

/** Without an App, records the most recent live renderer or the host's default screen. */
export function platformScreenRecorder(app?: App): import('./types').PlatformScreenRecorder | null {
    if (!isPlatformInitialized()) return null;
    const surface = app ? { canvas: renderCanvasOf(app), signal: app.signal } : currentRenderSurface();
    const host = getPlatform();
    return (surface ? host.screenRecorder?.(surface.canvas ?? null, surface.signal) : host.screenRecorder?.()) ?? null;
}

export function platformCanSignIn(): boolean {
    if (!isPlatformInitialized()) return false;
    const p = getPlatform();
    // A family adapter defines `login` for every vendor; `canSignIn` says whether
    // this host really has one.
    return p.login !== undefined && (p.canSignIn?.() ?? true);
}

/** Rejects where the platform has no sign-in, rather than never settling. */
export function platformLogin(): Promise<string> {
    if (!platformCanSignIn()) return Promise.reject(new Error('this platform has no sign-in'));
    return getPlatform().login!();
}

/** False where there is no sign-in at all. */
export function platformCheckSession(): Promise<boolean> {
    if (!isPlatformInitialized()) return Promise.resolve(false);
    return getPlatform().checkSession?.() ?? Promise.resolve(false);
}

/** Declared by the platform and permitted on this device. */
export function platformCanPay(): boolean {
    if (!isPlatformInitialized()) return false;
    const p = getPlatform();
    return p.requestPayment !== undefined && (p.canPay?.() ?? true);
}

/** Rejects where purchase is not available, rather than hanging. */
export function platformRequestPayment(request: import('./types').PlatformPaymentRequest): Promise<void> {
    if (!platformCanPay()) {
        return Promise.reject(new Error('in-game purchase is not available on this platform'));
    }
    return getPlatform().requestPayment!(request);
}

/**
 * Method presence is not enough: the mini-game family adapter defines these for
 * every vendor, and a package that declares no context has none. So ask for the
 * canvas and treat null as "not here".
 */
export function platformCanOpenData(): boolean {
    if (!isPlatformInitialized()) return false;
    const p = getPlatform();
    return p.openDataPostMessage !== undefined && p.openDataCanvas?.() != null;
}

/** False where there is no usable context; gated on the same probe so it never
 *  reports a delivery it did not make. One way, nothing to await. */
export function platformOpenDataPostMessage(message: Record<string, unknown>): boolean {
    if (!platformCanOpenData()) return false;
    getPlatform().openDataPostMessage!(message);
    return true;
}

export function platformOpenDataCanvas(): import('./types').PlatformCanvas | null {
    if (!isPlatformInitialized()) return null;
    return getPlatform().openDataCanvas?.() ?? null;
}

/** False where the host has no such store. */
export function platformSetCloudKeyValues(entries: Readonly<Record<string, string>>): boolean {
    if (!isPlatformInitialized()) return false;
    return getPlatform().setCloudKeyValues?.(entries) ?? false;
}

export function platformDevicePixelRatio(): number {
    if (currentPlatform) {
        return currentPlatform.devicePixelRatio();
    }
    return typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
}

/** Reads the canvas's own window: a dock can adopt the canvas into another window. */
export function renderSurfaceDevicePixelRatio(app: App): number {
    const canvas = renderCanvasOf(app);
    const owner = canvas && 'ownerDocument' in canvas ? canvas.ownerDocument as Document | undefined : undefined;
    const ratio = owner?.defaultView?.devicePixelRatio;
    return ratio !== undefined && Number.isFinite(ratio) && ratio > 0 ? ratio : platformDevicePixelRatio();
}

/** A BCP-47-ish tag: the adapter's report, else navigator.language, else 'en';
 *  underscores become hyphens. */
export function platformLanguage(): string {
    const raw = currentPlatform?.language?.()
        ?? (typeof navigator !== 'undefined' ? navigator.language : undefined);
    return (raw ?? 'en').replace(/_/g, '-');
}
