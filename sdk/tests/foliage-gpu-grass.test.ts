// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it, vi } from 'vitest';

// The grid's texture is made through these; a test counts what is made and given back.
const textures = vi.hoisted(() => ({ next: 500, made: [] as number[], released: [] as number[] }));
vi.mock('../src/runtime/runtimeAssets', async (original) => ({
    ...await original<typeof import('../src/runtime/runtimeAssets')>(),
    createTextureFromPixels: () => { const h = textures.next++; textures.made.push(h); return h; },
    updateTextureSubregion: () => {},
}));
vi.mock('../src/wasm/resourceManager', async (original) => ({
    ...await original<typeof import('../src/wasm/resourceManager')>(),
    getResourceManager: () => ({ releaseTexture: (h: number) => { textures.released.push(h); } }),
}));
// The Foliage shader that can stand blades by a grid.
vi.mock('../src/render/material', async (original) => {
    const real = await original<typeof import('../src/render/material')>();
    return { ...real, materialDeclaresUniform: (_m: number, name: string) => name === 'u_grassGridOn' };
});

import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { Transform, MeshRenderer, ensureBuiltinComponentsRegistered, type MeshRendererData } from '../src/ecs/component';
import { Assets } from '../src/asset/AssetPlugin';
import { MeshChannel, type MeshData } from '../src/asset/meshFormat';
import { Material } from '../src/render/material';
import { Foliage, FoliagePlugin } from '../src/foliage/foliagePlugin';
import { buildGrassTemplate, cellGround, grassCellGrid, GRASS_GRID_SIDE, type FoliageCellSpec, type GrassGrid } from '../src/foliage/cellBuild';
import { WorldStreamingSource } from '../src/residency/components';
import { createMockModule } from './mocks/wasm';

const frames = async (app: App, n: number) => { for (let i = 0; i < n; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); } };

const spec = (over: Partial<FoliageCellSpec> = {}): FoliageCellSpec => ({
    centerX: 0, centerZ: 0, size: 16, count: 400, seed: 3, cellKey: 0, minScale: 0.8, maxScale: 1.2, minUp: 0.7,
    heightMin: -1e5, heightMax: 1e5, waterDepth: 0, zonePadding: 0, tags: [], baseY: 0, paint: null,
    far: { levels: 2, keep: 0.34, grow: 2, cards: false, only: 0 },
    look: { kind: 'grass', bladeHeight: 0.5, bladeWidth: 0.04, bladeLean: 0.3 },
    ...over,
});

/** Each vertex's second uv, read back. */
function roots(mesh: MeshData): [number, number][] {
    const channel = mesh.channels.find((c) => c.semantic === MeshChannel.TexCoord1)!;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset);
    const out: [number, number][] = [];
    for (let v = 0; v < mesh.vertexCount; v++) {
        out.push([view.getFloat32(v * mesh.vertexStride + channel.offset, true), view.getFloat32(v * mesh.vertexStride + channel.offset + 4, true)]);
    }
    return out;
}

describe('the patch of blades a grass field shares', () => {
    it('carries each blade\'s root on every vertex of it, the far versions holding blades the near one has', () => {
        const near = buildGrassTemplate(spec(), 0)!, far = buildGrassTemplate(spec(), 1)!;
        const nearRoots = roots(near), farRoots = roots(far);
        // A near blade is three segments: seven vertices, all on one root.
        for (let v = 0; v < nearRoots.length; v += 7) {
            for (let k = 1; k < 7; k++) expect(nearRoots[v + k]).toEqual(nearRoots[v]);
        }
        expect(near.vertexCount / 7).toBe(400);
        const nearSet = new Set(nearRoots.map(([x, z]) => `${x},${z}`));
        expect(farRoots.length).toBeLessThan(nearRoots.length / 2);
        for (const [x, z] of farRoots) expect(nearSet.has(`${x},${z}`)).toBe(true);
        // Over the cell's square, standing on flat ground: the shader stands them on the ground.
        for (const [x, z] of nearRoots) { expect(Math.abs(x)).toBeLessThanOrEqual(8); expect(Math.abs(z)).toBeLessThanOrEqual(8); }
        expect(near.aabbMin[1]).toBeCloseTo(0, 5);
    });
});

