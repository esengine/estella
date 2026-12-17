// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  assetDb.ts
 * @brief The project asset index: a uuid→path registry and dependency graph read from the `.meta` sidecars.
 *
 * Written to `.esengine/cache/assets.json`. The editor's asset registry, the Content Browser and the cook all read it,
 * so assets resolve one way.
 */
import { readFile, writeFile, mkdir, readdir, stat, lstat, rename } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { existsSync, realpath } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { readAssetExcludedFolders, readTextInRoot } from '../project/readProject';
import { PROJECT_MANIFEST_FILE } from '../project/format';
import { isInsideRoot, realRootOf } from '../fs/pathSandbox';
import { mapLimit } from '../fs/mapLimit';
import { META_EXT, isContentDir, isContentFile, isExcludedByProject, isNonContentPath } from './contentPolicy';
import { adoptOrphan, metaTypeForFile } from './assetMeta';
import { canonicalMetaType, metaTypeForExt } from '../../../tools/assetMetaTable.js';
// Shared with the runtime so the dep scan finds references the way the loaders request them.
import { findDocumentAsset, isFileAssetRef, matchesAssetFieldType, resolveDocumentRef } from '../../../sdk/src/asset/documentRef';
import { bitmapFontMetricsField, type BitmapFontDocument } from '../../../sdk/src/asset/bitmapFontDocument';
import { registeredAssetFields } from '../../../sdk/src/asset/registeredAssetFields';
import { COMPONENT_META } from '../../../sdk/src/ecs/component.generated';
import { nestedPrefabPaths } from '../../../sdk/src/prefab/collect';
import { isPrefabEntry } from '../../../sdk/src/scene/sceneEntry';
import { visitDocumentComponents } from './documentComponents';
import { visitAnimatorClips } from './animatorRefs';
import { mapMaterialRefs } from './materialRefs';
import { canBeTiledExternalTileset, mapTileDocumentRefs, parseTileDocument, tileDocumentKind, TILED_MAP } from './tileDocuments';
import { assetRefId, localAssetPathWithoutSuffix, UUID_REF_PREFIX, UUID_V4_REGEX as UUID_V4 } from '../../../sdk/src/asset/AssetRegistry';
import { resolveMeshGI } from '../../../sdk/src/gi/meshGIAssets';
import { parseSpineAtlasPages } from '../../../sdk/src/spine/atlasPages';
import { dragonBonesAtlasImagePath } from '../../../sdk/src/dragonbones/atlasImagePath';
import { someRichTextImageRef } from './sceneRichTextRefs';
import { getEditorType } from '../../../sdk/src/assetTypes';
import { isTextureRecipePath } from '../../../sdk/src/asset/textureRecipePath';
import { parseTerrainTiles, terrainTileImageRefs } from '../../../sdk/src/terrain/tileDocument';
import { mapTerrainLayerTextureRefs } from '../../../sdk/src/terrain/layerRefs';
import { mapGroomAssetRefs } from '../../../sdk/src/groom/groomFormat';
import { isSoundEventPath, mapSoundEventClipRefs } from '../../../sdk/src/audio/soundEventRefs';
import { isSpriteLibraryPath, mapSpriteLibraryTextureRefs } from '../../../sdk/src/spritelib/spriteLibraryRefs';

const CACHE_DIR = '.esengine/cache';
const OUTPUT = 'assets.json';

export interface AssetEntry {
  uuid: string;
  path: string;
  type: string;
  importer?: Record<string, unknown>;
  labels?: string[];
  /** The uuid of the asset an import made this from (a model's mesh, material, clip, prefab): `source` in its `.meta`. */
  source?: string;
}

interface AssetMetaFields {
  uuid?: unknown;
  type?: unknown;
  importer?: unknown;
  source?: unknown;
  labels?: unknown;
}

function entryFromMeta(path: string, meta: AssetMetaFields | null): AssetEntry | undefined {
  if (typeof meta?.uuid !== 'string' || typeof meta.type !== 'string') return undefined;
  const labels = new Set<string>();
  if (Array.isArray(meta.labels)) {
    for (const raw of meta.labels) {
      const label = typeof raw === 'string' ? raw.trim() : '';
      if (label) labels.add(label);
    }
  }
  return {
    uuid: meta.uuid.toLowerCase(), path, type: canonicalMetaType(meta.type),
    importer: (meta.importer as Record<string, unknown>) ?? {},
    ...(typeof meta.source === 'string' ? { source: meta.source.toLowerCase() } : {}),
    ...(labels.size ? { labels: [...labels] } : {}),
  };
}

async function readIndexEntry(root: string, metaRel: string): Promise<{ entry: AssetEntry } | { warning: string }> {
  let meta: AssetMetaFields | null;
  try {
    meta = JSON.parse(await readTextInRoot(path.join(root, metaRel)));
  } catch (err) {
    return { warning: `${metaRel}: ${err instanceof Error ? err.message : String(err)}` };
  }
  const entry = entryFromMeta(metaRel.slice(0, -META_EXT.length), meta);
  return entry ? { entry } : { warning: `${metaRel}: missing uuid or type` };
}

/**
 * `deps` maps a document's uuid to the asset uuids it references (for delete detection and the cook). Same
 * `version`/`entries` shape as the engine's AssetManifest, extended.
 */
export interface AssetIndex {
  version: '1.0';
  /** Entries are ordered by project path. Incremental updates preserve that order. */
  entries: AssetEntry[];
  deps: Record<string, string[]>;
  /** External Tiled tilesets without the conventional .tsj suffix, by map UUID. */
  tiledExternalTilesetsByMap?: Record<string, string[]>;
  /** The content filter this index was built with; a cache may lack it. */
  assetExclude?: string[];
}

