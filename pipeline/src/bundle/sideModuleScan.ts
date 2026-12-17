// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    sideModuleScan.ts
 * @brief   Which optional wasm modules the content a package ships can ask for.
 *
 * Each rule is the export-time half of a runtime gate and calls the runtime's own predicate where one exists.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { statSync } from 'node:fs';
import { spineChoiceKey, type ModuleChoice } from '../project/format';
import type { PhysicsUsage } from '../assets/cookAssets';
import {
  SIDE_MODULES, SPINE_VERSIONS, spineModuleId, physics3dModuleId, getEditorType,
  type SideModuleId, type SpineVersion, type Physics3DBackend,
} from 'esengine';

export type { SpineVersion };
export { SIDE_MODULES, spineModuleId };

/** The module that reads a KTX2. */
const BASIS = 'basis';

/** Build targets for the require()-based side modules in build/wasm/wechat. */
export const WECHAT_MODULE_BUILD_TARGET: Record<string, string> = {
  physics: 'physics-wechat',
  physics3d: 'physics3d-wechat',
  'physics3d:physx': 'physics3d-physx-wechat',
  [BASIS]: 'basis-wechat',
  videodec: 'videodec-wechat',
  dragonbones: 'dragonbones-wechat',
  'spine:2.1': 'spine-wechat',
  'spine:3.8': 'spine-wechat',
  'spine:4.1': 'spine-wechat',
  'spine:4.2': 'spine-wechat',
  'spine:4.3': 'spine-wechat',
};

/** The same side modules without wasm SIMD, in build/wasm/quickgame beside the engine built that way. */
export const QUICKGAME_MODULE_BUILD_TARGET: Record<string, string> = Object.fromEntries(
  Object.entries(WECHAT_MODULE_BUILD_TARGET).map(([id, target]) => [id, target.replace(/-wechat$/, '-quickgame')]),
);

export interface CookEntryLike {
  path: string;
  sourcePath?: string;
  type?: string;
}

export interface SideModuleScanInput {
  physicsUsage: PhysicsUsage;
  cookEntries: readonly CookEntryLike[];
  /** Absolute dir `cookEntries[].path` resolve against. */
  stagedDir: string;
  /** Module ids the project forced in, from `forcedSideModules`: a module only a script reaches leaves no trace here. */
  forced?: readonly string[];
  /** Absent means Jolt. */
  physics3dBackend?: Physics3DBackend;
  /** From `moduleChoices`; read here for the Spine runtimes (`esengine/spine@<version>`). */
  choices?: Readonly<Record<string, ModuleChoice>>;
}

/** Why one Spine runtime is in a package or not, for the export to report. */
export interface SpineRuntimeDecision {
  version: SpineVersion;
  ships: boolean;
  /** `detected`: a shipped skeleton was exported from it. `included`/`excluded`: the project said so.
   *  `unused`: nothing needs it and nothing asked. */
  why: 'detected' | 'included' | 'excluded' | 'unused';
  /** Authored paths. */
  skeletons: readonly string[];
}

export interface SpineRuntimePlan {
  versions: readonly SpineVersion[];
  decisions: readonly SpineRuntimeDecision[];
  /** Runtimes the project excluded that shipped skeletons need; the export fails rather than ship silent skeletons. */
  refused: ReadonlyArray<{ version: SpineVersion; skeletons: readonly string[] }>;
}

/**
 * Which Spine runtimes a package carries: those its skeletons were exported from, plus what the project
 * included, minus what it excluded. Every target asks this one function, so a runtime cannot ship on one and be
 * missing on another. `include` is for skeletons only code loads.
 */
export function resolveSpineRuntimes(
  skeletons: ReadonlyMap<string, readonly string[]>,
  choices: Readonly<Record<string, ModuleChoice>> = {},
): SpineRuntimePlan {
  const moduleExcluded = choices['esengine/spine'] === 'exclude';
  const decisions: SpineRuntimeDecision[] = [];
  const refused: Array<{ version: SpineVersion; skeletons: readonly string[] }> = [];
  for (const version of SPINE_VERSIONS) {
    const used = skeletons.get(version) ?? [];
    const choice = moduleExcluded ? 'exclude' : (choices[spineChoiceKey(version)] ?? 'auto');
    if (choice === 'exclude') {
      decisions.push({ version, ships: false, why: 'excluded', skeletons: used });
      // The whole-module refusal is engineInstalls'; this names the runtime.
      if (used.length && !moduleExcluded) refused.push({ version, skeletons: used });
    } else if (choice === 'include') {
      decisions.push({ version, ships: true, why: used.length ? 'detected' : 'included', skeletons: used });
    } else {
      decisions.push({ version, ships: used.length > 0, why: used.length ? 'detected' : 'unused', skeletons: used });
    }
  }
  return { versions: decisions.filter((d) => d.ships).map((d) => d.version), decisions, refused };
}

