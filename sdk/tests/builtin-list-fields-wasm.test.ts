// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A builtin's list fields read back as arrays on every read path.
 *
 * Embind hands a `std::vector` field back as a heap object. emsdk 5 makes it
 * iterable, 4.0.10 does not, and neither frees it: `tryGet(Children)` returned
 * one, so the animator threw every frame on the WeChat GLX engine and leaked a
 * vector per joint per frame on every other. Requires build/wasm/web.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { World } from '../src/ecs/world';
import { Children, ensureBuiltinComponentsRegistered, getComponent } from '../src/ecs/component';
import { loadSceneData, serializeScene, SCENE_FORMAT_VERSION } from '../src/scene/scene';
import { INVALID_ENTITY } from '../src/types';
import type { ESEngineModule, CppRegistry } from '../src/wasm';
import { loadWasmModule, HAS_WASM } from './helpers/loadWasm';

describe.skipIf(!HAS_WASM)('builtin list fields', () => {
    let module: ESEngineModule;
    beforeAll(async () => {
        ensureBuiltinComponentsRegistered();
        module = await loadWasmModule();
    });

    it('come back as arrays from get, tryGet and a resolved getter', () => {
        const registry = new module.Registry() as unknown as CppRegistry;
        const world = new World();
        world.connectCpp(registry, module);
        const parent = world.spawn();
        const kids = [world.spawn(), world.spawn()];
        for (const k of kids) world.setParent(k, parent);

        const reads = {
            get: world.get(parent, Children).entities,
            tryGet: world.tryGet(parent, Children)!.entities,
            getter: (world.resolveGetter(Children)!(parent) as { entities: unknown }).entities,
        };
        for (const [path, entities] of Object.entries(reads)) {
            expect(Array.isArray(entities), path).toBe(true);
            expect([...(entities as number[])].sort(), path).toEqual([...kids].sort());
        }
        world.disconnectCpp();
        (registry as unknown as { delete(): void }).delete();
    });

    it('saves joint slots and morph weights in their original order', () => {
        const registry = new module.Registry();
        const world = new World();
        world.connectCpp(registry, module);
        try {
            const mesh = world.spawn();
            const first = world.spawn();
            const second = world.spawn();
            const joints = [second, INVALID_ENTITY, first, second];
            const weights = [0.75, -0.25, 0];
            world.insert(mesh, getComponent('MeshSkin')!, { joints, skinCache: 2 });
            world.insert(mesh, getComponent('MeshMorph')!, { weights });

            const components = serializeScene(world).entities.find(entity => entity.id === mesh)!.components;
            expect(components.find(component => component.type === 'MeshSkin')?.data).toMatchObject({ joints, skinCache: 2 });
            expect(components.find(component => component.type === 'MeshMorph')?.data).toMatchObject({ weights });
        } finally {
            world.disconnectCpp();
            registry.delete();
        }
    });

    it('clears a string joint slot even if it spells an existing runtime handle', () => {
        const registry = new module.Registry();
        const world = new World();
        world.connectCpp(registry, module);
        try {
            const unrelated = world.spawn();
            const joints = [2, String(unrelated), null, true, 2];
            const ids = loadSceneData(world, {
                version: SCENE_FORMAT_VERSION, name: 'Rig', entities: [
                    { id: 1, name: 'Mesh', parent: null, children: [], components: [{ type: 'MeshSkin', data: { joints } }] },
                    { id: 2, name: 'Bone', parent: null, children: [], components: [] },
                ],
            });
            expect(world.get(ids.get(1)!, getComponent('MeshSkin')!).joints).toEqual([
                ids.get(2), INVALID_ENTITY, INVALID_ENTITY, INVALID_ENTITY, ids.get(2),
            ]);
            expect(joints).toEqual([2, String(unrelated), null, true, 2]);
        } finally {
            world.disconnectCpp();
            registry.delete();
        }
    });
});
