// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.minigame.base.ts
 * @brief   ESEngine SDK — mini-game family entry, minus the optional subsystems.
 *          `index.minigame` is this plus every one of them; `index.minigame.lean`
 *          is this alone, for a package that imports back what its project uses.
 *
 *          For a vendor the engine does not ship. It installs no platform: there
 *          is no host until you name one. Boot shape:
 *
 *            import {
 *              installMiniGamePlatform, initMiniGameRuntime,
 *            } from 'esengine/minigame';
 *
 *            const profile = {
 *              id: 'myvendor',
 *              hostLabel: 'MyVendor',
 *              get global() { return myHostGlobal; },   // wx-shaped host API
 *            };
 *            installMiniGamePlatform(profile);
 *            await initMiniGameRuntime({
 *              engineFactory, engineWasmPath: 'wasm/esengine.wasm',
 *              sceneNames, firstScene, sideModuleFactories,
 *            });
 *
 *          The profile is data: everything comes from the normalized host global,
 *          so a vendor with WeChat's API shape and standard `WebAssembly` writes no
 *          methods. Override `instantiateWasm` only for a host with its own loader.
 *
 * @beta    Pre-1.0: the profile contract may still gain fields as vendors beyond
 *          WeChat are brought up against real devices.
 */
// The engine's components are registered by `installMiniGameEntry()`, which each
// entry built on this calls.

export * from './core';
export * from './runtime/webAppFactory';

export { MiniGamePlatformAdapter, installMiniGamePlatform } from './platform/minigame';
// The package's job workers, for the kinds its export carried: the generated entry calls it after the platform is installed.
export { installMiniGameWorkers } from './platform/minigame/workers';
export type {
    MiniGameProfile,
    MiniGameVendor,
    MiniGameGlobal,
    MiniGameCanvas,
    MiniGameImage,
    MiniGameFileSystemManager,
    MiniGameRequestOptions,
    MiniGameSystemInfo,
    MiniGameTouch,
    MiniGameTouchEvent,
    MiniGameKeyEvent,
    MiniGameStorageInfo,
    MiniGameInnerAudioContext,
    MiniGameSocketTask,
} from './platform/minigame';

export { initMiniGameRuntime, type MiniGameRuntimeConfig } from './runtime/miniGameRuntime';

// Exported so a profile can wrap or replace one rather than write it from scratch.
export type { VideoBackendContext } from './video/PlatformVideoBackend';
export { MiniGameAudioBackend } from './audio/MiniGameAudioBackend';
export { MiniGameSocket } from './net/MiniGameSocket';
export { createMiniGameSideModuleHost, type MiniGameSideModuleFactories, type MiniGameSideModuleBinary } from './sideModules';
