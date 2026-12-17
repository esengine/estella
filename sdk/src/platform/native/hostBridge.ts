// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hostBridge.ts
 * @brief   Build a {@link NativeBridge} from the `es_*` primitives a native host installs.
 *
 * The host binds only the unavoidable primitives from C++; the assembly lives here,
 * typed and identical on every platform, rather than in a JS string inside the host.
 */

import { log } from '../../util/logger';
import type {
    NativeAudioBridge, NativeBridge, NativeFetchResult, NativeInputListener,
    NativeTextEditorBridge, NativeTextEditorPush, NativeSocketEvent, NativeChannelBridge,
} from './bridge';
import type { PlatformGlyph, PlatformGlyphRequest, PlatformRequestOptions } from '../types';
import { assertHostEnvironment } from './hostEnvironment';
import { cacheEntryName } from '../cacheEntryName';
import { NativeDevice, type NativeDeviceHost } from '../../device/native';
import { hasAudioBindings } from '../../ecs/bridge/nativeBindings';

const TOUCH_START = 0;
const TOUCH_MOVE = 1;
const TOUCH_END = 2;

/** A mouse has no cancel phase. */
const POINTER_DOWN = 0;
const POINTER_MOVE = 1;

export interface NativeHostBindings extends NativeDeviceHost {
    es_readAsset(path: string): ArrayBuffer | null;
    /** Top-first RGBA from a packaged path or already-fetched bytes; null on failure. */
    es_loadImagePixels(pathOrBytes: string | ArrayBuffer): { width: number; height: number; pixels: ArrayBuffer } | null;
    /** All-or-nothing with the rest of `TEXT_BINDINGS`; without it the host draws no text. */
    es_rasterizeGlyph?(request: PlatformGlyphRequest): {
        pixels: ArrayBuffer; width: number; height: number;
        advance: number; bearingX: number; bearingY: number;
    } | null;
    /** A store the platform may reclaim. Without it there is no offline hot-update cache. */
    es_readCacheFile?(key: string): ArrayBuffer | null;
    es_writeCacheFile?(key: string, bytes: ArrayBuffer | Uint8Array | string): boolean;
    /** The durable store, for saves. Separate from the cache because platforms
     *  (iOS) empty caches; mapping both to one directory makes saves disposable. */
    es_readDataFile?(key: string): ArrayBuffer | null;
    es_writeDataFile?(key: string, bytes: ArrayBuffer | Uint8Array | string): boolean;
    /** NSUserDefaults / SharedPreferences. Absent hosts persist through es_writeDataFile. */
    es_getStorageItem?(key: string): string | null;
    es_setStorageItem?(key: string, value: string): void;
    es_removeStorageItem?(key: string): void;
    es_storageKeys?(): string[];
    es_devicePixelRatio?(): number;
    /** Already in rendered surface pixels. */
    es_safeAreaInsets?(): { top: number; bottom: number; left: number; right: number };

    /** W3C standard layout. */
    es_pollGamepads?(): { index: number; connected: boolean; buttons: number[]; axes: number[] }[];

    /** Desktop only. */
    es_steam_init?(appId: number): boolean;
    es_steam_available?(): boolean;
    es_steam_identity?(): { id: string; name: string };
    es_steam_unlock?(id: string): boolean;
    es_steam_unlocked?(id: string): boolean;
    es_steam_setStat?(name: string, value: number): boolean;
    es_steam_getStat?(name: string): number;
    es_steam_store?(): boolean;
    es_steam_reset?(): boolean;

    es_setWindowSize?(width: number, height: number): void;

    /** Off the main thread. Without it the host is offline. */
    es_fetch?(
        request: {
            url: string;
            method?: string;
            headers?: Record<string, string>;
            body?: string | ArrayBuffer;
            responseType?: string;
        },
        callback: (result: {
            ok: boolean;
            status: number;
            statusText: string;
            headers: Record<string, string>;
            arrayBuffer?: ArrayBuffer;
            text?: string;
            error?: string;
        }) => void,
    ): void;