export interface ScanAssetsResult {
  ok: boolean;
  /** Absolute path to the written assets.json, or null if not written. */
  outputPath: string | null;
  index: AssetIndex;
  warnings: string[];
  /** Orphan content files the scan minted a `.meta` for this pass. */
  adopted: string[];
  /** Files re-minted this pass because another file had their uuid (see {@link resolveDuplicateUuids}). */
  reminted: string[];
  /** Per-phase wall time (ms), shown in the renderer boot profile. */
  timingMs?: { adopt: number; walk: number; deps: number; write: number; total: number; files: number };
}

/**
 * Two files sharing a uuid leave one out of the registry and silently resolve its refs to the other. The first in
 * path order keeps the uuid, so re-scans are stable; the rest are re-minted on disk. That is safe because no ref to
 * an ambiguous uuid resolved reliably, and a ref that now fails says so in diagnostics.
 */
async function resolveDuplicateUuids(
  root: string,
  entries: AssetEntry[],
  warnings: string[],
): Promise<string[]> {
  const owner = new Map<string, string>();
  const reminted: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const first = owner.get(entry.uuid);
    if (first === undefined) {
      owner.set(entry.uuid, entry.path);
      continue;
    }
    const fresh = randomUUID();
    try {
      const metaPath = path.join(root, `${entry.path}${META_EXT}`);
      const meta = JSON.parse(await readTextInRoot(metaPath)) as Record<string, unknown>;
      meta.uuid = fresh;
      await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    } catch (err) {
      warnings.push(
        `${entry.path}: shares its uuid with ${first} and could not be re-minted `
        + `(${err instanceof Error ? err.message : String(err)}) — it is not addressable`,
      );
      continue;
    }
    warnings.push(`${entry.path}: shared its uuid with ${first}; re-minted as ${fresh}`);
    entries[index] = { ...entry, uuid: fresh };
    owner.set(fresh, entry.path);
    reminted.push(entry.path);
  }
  return reminted;
}

/**
 * A link out of the project is never indexed: the cook ships what every indexed path reads, and a project is not
 * trusted input. A link that stays inside is an ordinary file.
 */
function leavesProject(root: string, dirent: Dirent, parent: string): boolean {
  return dirent.isSymbolicLink() && !isInsideRoot(root, path.join(parent, dirent.name));
}

/** Sidecars of present content files, project-relative with forward slashes. */
async function* walkMeta(root: string, rel = '', exclude?: readonly string[]): AsyncGenerator<string> {
  const abs = rel ? path.join(root, rel) : root;
  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return; // unreadable dir
  }
  const escaped = new Set<string>(), files = new Set<string>();
  const fileKey = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name;
  for (const e of entries) {
    if (leavesProject(root, e, abs)) escaped.add(e.name);
    else if (!e.isDirectory()) files.add(fileKey(e.name));
  }
  for (const e of entries) {
    if (escaped.has(e.name)) continue;
    if (e.isDirectory()) {
      if (!isContentDir(e.name, rel)) continue;
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (isExcludedByProject(relPath, exclude)) continue;
      yield* walkMeta(root, relPath, exclude);
    } else if (e.name.endsWith(META_EXT)) {
      // A sidecar may survive deletion or a partial import. Only content present inside the project can satisfy a reference.
      if (!files.has(fileKey(e.name.slice(0, -META_EXT.length)))) continue;
      yield rel ? `${rel}/${e.name}` : e.name;
    }
  }
}

/** Find content whose sidecar might need to be minted before indexing. */
async function* walkOrphanCandidates(
  root: string, rel: string, exclude: readonly string[],
): AsyncGenerator<string> {
  const abs = rel ? path.join(root, rel) : root;
  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return; // unreadable dir
  }
  // A regular sidecar with the exact name is already known to exist from readdir.
  // Case variants and links still go through adoptOrphan's filesystem checks.
  const sidecars = new Set<string>();
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith(META_EXT)) sidecars.add(e.name);
  }
  for (const e of entries) {
    if (leavesProject(root, e, abs)) continue;
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!isContentDir(e.name, rel)) continue;
      if (isExcludedByProject(relPath, exclude)) continue;
      yield* walkOrphanCandidates(root, relPath, exclude);
    } else if (isContentFile(e.name) && !sidecars.has(e.name + META_EXT)) {
      // The root thumbnail.png is the launcher cover, rewritten on every scene save; it is not an asset.
      if (relPath === 'thumbnail.png') continue;
      yield relPath;
    }
  }
}

// A skeletal atlas is the only thing naming its page images, so it is scanned or the cook ships an atlas that 404s.
const SKELETAL_ATLAS_TYPES = new Set(['spine-atlas', 'dragonbones-atlas']);

// A bitmap font is text naming its page image as a sibling, and nothing else names that image either.
const FNT_PAGE = /(?:^|\n)\s*page\b[^\n]*\bfile="([^"]+)"/g;
const BITMAP_FONT = metaTypeForExt('.fnt');

/**
 * JSON document types scanned for references, so the cook keeps what only they name. 'animation' covers .estimeline
 * and legacy .esanim metas; 'json' is a game's own data table, where a data-driven game holds `@uuid:` refs.
 */
const JSON_REF_TYPES = new Set([
  'scene', 'prefab', 'material', 'tileset', 'tilemap', 'animclip', 'animation', 'statemachine', 'behaviortree',
  'scriptgraph',
  'environment', 'animatorcontroller', 'avatar',
  'json', 'sound-event', 'world-rules', 'terrain-layer', 'terrain-layer-info', 'physical-material', 'sprite-library', 'terrain-tiles',
  // A groom names its curves file beside it, and each group its material.
  'groom',
]);

const isTextureRecipe = (e: { type: string; path: string }): boolean => e.type === 'imageSource' && isTextureRecipePath(e.path);
/** A clip that is a recipe names the recordings it plays (a sampled instrument's notes, a sample layer's file). */
const isAudioRecipe = (e: { type: string }): boolean => e.type === 'soundSource' || e.type === 'musicSource';

