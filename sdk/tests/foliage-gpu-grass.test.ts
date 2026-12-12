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
// A shader older than the near version's split declares no u_grassSpan: the tests that do not set `declares.span` draw every near blade curved.
const declares = vi.hoisted(() => ({ span: false }));
vi.mock('../src/render/material', async (original) => {
    const real = await original<typeof import('../src/render/material')>();
    return { ...real, materialDeclaresUniform: (_m: number, name: string) => name === 'u_grassGridOn' || (declares.span && name === 'u_grassSpan') };
});

import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { Transform, MeshRenderer, Camera, ProjectionType, ensureBuiltinComponentsRegistered, type MeshRendererData, type TransformData } from '../src/ecs/component';
import { Assets } from '../src/asset/AssetPlugin';
import { MeshChannel, type MeshData } from '../src/asset/meshFormat';
import { Material } from '../src/render/material';
import { Foliage, FoliagePlugin } from '../src/foliage/foliagePlugin';
import { buildGrassTemplate, cellGround, grassCellGrid, grassPatchBlades, grassStandingIndices, GRASS_GRID_SIDE, type FoliageCellSpec, type GrassGrid } from '../src/foliage/cellBuild';
import * as cellBuild from '../src/foliage/cellBuild';
import { WorldStreamingSource } from '../src/residency/components';
import { chunksOf } from '../src/residency/chunks';
import { TerrainsRes } from '../src/terrain/terrainPlugin';
import { textureRefill } from '../src/wasm/textureRefill';
import { log } from '../src/util/logger';
import { bakesOf } from '../src/runtime/bakes';
import * as planning from '../src/runtime/planPool';
import { grassGrid, type GrassGridRequest } from '../src/worldgen/planWorker';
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

