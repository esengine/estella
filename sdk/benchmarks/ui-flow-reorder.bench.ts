// SPDX-License-Identifier: Apache-2.0
import { bench, describe } from 'vitest';
import { App } from '../src/app/app';
import { Canvas, Children, MeshRenderer, Sprite, Transform } from '../src/ecs/component';
import { px } from '../src/ui/core/dimension';
import { moveUINodeToward } from '../src/ui/core/placement';
import { UINode } from '../src/ui/core/ui-node';
import { HAS_WASM, loadWasmModule } from '../tests/helpers/loadWasm';
import type { Entity } from '../src/types';

describe.skipIf(!HAS_WASM)('Play UI reorder and layout', () => {
    for (const count of [16, 4096]) {
        let app: App, root: Entity, row: Entity, layout: () => void;
        const reorder = (y: number) => {
            if (!moveUINodeToward(app.world, row, { x: -190, y }, 'parent')) throw new Error('Row did not move');
            layout();
        };
        bench(`a 16-row Canvas among ${count} unrelated sprites and meshes`, () => {
            reorder(-199);
            reorder(199);
        }, {
            setup: async () => {
                const core = await loadWasmModule(), registry = new core.Registry();
                app = App.new();
                app.connectCpp(registry, core, { ownedRegistry: true });
                const world = app.world;
                root = world.spawn();
                world.insert(root, Transform);
                world.insert(root, Canvas);
                world.insert(root, UINode, { width: px(400), height: px(400) });
                for (let i = 0; i < 16; i++) {
                    const child = world.spawn();
                    world.insert(child, Transform);
                    world.insert(child, UINode, { width: px(20), height: px(20) });
                    world.setParent(child, root);
                    if (i === 0) row = child;
                }
                for (let i = 0; i < count; i++) {
                    const e = world.spawn();
                    world.insert(e, Transform);
                    if (i % 2 === 0) world.insert(e, Sprite);
                    else world.insert(e, MeshRenderer);
                }
                layout = () => {
                    core.uiLayout_update(registry, -200, -200, 200, 200, false);
                    world.ensureTransformsComposed();
                };
                layout();
                reorder(-199);
                if (world.get(root, Children).entities.at(-1) !== row) throw new Error('Row missed the end');
                reorder(199);
                if (world.get(root, Children).entities[0] !== row) throw new Error('Row missed the beginning');
            },
            teardown: () => app.quit({ keepRenderer: true }),
            time: 700, warmupTime: 200,
        });
    }
});
