// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The ground is one set of triangles: what is drawn near the eye, what bodies collide with and what heightAt answers.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import { Assets as AssetRealm } from '../src/asset/Assets';
import { setTextureRecipeDrawer } from '../src/asset/textureRecipe';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { Transform } from '../src/ecs/component';
import { SurfaceMaterial, groundSurfaceAt, preloadSurfaces } from '../src/surface';
import type { TransformData } from '../src/ecs/component.generated';
import { createMockModule } from './mocks/wasm';
import { Terrain, TerrainExtent, TerrainPlugin, TerrainsRes } from '../src/terrain/terrainPlugin';
import { TerrainSurface, TILE_CELLS } from '../src/terrain/surface';
import { groundPaintAt } from '../src/terrain/groundQuery';
import { defaultTerrainLayers } from '../src/terrain/paintLayers';
import { collisionMaterialGroups } from '../src/terrain/collisionMaterials';
import { flattenModifier, ModifiedSource, NoiseSource, type NoiseParams } from '../src/terrain/source';
import { makePage, PAGE_SIDE, PAGE_TEXELS, PATCH_CELLS, type PageImage } from '../src/terrain/pages';
import { buildPatchMesh } from '../src/terrain/patch';
import { sampleHeight, terrainNormal } from '../src/terrain/heightfield';
import { SculptMode } from '../src/terrain/sculpt';
import type { GroundEdit } from '../src/terrain/groundEdit';
import { CollisionGeometryRes, type CollisionPiece } from '../src/runtime/collisionGeometry';
import { RigidBody3D, SphereCollider3D } from '../src/physics3d/Physics3DComponents';
import { Physics3D, Physics3DPlugin, Physics3DRuntime } from '../src/physics3d/Physics3DPlugin';
import type { Physics3DWasmModule } from '../src/physics3d/Physics3DModule';
import type { ESEngineModule } from '../src/wasm';
import type { Entity } from '../src/types';
import { setWorldUnitsPerMeter, REFERENCE_UNITS_PER_METER } from '../src/ecs/worldUnits';
import { HAS_WASM, hasSideModule, loadSideModule, loadWasmModule } from './helpers/loadWasm';
import { reservePromise } from '../src/util/reservePromise';
import { QualityController } from '../src/render/quality';
import { Quality } from '../src/render/qualityRuntime';

// These scenes are written in metres: a project of one unit a metre, so the Terrain's own defaults are metres beside them.
beforeAll(() => setWorldUnitsPerMeter(1));
afterAll(() => setWorldUnitsPerMeter(REFERENCE_UNITS_PER_METER));

const params: NoiseParams = { seed: 3, frequency: 4, octaves: 5, persistence: 0.5, ridged: 0.3, warp: 0.2, erosion: 1, sizeX: 400, height: 40,
    rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88 };
const terrainOf = (over: Record<string, unknown> = {}) => ({ ...Terrain._default, extent: TerrainExtent.Infinite, cellSize: 2, ...params, ...over });

/** The height at (x, z) on a piece's triangles, found the way a ray straight down would. */
function onPiece(piece: CollisionPiece, x: number, z: number): number | null {
    const p = piece.positions, ix = piece.indices;
    const lx = x - piece.origin[0], lz = z - piece.origin[2];
    for (let t = 0; t < ix.length; t += 3) {
        const [a, b, c] = [ix[t]!, ix[t + 1]!, ix[t + 2]!].map((v) => [p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!]) as [number[], number[], number[]];
        const d = (b[2]! - c[2]!) * (a[0]! - c[0]!) + (c[0]! - b[0]!) * (a[2]! - c[2]!);
        const wa = ((b[2]! - c[2]!) * (lx - c[0]!) + (c[0]! - b[0]!) * (lz - c[2]!)) / d;
        const wb = ((c[2]! - a[2]!) * (lx - c[0]!) + (a[0]! - c[0]!) * (lz - c[2]!)) / d;
        const wc = 1 - wa - wb;
        if (wa >= -1e-9 && wb >= -1e-9 && wc >= -1e-9) return piece.origin[1] + wa * a[1]! + wb * b[1]! + wc * c[1]!;
    }
    return null;
}

describe('ground without end', () => {
    it('is continuous where its ridges are worn: no step, however finely it is read', () => {
        const worn = new NoiseSource({ ...params, ridged: 1, erosion: 2, warp: 0.35 });
        const steepest = (step: number) => {
            let w = 0;
            for (let x = -3000; x < 3000; x += step) w = Math.max(w, Math.abs(worn.height(x + step, 300) - worn.height(x, 300)) / step);
            return w;
        };
        // A step would show as a slope that grows as the reading gets finer.
        expect(steepest(0.02)).toBeLessThan(steepest(0.5) * 1.05);
    });
});

