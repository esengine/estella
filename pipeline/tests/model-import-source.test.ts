// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Every product a model import makes says, in its `.meta`, which model it came from (`source`, the model's uuid), so
 *        a product knows its source and folds under it; a re-import keeps it without
 *        rewriting an unchanged `.meta`; a file the model only names is not a product of it; and the asset index carries it.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { gltfDependenciesCollide, importModelFile } from '../src/assets/importModelFile';
import { scanAssetDatabase } from '../src/assets/assetDb';
import { cookAssets } from '../src/assets/cookAssets';
import { animatedTriangle } from './fixtures/gltfFixtures.mjs';
import { contentHashOf } from '../../sdk/src/asset/contentHash';

function triangleGltf(): string {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const indices = new Uint16Array([0, 1, 2, 0]);
    const bytes = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
    return JSON.stringify({
        asset: { version: '2.0' },
        scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'tri' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
        materials: [{ name: 'wall', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
        textures: [{ source: 0 }], images: [{ uri: 'wall.png' }],
        buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${bytes.toString('base64')}` }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 }, { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 }],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
            { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
        ],
    });
}

const metaOf = (abs: string) => JSON.parse(readFileSync(`${abs}.meta`, 'utf8').trimStart()) as { uuid: string; source?: string };

describe('a model import records where its products came from', () => {
    const roots: string[] = [];
    afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

    it('marks each product with the model, leaves a file the model only names alone, and the index reads it', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'model-source-'));
        roots.push(root);
        const dir = path.join(root, 'assets', 'models');
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'tri.gltf'), triangleGltf());
        writeFileSync(path.join(dir, 'wall.png'), Buffer.from('89504e470d0a1a0a', 'hex'));

        const first = await importModelFile({ root, destDir: 'assets/models', absSource: path.join(dir, 'tri.gltf') });
        // The model had no .meta yet: the import gave it one, so there is a uuid to name.
        const model = metaOf(path.join(dir, 'tri.gltf')).uuid;
        expect(model).toMatch(/^[0-9a-f-]{36}$/);
        const made = first.products.filter((p) => /\.(esmesh|esmaterial|esprefab)$/.test(p));
        expect(made.length).toBeGreaterThanOrEqual(3);
        for (const rel of made) expect(metaOf(path.join(root, rel)).source, rel).toBe(model);
        // The image is the artist's, beside the model: named by it, not made by it.
        expect(metaOf(path.join(dir, 'wall.png')).source).toBeUndefined();

        // Imported again: the same answer, and an unchanged .meta is not rewritten.
        const prefab = path.join(root, made.find((p) => p.endsWith('.esprefab'))!);
        const before = statSync(`${prefab}.meta`).mtimeMs;
        await new Promise((r) => setTimeout(r, 20));
        await importModelFile({ root, destDir: 'assets/models', absSource: path.join(dir, 'tri.gltf') });
        expect(metaOf(prefab).source).toBe(model);
        expect(statSync(`${prefab}.meta`).mtimeMs).toBe(before);

        const { index } = await scanAssetDatabase(root);
        const bySource = index.entries.filter((e) => e.source === model).map((e) => e.path).sort();
        expect(bySource).toEqual([...made].sort());
    });

    it('preserves an existing destination dependency even for a fixed import directory', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'model-source-dest-'));
        const originDir = mkdtempSync(path.join(tmpdir(), 'model-source-origin-'));
        roots.push(root, originDir);
        const dir = path.join(root, 'assets');
        mkdirSync(dir);
        const absSource = path.join(dir, 'tri.gltf');
        const previous = 'existing PNG', incoming = path.join(originDir, 'wall.png');
        writeFileSync(absSource, triangleGltf());
        writeFileSync(path.join(dir, 'wall.png'), previous);
        writeFileSync(incoming, 'a different PNG');
        const options = { root, absSource, originDir, destDir: 'assets' };
        await expect(importModelFile(options)).rejects.toThrow('conflicts with assets/wall.png');
        expect(readFileSync(path.join(dir, 'wall.png'), 'utf8')).toBe(previous);
        writeFileSync(incoming, previous);
        expect((await importModelFile(options)).products).toContain('assets/wall.png');
    });

    it('uses the indexed model settings and preserves product ownership with BOM-prefixed sidecars', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'model-source-bom-'));
        roots.push(root);
        const dir = path.join(root, 'assets');
        mkdirSync(dir);
        const absSource = path.join(dir, 'tri.gltf');
        const model = '22222222-2222-4222-8222-222222222222';
        writeFileSync(absSource, triangleGltf());
        writeFileSync(path.join(dir, 'wall.png'), 'image');
        writeFileSync(absSource + '.meta', '\uFEFF' + JSON.stringify({ uuid: model, type: 'model', importer: { scale: 12 } }));
        const before = await scanAssetDatabase(root, { write: false });
        expect(before.index.entries.find(entry => entry.uuid === model)?.importer?.scale).toBe(12);

        const options = { root, absSource, destDir: 'assets' };
        const imported = await importModelFile(options);
        const prefab = JSON.parse(readFileSync(path.join(root, imported.prefab!), 'utf8'));
        expect(prefab.entities[0].components.find((component: { type: string }) => component.type === 'Transform').data.scale)
            .toEqual({ x: 12, y: 12, z: 12 });
        const ids = imported.products.map(rel => {
            const abs = path.join(root, rel);
            const meta = metaOf(abs);
            expect(meta.source).toBe(model);
            writeFileSync(abs + '.meta', '\uFEFF' + readFileSync(abs + '.meta', 'utf8'));
            return meta.uuid;
        });

        const reimported = await importModelFile(options);
        expect(reimported.products).toEqual(imported.products);
        expect(reimported.products.map(rel => metaOf(path.join(root, rel)).uuid)).toEqual(ids);
        const after = await scanAssetDatabase(root, { write: false });
        expect(after.index.entries.filter(entry => entry.source === model).map(entry => entry.uuid).sort()).toEqual([...ids].sort());
    });

    it('keeps same-named assets independent and reuses the imported paths and UUIDs', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'model-product-collision-'));
        roots.push(root);
        const dir = path.join(root, 'assets');
        mkdirSync(dir);
        const absSource = path.join(dir, 'tri.gltf');
        const doc = JSON.parse(new TextDecoder().decode(animatedTriangle()));
        doc.meshes[0].primitives[0].material = 0;
        doc.materials = JSON.parse(triangleGltf()).materials;
        doc.textures = [{ source: 0 }];
        doc.images = [{ uri: 'wall.png' }];
        writeFileSync(absSource, JSON.stringify(doc));
        writeFileSync(path.join(dir, 'wall.png'), 'image');
        const source = '22222222-2222-4222-8222-222222222222';
        writeFileSync(absSource + '.meta', JSON.stringify({ uuid: source, type: 'model' }));
        const firstFallback = `tri_${contentHashOf(source + ':tri.esmesh')}.esmesh`;
        const prior = [
            ['tri.esmesh', 'mesh'], [firstFallback, 'mesh'], ['tri_m0.esmaterial', 'material'],
            ['tri_Turn.estimeline', 'animation'], ['tri.esprefab', 'prefab'],
        ].map(([name, type], index) => ({
            abs: path.join(dir, name), bytes: 'independent ' + name,
            meta: JSON.stringify({ uuid: `00000000-0000-4000-8000-00000000000${index}`, type }),
        }));
        for (const { abs, bytes, meta } of prior) {
            writeFileSync(abs, bytes);
            writeFileSync(abs + '.meta', meta);
        }

        const options = { root, absSource, destDir: 'assets' };
        const result = await importModelFile(options);
        for (const { abs, bytes, meta } of prior) {
            expect(readFileSync(abs, 'utf8')).toBe(bytes);
            expect(readFileSync(abs + '.meta', 'utf8')).toBe(meta);
        }
        const prefab = JSON.parse(readFileSync(path.join(root, result.prefab!), 'utf8'));
        const components = prefab.entities[0].components as { type: string; data: Record<string, string> }[];
        const renderer = components.find(component => component.type === 'MeshRenderer')!;
        expect(result.nodeMeshes.get('Turner')).toEqual([renderer.data.mesh]);
        const clip = components.find(component => component.type === 'TimelinePlayer')!.data.timeline;
        expect(result.clips.get('Turn')).toBe(clip);
        expect(result.products).toEqual([renderer.data.mesh, renderer.data.material, clip, result.prefab]);
        const ids = result.products.map(rel => metaOf(path.join(root, rel)).uuid);
        const { index } = await scanAssetDatabase(root, { write: false });
        expect(index.deps[ids[3]]).toEqual([metaOf(path.join(dir, 'wall.png')).uuid, ...ids.slice(0, 3)].sort());

        const scene = 'assets/main.esscene';
        writeFileSync(path.join(root, scene), JSON.stringify({ version: 4, name: 'Main', entities: [
            { id: 1, parent: null, prefab: result.prefab, overrides: [], added: [], removed: [] },
        ] }));
        writeFileSync(path.join(root, scene + '.meta'), JSON.stringify({ uuid: '33333333-3333-4333-8333-333333333333', type: 'scene' }));
        const cooked = await cookAssets(root, { entryScenes: [scene], outDir: 'build', contentAddressed: true });
        expect(cooked.failed).toEqual([]);
        expect(cooked.included).toEqual(expect.arrayContaining(ids));
        for (const { abs } of prior) expect(cooked.included).not.toContain(metaOf(abs).uuid);

        for (const { abs } of prior) { rmSync(abs); rmSync(abs + '.meta'); }
        const again = await importModelFile(options);
        expect(again.products).toEqual(result.products);
        expect(again.products.map(rel => metaOf(path.join(root, rel)).uuid)).toEqual(ids);
    });

    it('uses the same beside-model geometry for preflight, import and reimport', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'model-buffer-dest-'));
        const originDir = mkdtempSync(path.join(tmpdir(), 'model-buffer-origin-'));
        roots.push(root, originDir);
        const dir = path.join(root, 'assets');
        mkdirSync(dir);
        const doc = JSON.parse(triangleGltf());
        const bytes = Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64');
        doc.buffers[0].uri = 'original/shared%20mesh.bin';
        writeFileSync(path.join(originDir, 'shared mesh.bin'), bytes);
        const absSource = path.join(dir, 'tri.gltf');
        const originSource = path.join(originDir, 'tri.gltf');
        writeFileSync(originSource, JSON.stringify(doc));
        writeFileSync(absSource, JSON.stringify(doc));
        const options = { root, absSource, destDir: 'assets' };
        expect(await gltfDependenciesCollide(originSource, dir)).toBe(false);
        const imported = await importModelFile({ ...options, originDir });
        expect(imported.prefab).toBe('assets/tri.esprefab');
        expect(imported.products).toContain('assets/shared mesh.bin');
        expect(readFileSync(path.join(dir, 'shared mesh.bin'))).toEqual(bytes);
        expect(await gltfDependenciesCollide(originSource, dir)).toBe(true);
        expect((await importModelFile(options)).prefab).toBe(imported.prefab);
    });
});
