// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A model's DDS images arrive as PNG, and maps whose pixels contradict their slot are called out.
 */
import { describe, it, expect } from 'vitest';
import { PNG } from 'pngjs';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareModelImages } from '../src/assets/modelImages';
import { importModelFile } from '../src/assets/importModelFile';
import { cookAssets } from '../src/assets/cookAssets';
import { encodeRgbaPng } from '../src/assets/png';
import { importedImageSettings, type ImportedMaterial, type ModelImportResult } from '../src/assets/modelImport';
import { plainTriangle } from './fixtures/gltfFixtures.mjs';

/** An 8x8 uncompressed BGRA DDS, every texel `bgra`. */
function dds(bgra: number[]): Uint8Array {
    const head = new Uint8Array(128);
    const v = new DataView(head.buffer);
    v.setUint32(0, 0x20534444, true);
    v.setUint32(4, 124, true);
    v.setUint32(12, 8, true);
    v.setUint32(16, 8, true);
    v.setUint32(80, 0x41, true);
    v.setUint32(88, 32, true);
    v.setUint32(92, 0x00ff0000, true);
    return new Uint8Array([...head, ...new Array(64).fill(bgra).flat()]);
}

function png(pixel: (i: number) => number[]): Uint8Array {
    const rgba = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < 64; i++) rgba.set(pixel(i), i * 4);
    return encodeRgbaPng(8, 8, rgba);
}

function model(material: Partial<ImportedMaterial>, externalFiles: string[] = []): ModelImportResult {
    const mat = { index: 0, name: 'm', baseColor: [1, 1, 1, 1], opaque: true, cullBackfaces: true, ...material } as ImportedMaterial;
    return {
        meshes: [{ material: mat } as ModelImportResult['meshes'][number]],
        textures: [], externalFiles, nodes: [], animations: [], warnings: [],
    };
}