describe('the blades of the patch a cell stands', () => {
    // A flat 16 m cell's grid: every texel standing the share `stand(x)` gives at its x (0 to 1 across the cell), at full size.
    const gridOf = (stand: (x: number) => number): GrassGrid => {
        const side = GRASS_GRID_SIDE, bytes = new Uint8Array(side * side * 4);
        for (let j = 0; j < side; j++) {
            for (let i = 0; i < side; i++) {
                const k = (j * side + i) * 4;
                bytes[k + 2] = Math.round(stand(i / (side - 1)) * 255);
                bytes[k + 3] = 255;
            }
        }
        return { side, bytes, min: 0, range: 0, sizeX: 16, sizeZ: 16 };
    };
    const patch = buildGrassTemplate(spec(), 0)!;
    const blades = grassPatchBlades(patch)!;
    const bladeRoots = (indices: Uint32Array) => {
        const all = roots(patch), out = new Set<string>();
        for (const v of indices) out.add(all[v]!.join(','));
        return [...out].map((k) => k.split(',').map(Number) as [number, number]);
    };

    it('finds each blade of the patch and the run of its indices', () => {
        expect(blades.firstIndex).toHaveLength(400);
        let sum = 0;
        for (const count of blades.indexCount) sum += count;
        expect(sum).toBe(patch.indices.length);
    });

    it('keeps every blade where all stand, none where none does, and about the share where some do', () => {
        expect(grassStandingIndices(blades, gridOf(() => 1), [1, 0, 0, 1], [0, 0])).toEqual(patch.indices);
        expect(grassStandingIndices(blades, gridOf(() => 0), [1, 0, 0, 1], [0, 0])).toHaveLength(0);
        const half = bladeRoots(grassStandingIndices(blades, gridOf(() => 0.5), [1, 0, 0, 1], [0, 0])).length;
        expect(half).toBeGreaterThan(400 * 0.35);
        expect(half).toBeLessThan(400 * 0.65);
    });

    it('reads where each blade stands in the cell as the shader puts it, turned and slid', () => {
        // Standing only in the cell's half of greater x: as it is drawn, unturned, then turned half round.
        const east = gridOf((x) => (x > 0.5 ? 1 : 0));
        const unturned = bladeRoots(grassStandingIndices(blades, east, [1, 0, 0, 1], [0, 0]));
        expect(unturned.length).toBeGreaterThan(150);
        for (const [x] of unturned) expect(x).toBeGreaterThan(-0.6);
        const turned = bladeRoots(grassStandingIndices(blades, east, [-1, 0, 0, -1], [0, 0]));
        for (const [x] of turned) expect(x).toBeLessThan(0.6);
        // Slid by half the cell, the half that stands wraps round to the other side.
        const slid = bladeRoots(grassStandingIndices(blades, east, [1, 0, 0, 1], [8, 0]));
        for (const [x] of slid) expect(x).toBeLessThan(0.6);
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
    afterEach(() => {
        vi.restoreAllMocks();
        textures.made.length = textures.released.length = 0;
    });

    it('draws from one patch per distance band and shares one sampled grid per cell', async () => {
        const sample = vi.spyOn(cellBuild, 'grassCellGrid');
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        let next = 100;
        const instances: number[] = [], released: number[] = [];
        // No workers: the grids are sampled here (the workers' turn is the next test).
        vi.spyOn(planning, 'planPool').mockReturnValue(null);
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
            // With no budget only the four cells touching the origin in each of the two bands can start.
            const clock = vi.spyOn(bakesOf(app), 'hasTime').mockReturnValue(false);
            await frames(app, 4);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(8);
            expect(sample).toHaveBeenCalledTimes(4);
            expect(textures.made).toHaveLength(4);
            clock.mockRestore();
            await frames(app, 60);
            const cells = app.world.getEntitiesWithComponents([MeshRenderer]);
            expect(cells).toHaveLength(32);
            // One patch a version (the near one and the far one), whatever the number of cells.
            expect(made).toHaveLength(2);
            const patches = new Set(cells.map((e) => (app.world.get(e, MeshRenderer) as MeshRendererData).mesh));
            expect([...patches].sort()).toEqual([1, 2]);
            // The materials and geometry stay independent. Each pair binds the same ground.
            const materials = new Set(cells.map((e) => (app.world.get(e, MeshRenderer) as MeshRendererData).material));
            expect(materials.size).toBe(cells.length);
            expect(sample).toHaveBeenCalledTimes(16);
            expect(textures.made).toHaveLength(16);
            const bindings = set.mock.calls.filter(([, name]) => name === 'u_grassGrid')
                .map(([, , value]) => (value as ReturnType<typeof Material.tex>).textureId);
            expect(bindings.sort()).toEqual([...textures.made, ...textures.made].sort());
            expect(set.mock.calls.filter(([, name, value]) => name === 'u_grassGridOn' && value === 1)).toHaveLength(cells.length);
            chunksOf(app).remove('foliage:' + entity);
            expect(textures.released).toHaveLength(0);
            for (const handle of textures.made) expect(textureRefill(handle)?.()).toBe(true);
            await frames(app, 30);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(32);
            expect(sample).toHaveBeenCalledTimes(16);
            app.world.remove(entity, Foliage);
            await frames(app, 4);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(0);
            expect(dropped.sort()).toEqual([1, 2]);
            for (const m of materials) expect(released).toContain(m);
            expect(textures.released.sort()).toEqual([...textures.made].sort());
            for (const handle of textures.made) expect(textureRefill(handle)).toBeUndefined();
        } finally { app.quit(); }
    });

    it('draws the near version curved to Curved Blades To and straight past it, each cell in its own span, on one grid', async () => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        declares.span = true;
        let next = 100;
        vi.spyOn(planning, 'planPool').mockReturnValue(null);
        vi.spyOn(Material, 'createInstance').mockImplementation(() => next++);
        vi.spyOn(Material, 'release').mockImplementation(() => {});
        const set = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        vi.spyOn(Material, 'get').mockImplementation(() => undefined);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let mesh = 1;
        const made: MeshData[] = [];
        app.insertResource(Assets, {
            createMesh: (m: MeshData) => { made.push(m); return mesh++; }, releaseBuiltMesh: () => {}, onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
        } as never);
        app.addPlugin(new FoliagePlugin());
        const eye = app.world.spawn();
        app.world.insert(eye, Transform); app.world.insert(eye, Camera, { projectionType: ProjectionType.Perspective, isActive: true });
        const entity = app.world.spawn(); app.world.insert(entity, Transform);
        // Blades 14 tall, curved to 2 blade heights (28): inside the near version, which the far one takes over from at 60.
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 160, sizeZ: 160, cellSize: 20, count: 300, drawDistance: 200,
            lodDistance: 60, farLevels: 1, bladeDetail: 2, castShadows: false, material: 7 });
        try {
            await frames(app, 80);
            // Three patches: the near version's curved blades, its straight ones, and the far version.
            expect(made).toHaveLength(3);
            const [curved, straight] = [made[0]!, made[1]!].sort((a, b) => b.indices.length - a.indices.length);
            // The same blades: five triangles each curved, one straight.
            expect(curved!.indices.length).toBe(straight!.indices.length * 5);
            const spans = set.mock.calls.filter(([, name]) => name === 'u_grassSpan').map(([, , v]) => v as { x: number; y: number });
            expect(spans.some((s) => s.x === 0 && s.y === 28)).toBe(true);
            expect(spans.some((s) => s.x === 28 && s.y >= 1e29)).toBe(true);
            // Every cell's bands stand on one grid of the ground, whichever of its layers asked first.
            expect(textures.made.length).toBe(new Set(app.world.getEntitiesWithComponents([MeshRenderer])
                .map((e) => (app.world.get(e, Transform) as TransformData).position).map((p) => `${p.x},${p.z}`)).size);
        } finally { declares.span = false; app.quit(); }
    });

    it('draws every near blade curved by default, on a shader that could split them', async () => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        declares.span = true;
        let next = 100;
        vi.spyOn(planning, 'planPool').mockReturnValue(null);
        vi.spyOn(Material, 'createInstance').mockImplementation(() => next++);
        vi.spyOn(Material, 'release').mockImplementation(() => {});
        const set = vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        vi.spyOn(Material, 'get').mockImplementation(() => undefined);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let mesh = 1;
        const made: MeshData[] = [];
        app.insertResource(Assets, {
            createMesh: (m: MeshData) => { made.push(m); return mesh++; }, releaseBuiltMesh: () => {}, onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
        } as never);
        app.addPlugin(new FoliagePlugin());
        const eye = app.world.spawn();
        app.world.insert(eye, Transform); app.world.insert(eye, Camera, { projectionType: ProjectionType.Perspective, isActive: true });
        const entity = app.world.spawn(); app.world.insert(entity, Transform);
        expect(Foliage._default.bladeDetail).toBe(0);
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 160, sizeZ: 160, cellSize: 20, count: 300, drawDistance: 200,
            lodDistance: 60, farLevels: 1, castShadows: false, material: 7 });
        try {
            await frames(app, 80);
            // The near version's curved blades and the far version, as before the split existed.
            expect(made).toHaveLength(2);
            expect(set.mock.calls.filter(([, name]) => name === 'u_grassSpan')).toHaveLength(0);
        } finally { declares.span = false; app.quit(); }
    });

    it('asks the workers for each cell\'s grid once for all its bands, and lands the cells within the frame\'s budget', async () => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        let next = 100;
        // The pool answers as the worker does, a turn of the event loop later.
        const run = vi.fn(async (_worker: number, request: Record<string, unknown>) => {
            if (request.type !== 'grassGrid') throw new Error(`unexpected ${String(request.type)}`);
            return grassGrid(request as unknown as GrassGridRequest).result;
        });
        vi.spyOn(planning, 'planPool').mockReturnValue({ size: 2, run } as never);
        vi.spyOn(Material, 'createInstance').mockImplementation(() => next++);
        vi.spyOn(Material, 'release').mockImplementation(() => {});
        vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        vi.spyOn(Material, 'get').mockImplementation(() => undefined);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let mesh = 1;
        app.insertResource(Assets, {
            createMesh: () => mesh++, releaseBuiltMesh: () => {}, onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
        } as never);
        app.addPlugin(new FoliagePlugin());
        const eye = app.world.spawn();
        app.world.insert(eye, Transform); app.world.insert(eye, WorldStreamingSource, { ...WorldStreamingSource._default });
        const entity = app.world.spawn(); app.world.insert(entity, Transform);
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 80, sizeZ: 80, cellSize: 20, count: 300, drawDistance: 200,
            lodDistance: 60, farLevels: 1, castShadows: false, material: 7 });
        try {
            // With no budget a frame lands one cell, whatever the workers have answered.
            const clock = vi.spyOn(bakesOf(app), 'hasTime').mockReturnValue(false);
            await frames(app, 4);
            const early = app.world.getEntitiesWithComponents([MeshRenderer]).length;
            expect(early).toBeGreaterThan(0);
            expect(early).toBeLessThanOrEqual(4);
            clock.mockRestore();
            await frames(app, 60);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(32);
            // Sixteen cells, two bands each: one grid asked of the workers a cell, one texture a cell.
            expect(run.mock.calls.filter(([, r]) => r.type === 'grassGrid')).toHaveLength(16);
            expect(textures.made).toHaveLength(16);
        } finally { app.quit(); }
    });

    it('makes a grid a worker failed as its cell lands, one landing a frame with no budget, and keeps asking the workers', async () => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        let next = 100, fails = 0;
        // A worker that has lost what the field grows against: every ask fails.
        const run = vi.fn(async () => { fails++; throw new Error('what the foliage grows against is not known to this worker'); });
        vi.spyOn(planning, 'planPool').mockReturnValue({ size: 1, run } as never);
        vi.spyOn(log, 'warn').mockImplementation(() => {});
        vi.spyOn(Material, 'createInstance').mockImplementation(() => next++);
        vi.spyOn(Material, 'release').mockImplementation(() => {});
        vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        vi.spyOn(Material, 'get').mockImplementation(() => undefined);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let mesh = 1;
        app.insertResource(Assets, {
            createMesh: () => mesh++, releaseBuiltMesh: () => {}, onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
        } as never);
        app.addPlugin(new FoliagePlugin());
        const eye = app.world.spawn();
        app.world.insert(eye, Transform); app.world.insert(eye, WorldStreamingSource, { ...WorldStreamingSource._default });
        const entity = app.world.spawn(); app.world.insert(entity, Transform);
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 80, sizeZ: 80, cellSize: 20, count: 300, drawDistance: 200,
            lodDistance: 60, farLevels: 1, castShadows: false, material: 7 });
        try {
            const clock = vi.spyOn(bakesOf(app), 'hasTime').mockReturnValue(false);
            await frames(app, 4);
            expect(app.world.getEntitiesWithComponents([MeshRenderer]).length).toBeLessThanOrEqual(4);
            clock.mockRestore();
            await frames(app, 60);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(32);
            // Every cell was asked of the workers: a failure does not take the field off them.
            expect(fails).toBe(16);
            expect(log.warn).toHaveBeenCalledTimes(1);
        } finally { app.quit(); }
    });

    it('keeps old grids through a partial terrain rebuild and resamples invalidated and empty cells', async () => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        let next = 1, budget = 4, height = 1;
        vi.spyOn(Material, 'createInstance').mockImplementation(() => next++);
        vi.spyOn(Material, 'release').mockImplementation(() => {});
        vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        vi.spyOn(Material, 'get').mockImplementation(() => undefined);
        vi.spyOn(planning, 'planPool').mockReturnValue(null);
        const sample = vi.spyOn(cellBuild, 'grassCellGrid');
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        const terrain = { revision_: 1, hasActiveTerrain: true, heightAt: () => height, normalAt: () => [0, 1, 0] };
        app.insertResource(TerrainsRes, terrain as never);
        app.insertResource(Assets, { createMesh: () => next++, releaseBuiltMesh: () => {} } as never);
        app.addPlugin(new FoliagePlugin());
        vi.spyOn(bakesOf(app), 'hasTime').mockImplementation(() => budget-- > 0);
        const eye = app.world.spawn(), entity = app.world.spawn();
        app.world.insert(eye, Transform); app.world.insert(eye, WorldStreamingSource, { ...WorldStreamingSource._default });
        const position = { x: 30, y: 0, z: 0 };
        app.world.insert(entity, Transform, { position, worldPosition: position });
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 20, sizeZ: 20, cellSize: 20,
            count: 300, drawDistance: 300, lodDistance: 60, farLevels: 3, heightMax: 20, material: 7 });
        const draw = async (count: number) => { budget = count; await frames(app, 1); };
        try {
            await frames(app, 4);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(4);
            expect(textures.made).toHaveLength(1);
            const old = textures.made[0]!;
            terrain.revision_++;
            height = 8;
            await draw(1);
            expect(textures.made).toHaveLength(2);
            expect(textures.released).toEqual([]);
            expect(textureRefill(old)?.()).toBe(true);
            await draw(3);
            expect(textures.released).toEqual([old]);
            expect(textureRefill(old)).toBeUndefined();
            expect(sample).toHaveBeenCalledTimes(2);
            const id = 'foliage:' + entity;
            for (const suffix of ['', ':1', ':2', ':3']) chunksOf(app).invalidate(id + suffix, 30, 0, 30, 0);
            await draw(4);
            expect(sample).toHaveBeenCalledTimes(3);
            expect(textures.released).toEqual(textures.made.slice(0, 2));
            terrain.revision_++;
            height = 25;
            await draw(4);
            expect(sample).toHaveBeenCalledTimes(4);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(0);
            expect(textures.released).toEqual(textures.made);
            terrain.revision_++;
            height = 2;
            await draw(4);
            expect(sample).toHaveBeenCalledTimes(5);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(4);
        } finally { app.quit(); }
        expect(textures.released).toEqual(textures.made);
    });

    it.each([0, 1])('rolls back an interrupted grass binding in band %i without losing another band’s texture', async failedBand => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let next = 1, band = 0, failedMaterial = 0;
        const dropped: number[] = [], borrowed: number[] = [];
        vi.spyOn(log, 'error').mockImplementation(() => {});
        vi.spyOn(Material, 'createInstance').mockImplementation(() => next++);
        const released = vi.spyOn(Material, 'release').mockImplementation(() => {});
        vi.spyOn(Material, 'setUniform').mockImplementation((h, name) => {
            if (name === 'u_grassGrid' && band++ === failedBand) {
                failedMaterial = h;
                throw new Error('grid binding interrupted');
            }
        });
        vi.spyOn(Material, 'get').mockImplementation(() => undefined);
        app.insertResource(Assets, { createMesh: () => next++, borrowMesh: () => { borrowed.push(next); return next++; },
            releaseBuiltMesh: (handle: number) => dropped.push(handle) } as never);
        app.addPlugin(new FoliagePlugin());
        const eye = app.world.spawn(), entity = app.world.spawn();
        app.world.insert(eye, Transform); app.world.insert(eye, WorldStreamingSource, { ...WorldStreamingSource._default });
        app.world.insert(entity, Transform);
        app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 20, sizeZ: 20, cellSize: 20, count: 100, material: 7 });
        try {
            await frames(app, 4);
            expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(1);
            expect(dropped).toEqual([borrowed[failedBand]]);
            expect(released).toHaveBeenCalledWith(failedMaterial);
            expect(textures.made).toHaveLength(failedBand === 0 ? 2 : 1);
            expect(textures.released).toEqual(failedBand === 0 ? [textures.made[0]] : []);
            expect(textureRefill(textures.made.at(-1)!)?.()).toBe(true);
        } finally { app.quit(); }
        expect(textures.released).toEqual(textures.made);
        expect(new Set(dropped).size).toBe(4);
    });

    it('draws in each cell only the blades that stand there, through a mesh of the patch\'s vertices, given back with the cell', async () => {
        ensureBuiltinComponentsRegistered();
        setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
        let next = 100;
        vi.spyOn(Material, 'createInstance').mockImplementation(() => next++);
        vi.spyOn(Material, 'release').mockImplementation(() => {});
        vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
        vi.spyOn(Material, 'get').mockImplementation(() => undefined);
        const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
        let mesh = 1;
        const made = new Map<number, MeshData>(), borrowed = new Map<number, { source: number; indices: Uint32Array }>(), dropped: number[] = [];
        app.insertResource(Assets, {
            createMesh: (m: MeshData) => { made.set(mesh, m); return mesh++; },
            borrowMesh: (source: number, indices: Uint32Array) => { borrowed.set(mesh, { source, indices: indices.slice() }); return mesh++; },
            releaseBuiltMesh: (h: number) => { dropped.push(h); },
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
            const drawn = cells.map((e) => (app.world.get(e, MeshRenderer) as MeshRendererData).mesh);
            // Every cell draws a mesh of its own, borrowing one of the two patches.
            expect(new Set(drawn).size).toBe(cells.length);
            for (const h of drawn) {
                const own = borrowed.get(h)!;
                expect(made.has(own.source)).toBe(true);
                const patch = made.get(own.source)!;
                // All of a cell stands on bare flat ground: which blades a grid keeps is the cases above.
                expect(own.indices.length).toBeLessThanOrEqual(patch.indices.length);
                expect(own.indices.length % 3).toBe(0);
            }
            app.world.remove(entity, Foliage);
            await frames(app, 4);
            expect(dropped.sort((a, b) => a - b)).toEqual([...made.keys(), ...borrowed.keys()].sort((a, b) => a - b));
        } finally { app.quit(); }
    });
});