describe('the surface', () => {
    const surface = new TerrainSurface(new NoiseSource(params), 2);

    it('groups a clipped terrain tile by its queried paint, keeping triangle and tie order', () => {
        const source = { infinite: false, bounds: [-1, -0.75, 2.25, 1.75] as const, minHeight: -1, maxHeight: 3,
            height: (x: number, z: number) => 0.25 * x + z, normal: () => null,
            paint: (x: number, z: number) => x > 1 ? [0.1, 0.8, 0.1] : z > 1 ? [0, 0, 1] : [0.5, 0.5, 0] };
        const area = new TerrainSurface(source, 1);
        const tile = area.tile(0, 0)!;
        const origin = { x: -1024, y: 15, z: 513 };
        const refs = ['soil.esphysmat', 'rock.esphysmat', ''];
        const targets = refs.map((physicalMaterial, materialIndex) => ({ name: `layer${materialIndex}`, info: '',
            slot: materialIndex, materialIndex, physicalMaterial, blend: 'weight' as const, hardness: 0.5 }));
        const expected = new Map<string, number[]>();
        for (let i = 0; i < tile.indices.length; i += 3) {
            const triangle = [...tile.indices.subarray(i, i + 3)];
            const x = tile.x0 + triangle.reduce((sum, v) => sum + tile.positions[3 * v]!, 0) / 3;
            const z = tile.z0 + triangle.reduce((sum, v) => sum + tile.positions[3 * v + 2]!, 0) / 3;
            const ref = refs[x > 1 ? 1 : z > 1 ? 2 : 0]!;
            if (!expected.has(ref)) expected.set(ref, []);
            expected.get(ref)!.push(...triangle);
        }
        expect(expected.size).toBe(3);
        expect([...collisionMaterialGroups(tile, source, area, origin, targets)]).toEqual([...expected]);

        const invalidPaint = { ...source, paint: () => [NaN] };
        const detached = { ...targets[0]!, materialIndex: -1 };
        expect([...collisionMaterialGroups(tile, invalidPaint, area, origin, [...targets, detached])])
            .toEqual([['', [...tile.indices]]]);
    });

    it('paints both triangles from the same four height samples as the surface', () => {
        const heights = new Map([['0,0', 1], ['1,0', 3], ['0,1', 4], ['1,1', 10]]);
        const height = vi.fn((x: number, z: number) => heights.get(`${x},${z}`) ?? null);
        const paint = vi.fn(() => [0.1, 0.2, 0.3, 0.4] as const);
        const source = { infinite: false, bounds: [0, 0, 1, 1] as const, minHeight: 1, maxHeight: 10,
            height, normal: () => null, paint };
        const area = new TerrainSurface(source, 1);
        const origin = { x: 10, y: 50, z: -20 };
        for (const [x, z, expectedHeight, sx, sz] of [
            [0.25, 0.25, 2.25, 2, 3], [0.75, 0.75, 6.75, 6, 7], [0.25, 0.75, 3.75, 2, 3],
        ] as const) {
            const expectedUp = 1 / Math.hypot(sx, 1, sz);
            expect(area.height(x, z)).toBe(expectedHeight);
            expect(area.normal(x, z)?.[1]).toBe(expectedUp);
            height.mockClear();
            expect(groundPaintAt(source, area, origin, origin.x + x, origin.z + z)).toEqual([0.1, 0.2, 0.3, 0.4]);
            expect(paint).toHaveBeenLastCalledWith(x, z, expectedHeight, expectedUp);
            expect(height).toHaveBeenCalledTimes(4);
        }

        paint.mockClear();
        expect(groundPaintAt(source, area, origin, 15, -20)).toBeNull();
        heights.delete('1,1');
        expect(groundPaintAt(source, area, origin, 10.25, -19.75)).toBeNull();
        expect(paint).not.toHaveBeenCalled();
    });

    it('picks a distant finite area without sampling empty space or the sky', () => {
        const sample = vi.fn(() => 0);
        const area = new TerrainSurface({ infinite: false, bounds: [-10, -10, 10, 10],
            minHeight: 0, maxHeight: 0, height: sample, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] }, 1);
        const hit = area.raycast(-100000, 100000, 0, 1, -1, 0, 200000);
        expect(hit?.point[0]).toBeCloseTo(0, 6);
        expect(hit?.point[1]).toBeCloseTo(0, 6);
        expect(sample.mock.calls.length).toBeLessThanOrEqual(8);
        sample.mockClear();
        expect(area.raycast(0, 100, 0, 0, 1, 0, Infinity)).toBeNull();
        expect(area.raycast(40, 30, 0, 0, -1, 0, Infinity)).toBeNull();
        expect(sample).not.toHaveBeenCalled();
    });

    it('uses the interior triangle for samples and ray hits along a grid-aligned outer edge', () => {
        const bounds = [-2, -2, 2, 2] as const;
        const height = (x: number, z: number) => 2 * x + 3 * z;
        const area = new TerrainSurface({ infinite: false, bounds, minHeight: -10, maxHeight: 10,
            height, normal: () => null, paint: () => [1, 0, 0, 0] }, 1);
        const expectedNormal = [-2, 1, -3].map(c => c / Math.sqrt(14));
        for (const [x, z] of [[2, 0.5], [0.5, 2], [2, 2]]) {
            const sample = area.sample(x, z)!;
            const hit = area.raycast(x, 20, z, 0, -1, 0, 50)!;
            expect(sample.height).toBeCloseTo(height(x, z));
            expect(hit.point[1]).toBeCloseTo(sample.height);
            for (let axis = 0; axis < 3; axis++) {
                expect(sample.normal[axis]).toBeCloseTo(expectedNormal[axis], 12);
                expect(hit.normal[axis]).toBeCloseTo(expectedNormal[axis], 12);
            }
        }
        expect(area.sample(2.00001, 0.5)).toBeNull();
        expect(area.raycast(2.00001, 20, 0.5, 0, -1, 0, 50)).toBeNull();
    });

    it('is the source at every lattice node, and flat across each triangle', () => {
        const source = new NoiseSource(params);
        for (const [i, k] of [[0, 0], [17, -9], [-300, 41]] as const) expect(surface.height(i * 2, k * 2)).toBeCloseTo(source.height(i * 2, k * 2), 9);
        // Halfway along the cut from (1, 0) to (0, 1) is the mean of those two corners, not of all four.
        const b = surface.node(4, 3)!, c = surface.node(3, 4)!;
        expect(surface.height(7, 7)).toBeCloseTo((b + c) / 2, 9);
    });

    it('is cut the way the drawn patch is, and its nodes are the drawn finest page\'s vertices', () => {
        const tile = surface.tile(0, 0)!;
        expect(Array.from(tile.indices)).toEqual(Array.from(buildPatchMesh(TILE_CELLS).indices));
        expect(TILE_CELLS).toBe(PATCH_CELLS);
        // A level-0 node is a patch of `cellSize` cells; its vertices read every second sample of its page.
        const page = makePage(new NoiseSource(params), 0, 0, PATCH_CELLS * 2) as PageImage;
        const span = params.height;
        for (const [i, k] of [[0, 0], [5, 9], [32, 32]] as const) {
            const at = ((1 + 2 * k) * PAGE_SIDE + 1 + 2 * i) * 4;
            const drawn = (page.heights[at]! * 256 + page.heights[at + 1]!) / 65535 * span;
            expect(Math.abs(drawn - surface.node(i, k)!)).toBeLessThanOrEqual(span / 65535);
        }
        expect(PAGE_TEXELS).toBe(PATCH_CELLS * 2);
    });

    it('keeps collision index buffers independent across terrain tiles and render patches', () => {
        const a = surface.tile(0, 0)!, b = surface.tile(1, 0)!;
        const patch = buildPatchMesh(TILE_CELLS);
        expect(a.indices).toEqual(b.indices);
        expect(a.indices).toEqual(patch.indices);
        a.indices[0] = 17;
        patch.indices[0] = 29;
        expect(b.indices[0]).toBe(0);
        expect(surface.tile(0, 0)!.indices[0]).toBe(0);
    });

    it('faces the way its triangle does', () => {
        const n = surface.normal(7.2, 6.1)!;
        const h = (x: number, z: number) => surface.height(x, z)!;
        const e = 0.01;
        const sx = (h(7.2 + e, 6.1) - h(7.2 - e, 6.1)) / (2 * e), sz = (h(7.2, 6.1 + e) - h(7.2, 6.1 - e)) / (2 * e);
        const len = Math.hypot(sx, 1, sz);
        expect(n[0]).toBeCloseTo(-sx / len, 6);
        expect(n[1]).toBeCloseTo(1 / len, 6);
        expect(n[2]).toBeCloseTo(-sz / len, 6);
    });
});

