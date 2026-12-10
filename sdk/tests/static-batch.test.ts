// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets, type AssetsData } from '../src/asset/AssetPlugin';
import { MeshRenderer, Transform } from '../src/ecs/component';
import { CompositeBatch, CompositeBatchingRes, CompositeBatchPlugin } from '../src/render/compositeBatchPlugin';
import { qualityProfileOf } from '../src/render/qualityRuntime';
import { resetRenderOrigin, setRenderOriginStep } from '../src/render/renderOrigin';
import { StaticBatch, StaticBatchingRes, StaticBatchPlugin } from '../src/render/staticBatchPlugin';
import type { CppRegistry } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';
import { MeshChannel, MeshChannelType, packChannels, type MeshData } from '../src/asset/meshFormat';
import {
    mergeMeshes, planStaticBatches, worldMatrix, layoutRefusal, staticBatchKey, channelSignature, STATIC_BATCH_DEFAULTS,
} from '../src/render/staticBatch';

const F = MeshChannelType.Float32;
const { channels, vertexStride } = packChannels([
    { semantic: MeshChannel.Position, components: 3, type: F },
    { semantic: MeshChannel.Normal, components: 3, type: F },
    { semantic: MeshChannel.TexCoord0, components: 2, type: F },
]);

/** A single triangle in the XY plane facing +Z. */
function triangle(): MeshData {
    const vertices = new Uint8Array(3 * vertexStride);
    const dv = new DataView(vertices.buffer);
    const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
    corners.forEach((p, i) => {
        const at = i * vertexStride;
        p.forEach((v, k) => dv.setFloat32(at + channels[0]!.offset + k * 4, v, true));
        [0, 0, 1].forEach((v, k) => dv.setFloat32(at + channels[1]!.offset + k * 4, v, true));
        [i === 1 ? 1 : 0, i === 2 ? 1 : 0].forEach((v, k) => dv.setFloat32(at + channels[2]!.offset + k * 4, v, true));
    });
    return { channels, vertexStride, vertexCount: 3, vertices, indices: Uint32Array.of(0, 1, 2), aabbMin: [0, 0, 0], aabbMax: [1, 1, 0] };
}

const IDENT_Q = { x: 0, y: 0, z: 0, w: 1 };
const read = (m: MeshData, vertex: number, channel: number, k: number): number =>
    new DataView(m.vertices.buffer, m.vertices.byteOffset).getFloat32(vertex * m.vertexStride + m.channels[channel]!.offset + k * 4, true);

