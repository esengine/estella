// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    textureCookContext.ts
 * @brief   What the rest of a project says about how each of its textures is cooked.
 *
 * A texture's own Import Settings are not the whole answer: a Terrain that reads it as numbers makes it Data, a document that
 * reads it sample by sample keeps it as the file it is. The export and the editor's preview both take these facts from here,
 * so the editor draws the pixels a package ships.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AssetEntry, AssetIndex } from './assetDb';
import { numberTexturesMarkedColour } from './dataTextureAudit';
import { wholeTileImageIds } from './tileImageUsage';

export interface TextureCookContext {
  /** Textures a component reads as numbers while their Use is Colour, by path: cooked as Data. */
  readonly numbers: ReadonlySet<string>;
  /** Textures a document reads sample by sample (terrain tiles and layers, whole tile images), by uuid: shipped as the file. */
  readonly preserved: ReadonlySet<string>;
}

/** Textures a component reads as numbers while their Use is Colour, by path. */
export async function numberTextures(root: string, entries: readonly AssetEntry[]): Promise<Set<string>> {
  const byUuid = new Map(entries.map((e) => [e.uuid, e]));
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const findings = await numberTexturesMarkedColour({
    documents: entries.filter((e) => e.type === 'scene' || e.type === 'prefab').map((e) => e.path),
    readText: (p) => readFile(path.join(root, p), 'utf8').catch(() => null),
    resolveRef: (ref) => {
      const uuid = ref.startsWith('@uuid:') ? ref.slice('@uuid:'.length) : null;
      const found = uuid !== null ? byUuid.get(uuid) : byPath.get(ref.replace(/^\//, ''));
      return found?.path ?? null;
    },
    importer: (p) => byPath.get(p)?.importer,
  }).catch(() => []);
  return new Set(findings.map((f) => f.texture).filter((p) => byPath.get(p)?.type === 'texture'));
}

/**
 * Images a document reads sample by sample, by uuid. `documents` are the uuids whose reads count: the reachable ones in an
 * export, every one in the editor.
 */
export function preservedTextures(
  entries: readonly AssetEntry[], deps: AssetIndex['deps'], externalTilesetsByMap: AssetIndex['tiledExternalTilesetsByMap'],
  documents: readonly string[] = entries.map((e) => e.uuid),
): Set<string> {
  const byUuid = new Map(entries.map((e) => [e.uuid, e]));
  const preserved = new Set<string>();
  for (const uuid of documents) {
    const type = byUuid.get(uuid)?.type;
    if (type === 'terrain-tiles' || type === 'terrain-layer') for (const dep of deps[uuid] ?? []) preserved.add(dep);
  }
  const externalTilesets = new Set(Object.values(externalTilesetsByMap ?? {}).flat());
  for (const uuid of wholeTileImageIds(byUuid, deps, documents, externalTilesets)) preserved.add(uuid);
  return preserved;
}

/** Both facts for every texture of a project, as the editor previews them. */
export async function textureCookContext(root: string, index: AssetIndex): Promise<TextureCookContext> {
  return {
    numbers: await numberTextures(root, index.entries),
    preserved: preservedTextures(index.entries, index.deps, index.tiledExternalTilesetsByMap),
  };
}

/** One texture's cook inputs as the project shapes them: its importer with Use made Data where it is read as numbers, and whether it is kept whole. */
export function textureCookFacts(context: TextureCookContext, entry: Pick<AssetEntry, 'uuid' | 'path' | 'importer'>): {
  importer: Record<string, unknown> | undefined; preserveSamples: boolean;
} {
  const importer = context.numbers.has(entry.path) ? { ...entry.importer, use: 'data' } : entry.importer;
  return { importer, preserveSamples: context.preserved.has(entry.uuid) };
}
