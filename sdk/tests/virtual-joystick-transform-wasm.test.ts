// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App, flushPendingRegistrations } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { Canvas, Transform } from '../src/ecs/component';
import { Schedule } from '../src/ecs/system';
import { SystemLabel } from '../src/ecs/systemLabels';
import { Input, InputState, inputEventCallbacks } from '../src/input/input';
import { UINode, UIPositionType } from '../src/ui/core/ui-node';
import { UICameraInfo } from '../src/ui/core/ui-camera-info';
import { ScreenOverlay } from '../src/ui/core/screen-overlay';
import { px } from '../src/ui/core/dimension';
import { UIEventQueue } from '../src/ui/core/events';
import { Interactable } from '../src/ui/input/interactable';
import { createVirtualControlSystem, VirtualJoystick, VirtualJoystickMode } from '../src/ui/behavior/virtual-controls';
import { UIControlPointers, type ControlPointer } from '../src/ui/input/control-pointers';
import { UIInteractionPlugin } from '../src/ui/input/interaction';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import type { Entity } from '../src/types';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

describe.skipIf(!HAS_WASM)('virtual joystick coordinates on real WASM', () => {
    let engine: ESEngineModule, registry: CppRegistry, app: App, input: InputState;
    let controls: ReturnType<typeof createVirtualControlSystem>, grand: Entity, parent: Entity, entity: Entity;
    const pointers = new Map<number, ControlPointer>();
    beforeAll(async () => { engine = await loadWasmModule(); });
    beforeEach(() => {
        setDefaultContext(new AppContext()); registry = new engine.Registry();
        app = App.new(); app.connectCpp(registry, engine); input = new InputState(); pointers.clear();
        grand = app.world.spawn(); parent = app.world.spawn(); entity = app.world.spawn();
        app.world.insert(grand, Transform, { position: { x: 7, y: -3, z: 0 }, scale: { x: 2, y: 1, z: 1 } });
        app.world.insert(parent, Transform, { position: { x: -30, y: 15, z: 0 },
            rotation: { x: 0, y: 0, z: Math.sin(Math.PI / 8), w: Math.cos(Math.PI / 8) } });
        app.world.insert(entity, Transform, { position: { x: 10, y: 20, z: 0 } });
        app.world.setParent(parent, grand); app.world.setParent(entity, parent);
        app.world.insert(entity, UINode); app.world.insert(entity, Interactable);
        app.world.insert(entity, VirtualJoystick, { deadZone: 0, radius: 50 });
        engine.transform_update(registry);
        controls = createVirtualControlSystem(app.world, new UIEventQueue());
    });
    afterEach(() => { controls.dispose(); app.quit({ keepRenderer: true }); registry.delete(); });
    const point = (x: number, y: number, pressed: boolean) => {
        const c = Math.SQRT1_2, worldX = 7 + 2 * (-30 + c * (10 + x) - c * (20 + y));
        const worldY = -3 + 15 + c * (10 + x) + c * (20 + y);
        pointers.set(1, { id: 1, entity, pressedEntity: pressed ? entity : null, down: true, pressed,
            layoutX: worldX, layoutY: worldY, worldX, worldY, screenX: 0, screenY: 0 });
    };
    const tick = () => (controls.system._fn as (...args: unknown[]) => void)(
        input, { pointers }, { delta: 1 / 60 }, UICameraInfo._default, ScreenOverlay._default);
    it.each([[25, 0], [0, 25], [15, 20]])('preserves local direction and strength at (%s, %s) through sheared ancestors', (x, y) => {
        point(x, y, true); tick();
        expect(input.getVirtual('move').x).toBeCloseTo(x / 50, 5);
        expect(input.getVirtual('move').y).toBeCloseTo(y / 50, 5);
    });
    it('keeps a follow joystick origin in the same local coordinate space', () => {
        app.world.update(entity, VirtualJoystick, data => { data.mode = VirtualJoystickMode.Follow; });
        point(10, -5, true); tick(); expect(input.getVirtual('move')).toEqual({ x: 0, y: 0 });
        point(10, 20, false); tick();
        expect(input.getVirtual('move').x).toBeCloseTo(0, 5);
        expect(input.getVirtual('move').y).toBeCloseTo(.5, 5);
    });
    it('releases a capture when its transform collapses and requires a fresh press after restoration', () => {
        point(25, 0, true); tick();
        app.world.update(grand, Transform, data => { data.scale.x = 0; }); engine.transform_update(registry);
        point(25, 0, false); tick(); expect(input.getVirtual('move')).toEqual({ x: 0, y: 0 });
        app.world.update(grand, Transform, data => { data.scale.x = 2; }); engine.transform_update(registry);
        tick(); expect(input.getVirtual('move')).toEqual({ x: 0, y: 0 });
        point(25, 0, true); tick(); expect(input.getVirtual('move').x).toBeCloseTo(.5, 5);
    });

    it.each([
        { space: 'screen', mode: VirtualJoystickMode.Fixed },
        { space: 'screen', mode: VirtualJoystickMode.Follow },
        { space: 'tilted', mode: VirtualJoystickMode.Fixed },
        { space: 'tilted', mode: VirtualJoystickMode.Follow },
    ])('uses drawn $space coordinates and the retained touch press in mode $mode', async ({ space, mode }) => {
        const world = app.world;
        const screen = space === 'screen';
        if (screen) world.removeParent(parent);
        else {
            world.insert(grand, Transform, {
                position: { x: 0, y: 0, z: -5 },
                rotation: { x: 0, y: 0.5, z: 0, w: Math.sqrt(3) / 2 },
                scale: { x: .02, y: .02, z: .02 },
            });
        }
        world.insert(parent, Transform, Transform._default);
        world.insert(parent, Canvas);
        world.insert(parent, UINode, { width: px(120), height: px(120) });
        world.update(entity, UINode, node => {
            node.position = UIPositionType.Absolute;
            node.width = px(100);
            node.height = px(100);
            node.insetLeft = px(10);
            node.insetTop = px(10);
        });
        world.update(entity, VirtualJoystick, data => { data.mode = mode; });
        engine.uiLayout_update(registry, -60, -60, 60, 60, true);
        world.ensureTransformsComposed();

        const projection = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1.25,-1, 0,0,-2.25,0]);
        app.insertResource(Input, input);
        app.insertResource(UICameraInfo, { ...UICameraInfo._default, valid: !screen, viewProjection: projection,
            vpW: 100, vpH: 100, screenW: 100, screenH: 100 });
        const overlay = { ...ScreenOverlay._default, active: screen,
            projection: new Float32Array([.02,0,0,0, 0,.02,0,0, 0,0,-1,0, 0,0,0,1]),
            vpW: 100, vpH: 100, surfaceW: 100, surfaceH: 100 };
        app.insertResource(ScreenOverlay, overlay);
        const interaction = new UIInteractionPlugin();
        interaction.build(app);
        app.addSystemToSchedule(Schedule.PreUpdate, controls.system, { runAfter: [SystemLabel.UIInteraction] });
        flushPendingRegistrations(app);
        const callbacks = inputEventCallbacks(input);
        const pixel = (x: number, y: number): [number, number] => {
            if (screen) return [50 + x, 50 - y];
            const depth = 5 + x * .02 * Math.sqrt(3) / 2;
            return [50 + .5 * x / depth, 50 - y / depth];
        };
        const frame = async () => { await app.tick(1 / 60); input.clearFrameState(); };
        try {
            callbacks.onTouchStart?.(1, ...pixel(-10, -10));
            callbacks.onTouchMove?.(1, ...pixel(15, 10));
            await frame();
            expect(app.getResource(UIControlPointers).pointers.get(1)?.entity).toBe(entity);
            expect(input.getVirtual('move').x).toBeCloseTo(mode === VirtualJoystickMode.Fixed ? .3 : .5, 5);
            expect(input.getVirtual('move').y).toBeCloseTo(mode === VirtualJoystickMode.Fixed ? .2 : .4, 5);

            callbacks.onTouchMove?.(1, ...pixel(5, 15));
            await frame();
            expect(input.getVirtual('move').x).toBeCloseTo(mode === VirtualJoystickMode.Fixed ? .1 : .3, 5);
            expect(input.getVirtual('move').y).toBeCloseTo(mode === VirtualJoystickMode.Fixed ? .3 : .5, 5);

            if (screen) app.getResource(ScreenOverlay).active = false;
            else { projection[10] = -3; projection[14] = -4; }
            await frame();
            expect(input.getVirtual('move')).toEqual({ x: 0, y: 0 });
            if (screen) app.getResource(ScreenOverlay).active = true;
            else { projection[10] = -1.25; projection[14] = -2.25; }
            await frame();
            expect(input.getVirtual('move')).toEqual({ x: 0, y: 0 });
        } finally { interaction.cleanup(app); }
    });
});