describe('a ray against the surface', () => {
    const surface = new TerrainSurface(new NoiseSource(params), 2);

    it('keeps hits exactly at a cell height limit and at the end of the ray', () => {
        const ground = new TerrainSurface({ infinite: false, bounds: [0, 0, 2, 2], minHeight: 0, maxHeight: 2,
            height: (x, z) => Math.abs(x - 1) + Math.abs(z - 1), normal: () => null, paint: () => [1, 0, 0, 0] }, 1);
        for (const y of [-4, 4]) {
            expect(ground.raycast(1, y, 1, 0, -y, 0, 4)?.point).toEqual([1, 0, 1]);
            expect(ground.raycast(1, y, 1, 0, -y, 0, 3.999)).toBeNull();
        }
    });

    it.each([[1, 1], [1, -1], [-1, 1], [-1, -1]])('skips the unvisited cell at a corner in direction (%s, %s)', (dx, dz) => {
        const height = vi.fn((x: number, z: number) => x === -dx && z === dz ? null : 0);
        const ground = new TerrainSurface({ infinite: false, bounds: [-2, -2, 2, 2], minHeight: 0, maxHeight: 2,
            height, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] }, 1);
        const hit = ground.raycast(-dx / 4, 1, -dz / 4, dx, -1, dz, 2);
        expect(hit?.point[0]).toBeCloseTo(0.75 * dx, 12);
        expect(hit?.point[2]).toBeCloseTo(0.75 * dz, 12);
        expect(height).not.toHaveBeenCalledWith(-dx, dz);
        expect(height.mock.calls.filter(([x, z]) => x === 0 && z === 0)).toHaveLength(1);

        // Advancing the Z crossing makes the same unavailable cell lie on the ray.
        expect(ground.raycast(-dx / 4, 1, -dz / 8, dx, -1, dz, 2)).toBeNull();
        expect(height).toHaveBeenCalledWith(-dx, dz);
    });

    it('crosses a corner after taking different numbers of steps on the two axes', () => {
        const height = vi.fn((x: number, z: number) => (x === 3 && z === 0) || (x === 1 && z === 2) ? null : 0);
        const ground = new TerrainSurface({ infinite: false, bounds: [0, 0, 4, 4], minHeight: 0, maxHeight: 2,
            height, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] }, 1);
        const hit = ground.raycast(0.5, 1.125, 0.25, 2, -1, 1, 4);
        expect(hit?.point[0]).toBeCloseTo(2.75, 12);
        expect(hit?.point[2]).toBeCloseTo(1.375, 12);
        expect(height).not.toHaveBeenCalledWith(3, 0);
        expect(height).not.toHaveBeenCalledWith(1, 2);
    });

    it.each([0, 0.5])('starts in the forward cell at corner entry with an origin offset of %s', (offset) => {
        const height = vi.fn((x: number, z: number) => x > 0 || z > 0 ? null : 0);
        const ground = new TerrainSurface({ infinite: false, bounds: [-2, -2, 2, 2], minHeight: 0, maxHeight: 0.5,
            height, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] }, 1);
        const hit = ground.raycast(offset, 0.5 + offset, offset, -1, -1, -1, 2);
        expect(hit?.point[0]).toBeCloseTo(-0.5, 12);
        expect(hit?.point[2]).toBeCloseTo(-0.5, 12);
        expect(height.mock.calls.every(([x, z]) => x <= 0 && z <= 0)).toBe(true);
    });

    it.each([[1, 2 ** -44], [0.001, 2 ** -22]])('hits flat ground with a shallow ray at cell size %s', (cell, downward) => {
        const ground = new TerrainSurface({ infinite: false, bounds: [0, 0, 3 * cell, cell], minHeight: 0, maxHeight: 0,
            height: () => 0, normal: () => [0, 1, 0], paint: () => [1, 0, 0, 0] }, cell);
        const z = 0.25 * cell;
        for (const x of [1.25 * cell, 1.875 * cell]) {
            const y = downward * x;
            const hit = ground.raycast(0, y, z, 4, -4 * downward, 0, 2 * cell);
            expect(hit?.distance).toBeCloseTo(x * Math.hypot(1, downward), 12);
            expect(hit?.point[0]).toBeCloseTo(x, 12);
            expect(hit?.point[1]).toBeCloseTo(0, 12);
            expect(hit?.point[2]).toBe(z);
            expect(hit?.normal[0]).toBeCloseTo(0, 12);
            expect(hit?.normal[1]).toBeCloseTo(1, 12);
            expect(hit?.normal[2]).toBeCloseTo(0, 12);
            expect(ground.raycast(0, y, z, 4, -4 * downward, 0, cell)).toBeNull();
        }
        expect(ground.raycast(0, 0, z, 1, 0, 0, 2 * cell)).toBeNull();
    });

    it('picks the nearer of two triangles hit in the same cell from either direction', () => {
        const valley = new TerrainSurface({ infinite: false, bounds: [0, 0, 1, 1], minHeight: 0, maxHeight: 2,
            height: (x, z) => x === z ? 2 : 0, normal: () => null, paint: () => [1, 0, 0, 0] }, 1);
        for (const [x, dx, nearest] of [[0.9, -1, 0.75], [0.1, 1, 0.25]] as const) {
            const hit = valley.raycast(x, 0.5, 0.5, dx, 0, 0, 1)!;
            expect(hit.point[0]).toBeCloseTo(nearest, 10);
            expect(hit.distance).toBeCloseTo(0.15, 10);
            expect(hit.point[1]).toBe(valley.height(nearest, 0.5));
            expect(hit.normal).toEqual(valley.normal(nearest, 0.5));
            expect(valley.raycast(x, 0.5, 0.5, dx, 0, 0, 0.1)).toBeNull();
        }
    });

    it('reads each traversed lattice node once before a hit along either grid axis', () => {
        const height = vi.fn((x: number, z: number) => Math.max(Math.abs(x), Math.abs(z)) === 6 ? 2 : 0);
        const hill = new TerrainSurface({ infinite: true, bounds: null, minHeight: 0, maxHeight: 2,
            height, normal: () => null, paint: () => [1, 0, 0, 0] }, 1);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            height.mockClear();
            const hit = hill.raycast(dx * 0.25 + Math.abs(dz) * 0.25, 1, dz * 0.25 + Math.abs(dx) * 0.25, dx, 0, dz, 10);
            expect(hit?.distance).toBeCloseTo(5.25, 10);
            expect(height).toHaveBeenCalledTimes(14);
            expect(new Set(height.mock.calls.map(([x, z]) => `${x},${z}`)).size).toBe(14);
        }
    });

    it('meets the ground where heightAt says it is, straight down or slanting, and faces the way normalAt does', () => {
        for (const [x, z] of [[3.3, 7.9], [-120.5, 44.25], [999.1, -12.6]] as const) {
            const down = surface.raycast(x, 500, z, 0, -1, 0, 1000)!;
            expect(down.point[1]).toBeCloseTo(surface.height(x, z)!, 6);
            const slant = surface.raycast(x, 300, z, 0.4, -1, 0.3, 2000)!;
            expect(slant.point[1]).toBeCloseTo(surface.height(slant.point[0], slant.point[2])!, 5);
            const n = surface.normal(slant.point[0], slant.point[2])!;
            for (let c = 0; c < 3; c++) expect(slant.normal[c]).toBeCloseTo(n[c]!, 3);
        }
    });

    it('finds a hillside far along a low ray, and nothing past its reach or pointing at the sky', () => {
        const ground = surface.height(0, 0)!;
        const far = surface.raycast(0, ground + 1, 0, 1, 0, 0.2, 20000);
        expect(far).not.toBeNull();
        expect(far!.distance).toBeGreaterThan(1);
        expect(surface.raycast(0, ground + 1, 0, 1, 0, 0.2, 0.5)).toBeNull();
        expect(surface.raycast(0, ground + 1, 0, 0, 1, 0, 1000)).toBeNull();
    });
});