    es_deviceName?(): string;

    es_isHandheld?(): boolean;

    /** Raw from the OS ('zh-Hans-CN'); empty when unknown. */
    es_language?(): string;

    es_wsOpen?(url: string, onEvent: (event: NativeSocketEvent) => void): number;
    es_wsSend?(id: number, data: string | ArrayBuffer): boolean;
    es_wsClose?(id: number, code?: number, reason?: string): void;

    // All three or none; the host pushes user edits through es_onNativeTextEditor.
    es_textEditor_focus?(
        value: string, selectionStart: number, selectionEnd: number,
        multiline: boolean, maxLength: number, password: boolean,
    ): void;
    es_textEditor_blur?(): void;
    es_textEditor_write?(value: string, selectionStart: number, selectionEnd: number): void;

    // Bound as a pair; replies and events come back through es_onNativeMessage.
    es_native_has?(method: string): boolean;
    es_native_call?(id: number, method: string, args: string): boolean;

    // All-or-nothing (`AUDIO_BINDINGS`); a host without a sound device binds none.
    es_audioSpectrum?(bins: number): ArrayBuffer | null;
    es_audioLoad?(bytes: ArrayBuffer, stream?: boolean): { id: number; duration: number; bytes: number; streamed?: boolean } | null;
    es_audioUnload?(bufferId: number): void;
    es_audioPlay?(bufferId: number, volume: number, pan: number, loop: boolean, rate: number, loopStart?: number, start?: number, end?: number, at?: number): number;
    es_audioTime?(): number;
    es_audioStop?(voiceId: number): void;
    es_audioPause?(voiceId: number): void;
    es_audioResume?(voiceId: number): void;
    es_audioSetVolume?(voiceId: number, volume: number): void;
    es_audioSetPan?(voiceId: number, pan: number): void;
    es_audioSetLoop?(voiceId: number, loop: boolean): void;
    es_audioSetRate?(voiceId: number, rate: number): void;
    es_audioVoiceState?(voiceId: number): { playing: boolean; currentTime: number } | null;
    es_audioSuspendAll?(): void;
    es_audioResumeAll?(): void;
}

/**
 * Also installs the `es_onNative*` entry points the host calls on @p scope.
 *
 * @throws if a required binding is missing, naming it, so a native boot fails at
 *         the seam rather than deep in an asset load.
 */