describe('preparing a model\'s images', () => {
    it('retains specular RGB and linear gloss alpha while scheduling one explicit shader decode', () => {
        const packed = png(i => [40 + i, 100, 180, 70 + i]);
        const result = model({
            specularGlossiness: { specular: [1, 1, 1], glossiness: 1 },
            specularGlossinessTexture: { file: 'packed.png', external: true, settings: { sRGB: true, wrapMode: 'clamp' } },
        }, ['packed.png']);
        prepareModelImages(result, () => packed);
        expect(result.meshes[0]!.material!.specularGlossinessTexture).toEqual({ file: 'packed.png', external: true, settings: { sRGB: false, wrapMode: 'clamp' } });
        expect(importedImageSettings(result.meshes).get('packed.png')?.settings).toMatchObject({ sRGB: false, wrapMode: 'clamp' });
        expect(result.textures).toEqual([]);
        expect(result.externalFiles).toEqual(['packed.png']);
    });

    it('turns an external DDS into a PNG, keeping its sampler settings and source dependency', () => {
        const files: Record<string, Uint8Array> = { 'Textures/Wall.dds': dds([30, 20, 10, 255]) };
        const result = model({ baseColorTexture: { file: 'Textures/Wall.dds', external: true, settings: { wrapMode: 'clamp' } } },
            ['scene.bin', 'Textures/Wall.dds']);
        prepareModelImages(result, uri => files[uri] ?? null);

        expect(result.meshes[0]!.material!.baseColorTexture).toEqual({ file: 'Wall.png', external: false, settings: { wrapMode: 'clamp' } });
        expect(result.externalFiles).toEqual(['scene.bin', 'Textures/Wall.dds']);
        const decoded = PNG.sync.read(Buffer.from(result.textures[0]!.bytes));
        expect([...decoded.data.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
    });

    it('converts a DDS beside the model when the authored path is unavailable and prefers an exact match', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'model-dds-beside-'));
        try {
            const dir = path.join(root, 'assets');
            const absSource = path.join(dir, 'wall.gltf');
            mkdirSync(path.join(dir, 'original'), { recursive: true });
            const doc = JSON.parse(new TextDecoder().decode(plainTriangle()));
            doc.images = [{ uri: 'original/wall%20paint.dds' }];
            doc.textures = [{ source: 0 }];
            doc.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }];
            doc.meshes[0].primitives[0].material = 0;
            writeFileSync(absSource, JSON.stringify(doc));
            writeFileSync(path.join(dir, 'wall paint.dds'), dds([30, 20, 10, 255]));
            const run = async (color: number[]) => {
                const result = await importModelFile({ root, absSource, destDir: 'assets' });
                expect(result.warnings).not.toContainEqual(expect.stringContaining('could not be read'));
                const texture = result.products.find(file => file.endsWith('.png'))!;
                expect(texture).toBeDefined();
                const prefab = JSON.parse(readFileSync(path.join(root, result.prefab!), 'utf8'));
                expect(prefab.entities.flatMap((entity: { components: unknown[] }) => entity.components))
                    .toContainEqual(expect.objectContaining({ type: 'MeshRenderer', data: expect.objectContaining({ texture }) }));
                expect([...PNG.sync.read(readFileSync(path.join(root, texture))).data.subarray(0, 4)]).toEqual(color);
                return texture;
            };
            const first = await run([10, 20, 30, 255]);
            writeFileSync(path.join(dir, 'original/wall paint.dds'), dds([60, 50, 40, 255]));
            expect(await run([40, 50, 60, 255])).toBe(first);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });

    it('keeps a converted DDS from taking the name of an authored PNG', () => {
        const result = model({
            baseColorTexture: { file: 'day/paint.dds', external: true },
            emissiveTexture: { file: './paint.png', external: true },
        }, ['day/paint.dds', './paint.png']);
        prepareModelImages(result, file => file.endsWith('.dds') ? dds([30, 20, 10, 255]) : null);
        expect(result.textures[0]?.name).toBe(result.meshes[0]?.material?.baseColorTexture?.file);
        expect(result.textures[0]?.name).not.toBe('paint.png');
        expect(result.meshes[0]?.material?.emissiveTexture).toEqual({ file: './paint.png', external: true });
    });

    it('keeps distinct maps with the same DDS name across traversal order and in a cooked package', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'model-dds-maps-'));
        try {
            const readJson = (file: string) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
            const maps = ['day/paint.dds', 'night/paint.dds'];
            const colors = [[230, 40, 15, 255], [12, 35, 240, 255]];
            for (const [i, file] of maps.entries()) {
                mkdirSync(path.dirname(path.join(root, 'assets', file)), { recursive: true });
                const [r, g, b, a] = colors[i]!;
                writeFileSync(path.join(root, 'assets', file), dds([b!, g!, r!, a!]));
            }
            const doc = JSON.parse(new TextDecoder().decode(plainTriangle()));
            const primitive = doc.meshes[0].primitives[0];
            doc.images = maps.map(uri => ({ uri }));
            doc.textures = maps.map((_, source) => ({ source }));
            doc.materials = maps.map((_, index) => ({ pbrMetallicRoughness: { baseColorTexture: { index }, metallicFactor: 0 } }));
            doc.meshes = maps.map((_, material) => ({ primitives: [{ ...primitive, material }] }));
            doc.nodes = [{ name: 'Day', mesh: 0 }, { name: 'Night', mesh: 1 }];
            doc.scenes = [{ nodes: [0, 1] }];
            doc.scene = 0;
            const absSource = path.join(root, 'assets/robot.gltf');
            const run = async () => {
                writeFileSync(absSource, JSON.stringify(doc));
                const result = await importModelFile({ root, absSource, destDir: 'assets' });
                const prefab = readJson(result.prefab!) as { entities: { name: string; components: { type: string; data: { texture: string } }[] }[] };
                const refs = ['Day', 'Night'].map(name => prefab.entities.find(e => e.name === name)!.components.find(c => c.type === 'MeshRenderer')!.data.texture);
                expect(new Set(refs).size).toBe(2);
                expect(refs.map(ref => [...PNG.sync.read(readFileSync(path.join(root, ref))).data.subarray(0, 4)])).toEqual(colors);
                return { refs, uuids: refs.map(ref => readJson(`${ref}.meta`).uuid), prefab: result.prefab };
            };
            const first = await run();
            doc.meshes.reverse();
            for (const node of doc.nodes) node.mesh = 1 - node.mesh;
            doc.images.reverse();
            for (const texture of doc.textures) texture.source = 1 - texture.source;
            doc.scenes[0].nodes.reverse();
            expect(await run()).toEqual(first);

            const scene = 'assets/main.esscene';
            writeFileSync(path.join(root, scene), JSON.stringify({ version: 4, name: 'Main', entities: [
                { id: 1, prefab: first.prefab, parent: null, overrides: [], added: [], removed: [] },
            ] }));
            writeFileSync(path.join(root, `${scene}.meta`), JSON.stringify({ version: '2.0', uuid: 'main', type: 'scene', importer: {} }));
            const cooked = await cookAssets(root, { entryScenes: [scene], outDir: 'out', contentAddressed: true });
            expect(cooked.ok, [...cooked.failed, ...cooked.warnings].join('\n')).toBe(true);
            const manifest = readJson('out/assets.manifest.json') as { entries: { sourcePath: string; path: string }[] };
            const shipped = first.refs.map(ref => manifest.entries.find(entry => entry.sourcePath === ref)!.path);
            expect(shipped.map(file => [...PNG.sync.read(readFileSync(path.join(cooked.outDir, file))).data.subarray(0, 4)])).toEqual(colors);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });

    it('keeps products owned by each model when two models generate the same PNG name', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'model-dds-owners-'));
        try {
            const file = (rel: string) => path.join(root, 'assets', rel);
            const colors = [[230, 40, 15, 255], [12, 35, 240, 255]];
            const models = ['day', 'night'];
            for (const [i, name] of models.entries()) {
                mkdirSync(file(name), { recursive: true });
                const [r, g, b, a] = colors[i]!;
                writeFileSync(file(`${name}/paint.dds`), dds([b!, g!, r!, a!]));
                const doc = JSON.parse(new TextDecoder().decode(plainTriangle()));
                doc.images = [{ uri: `${name}/paint.dds` }];
                doc.textures = [{ source: 0 }];
                doc.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }];
                doc.meshes[0].primitives[0].material = 0;
                writeFileSync(file(`${name}.gltf`), JSON.stringify(doc));
            }
            const importModel = async (name: string) => {
                const result = await importModelFile({ root, absSource: file(`${name}.gltf`), destDir: 'assets' });
                const texture = result.products.find(p => p.endsWith('.png'))!;
                const prefab = JSON.parse(readFileSync(path.join(root, result.prefab!), 'utf8')) as {
                    entities: { components: { type: string; data: { texture?: string } }[] }[];
                };
                const renderer = prefab.entities.flatMap(entity => entity.components).find(c => c.type === 'MeshRenderer');
                expect(renderer?.data.texture).toBe(texture);
                return texture;
            };
            const pixels = (rel: string) => [...PNG.sync.read(readFileSync(path.join(root, rel))).data.subarray(0, 4)];
            const meta = (rel: string) => JSON.parse(readFileSync(path.join(root, rel + '.meta'), 'utf8'));
            const day = await importModel('day');
            const dayMeta = meta(day);
            const night = await importModel('night');
            expect(night).not.toBe(day);
            const nightMeta = meta(night);
            expect(nightMeta.source).not.toBe(dayMeta.source);
            expect(pixels(day)).toEqual(colors[0]);
            expect(pixels(night)).toEqual(colors[1]);
            expect(meta(day)).toEqual(dayMeta);

            // A previously occupied name can become free. The other model keeps its established output.
            renameSync(path.join(root, day), file('saved-day.png'));
            renameSync(path.join(root, day + '.meta'), file('saved-day.png.meta'));
            expect(await importModel('night')).toBe(night);
            expect(meta(night)).toEqual(nightMeta);
            expect(pixels(night)).toEqual(colors[1]);
        } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
    });

    it('packs separate metalness, roughness and occlusion maps the way glTF does', () => {
        const files: Record<string, Uint8Array> = {
            'metal.png': png(() => [200, 0, 0, 255]),
            'rough.png': png(() => [60, 0, 0, 255]),
            'ao.png': png(() => [150, 0, 0, 255]),
        };
        const result = model({
            metallic: 0.3, roughness: 0.5,
            separateMaps: {
                metalness: { file: 'metal.png', external: true }, roughness: { file: 'rough.png', external: true },
                occlusion: { file: 'ao.png', external: true },
            },
        }, ['metal.png', 'rough.png', 'ao.png']);
        prepareModelImages(result, uri => files[uri] ?? null);
        const material = result.meshes[0]!.material!;
        expect(material.separateMaps).toBeUndefined();
        expect(material.metallicRoughnessTexture).toEqual({ file: 'm_orm.png', external: false, settings: { sRGB: false } });
        expect(material.occlusionTexture?.file).toBe('m_orm.png');
        // The factors step aside, since the maps now say it.
        expect(material.metallic).toBe(1);
        expect(material.roughness).toBe(1);
        const packed = PNG.sync.read(Buffer.from(result.textures.find(t => t.name === 'm_orm.png')!.bytes));
        expect([...packed.data.subarray(0, 4)]).toEqual([150, 60, 200, 255]);
    });

    it('inverts a glossiness map, and leaves a channel with no image at full so the factor speaks', () => {
        const files: Record<string, Uint8Array> = { 'gloss.png': png(() => [230, 0, 0, 255]) };
        const result = model({ metallic: 0.3, roughness: 0.5, separateMaps: { roughness: { file: 'gloss.png', external: true }, roughnessIsGlossiness: true } },
            ['gloss.png']);
        prepareModelImages(result, uri => files[uri] ?? null);
        const material = result.meshes[0]!.material!;
        expect(material.metallic).toBe(0.3);
        expect(material.roughness).toBe(1);
        const packed = PNG.sync.read(Buffer.from(result.textures[0]!.bytes));
        expect([...packed.data.subarray(0, 4)]).toEqual([255, 25, 255, 255]);
    });

    it('says so when a map cannot be read, and keeps the constants', () => {
        const files: Record<string, Uint8Array> = { 'metal.png': png(() => [200, 0, 0, 255]), 'rough.jpg': new Uint8Array([1, 2, 3]) };
        const result = model({ metallic: 0.3, roughness: 0.5, separateMaps: { metalness: { file: 'metal.png', external: true }, roughness: { file: 'rough.jpg', external: true } } },
            ['metal.png', 'rough.jpg']);
        prepareModelImages(result, uri => files[uri] ?? null);
        const material = result.meshes[0]!.material!;
        expect(material.metallicRoughnessTexture).toBeUndefined();
        expect(result.warnings.join('\n')).toMatch(/could not be packed/);
    });

    it('drops an occlusion map that is zero everywhere, and says so', () => {
        const result = model({ occlusionTexture: { file: 'orm.png', external: true }, occlusionStrength: 1 });
        prepareModelImages(result, () => png(i => [0, 100 + i, 0, 255]));
        expect(result.meshes[0]!.material!.occlusionTexture).toBeUndefined();
        expect(result.meshes[0]!.material!.occlusionStrength).toBeUndefined();
        expect(result.warnings.join('\n')).toMatch(/occlusion map orm\.png is zero in every texel/);
    });

    it('keeps an occlusion map with any light in it', () => {
        const result = model({ occlusionTexture: { file: 'orm.png', external: true } });
        prepareModelImages(result, () => png(i => [i === 5 ? 1 : 0, 0, 0, 255]));
        expect(result.meshes[0]!.material!.occlusionTexture?.file).toBe('orm.png');
    });

    it('notices a map that is one colour, and still imports it', () => {
        const result = model({ metallicRoughnessTexture: { file: 'Spec.dds', external: true } });
        prepareModelImages(result, () => dds([0, 188, 0, 255]));
        expect(result.meshes[0]!.material!.metallicRoughnessTexture?.file).toBe('Spec.png');
        expect(result.warnings).toEqual(['Spec.dds is one colour (0, 188, 0, 255) across 8x8 — a material constant would say the same']);
    });

    it('reads an FBX base colour\'s alpha as a cutout, a see-through surface, or nothing', () => {
        const run = (alpha: (i: number) => number, alphaFromBaseColor = true) => {
            const result = model({ baseColorTexture: { file: 'leaf.png', external: true } });
            prepareModelImages(result, () => png(i => [90, 120, 40, alpha(i)]), { alphaFromBaseColor });
            const m = result.meshes[0]!.material!;
            return { cutoff: m.alphaCutoff, opaque: m.opaque, mipCoverage: m.baseColorTexture?.settings?.mipCoverage };
        };
        // A cutout's mips are told the cutoff, so distance does not thin it.
        expect(run(i => (i % 4 === 0 ? 0 : 255))).toEqual({ cutoff: 0.5, opaque: true, mipCoverage: 0.5 });
        expect(run(() => 128)).toEqual({ cutoff: undefined, opaque: false, mipCoverage: undefined });
        expect(run(() => 255)).toEqual({ cutoff: undefined, opaque: true, mipCoverage: undefined });
        // A glTF says its alpha mode itself; an OPAQUE one ignores the channel.
        expect(run(i => (i % 4 === 0 ? 0 : 255), false)).toEqual({ cutoff: undefined, opaque: true, mipCoverage: undefined });
    });

    it('marks the maps that hold numbers as not sRGB, and leaves colour alone', () => {
        const result = model({
            baseColorTexture: { file: 'base.jpg', external: true },
            emissiveTexture: { file: 'glow.jpg', external: true },
            normalTexture: { file: 'n.jpg', external: true, settings: { wrapMode: 'clamp' } },
            metallicRoughnessTexture: { file: 'mr.jpg', external: true },
            occlusionTexture: { file: 'ao.jpg', external: true },
        });
        prepareModelImages(result, () => null);
        const m = result.meshes[0]!.material!;
        expect([m.baseColorTexture?.settings, m.emissiveTexture?.settings]).toEqual([undefined, undefined]);
        expect(m.normalTexture?.settings).toEqual({ wrapMode: 'clamp', sRGB: false });
        expect([m.metallicRoughnessTexture?.settings, m.occlusionTexture?.settings])
            .toEqual([{ sRGB: false }, { sRGB: false }]);
    });

    it('skips a DDS it cannot read rather than referencing a file nothing loads', () => {
        const result = model({ normalTexture: { file: 'gone.dds', external: true } }, ['gone.dds']);
        prepareModelImages(result, () => null);
        expect(result.meshes[0]!.material!.normalTexture).toBeUndefined();
        expect(result.warnings.join('\n')).toMatch(/gone\.dds could not be read/);
    });
});
