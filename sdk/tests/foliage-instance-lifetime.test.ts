// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it, vi } from 'vitest';

// The density map is read through this; a test holds the read to keep a field's new generation from being made.
let held: Promise<void> | null = null;
let recipePixel: ((path: string, onRead?: (ref: string) => void) => number | null) | null = null;
vi.mock('../src/terrain/layerArrays', async (original) => {
    const real = await original<typeof import('../src/terrain/layerArrays')>();
    return {
        ...real,
        imagePixelsAt: async (_app: unknown, path: string, onRead?: (ref: string) => void) => {
            if (held) await held;
            const red = recipePixel ? recipePixel(path, onRead) : 255;
            return red === null ? null : { width: 1, height: 1, pixels: new Uint8Array([red, red, red, 255]) };
        },
    };
});

import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { Camera, ProjectionType, Transform, MeshRenderer, getComponent, ensureBuiltinComponentsRegistered, registerComponent } from '../src/ecs/component';
import { Assets } from '../src/asset/AssetPlugin';
import type { MeshData } from '../src/asset/meshFormat';
import { Foliage, FoliagePlugin } from '../src/foliage/foliagePlugin';
import { WorldStreamingSource } from '../src/residency/components';
import { Material } from '../src/render/material';
import { blendWeather, setCurrentWeather, WEATHER_NONE, WEATHER_STORM, WeatherDrive } from '../src/postprocess/weather';
import { resetWorldTo, serializeScene } from '../src/scene/scene';
import { createMockModule } from './mocks/wasm';

const frames = async (app: App, n: number) => { for (let i = 0; i < n; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); } };

function boot() {
    setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
    const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
    let handle = 1;
    app.insertResource(Assets, { createMesh: () => handle++, releaseBuiltMesh: () => {}, onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p } as never);
    app.addPlugin(new FoliagePlugin());
    const source = app.world.spawn();
    app.world.insert(source, Transform); app.world.insert(source, WorldStreamingSource, { ...WorldStreamingSource._default });
    const entity = app.world.spawn(); app.world.insert(entity, Transform);
    // The far version takes over at 50, inside the draw distance: one that takes over past it is never seen and never grown.
    app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 40, sizeZ: 40, cellSize: 20, count: 12, drawDistance: 100, lodDistance: 50,
        castShadows: false, material: 7, densityMap: 'density.png' });
    return { app, entity };
}

afterEach(() => { held = null; recipePixel = null; setCurrentWeather(null); vi.restoreAllMocks(); });

function spies() {
    let next = 100;
    const released = new Set<number>();
    vi.spyOn(Material, 'createInstance').mockImplementation(() => next++);
    vi.spyOn(Material, 'release').mockImplementation((h: number) => { released.add(h); });
    vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
    vi.spyOn(Material, 'get').mockImplementation(() => undefined);
    return released;
}

it('replaces distance bands with one screen LOD per cell when a view turns orthographic', async () => {
    ensureBuiltinComponentsRegistered();
    spies();
    const { app } = boot();
    const eye = app.world.spawn();
    app.world.insert(eye, Transform, {});
    app.world.insert(eye, Camera, { projectionType: ProjectionType.Perspective, isActive: true });
    const lod = getComponent('LODGroup')!;
    try {
        await frames(app, 24);
        expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(8);
        app.world.set(eye, Camera, { ...app.world.get(eye, Camera), projectionType: ProjectionType.Orthographic });
        await frames(app, 24);
        const cells = app.world.getEntitiesWithComponents([MeshRenderer]);
        expect(cells).toHaveLength(4);
        for (const cell of cells) expect(app.world.get(cell, lod)).toMatchObject({ cullSize: 0, lod1: expect.any(Number) });
        app.world.set(eye, Camera, { ...app.world.get(eye, Camera), projectionType: ProjectionType.Perspective });
        await frames(app, 24);
        expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(8);
        expect(app.world.getEntitiesWithComponents([lod])).toHaveLength(0);
    } finally { app.quit(); }
});