export function createHostBridge(
    scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): NativeBridge {
    assertHostEnvironment(scope);
    const bindings = scope as unknown as NativeHostBindings;
    for (const name of ['es_readAsset', 'es_loadImagePixels'] as const) {
        if (typeof bindings[name] !== 'function') {
            throw new Error(`[native] host binding ${name}() is missing — the shell must install it before booting`);
        }
    }

    let listener: NativeInputListener | null = null;
    let inputGeneration = 0;
    scope.es_onNativeTouch = (type: number, id: number, x: number, y: number): void => {
        if (!listener) return;
        if (type === TOUCH_START) listener.onTouchStart(id, x, y);
        else if (type === TOUCH_MOVE) listener.onTouchMove(id, x, y);
        else if (type === TOUCH_END) listener.onTouchEnd(id, x, y);
        else listener.onTouchCancel(id);
    };
    scope.es_onNativePointer = (type: number, button: number, x: number, y: number, dx?: number, dy?: number): void => {
        if (!listener) return;
        if (type === POINTER_DOWN) listener.onPointerDown(button, x, y);
        else if (type === POINTER_MOVE) listener.onPointerMove(x, y, dx, dy);
        else listener.onPointerUp(button, x, y);
    };
    scope.es_onNativeWheel = (deltaX: number, deltaY: number, x?: number, y?: number): void => {
        listener?.onWheel(deltaX, deltaY, x, y);
    };
    scope.es_onNativeKey = (down: boolean, code: string): void => {
        if (!listener) return;
        if (down) listener.onKeyDown(code); else listener.onKeyUp(code);
    };

    const storage = hostStorage(bindings);
    const audio = hostAudio(bindings, scope);
    const textEditor = hostTextEditor(bindings, scope);
    const channel = hostChannel(bindings, scope);
    const lifecycle = hostLifecycle(scope);
    let device: NativeDevice | null = null;

    return {
        device: () => device ??= new NativeDevice(bindings, lifecycle),
        readFile: (path) => {
            const bytes = bindings.es_readAsset(path);
            return bytes ? Promise.resolve(bytes) : Promise.reject(new Error(`asset not found: ${path}`));
        },
        fileExists: (path) => Promise.resolve(bindings.es_readAsset(path) != null),
        fetch: (url, options) => hostFetch(bindings, url, options),
        ...(bindings.es_deviceName ? { deviceName: () => bindings.es_deviceName!() } : {}),
        ...(bindings.es_isHandheld ? { isHandheld: () => bindings.es_isHandheld!() } : {}),
        ...(bindings.es_language ? { language: () => bindings.es_language!() } : {}),
        ...(bindings.es_wsOpen && bindings.es_wsSend && bindings.es_wsClose ? {
            socket: {
                open: (url, onEvent) => {
                    const id = bindings.es_wsOpen!(url, onEvent);
                    return {
                        send: (data) => bindings.es_wsSend!(id, data),
                        close: (code, reason) => bindings.es_wsClose!(id, code, reason),
                    };
                },
            },
        } : {}),
        loadImagePixels: async (path) => {
            // The host decodes packaged paths; a CDN image is bytes the script brings,
            // from the hot-update cache when it is there, else from the network.
            let source: string | ArrayBuffer = path;
            if (/^https?:\/\//i.test(path)) {
                const cached = bindings.es_readCacheFile ? bindings.es_readCacheFile(cacheEntryName(path)) : null;
                if (cached) source = cached;
                else {
                    const got = await hostFetch(bindings, path, { responseType: 'arraybuffer' });
                    if (!got.ok || !got.arrayBuffer) throw new Error(`image fetch failed: ${path} (${got.status})`);
                    source = got.arrayBuffer;
                }
            }
            const decoded = bindings.es_loadImagePixels(source);
            if (!decoded) throw new Error(`image decode failed: ${path}`);
            return { width: decoded.width, height: decoded.height, pixels: new Uint8Array(decoded.pixels) };
        },
        ...(bindings.es_rasterizeGlyph ? { rasterizeGlyph: (request) => hostGlyph(bindings, request) } : {}),
        ...storage,
        ...(bindings.es_readCacheFile && bindings.es_writeCacheFile
            ? {
                readCacheFile: (key: string) => Promise.resolve(bindings.es_readCacheFile!(cacheEntryName(key))),
                writeCacheFile: (key: string, bytes: ArrayBuffer) => bindings.es_writeCacheFile!(cacheEntryName(key), bytes)
                    ? Promise.resolve()
                    : Promise.reject(new Error(`the host refused to cache ${key}`)),
            }
            : {}),
        registerInput: (sink) => {
            const generation = ++inputGeneration;
            listener = sink;
            return () => { if (generation === inputGeneration) listener = null; };
        },
        devicePixelRatio: () => bindings.es_devicePixelRatio?.() ?? 1,
        safeAreaInsets: () => bindings.es_safeAreaInsets?.() ?? { top: 0, bottom: 0, left: 0, right: 0 },
        // The host binds the whole Steam surface or none, so one probe decides.
        ...(bindings.es_steam_init
            ? {
                steam: {
                    init: (appId: number) => bindings.es_steam_init!(appId),
                    available: () => bindings.es_steam_available?.() ?? false,
                    identity: () => bindings.es_steam_identity?.() ?? { id: '', name: '' },
                    unlock: (id: string) => bindings.es_steam_unlock?.(id) ?? false,
                    unlocked: (id: string) => bindings.es_steam_unlocked?.(id) ?? false,
                    setStat: (n: string, v: number) => bindings.es_steam_setStat?.(n, v) ?? false,
                    getStat: (n: string) => bindings.es_steam_getStat?.(n) ?? 0,
                    store: () => bindings.es_steam_store?.() ?? false,
                    reset: () => bindings.es_steam_reset?.() ?? false,
                    onOverlay: (listener: (covered: boolean) => void) => {
                        scope.es_onSteamOverlay = (covered: boolean) => listener(covered);
                    },
                },
            }
            : {}),
        ...(bindings.es_setWindowSize
            ? { setWindowSize: (w: number, h: number) => bindings.es_setWindowSize!(w, h) }
            : {}),
        ...(bindings.es_pollGamepads
            // The standard layout is this bridge's contract, so it asserts 'standard'.
            ? {
                pollGamepads: () => bindings.es_pollGamepads!().map((pad) => ({
                    index: pad.index,
                    connected: pad.connected,
                    buttons: pad.buttons,
                    axes: pad.axes,
                    mapping: 'standard',
                })),
            }
            : {}),
        ...(audio ? { audio } : {}),
        ...(textEditor ? { textEditor } : {}),
        ...(channel ? { channel } : {}),
        ...lifecycle,
    };
}

