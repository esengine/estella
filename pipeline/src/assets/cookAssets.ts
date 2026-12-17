// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  cookAssets.ts
 * @brief Asset cook: stage the assets reachable from the entry scenes and write `assets.manifest.json`.
 *
 * Reachability walks the asset index's dependency graph (scanAssetDatabase), so the editor and the cook resolve
 * assets the same way. Assets nothing references are culled.
 */
import { MODEL_BAKES_FILE, bakesAtLoad, modelProductPaths, type ModelBakesFile, type ModelProductRole } from '../modeling/loadBakeFile';
import { isTextureRecipePath } from '../../../sdk/src/asset/textureRecipePath';
import { ENV_IMAGE_FIELDS } from './environmentFormat';
import { writeFile, mkdir, readFile, open } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { isInsideRoot } from '../fs/pathSandbox';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { scanAssetDatabase, type AssetEntry, type AssetIndex } from './assetDb';
import { packAtlas, decodePngImage, encodePagePng, type AtlasInputImage } from './atlasPacker';
import { tightOutline } from './tightOutline';
import { textureTrimmable, type TrimUser } from './atlasTrim';
import { atlasTextureSettingsKey, textureImportSettingsFrom } from '../../../sdk/src/asset/textureImportSettings';
import { readTextureCookSettings, textureUse } from '../project/importSettings';
import { audioLoadTypeOf } from './audioCook';
import {
  atlasPageAsksCompression, decideTextureCook, cookIntentDefeated, explainTextureCook, packsIntoAtlas, pngHeaderDimensions,
  type TextureCookDecision,
} from './textureCookDecision';
import { contentHashHex } from '../../../sdk/src/asset/contentHash';
import { getAssetTypeEntry } from '../../../sdk/src/assetTypes';
import { animatorMotionFile, findDocumentAsset, resolveDocumentRef } from '../../../sdk/src/asset/documentRef';
import { bitmapFontMetricsField, type BitmapFontDocument } from '../../../sdk/src/asset/bitmapFontDocument';
import { mapGroomAssetRefs } from '../../../sdk/src/groom/groomFormat';
import { mapWorldRuleAssetRefs } from '../../../sdk/src/worldgen/rulesAsset';
import { bakePlantLevels } from './plantLevels';
import { isSoundEventPath, mapSoundEventClipRefs } from '../../../sdk/src/audio/soundEventRefs';
import { isSpriteLibraryPath, mapSpriteLibraryTextureRefs } from '../../../sdk/src/spritelib/spriteLibraryRefs';
import { assetRefId } from '../../../sdk/src/asset/AssetRegistry';
import { parseTerrainTiles, terrainTileImageRefs, terrainTileSizeError } from '../../../sdk/src/terrain/tileDocument';
import { mapTerrainLayerTextureRefs } from '../../../sdk/src/terrain/layerRefs';
import { parseSceneJson, requireSupportedSceneDocument, requireUnambiguousSceneHierarchy } from '../../../sdk/src/scene/sceneFormat';
import type { SceneData } from '../../../sdk/src/scene/scene';
import { sceneUsesPhysics, sceneUses3DPhysics, type AuthoredPhysicsDocument } from '../../../sdk/src/runtime/scenePhysicsUsage';
import { collectSubsystems, isSubsystemDocument, recordSubsystemUsage, type Subsystem } from '../project/targetSupport';
import { addressableKeys } from './addressableRecord';
import { visitAnimatorClips } from './animatorRefs';
import { mapMaterialRefs } from './materialRefs';
import { validateTiledTileData } from '../../../sdk/src/tilemap/tiledData';
import { resolveAssetGroup, resolveAtlas, type AssetGroupsConfig } from '../../../sdk/src/asset/assetGroups';
import type { AddressableManifestAsset, AssetPackRef, BundleMode, StreamTailInfo } from '../../../sdk/src/asset/AddressableManifest';
import {
  readKtx2Layout, wantsMipChain, halveRgba, spliceMipChain,
} from './ktx2Mips';
import { cookCached } from './cookCache';
import { cookTexture, loadTextureEncoder, needsLosslessTextureCook, pngDimensions, fillClearTexels, fillsClearTexels, COMPRESSED_TARGETS, type BasisEncoderModule } from './textureCook';
import { meshTextureRoles } from './textureUsage';
import { numberTextures, preservedTextures } from './textureCookContext';
import { mapTileDocumentRefs, parseTileDocument, tileDocumentKind, type TileDocumentKind } from './tileDocuments';
import { cachedStreamTail, type StreamTail } from './streamTail';
import { matchScriptAssetRefs, scanScriptAssetRefs, unregisteredScriptRefs } from './scriptAssetRefs';
import { metaTypeFor } from './assetMeta';
import { META_EXT } from './contentPolicy';
import { maxBonesFor } from '../project/skinning';
import { MESH_MAX_BONES } from '../../../sdk/src/asset/meshFormat';
import { fitSkinToBudget } from '../../../sdk/src/asset/skinChunks';
import { readManifest } from '../project/readProject';
import { resolveScripts } from '../project/format';

const MANIFEST = 'assets.manifest.json';

/** `local` (main package), `lazy` (subpackage) or `remote` (CDN / hot-update). */
export type GroupDelivery = BundleMode;

/** One cooked asset in the ship manifest; the runtime AssetRegistry ignores the fields beyond the index entry. */
export interface CookManifestEntry extends AssetEntry {
  /** XXH64 (16 hex) of the exact bytes staged. */
  contentHash: string;
  size: number;
  /**
   * The logical project-relative path, kept when staging renames the file (`path`) or encoding swaps its extension.
   * Path-style references name this at runtime; a host maps it to `path`.
   */
  sourcePath: string;
  compressedFormats?: string[];
  sourceImageSize?: AddressableManifestAsset['sourceImageSize'];
  /** The small copy texture streaming fetches first (streamTail.ts). */
  streamTail?: StreamTailInfo;
  /** Added to the flat manifest when the export places these bytes in an asset pack. */
  pack?: AssetPackRef;
  /** Images only: why `compressedFormats` is present or absent, since each cause is fixed in a different place. */
  cook?: TextureCookDecision;
  /** `main` ships in the main package; any other group is delivered on demand. */
  group: string;
  /** Absent means `local`. */
  groupMode?: GroupDelivery;
  /**
   * Present when the texture was packed into an atlas page: `path` then points at the page file. Frame pixels are in
   * image space (y from the page top); the runtime derives uvOffset/uvScale from frame and page size.
   */
  atlas?: {
    page: number;
    frame: { x: number; y: number; width: number; height: number };
    pageWidth: number;
    pageHeight: number;
    /** Present when packed without its empty border (atlasTrim.ts): where `frame` lay in the image, and its size. */
    trim?: { x: number; y: number; sourceWidth: number; sourceHeight: number };
  };
}

/** Why an asset is in the build. Following `dependency` links via `via` ends at the seed that let it in. */
export type InclusionReason =
    /** An entry scene itself. */
    | 'entry'
    /** Referenced by another included asset (`via`). */
    | 'dependency'
    /** In a subpackage or remote group: delivered on demand, so nothing references it. */
    | 'group'
    /** In a group the project declared always-include. */
    | 'always-include'
    /** Addressed from code by a label on the asset. */
    | 'label'
    /** A locale table — loaded by code, so reachability would cull it. */
    | 'locale'
    /** A data asset (`.json`), named by the code that loads it. */
    | 'data'
    /** Named by a string literal in the project's scripts (`via` holds it). */
    | 'script';

export interface Inclusion {
  reason: InclusionReason;
  /** The referring asset's logical path, for `dependency`. */
  via?: string;
}

export interface CookManifest {
  version: string;
  entries: CookManifestEntry[];
}

/** The fields guaranteed when reading a flat cook manifest, including older exports. */
export type FlatCookEntry = Pick<CookManifestEntry, 'uuid' | 'path' | 'type'> & Partial<CookManifestEntry>;

