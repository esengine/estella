// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    plant-levels.test.ts
 * @brief   The cheaper meshes of a world's plant that names none: made as an import makes levels, and baked into a package.
 */
import { describe, it, expect, vi } from 'vitest';
import { MeshChannel, MeshChannelType, decodeMesh, encodeMesh, meshTriangleCount, type MeshData } from 'esengine';
import { bakePlantLevels, makePlantLevels, plantLevelPath } from '../src/assets/plantLevels';
import { PLANT_LEVELS } from '../../sdk/src/foliage/plantLevels';
import { parseWorldRules } from '../../sdk/src/worldgen/rulesAsset';

function sphere(rings: number, segments: number): MeshData {
    const stride = 24;
    const n = (rings + 1) * (segments + 1);
    const vertices = new Uint8Array(n * stride);
    const view = new DataView(vertices.buffer);
    let v = 0;
    for (let r = 0; r <= rings; r++) {
        for (let s = 0; s <= segments; s++, v++) {
            const phi = (r / rings) * Math.PI, theta = (s / segments) * Math.PI * 2;
            const p = [Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)];
            p.forEach((c, k) => { view.setFloat32(v * stride + k * 4, c * 50, true); view.setFloat32(v * stride + 12 + k * 4, c, true); });
        }
    }
    const indices: number[] = [];
    for (let r = 0; r < rings; r++) {
        for (let s = 0; s < segments; s++) {
            const a = r * (segments + 1) + s, b = a + segments + 1;
            indices.push(a, b, a + 1, a + 1, b, b + 1);
        }
    }
    return {
        channels: [
            { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32, offset: 0 },
            { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32, offset: 12 },
        ],
        vertexStride: stride, vertexCount: n, vertices, indices: new Uint32Array(indices),
        aabbMin: [-50, -50, -50], aabbMax: [50, 50, 50],
    };
}

describe('the levels of a plant that names no cheaper mesh', () => {
    it('are a near level of about half the triangles and a far one much cheaper still', async () => {
        const source = sphere(40, 80);
        const levels = await makePlantLevels(source);
        expect(levels.map(({ level }) => level)).toEqual([...PLANT_LEVELS]);
        const near = meshTriangleCount(levels[0]!.mesh), far = meshTriangleCount(levels[1]!.mesh);
        expect(near).toBeLessThanOrEqual(meshTriangleCount(source) * 0.6);
        expect(far).toBeGreaterThan(0);
        expect(far).toBeLessThan(near / 2);
    });

    it('are not made for a mesh too small to be worth a swap', async () => {
        expect(await makePlantLevels(sphere(6, 12))).toEqual([]);
    });

    it('are baked once a mesh into the package and named on every part that draws it, leaving a part that names its own', async () => {
        const rules = {
            id: 'test:levels', versions: [1],
            plants: {
                boulder: { parts: [{ mesh: 'assets/rock.esmesh' }], drawDistance: 600 },
                pebble: { parts: [{ mesh: 'assets/rock.esmesh', tint: [1, 0.9, 0.8, 1] }], drawDistance: 600 },
                tree: { parts: [{ mesh: 'assets/tree.esmesh', lod1Mesh: 'assets/tree_d1.esmesh' }], drawDistance: 600 },
            },
            biomes: [{ id: 'plain', conditions: [], recipes: [{ recipe: 'rock', layer: 'rocks', density: 1 }] }],
            recipes: [{ id: 'rock', version: 1, anchor: { id: 'rock', plant: 'boulder', footprint: 0.1 } }],
            layers: [{ id: 'rocks', spacing: 10, drawDistance: 600, chunkSize: 100 }],
        };
        const read = vi.fn(async (ref: string) => ref === 'assets/rock.esmesh' ? encodeMesh(sphere(40, 80)) : null);
        const written = new Map<string, Uint8Array>();
        const made = new Map<string, Promise<{ mesh: string; level: number }[]>>();
        const result = await bakePlantLevels(rules, read, async (at, bytes) => { written.set(at, bytes); }, made);
        expect(result).toEqual({ changed: true, warnings: [] });
        expect(read).toHaveBeenCalledTimes(1);
        const paths = PLANT_LEVELS.map(level => ({ mesh: plantLevelPath('assets/rock.esmesh', level), level }));
        expect([...written.keys()]).toEqual(paths.map(({ mesh }) => mesh));
        expect(paths[0]!.mesh).toBe('assets/rock.level1.esmesh');
        expect(meshTriangleCount(decodeMesh(written.get(paths[0]!.mesh)!))).toBeGreaterThan(meshTriangleCount(decodeMesh(written.get(paths[1]!.mesh)!)));
        expect(rules.plants.boulder.parts[0]).toMatchObject({ builtLevels: paths });
        expect(rules.plants.pebble.parts[0]).toMatchObject({ builtLevels: paths });
        expect(rules.plants.tree.parts[0]).not.toHaveProperty('builtLevels');
        // The game reads the staged rules: the levels survive their parse.
        expect(parseWorldRules(rules).plants!.boulder!.parts[0]!.builtLevels).toEqual(paths);
        // Another rules file of the same build shares what was made.
        const again = { plants: { boulder: { parts: [{ mesh: 'assets/rock.esmesh' }] } } };
        await bakePlantLevels(again, read, async () => { throw new Error('written twice'); }, made);
        expect(read).toHaveBeenCalledTimes(1);
        expect(again.plants.boulder.parts[0]).toMatchObject({ builtLevels: paths });
    });

    it('leaves a part whose mesh cannot be read drawn whole', async () => {
        const rules = { plants: { boulder: { parts: [{ mesh: 'assets/missing.esmesh' }] } } };
        const result = await bakePlantLevels(rules, async () => null, async () => {}, new Map());
        expect(result.changed).toBe(false);
        expect(rules.plants.boulder.parts[0]).not.toHaveProperty('builtLevels');
    });
});