it('fills rectangular cells after the field is translated and scaled', async () => {
    const { app, entity } = boot();
    const meshes: MeshData[] = [];
    vi.spyOn(app.getResource(Assets), 'createMesh').mockImplementation((mesh) => meshes.push(mesh));
    app.world.set(entity, Foliage, { ...app.world.get(entity, Foliage),
        sizeX: 12, sizeZ: 4, cellSize: 20, count: 200, material: 0, bladeWidth: 0.01, bladeLean: 0,
        scaleMap: 'scale.png' });
    await frames(app, 16);
    const check = () => {
        const cell = app.world.getEntitiesWithComponents([MeshRenderer])[0]!;
        const mesh = meshes[app.world.get(cell, MeshRenderer).mesh - 1]!;
        expect(mesh.vertexCount).toBe(200 * 7);
        expect(mesh.aabbMax[0]).toBeGreaterThan(5.5);
        expect(mesh.aabbMin[0]).toBeLessThan(-5.5);
        expect(mesh.aabbMax[2]).toBeGreaterThan(1.8);
        expect(mesh.aabbMin[2]).toBeLessThan(-1.8);
        expect(mesh.aabbMax[2]).toBeLessThan(2.02);
        expect(mesh.aabbMin[2]).toBeGreaterThan(-2.02);
        return cell;
    };
    const first = check();

    app.world.set(entity, Transform, { ...app.world.get(entity, Transform),
        worldPosition: { x: 8, y: 0, z: 5 }, worldScale: { x: 2, y: 1, z: 0.5 } });
    await frames(app, 20);
    expect(check()).not.toBe(first);
});

it('regrows standing cells when density and scale recipes read a changed source image', async () => {
    const { app, entity } = boot();
    const assets = app.getResource(Assets);
    let changed!: (path: string) => void;
    vi.spyOn(assets, 'onSourceChanged').mockImplementation(listener => { changed = listener; return () => {}; });
    let updated = false;
    let missing = false;
    recipePixel = (path, onRead) => {
        onRead?.('placement.png');
        if (!updated) return 255;
        return path === 'density.esimage' ? missing ? null : 128 : 64;
    };
    const meshes: MeshData[] = [];
    vi.spyOn(assets, 'createMesh').mockImplementation(mesh => meshes.push(mesh));
    const eye = app.world.spawn();
    app.world.insert(eye, Transform, {});
    app.world.insert(eye, Camera, { projectionType: ProjectionType.Orthographic, isActive: true });
    app.world.set(entity, Foliage, { ...app.world.get(entity, Foliage),
        material: 0, sizeX: 12, sizeZ: 8, cellSize: 20, count: 200, bladeHeight: 1,
        densityMap: 'density.esimage', scaleMap: 'scale.esimage' });
    const visibleMesh = () => {
        const cell = app.world.getEntitiesWithComponents([MeshRenderer])[0]!;
        return meshes[app.world.get(cell, MeshRenderer).mesh - 1]!;
    };
    let finish!: () => void;
    try {
        await frames(app, 20);
        const before = visibleMesh();
        const meshCount = meshes.length;
        held = new Promise<void>(resolve => { finish = resolve; });
        updated = true;
        missing = true;
        changed('placement.png');
        await frames(app, 6);
        expect(visibleMesh()).toBe(before);
        finish();
        held = null;
        await frames(app, 20);
        expect(meshes.length).toBe(meshCount);
        expect(visibleMesh()).toBe(before);

        missing = false;
        changed('placement.png');
        await frames(app, 20);
        const after = visibleMesh();
        expect(after.vertexCount).toBeLessThan(before.vertexCount);
        expect(after.vertexCount).toBeGreaterThan(0);
        expect(after.aabbMax[1]).toBeLessThan(before.aabbMax[1] / 2);
    } finally {
        finish?.();
        app.quit();
    }
});

it('saves the foliage source and regenerates its cells after a scene round trip', async () => {
    const { app, entity } = boot();
    app.world.set(entity, Foliage, { ...app.world.get(entity, Foliage), material: 0 });
    const world = app.world;
    const meshCount = () => world.getEntitiesWithComponents([MeshRenderer]).length;
    await frames(app, 16);
    const cells = meshCount();
    expect(cells).toBeGreaterThan(0);

    const saved = serializeScene(world);
    const source = saved.entities.find(e => e.id === entity)!;
    expect(source.components.find(c => c.type === 'Foliage')?.data.seed).toBe(Foliage._default.seed);
    expect(source.children).toEqual([]);
    expect(saved.entities.flatMap(e => e.components).some(c => c.type === 'MeshRenderer')).toBe(false);

    registerComponent(Foliage._name, Foliage);
    registerComponent(WorldStreamingSource._name, WorldStreamingSource);
    resetWorldTo(world, saved);
    expect(meshCount()).toBe(0);
    await frames(app, 16);
    expect(meshCount()).toBe(cells);
});