export function spineRefusalMessage(r: { version: string; skeletons: readonly string[] }): string {
  const named = r.skeletons.slice(0, 3).join(', ') + (r.skeletons.length > 3 ? `, and ${r.skeletons.length - 3} more` : '');
  return `${spineChoiceKey(r.version)} is excluded in Project Settings, and this build ships `
    + `${r.skeletons.length} skeleton${r.skeletons.length === 1 ? '' : 's'} exported from Spine ${r.version} `
    + `(${named}). Set it to Auto or Include, or export those skeletons from a runtime the package carries.`;
}

export interface SideModulePlan {
  ids: Set<SideModuleId>;
  spine: SpineRuntimePlan;
  /** Every shipped skeleton by the runtime it was exported from. */
  skeletons: ReadonlyMap<SpineVersion, readonly string[]>;
}

const VERSION_PREFIXES: ReadonlyArray<readonly [string, SpineVersion]> = [
  ['4.3', '4.3'],
  ['4.2', '4.2'],
  ['4.1', '4.1'],
  ['3.', '3.8'],
  ['2.1', '2.1'],
];

function runtimeFor(reported: string): SpineVersion | null {
  for (const [prefix, version] of VERSION_PREFIXES) {
    if (reported.startsWith(prefix)) return version;
  }
  return null;
}