describe('collision tiles', () => {
    const boot = (plugin = new TerrainPlugin()): App => {
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const app = App.new();
        const module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.addPlugin(plugin);
        return app;
    };
    // The mock engine composes no transforms: an entity without a parent is given its world pose as well.
    const placed = (x: number, y: number, z: number) => ({ position: { x, y, z }, worldPosition: { x, y, z } });
    const tick = async (app: App, n = 1) => { for (let i = 0; i < n; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); } };
    const spawn = (app: App, over: Record<string, unknown> = {}, at = { x: 0, y: 0, z: 0 }): Entity => {
        const e = app.world.spawn();
        app.world.insert(e, Transform, placed(at.x, at.y, at.z));
        app.world.insert(e, Terrain, terrainOf(over));
        return e;
    };
    const mover = (app: App, x: number, z: number): Entity => {
        const e = app.world.spawn();
        app.world.insert(e, Transform, placed(x, 50, z));
        app.world.insert(e, RigidBody3D, { bodyType: 2 });
        return e;
    };
    const pieces = (app: App) => [...app.getResource(CollisionGeometryRes).entries()];

    it.each(['resizing the atlas', 'changing the material'] as const)('keeps editable ground and undo history after %s', async change => {
        const plugin = new TerrainPlugin();
        plugin['prepare'] = async (_app, built) => { built.pending = true; };
        const app = boot(plugin);
        app.insertResource(Assets, {} as never);
        const quality = new QualityController({ mode: 'high', profiles: { high: { terrainAtlasSize: 1024 }, low: { terrainAtlasSize: 512 } } });
        app.insertResource(Quality, quality);
        const entity = spawn(app, { extent: TerrainExtent.Area, sizeX: 96, sizeZ: 96, erosion: 0, collision: false });
        await tick(app, 5);
        const terrains = app.getResource(TerrainsRes);
        const before = terrains.built_.get(entity)!;
        expect(before.table.atlasSize).toBe(1024);
        // Ground over an area is edited as one field.
        const edit = terrains.groundEdit(entity) as GroundEdit;
        const beforeHeight = terrains.heightAt(0, 0)!;
        edit.paint(0, 0, 0, 18, 0.5, 1);
        const beforePaint = terrains.paintAt(0, 0);
        edit.begin();
        edit.sculpt(SculptMode.Raise, 0, 0, 18, 0.5, 3);
        edit.paint(1, 0, 0, 18, 0.5, 1);
        const patch = edit.end()!;
        const painted = terrains.paintAt(0, 0);
        const sculpted = terrains.heightAt(0, 0)!;
        expect(sculpted).toBeGreaterThan(beforeHeight + 2);
        expect(painted).not.toEqual(beforePaint);

        if (change === 'resizing the atlas') quality.setMode('low');
        else app.world.update(entity, Terrain, terrain => { terrain.material = 77; });
        await tick(app, 4);
        const after = terrains.built_.get(entity)!;
        expect(after).not.toBe(before);
        expect(after.table.atlasSize).toBe(change === 'resizing the atlas' ? 512 : 1024);
        expect(after.data.material).toBe(change === 'changing the material' ? 77 : 0);
        expect((terrains.groundEdit(entity) as GroundEdit).field).toBe(edit.field);
        expect(terrains.heightAt(0, 0)).toBe(sculpted);
        expect(terrains.paintAt(0, 0)).toEqual(painted);

        edit.apply(patch, 'before');
        expect(terrains.heightAt(0, 0)).toBeCloseTo(beforeHeight);
        expect(terrains.paintAt(0, 0)).toEqual(beforePaint);
    });

    it.each(['direct', 'layer info'] as const)('loads %s physical material bindings and keeps the live material during reload', async mode => {
        const app = boot();
        const ref = 'ground.esphysmat';
        const alias = '@uuid:74444444-4444-4444-8444-444444444444';
        let resolveReload!: (text: string) => void;
        const reload = new Promise<string>(resolve => { resolveReload = resolve; });
        const fetchPhysical = vi.fn(async (_path: string): Promise<string> => { throw new Error('Unavailable physical material'); })
            .mockImplementationOnce(async () => JSON.stringify({ friction: 0.2, restitution: 0.4 }))
            .mockImplementationOnce(() => reload)
            .mockImplementationOnce(async () => JSON.stringify({ friction: 0.8, restitution: 0.1 }));
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
            fetchText: async path => path === ref ? fetchPhysical(path)
                : JSON.stringify({ name: path.replace('.esterrainlayerinfo', ''), blend: 'weight', physicalMaterial: alias }),
        } });
        assets.setAssetRefResolver(path => path === alias ? ref : path);
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        const paintLayers = defaultTerrainLayers.map((name, slot) => ({ name, slot,
            info: mode === 'direct' ? 'builtin:' + name : name + '.esterrainlayerinfo',
            blend: 'weight', hardness: 0.5, physicalMaterial: mode === 'direct' ? alias : '' }));
        const terrain = spawn(app, { extent: TerrainExtent.Area, sizeX: 64, sizeZ: 64, resolution: 17,
            erosion: 0, friction: 0.6, collisionDistance: 1, paintLayers });
        mover(app, 8, 8);
        await tick(app, 12);
        expect(fetchPhysical.mock.calls).toEqual([[ref]]);
        const first = pieces(app);
        expect(first).toHaveLength(1);
        expect(first[0]![1]).toMatchObject({ friction: 0.2, restitution: 0.4 });

        expect(assets.invalidate(ref)).toBe(false);
        await tick(app, 6);
        expect(fetchPhysical.mock.calls).toEqual([[ref], [ref]]);
        expect(pieces(app)[0]![1]).toBe(first[0]![1]);

        expect(assets.invalidate(ref)).toBe(false);
        await tick(app, 8);
        expect(pieces(app)).toHaveLength(1);
        expect(pieces(app)[0]![1]).toMatchObject({ friction: 0.8, restitution: 0.1 });
        resolveReload(JSON.stringify({ friction: 0.1, restitution: 0.7 }));
        await tick(app, 8);
        expect(pieces(app)).toHaveLength(1);
        expect(pieces(app)[0]![1]).toMatchObject({ friction: 0.8, restitution: 0.1 });
        const unrelated = await assets.acquireTyped('json', 'unrelated.json');
        expect(assets.invalidate('unrelated.json')).toBe(true);
        unrelated.release();
        await tick(app, 4);
        expect(fetchPhysical).toHaveBeenCalledTimes(3);

        expect(assets.invalidate(mode === 'direct' ? ref : 'grass.esterrainlayerinfo')).toBe(false);
        await tick(app, 8);
        expect(pieces(app)[0]![1]).toMatchObject({ friction: 0.6, restitution: 0 });
        app.world.update(terrain, Terrain, data => { data.paintLayers = []; });
        await tick(app, 4);
        expect(fetchPhysical).toHaveBeenCalledTimes(4);
        app.quit();
        assets.releaseAll();
    });

    it("answers what the ground is made of by the layer painted under a point, and by an entity's own material over it", async () => {
        const app = boot();
        const materials: Record<string, object> = {
            'ground.esphysmat': { friction: 0.5, restitution: 0.1, surface: 'grass', footstep: 'step.esaudioevent' },
            'steel.esphysmat': { friction: 0.2, restitution: 0.3, surface: 'metal' },
        };
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
            fetchText: async path => {
                if (materials[path]) return JSON.stringify(materials[path]);
                throw new Error(`Unexpected text asset: ${path}`);
            },
        } });
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        const paintLayers = defaultTerrainLayers.map((name, slot) => ({ name, slot, info: 'builtin:' + name, blend: 'weight', hardness: 0.5, physicalMaterial: 'ground.esphysmat' }));
        const terrain = spawn(app, { extent: TerrainExtent.Area, sizeX: 64, sizeZ: 64, resolution: 17, erosion: 0, paintLayers });
        mover(app, 8, 8);
        await tick(app, 12);

        const ground = groundSurfaceAt(app, 8, 0, 8);
        expect(ground).toMatchObject({ ref: 'ground.esphysmat', material: { surface: 'grass', footstep: 'step.esaudioevent', friction: 0.5 } });
        expect(groundSurfaceAt(app, 9999, 0, 9999)).toBeNull();
        // A hit on the terrain itself is the ground; a hit on something standing on it is that thing, which says nothing here.
        expect(groundSurfaceAt(app, 8, 0, 8, terrain)?.material.surface).toBe('grass');
        const upper = spawn(app, { extent: TerrainExtent.Area, sizeX: 64, sizeZ: 64, resolution: 17, erosion: 0,
            paintLayers: paintLayers.map(layer => ({ ...layer, physicalMaterial: 'steel.esphysmat' })) }, { x: 0, y: 40, z: 0 });
        await tick(app, 12);
        const terrains = app.getResource(TerrainsRes);
        const at = terrains.raycast({ x: 8, y: 200, z: 8 }, { x: 0, y: -1, z: 0 }, 200);
        expect(at?.entity).toBe(upper);
        const upperHeight = at!.point.y;
        const lowerHeight = terrains.heightAt(8, 8, terrain)!;
        expect(groundSurfaceAt(app, 8, upperHeight, 8, upper)).toMatchObject({ entity: upper, material: { surface: 'metal', friction: 0.2 } });
        expect(groundSurfaceAt(app, 8, upperHeight, 8)).toMatchObject({ entity: upper, material: { surface: 'metal' } });
        expect(groundSurfaceAt(app, 8, lowerHeight, 8)).toMatchObject({ entity: terrain, material: { surface: 'grass' } });
        expect(groundSurfaceAt(app, 8, upperHeight, 8, terrain)).toMatchObject({ entity: terrain, material: { surface: 'grass' } });
        expect(pieces(app).filter(([, piece]) => piece.owner === upper).map(([, piece]) => piece.friction)).toContain(0.2);

        const unpainted = spawn(app, { extent: TerrainExtent.Area, sizeX: 64, sizeZ: 64, resolution: 17, erosion: 0 }, { x: 0, y: 80, z: 0 });
        await tick(app, 12);
        const unpaintedHeight = terrains.heightAt(8, 8, unpainted)!;
        expect(groundSurfaceAt(app, 8, unpaintedHeight, 8, unpainted)).toBeNull();
        expect(groundSurfaceAt(app, 8, unpaintedHeight, 8)).toBeNull();

        const crate = app.world.spawn();
        expect(groundSurfaceAt(app, 8, 0, 8, crate)).toBeNull();

        // A thing standing on the ground says what it is made of, and that wins over the ground under it.
        const plate = app.world.spawn();
        app.world.insert(plate, SurfaceMaterial, { material: 'steel.esphysmat', enabled: true });
        expect(groundSurfaceAt(app, 8, 0, 8, plate)).toBeNull();   // its material is still loading, and it is not the ground
        await preloadSurfaces(app);
        expect(groundSurfaceAt(app, 8, 0, 8, plate)).toMatchObject({ ref: 'steel.esphysmat', material: { surface: 'metal' }, entity: plate });
        app.world.update(plate, SurfaceMaterial, data => { data.enabled = false; });
        expect(groundSurfaceAt(app, 8, 0, 8, plate)).toBeNull();   // switched off: it says nothing
        app.quit();
        assets.releaseAll();
    });

    it('are owed where a mover stands until they are published, inside the area only, and no longer once the terrain goes', async () => {
        const app = boot();
        // An area whose heights take a while (eroded): its ground is owed from the frame after it is declared, while they are made.
        const terrain = spawn(app, { extent: TerrainExtent.Area, sizeX: 512, sizeZ: 512, resolution: 65 }, { x: 0, y: 0, z: 0 });
        mover(app, 100, -40);
        await tick(app, 2);
        const terrains = app.getResource(TerrainsRes);
        const geometry = app.getResource(CollisionGeometryRes);
        // Frames with no turn between them: nothing that answers later has answered, and the tiles are not there.
        app.tick(1 / 60);
        app.tick(1 / 60);
        if (!terrains.collisionReadyAt(100, -40)) {
            expect(geometry.owedAt(100, 50, -40)).toBe(true);
            // Beyond the area there is no ground to wait for.
            expect(geometry.owedAt(4000, 50, -40)).toBe(false);
        }
        await tick(app, 12);
        expect(terrains.collisionReadyAt(100, -40)).toBe(true);
        expect(geometry.owing).toBe(true);
        expect(geometry.owedAt(100, 50, -40)).toBe(false);
        expect(geometry.owedAt(4000, 50, -40)).toBe(false);
        app.world.despawn(terrain);
        await tick(app, 2);
        expect(geometry.owing).toBe(false);
    });

    it('are built round what moves, agree with heightAt everywhere on them, and go when it does', async () => {
        const app = boot();
        const terrain = spawn(app, {}, { x: 10, y: -5, z: 3 });
        await tick(app);
        expect(pieces(app)).toHaveLength(0);
        const body = mover(app, 100, -40);
        await tick(app, 10);
        const terrains = app.getResource(TerrainsRes);
        expect(terrains.collisionReadyAt(100, -40)).toBe(true);
        const built = pieces(app);
        expect(built.length).toBeGreaterThan(1);
        for (const [, piece] of built) {
            expect(piece.owner).toBe(terrain);
            for (let s = 0; s < 20; s++) {
                const x = piece.origin[0] + ((s * 37) % 64) + 0.31, z = piece.origin[2] + ((s * 53) % 64) + 0.77;
                expect(onPiece(piece, x, z)!).toBeCloseTo(terrains.heightAt(x, z)!, 4);
            }
        }
        app.world.insert(body, Transform, placed(5000, 50, -40));
        await tick(app, 10);
        expect(terrains.collisionReadyAt(100, -40)).toBe(false);
        app.world.despawn(body);
        await tick(app);
        expect(pieces(app)).toHaveLength(0);
    });

    it('keep the old ground under what stands on it until the new ground is built, and go with the terrain', async () => {
        const app = boot();
        const terrain = spawn(app);
        mover(app, 0, 0);
        await tick(app, 10);
        const before = new Map(pieces(app));
        app.world.insert(terrain, Terrain, terrainOf({ seed: 99 }));
        app.tick(1 / 60);
        // Never a frame with nothing under the body.
        expect(app.getResource(TerrainsRes).collisionReadyAt(0, 0) || pieces(app).length >= before.size).toBe(true);
        await tick(app, 10);
        const after = new Map(pieces(app));
        expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
        for (const [key, piece] of after) expect(piece).not.toBe(before.get(key));
        app.world.insert(terrain, Terrain, terrainOf({ seed: 99, collision: false }));
        await tick(app);
        expect(pieces(app)).toHaveLength(0);
        app.world.insert(terrain, Terrain, terrainOf({ seed: 99 }));
        await tick(app, 10);
        expect(pieces(app).length).toBeGreaterThan(0);
        app.world.despawn(terrain);
        await tick(app);
        expect(pieces(app)).toHaveLength(0);
    });

    it('refreshes the old and new pages under a world edit when a resident ground moves', async () => {
        const app = boot();
        const entity = spawn(app, { cellSize: 1 });
        await tick(app, 8);
        const terrains = app.getResource(TerrainsRes);
        const built = terrains.built_.get(entity)!;
        const source = built.source as ModifiedSource;
        expect(source).toBeInstanceOf(ModifiedSource);
        const leaf = PATCH_CELLS;
        const center = leaf / 2;
        terrains.setModifier({ id: 'raised pad', bounds: [center - 1, center - 1, center + 1, center + 1],
            heights: [80, 80], apply: () => 80 });
        const old = '0:0:0', next = '0:-4:0', other = '0:2:0';
        for (const key of [old, next, other]) expect(built.table.claim(key, 0, 80)).toBeTruthy();
        const revision = terrains.revision_;
        const edits = built.edits;
        terrains.moveSource_(built, source, { x: leaf * 4, y: 0, z: 0 });
        expect(built.table.get(old)?.stale).toBe(true);
        expect(built.table.get(next)?.stale).toBe(true);
        expect(built.table.get(other)?.stale).not.toBe(true);
        expect(built.edits).toBe(edits + 1);
        expect(terrains.revision_).toBe(revision + 1);
        expect(source.height(center, center)).not.toBe(80);
        expect(source.height(center - leaf * 4, center)).toBe(80);
    });

    it.each([123, -64])('renders and collides at flatten height %i outside the base range across a tile boundary', async target => {
        const app = boot();
        const origin = { x: 10, y: 7, z: 3 };
        const terrain = spawn(app, { collisionDistance: 150 }, origin);
        const seam = origin.x + TILE_CELLS * 2;
        mover(app, seam, 12);
        await tick(app, 16);
        const terrains = app.getResource(TerrainsRes);
        const points = [seam - 0.5, seam + 0.5];
        const z = 12;
        const heights = () => points.map(x => terrains.heightAt(x, z)!);
        const collision = () => points.map(x => pieces(app).map(([, piece]) => onPiece(piece, x, z)).find(h => h !== null));
        const expectCollisionAt = (expected: number[]) => {
            for (const [i, h] of collision().entries()) expect(h).toBeCloseTo(expected[i]!, 4);
        };
        const original = heights();
        expectCollisionAt(original);
        const distant = pieces(app).find(([, piece]) => piece.origin[0] >= seam + TILE_CELLS * 2)!;
        expect(distant).toBeDefined();

        terrains.setModifier(flattenModifier('plot', { type: 'rect', x: seam + 4, z, halfX: 4, halfZ: 4 }, target, 0));
        const edited = heights();
        expect(Math.abs(edited[0]! - original[0]!)).toBeGreaterThan(10);
        expect(edited[1]).toBeCloseTo(target, 6);
        expect(terrains.raycast({ x: seam + 2, y: 200, z }, { x: 0, y: -1, z: 0 }, 400)?.point.y).toBeCloseTo(target, 6);
        const source = terrains.built_.get(terrain)!.source!;
        const page = await makePage(source, seam - origin.x, z - origin.z, PATCH_CELLS * 2);
        expect(page.heightRange).toBeDefined();
        const [min, span] = page.heightRange!;
        const sample = (PAGE_SIDE + 1) * 4;
        const code = 256 * page.heights[sample]! + page.heights[sample + 1]!;
        expect(origin.y + min + span * code / 65535).toBeCloseTo(target, 4);
        await tick(app, 8);
        expectCollisionAt(edited);

        terrains.deleteModifier('plot');
        expect(heights()).toEqual(original);
        await tick(app, 8);
        expectCollisionAt(original);
        expect(new Map(pieces(app)).get(distant[0])).toBe(distant[1]);
    });

    it('cover an area only where it is, including its last partial tile', async () => {
        const app = boot();
        spawn(app, { extent: TerrainExtent.Area, sizeX: 101, sizeZ: 101, resolution: 65, collisionDistance: 200 });
        mover(app, 49, 49);
        await tick(app, 20);
        const terrains = app.getResource(TerrainsRes);
        expect(terrains.collisionReadyAt(50.25, 50.25)).toBe(true);
        const collision = (x: number, z: number) => pieces(app).map(([, piece]) => onPiece(piece, x, z)).find(h => h !== null);
        for (const [x, z] of [[50.25, 50.25], [-50.25, 49.5], [49.5, -50.25], [-50.25, -50.25], [50.5, -50.5]] as const) {
            expect(collision(x, z)).toBeCloseTo(terrains.heightAt(x, z)!, 4);
        }
        for (const [x, z] of [[50.75, 49.5], [-50.75, 49.5], [49.5, 50.75], [49.5, -50.75]] as const) {
            expect(terrains.heightAt(x, z)).toBeNull();
            expect(collision(x, z)).toBeUndefined();
        }
    });

    it('loads a one-column heightmap as a slope with matching queries and collision', async () => {
        const app = boot();
        // Grayscale 1×3 PNG, from low to high along Z.
        const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAADCAAAAAB3tjpeAAAADklEQVR4nGNgYGhg+A8AAoUBgC71XtkAAAAASUVORK5CYII=', 'base64'));
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchBinary: async () => png.buffer,
            fetchText: async () => { throw new Error('Unexpected text asset'); },
        } });
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        const entity = spawn(app, { extent: TerrainExtent.Area, sizeX: 32, sizeZ: 32, height: 8, cellSize: 1, heightmap: 'slope.png', erosion: 1 });
        mover(app, 0, 0);
        await tick(app, 12);
        const terrains = app.getResource(TerrainsRes);
        const ground = pieces(app);
        for (const x of [-8, 8]) {
            const point = terrains.sampleAt(x, -8);
            expect(point?.height).toBeCloseTo(8 * 64 / 255, 5);
            expect(Math.abs(point!.normal[0])).toBeLessThan(1e-9);
            expect(point!.normal[2]).toBeLessThan(0);
            const height = ground.map(([, piece]) => onPiece(piece, x, -8)).find(value => value !== null);
            expect(height).toBeCloseTo(point!.height, 5);
        }
        const edit = terrains.groundEdit(entity);
        expect(edit?.samplesX).toBe(2);
        await edit!.sculpt(SculptMode.Raise, -16, 0, 4, 0.5, 1);
        await tick(app, 8);
        const raised = 8 * 128 / 255 + 0.75;
        expect(terrains.heightAt(-8, 0)).toBeCloseTo(raised, 5);
        expect(pieces(app).map(([, piece]) => onPiece(piece, -8, 0)).find(value => value !== null)).toBeCloseTo(raised, 5);
        app.quit();
        assets.releaseAll();
    });

    it('rebuilds height, paint and collision when a heightmap or splatmap recipe input changes', async () => {
        const app = boot();
        const input = 'ground-input.png';
        let heightSample = 32;
        setTextureRecipeDrawer({
            revision: 'terrain-field-recipe-watch-test',
            needs: () => [input],
            draw: (source, files) => {
                const value = new Uint8Array(files.get(input)!)[0]!;
                const rgba = source === 'paint' ? value < 128 ? [255, 0, 0, 0] : [0, 255, 0, 0] : [value, 0, 0, 255];
                return { width: 2, height: 2, pixels: Uint8Array.from([...rgba, ...rgba, ...rgba, ...rgba]) };
            },
        });
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchBinary: async path => path === input ? Uint8Array.of(heightSample).buffer
                : new TextEncoder().encode(path === 'paint.esimage' ? 'paint' : 'height').buffer,
            fetchText: async () => { throw new Error('Unexpected text asset'); },
        } });
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        try {
            const entity = spawn(app, { extent: TerrainExtent.Area, sizeX: 32, sizeZ: 32,
                height: 8, erosion: 0, cellSize: 1, heightmap: 'height.esimage', splatmap: 'paint.esimage' });
            mover(app, 0, 0);
            const terrains = app.getResource(TerrainsRes);
            const expectGround = (sample: number, weight: readonly number[]) => {
                const built = terrains.built_.get(entity)!;
                const found = terrains.heightAt(0, 0);
                expect(found).toBeCloseTo(8 * sample / 255, 5);
                expect(pieces(app).map(([, piece]) => onPiece(piece, 0, 0)).find(value => value !== null)).toBeCloseTo(found!, 5);
                expect(groundPaintAt(built.source!, built.surface!, { x: 0, y: 0, z: 0 }, 0, 0)).toEqual(weight);
            };
            await tick(app, 12);
            expectGround(32, [1, 0, 0, 0]);

            heightSample = 192;
            assets.invalidate(input);
            await tick(app, 12);
            expectGround(192, [0, 1, 0, 0]);
        } finally {
            app.quit();
            assets.releaseAll();
            setTextureRecipeDrawer(null);
        }
    });

    it.each(['document', 'overview', 'pending overview'] as const)('recovers tiled ground when its %s changes during initial load', async missing => {
        const app = boot();
        const overview = 'overview.png', manifest = 'ground.esterrain';
        // A 3×3 PNG with red 128 at every sample.
        const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAF0lEQVR4AWNsYGD4zwAFTAxIgIkBCQAANnkBhdw8mdEAAAAASUVORK5CYII=', 'base64'));
        const staleRead = reservePromise<ArrayBuffer>();
        let repaired = false;
        const fetchText = vi.fn(async () => {
            if (!repaired && missing === 'document') throw new Error('Missing manifest');
            return JSON.stringify({ version: 1, tilesX: 1, tilesZ: 1, tileSamples: 3, format: 0, overview,
                tiles: [{ x: 0, z: 0, height: 'detail.png' }] });
        });
        const fetchBinary = vi.fn(async () => {
            if (!repaired && missing === 'overview') throw new Error('Missing overview');
            if (!repaired && missing === 'pending overview') return staleRead.promise;
            return png.buffer;
        });
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: { resolveUrl: path => path, fetchText, fetchBinary } });
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        try {
            const entity = spawn(app, { extent: TerrainExtent.Area, sizeX: 32, sizeZ: 32, height: 8, tiles: manifest });
            mover(app, 0, 0);
            const terrains = app.getResource(TerrainsRes);
            await tick(app, 8);
            expect(terrains.status(entity)?.state).toBe(missing === 'pending overview' ? 'loading' : 'failed');
            expect(fetchText).toHaveBeenCalledTimes(1);
            assets.invalidate('elsewhere.png');
            await tick(app, 2);
            expect(fetchText).toHaveBeenCalledTimes(1);

            repaired = true;
            assets.invalidate(missing === 'document' ? manifest : overview);
            await tick(app, 12);
            const ground = () => pieces(app).map(([, piece]) => onPiece(piece, 0, 0)).find(value => value !== null);
            // The reads the repair starts are real tasks: on a busy machine they finish some ticks after the twelve, so the wait is
            // for the ground itself, up to a bound that a load which never finishes still fails at.
            for (let i = 0; i < 240 && (terrains.status(entity)?.state !== 'ready' || ground() === undefined); i++) await tick(app);
            expect(terrains.status(entity)?.state).toBe('ready');
            expect(fetchText).toHaveBeenCalledTimes(2);
            const height = 8 * 128 / 255;
            expect(terrains.heightAt(0, 0)).toBeCloseTo(height, 5);
            expect(ground()).toBeCloseTo(height, 5);
            if (missing === 'pending overview') {
                const stalePng = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAADCAAAAAB3tjpeAAAADklEQVR4nGNgYGhg+A8AAoUBgC71XtkAAAAASUVORK5CYII=', 'base64'));
                staleRead.resolve(stalePng.buffer);
                await tick(app, 3);
                expect(terrains.status(entity)?.state).toBe('ready');
                expect(terrains.heightAt(0, 0)).toBeCloseTo(height, 5);
            }
        } finally {
            staleRead.resolve(new ArrayBuffer(0));
            app.quit();
            assets.releaseAll();
        }
    });

    it('replaces a live tiled manifest only after its new terrain is ready', async () => {
        const app = boot();
        const manifest = 'ground.esterrain';
        const oldPng = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAF0lEQVR4AWNsYGD4zwAFTAxIgIkBCQAANnkBhdw8mdEAAAAASUVORK5CYII=', 'base64'));
        const nextPng = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAF0lEQVR4AWN8wMDwnwEKmBiQABMDEgAARLkB5eLWHI8AAAAASUVORK5CYII=', 'base64'));
        const nextTile = reservePromise<ArrayBuffer>();
        let current = 'old';
        let corrupt = false;
        let removed = false;
        let nextReads = 0;
        const fetchText = vi.fn(async () => {
            if (corrupt) return '{';
            return JSON.stringify({ version: 1, tilesX: 1, tilesZ: 1, tileSamples: 3, format: 0,
                overview: current + '-overview.png', tiles: removed ? [] : [{ x: 0, z: 0, height: current + '.png' }] });
        });
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path, fetchText,
            fetchBinary: async path => {
                if (path === 'next.png') return ++nextReads === 1 ? nextTile.promise : nextPng.buffer;
                return path === 'next-overview.png' ? nextPng.buffer : oldPng.buffer;
            },
        } });
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        const collision = () => pieces(app).map(([, piece]) => onPiece(piece, 0, 0)).find(value => value !== null);
        try {
            const entity = spawn(app, { extent: TerrainExtent.Area, sizeX: 32, sizeZ: 32, height: 8, tiles: manifest });
            mover(app, 0, 0);
            await tick(app, 12);
            const terrains = app.getResource(TerrainsRes);
            const before = 8 * 128 / 255, after = 8 * 224 / 255;
            expect(terrains.heightAt(0, 0)).toBeCloseTo(before, 5);
            expect(collision()).toBeCloseTo(before, 5);
            corrupt = true;
            assets.invalidate(manifest);
            await tick(app, 5);
            expect(terrains.status(entity)?.state).toBe('ready');
            expect(terrains.heightAt(0, 0)).toBeCloseTo(before, 5);

            current = 'next';
            corrupt = false;
            assets.invalidate(manifest);
            await tick(app, 5);
            expect(terrains.heightAt(0, 0)).toBeCloseTo(before, 5);
            expect(collision()).toBeCloseTo(before, 5);
            expect(nextReads).toBe(1);
            assets.invalidate('next.png');
            await tick(app, 12);
            expect(terrains.heightAt(0, 0)).toBeCloseTo(after, 5);
            expect(collision()).toBeCloseTo(after, 5);
            nextTile.resolve(oldPng.buffer);
            await tick(app, 5);
            expect(terrains.heightAt(0, 0)).toBeCloseTo(after, 5);

            const edit = terrains.groundEdit(entity);
            if (!edit || !('tiled' in edit)) throw new Error('Expected an editable tiled ground');
            assets.invalidate(manifest);
            await tick(app, 5);
            const unchanged = terrains.groundEdit(entity);
            expect(unchanged && 'tiled' in unchanged && edit.sameSource(unchanged)).toBe(true);

            const release = await edit.prepareBrushes([{ x: 0, z: 0, radius: 4, falloff: 1 }]);
            try {
                edit.begin();
                edit.sculpt(SculptMode.Raise, 0, 0, 4, 1, 0.5);
                expect(edit.end()).not.toBeNull();
            } finally { release(); }
            const edited = terrains.heightAt(0, 0)!;
            expect(edited).toBeGreaterThan(after);
            current = 'old';
            assets.invalidate(manifest);
            await tick(app, 8);
            expect(terrains.heightAt(0, 0)).toBeCloseTo(edited, 5);

            edit.saved();
            removed = true;
            assets.invalidate(manifest);
            await tick(app, 12);
            expect(terrains.heightAt(0, 0)).toBeNull();
            expect(collision()).toBeUndefined();
            expect(app.getResource(CollisionGeometryRes).owedAt(0, 0, 0)).toBe(false);
        } finally {
            nextTile.resolve(nextPng.buffer);
            app.quit();
            assets.releaseAll();
        }
    });

    it('keeps the old surface until all replacement tiles under a subdivided tile are ready', async () => {
        const app = boot();
        const manifest = 'ground.esterrain';
        const oldPng = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAF0lEQVR4AWNsYGD4zwAFTAxIgIkBCQAANnkBhdw8mdEAAAAASUVORK5CYII=', 'base64'));
        const nextPng = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAF0lEQVR4AWN8wMDwnwEKmBiQABMDEgAARLkB5eLWHI8AAAAASUVORK5CYII=', 'base64'));
        const corner = reservePromise<ArrayBuffer>();
        const tiles = [
            { x: 0, z: 0, height: 'held.png' }, { x: 1, z: 0, height: 'next.png' },
            { x: 0, z: 1, height: 'next.png' }, { x: 1, z: 1, height: 'next.png' },
        ];
        let subdivided = false;
        const fetchBinary = vi.fn(async (path: string) => {
            if (path === 'held.png') return corner.promise;
            return path === 'old.png' ? oldPng.buffer : nextPng.buffer;
        });
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path, fetchBinary,
            fetchText: async () => JSON.stringify(subdivided
                ? { version: 1, tilesX: 2, tilesZ: 2, tileSamples: 3, format: 0, overview: 'next.png', tiles }
                : { version: 1, tilesX: 1, tilesZ: 1, tileSamples: 3, format: 0, overview: 'old.png',
                    tiles: [{ x: 0, z: 0, height: 'old.png' }] }),
        } });
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        const collision = () => pieces(app).map(([, piece]) => onPiece(piece, -8, -8)).find(value => value !== null);
        try {
            spawn(app, { extent: TerrainExtent.Area, sizeX: 32, sizeZ: 32, height: 8, tiles: manifest });
            mover(app, 0, 0);
            await tick(app, 12);
            const terrains = app.getResource(TerrainsRes);
            const before = 8 * 128 / 255, after = 8 * 224 / 255;
            expect(collision()).toBeCloseTo(before, 5);
            subdivided = true;
            assets.invalidate(manifest);
            await tick(app, 8);
            expect(terrains.heightAt(8, 8)).toBeCloseTo(before, 5);
            expect(terrains.heightAt(-8, -8)).toBeCloseTo(before, 5);
            expect(collision()).toBeCloseTo(before, 5);
            expect(fetchBinary).toHaveBeenCalledWith('held.png');

            corner.resolve(nextPng.buffer);
            // Let the asset transaction finish while the chunk scheduler is between frames.
            await vi.waitFor(() => expect(terrains.heightAt(-8, -8)).toBeCloseTo(after, 5));
            expect(collision()).toBeCloseTo(before, 5);
            expect(terrains.collisionReadyAt(-8, -8)).toBe(true);
            await tick(app, 12);
            for (const [x, z] of [[-8, -8], [8, -8], [-8, 8], [8, 8]] as const) {
                expect(terrains.heightAt(x, z)).toBeCloseTo(after, 5);
            }
            expect(collision()).toBeCloseTo(after, 5);
        } finally {
            corner.resolve(nextPng.buffer);
            app.quit();
            assets.releaseAll();
        }
    });

    it.each([64, 63])('builds collision up to a %i-unit sparse terrain edge inside a chunk', async size => {
        const app = boot();
        const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAYAAABWKLW/AAAAF0lEQVR4AWNsYGD4zwAFTAxIgIkBCQAANnkBhdw8mdEAAAAASUVORK5CYII=', 'base64'));
        const detail = reservePromise<ArrayBuffer>();
        const assets = AssetRealm.create({ module: app.wasmModule!, backend: {
            resolveUrl: path => path,
            fetchText: async () => JSON.stringify({ version: 1, tilesX: 4, tilesZ: 4, tileSamples: 3, format: 0,
                overview: 'overview.png', tiles: [{ x: 2, z: 2, height: 'detail.png' }] }),
            fetchBinary: async path => path === 'detail.png' ? detail.promise : png.buffer,
        } });
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        try {
            spawn(app, { extent: TerrainExtent.Area, sizeX: size, sizeZ: size, height: 8, cellSize: 1, tiles: 'sparse.esterrain' });
            mover(app, 8, 8);
            const terrains = app.getResource(TerrainsRes);
            const collision = (x: number, z: number) => pieces(app).map(([, piece]) => onPiece(piece, x, z)).find(value => value !== null);
            await tick(app, 8);
            expect(terrains.heightAt(8, 8)).toBeNull();
            expect(terrains.groundKnownAt(8, 8)).toBe(false);
            expect(collision(8, 8)).toBeUndefined();
            expect(app.getResource(CollisionGeometryRes).owedAt(8, 0, 8)).toBe(true);
            expect(terrains.groundKnownAt(24, 8)).toBe(true);

            detail.resolve(png.buffer);
            await tick(app, 12);
            const height = 8 * 128 / 255;
            expect(terrains.heightAt(8, 8)).toBeCloseTo(height, 5);
            expect(collision(8, 8)).toBeCloseTo(height, 5);
            expect(terrains.collisionReadyAt(8, 8)).toBe(true);
            expect(terrains.heightAt(24, 8)).toBeNull();
            expect(collision(24, 8)).toBeUndefined();
            expect(terrains.collisionReadyAt(24, 8)).toBe(false);
            expect(app.getResource(CollisionGeometryRes).owedAt(24, 0, 8)).toBe(false);
            const hit = terrains.raycast({ x: 24, y: 5, z: 8 }, { x: -1, y: -0.1, z: 0 }, 30);
            expect(hit?.point.y).toBeCloseTo(height, 5);
            expect(hit?.point.x).toBeCloseTo(24 - (5 - height) / 0.1, 5);
            const inside = size / 4 - 0.125, outside = size / 4 + 0.125;
            expect(terrains.heightAt(inside, 8)).toBeCloseTo(height, 5);
            expect(collision(inside, 8)).toBeCloseTo(height, 5);
            expect(terrains.raycast({ x: inside, y: 8, z: 8 }, { x: 0, y: -1, z: 0 }, 8)?.point.y).toBeCloseTo(height, 5);
            expect(terrains.heightAt(outside, 8)).toBeNull();
            expect(collision(outside, 8)).toBeUndefined();
        } finally {
            detail.resolve(png.buffer);
            app.quit();
            assets.releaseAll();
        }
    });
});

