// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The project's open data context for Play and mini-game export.
 *
 * The context runs in its own host runtime, so the bundle cannot depend on
 * `esengine`. Play evaluates it against a stand-in host, while exporters keep
 * the syntax floor and script format the device expects.
 *
 * Pure Node (esbuild + fs/path), no Electron imports.
 */
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { containsPath, realPathOf, resolveInside } from '../fs/pathSandbox';
import { loadEsbuild } from './esbuildRuntime';
import { officialPackagesPlugin } from './officialPackages';
import { explainBundleErrors, type BundleMessage } from './bundleDiagnostics';

export const OPEN_DATA_DIR = 'open-data';
const ENTRIES = ['index.ts', 'index.js'];
const CACHE_DIR = '.esengine/cache';
const OUTPUT = 'open-data.js';

export interface BuildOpenDataResult {
  ok: boolean;
  /** Absolute path to the bundle, or null when the project declares no context. */
  outputPath: string | null;
  errors: string[];
  warnings: string[];
}

/**
 * Bundle the context into the Play cache or beside the exported game.
 *
 * A project with no context directory is `ok` with a null path — most games have
 * none, and that is not a failure. Never throws.
 */
export async function buildOpenDataContext(root: string, opts: {
  packagesDir: string;
  export?: { outDir: string; target: string; minify: boolean };
  onStart?: () => void;
}): Promise<BuildOpenDataResult> {
  const sourceDir = path.join(root, OPEN_DATA_DIR);
  const entry = ENTRIES
    .map((f) => path.join(sourceDir, f))
    .find((f) => existsSync(f));
  try {
    const destination = opts.export;
    const outputPath = destination
      ? resolveInside(destination.outDir, path.join(OPEN_DATA_DIR, 'index.js'), 'build output')
      : path.join(root, CACHE_DIR, OUTPUT);
    if (destination && containsPath(realPathOf(sourceDir), realPathOf(outputPath))) {
      throw new Error(`Open data output ${outputPath} overlaps its project source.`);
    }
    if (!entry) {
      if (destination) await rm(outputPath, { force: true });
      return { ok: true, outputPath: null, errors: [], warnings: [] };
    }
    opts.onStart?.();
    const { build } = await loadEsbuild();
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      format: destination ? 'cjs' : 'iife',
      platform: 'browser',
      target: destination?.target ?? 'es2020',
      minify: destination?.minify ?? false,
      plugins: [{
        name: 'estella-open-data-context',
        setup(builder) {
          builder.onResolve({ filter: /^esengine(\/|$)/ }, ({ path: specifier, importer }) => ({
            errors: [{ text: `The open data context cannot import "${specifier}" (${path.relative(root, importer)}). Run engine code in the main game.` }],
          }));
        },
      }, officialPackagesPlugin(opts.packagesDir)],
      outfile: outputPath,
      sourcemap: false,
      write: true,
      logLevel: 'silent',
    });
    return {
      ok: true,
      outputPath,
      errors: explainBundleErrors(result.errors),
      warnings: result.warnings.map((w) => w.text),
    };
  } catch (err) {
    const e = err as { errors?: BundleMessage[]; warnings?: { text: string }[]; message?: string };
    return {
      ok: false,
      outputPath: null,
      errors: e.errors ? explainBundleErrors(e.errors) : [String(e.message ?? err)],
      warnings: e.warnings?.map((x) => x.text) ?? [],
    };
  }
}