function hostGlyph(bindings: NativeHostBindings, request: PlatformGlyphRequest): PlatformGlyph | null {
    const glyph = bindings.es_rasterizeGlyph!(request);
    if (!glyph) return null;
    return {
        pixels: new Uint8Array(glyph.pixels),
        width: glyph.width,
        height: glyph.height,
        advance: glyph.advance,
        bearingX: glyph.bearingX,
        bearingY: glyph.bearingY,
    };
}

/** A host without es_fetch answers 404, so remote groups just fail to resolve. */
function hostFetch(
    bindings: NativeHostBindings, url: string, options?: PlatformRequestOptions,
): Promise<NativeFetchResult> {
    if (typeof bindings.es_fetch !== 'function') {
        return Promise.resolve({ ok: false, status: 404, statusText: 'no network' });
    }
    return new Promise((resolve, reject) => {
        bindings.es_fetch!(
            {
                url,
                method: options?.method,
                headers: options?.headers,
                body: options?.body,
                responseType: options?.responseType,
            },
            (r) => {
                if (r.error) {
                    reject(new Error(r.error));
                    return;
                }
                resolve({
                    ok: r.ok,
                    status: r.status,
                    statusText: r.statusText,
                    headers: r.headers,
                    arrayBuffer: r.arrayBuffer,
                    text: r.text,
                });
            },
        );
    });
}

/** Undefined when the host bound no audio. Installs `es_onNativeAudioEnded`. */
function hostAudio(
    bindings: NativeHostBindings, scope: Record<string, unknown>,
): NativeAudioBridge | undefined {
    if (!hasAudioBindings(scope)) return undefined;
    let ended: Array<{ callback: (voiceId: number) => void; active: boolean }> = [];
    scope.es_onNativeAudioEnded = (voiceId: number): void => {
        let failed = false;
        let failure: unknown;
        for (const subscription of ended) {
            if (!subscription.active) continue;
            try { subscription.callback(voiceId); } catch (error) {
                if (!failed) { failed = true; failure = error; }
            }
        }
        if (failed) throw failure;
    };
    return {
        load: (bytes, stream) => bindings.es_audioLoad!(bytes, stream === true),
        unload: (id) => bindings.es_audioUnload!(id),
        play: (buf, vol, pan, loop, rate, loopStart, start, end, at) => bindings.es_audioPlay!(buf, vol, pan, loop, rate, loopStart ?? 0, start ?? 0, end ?? 0, at ?? 0),
        ...(bindings.es_audioTime ? { time: () => bindings.es_audioTime!() } : {}),
        stop: (v) => bindings.es_audioStop!(v),
        pause: (v) => bindings.es_audioPause!(v),
        resume: (v) => bindings.es_audioResume!(v),
        setVolume: (v, x) => bindings.es_audioSetVolume!(v, x),
        setPan: (v, x) => bindings.es_audioSetPan!(v, x),
        setLoop: (v, on) => bindings.es_audioSetLoop!(v, on),
        setRate: (v, x) => bindings.es_audioSetRate!(v, x),
        voiceState: (v) => bindings.es_audioVoiceState!(v),
        suspendAll: () => bindings.es_audioSuspendAll!(),
        resumeAll: () => bindings.es_audioResumeAll!(),
        onEnded: (callback) => {
            const subscription = { callback, active: true };
            ended = [...ended, subscription];
            return () => {
                if (!subscription.active) return;
                subscription.active = false;
                ended = ended.filter(entry => entry !== subscription);
            };
        },
        ...(bindings.es_audioSpectrum
            ? { spectrum: (bins: number) => bindings.es_audioSpectrum!(bins) }
            : {}),
    };
}

