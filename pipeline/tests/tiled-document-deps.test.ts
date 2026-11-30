// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readCachedAssetIndex, scanAssetDatabase, updateAssetIndex } from '../src/assets/assetDb';
import { cookAssets } from '../src/assets/cookAssets';
import { parseTmjWithExternals } from '../../sdk/src/tilemap/tiledLoader';

let root: string;
const map = 'assets/world/maps/cave.tmj', tileset = 'assets/world/sets/cave.tsj';
const legacySet = 'old-props.tsj', legacyImage = 'old-sign.png';
const looseSet = 'assets/world/sets/loose', looseImage = 'assets/world/sets/emblem';
const looseId = '66666666-6666-4666-8666-666666666666', looseImageId = '77777777-7777-4777-8777-777777777777';
const wrongImageId = '88888888-8888-4888-8888-888888888888';
const local = 'assets/world/sets/stone.png', shared = 'assets/world/props/sign';
const material = 'assets/world/sets/stone.esmaterial', scene = 'assets/main.esscene';
const tileImage = '11111111-1111-4111-8111-111111111111';
const grid = '22222222-2222-4222-8222-222222222222';
const mat = '33333333-3333-4333-8333-333333333333';

async function file(relative: string, content: string, uuid?: string, type?: string) {
  const name = path.join(root, relative);
  await mkdir(path.dirname(name), { recursive: true });
  await writeFile(name, content);
  if (uuid) await writeFile(name + '.meta', JSON.stringify({ version: '2.0', uuid, type, importer: {} }));
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'estella-tiled-documents-'));
  await file(map, '\uFEFF' + JSON.stringify({ width: 1, height: 1, tilewidth: 16, tileheight: 16,
    tilesets: [{ firstgid: 1, source: '../sets/cave.tsj' }, { firstgid: 2, source: legacySet },
      { firstgid: 3, source: '../sets/loose' }], layers: [] }), grid, 'tilemap');
  // Untyped on disk, as with an artist's first import from Tiled.
  await file(tileset, '\uFEFF' + JSON.stringify({ type: 'tileset', name: 'Cave', image: 'stone.png',
    tiles: [{ id: 1, image: '../props/sign' }] }));
  await file(legacySet, JSON.stringify({ type: 'tileset', name: 'Old props',
    tiles: [{ id: 0, image: legacyImage }] }));
  await file(legacyImage, 'old sign');
  // The map declares the role of this indexed JSON asset, which has no type field or suffix.
  await file(looseSet, JSON.stringify({ name: 'Loose', columns: 0, tiles: [{ id: 0, image: 'emblem' }] }), looseId, 'json');
  await file(looseImage, 'local emblem', looseImageId, 'texture');
  await file('emblem', 'unrelated root emblem', wrongImageId, 'texture');
  await file(local, 'stone', tileImage, 'texture');
  await file(shared, 'sign', '44444444-4444-4444-8444-444444444444', 'texture');
  await file('stone.png', 'unrelated root texture');
  await file(material, JSON.stringify({ version: '1.0', type: 'material', shader: 'builtin:standard',
    properties: { albedo: './stone.png' } }), mat, 'material');
  await file(scene, JSON.stringify({ version: '1.0', name: 'Cave', entities: [{
    id: 1, name: 'Cave', components: [{ type: 'Tilemap', data: { source: '@uuid:' + grid } },
      { type: 'MeshRenderer', data: { material: '@uuid:' + mat } }],
  }] }));
});

