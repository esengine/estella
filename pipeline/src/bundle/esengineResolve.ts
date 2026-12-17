// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    esengineResolve.ts
 * @brief   Resolving the `esengine` SDK for every export pipeline.
 *
 * Web and desktop keep esengine external, resolved by the page import map; WeChat and playable builds have no
 * import map and inline the SDK through an esbuild `alias`. Both read ESENGINE_SUBPATHS, so they agree.
 */
import path from 'node:path';
import type { Plugin } from 'esbuild';
import type { ModuleChoice } from '../project/format';
import { engineInstalls, engineModuleRefusalMessage } from './engineInstalls';
import { ESENGINE_SUBPATHS } from './engineSubpaths';

/** esengine left external (web / desktop import-map builds). */
export const ESENGINE_EXTERNAL = ['esengine', 'esengine/*'];

// check-import-map.mjs holds ESENGINE_SUBPATHS against sdk/package.json "exports".
export { ESENGINE_SUBPATHS, ENGINE_MODULES } from './engineSubpaths';

/**
 * esbuild `alias` resolving `esengine` and its subpaths to files under `sdkDir`, for inlined builds.
 * `mainEntry` picks the SDK build: 'index.js' (web, playable) or 'index.wechat.js'.
 */
export function esengineAlias(sdkDir: string, mainEntry = 'index.js'): Record<string, string> {
  const out: Record<string, string> = { esengine: path.join(sdkDir, mainEntry) };
  for (const [specifier, rel] of Object.entries(ESENGINE_SUBPATHS)) {
    out[specifier] = path.join(sdkDir, ...rel.split('/'));
  }
  return out;
}

/** In an inlined bundle, check script imports before esbuild resolves them to SDK files. */
export function excludedEngineImportsPlugin(choices: Readonly<Record<string, ModuleChoice>>): Plugin {
  return {
    name: 'estella-excluded-engine-imports',
    setup(build) {
      if (!Object.values(choices).includes('exclude')) return;
      build.onResolve({ filter: /^esengine\// }, ({ path: specifier }) => {
        if (choices[specifier] !== 'exclude') return;
        const [refusal] = engineInstalls({ choices, scriptImports: [specifier] }).refused;
        if (refusal) return { errors: [{ text: engineModuleRefusalMessage(refusal) }] };
      });
    },
  };
}
