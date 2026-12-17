// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    host.ts
 * @brief   The realm-agnostic acquirer for optional native modules: one cached
 *          instance per id, over a realm-supplied {@link SideModuleInstantiator}.
 */
import { log } from '../util/logger';
import { instantiateWasmModule } from '../wasm/instantiateModule';
import { SIDE_MODULES, sideModuleDescriptor, type SideModuleDescriptor, type SideModuleId } from './registry';

/** The instantiated emscripten module. Consumers cwrap their own `_*` exports. */
export type SideModule = Record<string, unknown>;

export interface SideModuleHost {
    /** Instantiate `id` for this realm (cached); null if unavailable or it failed. */
    acquire(id: SideModuleId): Promise<SideModule | null>;
    /** The glue and binary `id` is instantiated from, for a worker to instantiate
     *  its own copy; absent where the realm has none to hand over. */
    source?(id: SideModuleId): Promise<SideModuleSource | null>;
    /** Tie something (e.g. a worker pool) to this host's life; runs at once if already disposed. */
    onDispose?(release: () => void): void;
    /**
     * Release cached instances and tied resources; later `acquire`s answer null.
     * Required: running workers are never collected and each holds a WebAssembly
     * memory, so a host dropped without this leaks them for the page's life.
     */
    dispose?(): void;
}

export interface SideModuleSource {
    readonly glueText: string;
    /** The global the glue defines its factory as. */
    readonly globalName: string;
    readonly wasmBytes: ArrayBuffer;
}

/** A realm's transport: turn a descriptor into an instantiated module. */
export type SideModuleInstantiator = (descriptor: SideModuleDescriptor, id: SideModuleId) => Promise<SideModule>;

/**
 * Thrown for a module the realm is not built to carry (a native host has no
 * `basis`, decoding KTX2 in C++), so it logs as info rather than a broken boot.
 */
export class SideModuleAbsent extends Error {
    constructor(id: SideModuleId, why: string) {
        super(`"${id}" is not part of this realm — ${why}`);
        this.name = 'SideModuleAbsent';
    }
}

/** A later acquire may retry a download the host could not complete. */
export class SideModuleDownloadError extends Error {}

/** Caches per id, failures as null too, so a missing artifact is not refetched every frame. */
export interface SideModuleHostOptions {
    /**
     * The transport uses the global `WebAssembly` (web fetch and embedded hosts).
     * Native and mini-game hosts must leave it off: iOS (QuickJS) and WeChat have
     * no such global.
     */
    requiresWebAssembly?: boolean;
}

export function createSideModuleHost(instantiate: SideModuleInstantiator, options: SideModuleHostOptions = {}): SideModuleHost {
    const cache = new Map<SideModuleId, Promise<SideModule | null>>();
    const releases: Array<() => void> = [];
    let disposed = false;
    const run = (release: () => void): void => {
        try { release(); } catch (e) { log.warn('sidemodule', 'a release tied to the module host failed', e); }
    };
    return {
        onDispose(release: () => void): void {
            if (disposed) run(release);
            else releases.push(release);
        },
        dispose(): void {
            if (disposed) return;
            disposed = true;
            // Last tied, first released: what was built on a module goes before the module's own entry.
            for (const release of releases.splice(0).reverse()) run(release);
            cache.clear();
        },
        acquire(id: SideModuleId): Promise<SideModule | null> {
            if (disposed) return Promise.resolve(null);
            const cached = cache.get(id);
            if (cached) return cached;
            const descriptor = sideModuleDescriptor(id);
            // On the web a side module is a WebAssembly binary; a page with none runs
            // the engine's JavaScript build, which carries the core and nothing beside
            // it. Said once, by name, instead of "WebAssembly is not defined".
            if (descriptor && options.requiresWebAssembly && typeof WebAssembly === 'undefined') {
                log.error('sidemodule', `"${id}" is a WebAssembly module and this host has no WebAssembly: `
                    + 'the engine runs as JavaScript here, and the features it provides are unavailable');
                const none = Promise.resolve(null);
                cache.set(id, none);
                return none;
            }
            const pending: Promise<SideModule | null> = descriptor
                ? instantiate(descriptor, id).catch((e: unknown) => {
                      if (e instanceof SideModuleDownloadError) cache.delete(id);
                      // Absent BY DESIGN is the answer null already means; only a
                      // module that was meant to be here is a failure to report.
                      if (e instanceof SideModuleAbsent) log.info('sidemodule', e.message);
                      else log.error('sidemodule', `failed to load "${id}" (${descriptor.file}) — ${howToFix(id, e)}`, e);
                      return null;
                  })
                // Projects name their own ids, so an unknown one is likely a typo: say so.
                : (log.warn('sidemodule', `no module named "${id}" is registered — a built-in id, or one `
                    + 'declared in .esengine/modules/<id>/module.json and picked up by the export'),
                   Promise.resolve(null));
            cache.set(id, pending);
            return pending;
        },
    };
}

