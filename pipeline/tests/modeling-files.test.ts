// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { bakeModelFiles } from '../src/modeling/modelFiles';
import { validateModelSource, type ModelStep } from '../src/modeling';

const slab: ModelStep = { id: 'dense', op: 'box', size: [2, 0.4, 2], color: [0.5, 0.5, 0.5], tag: 'slab' };
const thin: ModelStep = { op: 'decimate', from: 'dense', ratio: 1 };
const text = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(new TextDecoder().decode(bytes));

describe('the files a still model bakes to', () => {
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

    it('leaves a model with a rig to the editor, and says so', async () => {
        await expect(bakeModelFiles({
            version: 1, rig: { joints: [{ name: 'root', at: [0, 0, 0] }, { name: 'tip', at: [0, 1, 0], parent: 'root' }] },
            steps: [{ op: 'cylinder', radius: 0.2, height: 1, at: [0, 0.5, 0] }],
        }, 'arm')).rejects.toThrow(/has a rig/);
    });
});