type RegisteredComponent = keyof typeof registeredAssetFields;
type RegisteredSlot = (typeof registeredAssetFields)[RegisteredComponent];
interface NamedCandidate { ref: string; component: RegisteredComponent }
interface TiledSourceCandidate { ref: string; tiledSource: true }
type RefCandidate = string | NamedCandidate | TiledSourceCandidate;

/** The parsed copy belongs to this scan. Move the value out so the generic string walk cannot count it a second time. */
function takeNamedCandidate(holder: Record<string, unknown>, key: string, component: RegisteredComponent, into: NamedCandidate[]): void {
  const ref = holder[key];
  if (typeof ref !== 'string') return;
  if (ref) into.push({ component, ref });
  delete holder[key];
}

/** Resolve UUIDs and paths against the project index, retaining the slot type for dual-purpose fields. */
function resolveCandidate(candidate: RefCandidate, resolvePath: (ref: string, slot?: RegisteredSlot) => string | null, known: ReadonlyMap<string, AssetEntry>): string | null {
  const ref = typeof candidate === 'string' ? candidate : candidate.ref;
  const id = assetRefId(ref);
  if (id === null) return resolvePath(ref, typeof candidate === 'object' && 'component' in candidate ? registeredAssetFields[candidate.component] : undefined);
  // Preserve missing explicit UUID edges for diagnostics. A bare scene entity ID is not an asset.
  return known.has(id) || (ref.startsWith(UUID_REF_PREFIX) && UUID_V4.test(id)) ? id : null;
}

/**
 * Unresolved candidates: `@uuid:` strings, bare uuids and path-like strings. Which are assets depends on the rest of
 * the project and is asked again on every scan, so candidates can be cached per document.
 */
function collectCandidates(value: unknown, into: Set<string>, documentType: string, named: NamedCandidate[]): void {
    if (typeof value === 'string') {
        if (assetRefId(value) || (!value.includes('://') && PATH_LIKE.test(value))) into.add(value);
        return;
    }
    if (Array.isArray(value)) {
        for (const v of value) collectCandidates(v, into, documentType, named);
        return;
    }
    if (value && typeof value === 'object') {
        const row = value as {
            type?: string; data?: Record<string, unknown>;
            componentType?: string; propertyName?: string; value?: unknown;
        };
        if (documentType === 'scene' || documentType === 'prefab') {
            const component = row.type === 'property' ? row.componentType : row.type;
            if (component && Object.hasOwn(registeredAssetFields, component)) {
                const name = component as RegisteredComponent;
                const key = registeredAssetFields[name].field;
                if (row.type === 'property' && row.propertyName === key) takeNamedCandidate(row, 'value', name, named);
                else if (row.data && row.type === name) takeNamedCandidate(row.data, key, name, named);
            }
        }
        someRichTextImageRef(row, documentType, ref => { into.add(ref); return false; });
        for (const v of Object.values(value)) collectCandidates(v, into, documentType, named);
    }
}

/** Reuse candidates while the file stamp matches, including edits that preserve mtime. */
const CANDIDATE_CACHE_VERSION = 17;
interface CandidateCache { version: number; files: Record<string, { size: number; mtimeMs: number; ctimeMs: number; type: string; c: RefCandidate[] }> }
const CANDIDATE_CACHE_FILE = path.join('.esengine', 'cache', 'ref-candidates.json');

async function readCandidateCache(root: string): Promise<CandidateCache> {
  try {
    const parsed = JSON.parse(await readFile(path.join(root, CANDIDATE_CACHE_FILE), 'utf8')) as CandidateCache;
    if (parsed.version === CANDIDATE_CACHE_VERSION && parsed.files) return parsed;
  } catch { /* none yet, or one that cannot be read: the documents are read */ }
  return { version: CANDIDATE_CACHE_VERSION, files: {} };
}

async function writeCandidateCache(root: string, cache: CandidateCache): Promise<void> {
  try {
    const file = path.join(root, CANDIDATE_CACHE_FILE);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(cache), 'utf8');
    await rename(tmp, file);
  } catch { /* a cache that cannot be written costs the next scan its reads */ }
}

/**
 * A string that ends in an extension could name a file. Most document strings are names or labels, and looking each
 * up in the path index would be most of the scan in a large project.
 */