describe('a Foliage that changes its material', () => {
    it('scales a legacy shader on the field instance and keeps edits to the authored wind strength', async () => {
        const { app, entity } = boot();
        const parent = Material.create({ shader: 1, uniforms: { u_windStrength: 2 } });
        app.world.set(entity, Foliage, { ...app.world.get(entity, Foliage), material: parent });
        setCurrentWeather(blendWeather(WEATHER_STORM, WEATHER_NONE, 0), WeatherDrive.Wind);
        await frames(app, 16);
        const cell = app.world.getEntitiesWithComponents([MeshRenderer])[0]!;
        const instance = app.world.get(cell, MeshRenderer).material;
        expect(Material.getUniform(parent, 'u_windStrength')).toBe(2);
        expect(Material.getUniform(instance, 'u_windStrength')).toBeCloseTo(6.4);

        Material.setUniform(parent, 'u_windStrength', 4);
        await frames(app, 2);
        expect(Material.getUniform(instance, 'u_windStrength')).toBeCloseTo(12.8);
        setCurrentWeather(null);
        await frames(app, 2);
        expect(Material.getUniform(parent, 'u_windStrength')).toBe(4);
        expect(Material.getUniform(instance, 'u_windStrength')).toBe(4);
        expect(Material.get(instance)?.uniforms.has('u_windStrength')).toBe(false);
    });

    it('inherits, overrides and restores the material maps on the cells already standing', async () => {
        const { app, entity } = boot();
        const parent = Material.create({ shader: 1, uniforms: {
            u_colorMap: Material.tex(10), u_colorMapStrength: 0.7, u_colorMapFrom: 0.3,
            u_colorMapArea: { x: -10, y: -10, z: 20, w: 20 }, u_palette: Material.tex(11), u_paletteOn: 1,
            u_paletteStrength: 0.42,
        } });
        const change = (patch: Partial<typeof Foliage._default>) =>
            app.world.set(entity, Foliage, { ...app.world.get(entity, Foliage), ...patch });
        change({ material: parent });
        await frames(app, 16);
        const cells = app.world.getEntitiesWithComponents([MeshRenderer]);
        expect(cells.length).toBeGreaterThan(0);
        const instance = app.world.get(cells[0]!, MeshRenderer).material;
        const uniform = (name: string) => Material.getUniform(instance, name);
        expect(uniform('u_colorMapStrength')).toBe(0.7);
        expect(uniform('u_paletteOn')).toBe(1);

        change({ colorMap: 20, colorMapStrength: 0.4, colorMapFrom: 0.8, palette: 21 });
        await frames(app, 2);
        expect(uniform('u_colorMap')).toEqual(Material.tex(20));
        expect(uniform('u_colorMapStrength')).toBe(0.4);
        expect(uniform('u_palette')).toEqual(Material.tex(21));
        expect(uniform('u_paletteStrength')).toBe(0.42);
        Material.setUniform(parent, 'u_paletteStrength', 0.25);
        expect(uniform('u_paletteStrength')).toBe(0.25);

        change({ colorMap: 0, palette: 0 });
        await frames(app, 2);
        expect(app.world.getEntitiesWithComponents([MeshRenderer])).toEqual(cells);
        expect(uniform('u_colorMap')).toEqual(Material.tex(10));
        expect(uniform('u_colorMapFrom')).toBe(0.3);
        expect(uniform('u_colorMapArea')).toEqual({ x: -10, y: -10, z: 20, w: 20 });
        expect(uniform('u_palette')).toEqual(Material.tex(11));
        expect(uniform('u_paletteStrength')).toBe(0.25);
        Material.setUniform(parent, 'u_colorMapStrength', 0.9);
        expect(uniform('u_colorMapStrength')).toBe(0.9);

        const next = Material.create({ shader: 1, uniforms: { u_colorMap: Material.tex(30), u_colorMapStrength: 0.2 } });
        change({ colorMap: 20, palette: 21 });
        await frames(app, 2);
        held = new Promise<void>(() => {});
        change({ material: next, densityMap: 'later.png', colorMap: 0, palette: 0 });
        await frames(app, 2);
        const replacement = app.world.get(cells[0]!, MeshRenderer).material;
        expect(replacement).not.toBe(instance);
        expect(Material.getUniform(replacement, 'u_colorMap')).toEqual(Material.tex(30));
        expect(Material.getUniform(replacement, 'u_colorMapStrength')).toBe(0.2);
        expect(Material.getUniform(replacement, 'u_palette')).toBeUndefined();
    });

    it('moves the cells standing to the new material at once, and lets the old instance go', async () => {
        const released = spies();
        const { app, entity } = boot();
        await frames(app, 16);
        const cells = () => app.world.getEntitiesWithComponents([MeshRenderer]);
        expect(cells().length).toBeGreaterThan(0);
        const old = app.world.get(cells()[0]!, MeshRenderer).material;
        expect(old).toBe(100);

        // A new material, and its generation held back: the old cells stand on. They draw with the new instance from the frame the
        // material changed, so none is left on an instance whose material may already be gone.
        held = new Promise<void>(() => {});
        app.world.insert(entity, Foliage, { ...app.world.get(entity, Foliage), material: 8, densityMap: 'density2.png' });
        await frames(app, 2);
        expect(cells().length).toBeGreaterThan(0);
        for (const e of cells()) expect(app.world.get(e, MeshRenderer).material).toBe(101);
        await frames(app, 610);
        expect(released.has(old)).toBe(true);
        for (const e of cells()) expect(released.has(app.world.get(e, MeshRenderer).material)).toBe(false);
    }, 30_000);

    it('keeps the old instance, where the cells cannot move to the new look, until no cell standing draws with it', async () => {
        const released = spies();
        const { app, entity } = boot();
        await frames(app, 16);
        const cells = () => app.world.getEntitiesWithComponents([MeshRenderer]);
        const old = app.world.get(cells()[0]!, MeshRenderer).material;

        // No material: the plants are painted in their own colours, a geometry the old cells do not have. They stand on with the old
        // instance, longer than the 600 frames a retired one waited, and it is not let go under them.
        let let_go!: () => void;
        held = new Promise<void>((r) => { let_go = r; });
        app.world.insert(entity, Foliage, { ...app.world.get(entity, Foliage), material: 0, densityMap: 'density2.png' });
        for (let i = 0; i < 700; i += 50) {
            await frames(app, 50);
            for (const e of cells()) {
                const m = app.world.get(e, MeshRenderer).material;
                expect(released.has(m), `cell ${e} draws with instance ${m}, already released`).toBe(false);
            }
        }
        expect(cells().some((e) => app.world.get(e, MeshRenderer).material === old)).toBe(true);

        // Once the new cells stand, nothing draws with the old instance and it is let go.
        let_go(); held = null;
        await frames(app, 40);
        expect(cells().every((e) => app.world.get(e, MeshRenderer).material !== old)).toBe(true);
        await frames(app, 610);
        expect(released.has(old)).toBe(true);
    }, 30_000);
});