/** All-or-nothing: a partial binding would open a keyboard it cannot read. */
function hostTextEditor(
    bindings: NativeHostBindings,
    scope: Record<string, unknown>,
): NativeTextEditorBridge | undefined {
    if (!bindings.es_textEditor_focus || !bindings.es_textEditor_blur || !bindings.es_textEditor_write) {
        return undefined;
    }
    let subs: ((push: NativeTextEditorPush) => void)[] = [];
    scope.es_onNativeTextEditor = (push: NativeTextEditorPush): void => {
        for (const cb of subs) cb(push);
    };
    return {
        focus: (value, selectionStart, selectionEnd, multiline, maxLength, password) =>
            bindings.es_textEditor_focus!(value, selectionStart, selectionEnd, multiline, maxLength, password),
        blur: () => bindings.es_textEditor_blur!(),
        write: (value, selectionStart, selectionEnd) =>
            bindings.es_textEditor_write!(value, selectionStart, selectionEnd),
        subscribe: (handler) => {
            subs.push(handler);
            return () => { subs = subs.filter((s) => s !== handler); };
        },
    };
}

type NativeChannelPush =
    | { kind: 'reply'; id: number; ok: boolean; payload: string }
    | { kind: 'event'; name: string; payload: string };

/** Calls are numbered and answered through `es_onNativeMessage`; one refused at the
 *  door rejects at once, so no promise waits on a reply that cannot come. */
function hostChannel(
    bindings: NativeHostBindings,
    scope: Record<string, unknown>,
): NativeChannelBridge | undefined {
    if (!bindings.es_native_has || !bindings.es_native_call) return undefined;
    const pending = new Map<number, { method: string; resolve: (payload: string) => void; reject: (error: Error) => void }>();
    let subs: ((name: string, payload: string) => void)[] = [];
    let nextId = 1;
    scope.es_onNativeMessage = (push: NativeChannelPush): void => {
        if (push.kind === 'event') {
            for (const cb of subs) cb(push.name, push.payload);
            return;
        }
        const call = pending.get(push.id);
        if (!call) return;   // answered twice, or a reply to a realm that is gone
        pending.delete(push.id);
        if (push.ok) call.resolve(push.payload);
        else call.reject(new Error(`native "${call.method}" failed: ${push.payload || 'no reason given'}`));
    };
    return {
        has: (method) => bindings.es_native_has!(method),
        call: (method, args) => new Promise<string>((resolve, reject) => {
            const id = nextId++;
            pending.set(id, { method, resolve, reject });
            let started = false;
            try {
                started = bindings.es_native_call!(id, method, args);
            } finally {
                if (!started) pending.delete(id);
            }
            if (!started) reject(new Error(`native "${method}": nothing in this app answers to that name`));
        }),
        subscribe: (handler) => {
            subs.push(handler);
            return () => { subs = subs.filter((s) => s !== handler); };
        },
    };
}

