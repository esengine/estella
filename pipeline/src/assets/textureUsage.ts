// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    textureUsage.ts
 * @brief   Mesh texture uses that determine compression, streaming and atlas eligibility.
 *
 * @details A texture on a mesh is sampled in full wherever the mesh is seen, and
 *          its decoded size is its cost in video memory; a sprite or UI image is
 *          usually flat art whose PNG is a fraction of a KTX2. So Auto compresses
 *          the first and ships the second as its file.
 *
 *          The whole project is read, not what one build reaches: the editor and
 *          every build resolve Auto the same way, so what the editor shows is what
 *          ships whichever scenes a build starts from.
 */
import path from 'node:path';
import type { AssetEntry } from './assetDb';
import { readTextInRoot } from '../project/readProject';
import { addrType } from './addressableRecord';
import { visitDocumentComponents } from './documentComponents';
import { findDocumentAsset, resolveDocumentRef } from '../../../sdk/src/asset/documentRef';
import { assetRefId } from '../../../sdk/src/asset/AssetRegistry';
import { COMPONENT_META } from '../../../sdk/src/ecs/component.generated';
import { readMaterialProperty } from '../../../sdk/src/render/materialProperty';
import type { MaterialAssetData } from '../../../sdk/src/render/material';
import { runWithConcurrency } from '../../../sdk/src/util/runWithConcurrency';
import { mapGroomAssetRefs } from '../../../sdk/src/groom/groomFormat';
import { mapWorldRuleAssetRefs } from '../../../sdk/src/worldgen/rulesAsset';

const SCAN_IO_CONCURRENCY = 48;

/** How a mesh draws a texture: on its surface, or as the baked light the surface reads. */
export type MeshTextureRole = 'surface' | 'lightmap';

type MaterialDocument = Partial<Pick<MaterialAssetData, 'instanceOf' | 'properties'>>;

interface MaterialBindings {
  parent?: AssetEntry;
  /** A null texture is a uniform override that masks the ancestor's texture. */
  properties: Array<[name: string, texture: string | null]>;
}

/**
 * The uuids of the textures drawn by meshes and grooms in scenes and prefabs,
 * and by a generated world's plants, directly or through their materials. @p read supplies a document's text (the project file
 * by default).
 */
export async function texturesDrawnIn3D(
  root: string,
  entries: readonly AssetEntry[],
  read?: (file: string) => Promise<string>,
): Promise<Set<string>> {
  return new Set((await meshTextureRoles(root, entries, read)).keys());
}

