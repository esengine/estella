// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets } from '../src/asset/AssetPlugin';
import type { Assets as AssetsApi } from '../src/asset/Assets';
import { MeshRenderer, RuntimeOnly, Transform } from '../src/ecs/component';
import { BlobShadow, blobAlpha, buildBlobMesh, installBlobShadows, setBlobShadowGround } from '../src/render/blobShadow';
import { Material } from '../src/render/material';
import { setRenderOriginStep } from '../src/render/renderOrigin';
import { renderWorldPosition } from '../src/render/renderWorldPosition';
import { MeshChannel } from '../src/asset/meshFormat';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

function positionOf(mesh: ReturnType<typeof buildBlobMesh>, vertex: number): [number, number, number] {
    const at = mesh.channels.find((c) => c.semantic === MeshChannel.Position)!.offset;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset);
    const base = vertex * mesh.vertexStride + at;
    return [view.getFloat32(base, true), view.getFloat32(base + 4, true), view.getFloat32(base + 8, true)];
}

describe('blob shadow disc', () => {
    it('lies in the ground plane, inside the unit circle, with indices that name its vertices', () => {
        const mesh = buildBlobMesh(0.6);
        expect(mesh.indices.length % 3).toBe(0);
        for (const i of mesh.indices) expect(i).toBeLessThan(mesh.vertexCount);
        for (let v = 0; v < mesh.vertexCount; v++) {
            const [x, y, z] = positionOf(mesh, v);
            expect(y).toBe(0);
            expect(Math.hypot(x, z)).toBeLessThanOrEqual(1 + 1e-6);
        }
    });

    it('winds counter-clockwise seen from above, so a ground-facing cull keeps it', () => {
        const mesh = buildBlobMesh(0.5);
        for (let t = 0; t < mesh.indices.length; t += 3) {
            const [a, b, c] = [positionOf(mesh, mesh.indices[t]!), positionOf(mesh, mesh.indices[t + 1]!), positionOf(mesh, mesh.indices[t + 2]!)];
            // The y of (b - a) x (c - a): positive is facing up.
            const up = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
            expect(up).toBeGreaterThan(-1e-9);
        }
    });

    it('is opaque at the centre and gone at the rim, softer or harder as asked', () => {
        const soft = buildBlobMesh(1);
        const hard = buildBlobMesh(0);
        expect(blobAlpha(soft, 0)).toBe(1);
        expect(blobAlpha(soft, soft.vertexCount - 1)).toBe(0);
        expect(blobAlpha(hard, hard.vertexCount - 1)).toBe(0);
        // Half way out: the soft disc has already faded, the hard one has not begun.
        const half = 1 + 3 * 28;
        expect(blobAlpha(soft, half)).toBeLessThan(blobAlpha(hard, half));
        expect(blobAlpha(hard, half)).toBe(1);
    });

    it('is a component with defaults a scene can start from', () => {
        expect(BlobShadow._name).toBe('BlobShadow');
        expect(BlobShadow._default).toMatchObject({ enabled: true, radius: 50, opacity: 0.5 });
    });
});

it.skipIf(!HAS_WASM)('projects a distant parented owner onto the ground beneath it and drops the shadow with the owner', async () => {
    const core = await loadWasmModule(), app = App.new();
    app.connectCpp(new core.Registry(), core, { ownedRegistry: true });
    const material = vi.spyOn(Material, 'createFromAsset').mockReturnValue(1);
    app.insertResource(Assets, {
        createMesh: () => 1, releaseBuiltMesh: () => {}, load: async () => ({ compile: () => 1 }),
    } as unknown as AssetsApi);
    const dispose = installBlobShadows(app);
    try {
        setRenderOriginStep(16);
        const far = 2 ** 28;
        const { world } = app;
        const root = world.spawn(), owner = world.spawn();
        world.insert(root, Transform, { position: { x: far, y: far, z: far } });
        world.insert(owner, Transform, { position: { x: 8, y: 5, z: -4 } });
        world.setParent(owner, root);
        world.insert(owner, BlobShadow, { fadeHeight: 4, lift: 0.125, radius: 6, shrink: 0, opacity: 0.8 });
        const sample = vi.fn((x: number) => x === far + 8 ? far + 3 : far);
        setBlobShadowGround(app, sample);
        await app.tick(1 / 60);
        await app.tick(1 / 60);
        expect.soft(sample).toHaveBeenLastCalledWith(far + 8, far - 4);
        const [disc] = world.getEntitiesWithComponents([MeshRenderer, RuntimeOnly]);
        expect(disc).toBeDefined();
        world.ensureTransformsComposed();
        expect.soft(renderWorldPosition(world, disc!, world.get(disc!, Transform))).toEqual({ x: far + 8, y: far + 3.125, z: far - 4 });
        expect.soft(world.get(disc!, MeshRenderer).color.a).toBeCloseTo(0.4);
        world.despawn(root);
        expect(world.getEntitiesWithComponents([RuntimeOnly])).toEqual([]);

        setRenderOriginStep(0);
        const near = world.spawn();
        world.insert(near, Transform, { position: { x: 2, y: 1, z: 3 } });
        world.insert(near, BlobShadow, { lift: 0.1 });
        setBlobShadowGround(app, null);
        await app.tick(1 / 60);
        expect(world.getEntitiesWithComponents([RuntimeOnly])).toHaveLength(1);
    } finally {
        setRenderOriginStep(0);
        dispose();
        material.mockRestore();
        app.quit();
    }
});
