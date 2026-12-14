// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { decodeMesh, MeshChannel, validatePrefab, type PrefabData } from 'esengine';
import { bakeModelFiles, type ModelFile } from '../src/modeling/modelFiles';
import { bakeModel, HAIR_CUTOFF, renderModelSheet, validateModelSource, type ModelStep } from '../src/modeling';
import { encodeRgbaPng } from '../src/assets/png';

const slab: ModelStep = { id: 'dense', op: 'box', size: [2, 0.4, 2], color: [0.5, 0.5, 0.5], tag: 'slab' };
const thin: ModelStep = { op: 'decimate', from: 'dense', ratio: 1 };
const text = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(new TextDecoder().decode(bytes));

describe('the files a still model bakes to', () => {
    it('reports face colour authored after the colour map source, without overriding that source', () => {
        const paint = { op: 'paint', id: 'finish', faces: 'all', color: [0.1, 0.3, 0.5] };
        const build = (from: string, color: boolean, extra: unknown[] = []) => bakeModel(validateModelSource({
            version: 1, steps: [slab, paint, ...extra], normalBake: { from, size: 64, color },
        })).report.warnings.filter(w => w.includes('colour map source'));
        expect(build('dense', true)).toEqual([expect.stringMatching(/finish.*colour map source.*dense.*normalBake.from/)]);
        expect(build('finish', true)).toEqual([]);
        expect(build('dense', false)).toEqual([]);
        const stain = { op: 'stain', where: 'cavity', reach: 0.3, color: [1, 0, 0] };
        expect(build('finish', true, [stain])).toHaveLength(1);
        expect(build('finish', true, [{ ...stain, texel: true }])).toEqual([]);
    });

    it('are its mesh alone where nothing asks for more', async () => {
        const { files, renderer } = await bakeModelFiles({ version: 1, steps: [slab] }, 'crate');
        expect(files.map((f) => f.name)).toEqual(['crate.esmesh']);
        expect(renderer).toMatchObject({ mesh: 'crate.esmesh', lit: true, opaque: true, cullBackfaces: true });
    });

    it('are named by the stem, with the maps the bake asks for and the material that reads them', async () => {
        const { files, renderer } = await bakeModelFiles({
            version: 1, normalBake: { from: 'dense', size: 128, color: true, surface: true, occlusion: true },
            steps: [{ ...slab, id: 'box' }, { id: 'dense', op: 'paint', faces: '+y', glow: 1 }, thin],
        }, 'crate');
        // The surface map carries the occlusion and the share that glows, so neither is a file: three maps, not five.
        expect(files.map((f) => f.name)).toEqual(['crate.esmesh', 'crate_normal.png', 'crate_color.png', 'crate_surface.png', 'crate.esmaterial']);
        const properties = text(files.at(-1)!.bytes).properties as Record<string, unknown>;
        expect(properties).toMatchObject({ u_normalMap: 'crate_normal.png', u_metallicRoughnessMap: 'crate_surface.png', u_occlusionMap: 'crate_surface.png', u_emissiveMap: 'crate_color.png', u_emissiveMask: 1 });
        expect(renderer).toMatchObject({ material: 'crate.esmaterial', texture: 'crate_color.png' });
    });

    it('writes the occlusion and the glow as maps of their own where there is no surface map to carry them', async () => {
        const { files } = await bakeModelFiles({
            version: 1, normalBake: { from: 'dense', size: 128, color: true, occlusion: true },
            steps: [{ ...slab, id: 'box' }, { id: 'dense', op: 'paint', faces: '+y', glow: 1 }, thin],
        }, 'crate');
        expect(files.map((f) => f.name)).toEqual(['crate.esmesh', 'crate_normal.png', 'crate_color.png', 'crate_emissive.png', 'crate_occlusion.png', 'crate.esmaterial']);
        const properties = text(files.at(-1)!.bytes).properties as Record<string, unknown>;
        expect(properties).toMatchObject({ u_occlusionMap: 'crate_occlusion.png', u_emissiveMap: 'crate_emissive.png' });
        expect(properties.u_emissiveMask).toBeUndefined();
    });

    it('marks every map as data and as large as it was baked, so a build does not ship it smaller', async () => {
        const { files } = await bakeModelFiles({
            version: 1, normalBake: { from: 'dense', size: 256, color: true, occlusion: { size: 128 } }, steps: [slab, thin],
        }, 'crate');
        const maps = Object.fromEntries(files.filter((f) => f.name.endsWith('.png')).map((f) => [f.name, f.importer]));
        expect(maps).toEqual({
            'crate_normal.png': { sRGB: false, maxSize: 256 },
            'crate_color.png': { sRGB: false, maxSize: 256 },
            'crate_occlusion.png': { sRGB: false, maxSize: 128 },
        });
    });

    it('writes a clear coat the source asks for, and none it does not', async () => {
        const coated = await bakeModelFiles({ version: 1, material: { roughness: 0.5, coat: 0.6 }, steps: [slab] }, 'crate');
        expect(text(coated.files.at(-1)!.bytes).properties).toMatchObject({ u_clearcoat: 0.6, u_clearcoatRoughness: 0.1 });
        const tuned = await bakeModelFiles({ version: 1, material: { coat: 1, coatRoughness: 0.3 }, steps: [slab] }, 'crate');
        expect(text(tuned.files.at(-1)!.bytes).properties).toMatchObject({ u_clearcoat: 1, u_clearcoatRoughness: 0.3 });
        const plain = await bakeModelFiles({ version: 1, material: { roughness: 0.5 }, steps: [slab] }, 'crate');
        expect(text(plain.files.at(-1)!.bytes).properties).not.toHaveProperty('u_clearcoat');
        expect(() => validateModelSource({ version: 1, material: { coat: 2 }, steps: [slab] })).toThrow(/material\.coat must be 0\.\.1/);
    });

    it('draws the contact sheet when asked', async () => {
        const { sheet } = await bakeModelFiles({ version: 1, steps: [slab] }, 'crate', { sheet: true });
        expect(Array.from(sheet!.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47]);
    });

    it('writes a tree whole: its picture, a material cut out by it that sways, and the cards that stand for it far off', async () => {
        const { files, renderer, far } = await bakeModelFiles({ version: 1, steps: [{ op: 'tree', height: 12, species: 'birch', seed: 2 }] }, 'birch');
        expect(files.map((f) => f.name).sort()).toEqual(['birch.esmaterial', 'birch.esmesh', 'birch_far.esmaterial', 'birch_far.esmesh', 'birch_far.png', 'birch_far_normal.png', 'birch_leaves.png', 'birch_leaves_normal.png']);
        // Its picture and the relief that goes with it: bark runs past the picture's side, so both say they repeat, and the relief is numbers.
        expect(files.find((f) => f.name === 'birch_leaves.png')!.importer).toEqual({ wrapMode: 'repeat' });
        expect(files.find((f) => f.name === 'birch_leaves_normal.png')!.importer).toEqual({ sRGB: false, wrapMode: 'repeat' });
        expect(far).toEqual({ mesh: 'birch_far.esmesh', texture: 'birch_far.png', material: 'birch_far.esmaterial' });
        // The cards' own material: the tree's, with their normal map, each face drawn from its own side.
        const cards = JSON.parse(new TextDecoder().decode(files.find((f) => f.name === 'birch_far.esmaterial')!.bytes));
        expect(cards).toMatchObject({ shader: 'builtin:tree', cull: 1 });
        expect(cards.properties).toMatchObject({ u_normalMap: 'birch_far_normal.png', u_alphaCutoff: 0.35, u_treeHeight: 12 });
        expect(files.find((f) => f.name === 'birch_far_normal.png')!.importer).toEqual({ sRGB: false });
        expect(files.find((f) => f.name === 'birch_far.png')!.importer).toEqual({ sRGB: false });
        const material = JSON.parse(new TextDecoder().decode(files.find((f) => f.name === 'birch.esmaterial')!.bytes));
        expect(material.shader).toBe('builtin:tree');
        expect(material.properties).toMatchObject({ u_alphaCutoff: 0.35, u_translucency: 0.6, u_treeHeight: 12, u_normalMap: 'birch_leaves_normal.png' });
        expect(renderer).toMatchObject({ mesh: 'birch.esmesh', material: 'birch.esmaterial', texture: 'birch_leaves.png', cullBackfaces: false });
        // A bare tree is cut out too, for its far cards, and lets no light through its wood.
        const bare = await bakeModelFiles({ version: 1, steps: [{ op: 'tree', height: 12, species: 'birch', leaves: 'none' }] }, 'snag');
        const wood = JSON.parse(new TextDecoder().decode(bare.files.find((f) => f.name === 'snag.esmaterial')!.bytes));
        expect(wood.properties.u_alphaCutoff).toBe(0.35);
        expect(wood.properties.u_translucency).toBeUndefined();
        expect(bare.far).toMatchObject({ mesh: 'snag_far.esmesh', texture: 'snag_far.png' });
    });

    it('writes a rock with the grain of its stone, as numbers, and a material that lays it over the rock', async () => {
        const { files, renderer } = await bakeModelFiles({ version: 1, steps: [{ op: 'rock', size: 2, kind: 'crag', detail: 1 }] }, 'crag');
        expect(files.map((f) => f.name).sort()).toEqual(['crag.esmaterial', 'crag.esmesh', 'crag_grain.png']);
        // It says it repeats: left unsaid, one backend repeats it and another stops it at its edge.
        expect(files.find((f) => f.name === 'crag_grain.png')!.importer).toEqual({ sRGB: false, wrapMode: 'repeat' });
        const material = JSON.parse(new TextDecoder().decode(files.find((f) => f.name === 'crag.esmaterial')!.bytes));
        expect(material.shader).toBe('builtin:model');
        expect(material.properties).toMatchObject({ u_detailMap: 'crag_grain.png', u_detailStrength: 0.5 });
        expect(material.properties.u_detailSize).toBeGreaterThan(0.6);
        expect(renderer).toMatchObject({ mesh: 'crag.esmesh', material: 'crag.esmaterial' });
    });
});

