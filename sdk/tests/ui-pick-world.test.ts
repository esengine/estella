// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Picking an entity that is NOT in the UI layout tree, via the real raycast.
 *
 * ui-drag-plugin.test.ts sets `hovered` by hand, so it covers the drag logic and
 * not whether such an entity can be hovered at all.
 * Requires pre-built WASM at build/wasm/web/esengine.wasm.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { World } from '../src/ecs/world';
import { App, flushPendingRegistrations } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { Input, InputState } from '../src/input/input';
import { UICameraInfo } from '../src/ui/core/ui-camera-info';
import { ScreenOverlay } from '../src/ui/core/screen-overlay';
import { uiHitAtScreen } from '../src/ui/util/ui-pick';
import { UILayoutGeneration } from '../src/ui/layout/ui-layout-generation';
import { uiInteractionPlugin } from '../src/ui/input/interaction';
import { Transform, Sprite, MeshRenderer } from '../src/ecs/component';
import { pickEntitiesByRay, pickEntityByRay } from '../src/ecs/entityPick';
import { Interactable, UIInteraction } from '../src/ui/input/interactable';
import { ContentRect } from '../src/ui/core/content-rect';
import { entityIndex, type Entity, type Vec3 } from '../src/types';
import type { ESEngineModule, CppRegistry } from '../src/wasm';
import { loadWasmModule, HAS_WASM } from './helpers/loadWasm';

const NO_HIT = 0xffffffff;

