// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    esbuildRuntime.ts
 * @brief   The single door to esbuild in the main process.
 *
 * esbuild snapshots ESBUILD_BINARY_PATH at module load and spawns that binary natively, which cannot read through
 * app.asar. A static `import 'esbuild'` evaluates before any env assignment, so it is loaded lazily here, after the
 * path points at the app.asar.unpacked copy. Pure Node: "packaged" means this module runs from inside an asar.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Esbuild = typeof import('esbuild');

let loaded: Promise<Esbuild> | null = null;

export function loadEsbuild(): Promise<Esbuild> {
  if (!loaded) {
    // import.meta.url, not __dirname: the main bundle is ESM (no __dirname),
    // and a typeof-guarded __dirname dodges the bundler's ESM rewrite.
    const here = path.dirname(fileURLToPath(import.meta.url));
    if (/app\.asar[\\/]/.test(here) && !process.env.ESBUILD_BINARY_PATH) {
      // The flat layout electron-builder packs and asarUnpacks (electron-builder.yml).
      const exe =
        process.platform === 'win32'
          ? path.join('@esbuild', `win32-${process.arch}`, 'esbuild.exe')
          : path.join('@esbuild', `${process.platform}-${process.arch}`, 'bin', 'esbuild');
      process.env.ESBUILD_BINARY_PATH = path
        .join(here, '..', 'node_modules', exe)
        .replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
    }
    loaded = import('esbuild');
  }
  return loaded;
}
