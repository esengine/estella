// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  RuntimeOnly entities are world-only projections a system re-derives
 *        from source data (Tilemap source layers, tile colliders). Scene
 *        serialization must skip them entirely — persisting one would
 *        duplicate it against the next derivation (e.g. the editor's
 *        play-stop world restore would double every Tiled layer).
 */
import { describe, it, expect } from 'vitest';
import { World } from '../src/ecs/world';
import { Transform, RuntimeOnly, Name, Parent, Sprite, MeshRenderer, defineComponent } from '../src/ecs/component';
import { serializeScene, resetWorldTo } from '../src/scene/scene';
import { validateScene } from '../src/scene/validateScene';
import { INVALID_ENTITY } from '../src/types';
import { createMockModule } from './mocks/wasm';

// Builtin components are C++-memory-backed; the mock module gives them a home
// (a bare World stores nothing for them).
function makeWorld(): World {
    const mod = createMockModule();
    const world = new World();
    world.connectCpp(mod.getRegistry(), mod as never);
    return world;
}

describe('serializeScene × RuntimeOnly', () => {
    it('skips tagged entities and their parent/children listings', () => {
        const world = makeWorld();
        const owner = world.spawn('Map');
        world.insert(owner, Transform, { position: { x: 1, y: 2, z: 0 } });

        const derived = world.spawn('TiledLayer_0');
        world.insert(derived, Transform, { position: { x: 0, y: 0, z: 0 } });
        world.insert(derived, RuntimeOnly, {});
        // The JS test backend has no C++ hierarchy; insert the Parent component
        // serializeScene reads (what registry.setParent maintains on wasm).
        world.insert(derived, Parent, { entity: owner });

        const scene = serializeScene(world, 'test');
        const names = scene.entities.map((e) => e.name);
        expect(names).toContain('Map');
        expect(names).not.toContain('TiledLayer_0');

        const ownerData = scene.entities.find((e) => e.name === 'Map')!;
        expect(ownerData.children).toEqual([]);
    });

    it('keeps untagged children intact', () => {
        const world = makeWorld();
        const parent = world.spawn('P');
        world.insert(parent, Transform, { position: { x: 0, y: 0, z: 0 } });
        const child = world.spawn('C');
        world.insert(child, Transform, { position: { x: 0, y: 0, z: 0 } });
        world.insert(child, Parent, { entity: parent });

        const scene = serializeScene(world, 'test');
        const p = scene.entities.find((e) => e.name === 'P')!;
        const c = scene.entities.find((e) => e.name === 'C')!;
        expect(p.children).toContain(c.id);
        expect(c.parent).toBe(p.id);
    });

    it('clears references to omitted or despawned entities while preserving positions and live references', () => {
        const world = makeWorld();
        const references = defineComponent('SnapshotTargets', { target: 0, joints: [] as number[], ordinary: 0 }, {
            entityFields: ['target', 'joints'],
        });
        const sprite = world.spawn('Sprite');
        const mesh = world.spawn('Mesh');
        const preview = world.spawn('Preview');
        const dead = world.spawn('Despawned');
        world.insert(sprite, Sprite, {});
        world.insert(mesh, MeshRenderer, {});
        world.insert(preview, RuntimeOnly, {});
        world.despawn(dead);
        const data = { target: preview, joints: [mesh, preview, INVALID_ENTITY, dead, mesh], ordinary: preview };
        const before = structuredClone(data);
        world.insert(sprite, references, data);

        const scene = serializeScene(world);
        const payload = scene.entities.find(entity => entity.id === sprite)!.components.find(comp => comp.type === 'SnapshotTargets')!;
        expect(payload.data).toEqual({ target: INVALID_ENTITY, joints: [mesh, 0, 0, 0, mesh], ordinary: preview });
        expect(validateScene(scene)).toEqual([]);
        expect(world.get(sprite, references)).toEqual(before);

        const restored = resetWorldTo(world, scene);
        expect(world.get(restored.get(sprite)!, references)).toEqual({
            target: INVALID_ENTITY, joints: [restored.get(mesh), 0, 0, 0, restored.get(mesh)], ordinary: preview,
        });
    });

    it('keeps authored renderers and their children when a runtime-only parent is omitted', () => {
        const world = makeWorld();
        const runtime = world.spawn('Preview group');
        const sprite = world.spawn('Sprite');
        const mesh = world.spawn('Mesh');
        world.insert(runtime, RuntimeOnly, {});
        world.insert(sprite, Sprite, {});
        world.insert(mesh, MeshRenderer, {});
        world.insert(sprite, Parent, { entity: runtime });
        world.insert(mesh, Parent, { entity: sprite });

        const saved = serializeScene(world);
        expect(saved.entities.map(e => [e.name, e.parent, e.children])).toEqual([
            ['Sprite', null, [mesh]],
            ['Mesh', sprite, []],
        ]);
        resetWorldTo(world, saved);
        expect(serializeScene(world).entities.map(e => [e.name, e.components.map(c => c.type)])).toEqual([
            ['Sprite', ['Sprite']],
            ['Mesh', ['MeshRenderer']],
        ]);
    });

    it('RuntimeOnly itself never round-trips as a component', () => {
        const world = makeWorld();
        const e = world.spawn('X');
        world.insert(e, Transform, { position: { x: 0, y: 0, z: 0 } });
        world.insert(e, Name, { value: 'X' });

        const scene = serializeScene(world, 'test');
        for (const ent of scene.entities) {
            expect(ent.components.map((c) => c.type)).not.toContain('RuntimeOnly');
        }
    });
});