const PATH_LIKE = /\.[a-z0-9]{1,16}(?:[?#].*)?$/i;

const SIBLING_REF_TYPES = new Set(['material', 'environment', 'animatorcontroller']);

/** Reads in flight during the meta-walk and dependency passes; serial reads are about five times slower on 800 files. */
const SCAN_IO_CONCURRENCY = 48;

async function adoptOrphans(root: string, exclude: readonly string[]): Promise<string[]> {
  const candidates: string[] = [];
  for await (const rel of walkOrphanCandidates(root, '', exclude)) candidates.push(rel);
  const results = await mapLimit(candidates, SCAN_IO_CONCURRENCY, async rel => {
    try {
      return { rel, status: await adoptOrphan(path.join(root, rel)) };
    } catch (error) {
      // Settle all writes before returning an error to a caller that may retry.
      return { error };
    }
  });
  const adopted: string[] = [];
  for (const result of results) {
    if ('error' in result) throw result.error;
    if (result.status === 'adopted') adopted.push(result.rel);
  }
  return adopted;
}

/**
 * Dependency edges for `targets` (default: every ref-carrying entry), resolved against all `entries`. Only strings
 * naming a real asset create edges. Returns a partial map (edge-bearing entries only) so an incremental scan can
 * merge it over the rest.
 */
async function computeDeps(
  root: string,
  entries: readonly AssetEntry[],
  { targets, onProgress, byPath: indexedPaths, previousTilesets = {}, removed }: {
    targets?: readonly AssetEntry[];
    onProgress?: (progress: ScanProgress) => void;
    byPath?: ReadonlyMap<string, AssetEntry>;
    previousTilesets?: Record<string, string[]>;
    removed?: ReadonlySet<string>;
  } = {},
): Promise<{ deps: Record<string, string[]>; warnings: string[]; tilesetsByMap: Record<string, string[]>; changedTilesets: string[] }> {
  const refEntries = (targets ?? entries).filter(
    // A texture that is a recipe names what it is drawn from: the pictures it lays in, its font files, the picture it is a map of.
    (e) => JSON_REF_TYPES.has(e.type) || e.type === BITMAP_FONT || e.type === 'mesh' || isTextureRecipe(e) || isAudioRecipe(e) || isSoundEventPath(e.path) || isSpriteLibraryPath(e.path)
      || SKELETAL_ATLAS_TYPES.has(getEditorType(e.path)),
  );
  // A content edit to an ordinary texture or audio file cannot add references.
  if (targets && refEntries.length === 0 && !Object.keys(previousTilesets).some(uuid => removed?.has(uuid))) {
    return { deps: {}, warnings: [], tilesetsByMap: previousTilesets, changedTilesets: [] };
  }
  const byPath = indexedPaths ?? new Map(entries.map(e => [e.path, e]));
  const byKey = new Map(entries.map(e => [e.uuid, e]));
  type DepResult = { uuid: string; refs: string[] } | { warning: string };
  // Reading one changed document is cheaper than loading and rewriting the whole cache.
  const cache = targets && refEntries.length === 1 ? null : await readCandidateCache(root);
  let cacheDirty = false;
  const seenFiles = new Set<string>();
  const candidatesOf = async (rel: string, type: string, parse: (text: string) => RefCandidate[]): Promise<RefCandidate[]> => {
    const file = path.join(root, rel);
    if (!cache) return parse(await readTextInRoot(file));
    seenFiles.add(rel);
    const info = await stat(file);
    const hit = cache.files[rel];
    if (hit && hit.type === type && hit.size === info.size && hit.mtimeMs === info.mtimeMs && hit.ctimeMs === info.ctimeMs) return hit.c;
    const c = parse(await readTextInRoot(file));
    cache.files[rel] = { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, type, c };
    cacheDirty = true;
    return c;
  };
  const tilesetsByMap = { ...previousTilesets };
  for (const uuid of removed ?? []) delete tilesetsByMap[uuid];
  const externalTilesets = new Set<string>();
  const jsonCandidates = (entry: AssetEntry, text: string, bitmapWrapper: boolean): RefCandidate[] => {
    const { path: rel, type } = entry;
    const tileKind = tileDocumentKind(rel, externalTilesets.has(entry.uuid));
    const json = tileKind ? parseTileDocument(text, tileKind) : JSON.parse(text);
    if (bitmapWrapper) {
      const wrapper = json as BitmapFontDocument | null;
      const metrics = wrapper?.[bitmapFontMetricsField(wrapper)];
      return typeof metrics === 'string' && metrics ? [metrics] : [];
    }
    const found = new Set<string>();
    const named: NamedCandidate[] = [];
    const sources: TiledSourceCandidate[] = [];
    if (tileKind) {
      mapTileDocumentRefs(json, tileKind, (ref, kind) => {
        if (ref && kind === 'tileset source') sources.push({ ref, tiledSource: true });
        else if (ref) found.add(ref);
        return ref;
      });
    }
    if (type === 'prefab') {
      if (typeof json?.basePrefab === 'string' && json.basePrefab) found.add(json.basePrefab);
      if (Array.isArray(json?.entities)) {
        for (const ref of nestedPrefabPaths(json.entities)) if (ref) found.add(ref);
      }
    } else if (type === 'scene' && Array.isArray(json?.entities)) {
      for (const entity of json.entities) if (isPrefabEntry(entity) && entity.prefab) found.add(entity.prefab);
    }
    if (type === 'scene' || type === 'prefab') {
      visitDocumentComponents(json, (component, data) => {
        const registered = Object.hasOwn(registeredAssetFields, component)
          ? registeredAssetFields[component as RegisteredComponent] : undefined;
        for (const { field } of COMPONENT_META[component]?.assetFields ?? []) {
          // Code registrations keep their type-aware resolution in the generic walk.
          if (field === registered?.field) continue;
          const ref = data?.[field];
          if (typeof ref === 'string' && ref) found.add(ref);
        }
      });
    }
    if (type === 'animatorcontroller') visitAnimatorClips(json, (kind, holder) => {
      if (kind === 'sprite' || kind === 'timeline') takeNamedCandidate(holder, 'clip', kind === 'sprite' ? 'SpriteAnimator' : 'TimelinePlayer', named);
    });
    if (type === 'terrain-tiles') {
      for (const ref of terrainTileImageRefs(parseTerrainTiles(json, rel))) found.add(ref);
    } else if (type === 'terrain-layer') {
      mapTerrainLayerTextureRefs(json, ref => { found.add(ref); return ref; });
    } else if (type === 'material') {
      mapMaterialRefs(json, ref => {
        if (assetRefId(ref) || !/^[a-z][a-z0-9+.-]*:/i.test(ref)) found.add(ref);
        return ref;
      });
    } else if (type === 'groom') {
      mapGroomAssetRefs(json, ref => { found.add(ref); return ref; });
    } else if (type === 'sound-event' || isSoundEventPath(rel)) {
      mapSoundEventClipRefs(json, ref => { found.add(ref); return ref; });
    } else if (type === 'sprite-library' || isSpriteLibraryPath(rel)) {
      mapSpriteLibraryTextureRefs(json, ref => { found.add(ref); return ref; });
    } else {
      collectCandidates(json, found, type, named);
    }
    return [...found, ...named, ...sources];
  };
  const jsonRefs = (entry: AssetEntry, bitmapWrapper = false) => {
    const cacheType = externalTilesets.has(entry.uuid) ? `${entry.type}:tiled-tileset` : entry.type;
    return candidatesOf(entry.path, cacheType, text => jsonCandidates(entry, text, bitmapWrapper));
  };
  const mapRefs = new Map<string, Promise<RefCandidate[]>>();
  const changedMaps = refEntries.filter(entry => TILED_MAP.test(entry.path));
  if (changedMaps.length > 0 && entries.some(canBeTiledExternalTileset)) {
    // Only a map's source field makes a JSON file an external tileset; the dependency pass reuses these candidates.
    const sets = await mapLimit(changedMaps, SCAN_IO_CONCURRENCY, async entry => {
      const reading = jsonRefs(entry);
      mapRefs.set(entry.path, reading);
      const uuids = new Set<string>();
      for (const candidate of await reading.catch(() => [])) {
        if (typeof candidate !== 'object' || !('tiledSource' in candidate)) continue;
        const id = assetRefId(candidate.ref);
        const source = id === null
          ? findDocumentAsset(entry.path, candidate.ref, file => byPath.get(file), 'document')
          : byKey.get(id);
        if (source && canBeTiledExternalTileset(source)) uuids.add(source.uuid);
      }
      return [...uuids].sort();
    });
    for (const [i, uuids] of sets.entries()) {
      const uuid = changedMaps[i].uuid;
      if (uuids.length) tilesetsByMap[uuid] = uuids;
      else delete tilesetsByMap[uuid];
    }
  }
  for (const uuids of Object.values(tilesetsByMap)) for (const uuid of uuids) externalTilesets.add(uuid);
  const changedTilesets: string[] = [];
  if (targets && (externalTilesets.size > 0 || Object.keys(previousTilesets).length > 0)) {
    const oldRoles = new Set(Object.values(previousTilesets).flat());
    const paths = new Set(refEntries.map(entry => entry.path));
    for (const uuid of new Set([...oldRoles, ...externalTilesets])) {
      if (oldRoles.has(uuid) === externalTilesets.has(uuid)) continue;
      changedTilesets.push(uuid);
      const entry = byKey.get(uuid);
      if (entry && !paths.has(entry.path)) refEntries.push(entry);
    }
    if (changedTilesets.length) refEntries.sort((a, b) => a.path.localeCompare(b.path));
  }
  const dependenciesOf = async (entry: AssetEntry): Promise<DepResult> => {
    const editorType = getEditorType(entry.path);
    const isSpineAtlas = editorType === 'spine-atlas';
    const skeletalAtlas = SKELETAL_ATLAS_TYPES.has(editorType);
    const isBitmapFont = entry.type === BITMAP_FONT;
    const bitmapWrapper = isBitmapFont && path.extname(entry.path).toLowerCase() === '.bmfont';
    // These loaders resolve against the document without guessing a project-relative address.
    const documentRelative = bitmapWrapper || skeletalAtlas || entry.type === 'groom';
    const tileKind = tileDocumentKind(entry.path, externalTilesets.has(entry.uuid));
    const preferSibling = isBitmapFont || SIBLING_REF_TYPES.has(entry.type) || tileKind === 'tiled-map' || tileKind === 'tiled-tileset';
    const lookup = (ref: string, slot?: RegisteredSlot) => {
      if (documentRelative) {
        const logical = resolveDocumentRef(entry.path, ref).replace(/^\//, '');
        return byPath.get(logical) ?? byPath.get(localAssetPathWithoutSuffix(logical));
      }
      const explicit = slot && isFileAssetRef(ref, slot.fileExtension);
      return findDocumentAsset(entry.path, ref, file => {
        const target = byPath.get(file);
        return !slot || explicit || matchesAssetFieldType(target?.type, slot.type) ? target : undefined;
      }, preferSibling ? 'document' : 'project');
    };
    const pageAsset = (ref: string) => {
      const id = assetRefId(ref);
      return id === null ? lookup(ref) : byKey.get(id);
    };
    try {
      const refs = new Set<string>();
      if (entry.type === 'mesh') {
        // New imports select one complete bake. Older loose meshes may use the typed pair beside them.
        const pair = resolveMeshGI(entry.path, entry.importer?.meshGI, (ref, type) => {
          const id = assetRefId(ref);
          const dep = id === null ? byPath.get(ref) : byKey.get(id);
          return dep?.type === type ? dep.uuid : undefined;
        });
        if (pair) { refs.add(pair.sdf); refs.add(pair.cards); }
      } else if (isBitmapFont && !bitmapWrapper) {
        const pages = await candidatesOf(entry.path, entry.type, content => Array.from(content.matchAll(FNT_PAGE), match => match[1]));
        for (const page of pages) {
          const dep = typeof page === 'string' ? pageAsset(page) : undefined;
          if (dep) refs.add(dep.uuid);
        }
      } else if (skeletalAtlas) {
        const pages = await candidatesOf(entry.path, entry.type, isSpineAtlas
          ? parseSpineAtlasPages
          : text => {
            const image = dragonBonesAtlasImagePath(JSON.parse(text));
            return image ? [image] : [];
          });
        for (const page of pages) {
          const id = resolveCandidate(page, ref => lookup(ref)?.uuid ?? null, byKey);
          if (id) refs.add(id);
        }
      } else {
        const candidates = await (mapRefs.get(entry.path) ?? jsonRefs(entry, bitmapWrapper));
        const resolvePath = (ref: string, slot?: RegisteredSlot): string | null => {
          if (ref.includes('://')) return null;
          return lookup(ref, slot)?.uuid ?? null;
        };
        for (const candidate of candidates) {
          const id = resolveCandidate(candidate, resolvePath, byKey);
          if (id) refs.add(id);
        }
      }
      refs.delete(entry.uuid);
      return { uuid: entry.uuid, refs: [...refs].sort() };
    } catch (err) {
      return { warning: `${entry.path}: ${err instanceof Error ? err.message : String(err)}` };
    }
  };
  let finished = 0;
  const depResults = await mapLimit(refEntries, SCAN_IO_CONCURRENCY, async (entry): Promise<DepResult> => {
    // Counted as each document is done, whichever way it ends.
    try { return await dependenciesOf(entry); } finally { onProgress?.({ phase: 'references', done: ++finished, total: refEntries.length }); }
  });
  // Only a full scan forgets documents that are gone.
  if (cache) {
    if (!targets) for (const rel of Object.keys(cache.files)) if (!seenFiles.has(rel)) { delete cache.files[rel]; cacheDirty = true; }
    if (cacheDirty) await writeCandidateCache(root, cache);
  }
  const deps: Record<string, string[]> = {};
  const warnings: string[] = [];
  for (const r of depResults) {
    if ('warning' in r) warnings.push(r.warning);
    else if (r.refs.length > 0) deps[r.uuid] = r.refs;
  }
  return { deps, warnings, tilesetsByMap, changedTilesets };
}

/**
 * Writes only when the bytes change: the watcher cannot tell this write from a real edit, so an unconditional
 * write would make every refresh re-trigger itself. Returns the artifact path.
 */
async function writeIndexIfChanged(root: string, index: AssetIndex): Promise<string> {
  const outputPath = path.join(root, CACHE_DIR, OUTPUT);
  const text = JSON.stringify(index, null, 2) + '\n';
  let previous: string | null = null;
  try {
    previous = await readFile(outputPath, 'utf8');
  } catch {
    previous = null;
  }
  if (previous !== text) {
    await mkdir(path.dirname(outputPath), { recursive: true });
    await writeFile(outputPath, text);
  }
  return outputPath;
}

/**
 * The cached index without walking the tree, so boot builds the registry at once and the full scan runs off the
 * critical path. Null when the cache is absent or malformed; the caller then does a full scan.
 */
export async function readCachedAssetIndex(root: string): Promise<AssetIndex | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(root, CACHE_DIR, OUTPUT), 'utf8'));
    if (raw && Array.isArray(raw.entries)) {
      return {
        version: typeof raw.version === 'string' ? raw.version : '1.0',
        entries: raw.entries as AssetEntry[],
        deps: (raw.deps as Record<string, string[]>) ?? {},
        ...(raw.tiledExternalTilesetsByMap && typeof raw.tiledExternalTilesetsByMap === 'object'
          && !Array.isArray(raw.tiledExternalTilesetsByMap)
          && Object.values(raw.tiledExternalTilesetsByMap).every(value => Array.isArray(value) && value.every(id => typeof id === 'string'))
          ? { tiledExternalTilesetsByMap: raw.tiledExternalTilesetsByMap as Record<string, string[]> } : {}),
        ...(Array.isArray(raw.assetExclude) && raw.assetExclude.every((v: unknown) => typeof v === 'string')
          ? { assetExclude: raw.assetExclude as string[] } : {}),
      };
    }
  } catch {
    // Missing or malformed.
  }
  return null;
}

