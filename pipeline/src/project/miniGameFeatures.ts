// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  miniGameFeatures.ts
 * @brief What each mini-game host supports beyond the family's floor.
 *
 * The export profiles and the editor's packaging pages read the same table. A feature is listed only
 * on the host's published documentation or a device test, never a guess.
 */
import type { MiniGamePlatform } from './platforms';

export type MiniGameFeature =
  /** The loader takes a brotli `.wasm.br` path, so the package can ship the engine compressed (`packaging.compressWasm`). */
  | 'compressWasm'
  /** The host loads subpackages by name, so the engine binary can move out of the main package (`packaging.engineSubpackage`). */
  | 'engineSubpackage'
  /** The host runs a subpackage's entry on load, so the script bundle can ride in the engine's subpackage. */
  | 'scriptSubpackage'
  /** WeChat's EmscriptenGLX: GL calls batched inside the wasm (`platforms.wechat.emscriptenGLX`). */
  | 'emscriptenGLX'
  /** The host starts a worker from a package directory, so the engine's jobs run off the main thread. */
  | 'workers';

const FEATURES: Readonly<Record<MiniGamePlatform, readonly MiniGameFeature[]>> = {
  // WXWebAssembly takes `.wasm.br` from base library 2.14.0. scriptSubpackage: wx.loadSubpackage runs the root's game.js
  // (minigame/dev/guide/base-ability/subPackage/useSubPackage).
  wechat: ['compressWasm', 'engineSubpackage', 'scriptSubpackage', 'emscriptenGLX', 'workers'],
  // TTWebAssembly takes `.wasm.br` from base library 3.7.0.0. Not workers: tt.createWorker allows one worker and only
  // "serializable object" messages, which the job pool does not fit.
  douyin: ['compressWasm', 'engineSubpackage'],
  kuaishou: ['engineSubpackage'],
  bilibili: ['engineSubpackage'],
  quickgame: ['engineSubpackage'],
  alipay: ['engineSubpackage'],
  huawei: ['engineSubpackage'],
};

/** Whether a built-in mini-game host takes `feature`. A platform outside the family takes none of them. */
export function hasMiniGameFeature(platform: string, feature: MiniGameFeature): boolean {
  return (FEATURES as Readonly<Record<string, readonly MiniGameFeature[]>>)[platform]?.includes(feature) ?? false;
}

/** The built-in mini-game hosts that take `feature`, in the family's order. */
export function miniGamePlatformsWith(feature: MiniGameFeature): MiniGamePlatform[] {
  return (Object.keys(FEATURES) as MiniGamePlatform[]).filter((p) => FEATURES[p].includes(feature));
}
