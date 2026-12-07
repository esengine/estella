// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * A fractured model baked from the command line writes what the editor writes for it: a mesh for each piece and the
 * prefab a `Breakable` lets go, which finds those meshes by where they lie in the project.
 */
import { describe, expect, it } from 'vitest';
import { bakeModelFiles } from '../src/modeling/modelFiles';

const block = { op: 'box', size: [2, 1, 2], color: [0.5, 0.5, 0.5], tag: 'block' };
const prefabOf = (files: { name: string; bytes: Uint8Array }[]): { entities: { name: string; components: { type: string; data: Record<string, unknown> }[] }[] } =>
    JSON.parse(new TextDecoder().decode(files.find((f) => f.name.endsWith('.esprefab'))!.bytes));

describe('the files a fractured model bakes to', () => {
    it('are its mesh, a mesh for each piece and the prefab of them, named from the folder they will lie in', async () => {
        const { files } = await bakeModelFiles({ version: 1, steps: [block, { op: 'fracture', pieces: 6, seed: 2 }] }, 'crate', { assetDir: 'assets/props/' });
        const names = files.map((f) => f.name);
        const pieces = names.filter((n) => /^crate_piece_\d+\.esmesh$/.test(n));
        expect(names[0]).toBe('crate.esmesh');
        expect(pieces.length).toBeGreaterThanOrEqual(2);
        expect(pieces).toEqual(pieces.map((_, k) => `crate_piece_${k + 1}.esmesh`));
        expect(names.at(-1)).toBe('crate_pieces.esprefab');
        const prefab = prefabOf(files);
        const parts = prefab.entities.filter((e) => e.name.startsWith('Piece '));
        expect(parts.length).toBe(pieces.length);
        for (const [k, part] of parts.entries()) {
            const of = (type: string): Record<string, unknown> => part.components.find((c) => c.type === type)!.data;
            expect(of('MeshRenderer').mesh).toBe(`assets/props/crate_piece_${k + 1}.esmesh`);
            expect(of('ConvexCollider3D').mesh).toBe(`assets/props/crate_piece_${k + 1}.esmesh`);
            expect(of('RigidBody3D').bodyType).toBe(2);
        }
    });

    it('draw their pieces as the whole model is drawn: its material or its normal map, and its colour map', async () => {
        const { files, renderer: whole } = await bakeModelFiles({
            version: 1, normalBake: { from: 'dense', size: 64, color: true },
            steps: [{ ...block, id: 'dense' }, { op: 'decimate', from: 'dense', ratio: 1 }, { op: 'fracture', pieces: 4, seed: 1 }],
        }, 'crate', { assetDir: 'assets/props' });
        const renderer = prefabOf(files).entities.find((e) => e.name === 'Piece 1')!.components.find((c) => c.type === 'MeshRenderer')!.data;
        expect(whole.texture).toBe('crate_color.png');
        expect(whole.material ?? whole.normalMap).toBeTruthy();
        for (const key of ['material', 'normalMap', 'texture'] as const) {
            expect(renderer[key]).toBe(whole[key] === undefined ? undefined : `assets/props/${String(whole[key])}`);
        }
    });

    it('name the meshes bare where no folder is given', async () => {
        const { files } = await bakeModelFiles({ version: 1, steps: [block, { op: 'fracture', pieces: 4, seed: 2 }] }, 'crate');
        const renderer = prefabOf(files).entities.find((e) => e.name === 'Piece 1')!.components.find((c) => c.type === 'MeshRenderer')!.data;
        expect(renderer.mesh).toBe('crate_piece_1.esmesh');
    });
});
