// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import type { App } from '../src/app/app';
import type { Entity } from '../src/types';
import type { InvalidateListener } from '../src/asset/Assets';
import { builtinMeshTemplate } from '../src/asset/builtinMeshes';
import { LandscapeRenderer } from '../src/terrain/landscapeRenderer';
import { connectLandscape, landscapeMesh, landscapePoint } from '../src/terrain/landscapeSpline';
import { Terrain } from '../src/terrain/terrainPlugin';
import type { LandscapeSpline } from '../src/terrain/landscapeSpline';

it('keeps the live road while a replacement loads and releases obsolete and removed geometry', async () => {
    const mesh = builtinMeshTemplate('builtin:cube')!.build(),
        renderer = new LandscapeRenderer();
    const live = new Map<number, unknown>(),
        released: string[] = [];
    let next = 1,
        finish: (() => void) | undefined;
    let sourceChanged!: (path: string) => void;
    let invalidated!: InvalidateListener;
    let recovered = false;
    let materialHandle = 20;
    let addingMaterial: Promise<void> | undefined;
    let missingType: string | undefined;
    const assets = {
        acquireTyped: vi.fn(async (type: string, ref: string) => {
            if (type === missingType || (ref === './missing' && !recovered)) throw new Error('Not found');
            const handle = type === 'material' ? materialHandle : 1;
            if (type === 'material' && addingMaterial) await addingMaterial;
            if (ref === 'slow' && !recovered)
                await new Promise<void>((resolve) => {
                    finish = resolve;
                });
            return { value: { handle }, release: () => released.push(ref) };
        }),
        sourceIdentity: (ref: string) => ref.replace(/^\.\//, ''),
        onSourceChanged: (listener: typeof sourceChanged) => {
            sourceChanged = listener;
            return vi.fn();
        },
        onInvalidate: (listener: InvalidateListener) => {
            invalidated = listener;
            return vi.fn();
        },
        readMeshData: async () => mesh,
        createMesh: vi.fn(() => ++next),
        releaseBuiltMesh: vi.fn(),
    };
    const app = {
        getResource: () => assets,
        world: {
            spawn: () => ++next,
            insert: (e: number, _component: unknown, data: unknown) => live.set(e, data),
            setParent: vi.fn(),
            get: (e: number) => live.get(e),
            set: (e: number, _component: unknown, data: unknown) => live.set(e, data),
            valid: (e: number) => live.has(e),
            despawn: (e: number) => live.delete(e),
        },
    } as unknown as App;
    const a = landscapePoint(1, { x: 0, y: 0, z: 0 }, 2),
        b = landscapePoint(2, { x: 8, y: 0, z: 0 }, 2);
    const g: LandscapeSpline = { points: [a, b], segments: [] },
        s = connectLandscape(g, a, b)!;
    const entry = { ...landscapeMesh(), mesh: 'first' };
    s.meshes = [entry];
    s.drawDistance = 3;
    const drawRoot = 100 as Entity;
    const update = (position: [number, number, number], orthoHalfHeight?: number) =>
        renderer.update(app, 0 as Entity, drawRoot, g, { position, orthoHalfHeight }, null, { x: 0, y: 0, z: 0 }, 0, 1);
    await vi.waitFor(() => {
        update([0, 0, 0]);
        expect(live.size).toBeGreaterThan(1);
    });
    expect(app.world.setParent).toHaveBeenCalledWith(expect.any(Number), drawRoot);
    update([100, 0, 0]);
    expect([...live.values()].every((r) => (r as { enabled: boolean }).enabled === false)).toBe(true);
    update([0, 100, 0], 1);
    expect([...live.values()].every((r) => (r as { enabled: boolean }).enabled)).toBe(true);
    update([0, 100, 0], 4);
    expect([...live.values()].every((r) => !(r as { enabled: boolean }).enabled)).toBe(true);
    const previous = [...live.keys()];
    entry.mesh = 'slow';
    update([0, 0, 0]);
    expect([...live.keys()]).toEqual(previous);
    entry.mesh = 'final';
    update([0, 0, 0]);
    finish!();
    await vi.waitFor(() => {
        update([0, 0, 0]);
        expect(released).toContain('first');
        expect(released).toContain('slow');
    });
    expect([...live.keys()].every((e) => !previous.includes(e))).toBe(true);

    s.meshes = [];
    a.mesh = './missing';
    a.material = './road.esmaterial';
    await vi.waitFor(() => {
        update([0, 0, 0]);
        expect(live.size).toBe(0);
    });
    recovered = true;
    sourceChanged('missing');
    const hasMaterial = (handle: number) => {
        update([0, 0, 0]);
        expect(live.size).toBeGreaterThan(0);
        expect([...live.values()].every((r) => (r as { material: number }).material === handle)).toBe(true);
    };
    await vi.waitFor(() => hasMaterial(20));
    const recoveredEntities = [...live.keys()];
    sourceChanged('unrelated.png');
    update([0, 0, 0]);
    expect([...live.keys()]).toEqual(recoveredEntities);
    expect(assets.acquireTyped.mock.calls.filter(([, ref]) => ref === './missing')).toHaveLength(2);

    // A texture change reports the affected material through the graph, even
    // when the road never names the texture itself.
    materialHandle = 21;
    sourceChanged('road-albedo.png');
    invalidated({ ref: 'road.esmaterial', type: 'material' });
    await vi.waitFor(() => hasMaterial(21));

    let releaseMaterial!: () => void;
    addingMaterial = new Promise<void>((resolve) => { releaseMaterial = resolve; });
    materialHandle = 22;
    sourceChanged('road.esmaterial');
    const lastAcquisition = assets.acquireTyped.mock.calls.length;
    await vi.waitFor(() => {
        hasMaterial(21);
        expect(assets.acquireTyped.mock.calls.slice(lastAcquisition)).toContainEqual(['material', './road.esmaterial']);
    });
    materialHandle = 23;
    sourceChanged('road.esmaterial');
    addingMaterial = undefined;
    const releasedBefore = released.length;
    releaseMaterial();
    await vi.waitFor(() => expect(released.slice(releasedBefore)).toContain('./road.esmaterial'));
    hasMaterial(21);
    await vi.waitFor(() => hasMaterial(23));

    for (const [type, ref] of [['mesh', 'missing'], ['material', 'road.esmaterial']]) {
        const published = [...live.keys()];
        const lastRead = assets.acquireTyped.mock.calls.length;
        const lastRelease = released.length;
        missingType = type;
        sourceChanged(ref);
        update([0, 0, 0]);
        await vi.waitFor(() => expect(released.slice(lastRelease)).toContain(type === 'mesh' ? './road.esmaterial' : './missing'));
        hasMaterial(23);
        expect([...live.keys()]).toEqual(published);
        expect(assets.acquireTyped.mock.calls.length).toBe(lastRead + 2);

        missingType = undefined;
        sourceChanged(ref);
        await vi.waitFor(() => {
            hasMaterial(23);
            expect([...live.keys()].every(entity => !published.includes(entity))).toBe(true);
        });
    }

    renderer.drop(app, 0 as Entity);
    expect(live.size).toBe(0);
    expect(released).toContain('final');
    expect(assets.releaseBuiltMesh).toHaveBeenCalledTimes(assets.createMesh.mock.calls.length);
});

it('discovers point and segment assets for packages along with the terrain textures', () => {
    const p = landscapePoint(1, { x: 0, y: 1, z: 0 }, 3),
        q = landscapePoint(2, { x: 4, y: 0, z: 0 }, 3);
    p.mesh = 'gate.esmesh';
    const graph: LandscapeSpline = { points: [p, q], segments: [] };
    connectLandscape(graph, p, q)!.meshes = [{ ...landscapeMesh(), mesh: 'rail.esmesh', material: 'steel.esmaterial' }];
    expect(Terrain.discoverAssets!({ heightmap: 'h.png', landscapeSpline: graph })).toEqual([
        { type: 'image', path: 'h.png' },
        { type: 'mesh', path: 'gate.esmesh' },
        { type: 'mesh', path: 'rail.esmesh' },
        { type: 'material', path: 'steel.esmaterial' },
    ]);
    expect(Terrain.discoverAssets!({ heightmap: 'old.png' })).toEqual([{ type: 'image', path: 'old.png' }]);
});