afterAll(async () => {
  if (root && path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('estella-tiled-documents-')) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

it('adopts an external tileset and discovers the pages in its own directory for both grid and collection tiles', async () => {
  const { index } = await scanAssetDatabase(root, { write: false });
  const set = index.entries.find(entry => entry.path === tileset);
  expect(set?.type).toBe('json');
  const old = index.entries.find(entry => entry.path === legacySet)!;
  expect(index.deps[grid]).toEqual([set!.uuid, old.uuid, looseId].sort());
  expect(index.deps[old.uuid]).toEqual([index.entries.find(entry => entry.path === legacyImage)!.uuid]);
  const sign = index.entries.find(entry => entry.path === shared)!;
  expect(index.deps[set!.uuid].sort()).toEqual([tileImage, sign.uuid].sort());
  expect(index.deps[looseId]).toEqual([looseImageId]);
});

it('resolves a material explicitly naming a sibling even if a root file has the same name', async () => {
  const { index } = await scanAssetDatabase(root, { write: false });
  expect(index.deps[mat]).toEqual([tileImage]);
});

it('ships the referenced pages and writes the same project paths into the staged 2D and 3D documents', async () => {
  const { index } = await scanAssetDatabase(root, { write: false });
  const result = await cookAssets(root, { entryScenes: [scene], outDir: 'build', contentAddressed: true });
  expect(result.failed).toEqual([]);
  expect(result.warnings.filter(warning => warning.includes('does not carry'))).toEqual([]);
  const manifest: { entries: { uuid: string; path: string }[] } = JSON.parse(await readFile(result.manifestPath!, 'utf8'));
  const stagedText = async (name: string) => {
    const id = index.entries.find(entry => entry.path === name.replace(/^\//, ''))!.uuid;
    const record = manifest.entries.find(entry => entry.uuid === id)!;
    return readFile(path.join(result.outDir, record.path), 'utf8');
  };
  const staged = async (name: string) => JSON.parse(await stagedText(name));
  const unrelated = index.entries.find(entry => entry.path === 'stone.png')!;
  expect(result.included).not.toContain(unrelated.uuid);
  expect((await staged(map)).tilesets.map((set: { source: string }) => set.source)).toEqual([tileset, '/' + legacySet, looseSet]);
  expect(await staged(tileset)).toMatchObject({ image: local, tiles: [{ id: 1, image: shared }] });
  expect(await staged(legacySet)).toMatchObject({ tiles: [{ id: 0, image: '/' + legacyImage }] });
  expect(await staged(looseSet)).toMatchObject({ tiles: [{ image: looseImage }] });
  expect(result.included).toContain(looseImageId);
  expect(result.included).not.toContain(wrongImageId);
  const loaded = await parseTmjWithExternals(await staged(map), stagedText, { document: map });
  expect(loaded?.tilesets.find(set => set.firstGid === 3)?.collectionTiles?.[0].image).toBe(looseImage);
  expect((await staged(material)).properties.albedo).toBe(local);
  const original = await readFile(path.join(root, tileset), 'utf8');
  expect(original.startsWith('\uFEFF')).toBe(true);
  expect(JSON.parse(original.slice(1)).image).toBe('stone.png');
});

it('reconciles a tileset gaining and losing its role as the map changes', async () => {
  const original = await readFile(path.join(root, map), 'utf8');
  const { index } = await scanAssetDatabase(root);
  expect(await readCachedAssetIndex(root)).toEqual(index);
  expect(index.deps[looseId]).toEqual([looseImageId]);
  const document = JSON.parse(original.trimStart());
  document.tilesets.pop();
  try {
    await writeFile(path.join(root, map), JSON.stringify(document));
    const removed = await updateAssetIndex(root, index, [map], { write: false });
    expect(removed.index.deps[looseId]).toBeUndefined();
    expect(removed.index).toEqual((await scanAssetDatabase(root, { write: false })).index);

    await writeFile(path.join(root, map), original);
    const restored = await updateAssetIndex(root, removed.index, [map], { write: false });
    expect(restored.index).toEqual(index);
  } finally {
    await writeFile(path.join(root, map), original);
  }
});

it('keeps a shared external tileset active until its last map is removed', async () => {
  const second = 'assets/world/maps/second.tmj';
  const secondId = '99999999-9999-4999-8999-999999999999';
  const original = await readFile(path.join(root, map), 'utf8');
  await file(second, original, secondId, 'tilemap');
  try {
    const { index } = await scanAssetDatabase(root, { write: false });
    expect(index.tiledExternalTilesetsByMap).toEqual({ [grid]: [looseId], [secondId]: [looseId] });
    const document = JSON.parse(original.trimStart());
    document.tilesets.pop();
    await writeFile(path.join(root, map), JSON.stringify(document));
    const firstChange = await updateAssetIndex(root, index, [map], { write: false });
    expect(firstChange.index.deps[looseId]).toEqual([looseImageId]);

    await rm(path.join(root, second));
    const lastChange = await updateAssetIndex(root, firstChange.index, [second], { write: false });
    expect(lastChange.fullRescan).toBe(false);
    expect(lastChange.index.deps[looseId]).toBeUndefined();
    expect(lastChange.index).toEqual((await scanAssetDatabase(root, { write: false })).index);
  } finally {
    await writeFile(path.join(root, map), original);
    await rm(path.join(root, second), { force: true });
    await rm(path.join(root, second + '.meta'), { force: true });
  }
});