describe('a cell\'s grass grid', () => {
    const decode = (grid: GrassGrid, i: number, j: number) => {
        const k = (j * grid.side + i) * 4;
        return { height: grid.min + ((grid.bytes[k]! * 256 + grid.bytes[k + 1]!) / 65535) * grid.range, stand: grid.bytes[k + 2]! / 255, size: grid.bytes[k + 3]! / 255 };
    };
    const slope = { heightAt: (x: number) => 2 + x * 0.25, normalAt: () => [0, 0.97, 0] as const };

    it('holds the ground under the cell from its least z, row by row, as heights from the field\'s own', () => {
        const grid = grassCellGrid(spec({ centerX: 100, baseY: 1 }), { ground: slope, flatY: 0, water: null, zones: null });
        if (!grid || grid === 'edge') throw new Error('Expected a grass grid');
        expect(grid.side).toBe(GRASS_GRID_SIDE);
        expect(decode(grid, 0, 0).height).toBeCloseTo(2 + (100 - 8) * 0.25 - 1, 2);
        expect(decode(grid, GRASS_GRID_SIDE - 1, 5).height).toBeCloseTo(2 + (100 + 8) * 0.25 - 1, 2);
        expect(decode(grid, 16, 16)).toMatchObject({ stand: 1, size: 1 });
    });

    it('uses exact placement where water crosses the allowed depth and keeps fully shallow cells on the grid', () => {
        const shallow = { depthAt: () => 0.25 };
        const deep = { depthAt: () => 0.5 };
        const mixed = { depthAt: (x: number) => x < 0 ? deep.depthAt() : shallow.depthAt() };
        const cell = spec({ waterDepth: 0.25 });
        const around = { ground: slope, flatY: 0, water: mixed, zones: null };
        expect(grassCellGrid(cell, around)).toBe('edge');
        expect(grassCellGrid(cell, { ...around, water: deep })).toBeNull();
        const grid = grassCellGrid(cell, { ...around, water: shallow });
        if (!grid || grid === 'edge') throw new Error('Expected a grass grid');
        expect(decode(grid, 2, 16).stand).toBe(1);
        const groundAt = cellGround(cell, around);
        expect(groundAt(-1, 0)).toBeNull();
        expect(groundAt(0, 0)).toEqual({ y: 2, up: 0.97 });
    });

    it('makes no grid where the density map is black', () => {
        const black = { originX: -50, originZ: -50, sizeX: 100, sizeZ: 100, width: 1, height: 1, values: new Uint8Array([0]) };
        expect(grassCellGrid(spec(), { ground: slope, flatY: 0, water: null, zones: null, density: black })).toBeNull();
    });

    it('uses exact placement at the edge of raised ground and skips a cell with no ground at all', () => {
        const ground = { ...slope, heightAt: (x: number) => x < -1 ? 13 : null };
        const around = { ground, flatY: 0, water: null, zones: null };
        expect(grassCellGrid(spec(), around)).toBe('edge');
        expect(grassCellGrid(spec({ centerX: 12 }), around)).toBeNull();
    });
});

describe('a grass field the GPU grows', () => {
    afterEach(() => vi.restoreAllMocks());

    it('draws every cell of a version from one patch, each with a grid of its own, and lets all of it go with the field', async () => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        let next = 100;
        const instances: number[] = [], released: number[] = [];
        vi.spyOn(Material, 'createInstance').mockImplementation(() => { const h = next++; instances.push(h); return h; });
        vi.spyOn(Material, 'release').mockImplementation((h: number) => { released.push(h); });
        const set = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        vi.spyOn(Material, 'get').mockImplementation(() => undefined);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let mesh = 1;
        const made: MeshData[] = [], dropped: number[] = [];
        app.insertResource(Assets, {
            createMesh: (m: MeshData) => { made.push(m); return mesh++; }, releaseBuiltMesh: (h: number) => { dropped.push(h); },
            onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
        } as never);
        app.addPlugin(new FoliagePlugin());
        const eye = app.world.spawn();
        app.world.insert(eye, Transform); app.world.insert(eye, WorldStreamingSource, { ...WorldStreamingSource._default });
        const entity = app.world.spawn(); app.world.insert(entity, Transform);
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 80, sizeZ: 80, cellSize: 20, count: 300, drawDistance: 200,
            lodDistance: 60, farLevels: 1, castShadows: false, material: 7 });
        try {
            await frames(app, 60);
            const cells = app.world.getEntitiesWithComponents([MeshRenderer]);
            expect(cells.length).toBeGreaterThan(16);
            // One patch a version (the near one and the far one), whatever the number of cells.
            expect(made).toHaveLength(2);
            const patches = new Set(cells.map((e) => (app.world.get(e, MeshRenderer) as MeshRendererData).mesh));
            expect([...patches].sort()).toEqual([1, 2]);
            // Each cell its own instance, holding its own grid.
            const materials = new Set(cells.map((e) => (app.world.get(e, MeshRenderer) as MeshRendererData).material));
            expect(materials.size).toBe(cells.length);
            expect(textures.made.length).toBe(cells.length);
            expect(set.mock.calls.filter(([, name, value]) => name === 'u_grassGridOn' && value === 1)).toHaveLength(cells.length);
            app.world.remove(entity, Foliage);
            await frames(app, 4);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(0);
            expect(dropped.sort()).toEqual([1, 2]);
            for (const m of materials) expect(released).toContain(m);
            expect(textures.released.sort()).toEqual([...textures.made].sort());
        } finally { app.quit(); }
    });
});
