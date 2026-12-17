// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { App, constructApp, createWebApp as _createWebApp, type Plugin, type WebAppOptions } from '../app/app';
import type { CppRegistry, ESEngineModule } from '../wasm';
import { assetPlugin } from '../asset';
import { prefabsPlugin } from '../prefab/prefabServer';
import { breakablePlugin } from '../breakable/breakable';
import { sceneManagerPlugin } from '../scene/scenePlugin';
import { seedEngineComponents } from '../ecs/component';
import { uiPlugins } from '../app/uiPlugins';
import { simulationBasePlugins, webBasePlugins, inBuildOrder } from '../app/pluginSets';
import { createFetchSideModuleHost, type SideModuleHost } from '../sideModules';
// Optional subsystems come from the entry, never imported here: a mini-game inlines the
// SDK, so anything reached from this file ships in every package (tools/check-core-carries-options.mjs).
import { entryPlugins } from './entryPlugins';


export interface CreateWebAppOptions extends WebAppOptions {
    /**
     * Base URL of the side-module artifacts (physics.wasm, spine38.js/.wasm, …) for fetch
     * realms; builds a fetch {@link SideModuleHost} when `sideModules` is absent. Realms
     * that inline their modules (playable, WeChat) pass `sideModules` instead.
     */
    wasmBaseUrl?: string;
}

const basePlugins = webBasePlugins();



export function createWebApp(module: ESEngineModule, options?: CreateWebAppOptions): App {
    // A host built here is this App's alone and ends with it; one passed in may serve others.
    const ownsSideModules = options?.sideModules ? options.ownsSideModules : Boolean(options?.wasmBaseUrl);
    const sideModules: SideModuleHost | undefined = options?.sideModules
        ?? (options?.wasmBaseUrl ? createFetchSideModuleHost(options.wasmBaseUrl) : undefined);
    // Ordered, not concatenated: where a plugin came from is not where it goes.
    const plugins = [...uiPlugins, ...inBuildOrder([...basePlugins, ...entryPlugins()]),
        ...(options?.plugins ?? [])];
    return _createWebApp(module, { ...options, sideModules, ownsSideModules, plugins });
}

export interface HeadlessAppOptions {
    plugins?: Plugin[];
    /** Optional-native-module acquirer (physics on the server). */
    sideModules?: SideModuleHost;
}

/** The simulation stack with no presentation plugins. */
export const headlessBasePlugins = (): Plugin[] => simulationBasePlugins();

/**
 * An App with the full simulation stack and no renderer, input or UI: the
 * authoritative-server shape, also used by workers and tests. Drive it with
 * {@link runHeadless} or `app.tick(dt)`.
 *
 * @beta Pre-1.0: the headless asset story (gameplay data without textures)
 * is still settling and may change this factory's options.
 */
export function createHeadlessApp(module: ESEngineModule, options?: HeadlessAppOptions): App {
    seedEngineComponents();
    return constructApp(app => {
        if (options?.sideModules) app.setSideModules(options.sideModules);
        const cppRegistry = new module.Registry() as unknown as CppRegistry;
        app.connectCpp(cppRegistry, module, { strict: true, ownedRegistry: true });

        // No corePlugin: it wires the render facades (ResourceManager, draw,
        // material, post-process) that only exist after initRenderer().
        app.addPlugin(assetPlugin);
        app.addPlugin(prefabsPlugin);
        app.addPlugin(breakablePlugin);
        app.addPlugin(sceneManagerPlugin);
        // A server steps what the client steps, entry-installed subsystems included.
        app.addPlugins(inBuildOrder([...headlessBasePlugins(), ...entryPlugins()]));
        if (options?.plugins) app.addPlugins(options.plugins);
    });
}

/**
 * Drives an app on a wall-clock interval, for hosts without requestAnimationFrame.
 * Delta is measured, so the fixed-step accumulator absorbs timer jitter. Returns a stop function.
 *
 * @beta Pre-1.0: paired with {@link createHeadlessApp}, evolves with it.
 */
export function runHeadless(app: App, options?: { fps?: number }): () => void {
    const intervalMs = 1000 / (options?.fps ?? 60);
    let last = Date.now();
    let ticking = false;
    const timer = setInterval(() => {
        if (ticking) return; // a slow async tick must not pile up re-entrantly
        const now = Date.now();
        const delta = (now - last) / 1000;
        last = now;
        ticking = true;
        void app.tick(delta).finally(() => { ticking = false; });
    }, intervalMs);
    return () => clearInterval(timer);
}