/** Check candidate paths against the same files a scan would index, without adopting or walking the project. */
export function projectAssetPathProbe(root: string): (rel: string) => Promise<boolean> {
  const results = new Map<string, Promise<boolean>>();
  const directories = new Map<string, Promise<string[]>>();
  let exclude: Promise<string[]> | undefined;
  async function exists(rel: string): Promise<boolean> {
    const file = path.posix.basename(rel);
    if (!isContentFile(file) || isNonContentPath(rel, await (exclude ??= readAssetExcludedFolders(root)))) return false;
    const abs = path.resolve(root, rel);
    if (!isInsideRoot(root, abs)) return false;
    const folder = path.dirname(abs);
    let listing = directories.get(folder);
    if (!listing) {
      listing = readdir(folder).catch(() => []);
      directories.set(folder, listing);
    }
    const names = await listing;
    const hasMeta = names.includes(file + META_EXT);
    if ((!hasMeta && !names.includes(file)) || !(await stat(abs).catch(() => null))?.isFile()) return false;
    if (hasMeta) {
      if (!isInsideRoot(root, abs + META_EXT)) return false;
      return 'entry' in await readIndexEntry(root, rel + META_EXT);
    }
    return rel !== 'thumbnail.png' && (await metaTypeForFile(abs)) !== null;
  }
  return rel => {
    let result = results.get(rel);
    if (!result) {
      result = exists(rel);
      results.set(rel, result);
    }
    return result;
  };
}