describe.skipIf(!HAS_WASM)('world-space picking (WASM integration)', () => {
    let module: ESEngineModule;

    beforeAll(async () => {
        module = await loadWasmModule();
    });

    function createWorld(): { world: World; registry: CppRegistry } {
        const registry = new module.Registry() as unknown as CppRegistry;
        const world = new World();
        world.connectCpp(registry, module);
        return { world, registry };
    }

    function disposeWorld(world: World, registry: CppRegistry): void {
        for (const e of world.getAllEntities()) {
            try { world.despawn(e); } catch { /* already gone */ }
        }
        world.disconnectCpp();
        (registry as unknown as { delete(): void }).delete();
    }

    /** A plain world-space sprite: no UINode, so the layout tree never sees it. */
    function sprite(
        world: World, x: number, y: number,
        opts: { size?: number; layer?: number; raycastTarget?: boolean; scale?: number;
                z?: number } = {},
    ): Entity {
        const e = world.spawn();
        const s = opts.size ?? 100;
        const k = opts.scale ?? 1;
        world.insert(e, Transform, { position: { x, y, z: opts.z ?? 0 }, scale: { x: k, y: k, z: 1 } });
        world.insert(e, Sprite, { size: { x: s, y: s }, layer: opts.layer ?? 0 });
        world.insert(e, Interactable, { raycastTarget: opts.raycastTarget ?? true });
        return e;
    }

    /**
     * A world-space mesh: a quad of inline geometry, which is the only kind a
     * bare registry can hold — a resident .esmesh needs a ResourceManager, and
     * the only difference downstream is where localMin/localMax are read from.
     */
    function mesh(
        world: World, x: number, y: number, z: number,
        opts: { half?: number; layer?: number } = {},
    ): Entity {
        const h = opts.half ?? 50;
        const e = world.spawn();
        world.insert(e, Transform, { position: { x, y, z } });
        world.insert(e, MeshRenderer, { layer: opts.layer ?? 0 });
        world.insert(e, Interactable, { raycastTarget: true });

        const positions = [-h, -h, h, -h, h, h, -h, h];
        const posUv = new Float32Array(positions.length * 2);
        for (let v = 0; v < 4; v++) {
            posUv[v * 4 + 0] = positions[v * 2 + 0];
            posUv[v * 4 + 1] = positions[v * 2 + 1];
        }
        const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
        const posPtr = module._malloc!(posUv.byteLength);
        const idxPtr = module._malloc!(indices.byteLength);
        module.HEAPF32!.set(posUv, posPtr >> 2);
        module.HEAPU32!.set(indices, idxPtr >> 2);
        module.meshRenderer_setGeometry!(
            world.getCppRegistry() as never, e, posPtr, 4, 0, idxPtr, indices.length);
        module._free!(posPtr);
        module._free!(idxPtr);
        return e;
    }

    let frame = 0;
    /** An orthographic pointer: straight down -Z from above everything. */
    function pickAt(registry: CppRegistry, x: number, y: number): number {
        return pickRay(registry, { x, y, z: 1000 }, { x: 0, y: 0, z: -1 });
    }

    function pickRay(registry: CppRegistry, origin: Vec3, dir: Vec3): number {
        // transforms_updated is memoised per frame, so each pick needs its own.
        module.renderer_beginFrame(frame++);
        module.renderer_updateTransforms(registry as never);
        module.uiHitTest_update(registry as never,
                                origin.x, origin.y, origin.z, dir.x, dir.y, dir.z);
        return module.uiHitTest_getHitEntity();
    }

    it.each([2 ** -14, 2 ** -17])('picks the nearer of nearly coplanar world objects separated by %s', separation => {
        const { world, registry } = createWorld();
        try {
            const front = sprite(world, 0, 0, { z: separation });
            const back = mesh(world, 0, 0, 0, { layer: 10 });

            expect(pickAt(registry, 0, 0)).toBe(front);
            expect(pickRay(registry, { x: 0, y: 0, z: -1000 }, { x: 0, y: 0, z: 1 })).toBe(back);
        } finally {
            disposeWorld(world, registry);
        }
    });

    it('editor selection and runtime hit testing see through the same narrow mesh gap', () => {
        const { world, registry } = createWorld();
        try {
            const left = mesh(world, 0, 0, 5, { half: 1 });
            mesh(world, 2 + 2 ** -20, 0, 5, { half: 1 });
            const behind = mesh(world, 1, 0, 0, { half: 1 });

            const gapX = 1 + 2 ** -21;
            const ray = { origin: { x: gapX, y: 0, z: 1000 }, dir: { x: 0, y: 0, z: -1 } };
            expect(pickAt(registry, gapX, 0)).toBe(behind);
            expect(pickEntityByRay(world, ray)).toBe(behind);
            expect(pickEntitiesByRay(world, ray)).toEqual([behind]);

            expect(pickAt(registry, 1, 0)).toBe(left);
            expect(pickEntityByRay(world, { ...ray, origin: { ...ray.origin, x: 1 } })).toBe(left);
        } finally {
            disposeWorld(world, registry);
        }
    });

    it('picking leaves interaction ownership and cached membership to the SDK', () => {
        const { world, registry } = createWorld();
        const e = sprite(world, 0, 0);
        expect(world.getEntitiesWithComponents([UIInteraction])).toEqual([]);
        expect(pickAt(registry, 0, 0)).toBe(e);
        expect(registry.hasUIInteraction(e)).toBe(false);
        expect(world.getEntitiesWithComponents([UIInteraction])).toEqual([]);
        world.insert(e, UIInteraction, { hovered: true });
        expect(world.getEntitiesWithComponents([UIInteraction])).toEqual([e]);
        disposeWorld(world, registry);
    });

    it('hits a sprite that has no UINode', () => {
        const { world, registry } = createWorld();
        const e = sprite(world, 0, 0);

        expect(pickAt(registry, 0, 0)).toBe(e);

        disposeWorld(world, registry);
    });

    it.each(['sprite', 'mesh'] as const)('only picks a world %s inside a valid camera viewport', kind => {
        const { world, registry } = createWorld();
        try {
            const entity = kind === 'sprite' ? sprite(world, 0, 0) : mesh(world, 0, 0, 0);
            module.transform_update(registry);
            const projection = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1,0, 0,0,0,1]);
            const camera = { ...UICameraInfo._default, valid: true, viewProjection: projection, vpW: 100, vpH: 100 };
            const overlay = { ...ScreenOverlay._default, active: true, projection, vpW: 250, vpH: 100 };
            expect(uiHitAtScreen(world, camera, overlay, 50, 50)).toBe(entity);
            expect(uiHitAtScreen(world, { ...camera, vpX: 100 }, overlay, 50, 50)).toBeNull();
            expect(uiHitAtScreen(world, { ...camera, valid: false }, overlay, 50, 50)).toBeNull();
            expect(module.uiHitTest_getHitEntityInWorld!(registry)).toBe(NO_HIT);
            expect(uiHitAtScreen(world, camera, { ...overlay, active: false }, 100, 50)).toBeNull();
            expect(uiHitAtScreen(world, camera, overlay, 50, 50)).toBe(entity);
        } finally { disposeWorld(world, registry); }
    });

    it('misses outside the sprite, so the box is the sprite and not the world', () => {
        const { world, registry } = createWorld();
        sprite(world, 0, 0, { size: 100 });

        // Just inside, then well outside: a pass that always hits would fail here.
        expect(pickAt(registry, 49, 49)).not.toBe(NO_HIT);
        expect(pickAt(registry, 400, 400)).toBe(NO_HIT);

        disposeWorld(world, registry);
    });

    it('the interaction system publishes hover membership and clears it after moving away', async () => {
        setDefaultContext(new AppContext());
        const registry = new module.Registry();
        const app = App.new(); app.connectCpp(registry, module);
        const world = app.world;
        const e = sprite(world, 0, 0);
        const input = new InputState(); input.mouseX = 50; input.mouseY = 50;
        app.insertResource(Input, input);
        const projection = new Float32Array([.02,0,0,0, 0,.02,0,0, 0,0,-.001,0, 0,0,0,1]);
        app.insertResource(UICameraInfo, { ...UICameraInfo._default, viewProjection: projection,
            vpW: 100, vpH: 100, screenW: 100, screenH: 100, valid: true });
        app.insertResource(UILayoutGeneration, { generation: 0 });
        uiInteractionPlugin.build(app); flushPendingRegistrations(app);
        try {
            expect(world.getEntitiesWithComponents([UIInteraction])).toEqual([]);
            world.ensureTransformsComposed();
            await app.tick(1 / 60);
            expect(world.getEntitiesWithComponents([UIInteraction])).toEqual([e]);
            expect(world.get(e, UIInteraction).hovered).toBe(true);
            input.mouseX = 500; await app.tick(1 / 60);
            expect(world.get(e, UIInteraction).hovered).toBe(false);
        } finally {
            uiInteractionPlugin.cleanup(app); disposeWorld(world, registry);
        }
    });

    it('re-picks overlapping sprites and meshes when the stationary pointer sees a different camera ray', async () => {
        setDefaultContext(new AppContext());
        const registry = new module.Registry();
        const app = App.new(); app.connectCpp(registry, module);
        const world = app.world;
        const nearSprite = sprite(world, 0, 0, { z: 10 });
        const farMesh = mesh(world, 0, 0, -10);
        const input = new InputState(); input.mouseX = 50; input.mouseY = 50;
        const projection = new Float32Array([.02,0,0,0, 0,.02,0,0, 0,0,-.001,0, 0,0,0,1]);
        const camera = { ...UICameraInfo._default, viewProjection: projection, vpW: 100, vpH: 100,
            screenW: 100, screenH: 100, valid: true };
        app.insertResource(Input, input);
        app.insertResource(UICameraInfo, camera);
        app.insertResource(UILayoutGeneration, { generation: 0 });
        uiInteractionPlugin.build(app); flushPendingRegistrations(app);
        const raycasts = vi.spyOn(module as Required<typeof module>, 'uiHitTest_updateClippedDomains');
        const hovered = () => [nearSprite, farMesh].filter(entity => world.get(entity, UIInteraction).hovered);
        try {
            world.ensureTransformsComposed();
            for (let i = 0; i < 3; i++) await app.tick(1 / 60);
            expect(hovered()).toEqual([nearSprite]);
            raycasts.mockClear();
            camera.revision++;
            await app.tick(1 / 60);
            expect(raycasts).not.toHaveBeenCalled();

            // Reverse the ray direction without moving its intersection with the Z=0 plane.
            projection[0] = -.02;
            projection[10] = .001;
            camera.revision++;
            await app.tick(1 / 60);
            expect(hovered()).toEqual([farMesh]);
            expect(raycasts).toHaveBeenCalledTimes(1);
        } finally {
            raycasts.mockRestore();
            uiInteractionPlugin.cleanup(app); disposeWorld(world, registry);
        }
    });

    it('honours raycastTarget: false', () => {
        const { world, registry } = createWorld();
        const opaque = sprite(world, 0, 0);

        // Prove the point IS pickable first: asserting only the miss would pass
        // just as well with no world-space pass at all.
        expect(pickAt(registry, 0, 0)).toBe(opaque);

        world.insert(opaque, Interactable, { raycastTarget: false });
        expect(pickAt(registry, 0, 0)).toBe(NO_HIT);

        disposeWorld(world, registry);
    });

    it('takes the higher layer when two overlap', () => {
        const { world, registry } = createWorld();
        sprite(world, 0, 0, { layer: 0 });
        const top = sprite(world, 0, 0, { layer: 5 });

        expect(pickAt(registry, 0, 0)).toBe(top);

        disposeWorld(world, registry);
    });

    it.each([{ slots: 'compact', gap: 0 }, { slots: 'sparse', gap: 768 }])(
        'picks the last authored sibling across sprite, rectangle and mesh passes with $slots slots', ({ gap }) => {
            const { world, registry } = createWorld();
            try {
                const root = world.spawn();
                world.insert(root, Transform);
                const sprites = Array.from({ length: 256 }, (_, i) => {
                    if (i === 128) for (let j = 0; j < gap; ++j) world.spawn();
                    return sprite(world, 0, 0);
                });
                const siblings = sprites.map((_, i) => sprites[(i * 73) % sprites.length]);
                const area = world.spawn();
                world.insert(area, Transform);
                world.insert(area, ContentRect, { size: { x: 100, y: 100 } });
                world.insert(area, Interactable);
                const surface = mesh(world, 0, 0, 0);
                for (const e of [...siblings, area, surface]) world.setParent(e, root);
                expect(pickAt(registry, 0, 0)).toBe(surface);

                world.applyEntityOrder([surface, ...siblings, area]);
                expect(pickAt(registry, 0, 0)).toBe(area);
                world.applyEntityOrder([area, surface, ...siblings]);
                expect(pickAt(registry, 0, 0)).toBe(siblings.at(-1));
                const removed = siblings.at(-1)!;
                world.despawn(removed);
                expect(pickAt(registry, 0, 0)).toBe(siblings.at(-2));

                const recycled = sprite(world, 0, 0);
                expect(entityIndex(recycled)).toBe(entityIndex(removed));
                expect(recycled).not.toBe(removed);
                world.setParent(recycled, root);
                expect(pickAt(registry, 0, 0)).toBe(recycled);
                world.applyEntityOrder([recycled, area, surface, ...siblings.slice(0, -1)]);
                expect(pickAt(registry, 0, 0)).toBe(siblings.at(-2));
            } finally {
                disposeWorld(world, registry);
            }
        });

    it('orders whole subtrees by their roots and a child after its pickable ancestor', () => {
        const { world, registry } = createWorld();
        try {
            const freed = world.spawn();
            const otherRoot = sprite(world, 0, 0);
            world.despawn(freed);
            const root = sprite(world, 0, 0);
            expect(root >>> 0).toBeGreaterThan(otherRoot >>> 0);

            const branch = sprite(world, 0, 0);
            const leaf = sprite(world, 0, 0);
            const later = mesh(world, 0, 0, 0);
            const otherLeaf = mesh(world, 0, 0, 0);
            world.setParent(otherLeaf, otherRoot);
            world.setParent(leaf, branch);
            world.setParent(branch, root);
            world.setParent(later, root);
            expect(pickAt(registry, 0, 0)).toBe(later);

            world.setParent(later, otherRoot);
            expect(pickAt(registry, 0, 0)).toBe(leaf);
            world.despawn(leaf);
            expect(pickAt(registry, 0, 0)).toBe(branch);
        } finally {
            disposeWorld(world, registry);
        }
    });

    it('scales the box with the transform', () => {
        const { world, registry } = createWorld();
        const e = sprite(world, 0, 0, { size: 100, scale: 3 });

        // 140 is outside the unscaled box (±50) and inside the scaled one (±150).
        expect(pickAt(registry, 140, 0)).toBe(e);

        disposeWorld(world, registry);
    });

    it('hits a MeshRenderer, which no pass reached before', () => {
        const { world, registry } = createWorld();
        const e = mesh(world, 0, 0, 0);

        expect(pickAt(registry, 0, 0)).toBe(e);
        // Outside the quad, so a pass that answers with the only mesh present
        // would pass the line above and fail this one.
        expect(pickAt(registry, 400, 0)).toBe(NO_HIT);

        disposeWorld(world, registry);
    });

    it('takes the NEARER of two meshes stacked in depth', () => {
        const { world, registry } = createWorld();
        const far = mesh(world, 0, 0, -500);
        const near = mesh(world, 0, 0, -100);

        // Both are under the pointer; only depth separates them, and the far one
        // was created first — so an answer that ignored depth would return it.
        expect(pickAt(registry, 0, 0)).toBe(near);
        expect(far).not.toBe(near);

        // Cast the other way and the ranking has to invert.
        expect(pickRay(registry, { x: 0, y: 0, z: -1000 }, { x: 0, y: 0, z: 1 })).toBe(far);

        disposeWorld(world, registry);
    });

    it('follows a perspective ray to where content actually stands', () => {
        const { world, registry } = createWorld();
        // 200 units to the right and 300 back. A pointer from the origin reaches
        // it only if the ray is followed to ITS plane; resolved at z = 0 — which
        // is every answer this pass could give before — it lands at x = 0.
        const e = mesh(world, 200, 0, -300, { half: 40 });

        const len = Math.hypot(200, 0, -300);
        expect(pickRay(registry, { x: 0, y: 0, z: 0 },
                       { x: 200 / len, y: 0, z: -300 / len })).toBe(e);
        // Straight down -Z from the origin misses it, so the hit above is the
        // ray's doing and not a box wide enough to catch anything.
        expect(pickAt(registry, 0, 0)).toBe(NO_HIT);

        disposeWorld(world, registry);
    });

    it.each(['sprite', 'mesh'] as const)('clips perspective picking of a %s at the camera far plane', kind => {
        const { world, registry } = createWorld();
        // Perspective camera with near = 1 and far = 9, looking along -Z.
        const projection = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1.25,-1, 0,0,-2.25,0]);
        const camera = { ...UICameraInfo._default, valid: true, viewProjection: projection, vpW: 100, vpH: 100 };
        const add = (z: number) => kind === 'sprite' ? sprite(world, 0, 0, { z }) : mesh(world, 0, 0, z);
        const pick = () => {
            module.transform_update(registry);
            return uiHitAtScreen(world, camera, ScreenOverlay._default, 50, 50);
        };
        try {
            add(-18);
            add(-0.5);
            expect(pick()).toBeNull();
            const edge = add(-9);
            expect(pick()).toBe(edge);
            const inside = add(-6);
            expect(pick()).toBe(inside);
        } finally { disposeWorld(world, registry); }
    });

    it.each(['sprite', 'mesh'] as const)('hits a shallow-angle %s exactly at the far plane', kind => {
        const { world, registry } = createWorld();
        const slope = 2 ** -36;
        const projection = new Float32Array([-slope, 0, .25, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
        const camera = { ...UICameraInfo._default, valid: true, viewProjection: projection, vpW: 100, vpH: 100 };
        const add = (x: number) => kind === 'sprite'
            ? sprite(world, x, 0, { z: x * slope, size: 1 }) : mesh(world, x, 0, x * slope, { half: 0.5 });
        const pick = () => {
            module.transform_update(registry);
            return uiHitAtScreen(world, camera, ScreenOverlay._default, 50, 50);
        };
        try {
            add(-5);
            add(5);
            expect(pick()).toBeNull();
            const edge = add(4);
            expect(pick()).toBe(edge);
        } finally { disposeWorld(world, registry); }
    });

    it('meets a sprite on the sprite\'s own plane, not on z = 0', () => {
        const { world, registry } = createWorld();
        // Same geometry as the mesh case, so what differs is only which pass
        // answers: a sprite resolves the ray against a plane, a mesh against a box.
        const e = sprite(world, 200, 0, { size: 80, z: -300 });

        const len = Math.hypot(200, 0, -300);
        expect(pickRay(registry, { x: 0, y: 0, z: 0 },
                       { x: 200 / len, y: 0, z: -300 / len })).toBe(e);
        expect(pickAt(registry, 0, 0)).toBe(NO_HIT);

        disposeWorld(world, registry);
    });

    it.each(['sprite', 'content rectangle'] as const)('picks a tilted %s at its intersection depth', kind => {
        const { world, registry } = createWorld();
        try {
            const parent = world.spawn(), surface = world.spawn();
            world.insert(parent, Transform, {
                position: { x: 0, y: 0, z: -4 },
                rotation: { x: 0.5, y: 0, z: 0, w: Math.sqrt(3) / 2 },
            });
            world.insert(surface, Transform);
            world.insert(surface, Interactable);
            if (kind === 'sprite') world.insert(surface, Sprite, { size: { x: 4, y: 4 } });
            else world.insert(surface, ContentRect, { size: { x: 4, y: 4 } });
            world.setParent(surface, parent);
            const behind = mesh(world, 0, 0, -3, { half: 2 });
            const origin = { x: 0, y: 0, z: 0 };
            const ray = (y: number) => {
                const py = y / 2, pz = -4 + y * Math.sqrt(3) / 2;
                const length = Math.hypot(py, pz);
                return { x: 0, y: py / length, z: pz / length };
            };
            expect(pickRay(registry, origin, ray(1.8))).toBe(surface);
            expect(pickRay(registry, origin, ray(-1.8))).toBe(behind);
            world.despawn(behind);
            expect(pickRay(registry, origin, ray(-2.75))).toBe(NO_HIT);
        } finally { disposeWorld(world, registry); }
    });

    it('lets a sprite in front of a mesh win, by depth alone', () => {
        const { world, registry } = createWorld();
        const behind = mesh(world, 0, 0, -200);
        const front = sprite(world, 0, 0, { size: 100 });

        expect(pickAt(registry, 0, 0)).toBe(front);
        // From behind, the mesh is the near one — so the line above is depth
        // deciding and not sprites simply outranking meshes.
        expect(pickRay(registry, { x: 0, y: 0, z: -1000 }, { x: 0, y: 0, z: 1 })).toBe(behind);

        disposeWorld(world, registry);
    });
});