async function batchFixture(composite: boolean) {
    const module = await loadWasmModule();
    const app = App.new();
    const registry = new module.Registry() as unknown as CppRegistry;
    app.connectCpp(registry, module, { ownedRegistry: true });
    app.addPlugin(composite ? new CompositeBatchPlugin() : new StaticBatchPlugin());
    const inputs = new Map<number, MeshData>();
    const readMeshData = vi.fn(async (handle: number) => inputs.get(handle) ?? null);
    let nextHandle = 42;
    const createMesh = vi.fn((_mesh: MeshData) => nextHandle++);
    const releaseBuiltMesh = vi.fn();
    app.insertResource(Assets, { readMeshData, createMesh, releaseBuiltMesh } as unknown as AssetsData);
    const root = app.world.spawn();
    if (composite) {
        app.world.insert(root, Transform, {});
        app.world.insert(root, CompositeBatch, {});
    }
    const addPart = (mesh: number) => {
        const e = app.world.spawn();
        app.world.insert(e, Transform, {});
        app.world.insert(e, MeshRenderer, { mesh, enabled: true, opaque: true });
        if (composite) app.world.setParent(e, root);
        else app.world.insert(e, StaticBatch, {});
        return e;
    };
    const tick = async (frames: number) => {
        for (let frame = 0; frame < frames; frame++) {
            await app.tick(1 / 60);
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
    };
    return { app, root, inputs, readMeshData, createMesh, releaseBuiltMesh, addPart, tick };
}

describe.skipIf(!HAS_WASM)('runtime batch input', () => {
    it('preserves sub-float offsets when merging and shrinking a static batch far from the origin', async () => {
        const { app, root, inputs, createMesh, addPart, tick } = await batchFixture(false);
        const { world } = app;
        const anchorX = 100_000_128;
        try {
            setRenderOriginStep(128);
            world.insert(root, Transform, { position: { x: anchorX, y: 0, z: 0 } });
            inputs.set(1, triangle());
            const parts = [-2.5, 0.5, 2.5].map(x => {
                const part = addPart(1);
                world.insert(part, Transform, { position: { x, y: 0, z: 0 } });
                world.setParent(part, root);
                return part;
            });
            await tick(5);
            const batches = app.getResource(StaticBatchingRes);
            const holder = batches.report().groups[0]!.entity as typeof root;
            expect(world.get(holder, Transform).position.x).toBe(anchorX);
            const merged = createMesh.mock.calls[0]![0];
            expect([0, 3, 6].map(vertex => read(merged, vertex, 0, 0))).toEqual([-2.5, 0.5, 2.5]);

            world.despawn(parts[0]!);
            await tick(qualityProfileOf(app).batchScanFrames);
            expect(world.get(holder, Transform).position.x).toBe(anchorX);
            const smaller = createMesh.mock.calls[1]![0];
            expect([0, 1, 3, 4].map(vertex => read(smaller, vertex, 0, 0))).toEqual([0.5, 1.5, 2.5, 3.5]);
        } finally {
            resetRenderOrigin();
            app.quit();
        }
    });

    it.each(['static', 'composite'])('keeps invalid geometry out of a %s batch without losing its neighbours', async (kind) => {
        const composite = kind === 'composite';
        const { app, root, inputs, readMeshData, createMesh, addPart, tick } = await batchFixture(composite);
        try {
            inputs.set(1, { ...triangle(), indices: Uint32Array.of(0, 1, 3) });
            inputs.set(2, triangle());
            inputs.set(3, triangle());
            const invalid = addPart(1), goodA = addPart(2), goodB = addPart(3), invalidCopy = addPart(1);
            await tick(5);
            expect(createMesh).toHaveBeenCalledTimes(1);
            expect(Array.from(createMesh.mock.calls[0]![0].indices)).toEqual([0, 1, 2, 3, 4, 5]);
            expect(readMeshData).toHaveBeenCalledTimes(3);
            for (const e of [invalid, invalidCopy]) expect(app.world.get(e, MeshRenderer).enabled).toBe(true);
            for (const e of [goodA, goodB]) expect(app.world.get(e, MeshRenderer).enabled).toBe(false);
            if (composite) {
                const batching = app.getResource(CompositeBatchingRes);
                expect(batching.report(root)).toMatchObject({ chunks: 1, refused: 2 });
                batching.refresh(root);
                await tick(1);
                expect(readMeshData).toHaveBeenCalledTimes(3);
                expect(createMesh).toHaveBeenCalledTimes(1);
            } else {
                expect(app.getResource(StaticBatchingRes).report().refused.get(invalid)).toBe('no-mesh');
            }
        } finally {
            app.quit();
        }
    });

    it('retries unavailable geometry and excludes invalid geometry when a static batch shrinks', async () => {
        const { app, inputs, createMesh, releaseBuiltMesh, addPart, tick } = await batchFixture(false);
        try {
            for (const mesh of [1, 2, 3, 4]) inputs.set(mesh, triangle());
            const bad = addPart(1), goodA = addPart(2), goodB = addPart(3), removed = addPart(4);
            await tick(5);
            expect(createMesh).toHaveBeenCalledTimes(1);

            const interval = qualityProfileOf(app).batchScanFrames;
            app.world.despawn(removed);
            inputs.delete(1);
            await tick(interval);
            expect(createMesh).toHaveBeenCalledTimes(1);
            expect(releaseBuiltMesh).not.toHaveBeenCalled();

            inputs.set(1, { ...triangle(), indices: Uint32Array.of(0, 1, 2, 0) });
            await tick(interval);
            expect(createMesh).toHaveBeenCalledTimes(2);
            expect(Array.from(createMesh.mock.calls[1]![0].indices)).toEqual([0, 1, 2, 3, 4, 5]);
            expect(releaseBuiltMesh).toHaveBeenCalledWith(42);
            expect(app.world.get(bad, MeshRenderer).enabled).toBe(true);
            const report = app.getResource(StaticBatchingRes).report();
            expect(report.refused.get(bad)).toBe('no-mesh');
            expect(report.groups[0]?.parts).toEqual([goodA, goodB]);
        } finally {
            app.quit();
        }
    });

    it('updates shared-parent placements after the parent moves or is reparented', async () => {
        const { app, root, inputs, createMesh, addPart, tick } = await batchFixture(true);
        const { world } = app;
        const batching = app.getResource(CompositeBatchingRes);
        const position = (x: number) => ({ position: { x, y: 0, z: 0 } });
        try {
            inputs.set(1, triangle());
            inputs.set(2, triangle());
            world.insert(root, CompositeBatch, { cellSize: 100 });
            const parent = world.spawn(), group = world.spawn(), destination = world.spawn();
            world.insert(parent, Transform, position(2));
            world.insert(destination, Transform, position(10));
            world.setParent(parent, root);
            world.setParent(group, parent); // Hierarchy nodes without Transform still pass their parents' placement down.
            world.setParent(destination, root);
            for (const mesh of [1, 2]) world.setParent(addPart(mesh), group);

            await tick(5);
            const expectPlacements = (upload: number, x: number) => {
                const mesh = createMesh.mock.calls[upload]![0];
                expect([read(mesh, 0, 0, 0), read(mesh, 3, 0, 0)]).toEqual([x, x]);
            };
            expectPlacements(0, 2);
            const lookup = vi.spyOn(world, 'tryGet');
            world.insert(root, Transform, position(30));
            batching.refresh(root);
            await tick(1);
            const parentReads = lookup.mock.calls.filter(([entity, component]) => entity === parent && component === Transform);
            lookup.mockRestore();
            expect(parentReads).toHaveLength(1);
            expect(createMesh).toHaveBeenCalledTimes(1);

            world.insert(parent, Transform, position(4));
            batching.refresh(root);
            await tick(1);
            expectPlacements(1, 4);

            world.setParent(group, destination);
            batching.refresh(root);
            await tick(1);
            expectPlacements(2, 10);
            expect(createMesh).toHaveBeenCalledTimes(3);
        } finally {
            app.quit();
        }
    });

    it('updates the chunk size of a stationary composite, including returning to auto', async () => {
        const { app, root, inputs, addPart, tick, releaseBuiltMesh } = await batchFixture(true);
        const { world } = app;
        const batching = app.getResource(CompositeBatchingRes);
        const updateSize = (cellSize: number) => world.insert(root, CompositeBatch, { ...world.get(root, CompositeBatch), cellSize });
        try {
            updateSize(32);
            inputs.set(1, triangle());
            const parts = [0, 1, 3, 4].map((x) => {
                const e = addPart(1);
                world.insert(e, Transform, { position: { x, y: 0, z: 0 } });
                return e;
            });
            // Keep the four parts below the instancing threshold.
            world.insert(root, CompositeBatch, { ...world.get(root, CompositeBatch), instanceMin: 5 });
            await tick(5);
            expect(batching.report(root)).toMatchObject({ chunks: 1, parts: 4 });

            updateSize(2.5);
            await tick(qualityProfileOf(app).batchScanFrames);
            expect(batching.report(root)).toMatchObject({ chunks: 2, parts: 4 });
            expect(releaseBuiltMesh).toHaveBeenCalledWith(42);

            updateSize(0);
            batching.refresh(root);
            await tick(1);
            expect(batching.report(root)).toMatchObject({ chunks: 0, parts: 0, alone: 4 });
            expect(releaseBuiltMesh.mock.calls).toEqual([[42], [43], [44]]);
            for (const e of parts) expect(world.get(e, MeshRenderer).enabled).toBe(true);

            const applies = batching.counts.applies;
            batching.refresh(root);
            await tick(1);
            expect(batching.counts.applies).toBe(applies);
        } finally {
            app.quit();
        }
    });

    it('switches stationary repeated meshes between merging and instancing as the threshold changes', async () => {
        const { app, root, inputs, addPart, tick, createMesh, releaseBuiltMesh } = await batchFixture(true);
        const { world } = app;
        const batching = app.getResource(CompositeBatchingRes);
        const updateThreshold = (instanceMin: number) => world.insert(root, CompositeBatch, { ...world.get(root, CompositeBatch), instanceMin });
        try {
            inputs.set(1, triangle());
            for (let i = 0; i < 3; i++) addPart(1);
            await tick(5);
            expect(batching.report(root)).toMatchObject({ sets: 0, chunks: 1, parts: 3 });

            updateThreshold(3);
            batching.refresh(root);
            await tick(1);
            expect(batching.report(root)).toMatchObject({ sets: 1, chunks: 0, parts: 3 });
            expect(batching.counts.placementWrites).toBe(1);
            expect(releaseBuiltMesh).toHaveBeenCalledWith(42);

            updateThreshold(4);
            batching.refresh(root);
            await tick(1);
            expect(batching.report(root)).toMatchObject({ sets: 0, chunks: 1, parts: 3 });
            expect(createMesh).toHaveBeenCalledTimes(2);
        } finally {
            app.quit();
        }
    });
});

describe('mergeMeshes', () => {
    it('concatenates parts in world space and offsets their indices', () => {
        const a = { mesh: triangle(), world: worldMatrix({ x: 10, y: 0, z: 0 }, IDENT_Q, { x: 1, y: 1, z: 1 }) };
        const b = { mesh: triangle(), world: worldMatrix({ x: 0, y: 5, z: 0 }, IDENT_Q, { x: 2, y: 2, z: 2 }) };
        const merged = mergeMeshes([a, b]);
        expect(merged.vertexCount).toBe(6);
        expect(Array.from(merged.indices)).toEqual([0, 1, 2, 3, 4, 5]);
        expect([read(merged, 1, 0, 0), read(merged, 1, 0, 1)]).toEqual([11, 0]);
        expect([read(merged, 4, 0, 0), read(merged, 4, 0, 1)]).toEqual([2, 5]);
        expect(merged.aabbMin).toEqual([0, 0, 0]);
        expect(merged.aabbMax).toEqual([11, 7, 0]);
    });

    it('keeps UVs and leaves the source untouched', () => {
        const source = triangle();
        const before = Uint8Array.from(source.vertices);
        const merged = mergeMeshes([{ mesh: source, world: worldMatrix({ x: 3, y: 3, z: 3 }, IDENT_Q, { x: 1, y: 1, z: 1 }) }]);
        expect(read(merged, 1, 2, 0)).toBe(1);
        expect(Array.from(source.vertices)).toEqual(Array.from(before));
    });

    it('rotates normals with the part and unscales them under a non-uniform scale', () => {
        // 90 degrees about X: +Z becomes -Y.
        const s = Math.SQRT1_2;
        const rotated = mergeMeshes([{ mesh: triangle(), world: worldMatrix({ x: 0, y: 0, z: 0 }, { x: s, y: 0, z: 0, w: s }, { x: 1, y: 1, z: 1 }) }]);
        expect(read(rotated, 0, 1, 1)).toBeCloseTo(-1, 5);
        expect(read(rotated, 0, 1, 2)).toBeCloseTo(0, 5);
        // Stretching X must not tilt a +Z normal.
        const stretched = mergeMeshes([{ mesh: triangle(), world: worldMatrix({ x: 0, y: 0, z: 0 }, IDENT_Q, { x: 8, y: 1, z: 1 }) }]);
        expect(read(stretched, 0, 1, 2)).toBeCloseTo(1, 5);
        expect(read(stretched, 0, 1, 0)).toBeCloseTo(0, 5);
    });

    it('a mirrored part keeps facing the way it did: winding reverses, the normal stays outward', () => {
        const merged = mergeMeshes([{ mesh: triangle(), world: worldMatrix({ x: 0, y: 0, z: 0 }, IDENT_Q, { x: -1, y: 1, z: 1 }) }]);
        expect(Array.from(merged.indices)).toEqual([0, 2, 1]);
        // Mirroring X leaves a +Z normal pointing +Z.
        expect(read(merged, 0, 1, 2)).toBeCloseTo(1, 5);
    });

    it('refuses parts with different layouts rather than guessing', () => {
        const other = packChannels([{ semantic: MeshChannel.Position, components: 3, type: F }]);
        const flat: MeshData = {
            channels: other.channels, vertexStride: other.vertexStride, vertexCount: 1,
            vertices: new Uint8Array(other.vertexStride), indices: Uint32Array.of(0), aabbMin: [0, 0, 0], aabbMax: [0, 0, 0],
        };
        const w = worldMatrix({ x: 0, y: 0, z: 0 }, IDENT_Q, { x: 1, y: 1, z: 1 });
        expect(() => mergeMeshes([{ mesh: triangle(), world: w }, { mesh: flat, world: w }])).toThrow(/different vertex layouts/);
    });
});

describe('layoutRefusal', () => {
    it('accepts a plain float layout and names why it refuses the rest', () => {
        expect(layoutRefusal(triangle())).toBeNull();
        expect(layoutRefusal({ ...triangle(), inverseBindMatrices: new Float32Array(16) })).toBe('skinned');
        expect(layoutRefusal({ ...triangle(), morph: { names: ['a'], hasNormals: false, deltas: new Float32Array(9) } })).toBe('morph');
        const packed = packChannels([
            { semantic: MeshChannel.Position, components: 3, type: F },
            { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.UNorm8 },
        ]);
        expect(layoutRefusal({ ...triangle(), channels: packed.channels, vertexStride: packed.vertexStride })).toBe('layout');
    });
});

describe('planStaticBatches', () => {
    const state = { material: 1, texture: 2, normalMap: 0, color: { r: 1, g: 1, b: 1, a: 1 }, layer: 0, cullBackfaces: true, lit: true, castShadows: true, parallax: { x: 0, y: 0 }, group: '' };
    const layout = channelSignature(channels, vertexStride);
    const key = (over: Partial<typeof state> = {}) => staticBatchKey({ ...state, ...over }, layout);
    const at = (entity: number, x: number, k = key(), vertices = 100) => ({ entity, key: k, center: [x, 0, 0] as const, vertices });

    it('merges what shares a draw state and sits in one cell, and leaves a lone mesh alone', () => {
        const plan = planStaticBatches([at(1, 0), at(2, 100), at(3, 200), at(4, 100, key({ material: 9 }))]);
        expect(plan.batches.map((b) => b.entities)).toEqual([[1, 2, 3]]);
        expect(plan.alone).toEqual([4]);
    });

    it('keeps shadow casters separate from otherwise identical non-casters', () => {
        const plan = planStaticBatches([at(1, 0), at(2, 10), at(3, 20, key({ castShadows: false })), at(4, 30, key({ castShadows: false }))]);
        expect(plan.batches.map(batch => batch.entities).sort((a, b) => a[0]! - b[0]!)).toEqual([[1, 2], [3, 4]]);
    });

    it('preserves the default shadow policy when an older caller omits it', () => {
        const { castShadows: _, ...legacy } = state;
        expect(staticBatchKey(legacy, layout)).toBe(key());
    });

    it('keeps cells apart so culling still works, and caps a batch at the vertex limit', () => {
        const cell = STATIC_BATCH_DEFAULTS.cellSize;
        const far = planStaticBatches([at(1, 0), at(2, 10), at(3, cell * 3), at(4, cell * 3 + 10)]);
        expect(far.batches.map((b) => b.entities)).toEqual([[1, 2], [3, 4]]);
        const capped = planStaticBatches([at(1, 0, key(), 60), at(2, 1, key(), 60), at(3, 2, key(), 60), at(4, 3, key(), 60)], { cellSize: 1000, maxVertices: 130 });
        expect(capped.batches.map((b) => b.entities)).toEqual([[1, 2], [3, 4]]);
    });

    it('is deterministic whatever order candidates arrive in', () => {
        const list = [at(5, 0), at(2, 1), at(9, 2), at(1, 3)];
        expect(planStaticBatches([...list].reverse())).toEqual(planStaticBatches(list));
    });

    it('the author\'s group keeps otherwise identical meshes in separate batches', () => {
        const plan = planStaticBatches([at(1, 0, key({ group: 'a' })), at(2, 1, key({ group: 'a' })), at(3, 2, key({ group: 'b' })), at(4, 3, key({ group: 'b' }))]);
        expect(plan.batches.map((b) => b.entities)).toEqual([[1, 2], [3, 4]]);
    });
});
