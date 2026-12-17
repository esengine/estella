// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    buildScripts.ts
 * @brief   Bundles a project's scripts for Play, with `esengine` left external.
 *
 * The play realm's import map resolves `esengine` to its own SDK instance, so the realm runs the shipped code
 * without a second copy of the engine.
 */
import type { BuildResult } from 'esbuild';
import { existsSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadEsbuild } from './esbuildRuntime';
import { explainBundleErrors, type BundleMessage } from './bundleDiagnostics';
import { officialPackagesPlugin } from './officialPackages';
import { projectSourcesPlugin } from './projectSourcesPlugin';

const EXTERNAL = ['esengine', 'esengine/*'];
const DEFAULT_ENTRY = 'src/main.ts';
const CACHE_DIR = '.esengine/cache';
const OUTPUT = 'scripts.mjs';

export interface BuildScriptsResult {
  ok: boolean;
  /** Absolute path to the bundled ESM, or null if the build failed. */
  outputPath: string | null;
  errors: string[];
  warnings: string[];
}

/** Bumped when what a build does changes in a way the stamp cannot see, so an older bundle is rebuilt. */
const STAMP_VERSION = 2;
const STAMP = 'scripts.stamp.json';

/** What a bundle was built from: enough to tell, without building, whether a build would give the same bytes. */
interface BuildStamp {
  version: number;
  esbuild: string;
  entry: string;
  packagesDir: string;
  /** Every file the bundle read, with its size and modification time. */
  inputs: Record<string, [number, number]>;
  warnings: string[];
}

/** The file an esbuild metafile input names, or null for one a plugin made up (a namespace, not a path). */
function inputFile(key: string): string | null {
  if (/^[A-Za-z]:[\\/]/.test(key)) return key;
  if (key.includes(':')) return null;
  return path.resolve(key);
}

async function signature(file: string): Promise<[number, number] | null> {
  try {
    const s = await stat(file);
    return [s.size, Math.round(s.mtimeMs)];
  } catch {
    return null;
  }
}

/** The stamp when the bundle on disk is still what building now would write; null when it must be built. */
async function currentStamp(stampPath: string, outputPath: string, want: Omit<BuildStamp, 'inputs' | 'warnings'>): Promise<BuildStamp | null> {
  if (!existsSync(outputPath)) return null;
  let stamp: BuildStamp;
  try {
    stamp = JSON.parse(await readFile(stampPath, 'utf8')) as BuildStamp;
  } catch {
    return null;
  }
  if (stamp.version !== want.version || stamp.esbuild !== want.esbuild
    || stamp.entry !== want.entry || stamp.packagesDir !== want.packagesDir) return null;
  const files = Object.entries(stamp.inputs);
  // In slices, so a project of thousands of scripts does not open thousands of files at once.
  for (let i = 0; i < files.length; i += 256) {
    const now = await Promise.all(files.slice(i, i + 256).map(([file]) => signature(file)));
    for (const [j, sig] of now.entries()) {
      const was = files[i + j]![1];
      if (!sig || sig[0] !== was[0] || sig[1] !== was[1]) return null;
    }
  }
  return stamp;
}

/**
 * Bundle `<root>/<entry>` to `<root>/.esengine/cache/scripts.mjs`. Never throws.
 * The editor asks at every Play, so the bundle is rebuilt only when a file it read (stamped beside it, a stat
 * each to check) or how it is built has changed.
 */
export async function buildProjectScripts(
  root: string,
  opts: { entry?: string; packagesDir: string },
): Promise<BuildScriptsResult> {
  const entryPath = path.join(root, opts.entry ?? DEFAULT_ENTRY);
  if (!existsSync(entryPath)) {
    return { ok: false, outputPath: null, errors: [`script entry not found: ${entryPath}`], warnings: [] };
  }
  const outputPath = path.join(root, CACHE_DIR, OUTPUT);
  const stampPath = path.join(root, CACHE_DIR, STAMP);
  try {
    const esbuild = await loadEsbuild();
    const want = { version: STAMP_VERSION, esbuild: esbuild.version, entry: entryPath, packagesDir: opts.packagesDir };
    const fresh = await currentStamp(stampPath, outputPath, want);
    if (fresh) return { ok: true, outputPath, errors: [], warnings: fresh.warnings };

    const result: BuildResult = await esbuild.build({
      entryPoints: [entryPath],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2020',
      external: EXTERNAL,
      // projectSourcesPlugin gives scripts the engine's exact trig, so Play and a package agree.
      plugins: [projectSourcesPlugin(root), officialPackagesPlugin(opts.packagesDir)],
      outfile: outputPath,
      sourcemap: true,
      write: true,
      metafile: true,
      logLevel: 'silent',
    });
    const warnings = result.warnings.map((w) => w.text);
    // esbuild also reads tsconfig.json and package.json without reporting them, and they decide how a file compiles.
    const files = new Set<string>([path.join(root, 'tsconfig.json'), path.join(root, 'package.json')]);
    for (const key of Object.keys(result.metafile?.inputs ?? {})) {
      const file = inputFile(key);
      if (file) files.add(file);
    }
    const inputs: Record<string, [number, number]> = {};
    for (const file of files) {
      const sig = await signature(file);
      if (sig) inputs[file] = sig;
    }
    await writeFile(stampPath, JSON.stringify({ ...want, inputs, warnings } satisfies BuildStamp));
    return {
      ok: true,
      outputPath,
      errors: explainBundleErrors(result.errors),
      warnings,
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