it('samples one-row, one-column and one-pixel height fields without changing their dimensions', () => {
    const column = { width: 1, height: 3, data: Float32Array.of(0, 0.5, 1) };
    const row = { width: 3, height: 1, data: column.data };
    const pixel = { width: 1, height: 1, data: Float32Array.of(0.5) };
    expect(sampleHeight(column, 1, 0.25)).toBe(0.25);
    expect(sampleHeight(row, 0.75, 0)).toBe(0.75);
    expect(sampleHeight(pixel, 1, 1)).toBe(0.5);
    expect(Math.abs(terrainNormal(column, 1, 0.5, 32, 32, 8)[0])).toBe(0);
    expect(Math.abs(terrainNormal(row, 0.5, 0, 32, 32, 8)[2])).toBe(0);
    expect(terrainNormal(pixel, 1, 1, 32, 32, 8)[1]).toBe(1);
});

let engine: ESEngineModule;
const apps: App[] = [];
afterEach(() => { for (const app of apps.splice(0)) app.quit(); });

describe.skipIf(!HAS_WASM || !hasSideModule('physics3d'))('the ground in the 3D world (Jolt)', () => {
    beforeAll(async () => { engine = await loadWasmModule(); });

    const world = async () => {
        engine.setActiveContext(null);
        const app = App.new(); apps.push(app);
        app.connectCpp(new engine.Registry(), engine, { ownedRegistry: true });
        const module = await loadSideModule<Physics3DWasmModule>('physics3d');
        app.addPlugin(new Physics3DPlugin('', { pixelsPerUnit: 1 }, async () => module));
        await app.getResource(Physics3DRuntime).initPromise;
        app.addPlugin(new TerrainPlugin());
        const terrain = app.world.spawn();
        app.world.insert(terrain, Transform, { position: { x: 0, y: 0, z: 0 } });
        app.world.insert(terrain, Terrain, terrainOf());
        return { app, terrain };
    };

    it('a ray down meets the ground heightAt answers, across tile seams', async () => {
        const { app, terrain } = await world();
        const e = app.world.spawn();
        app.world.insert(e, Transform, { position: { x: 64, y: 80, z: 64 } });
        app.world.insert(e, RigidBody3D, { bodyType: 1 });
        await app.stepFrames(6, 1 / 60);
        const physics = app.getResource(Physics3D)!, terrains = app.getResource(TerrainsRes);
        for (const [x, z] of [[64, 64], [63.99, 64.01], [70.3, 41.7], [100.5, 90.25], [128, 127.5]] as const) {
            const hit = physics.raycast({ x, y: 200, z }, { x: 0, y: -400, z: 0 });
            expect(hit?.entity).toBe(terrain);
            expect(hit!.y).toBeCloseTo(terrains.heightAt(x, z)!, 3);
        }
        for (const height of [100, -20]) {
            terrains.setModifier(flattenModifier('pad', { type: 'circle', x: 64, z: 64, radius: 8 }, height, 4));
            await app.stepFrames(12, 1 / 60);
            const hit = physics.raycast({ x: 64, y: 200, z: 64 }, { x: 0, y: -400, z: 0 });
            expect(hit?.entity).toBe(terrain);
            expect(hit!.y).toBeCloseTo(height, 3);
        }
    });

    it('a ray through the physics world and a ray against the surface meet the ground at the same point', async () => {
        const { app } = await world();
        const e = app.world.spawn();
        app.world.insert(e, Transform, { position: { x: 30, y: 80, z: 30 } });
        app.world.insert(e, RigidBody3D, { bodyType: 1 });
        await app.stepFrames(6, 1 / 60);
        const physics = app.getResource(Physics3D)!, terrains = app.getResource(TerrainsRes);
        for (const [x, z] of [[30, 30], [41.3, 17.8]] as const) {
            const origin = { x, y: 200, z }, dir = { x: 0.2, y: -1, z: 0.1 };
            const viaPhysics = physics.raycast(origin, { x: dir.x * 400, y: dir.y * 400, z: dir.z * 400 })!;
            const viaSurface = terrains.raycast(origin, dir, 1000)!;
            expect(viaSurface.point.x).toBeCloseTo(viaPhysics.x, 2);
            expect(viaSurface.point.y).toBeCloseTo(viaPhysics.y, 2);
            expect(viaSurface.point.z).toBeCloseTo(viaPhysics.z, 2);
        }
    });

    it('reports the material of the terrain that the Jolt ray hits', async () => {
        const { app, terrain } = await world();
        const assets = AssetRealm.create({ module: engine, backend: {
            resolveUrl: path => path,
            fetchBinary: async path => { throw new Error(`Unexpected binary asset: ${path}`); },
            fetchText: async path => JSON.stringify(path === 'deck.esphysmat'
                ? { surface: 'metal', friction: 0.2, restitution: 0 }
                : { surface: 'grass', friction: 0.5, restitution: 0 }),
        } });
        vi.spyOn(assets, 'load').mockImplementation(() => new Promise(() => {}));
        app.insertResource(Assets, assets);
        const layers = (physicalMaterial: string) => defaultTerrainLayers.map((name, slot) => ({
            name, slot, info: `builtin:${name}`, blend: 'weight' as const, hardness: 0.5, physicalMaterial,
        }));
        const area = { extent: TerrainExtent.Area, sizeX: 160, sizeZ: 160, resolution: 33, erosion: 0 };
        app.world.insert(terrain, Terrain, terrainOf({ ...area, paintLayers: layers('grass.esphysmat') }));
        const deck = app.world.spawn();
        app.world.insert(deck, Transform, { position: { x: 0, y: 100, z: 0 } });
        app.world.insert(deck, Terrain, terrainOf({ ...area, paintLayers: layers('deck.esphysmat') }));
        const body = app.world.spawn();
        app.world.insert(body, Transform, { position: { x: 64, y: 180, z: 64 } });
        app.world.insert(body, RigidBody3D, { bodyType: 1 });
        await app.stepFrames(18, 1 / 60);
        const hit = app.getResource(Physics3D)!.raycast({ x: 65, y: 200, z: 65 }, { x: 0, y: -200, z: 0 });
        expect(hit).toMatchObject({ entity: deck, surface: { entity: deck, ref: 'deck.esphysmat', material: { surface: 'metal', friction: 0.2 } } });
        app.quit();
        assets.releaseAll();
    });

    it('removes disabled ground from queries and Jolt until its parent is re-enabled', async () => {
        const { app, terrain } = await world();
        const parent = app.world.spawn();
        app.world.setParent(terrain, parent);
        const probe = { x: 64, y: 200, z: 64 };
        const down = { x: 0, y: -400, z: 0 };
        const body = app.world.spawn();
        app.world.insert(body, Transform, { position: { x: 64, y: 80, z: 64 } });
        app.world.insert(body, RigidBody3D, { bodyType: 1 });
        const physics = app.getResource(Physics3D)!;
        const terrains = app.getResource(TerrainsRes);
        await app.stepFrames(12, 1 / 60);
        const height = terrains.heightAt(64, 64)!;
        const source = terrains.built_.get(terrain)!.source;
        expect(physics.raycast(probe, down)?.y).toBeCloseTo(height, 3);
        const revision = terrains.revision_;

        app.world.setEntitySelfActive(parent, false);
        expect(terrains.heightAt(64, 64)).toBeNull();
        expect(terrains.heightSampler()(64, 64)).toBeNull();
        expect(terrains.raycast(probe, down, 400)).toBeNull();
        expect(terrains.paintAt(64, 64)).toBeNull();
        expect(terrains.groundData()).toBeNull();
        expect(terrains.groundKnownAt(64, 64)).toBe(true);
        expect(terrains.collisionReadyAt(64, 64)).toBe(false);
        expect(terrains.hasActiveTerrain).toBe(false);
        await app.stepFrames(1, 1 / 60);
        expect(physics.raycast(probe, down)).toBeNull();
        expect(app.getResource(CollisionGeometryRes).size).toBe(0);
        expect(app.getResource(CollisionGeometryRes).owedAt(64, 30, 64)).toBe(false);
        expect(terrains.revision_).toBeGreaterThan(revision);

        app.world.setEntitySelfActive(parent, true);
        expect(terrains.heightAt(64, 64)).toBeCloseTo(height, 6);
        await app.stepFrames(12, 1 / 60);
        expect(physics.raycast(probe, down)?.y).toBeCloseTo(height, 3);
        expect(terrains.collisionReadyAt(64, 64)).toBe(true);
        expect(terrains.built_.get(terrain)!.source).toBe(source);
    });

    it('a ball dropped on it comes to rest on it, not through it', async () => {
        const { app } = await world();
        const terrains = app.getResource(TerrainsRes);
        await app.stepFrames(1, 1 / 60);
        const ball = app.world.spawn();
        const ground = terrains.heightAt(20, 20)!;
        app.world.insert(ball, Transform, { position: { x: 20, y: ground + 3, z: 20 } });
        app.world.insert(ball, RigidBody3D, { bodyType: 2, linearDamping: 2, angularDamping: 2 });
        app.world.insert(ball, SphereCollider3D, { radius: 0.5 });
        await app.stepFrames(180, 1 / 60);
        const p = (app.world.get(ball, Transform) as TransformData).worldPosition;
        const under = terrains.heightAt(p.x, p.z)!;
        expect(p.y).toBeGreaterThan(under + 0.3);
        expect(p.y).toBeLessThan(under + 1.2);
    });
});

describe('heightfieldFromPixels', () => {
    it('reads heights as its format says, never by what the pixels hold', async () => {
        const { heightfieldFromPixels, HeightmapFormat } = await import('../src/terrain/heightfield');
        // Two texels whose green happens to differ from red: grey reads red alone, red+green reads both.
        const pixels = [0x80, 0x40, 0, 255, 0xff, 0xff, 0, 255];
        const grey = heightfieldFromPixels(2, 1, pixels).data, wide = heightfieldFromPixels(2, 1, pixels, HeightmapFormat.RedGreen16).data;
        expect(grey[0]).toBeCloseTo(0x80 / 255, 6);
        expect(wide[0]).toBeCloseTo(0x8040 / 65535, 6);
        expect([grey[1], wide[1]]).toEqual([1, 1]);
        expect(heightfieldFromPixels(2, 1, pixels, HeightmapFormat.Grey, [0x8001, 0]).data[0]).toBeCloseTo(0x8001 / 65535, 6);
    });
});