/** How far a scan is: the step it is in and how many of that step's items are done. */
export interface ScanProgress { phase: 'references'; done: number; total: number }

/** Read the source identities without parsing their dependency documents. */
export async function scanAssetEntries(root: string, exclude?: readonly string[]): Promise<{
  entries: AssetEntry[]; warnings: string[]; reminted: string[];
}> {
  const entries: AssetEntry[] = [];
  const warnings: string[] = [];
  const filtered = exclude ?? await readAssetExcludedFolders(root);
  const metaRels: string[] = [];
  for await (const metaRel of walkMeta(root, '', filtered)) metaRels.push(metaRel);
  const walkResults = await mapLimit(metaRels, SCAN_IO_CONCURRENCY, metaRel => readIndexEntry(root, metaRel));
  for (const result of walkResults) {
    if ('entry' in result) entries.push(result.entry);
    else warnings.push(result.warning);
  }
  // Which file keeps a duplicated UUID must be deterministic across scans.
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const reminted = await resolveDuplicateUuids(root, entries, warnings);
  return { entries, warnings, reminted };
}

/** Builds the asset index and, unless `write: false`, writes `.esengine/cache/assets.json`. */
export async function scanAssetDatabase(
  root: string,
  opts?: { write?: boolean; adopt?: boolean; onProgress?: (progress: ScanProgress) => void },
): Promise<ScanAssetsResult> {
  const t = { adopt: 0, walk: 0, deps: 0, write: 0 };
  const tStart = performance.now();

  // Adopt before the walk, so one scan both registers and indexes orphans.
  const exclude = await readAssetExcludedFolders(root);
  const adopted = opts?.adopt === false ? [] : await adoptOrphans(root, exclude);
  t.adopt = performance.now() - tStart;

  const tWalk = performance.now();
  const { entries, warnings, reminted } = await scanAssetEntries(root, exclude);
  t.walk = performance.now() - tWalk;

  const tDeps = performance.now();
  opts?.onProgress?.({ phase: 'references', done: 0, total: entries.length });
  const { deps, warnings: depWarnings, tilesetsByMap } = await computeDeps(root, entries, { onProgress: opts?.onProgress });
  warnings.push(...depWarnings);

  t.deps = performance.now() - tDeps;
  const index: AssetIndex = { version: '1.0', entries, deps, assetExclude: exclude,
    ...(Object.keys(tilesetsByMap).length ? { tiledExternalTilesetsByMap: tilesetsByMap } : {}) };

  const tWrite = performance.now();
  const outputPath = opts?.write !== false ? await writeIndexIfChanged(root, index) : null;

  t.write = performance.now() - tWrite;
  const round1 = (n: number): number => Math.round(n * 10) / 10;
  const timingMs = {
    adopt: round1(t.adopt), walk: round1(t.walk), deps: round1(t.deps), write: round1(t.write),
    total: round1(performance.now() - tStart), files: entries.length,
  };
  console.info(
    `[boot] scanAssetDatabase: ${timingMs.total}ms (${timingMs.files} assets) — ` +
    `adopt ${timingMs.adopt} / walk ${timingMs.walk} / deps ${timingMs.deps} / write ${timingMs.write}`,
  );

  return { ok: true, outputPath, index, warnings, adopted, reminted, timingMs };
}