/**
 * `.esengine/asset-groups.json`, or null when absent or unparseable; {@link resolveAssetGroup} then falls back to the
 * `remote/` and `subpackages/` folder-name convention.
 */
export async function loadAssetGroups(root: string): Promise<AssetGroupsConfig | null> {
  try {
    const raw = await readFile(path.join(root, '.esengine', 'asset-groups.json'), 'utf8');
    return JSON.parse(raw) as AssetGroupsConfig;
  } catch {
    return null;
  }
}

/**
 * Null for the main package. A vendor mounts this root (a WeChat subpackage names it in game.json), so delivery
 * fixes it rather than the layout, and a missing root is refused.
 */
export function groupRoot(name: string, delivery: GroupDelivery): string | null {
  if (delivery === 'lazy') return `subpackages/${name}`;
  if (delivery === 'remote') return `remote/${name}`;
  return null;
}

/** The build plays this sound or music recipe out (`bake: 'build'`) and ships the recording. */
const playedOutByBuild = (entry: { type: string; importer?: Record<string, unknown> }): boolean =>
  (entry.type === 'soundSource' || entry.type === 'musicSource') && entry.importer?.bake === 'build';

function caBaseFor(name: string, delivery: GroupDelivery): string {
  const root = groupRoot(name, delivery);
  return root ? `${root}/assets` : 'assets';
}

/** A path already under the group's root (the `subpackages/<name>/` convention) stays put. */
function underGroupRoot(rel: string, name: string, delivery: GroupDelivery): string {
  const root = groupRoot(name, delivery);
  if (!root || rel === root || rel.startsWith(`${root}/`)) return rel;
  return `${root}/${rel}`;
}


/** What cooking one asset reports, held apart so concurrent cooks merge in order. */
interface CookSink {
  warnings: string[];
  failed: string[];
  defeatedByFormat: string[];
  manifestEntries: CookManifestEntry[];
}

const pngSizeFromHeader = pngHeaderDimensions;

