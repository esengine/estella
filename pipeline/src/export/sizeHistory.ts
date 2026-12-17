// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sizeHistory.ts
 * @brief   What the last build of a target weighed, per file, so the next can say what moved.
 *
 * The record sits beside the project, not in the build, and carries the settings that decide size so a change of
 * compression does not read as a content regression.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BuildSizeEntry, BuildSizeReport } from './sizeReport';
import type { ExportPlatform } from '../project/platforms';
import type { WebpImages } from '../project/format';

/**
 * Build options that change what a package weighs without changing what is in it. Settings that ship different
 * content show up in the file diff instead.
 */
export interface SizeSettings {
  contentAddressed?: boolean;
  compressTextures?: boolean;
  compressAudio?: boolean;
  atlasTextures?: boolean;
  webpImages?: WebpImages;
  minify?: boolean;
  minifyScripts?: boolean;
  compileAllSystems?: boolean;
  sourcemap?: boolean;
  compressWasm?: boolean;
  engineSubpackage?: boolean;
  separateCdn?: boolean;
  profile?: string;
}

/**
 * What each packaging setting does to a measurement: the {@link SizeSettings} key recording it, `content` (the
 * file diff shows it), or `inert`. Exhaustive over `ProjectPackaging`, so no size lever goes unrecorded.
 */
export const PACKAGING_SIZE_ROLE: Readonly<Record<string, keyof SizeSettings | 'content' | 'inert'>> = {
    platform: 'inert',
    config: 'minify',
    sourceMaps: 'sourcemap',
    minifyScripts: 'minifyScripts',
    compileAllSystems: 'compileAllSystems',
    frameDebugger: 'content',
    openFolder: 'inert',
    orientation: 'inert',
    compressTextures: 'compressTextures',
    compressAudio: 'compressAudio',
    atlasTextures: 'atlasTextures',
    webpImages: 'webpImages',

    compressWasm: 'compressWasm',
    engineSubpackage: 'engineSubpackage',
    excludeScenes: 'content',
    modulesByPlatform: 'content',
    outDir: 'inert',
    sizeBudget: 'inert',
    appId: 'inert',
    icon: 'content',
    achievements: 'inert',
    // A logo is inlined into the page, so choosing one changes what ships.
    splash: 'content',
    platforms: 'content',
    profiles: 'profile',
    profile: 'profile',
    remoteRoot: 'inert',
};

export function sizeSettingsOf(opts: SizeSettings): SizeSettings {
    const keys: (keyof SizeSettings)[] = [
        'contentAddressed', 'compressTextures', 'compressAudio', 'atlasTextures', 'webpImages',
        'minify', 'minifyScripts', 'compileAllSystems', 'sourcemap', 'compressWasm', 'engineSubpackage', 'separateCdn', 'profile',
    ];
    const out: Record<string, unknown> = {};
    for (const k of keys) if (opts[k] !== undefined) out[k] = opts[k];
    return out as SizeSettings;
}

export interface SizeRecord {
  /** ISO timestamp. */
  at: string;
  platform: ExportPlatform;
  settings: SizeSettings;
  initialBytes: number;
  lazyBytes: number;
  remoteBytes: number;
  packageBytes: number;
  totalBytes: number;
  fileCount: number;
  /** Every shipped file, not just the largest: the next build diffs it. */
  files: BuildSizeEntry[];
}

export interface SizeChange {
  path: string;
  /** 0 when the file is gone. */
  bytes: number;
  /** 0 when the file is new. */
  wasBytes: number;
  /** Carried from the current build, so a grown file can say what pulled it in. */
  why?: BuildSizeEntry['why'];
}

export interface SizeComparison {
  /** When the build being compared against was made. */
  at: string;
  /** Settings that differ between the two builds; non-empty means the numbers are not like for like. */
  settingsChanged: string[];
  initialDelta: number;
  packageDelta: number;
  /** Biggest absolute change first, capped at {@link MOST_CHANGED}. */
  changes: SizeChange[];
}

export const MOST_CHANGED = 12;

const RECORD_VERSION = 1;

export function sizeRecordPath(projectRoot: string, platform: ExportPlatform): string {
  return path.join(projectRoot, '.esengine', 'build-size', `${platform}.json`);
}

export async function readSizeRecord(
  projectRoot: string, platform: ExportPlatform,
): Promise<SizeRecord | null> {
  try {
    const raw = JSON.parse(await readFile(sizeRecordPath(projectRoot, platform), 'utf8')) as
      { version?: number; record?: SizeRecord };
    return raw.version === RECORD_VERSION && raw.record ? raw.record : null;
  } catch {
    return null;  // Absent or unreadable: a first build.
  }
}

export async function writeSizeRecord(
  projectRoot: string, platform: ExportPlatform, record: SizeRecord,
): Promise<void> {
  const file = sizeRecordPath(projectRoot, platform);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ version: RECORD_VERSION, record }, null, 2) + '\n');
}

export function recordOf(
  report: BuildSizeReport, platform: ExportPlatform, settings: SizeSettings, files: readonly BuildSizeEntry[],
  at = new Date().toISOString(),
): SizeRecord {
  return {
    at, platform, settings,
    initialBytes: report.initialBytes,
    lazyBytes: report.lazyBytes,
    remoteBytes: report.remoteBytes,
    packageBytes: report.packageBytes,
    totalBytes: report.totalBytes,
    fileCount: report.fileCount,
    files: [...files],
  };
}

export function settingsDiff(before: SizeSettings, after: SizeSettings): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)] as (keyof SizeSettings)[]);
  return [...names].filter((name) => (before[name] ?? false) !== (after[name] ?? false)).sort();
}

export function compareSizes(previous: SizeRecord, current: SizeRecord): SizeComparison {
  const was = new Map(previous.files.map((f) => [f.path, f.bytes]));
  const changes: SizeChange[] = [];
  for (const file of current.files) {
    const before = was.get(file.path);
    if (before === file.bytes) { was.delete(file.path); continue; }
    changes.push({ path: file.path, bytes: file.bytes, wasBytes: before ?? 0, ...(file.why ? { why: file.why } : {}) });
    was.delete(file.path);
  }
  // Whatever is left was shipped last time and is not shipped now.
  for (const [p, bytes] of was) changes.push({ path: p, bytes: 0, wasBytes: bytes });
  changes.sort((a, b) => Math.abs(b.bytes - b.wasBytes) - Math.abs(a.bytes - a.wasBytes));
  return {
    at: previous.at,
    settingsChanged: settingsDiff(previous.settings, current.settings),
    initialDelta: current.initialBytes - previous.initialBytes,
    packageDelta: current.packageBytes - previous.packageBytes,
    changes: changes.slice(0, MOST_CHANGED),
  };
}