describe('the files a moving model bakes to', () => {
    const arm = {
        version: 1, rig: { joints: [{ name: 'base', at: [0, 0, 0] }, { name: 'tip', at: [0, 1, 0], parent: 'base' }] },
        steps: [{ op: 'cylinder', radius: 0.2, height: 1, at: [0, 0.5, 0] }],
    };
    const bend = { name: 'bend', duration: 1, loop: false, tracks: [{ joint: 'tip', rotate: [[0, 0, 0, 0], [1, 0, 0, 30]] }] };
    const read = <T = Record<string, unknown>>(files: ModelFile[], name: string): T =>
        JSON.parse(new TextDecoder().decode(files.find((f) => f.name === name)!.bytes));
    const entities = (files: ModelFile[]) => {
        const prefab = read<PrefabData>(files, 'arm.esprefab');
        expect(validatePrefab(prefab)).toEqual([]);
        return prefab.entities;
    };

    it('places a right-facing profile and the back beside the measured front in a character sheet', async () => {
        const source = { ...arm, steps: [{
            op: 'turnaround', origin: [10, 100, 150], unitsPerPixel: 0.01,
            rows: [[0, 4, 16, 143, 157], [80, 2, 18, 142, 158], [100, 0, 20, 142, 180]],
        }] };
        const { sheet } = await bakeModelFiles(source, 'boot', { sheet: true });
        const expected = renderModelSheet(bakeModel(source), ['front', 'left', 'back', 'iso'], 512);
        expect(sheet).toEqual(encodeRgbaPng(expected.width, expected.height, expected.rgba));
    });

    it('keeps a rest pose without inventing a player and places accessories on their joints', async () => {
        const { files } = await bakeModelFiles({ ...arm, attach: [{ joint: 'tip', prefab: 'assets/bracelet.esprefab' }] }, 'arm');
        const [root, , tip, band] = entities(files);
        expect(root.components.map((c) => c.type)).toEqual(['Transform', 'MeshRenderer', 'MeshSkin']);
        expect(band.parent).toBe(tip.prefabEntityId);
        expect(band.nestedPrefab?.prefabPath).toBe('assets/bracelet.esprefab');
    });

    it('writes a bound mesh and a prefab whose hierarchy the first clip plays', async () => {
        const { files, prefab } = await bakeModelFiles({
            ...arm, material: { alpha: 'blend', texture: 'assets/art/fabric.png' }, animations: [bend],
        }, 'arm', { assetDir: 'assets/people/' });
        expect(prefab).toBe('assets/people/arm.esprefab');
        const mesh = decodeMesh(files.find((f) => f.name === 'arm.esmesh')!.bytes);
        expect(mesh.channels.map((c) => c.semantic)).toEqual(expect.arrayContaining([MeshChannel.Joints, MeshChannel.Weights]));
        expect(mesh.inverseBindMatrices).toHaveLength(32);
        expect(mesh.inverseBindMatrices![16 + 13]).toBeCloseTo(-1);
        const [root, base, tip] = entities(files);
        expect(files.map((f) => f.name)).toContain('arm.esmaterial');
        expect(root.components).toEqual(expect.arrayContaining([
            { type: 'MeshRenderer', data: expect.objectContaining({
                mesh: 'assets/people/arm.esmesh', material: 'assets/people/arm.esmaterial', texture: 'assets/art/fabric.png', opaque: false,
            }) },
            { type: 'MeshSkin', data: { joints: [base.prefabEntityId, tip.prefabEntityId] } },
            { type: 'TimelinePlayer', data: { timeline: 'assets/people/arm_bend.estimeline', playing: true } },
        ]));
        expect(tip.parent).toBe(base.prefabEntityId);
        expect(tip.components[0].data.position).toEqual({ x: 0, y: 1, z: 0 });
        expect(read(files, 'arm_bend.estimeline')).toMatchObject({
            wrapMode: 'once', tracks: [{ childPath: `${base.name}/${tip.name}`, component: 'Transform' }],
        });
    });

    it('plays all clips through a controller when supplied, using local filenames inside it', async () => {
        const { files } = await bakeModelFiles({
            ...arm, animations: [bend, { ...bend, name: 'idle', loop: true }],
            controller: { initial: 'Idle', states: [{ name: 'Idle', clip: 'idle' }, { name: 'Bend', clip: 'bend' }] },
        }, 'arm', { assetDir: 'assets/people' });
        expect(files.map((f) => f.name)).toEqual(expect.arrayContaining(['arm_bend.estimeline', 'arm_idle.estimeline']));
        expect(read(files, 'arm.esanimator')).toMatchObject({
            initialState: 'Idle', states: [{ motion: { clip: 'arm_idle.estimeline', loop: true } }, { motion: { clip: 'arm_bend.estimeline', loop: false } }],
        });
        const root = entities(files)[0];
        expect(root.components.find((c) => c.type === 'Animator')?.data.controller).toBe('assets/people/arm.esanimator');
        expect(root.components.some((c) => c.type === 'TimelinePlayer')).toBe(false);
    });

    it('plays expression tracks even on a mesh without a skeleton', async () => {
        const { files } = await bakeModelFiles({
            version: 1, steps: [slab], shapes: [{ name: 'lift', moves: [{ faces: '+y', translate: [0, 0.1, 0] }] }],
            animations: [{ name: 'rise', duration: 1, shapes: [{ name: 'lift', value: [[0, 0], [1, 1]] }] }],
        }, 'arm');
        const root = entities(files)[0];
        expect(root.components.some((c) => c.type === 'MeshSkin')).toBe(false);
        expect(root.components.find((c) => c.type === 'MeshMorph')?.data.weights).toEqual([0]);
        expect(read(files, 'arm_rise.estimeline')).toMatchObject({
            tracks: [{ childPath: '', component: 'MeshMorph', channels: [{ property: 'weights.0' }] }],
        });
    });

    it('keeps the spring chains and the data maps of a hair rig together', async () => {
        const { files, renderer } = await bakeModelFiles({
            version: 1, steps: [{ op: 'sphere', radius: 1 }, { op: 'hair', faces: 'all', count: 10, length: 0.5 }],
            hairSway: { chains: 2, bones: 3, stiffness: 0.25 },
        }, 'arm', { assetDir: 'assets/hair' });
        expect(renderer).toMatchObject({ texture: 'arm_strands.png', material: 'arm.esmaterial', cullBackfaces: false });
        expect(files.filter((f) => f.name.endsWith('.png')).map((f) => f.importer)).toEqual([
            { sRGB: false, mipCoverage: HAIR_CUTOFF }, { sRGB: false }, { sRGB: false },
        ]);
        expect(read(files, 'arm.esmaterial')).toMatchObject({
            shader: 'builtin:hair', properties: { u_flowMap: 'arm_flow.png', u_shiftMap: 'arm_shift.png' },
        });
        const rows = entities(files);
        expect(rows[0].components.find((c) => c.type === 'MeshRenderer')?.data.texture).toBe('assets/hair/arm_strands.png');
        const springs = rows.flatMap((e) => e.components).filter((c) => c.type === 'SpringBone');
        expect(springs).toHaveLength(2);
        expect(springs[0].data.stiffness).toEqual(0.25);
    });
});