/** A PNG's width and height from its IHDR, reading only the header; null for anything else. */
async function pngHeaderSize(file: string): Promise<{ width: number; height: number } | null> {
  let handle;
  try {
    handle = await open(file, 'r');
    const header = new Uint8Array(24);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return pngSizeFromHeader(header.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** `fn` over `items` with at most `limit` running, results in the items' order. */
async function mapInOrder<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

const KTX2_SCHEME_ZSTD = 2;

/** Appends the extension if the path had none. */
function swapExt(p: string, ext: string): string {
  const cur = path.extname(p);
  return (cur ? p.slice(0, p.length - cur.length) : p) + ext;
}

/** A material's relative refs, rewritten to logical project paths (see {@link logicalRef}). */
function rewriteMaterialRefs(
  bytes: Uint8Array,
  matPath: string,
  byPath: Map<string, AssetEntry>,
): Uint8Array {
  const json: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  mapMaterialRefs(json, ref => logicalRef(ref, matPath, byPath));
  return new TextEncoder().encode(JSON.stringify(json, null, 2) + '\n');
}

/**
 * A document-relative ref as the logical project path a staged copy must carry, since content-addressed staging
 * loses the directory it resolved against. Paths outside `assets/` ship project-absolute ("/<logical>"); refs naming
 * no asset pass through.
 */
function logicalRef(ref: string, docPath: string, byPath: Map<string, AssetEntry>, first?: 'document' | 'project'): string;
function logicalRef(ref: unknown, docPath: string, byPath: Map<string, AssetEntry>, first?: 'document' | 'project'): unknown;
function logicalRef(ref: unknown, docPath: string, byPath: Map<string, AssetEntry>, first: 'document' | 'project' = 'document'): unknown {
  if (typeof ref !== 'string' || !ref || (ref.startsWith('/') && !/[?#]/.test(ref))) return ref;
  const target = findDocumentAsset(docPath, ref, file => byPath.get(file), first);
  if (!target) return ref;
  return target.path.startsWith('assets/') ? target.path : `/${target.path}`;
}

/** A bitmap font names its page image as a sibling in text; the staged copy names the project path. */
function rewriteFontRefs(
  bytes: Uint8Array,
  fntPath: string,
  byPath: Map<string, AssetEntry>,
): Uint8Array {
  const text = Buffer.from(bytes).toString('utf8');
  return new TextEncoder().encode(text.replace(
    /(\bpage\b[^\n]*\bfile=")([^"]+)(")/g,
    (whole, head: string, ref: string, tail: string) => {
      const logical = logicalRef(ref, fntPath, byPath);
      return typeof logical === 'string' ? `${head}${logical}${tail}` : whole;
    },
  ));
}

function rewriteBitmapFontDocument(bytes: Uint8Array, docPath: string, byPath: Map<string, AssetEntry>): Uint8Array {
  const font = JSON.parse(Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, '')) as BitmapFontDocument | null;
  if (!font) return bytes;
  const field = bitmapFontMetricsField(font);
  const metrics = font[field];
  if (typeof metrics !== 'string' || !metrics) return bytes;
  font[field] = logicalRef(resolveDocumentRef(docPath, metrics), '', byPath);
  return new TextEncoder().encode(JSON.stringify(font, null, 2) + '\n');
}

/** A groom names its curves file and each group's material beside it, which staging moves away. */
function rewriteGroomRefs(
  bytes: Uint8Array,
  docPath: string,
  byPath: Map<string, AssetEntry>,
): Uint8Array {
  const json: unknown = JSON.parse(Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, ''));
  mapGroomAssetRefs(json, ref => logicalRef(resolveDocumentRef(docPath, ref), '', byPath));
  return new TextEncoder().encode(JSON.stringify(json, null, 2) + '\n');
}

/** An animator controller names its clips as siblings; unrewritten, every state plays nothing after staging. */
function rewriteAnimatorRefs(
  bytes: Uint8Array,
  docPath: string,
  byPath: Map<string, AssetEntry>,
): Uint8Array {
  const json = JSON.parse(Buffer.from(bytes).toString('utf8'));
  visitAnimatorClips(json, (kind, holder) => {
    if (typeof holder.clip !== 'string') return;
    const file = animatorMotionFile(kind, holder.clip, docPath, candidate => byPath.get(candidate)?.type);
    if (file?.path) holder.clip = file.path.startsWith('assets/') ? file.path : `/${file.path}`;
  });
  return new TextEncoder().encode(JSON.stringify(json, null, 2) + '\n');
}

/** A baked environment names its images as siblings; unrewritten, the frame silently loses its reflections or sky. */
function rewriteEnvironmentRefs(
  bytes: Uint8Array,
  envPath: string,
  byPath: Map<string, AssetEntry>,
): Uint8Array {
  const json = JSON.parse(Buffer.from(bytes).toString('utf8')) as Record<string, unknown>;
  for (const field of ENV_IMAGE_FIELDS) {
    if (typeof json[field] === 'string') json[field] = logicalRef(json[field], envPath, byPath);
  }
  return new TextEncoder().encode(JSON.stringify(json, null, 2) + '\n');
}

function rewriteTilemapRefs(bytes: Uint8Array, docPath: string, kind: TileDocumentKind, byPath: Map<string, AssetEntry>): Uint8Array {
  const json = parseTileDocument(Buffer.from(bytes).toString('utf8'), kind);
  const staged = mapTileDocumentRefs(json, kind, (ref, _kind, first) => logicalRef(ref, docPath, byPath, first));
  return new TextEncoder().encode(JSON.stringify(staged, null, 2) + '\n');
}

/** Asset paths a staged document names that the package does not carry. Only known asset extensions count. */
function unresolvedDocumentRefs(
  docPath: string,
  text: string,
  shipped: ReadonlySet<string>,
): string[] {
  const missing = new Set<string>();
  for (const [, ref] of text.matchAll(/"([^"\n]{3,200})"/g)) {
    // By extension, not looksLikeAssetPath: that wants a directory, and a sibling ref has none.
    if (ref.includes('://') || !/\.[A-Za-z0-9]+$/.test(ref) || !getAssetTypeEntry(ref)) continue;
    // Refs are logical: a sibling is a sibling of the document's project path, not of its staged copy.
    if (!shipped.has(resolveDocumentRef(docPath, ref).replace(/^\//, ''))) missing.add(ref);
  }
  return [...missing];
}

export interface PhysicsUsage {
  readonly physics2d: boolean;
  readonly physics3d: boolean;
}

export interface CookResult {
  ok: boolean;
  /** Absolute. */
  outDir: string;
  /** Absolute manifest path, or null if not written. */
  manifestPath: string | null;
  included: string[];
  /** The same assets as `included`, by project-relative source path. */
  includedPaths: string[];
  /** Subsystem usage in staged documents when content analysis is requested. */
  subsystemUsage: ReadonlyMap<Subsystem, readonly string[]>;
  /** Solver requirements from staged scenes and prefabs, using the runtime's predicates. */
  physicsUsage: PhysicsUsage;
  /** The output file listing models the game bakes where it loads; absent when there are none. */
  modelBakes?: string;
  /** Shipped clips whose load type is not `auto`, by logical path. */
  audioLoadTypes: Record<string, 'streaming' | 'decompress'>;
  /**
   * Re-encoded clips by logical path: real length and the encoder's leading silence, in seconds. The runtime skips the
   * silence and loops at the real end, or a seamless WAV loop gains a gap once packaged.
   */
  audioEncoded: Record<string, { seconds: number; lead: number }>;
  /** Unreachable uuids, culled from the build. */
  unused: string[];
  /** By logical path. */
  inclusion: Record<string, Inclusion>;
  warnings: string[];
  /**
   * Reachable assets that could not be produced, as `<path>: <why>`. The runtime would fetch a path nothing staged,
   * so unlike `warnings` a caller must not ship these.
   */
  failed: string[];
}

/**
 * Gives a `.esshader` its derived WGSL twin; null without the converters. The specifier is a variable so bundlers
 * leave the module and its wasm alone; the cook sits at the same depth bundled or not, so one relative path works.
 */
let twinDeriver: Promise<((source: string) => Promise<string>) | null> | undefined;
function shaderTwinDeriver(): Promise<((source: string) => Promise<string>) | null> {
  twinDeriver ??= (async () => {
    try {
      // The packaged editor says where its converters are; a checkout finds them beside this file.
      const root = process.env.ESTELLA_SHADER_TWINS_ROOT;
      const specifier = root
        ? pathToFileURL(path.join(root, 'tools', 'lib', 'derivedTwin.mjs')).href
        : '../../../tools/lib/derivedTwin.mjs';
      return ((await import(/* @vite-ignore */ specifier)) as { withDerivedTwin: (source: string) => Promise<string> }).withDerivedTwin;
    } catch {
      return null;
    }
  })();
  return twinDeriver;
}

/** Every export target scans the startup script's folder, so each ships what the scripts name. */
async function projectScriptDirs(root: string): Promise<string[]> {
  try {
    const main = resolveScripts(await readManifest(root)).main;
    return main ? [path.posix.dirname(main.split(path.sep).join('/').split('\\').join('/'))] : [];
  } catch {
    return [];
  }
}

/** A PNG's tight outline (tightOutline.ts) rounded outward to five places. */
function pngOutline(key: string, png: Uint8Array): number[] | undefined {
  const size = pngSizeFromHeader(png);
  if (!size || size.width > 4096 || size.height > 4096) return undefined;
  try {
    const image = decodePngImage(key, png);
    const flat = image.rgba ? tightOutline(image.rgba, image.width, image.height) : null;
    if (!flat) return undefined;
    // Rounded away from the middle, so the rounded outline still contains the exact one.
    return flat.map((v) => (v < 0.5 ? Math.floor(v * 1e5) : Math.ceil(v * 1e5)) / 1e5);
  } catch {
    return undefined;
  }
}

/** Cooks the assets reachable from `entryScenes` into `outDir` (project-relative or absolute). */
export async function cookAssets(
  root: string,
  opts: {
    entryScenes: string[]; outDir: string;
    /** Share the current source index with world partitioning in the same export. */
    assetIndex?: AssetIndex;
    contentAddressed?: boolean; compressTextures?: boolean; atlasTextures?: boolean;
    /** Honor PNG Max Size without enabling GPU compression or loading Basis. */
    resizeTextures?: boolean;
    compressAudio?: boolean; transcodeVideo?: boolean;
    /** Selects each texture's per-platform Import Settings override (Default when absent). */
    platform?: string;
    /** The transcoder's bytes, which any KTX2 obliges the package to carry. */
    textureDecoderBytes?: number;
    /** Stage a small copy of each mesh surface texture (streamTail.ts). Worth it where files are fetched on demand
     *  (the web); a package downloaded whole only grows. */
    streamTails?: boolean;
    /** Script folders whose literals ship assets (scriptAssetRefs.ts). Absent: the startup script's folder; `[]`
     *  scans nothing. */
    scriptDirs?: string[];
    /** Leave out the products of model sources marked `bake: "load"` and list the sources for the game to bake. */
    modelRecipes?: boolean;
    /** Gather the modules needed to load the documents staged by this cook. */
    analyzeContent?: boolean;
  },
): Promise<CookResult> {
  const contentAddressed = opts.contentAddressed ?? false;
  const atlasTextures = opts.atlasTextures ?? false;
  const compressAudio = opts.compressAudio ?? false;
  const transcodeVideo = opts.transcodeVideo ?? false;
  const platform = opts.platform;
  // A skinned mesh built for more bones per draw than this platform allows is split again.
  const skinBudget = await readManifest(root).then((m) => maxBonesFor(m.features?.rendering?.skinning, platform)).catch(() => MESH_MAX_BONES);
  const streamTails = opts.streamTails ?? false;
  const index = opts.assetIndex ?? (await scanAssetDatabase(root, { write: false, adopt: false })).index;
  const recipeProducts = new Map<string, { model: string; role: ModelProductRole }>();
  const recipeTexts = new Map<string, string>();
  for (const entry of index.entries) {
    if (!opts.modelRecipes || entry.type !== 'modeling' || entry.importer?.bake !== 'load') continue;
    try {
      const raw = JSON.parse(await readFile(path.join(root, entry.path), 'utf8')) as unknown;
      if (!bakesAtLoad(raw)) continue;
      recipeTexts.set(entry.path, JSON.stringify(raw));
      for (const [role, product] of Object.entries(modelProductPaths(entry.path))) recipeProducts.set(product, { model: entry.path, role: role as ModelProductRole });
    } catch {
      continue;
    }
  }
  const modelBakes = new Map<string, Partial<Record<ModelProductRole, string>>>();
  const warnings: string[] = [];
  const failed: string[] = [];
  // A second gate behind the scanner, since bytes here become an artifact someone else runs. Warns, so a missing
  // asset says why.
  const inside = index.entries.filter((e) => {
    if (isInsideRoot(root, path.join(root, e.path))) return true;
    warnings.push(`${e.path}: resolves outside the project through a link — not shipped`);
    return false;
  });
  // A texture a component reads as numbers ships as Data whatever its Use says: cooked as a picture its clear texels
  // are filled, and a splatmap whose fourth weight is 0 loses its other three.
  const numbers = await numberTextures(root, inside);
  for (const texture of numbers) {
    warnings.push(`${texture}: read as numbers by a component but its Use is Colour — shipped as Data; set its Use to Data in Import Settings`);
  }
  const shippable = numbers.size === 0 ? inside
    : inside.map((e) => (numbers.has(e.path) ? { ...e, importer: { ...e.importer, use: 'data' } } : e));
  const byUuid = new Map(shippable.map((e) => [e.uuid, e]));
  const byPath = new Map(shippable.map((e) => [e.path, e]));
  const plantLevelsMade = new Map<string, Promise<{ mesh: string; level: number }[]>>();
  const groupsConfig = await loadAssetGroups(root);

  // The first way in is kept, since it is the shortest.
  const reachable = new Map<string, Inclusion>();
  let rejectedSceneIds: Set<string> | undefined;
  const seed = (uuid: string, how: Inclusion): void => {
    if (!rejectedSceneIds?.has(uuid) && !reachable.has(uuid)) {
      reachable.set(uuid, how);
    }
  };
  for (const scenePath of opts.entryScenes) {
    const entry = byPath.get(scenePath);
    if (!entry) {
      failed.push(`${scenePath}: required scene is missing from the asset index. Check the path and .meta file.`);
      continue;
    }
    if (entry.type !== 'scene') {
      failed.push(`${scenePath}: expected scene metadata, found "${entry.type}"`);
      // A rejected scene stays out even if another rule would include it.
      (rejectedSceneIds ??= new Set()).add(entry.uuid);
      continue;
    }
    seed(entry.uuid, { reason: 'entry' });
  }
  // Code names what follows rather than a scene, so reachability alone would cull it; it works in the editor, which
  // serves the whole project, and 404s only on a device. Non-local groups load on demand; a shared dep outside them
  // resolves to `main` and is not duplicated per subpackage.
  for (const e of shippable) {
    const group = resolveAssetGroup(e.path, groupsConfig);
    if (group.delivery !== 'local') seed(e.uuid, { reason: 'group' });
    else if (group.alwaysInclude) seed(e.uuid, { reason: 'always-include' });
    else if (e.labels?.length) seed(e.uuid, { reason: 'label' });
  }
  // Text carries keys, not paths, so no scene references a locale table.
  for (const e of shippable) {
    if (e.path.toLowerCase().endsWith('.eslocale')) seed(e.uuid, { reason: 'locale' });
  }
  for (const e of shippable) {
    if (e.type === 'json') seed(e.uuid, { reason: 'data' });
  }
  const scriptDirs = opts.scriptDirs ?? await projectScriptDirs(root);
  if (scriptDirs.length > 0) {
    const scriptRefs = await scanScriptAssetRefs(root, scriptDirs);
    const named = matchScriptAssetRefs(scriptRefs, shippable);
    const registered = new Set(index.entries.map((e) => e.path));
    const onDisk = (rel: string): boolean => metaTypeFor(rel) !== null && isInsideRoot(root, path.join(root, rel))
      && existsSync(path.join(root, rel)) && !existsSync(path.join(root, rel) + META_EXT);
    for (const rel of unregisteredScriptRefs(scriptRefs, registered, onDisk)) {
      warnings.push(`${rel}: a script names it and it has no .meta, so the project does not know it and it is not shipped; `
        + 'open the project in the editor once, or run `estella adopt <projectDir>`');
    }
    const byFolder = new Map<string, number>();
    for (const { uuid, via } of named) {
      if (reachable.has(uuid)) continue;
      seed(uuid, { reason: 'script', via });
      if (via.endsWith('/')) byFolder.set(via, (byFolder.get(via) ?? 0) + 1);
    }
    for (const [folder, n] of byFolder) {
      warnings.push(`scripts build paths under "${folder}" at run time, so all ${n} asset(s) there ship; `
        + 'name the files whole, or list them as alwaysInclude, to ship only what is used');
    }
  }
  // Map keys iterate in insertion order, including keys added during the walk: the transitive closure.
  for (const uuid of reachable.keys()) {
    const entry = byUuid.get(uuid);
    // A sound the build plays out ships its recording; its sources stay behind unless something else asks.
    if (entry && playedOutByBuild(entry)) continue;
    const from = entry?.path;
    for (const dep of index.deps[uuid] ?? []) seed(dep, { reason: 'dependency', via: from });
  }

  // Terrain reads individual samples. Tilemap loaders use whole images as
  // fixed grids or read individual tile images before building their own atlas.
  const included = [...reachable.keys()];
  const preserved = preservedTextures(shippable, index.deps, index.tiledExternalTilesetsByMap, included);
  const preservesImage = (uuid: string) => preserved.has(uuid);
  const externalTilesets = new Set(Object.values(index.tiledExternalTilesetsByMap ?? {}).flat());
  const terrainTiles = new Set(included.filter((uuid) => byUuid.get(uuid)?.type === 'terrain-tiles').flatMap((uuid) => index.deps[uuid] ?? []));

  const absOut = path.isAbsolute(opts.outDir) ? opts.outDir : path.join(root, opts.outDir);
  await mkdir(absOut, { recursive: true });

  // Compressing cannot save more than the art weighs, and one KTX2 obliges the package to carry the transcoder, so
  // art lighter than it ships raw. A project that authored a KTX2 pays either way.
  const textureSources = included
    .map((uuid) => byUuid.get(uuid))
    .filter((e): e is AssetEntry => e !== undefined && e.type === 'texture' && !recipeProducts.has(e.path));
  const authoredKtx2 = textureSources.some((e) => e.path.toLowerCase().endsWith('.ktx2'));
  const artBytes = textureSources.reduce((n, e) => {
    if (preservesImage(e.uuid)) return n;
    try { return n + statSync(path.join(root, e.path)).size; } catch { return n; }
  }, 0);
  const decoderBytes = opts.textureDecoderBytes;
  const decoderCanPay = decoderBytes === undefined || authoredKtx2 || artBytes > decoderBytes;
  const compressTextures = (opts.compressTextures ?? false) && decoderCanPay;
  if ((opts.compressTextures ?? false) && !decoderCanPay) {
    const kb = (n: number) => `${Math.round(n / 1024)}KB`;
    warnings.push(`textures ship raw: compressing every one of them could save at most `
      + `${kb(artBytes)}, and a package that holds a KTX2 carries a ${kb(decoderBytes!)} transcoder`);
  }

  let textureEnc: BasisEncoderModule | null = null;
  let encoderId = '';
  if (compressTextures) {
    ({ module: textureEnc, id: encoderId } = await loadTextureEncoder());
  }
  const encodedByUuid = new Map<string, { seconds: number; lead: number }>();
  let audioEnc: typeof import('./audioCook') | null = null;
  if (compressAudio) {
    audioEnc = await import('./audioCook');
  }
  let videoEnc: typeof import('./videoCook') | null = null;
  if (transcodeVideo) {
    videoEnc = await import('./videoCook');
  }

  const manifestEntries: CookManifestEntry[] = [];
  const staged = new Set<string>();  // staged output paths, for content-addressed dedup
  // Non-PNG images that asked for compression, reported in one line so they do not bury per-asset findings.
  const defeatedByFormat: string[] = [];
  const roles = await meshTextureRoles(root, shippable);
  const pageCompressedBy = (frame: AssetEntry): boolean =>
    atlasPageAsksCompression([readTextureCookSettings(frame.importer, platform).compress]);

  // ---- Auto-atlas (`<name>.atlas/` folder convention) -----------------------
  // Packed before staging; each frame's entry points its `path` at the page, which the rest of the cook treats as a
  // plain texture.
  const atlasPlan = new Map<string, NonNullable<CookManifestEntry['atlas']> & {
    pageOutRel: string; pageHash: string; pageSize: number; compressedFormats?: string[];
  }>();
  if (atlasTextures) {
    // An image loses its empty border only where every shipped user draws it as a whole sprite (atlasTrim.ts).
    const usersOf = new Map<string, string[]>();
    for (const uuid of included) {
      for (const dep of index.deps[uuid] ?? []) {
        let list = usersOf.get(dep);
        if (!list) usersOf.set(dep, (list = []));
        list.push(uuid);
      }
    }
    const userText = new Map<string, Promise<string | null>>();
    const trimmable = async (entry: AssetEntry): Promise<boolean> => {
      const users: TrimUser[] = [];
      for (const uuid of usersOf.get(entry.uuid) ?? []) {
        const user = byUuid.get(uuid);
        if (!user) return false;
        let text = userText.get(user.path);
        if (!text) userText.set(user.path, (text = readFile(path.join(root, user.path), 'utf8').catch(() => null)));
        users.push({ path: user.path, type: user.type, text: await text });
      }
      return textureTrimmable(entry, users);
    };
    const groups = new Map<string, AssetEntry[]>();
    for (const uuid of included) {
      const entry = byUuid.get(uuid);
      // Mesh UVs, material samplers and baked lightmaps address the whole texture.
      if (!entry || entry.type === 'scene') continue;
      if (!packsIntoAtlas({ path: entry.path, drawnIn3D: roles.has(uuid), preserved: preservesImage(uuid), use: entry.importer?.use })) continue;
      const dir = resolveAtlas(entry.path, groupsConfig)?.name ?? null;
      if (!dir) continue;
      let list = groups.get(dir);
      if (!list) groups.set(dir, (list = []));
      list.push(entry);
    }
    for (const [dir, entries] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const compatible = new Map<string, AtlasInputImage[]>();
      for (const entry of [...entries].sort((a, b) => a.path.localeCompare(b.path))) {
        try {
          const bytes = await readFile(path.join(root, entry.path));
          if (needsLosslessTextureCook(textureUse(entry.importer?.use), bytes)) continue;
          const image = decodePngImage(entry.path, bytes);
          const settings = textureImportSettingsFrom(entry.importer);
          image.wrap = settings?.wrap;
          image.trim = await trimmable(entry);
          if (fillsClearTexels(entry.importer, platform)) image.rgba = fillClearTexels(image) ?? image.rgba;
          const profile = atlasTextureSettingsKey(settings);
          let images = compatible.get(profile);
          if (!images) compatible.set(profile, images = []);
          images.push(image);
        } catch (err) {
          warnings.push(`${entry.path}: atlas decode failed, staging standalone — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const pages = [...compatible.values()].flatMap(images => packAtlas(images));
      for (let n = 0; n < pages.length; n++) {
        const page = pages[n];
        let pageBytes: Uint8Array;
        let pageExt = '.png';
        let compressedFormats: string[] | undefined;
        // A page of sprites on Auto ships as a PNG.
        const pageFrames = page.placements.map(p => byPath.get(p.key)).filter((e): e is AssetEntry => !!e);
        const requester = textureEnc && pageFrames.find(pageCompressedBy);
        if (textureEnc && requester) {
          const { srgb, mipmaps } = readTextureCookSettings(requester.importer, platform);
          pageBytes = await textureEnc.encodeToKtx2({
            type: textureEnc.ImageType.RGBA, data: page.rgba, width: page.width, height: page.height,
          }, { mode: 'uastc', srgb, mipmaps });
          pageExt = '.ktx2';
          compressedFormats = COMPRESSED_TARGETS;
        } else {
          pageBytes = encodePagePng(page);
        }
        const pageHash = contentHashHex(pageBytes);
        const { name: group, delivery } = resolveAssetGroup(`${dir}/`, groupsConfig);
        const caBase = caBaseFor(group, delivery);
        const pageOutRel = contentAddressed
          ? `${caBase}/${pageHash}${pageExt}`
          : underGroupRoot(`${dir}.page${n}${pageExt}`, group, delivery);
        const dst = path.join(absOut, pageOutRel);
        if (!staged.has(pageOutRel)) {
          await mkdir(path.dirname(dst), { recursive: true });
          await writeFile(dst, pageBytes);
          staged.add(pageOutRel);
        }
        for (const placement of page.placements) {
          atlasPlan.set(placement.key, {
            page: n,
            frame: { x: placement.x, y: placement.y, width: placement.width, height: placement.height },
            pageWidth: page.width,
            pageHeight: page.height,
            ...(placement.trim ? { trim: placement.trim } : {}),
            pageOutRel, pageHash, pageSize: pageBytes.byteLength, compressedFormats,
          });
        }
      }
    }
  }

  const terrainPngSizes = new Map<string, ReturnType<typeof pngDimensions>>();
  const sceneSubsystems = opts.analyzeContent ? new Map<string, Set<Subsystem>>() : undefined;
  const physicsUsage = { physics2d: false, physics3d: false };
  const recordPhysics = (file: string, doc: unknown): void => {
    const scene = doc as AuthoredPhysicsDocument | null | undefined;
    if (!/\.(?:esscene|esprefab)$/i.test(file) || !scene) return;
    if (!Array.isArray(scene.entities) && !Array.isArray(scene.overrides)) return;
    physicsUsage.physics2d ||= sceneUsesPhysics(scene);
    physicsUsage.physics3d ||= sceneUses3DPhysics(scene);
  };
  // ENCODER_PARALLELISM assets cook at once; reports merge back in `reachable` order, so the manifest and warnings
  // match a serial cook.
  const cookOne = async (uuid: string, { warnings, failed, defeatedByFormat,
                                         manifestEntries }: CookSink): Promise<void> => {
    const entry = byUuid.get(uuid);
    if (!entry) return;
    // An atlas frame's hash and size are its page's, the bytes actually served for this ref.
    const framePlan = atlasPlan.get(entry.path);
    if (framePlan) {
      const fg = resolveAssetGroup(entry.path, groupsConfig);
      // Recorded because the frame's own Compress row still reads as if it applied.
      const frameTex = readTextureCookSettings(entry.importer, platform);
      const frameCook = decideTextureCook({
        compressTextures, atlasTextures, inAtlas: true, raster: true,
        atlasPageCompressed: framePlan.compressedFormats !== undefined,
        compress: frameTex.compress, drawnIn3D: roles.has(entry.uuid), format: frameTex.format, size: null,
      });
      if (cookIntentDefeated(frameCook)) {
        warnings.push(`${entry.path}: ${explainTextureCook(frameCook)}`);
      }
      manifestEntries.push({
        uuid: entry.uuid,
        path: framePlan.pageOutRel,
        sourcePath: entry.path,
        type: entry.type,
        importer: entry.importer,
        ...(entry.labels?.length ? { labels: entry.labels } : {}),
        contentHash: framePlan.pageHash,
        size: framePlan.pageSize,
        group: fg.name,
        groupMode: fg.delivery,
        ...(framePlan.compressedFormats ? { compressedFormats: framePlan.compressedFormats } : {}),
        cook: frameCook,
        atlas: {
          page: framePlan.page,
          frame: framePlan.frame,
          pageWidth: framePlan.pageWidth,
          pageHeight: framePlan.pageHeight,
          ...(framePlan.trim ? { trim: framePlan.trim } : {}),
        },
      });
      return;
    }
    try {
      // ffmpeg reads a transcoded video itself, so it skips the eager read.
      const willTranscodeVideo =
        videoEnc != null && entry.type === 'video' && path.extname(entry.path).toLowerCase() !== '.esv';
      const source = willTranscodeVideo ? Buffer.alloc(0) : await readFile(path.join(root, entry.path));
      let data: Uint8Array = source;
      // Stage plain JSON for downstream exporters while retaining all other source bytes.
      if ((entry.type === 'scene' || entry.type === 'prefab') && source[0] === 0xef && source[1] === 0xbb && source[2] === 0xbf) {
        data = source.subarray(3);
      }
      // Validate the same bytes this cook will package, after reachability selects the scenes.
      let scene: SceneData | undefined;
      if (entry.type === 'scene') {
        scene = parseSceneJson(source.toString('utf8'));
        requireSupportedSceneDocument(scene);
        requireUnambiguousSceneHierarchy(scene);
      }
      let ext = path.extname(entry.path);
      const inferredPng = !ext && entry.type === 'texture' && pngSizeFromHeader(data) !== null;
      if (inferredPng) ext = '.png';
      // Played out here rather than on the device at each first run, where a theme costs seconds of a phone's CPU. It
      // is a `.wav` from here on and compressed as any recording is.
      if (playedOutByBuild(entry)) {
        const { makeSound, soundNeeds } = await import('../../../sdk/src/sound/soundWorker');
        const text = source.toString('utf8');
        const files: Record<string, ArrayBuffer> = {};
        for (const need of soundNeeds(text, entry.path)) {
          const bytes = await readFile(path.join(root, need));
          files[need] = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        }
        data = new Uint8Array(makeSound({ source: text, path: entry.path, files }));
        ext = '.wav';
      }
      // A picture recipe with `bake: 'build'` ships as the picture. One the build cannot draw (text, with no fonts
      // here) ships as its recipe and says so.
      if (entry.type === 'imageSource' && isTextureRecipePath(entry.path) && entry.importer?.bake === 'build') {
        try {
          const { drawImageFile } = await import('../image/imageFiles');
          data = (await drawImageFile(entry.path, (need) => readFile(path.join(root, need)))).png;
          ext = '.png';
        } catch (err) {
          warnings.push(`${entry.path}: the build did not draw it, so it ships as its recipe and is drawn on the device — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // A sprite picture gets its tight outline (tightOutline.ts) from the pixels before compression, shipped in its
      // import settings. Not for one drawn in 3D.
      let importer = entry.importer;
      if (entry.type === 'texture' && ext.toLowerCase() === '.png' && textureUse(entry.importer?.use) !== 'data' && !roles.has(entry.uuid)) {
        const outline = pngOutline(entry.path, data);
        if (outline) importer = { ...entry.importer, outline };
      }
      let tail: StreamTail | null = null;
      let compressedFormats: string[] | undefined;
      let sourceImageSize: CookManifestEntry['sourceImageSize'];
      let cook: TextureCookDecision | undefined;
      const preserveSamples = preservesImage(entry.uuid);
      // An authored single-level UASTC KTX2 gets the mip chain the device cannot generate, under its untouched level 0.
      const layout = textureEnc && !preserveSamples && entry.type === 'texture' && ext.toLowerCase() === '.ktx2' ? readKtx2Layout(data) : null;
      if (textureEnc && wantsMipChain(layout)) {
        const enc = textureEnc;
        const source = data;
        try {
          data = (await cookCached(root, [source, 'ktx2-mip-chain:2', encoderId], async () => {
            const decoded = await enc.transcodeKtx2ToRgba(source);
            const half = halveRgba(decoded.pixels, decoded.width, decoded.height, layout.srgb);
            const below = await enc.encodeToKtx2(
              { type: enc.ImageType.RGBA, data: half.rgba, width: half.width, height: half.height },
              {
                mode: 'uastc', srgb: layout.srgb, mipmaps: true, yFlip: false, uastcLevel: 0,
                supercompress: layout.scheme === KTX2_SCHEME_ZSTD,
              });
            return spliceMipChain(source, below);
          })).bytes;
        } catch (err) {
          warnings.push(`${entry.path}: ships its single level without mips — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // Every image takes the decision, not only those an encoder accepts: a JPEG whose Compress row reads On leaves
      // no other trace. The hash and name below reflect the encoded bytes.
      const fromRecipe = recipeProducts.get(entry.path);
      if (!fromRecipe && entry.type !== 'scene' && (inferredPng || getAssetTypeEntry(entry.path)?.contentType === 'image')) {
        const t = await cookTexture({
          root, path: entry.path, data, ext, importer: entry.importer, platform,
          encoder: textureEnc ? { module: textureEnc, id: encoderId } : null,
          compressTextures, atlasTextures, drawnIn3D: roles.has(entry.uuid),
          resizeTextures: opts.resizeTextures, preserveSamples,
        });
        data = t.data; ext = t.ext; cook = t.cook; compressedFormats = t.compressedFormats;
        sourceImageSize = t.sourceImageSize;
        warnings.push(...t.warnings);
        if (t.defeatedByFormat) defeatedByFormat.push(entry.path);
      }
      // Mesh previews use the shipped texture, whether imported as KTX2 or encoded by this cook.
      if (!fromRecipe && !preserveSamples && streamTails && roles.get(entry.uuid)?.has('surface')) {
        try {
          tail = await cachedStreamTail(root, data, ext, readTextureCookSettings(entry.importer, platform).srgb);
        } catch (err) {
          warnings.push(`${entry.path}: no small copy for streaming — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // Only WAV re-encodes; other audio formats are already compressed.
      if (audioEnc && ext.toLowerCase() === '.wav') {
        const settings = audioEnc.audioImportSettings(entry.importer);
        if (settings.compress) {
          const mp3 = await audioEnc.encodeWavToMp3(data, settings.bitrateKbps);
          if (mp3 && mp3.byteLength < data.byteLength) {
            const trim = audioEnc.encodedClipTrim(data);
            if (trim) encodedByUuid.set(entry.uuid, trim);
            data = mp3;
            ext = '.mp3';
          } else if (!mp3) {
            warnings.push(`${entry.path}: WAV parse failed — shipped raw`);
          }
        }
      }
      // `.esv` sources are already in the cooked format and pass through.
      let videoAudio: Uint8Array | null = null;
      if (willTranscodeVideo && videoEnc) {
        const settings = videoEnc.videoImportSettings(entry.importer);
        const res = await videoEnc.transcodeVideoForWasm(path.join(root, entry.path), settings);
        warnings.push(...res.warnings.map((w) => `${entry.path}: ${w}`));
        if (res.esv) {
          data = res.esv;
          ext = '.esv';
          videoAudio = res.audio;
        } else {
          throw new Error('video transcode failed — the original video cannot play on this target\'s WASM decoder');
        }
      }
      if (skinBudget < MESH_MAX_BONES && (entry.type === 'mesh' || ext.toLowerCase() === '.esmesh')) {
        try {
          const fitted = fitSkinToBudget(data, skinBudget);
          if (fitted) data = fitted;
        } catch (err) {
          warnings.push(`${entry.path}: not split for ${skinBudget} bones a draw — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (entry.type === 'material' || ext.toLowerCase() === '.esmaterial') {
        try {
          data = rewriteMaterialRefs(data, entry.path, byPath);
        } catch (err) {
          warnings.push(`${entry.path}: material ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // Bitmap fonts: wrappers and metrics both name siblings.
      if (ext.toLowerCase() === '.fnt' || ext.toLowerCase() === '.bmfont') {
        try {
          data = ext.toLowerCase() === '.bmfont' ? rewriteBitmapFontDocument(data, entry.path, byPath) : rewriteFontRefs(data, entry.path, byPath);
        } catch (err) {
          warnings.push(`${entry.path}: font ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (ext.toLowerCase() === '.esenv') {
        try {
          data = rewriteEnvironmentRefs(data, entry.path, byPath);
        } catch (err) {
          warnings.push(`${entry.path}: environment ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (entry.type === 'groom' || ext.toLowerCase() === '.esgroom') {
        try {
          data = rewriteGroomRefs(data, entry.path, byPath);
        } catch (err) {
          warnings.push(`${entry.path}: groom ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (entry.type === 'terrain-layer') {
        try {
          const layer: unknown = JSON.parse(Buffer.from(data).toString('utf8').replace(/^\uFEFF/, ''));
          let changed = false;
          mapTerrainLayerTextureRefs(layer, ref => {
            const resolved = logicalRef(ref, entry.path, byPath, 'project');
            changed ||= resolved !== ref;
            return resolved;
          });
          if (changed) data = new TextEncoder().encode(JSON.stringify(layer, null, 2) + '\n');
        } catch (err) {
          warnings.push(`${entry.path}: terrain layer ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (entry.type === 'world-rules') {
        try {
          const rules: unknown = JSON.parse(Buffer.from(data).toString('utf8').replace(/^\uFEFF/, ''));
          let changed = false;
          mapWorldRuleAssetRefs(rules, ref => {
            const resolved = logicalRef(ref, entry.path, byPath, 'project');
            changed ||= resolved !== ref;
            return resolved;
          });
          // Plants that name no cheaper mesh get generated levels (plantLevels.ts), baked beside the package's files.
          const levels = await bakePlantLevels(rules, async (ref) => {
            if (!/\.esmesh$/i.test(ref)) return null;
            try { return new Uint8Array(await readFile(path.join(root, ref.replace(/^\/+/, '')))); } catch { return null; }
          }, async (ref, bytes, mesh, level) => {
            const at = ref.replace(/^\/+/, '');
            if (staged.has(at)) return;
            staged.add(at);
            await mkdir(path.dirname(path.join(absOut, at)), { recursive: true });
            await writeFile(path.join(absOut, at), bytes);
            // Named after its source mesh, so the game finds it by path.
            const { name: levelGroup, delivery: levelDelivery } = resolveAssetGroup(at, groupsConfig);
            const meshEntry = byPath.get(mesh.replace(/^\/+/, ''));
            manifestEntries.push({
              uuid: `${meshEntry?.uuid ?? at}-level${level + 1}`, path: at, sourcePath: at, type: 'mesh',
              contentHash: contentHashHex(bytes), size: bytes.byteLength, group: levelGroup, groupMode: levelDelivery,
            });
          }, plantLevelsMade);
          warnings.push(...levels.warnings.map((w) => `${entry.path}: ${w}`));
          changed ||= levels.changed;
          if (changed) data = new TextEncoder().encode(JSON.stringify(rules, null, 2) + '\n');
        } catch (err) {
          warnings.push(`${entry.path}: world rule ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (entry.type === 'sound-event' || isSoundEventPath(entry.path)) {
        try {
          const event: unknown = JSON.parse(Buffer.from(data).toString('utf8').replace(/^\uFEFF/, ''));
          let changed = false;
          mapSoundEventClipRefs(event, ref => {
            const resolved = logicalRef(ref, entry.path, byPath, 'project');
            changed ||= resolved !== ref;
            return resolved;
          });
          if (changed) data = new TextEncoder().encode(JSON.stringify(event, null, 2) + '\n');
        } catch (err) {
          warnings.push(`${entry.path}: sound event ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (entry.type === 'sprite-library' || isSpriteLibraryPath(entry.path)) {
        try {
          const library: unknown = JSON.parse(Buffer.from(data).toString('utf8').replace(/^\uFEFF/, ''));
          let changed = false;
          mapSpriteLibraryTextureRefs(library, ref => {
            const resolved = logicalRef(ref, entry.path, byPath, 'project');
            changed ||= resolved !== ref;
            return resolved;
          });
          if (changed) data = new TextEncoder().encode(JSON.stringify(library, null, 2) + '\n');
        } catch (err) {
          warnings.push(`${entry.path}: sprite library ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (ext.toLowerCase() === '.esanimator') {
        try {
          data = rewriteAnimatorRefs(data, entry.path, byPath);
        } catch (err) {
          warnings.push(`${entry.path}: animator ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const tileKind = tileDocumentKind(entry.path, externalTilesets.has(entry.uuid));
      if (tileKind) {
        try {
          data = rewriteTilemapRefs(data, entry.path, tileKind, byPath);
        } catch (err) {
          warnings.push(`${entry.path}: tilemap ref rewrite failed — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // A shader needs a WGSL twin for WebGPU. A generated twin that no longer matches its GLSL is derived afresh; a
      // hand-written one is left as it is.
      if (ext.toLowerCase() === '.esshader') {
        const derive = await shaderTwinDeriver();
        if (derive) data = Buffer.from(await derive(Buffer.from(data).toString('utf8')), 'utf8');
      }
      if (ext.toLowerCase() === '.esshader' &&
          !Buffer.from(data).toString('utf8').includes('#pragma fragment wgsl')) {
        warnings.push(
          `${entry.path}: no WGSL twin, and it could not be derived from the GLSL here — this shader will not ` +
          'render on the WebGPU backend (export from the editor, which derives it, or add a `#pragma fragment wgsl` twin)',
        );
      }
      const hash = contentHashHex(data);
      // Content-addressed leaves (`<group root>/assets/<hash><ext>`) dedup and are cacheable forever. Scenes keep their
      // logical path, since they load by name and exporters transform them in place, so a scene cannot live in a group
      // root. A converted extensionless texture may share its stem with a named PNG.
      const { name: group, delivery } = resolveAssetGroup(entry.path, groupsConfig);
      const useCA = entry.type !== 'scene' && (contentAddressed || (inferredPng && ext !== '.png'));
      const stagedExt = inferredPng && ext === '.png' ? '' : ext;
      const caBase = caBaseFor(group, delivery);
      const outRel = entry.type === 'scene'
        ? swapExt(entry.path, ext)
        : useCA
          ? `${caBase}/${hash}${ext}`
          : underGroupRoot(swapExt(entry.path, stagedExt), group, delivery);
      if (entry.type === 'scene' && groupRoot(group, delivery)) {
        warnings.push(`${entry.path}: a scene ships in the main package — group '${group}' cannot carry it`);
      }
      const dst = path.join(absOut, outRel);
      if (fromRecipe) {
        modelBakes.set(fromRecipe.model, { ...modelBakes.get(fromRecipe.model), [fromRecipe.role]: outRel });
      } else if (!staged.has(outRel)) {
        staged.add(outRel);
        await mkdir(path.dirname(dst), { recursive: true });
        await writeFile(dst, data);
      }
      if (scene && sceneSubsystems && isSubsystemDocument(entry.path)) {
        sceneSubsystems.set(entry.path, collectSubsystems(scene));
        recordPhysics(entry.path, scene);
      }
      let streamTail: CookManifestEntry['streamTail'];
      if (tail) {
        const tailHash = contentHashHex(tail.bytes);
        const tailRel = useCA ? `${caBase}/${tailHash}${tail.ext}` : `${outRel}.tail${tail.ext}`;
        if (!staged.has(tailRel)) {
          staged.add(tailRel);
          await writeFile(path.join(absOut, tailRel), tail.bytes);
        }
        streamTail = {
          path: tailRel, size: tail.bytes.byteLength, contentHash: tailHash, width: tail.width,
          height: tail.height, fullWidth: tail.fullWidth, fullHeight: tail.fullHeight,
        };
      }
      if (terrainTiles.has(entry.uuid) && !fromRecipe) {
        const size = pngSizeFromHeader(data);
        if (size) terrainPngSizes.set(entry.uuid.toLowerCase(), size);
      }
      manifestEntries.push({
        uuid: entry.uuid,
        path: outRel,
        sourcePath: entry.path,
        type: entry.type,
        importer,
        ...(entry.labels?.length ? { labels: entry.labels } : {}),
        contentHash: hash,
        size: fromRecipe ? 0 : data.byteLength,
        group,
        groupMode: delivery,
        ...(compressedFormats ? { compressedFormats } : {}),
        ...(sourceImageSize ? { sourceImageSize } : {}),
        ...(cook ? { cook } : {}),
        ...(streamTail ? { streamTail } : {}),
      });
      // The audio track is its own entry (`<source path>.m4a`, uuid `<video uuid>-audio`). The flat layout appends
      // `.m4a` so it cannot collide with a real `.m4a` asset; content addressing hashes the audio's own bytes, so two
      // videos with the same footage keep their own soundtracks.
      if (videoAudio) {
        const audioHash = contentHashHex(videoAudio);
        const audioOutRel = useCA ? `${caBase}/${audioHash}.m4a` : `${outRel}.m4a`;
        if (!staged.has(audioOutRel)) {
          staged.add(audioOutRel);
          await writeFile(path.join(absOut, audioOutRel), videoAudio);
        }
        manifestEntries.push({
          uuid: `${entry.uuid}-audio`,
          path: audioOutRel,
          sourcePath: `${entry.path}.m4a`,
          type: 'audio',
          contentHash: audioHash,
          size: videoAudio.byteLength,
          group,
          groupMode: delivery,
        });
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      warnings.push(`copy failed ${entry.path}: ${why}`);
      failed.push(`${entry.path}: ${why}`);
    }
  };
  const sinks = await mapInOrder(included, textureEnc?.ENCODER_PARALLELISM ?? 1, async (uuid) => {
    const sink: CookSink = { warnings: [], failed: [], defeatedByFormat: [], manifestEntries: [] };
    await cookOne(uuid, sink);
    return sink;
  });
  for (const sink of sinks) {
    warnings.push(...sink.warnings);
    failed.push(...sink.failed);
    defeatedByFormat.push(...sink.defeatedByFormat);
    manifestEntries.push(...sink.manifestEntries);
  }
  manifestEntries.sort((a, b) => a.path.localeCompare(b.path));

  // A document naming a path the package lacks is a 404 the game shows as a missing texture or absent lighting, not
  // as an error, so check every shipped document.
  const shipped = new Set(manifestEntries.map((e) => e.sourcePath));
  const subsystemUsage = new Map<Subsystem, string[]>();
  let shippedKeys: ReturnType<typeof addressableKeys> | undefined;
  for (const entry of manifestEntries) {
    const type = getAssetTypeEntry(entry.sourcePath);
    const tileKind = tileDocumentKind(entry.sourcePath, externalTilesets.has(entry.uuid));
    if (type?.contentType !== 'json' && type?.contentType !== 'text' && !tileKind) continue;
    let text: string;
    try {
      text = (await readFile(path.join(absOut, entry.path))).toString('utf8');
    } catch { continue; }
    if (sceneSubsystems && isSubsystemDocument(entry.sourcePath)) {
      const sceneUsage = sceneSubsystems.get(entry.sourcePath);
      if (sceneUsage) recordSubsystemUsage(subsystemUsage, entry.sourcePath, sceneUsage);
      else {
        let doc: unknown;
        try { doc = JSON.parse(text); } catch { /* unreadable documents contribute no evidence */ }
        recordSubsystemUsage(subsystemUsage, entry.sourcePath, collectSubsystems(doc));
        recordPhysics(entry.sourcePath, doc);
      }
    }
    if (entry.type === 'terrain-tiles') {
      const keys = shippedKeys ??= addressableKeys(manifestEntries);
      try {
        const doc = parseTerrainTiles(JSON.parse(text));
        const resolveImage = (ref: string) => {
          const logical = ref.replace(/^\//, '');
          return keys.get(logical) ?? keys.get(assetRefId(logical) ?? logical);
        };
        for (const ref of terrainTileImageRefs(doc)) {
          if (/^(?:https?:)?\/\//i.test(ref)) continue;
          // Terrain opens project paths and asset ids through the runtime catalog.
          if (resolveImage(ref)) continue;
          failed.push(`${entry.sourcePath}: terrain image '${ref}' is not packaged`);
        }
        for (const tile of doc.tiles) {
          const image = resolveImage(tile.height);
          const size = image && terrainPngSizes.get(image.key);
          if (!size) continue;
          const imagePath = byUuid.get(image.key)?.path ?? tile.height;
          const error = terrainTileSizeError(`${tile.x}:${tile.z}`, imagePath, doc.tileSamples, size);
          if (error) failed.push(`${entry.sourcePath}: ${error}`);
        }
      } catch (error) {
        failed.push(`${entry.sourcePath}: ${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }
    if (tileKind) {
      const keys = shippedKeys ??= addressableKeys(manifestEntries);
      const missing = new Set<string>();
      try {
        const doc = parseTileDocument(text, tileKind);
        if (tileKind === 'tiled-map') validateTiledTileData(doc);
        mapTileDocumentRefs(doc, tileKind, (ref, kind, first) => {
          if (!ref || /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(ref)) return ref;
          const id = assetRefId(ref);
          const packaged = id ? keys.has(id) : findDocumentAsset(entry.sourcePath, ref, key => keys.get(key), first);
          if (!packaged) missing.add(`${entry.sourcePath}: ${kind} '${ref}' is not packaged`);
          return ref;
        });
      } catch (error) {
        missing.add(`${entry.sourcePath}: ${error instanceof Error ? error.message : String(error)}`);
      }
      failed.push(...missing);
      continue;
    }
    for (const ref of unresolvedDocumentRefs(entry.sourcePath, text, shipped)) {
      warnings.push(`${entry.sourcePath}: names '${ref}', which the package does not carry`);
    }
  }

  if (modelBakes.size > 0) {
    const models = [...modelBakes].sort(([a], [b]) => a.localeCompare(b)).map(([source, products]) => ({ source, text: recipeTexts.get(source)!, products }));
    await writeFile(path.join(absOut, MODEL_BAKES_FILE), JSON.stringify({ version: 1, models } satisfies ModelBakesFile));
  }
  const manifestPath = path.join(absOut, MANIFEST);
  await writeFile(
    manifestPath,
    JSON.stringify({ version: '1.0', entries: manifestEntries }, null, 2) + '\n',
  );

  const unused = index.entries.filter((e) => !reachable.has(e.uuid)).map((e) => e.uuid);
  const includedPaths = included.map((uuid) => byUuid.get(uuid)?.path).filter((p): p is string => p !== undefined);
  // Reported, not overridden: the author chose the file. Lightmaps are left out; the bake keeps them exact on purpose.
  const drawnRaw = compressTextures ? included.map((uuid) => byUuid.get(uuid)!)
    .filter((e) => e.type === 'texture' && roles.get(e.uuid)?.has('surface') && !atlasPlan.has(e.path)
      && readTextureCookSettings(e.importer, platform).compress === 'off') : [];
  if (drawnRaw.length) {
    let decoded = 0;
    for (const e of drawnRaw) {
      const size = await pngHeaderSize(path.join(root, e.path));
      if (size) decoded += size.width * size.height * 4 * 4 / 3;
    }
    warnings.push(`${drawnRaw.length} texture(s) a mesh draws ship as their original image (Compression: `
      + `Original image) — ${Math.round(decoded / 2 ** 20)} MiB of video memory decoded, where GPU `
      + `compressed would take about a quarter of it: ${drawnRaw.slice(0, 5).map((e) => e.path).join(', ')}`
      + `${drawnRaw.length > 5 ? ', …' : ''}`);
  }
  if (defeatedByFormat.length) {
    const shown = defeatedByFormat.slice(0, 3).join(', ');
    warnings.push(`${defeatedByFormat.length} image(s) ask to be compressed but are not PNG, so they `
      + `ship as they are — ${shown}${defeatedByFormat.length > 3 ? ', …' : ''}`);
  }
  // Keyed by logical path, which is what a reference names and a report reader recognises.
  const inclusion: Record<string, Inclusion> = {};
  for (const [uuid, how] of reachable) {
    const logical = byUuid.get(uuid)?.path;
    if (logical) inclusion[logical] = how;
  }
  const audioLoadTypes: Record<string, 'streaming' | 'decompress'> = {};
  for (const uuid of included) {
    const e = byUuid.get(uuid);
    const type = e?.type === 'audio' ? audioLoadTypeOf(e.importer) : null;
    if (e && type) audioLoadTypes[e.path] = type;
  }
  const audioEncoded: Record<string, { seconds: number; lead: number }> = {};
  for (const [uuid, trim] of encodedByUuid) {
    const e = byUuid.get(uuid);
    // Rounded to 10 µs, finer than a sample, to keep the config short.
    if (e && reachable.has(uuid)) audioEncoded[e.path] = { seconds: Math.round(trim.seconds * 1e5) / 1e5, lead: Math.round(trim.lead * 1e5) / 1e5 };
  }
  return {
    ok: failed.length === 0,
    outDir: absOut, manifestPath, included, includedPaths, subsystemUsage, physicsUsage, audioLoadTypes, audioEncoded, unused, warnings, failed,
    ...(modelBakes.size > 0 ? { modelBakes: MODEL_BAKES_FILE } : {}),
    inclusion,
  };
}