/** {@link texturesDrawnIn3D}, with the roles each texture plays: a material's are its surface. */
export async function meshTextureRoles(
  root: string,
  entries: readonly AssetEntry[],
  read: (file: string) => Promise<string> = (file) => readTextInRoot(path.join(root, file)),
): Promise<Map<string, Set<MeshTextureRole>>> {
  const byUuid = new Map(entries.map((e) => [assetRefId(e.uuid) ?? e.uuid.toLowerCase(), e]));
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const resolve = (ref: string, docPath: string, first: 'project' | 'document' = 'project'): AssetEntry | undefined => {
    const uuid = assetRefId(ref);
    if (uuid !== null) return byUuid.get(uuid);
    return findDocumentAsset(docPath, ref, file => byPath.get(file), first);
  };

  const drawn = new Map<string, Set<MeshTextureRole>>();
  const draw = (uuid: string, role: MeshTextureRole): void => {
    const roles = drawn.get(uuid) ?? new Set<MeshTextureRole>();
    roles.add(role);
    drawn.set(uuid, roles);
  };
  const materials = new Set<AssetEntry>();
  const grooms = new Set<AssetEntry>();
  const docs = entries.filter((e) => e.type === 'scene' || e.type === 'prefab');
  await runWithConcurrency(docs.map(doc => async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await read(doc.path));
    } catch {
      return;
    }
    visitDocumentComponents(parsed, (type, data) => {
      if (type === 'Groom' && typeof data?.groom === 'string') {
        const groom = resolve(data.groom, doc.path);
        if (groom?.type === 'groom') grooms.add(groom);
      }
      for (const field of COMPONENT_META[type]?.assetFields ?? []) {
        // Baked lighting participates in compression but the renderer does not stream it by texel density.
        const lightmap = type === 'MeshLightmap' && field.field === 'lightmap';
        if (!field.measuresTextureDensity && !lightmap) continue;
        const ref = data?.[field.field];
        const target = typeof ref === 'string' ? resolve(ref, doc.path) : undefined;
        if (!target || addrType(target.type) !== field.type) continue;
        if (field.type === 'texture') draw(target.uuid, lightmap ? 'lightmap' : 'surface');
        else if (field.type === 'material') materials.add(target);
      }
    });
  }), SCAN_IO_CONCURRENCY);

  await runWithConcurrency(Array.from(grooms, groom => async () => {
    let document: unknown;
    try { document = JSON.parse(await read(groom.path)); }
    catch { return; }
    mapGroomAssetRefs(document, (ref, kind) => {
      if (kind === 'material') {
        const material = resolve(resolveDocumentRef(groom.path, ref), '');
        if (material?.type === 'material') materials.add(material);
      }
      return ref;
    });
  }), SCAN_IO_CONCURRENCY);

  // A generated world's plants are drawn on meshes too, though no scene names their pictures: their parts name a material and a texture
  // in the world's rules. (A terrain layer's pictures are not: the ground reads their pixels to pack its layer arrays, and they ship whole.)
  const rules = entries.filter((e) => e.type === 'world-rules');
  await runWithConcurrency(rules.map(doc => async () => {
    let document: unknown;
    try { document = JSON.parse(await read(doc.path)); }
    catch { return; }
    const visit = (ref: string): string => {
      const target = resolve(ref, doc.path);
      if (target && addrType(target.type) === 'texture') draw(target.uuid, 'surface');
      else if (target?.type === 'material') materials.add(target);
      return ref;
    };
    mapWorldRuleAssetRefs(document, visit);
  }), SCAN_IO_CONCURRENCY);

  const files = new Map<AssetEntry, Promise<MaterialBindings | null>>();
  const materialBindings = (entry: AssetEntry): Promise<MaterialBindings | null> => {
    let pending = files.get(entry);
    if (!pending) {
      pending = (async () => {
        try {
          const doc = JSON.parse(await read(entry.path)) as MaterialDocument | null;
          if (!doc) return null;
          const properties: MaterialBindings['properties'] = [];
          for (const [name, value] of Object.entries(doc.properties ?? {})) {
            const uniform = readMaterialProperty(value);
            if (uniform === undefined) continue;
            if (typeof uniform !== 'string') {
              properties.push([name, null]);
              continue;
            }
            const texture = resolve(uniform, entry.path, 'document');
            if (texture && addrType(texture.type) === 'texture') properties.push([name, texture.uuid]);
          }
          const parent = typeof doc.instanceOf === 'string' ? resolve(doc.instanceOf, entry.path, 'document') : undefined;
          return { properties, parent: parent?.type === 'material' ? parent : undefined };
        } catch { return null; }
      })();
      files.set(entry, pending);
    }
    return pending;
  };
  await runWithConcurrency(Array.from(materials, leaf => async () => {
    const chain = new Set<AssetEntry>(), bound = new Set<string>();
    let current: AssetEntry | undefined = leaf;
    while (current && !chain.has(current)) {
      chain.add(current);
      const bindings = await materialBindings(current);
      if (!bindings) break;
      for (const [name, texture] of bindings.properties) {
        if (bound.has(name)) continue;
        if (texture !== null) draw(texture, 'surface');
        bound.add(name);
      }
      current = bindings.parent;
    }
  }), SCAN_IO_CONCURRENCY);
  return drawn;
}