/** The engine refused the memory: the artifact was found and compiled, so this is not a missing build. */
export function isOutOfWasmMemory(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /out of memory|cannot allocate wasm memory/i.test(message);
}

/**
 * Advice for a module that would not load: the build command for an engine
 * module, where the export looked for a project's own. Out of WebAssembly memory
 * gets neither, since the module is there.
 */
function howToFix(id: SideModuleId, error: unknown): string {
    if (error instanceof SideModuleDownloadError) return error.message;
    if (isOutOfWasmMemory(error)) {
        return 'the module is present, but this process has no WebAssembly memory left to start it: '
            + 'something is holding earlier instances (in the editor, restart it and report this)';
    }
    if (id in SIDE_MODULES) {
        return 'likely not built locally: run the matching wasm build (spine 4.2 = '
            + '`pnpm build -t spine`, others match their file name, `-t all` builds '
            + 'everything), then rebuild the editor';
    }
    return `this is a project module: check that .esengine/modules/${id}/ carries a build for `
        + 'this platform, and that the export staged it';
}

/** A factory produced by an emscripten `MODULARIZE` glue. */
export type EmscriptenFactory = (opts: Record<string, unknown>) => Promise<SideModule>;

/**
 * Run an emscripten factory with the bytes through `instantiateWasm`, so the glue
 * fetches nothing. That hook has no failure channel (a failed instantiation hangs
 * the factory promise), so it is raced against a reject gate.
 */
export function instantiateWithBytes(
    factory: EmscriptenFactory,
    wasmBytes: ArrayBuffer,
    extraOpts: Record<string, unknown> = {},
): Promise<SideModule> {
    return instantiateWasmModule(factory, imports => WebAssembly.instantiate(wasmBytes, imports), extraOpts);
}

/**
 * Instantiate emscripten glue text as an ES module via a blob URL. `EXPORT_ES6`
 * glue exports the factory as `default`; a named `EXPORT_NAME` glue leaves it
 * module-scoped, so `globalName` hoists it onto `globalThis` for one tick.
 */
export async function instantiateFromGlueText(
    glueText: string,
    wasmBytes: ArrayBuffer,
    descriptor: SideModuleDescriptor,
): Promise<SideModule> {
    const factory = await resolveFactory(glueText, descriptor);
    if (typeof factory !== 'function') {
        throw new Error(`side module "${descriptor.file}": glue exposed no factory`);
    }
    return instantiateWithBytes(factory as EmscriptenFactory, wasmBytes);
}

const HOIST_KEY = '__es_side_module_factory__';

async function resolveFactory(glueText: string, descriptor: SideModuleDescriptor): Promise<unknown> {
    const g = globalThis as Record<string, unknown>;
    const source = descriptor.globalName
        ? `${glueText};globalThis[${JSON.stringify(HOIST_KEY)}]=${descriptor.globalName};`
        : glueText;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
        const mod = (await import(/* @vite-ignore */ /* webpackIgnore: true */ url)) as { default?: unknown };
        if (descriptor.globalName) {
            const factory = g[HOIST_KEY];
            delete g[HOIST_KEY];
            return factory;
        }
        return mod.default;
    } finally {
        URL.revokeObjectURL(url);
    }
}
