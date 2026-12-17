// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  assetMeta.ts
 * @brief The one `.meta` minter: import, create and orphan adoption all mint here, so the shape cannot diverge.
 *
 * The file→type table lives in `tools/assetMetaTable.js`, shared with the CLI `tools/asset-meta.js`.
 */
import { writeFile, open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { META_EXT } from './contentPolicy';
import { readImportJson } from './importMeta';
import { importerDefaults } from '../project/importSettings';
import {
  EXT_TO_TYPE, META_VERSION, metaTypeForExt, metaTypeForContent, needsContentType, CONTENT_SNIFF_BYTES,
  lutImporterForHead, dataImporterForHead,
} from '../../../tools/assetMetaTable.js';

export { EXT_TO_TYPE, META_VERSION };

/** The meta `type` a file's NAME declares, or null when the name cannot say. */
export function metaTypeFor(file: string): string | null {
  return metaTypeForExt(file);
}

async function readHead(absFile: string, bytes: number): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(absFile, 'r');
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    await handle?.close();
  }
}

/**
 * The meta `type` for a file on disk, which every minter should use. For extensions the name cannot type
 * ({@link needsContentType}) the file's header does: a Spine JSON skeleton is a plain `.json`, and a name-only
 * check leaves it unregistered and unassignable.
 */
export async function metaTypeForFile(absFile: string): Promise<string | null> {
  const byName = metaTypeForExt(absFile);
  if (byName || !needsContentType(absFile)) return byName;
  return metaTypeForContent(absFile, await readHead(absFile, CONTENT_SNIFF_BYTES));
}

/** `importer` overrides the type's defaults with what an importing source asked for (a glTF sampler's filter and
 *  wrap). It is only the initial value; the file owns it after that. */
export function mintMeta(type: string, importer?: Record<string, unknown>): Record<string, unknown> {
  return {
    uuid: randomUUID(), version: META_VERSION, type,
    importer: { ...importerDefaults(type), ...importer },
  };
}

/**
 * The importer a colour lookup table's image needs (a strip N squared wide and N high, 1024 by 32 for the LUT effects),
 * or null. It is data: compressing, mipping or decoding it as sRGB changes what it answers. A sprite strip of the same
 * size is misread too, which is the price of detecting it by size.
 */
export async function lutStripImporter(absFile: string): Promise<Record<string, unknown> | null> {
  if (!absFile.toLowerCase().endsWith('.png')) return null;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(absFile, 'r');
    const head = Buffer.alloc(24);
    const { bytesRead } = await handle.read(head, 0, 24, 0);
    return lutImporterForHead(absFile, head.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** What a texture file that is plainly numbers needs (assetMetaTable's `dataImporterForHead`), or null for a picture. */
export async function wideImageImporter(absFile: string): Promise<Record<string, unknown> | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(absFile, 'r');
    const head = Buffer.alloc(32);
    const { bytesRead } = await handle.read(head, 0, 32, 0);
    return dataImporterForHead(absFile, head.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** Mints `<absFile>.meta` iff the file has none and resolves to a known asset type. */
export async function adoptOrphan(absFile: string,
                                  importer?: Record<string, unknown>): Promise<'adopted' | 'has-meta' | 'unknown-type'> {
  if (existsSync(absFile + META_EXT)) return 'has-meta';
  const type = await metaTypeForFile(absFile);
  if (!type) return 'unknown-type';
  // What the file's own shape says comes first, and what an importing source asked for over it.
  if (type === 'texture') importer = { ...(await lutStripImporter(absFile) ?? await wideImageImporter(absFile) ?? {}), ...importer };
  // Exclusive: the file's creator may have written its sidecar since the check, and refs point at that uuid.
  try {
    await writeFile(absFile + META_EXT, JSON.stringify(mintMeta(type, importer), null, 2) + '\n',
                    { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return 'has-meta';
    throw err;
  }
  return 'adopted';
}

/** The uuid `<absFile>.meta` holds, or null where it has none (or none that reads). */
export async function metaUuidOf(absFile: string): Promise<string | null> {
  try {
    const meta = await readImportJson(absFile + META_EXT);
    return typeof meta?.uuid === 'string' ? meta.uuid.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The source that owns a generated asset, if its sidecar records one. */
export async function importSourceOf(absFile: string): Promise<string | null> {
  try {
    const meta = await readImportJson(absFile + META_EXT);
    return typeof meta?.source === 'string' ? meta.source.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Records the source asset's uuid as `source` in `<absProduct>.meta`; the Content Browser folds a product under its
 * source by it. Written only where it changes, so re-importing an unchanged model touches no `.meta`.
 */
export async function recordImportSource(absProduct: string, sourceUuid: string): Promise<void> {
  let meta: Record<string, unknown> | null;
  try {
    meta = await readImportJson(absProduct + META_EXT);
  } catch {
    return; // no sidecar to say it in (a file of a type the project does not index)
  }
  if (!meta || meta.source === sourceUuid) return;
  meta.source = sourceUuid;
  await writeFile(absProduct + META_EXT, JSON.stringify(meta, null, 2) + '\n', 'utf8');
}

/** A product no longer made by its source remains an ordinary asset at the same path and UUID. */
export async function releaseImportSource(absProduct: string, sourceUuid: string, beforeWrite?: () => void | Promise<void>): Promise<boolean> {
  const sidecar = absProduct + META_EXT;
  const meta = await readImportJson(sidecar);
  if (typeof meta?.source !== 'string' || meta.source.toLowerCase() !== sourceUuid) return false;
  await beforeWrite?.();
  delete meta.source;
  await writeFile(sidecar, JSON.stringify(meta, null, 2) + '\n', 'utf8');
  return true;
}
