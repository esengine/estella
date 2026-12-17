// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    nativeGameRuntime.ts
 * @brief   Boot an exported project on the native (embedded-Dawn) host.
 *
 * The host binary carries this runtime, so an export is content only. Files arrive
 * through the host's `NativeBridge` and the native C++ core renders: there is no
 * wasm module and no canvas. The host calls {@link initNativeGame} once, then ticks the app.
 */

import { startDebugChannel } from './debugChannelHook';
import type { App, Plugin } from '../app/app';
import { initRuntime } from './runtimeLoader';
import { runGameStartup, type GameStartup } from './gameStartup';
import { createNativeApp } from '../ecs/bridge/nativeRuntime';
import { installNativePlatform, type NativeBridge } from '../platform/native';
import { platformReadTextFile } from '../platform';
import {
    loadPackagedAssetIndex, loadPackagedScenes, createPackagedAssetSource, applyAssetRefResolvers,
    packagedAppOptions, applyPackagedRenderDemand, packagedRuntimeInit, type PackagedGameConfig,
} from './packagedRuntime';
import { log } from '../util/logger';
import { warmShaders } from '../render/shaderWarmup';

export interface NativeGameOptions {
    /** Reuse registrations when an embedding host evaluates the project only once. */
    projectPlugin?: Plugin;
    /** The host's capability bridge (packaged files, image decode, input). */
    bridge: NativeBridge;
    /** Where the host installed its `es_*` bindings; the JS global by default. */
    scope?: Record<string, unknown>;
    /** Surface size in pixels — the camera's aspect comes from it. */
    width: number;
    height: number;
    /** Overrides the packaged config path (default `game.config.json`). */
    configPath?: string;
    /** Keep the host's boot screen visible while the game draws its warm-up frames. */
    setStartupCover?: (visible: boolean) => void;
}

export interface NativeGame {
    app: App;
    config: PackagedGameConfig;
}

export function initNativeGame(options: NativeGameOptions): Promise<NativeGame> {
    return runGameStartup(startup => bootNativeGame(options, startup));
}

async function bootNativeGame(options: NativeGameOptions, startup: GameStartup): Promise<NativeGame> {
    const { bridge, scope, width, height } = options;
    // The config is read before the app is made because shaders compile against what it declares; it is read
    // through the platform, so the platform goes in first.
    installNativePlatform(bridge);
    const config = JSON.parse(
        await platformReadTextFile(options.configPath ?? 'game.config.json'),
    ) as PackagedGameConfig;
    const app = startup.createApp(() => createNativeApp(bridge, scope, packagedAppOptions(config)));
    if (config.debugChannel) startDebugChannel(config.debugChannel);

    const index = await loadPackagedAssetIndex();
    const source = createPackagedAssetSource(index);
    applyAssetRefResolvers(app, source.resolveRef!);

    const selection = await loadPackagedScenes(config, index, 'main');

    await initRuntime({
        app,
        projectPlugin: options.projectPlugin,
        module: null,             // the engine core is native here
        source,
        manifest: index.model,
        catalog: index.catalog,
        remoteRoot: config.hotUpdate?.remoteRoot,
        persistUpdateKey: config.hotUpdate?.persistUpdateKey,
        ...selection,
        aspectRatio: height > 0 ? width / height : undefined,
        // Spread the projection rather than listing fields, so a new config field reaches every host.
        ...packagedRuntimeInit(config),
    });
    if (config.quality?.asyncShaderCompile && config.quality.prewarmShaders && options.setStartupCover) {
        options.setStartupCover(true);
        try {
            const warmed = await warmShaders(app, { timeoutMs: config.quality.prewarmTimeoutMs });
            if (warmed.diagnostic) log.warn('native', warmed.diagnostic);
        } catch (error) {
            log.warn('native', 'Shader warm-up failed', error);
        } finally {
            options.setStartupCover(false);
        }
    }
    applyPackagedRenderDemand(app, config);

    log.info('native', `game up — ${selection.scenes.length} scene(s), entry "${selection.firstScene}"`);
    return { app, config };
}
