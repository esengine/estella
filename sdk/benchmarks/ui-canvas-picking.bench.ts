// SPDX-License-Identifier: Apache-2.0
import { bench, describe } from 'vitest';
import { Canvas, Transform } from '../src/ecs/component';
import { World } from '../src/ecs/world';
import { px } from '../src/ui/core/dimension';
import { UIMask } from '../src/ui/core/ui-mask';
import { UINode, UIPositionType } from '../src/ui/core/ui-node';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from '../tests/helpers/loadWasm';

describe.skipIf(!HAS_WASM)('editor Canvas selection through the core', () => {
    for (const screen of [true, false]) {
        for (const masked of [false, true]) {
            for (const count of [16, 256]) {
                let world: World, registry: CppRegistry, engine: ESEngineModule;
                const pick = () => engine.uiHitTest_pickAllRay!(registry, screen, 0, 0, 0, 0, 0, -1, 10);
                const setup = async () => {
                    engine = await loadWasmModule();
                    world = new World();
                    registry = new engine.Registry();
                    world.connectCpp(registry, engine);
                    const canvas = world.spawn();
                    world.insert(canvas, Transform);
                    world.insert(canvas, Canvas);
                    world.insert(canvas, UINode);
                    if (!screen) {
                        const anchor = world.spawn();
                        world.insert(anchor, Transform, { position: { x: 0, y: 0, z: -4 } });
                        world.setParent(canvas, anchor);
                    }
                    if (masked) world.insert(canvas, UIMask);
                    let parent = canvas;
                    for (let depth = 0; depth < 12; depth++) {
                        const group = world.spawn();
                        world.insert(group, Transform);
                        world.setParent(group, parent);
                        parent = group;
                    }
                    for (let i = 0; i < count; i++) {
                        const layer = world.spawn();
                        world.insert(layer, Transform);
                        world.insert(layer, UINode, {
                            position: UIPositionType.Absolute, width: px(20), height: px(20),
                            insetLeft: px(40), insetTop: px(40),
                        });
                        world.setParent(layer, parent);
                    }
                    engine.uiLayout_update(registry, -50, -50, 50, 50, true);
                    world.ensureTransformsComposed();
                    if (pick() !== count + 1 || engine.uiHitTest_pickResultInWorld!(registry, count) !== canvas) {
                        throw new Error('Canvas selection did not place its overlapping descendants first');
                    }
                };
                const teardown = () => {
                    world.disconnectCpp();
                    registry.delete();
                };
                bench(`${screen ? 'screen' : 'world'}, ${masked ? 'masked' : 'unmasked'}, ${count} layers`,
                    () => { pick(); }, { setup, teardown, time: 800, warmupTime: 200 });
            }
        }
    }
});