export function detectSpineVersionJson(json: string): SpineVersion | null {
  const m = json.match(/"spine"\s*:\s*"(\d+\.\d+)/);
  return m ? runtimeFor(m[1]) : null;
}

export function detectSpineVersion(data: Uint8Array): SpineVersion | null {
  return tryRead4xVersion(data) ?? tryRead3xVersion(data);
}

function readVarint(data: Uint8Array, offset: number): { value: number; bytesRead: number } {
  let value = 0, shift = 0, bytesRead = 0;
  do {
    const b = data[offset + bytesRead++];
    value |= (b & 0x7f) << shift;
    shift += 7;
    if (!(b & 0x80)) break;
  } while (shift < 35);
  return { value, bytesRead };
}

function tryRead4xVersion(data: Uint8Array): SpineVersion | null {
  if (data.length < 10) return null;
  let pos = 8;
  const { value: len, bytesRead } = readVarint(data, pos);
  pos += bytesRead;
  if (len <= 1 || pos + len - 1 > data.length) return null;
  const ver = new TextDecoder().decode(data.subarray(pos, pos + len - 1));
  return ver.startsWith('4.') ? runtimeFor(ver) : null;
}

function tryRead3xVersion(data: Uint8Array): SpineVersion | null {
  if (data.length < 4) return null;
  let pos = 0;
  const { value: hashLen, bytesRead: hb } = readVarint(data, pos);
  pos += hb;
  if (hashLen > 0) pos += hashLen - 1;
  if (pos >= data.length) return null;
  const { value: verLen, bytesRead: vb } = readVarint(data, pos);
  pos += vb;
  if (verLen <= 1 || pos + verLen - 1 > data.length) return null;
  const ver = new TextDecoder().decode(data.subarray(pos, pos + verLen - 1));
  return (ver.startsWith('3.') || ver.startsWith('2.')) ? runtimeFor(ver) : null;
}

/**
 * The union of optional modules any shipped document can ask for, not just the entry scene's: a scene switched
 * to later and a prefab spawned from script must find their modules too.
 */
export async function scanSideModuleIds(input: SideModuleScanInput): Promise<Set<SideModuleId>> {
  return (await planSideModules(input)).ids;
}

/** {@link scanSideModuleIds}, with the Spine decision and its evidence for the export to report and refuse on. */
export async function planSideModules(input: SideModuleScanInput): Promise<SideModulePlan> {
  const ids = new Set<SideModuleId>();

  for (const id of input.forced ?? []) ids.add(id as SideModuleId);
  if (input.physicsUsage.physics2d) ids.add('physics');
  if (input.physicsUsage.physics3d) ids.add('physics3d');
  // The backend picks the artifact, so a PhysX project never carries Jolt and the reverse.
  if (ids.delete('physics3d')) ids.add(physics3dModuleId(input.physics3dBackend));

  for (const e of input.cookEntries) {
    const lower = e.path.toLowerCase();
    if (/\.ktx2(\.bin)?$/.test(lower)) ids.add(BASIS);
    // Script-driven playback references cooked videos no component names.
    if (/\.esv(\.bin)?$/.test(lower)) ids.add('videodec');
    const editorType = getEditorType(e.sourcePath ?? e.path);
    if (editorType === 'dragonbones-skeleton' || editorType === 'dragonbones-atlas') ids.add('dragonbones');
  }
  const skeletons = await scanSpineSkeletons(input.cookEntries, input.stagedDir);
  const spine = resolveSpineRuntimes(skeletons, input.choices);
  for (const v of spine.versions) ids.add(spineModuleId(v));
  return { ids, spine, skeletons };
}

/**
 * The Spine runtime one skeleton file was exported from, read from its bytes; null for an atlas, an unreadable
 * file, or an unknown version. `named` is the path whose extension gives the format (a cooked copy may end in
 * `.bin`). The settings page reads it too, so both attribute skeletons alike.
 */
export async function spineSkeletonVersion(file: string, named: string = file): Promise<SpineVersion | null> {
  const ext = path.extname(named).toLowerCase();
  try {
    if (ext === '.skel') return detectSpineVersion(new Uint8Array(await readFile(file)));
    if (ext === '.json') return detectSpineVersionJson(await readFile(file, 'utf8'));
  } catch { /* unreadable; cookAssets already warned */ }
  return null;
}

/**
 * Each staged skeleton (authored path) by the Spine runtime it was exported for. A native host links one runtime,
 * so an export also checks a native template against this.
 */
export async function scanSpineSkeletons(
  cookEntries: readonly CookEntryLike[], stagedDir: string,
): Promise<Map<SpineVersion, string[]>> {
  const byVersion = new Map<SpineVersion, string[]>();
  for (const e of cookEntries) {
    if (e.type !== 'spine') continue;
    const v = await spineSkeletonVersion(path.join(stagedDir, e.path), e.sourcePath ?? e.path);
    if (!v) continue;
    const list = byVersion.get(v) ?? [];
    list.push(e.sourcePath ?? e.path);
    byVersion.set(v, list);
  }
  return byVersion;
}

/**
 * A `cp` filter over the engine's wasm dir keeping only the side modules in `needed`. Anything that is not a
 * known side-module artifact ships untouched.
 */
export function shipsSideModule(needed: readonly string[]): (src: string) => boolean {
  const keep = new Set(needed);
  const droppable = new Set<string>();
  for (const descriptor of Object.values(SIDE_MODULES)) {
    if (!keep.has(descriptor.file)) droppable.add(descriptor.file);
  }
  return (src: string) => {
    const base = path.basename(src);
    const dot = base.indexOf('.');
    if (dot < 0) return true;
    const stem = base.slice(0, dot);
    const ext = base.slice(dot).toLowerCase();
    if (ext !== '.js' && ext !== '.wasm') return true;
    return !droppable.has(stem);
  };
}

/**
 * The artifact base names `ids` resolve to. An unknown id is reported rather than skipped: a missing module is a
 * 404 the moment the content needs it.
 */
export function sideModuleFiles(
  ids: Iterable<SideModuleId>,
): { files: Array<{ id: SideModuleId; file: string }>; unknown: SideModuleId[] } {
  const files: Array<{ id: SideModuleId; file: string }> = [];
  const unknown: SideModuleId[] = [];
  for (const id of ids) {
    const descriptor = SIDE_MODULES[id as keyof typeof SIDE_MODULES];
    if (descriptor) files.push({ id, file: descriptor.file });
    else unknown.push(id);
  }
  return { files, unknown };
}

/**
 * The transcoder's bytes a package carries once it ships any KTX2, or undefined when the wasm dir has none. The
 * cook compares it with what compressing the art could save.
 */
export function textureDecoderBytes(wasmDir: string): number | undefined {
  const descriptor = SIDE_MODULES[BASIS as keyof typeof SIDE_MODULES];
  if (!descriptor) return undefined;
  try {
    return statSync(path.join(wasmDir, `${descriptor.file}.wasm`)).size;
  } catch {
    return undefined;
  }
}
