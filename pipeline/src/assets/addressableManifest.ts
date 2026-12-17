// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  addressableManifest.ts
 * @brief Cook output → AddressableManifest (v2.0), one builder for every target.
 *
 * `deriveManifestRevision` comes from the SDK source, so build and runtime hash the manifest the same way.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { deriveManifestRevision, type AddressableManifest } from '../../../sdk/src/asset/AddressableManifest';
import { addressableKeys, addressableRecord } from './addressableRecord';
import type { FlatCookEntry } from './cookAssets';

export { addrType, LOADER_TYPE_OF_META_TYPE, UNLOADED_META_TYPES, UNLOADED_TYPE } from './addressableRecord';

/** An entry without `groupMode` falls back to local for `main` and a lazy subpackage otherwise. */
export function bundleModeFor(groupName: string, groupMode: string | undefined): string {
  if (groupMode === 'local' || groupMode === 'lazy' || groupMode === 'remote') return groupMode;
  return groupName === 'main' ? 'local' : 'lazy';
}

/**
 * Reads the flat `assets.manifest.json` of a cook output dir. Each asset carries `contentHash` and `size` so the
 * runtime dedupes by content and caches `<hash>.<ext>` forever; the top-level `revision` is the fast hot-update gate.
 */
export async function buildAddressableManifest(absOut: string): Promise<string> {
  const flat = JSON.parse(await readFile(path.join(absOut, 'assets.manifest.json'), 'utf8')) as { entries: FlatCookEntry[] };
  const groups: AddressableManifest['groups'] = {};
  const keys = addressableKeys(flat.entries);
  for (const e of flat.entries) {
    let size = e.size ?? 0;
    if (e.size == null) {
      try {
        size = (await stat(path.join(absOut, e.path))).size;
      } catch { /* missing → 0 */ }
    }
    const groupName = e.group ?? 'main';
    const group = (groups[groupName] ??= {
      bundleMode: bundleModeFor(groupName, e.groupMode), labels: [], assets: {},
    });
    const entry = addressableRecord(e, size, keys);
    if (e.contentHash) entry.contentHash = e.contentHash;
    // The flat manifest does not ship, so the runtime reads the encoded GPU formats from here.
    if (e.compressedFormats?.length) entry.compressedFormats = e.compressedFormats;
    if (e.streamTail) entry.streamTail = e.streamTail;
    if (e.pack) entry.pack = e.pack;
    if (e.atlas) {
      entry.metadata = {
        atlasPage: e.atlas.page, atlasFrame: e.atlas.frame,
        atlasPageWidth: e.atlas.pageWidth, atlasPageHeight: e.atlas.pageHeight,
        ...(e.atlas.trim ? { atlasTrim: e.atlas.trim } : {}),
      };
    }
    group.assets[e.uuid.toLowerCase()] = entry;
  }
  // The runtime's main package exists even when every asset is in a subpackage or remote group.
  groups.main ??= { bundleMode: 'local', labels: [], assets: {} };
  const manifest: AddressableManifest = { version: '2.0', groups };
  manifest.revision = deriveManifestRevision(manifest);
  return JSON.stringify(manifest, null, 2) + '\n';
}