/** Above this many changed paths (a git checkout, a dropped folder) a full rescan is cheaper than per-path work. */
export const INCREMENTAL_PATH_LIMIT = 100;

const nativeRealpath = promisify(realpath.native);

/** Windows may open either spelling. A full scan indexes the spelling of the sidecar itself. */
async function hasDifferentSidecarCase(root: string, sidecar: string): Promise<boolean> {
  try {
    const physical = (await nativeRealpath(path.join(root, sidecar))).replace(/\\/g, '/');
    const suffix = `/${sidecar}`;
    return physical.toLowerCase().endsWith(suffix.toLowerCase()) && !physical.endsWith(suffix);
  } catch {
    return false;
  }
}

export type IncrementalScanResult = ScanAssetsResult & { fullRescan: boolean; reason?: string };

/**
 * Updates @p prev for the `changed` paths only; the result equals a full {@link scanAssetDatabase}, `deps` included.
 * Falls back to a full rescan (`fullRescan` with a `reason`) for an empty change set, more than
 * {@link INCREMENTAL_PATH_LIMIT} paths, or a directory change whose files are not in `changed`.
 */
export async function updateAssetIndex(
  root: string,
  prev: AssetIndex,
  changed: readonly string[],
  opts?: { write?: boolean },
): Promise<IncrementalScanResult> {
  const adopted: string[] = [];
  const full = async (reason: string): Promise<IncrementalScanResult> => {
    const result = await scanAssetDatabase(root, opts);
    return { ...result, adopted: [...adopted, ...result.adopted], fullRescan: true, reason };
  };

  if (changed.length === 0) return full('watcher overflow (no paths)');
  if (changed.length > INCREMENTAL_PATH_LIMIT) return full(`bulk change (${changed.length} paths)`);
  const exclude = await readAssetExcludedFolders(root);
  const previousExclude = prev.assetExclude;
  if (!previousExclude || previousExclude.length !== exclude.length || previousExclude.some((folder, i) => folder !== exclude[i])) {
    return full('asset exclusions changed');
  }

  // A texture edit fires both foo.png and foo.png.meta; both count once.
  const contentPaths = new Set<string>();
  for (const raw of changed) {
    const rel = raw.replace(/\\/g, '/');
    if (rel === PROJECT_MANIFEST_FILE || isNonContentPath(rel, exclude)) continue;
    const content = rel.endsWith(META_EXT) ? rel.slice(0, -META_EXT.length) : rel;
    if (content === '' || content === 'thumbnail.png') continue;
    contentPaths.add(content);
  }
  if (contentPaths.size === 0) {
    return { ok: true, outputPath: null, index: prev, warnings: [], adopted: [], reminted: [], fullRescan: false };
  }

  const byPath = new Map<string, AssetEntry>();
  for (const entry of prev.entries) byPath.set(entry.path, entry);
  const warnings: string[] = [];
  let resolutionChanged = false;
  let hasNewPath = false;
  const addedUuids = new Set<string>();
  const removedUuids = new Set<string>();
  const drop = (entry: AssetEntry | undefined, content: string): void => {
    if (!entry) return;
    byPath.delete(content);
    removedUuids.add(entry.uuid);
  };

  // Classify the whole batch before adopting a file or changing its UUID.
  // Reads in separate folders can overlap, but results still apply in event order.
  const physicalRoot = realRootOf(root);
  const folderChecks = new Map<string, Promise<boolean>>();
  type EntryRead = Awaited<ReturnType<typeof readIndexEntry>>;
  type Change = { content: string; state: EntryRead | 'missing' | 'orphan' };
  // Windows names the directory of every write. A known folder named beside changed files in it needs no walk; one
  // named alone, or never indexed, is a move, rename or copy and walks.
  const knownFolder = (folder: string): boolean => prev.entries.some(entry => entry.path.startsWith(`${folder}/`));
  const namesChildOf = (folder: string): boolean => {
    for (const other of contentPaths) if (other !== folder && other.startsWith(`${folder}/`)) return true;
    return false;
  };
  const probes = await mapLimit([...contentPaths], SCAN_IO_CONCURRENCY, async (content): Promise<Change | string | null> => {
    const abs = path.join(root, content);
    const sidecar = content + META_EXT;
    const folder = path.dirname(content);
    let folderCheck = folderChecks.get(folder);
    if (!folderCheck) {
      folderCheck = nativeRealpath(path.dirname(abs))
        .then(physical => path.relative(path.join(physicalRoot, folder), physical) !== '', () => false);
      folderChecks.set(folder, folderCheck);
    }
    // A full walk never descends through a directory link.
    if (await folderCheck) return `linked asset folder (${folder})`;
    const [file, meta] = await Promise.all([
      lstat(abs).catch(() => null),
      lstat(abs + META_EXT).catch(() => null),
    ]);
    if (file?.isSymbolicLink() || meta?.isSymbolicLink()) return `linked asset path (${content})`;
    if (file?.isDirectory() && !meta && namesChildOf(content) && knownFolder(content)) return null;
    if (file?.isDirectory() || meta?.isDirectory()) return `directory changed (${content})`;
    // A vanished directory can still have indexed descendants outside this batch.
    if (!file && prev.entries.some(entry => entry.path.startsWith(`${content}/`))) {
      return `directory removed (${content})`;
    }
    if (!file) return { content, state: 'missing' };
    if (process.platform === 'win32' && !byPath.has(content)) {
      const folded = content.toLowerCase();
      if (prev.entries.some(entry => entry.path.toLowerCase() === folded)) return `asset path changed case (${content})`;
    }
    if (!meta) return { content, state: 'orphan' };
    const [state, caseChanged] = await Promise.all([
      readIndexEntry(root, sidecar),
      process.platform === 'win32' && hasDifferentSidecarCase(root, sidecar),
    ]);
    return caseChanged ? `asset path changed case (${content})` : { content, state };
  });
  const fallback = probes.find(probe => typeof probe === 'string');
  if (fallback) return full(fallback);

  for (const probe of probes) {
    if (probe === null || typeof probe === 'string') continue;
    const { content } = probe;
    let { state } = probe;
    const before = byPath.get(content);
    if (state === 'missing') {
      drop(before, content);
      continue;
    }
    if (state === 'orphan') {
      // A full scan would mint its sidecar this pass, so do the same.
      const abs = path.join(root, content);
      if ((await adoptOrphan(abs)) === 'adopted') {
        adopted.push(content);
      } else if (!existsSync(abs) || !existsSync(abs + META_EXT)) {
        drop(before, content);
        continue;
      }
      const sidecar = content + META_EXT;
      if (process.platform === 'win32' && await hasDifferentSidecarCase(root, sidecar)) {
        return full(`asset path changed case (${content})`);
      }
      state = await readIndexEntry(root, sidecar);
    }
    if ('warning' in state) {
      warnings.push(state.warning);
      drop(before, content);
      continue;
    }
    const { entry } = state;
    if (!before) hasNewPath = true;
    if (before?.uuid !== entry.uuid) addedUuids.add(entry.uuid);
    if (!before || before.uuid !== entry.uuid || before.type !== entry.type || before.source !== entry.source) resolutionChanged = true;
    byPath.set(content, entry);
  }

  // A watcher can report only the destination of a move. Confirm that the
  // previous owner of an incoming UUID still exists before repairing a duplicate.
  if (addedUuids.size > 0) {
    for (const entry of prev.entries) {
      if (!addedUuids.has(entry.uuid) || byPath.get(entry.path) !== entry) continue;
      const file = path.join(root, entry.path);
      if (!existsSync(file) || !existsSync(file + META_EXT)) return full(`asset identity moved (${entry.path})`);
    }
  }

  const entries = [...byPath.values()];
  // Map replacement and deletion preserve the existing path order.
  if (hasNewPath) entries.sort((a, b) => a.path.localeCompare(b.path));
  // Folders dropped in with their sidecars arrive here, the usual source of duplicate uuids. Before deps, keyed by uuid.
  const reminted = await resolveDuplicateUuids(root, entries, warnings);
  if (reminted.length > 0) resolutionChanged = true;

  // A full graph re-reads every ref-carrying document, so only an add, a re-mint or a type change (which can make a
  // dangling ref land) pays for it. A removal only re-reads the touched files and whoever referenced what left: a
  // path ref to a gone asset stops being an edge, an `@uuid:` one does not.
  let deps: Record<string, string[]>;
  let tilesetsByMap: Record<string, string[]>;
  if (resolutionChanged) {
    const r = await computeDeps(root, entries);
    deps = r.deps;
    tilesetsByMap = r.tilesetsByMap;
    warnings.push(...r.warnings);
  } else {
    deps = { ...prev.deps };
    const reresolve = new Set<string>();
    for (const uuid of removedUuids) delete deps[uuid];
    if (removedUuids.size > 0) {
      for (const [uuid, refs] of Object.entries(deps)) {
        if (refs.some((r) => removedUuids.has(r))) reresolve.add(uuid);
      }
    }
    const touched = removedUuids.size > 0
      ? entries.filter(e => contentPaths.has(e.path) || reresolve.has(e.uuid))
      : [...contentPaths].flatMap(content => {
        const entry = byPath.get(content);
        return entry ? [entry] : [];
      }).sort((a, b) => a.path.localeCompare(b.path));
    for (const e of touched) delete deps[e.uuid];
    const r = await computeDeps(root, entries, {
      targets: touched, byPath, previousTilesets: prev.tiledExternalTilesetsByMap, removed: removedUuids,
    });
    for (const uuid of r.changedTilesets) delete deps[uuid];
    tilesetsByMap = r.tilesetsByMap;
    Object.assign(deps, r.deps);
    warnings.push(...r.warnings);
  }

  const index: AssetIndex = { version: '1.0', entries, deps, assetExclude: exclude,
    ...(Object.keys(tilesetsByMap).length ? { tiledExternalTilesetsByMap: tilesetsByMap } : {}) };
  const outputPath = opts?.write !== false ? await writeIndexIfChanged(root, index) : null;
  return { ok: true, outputPath, index, warnings, adopted, reminted, fullRescan: false };
}