function hostLifecycle(
    scope: Record<string, unknown>,
): Pick<NativeBridge, 'onShow' | 'onHide' | 'onMemoryWarning'> {
    const signal = (install: (fire: () => void) => void): ((cb: () => void) => () => void) => {
        let subs: (() => void)[] = [];
        install(() => { for (const cb of subs) cb(); });
        return (cb) => {
            subs.push(cb);
            return () => {
                subs = subs.filter((c) => c !== cb);
            };
        };
    };

    let onShow: (() => void) | undefined;
    let onHide: (() => void) | undefined;
    const subShow = signal((fire) => { onShow = fire; });
    const subHide = signal((fire) => { onHide = fire; });
    scope.es_onNativeVisibility = (visible: boolean): void => { (visible ? onShow : onHide)?.(); };

    return {
        onShow: subShow,
        onHide: subHide,
        onMemoryWarning: signal((fire) => { scope.es_onNativeMemoryWarning = fire; }),
    };
}

const STORAGE_FILE = 'estella-storage.json';

/**
 * The host's own store, else a JSON file written through on every mutation (saves
 * and settings, not bulk data), else memory. The file goes to the durable store; a
 * host with only the cache pair uses that, with a warning. An empty durable store
 * adopts a save that older builds left in the cache.
 */
function hostStorage(bindings: NativeHostBindings): Pick<
    NativeBridge, 'getStorageItem' | 'setStorageItem' | 'removeStorageItem' | 'storageKeys'
> {
    if (typeof bindings.es_getStorageItem === 'function') {
        return {
            getStorageItem: (key) => bindings.es_getStorageItem!(key),
            setStorageItem: (key, value) => bindings.es_setStorageItem?.(key, value),
            removeStorageItem: (key) => bindings.es_removeStorageItem?.(key),
            storageKeys: () => bindings.es_storageKeys?.() ?? [],
        };
    }

    const durable = typeof bindings.es_readDataFile === 'function'
        && typeof bindings.es_writeDataFile === 'function';
    const read = durable ? bindings.es_readDataFile! : bindings.es_readCacheFile;
    const write = durable ? bindings.es_writeDataFile! : bindings.es_writeCacheFile;

    const entries = new Map<string, string>();
    const persistent = typeof read === 'function' && typeof write === 'function';
    const adopt = (bytes: ArrayBuffer): boolean => {
        try {
            for (const [k, v] of Object.entries(JSON.parse(new TextDecoder().decode(bytes)) as Record<string, string>)) {
                entries.set(k, v);
            }
            return true;
        } catch {
            log.warn('native', 'stored data was unreadable — starting empty');
            return false;
        }
    };

    /** The save came from the cache and owes the durable store a copy. */
    let inherited = false;
    if (!persistent) {
        log.warn('native', 'host has no storage or file bindings — saves last only for this session');
    } else {
        if (!durable) {
            log.warn('native', 'host binds no durable store — saves go to its cache, which the platform may reclaim');
        }
        const own = read!(STORAGE_FILE);
        if (own) {
            adopt(own);
        } else if (durable) {
            // A player updating from a build that knew only the cache directory has
            // their save there; not looking would be the same as deleting it.
            const previous = bindings.es_readCacheFile?.(STORAGE_FILE) ?? null;
            if (previous && adopt(previous) && entries.size > 0) {
                inherited = true;
                log.info('native', 'adopted the save an earlier build left in the cache directory');
            }
        }
    }
    let failing = false;
    const flush = (): void => {
        if (!persistent) return;
        const stored = write!(STORAGE_FILE, JSON.stringify(Object.fromEntries(entries))) !== false;
        if (!stored && !failing) {
            log.error('native', 'the save could not be written — what changed since the last one that was is not on disk');
        }
        failing = !stored;
    };
    // Now, not at the next mutation: the cache copy is never read again and may be emptied.
    if (inherited) flush();
    return {
        getStorageItem: (key) => entries.get(key) ?? null,
        setStorageItem: (key, value) => { entries.set(key, value); flush(); },
        removeStorageItem: (key) => { entries.delete(key); flush(); },
        storageKeys: () => [...entries.keys()],
    };
}