it('grows nothing while its mesh cannot be read, and the plants once it can', async () => {
    // A mesh handle let go while an asset reloaded used to make the field grass, drawn with the plant's material: a square of
    // pale blades where flowers were meant to stand.
    ensureBuiltinComponentsRegistered();
    spies();
    setDefaultContext(new AppContext()); setEditorMode(false); setPlayMode(false);
    const app = App.new(), module = createMockModule(); app.connectCpp(module.getRegistry(), module);
    let handle = 1, readable = false;
    const plant: MeshData = {
        channels: [{ semantic: 0, components: 3, type: 0, offset: 0 }] as never, vertexStride: 12, vertexCount: 3,
        vertices: new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), indices: new Uint32Array([0, 1, 2]),
        aabbMin: [0, 0, 0], aabbMax: [1, 1, 0],
    };
    const readMeshData = vi.fn(async () => (readable ? plant : null));
    app.insertResource(Assets, {
        createMesh: () => handle++, releaseBuiltMesh: () => {}, onSourceChanged: () => () => {}, sourceIdentity: (p: string) => p,
        readMeshData, pathForHandle: (_kind: string, h: number) => (readable && h === 5 ? 'bloom.esmesh' : null),
    } as never);
    app.addPlugin(new FoliagePlugin());
    const source = app.world.spawn();
    app.world.insert(source, Transform); app.world.insert(source, WorldStreamingSource, { ...WorldStreamingSource._default });
    const entity = app.world.spawn(); app.world.insert(entity, Transform);
    app.world.insert(entity, Foliage, { ...Foliage._default, sizeX: 40, sizeZ: 40, cellSize: 20, count: 12, drawDistance: 100,
        castShadows: false, material: 7, mesh: 5, densityMap: 'density.png' });
    try {
        await frames(app, 24);
        expect(readMeshData).toHaveBeenCalled();
        expect(app.world.getEntitiesWithComponents([MeshRenderer])).toHaveLength(0);
        readable = true;
        await frames(app, 60);
        expect(readMeshData.mock.calls.length).toBeGreaterThan(1);
        expect(app.world.getEntitiesWithComponents([MeshRenderer]).length).toBeGreaterThan(0);
    } finally { app.quit(); }
});
