// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { App } from '../src/app/app';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { Canvas, Sprite, Transform } from '../src/ecs/component';
import { entityIndex } from '../src/types';
import { UINode, UIPositionType } from '../src/ui/core/ui-node';
import { UIMask } from '../src/ui/core/ui-mask';
import { px } from '../src/ui/core/dimension';
import { Text } from '../src/ui/core/text';
import { textFrame } from '../src/ui/text/plugin';
import { Interactable } from '../src/ui/input/interactable';
import { UICameraInfo } from '../src/ui/core/ui-camera-info';
import { ScreenOverlay } from '../src/ui/core/screen-overlay';
import { uiHitAtScreen, uiPickAllAtScreen, uiPickAllWorld } from '../src/ui/util/ui-pick';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

describe.skipIf(!HAS_WASM)('screen domain ownership on real WASM', () => {
    let engine: ESEngineModule;
    const worlds: Array<{ app: App; registry: CppRegistry }> = [];
    beforeAll(async () => { engine = await loadWasmModule(); });
    afterEach(() => {
        for (const { app, registry } of worlds.splice(0)) {
            for (const entity of app.world.getAllEntities()) app.world.despawn(entity);
            app.world.disconnectCpp();
            registry.delete();
        }
    });
    const make = (screen: boolean) => {
        setDefaultContext(new AppContext());
        const registry = new engine.Registry(), app = App.new();
        app.connectCpp(registry, engine);
        worlds.push({ app, registry });
        const entity = app.world.spawn();
        app.world.insert(entity, Transform);
        app.world.insert(entity, UINode);
        if (screen) app.world.insert(entity, Canvas);
        return { app, registry, entity };
    };
    it('lays glyphs in the owning label’s resolved box after both Canvases have run', () => {
        const label = (w: number, h: number) => {
            const { app, registry, entity: canvas } = make(true);
            const world = app.world, entity = world.spawn();
            world.insert(entity, Transform);
            world.insert(entity, UINode, { width: px(w), height: px(h) });
            world.insert(entity, Text, { content: 'Label' });
            world.setParent(entity, canvas);
            engine.uiLayout_update(registry, -200, -100, 200, 100, true);
            return { entity, measure: () => textFrame(world, entity, world.get(entity, Text)) };
        };
        const hud = label(120, 32), preview = label(75, 18);
        expect(hud.entity).toBe(preview.entity);
        expect(hud.measure()).toMatchObject({ w: 120, h: 32, ui: true });
        expect(preview.measure()).toMatchObject({ w: 75, h: 18, ui: true });
    });
    it('does not borrow a screen-domain entry from another registry with the same entity ID', () => {
        const first = make(true);
        engine.uiLayout_update(first.registry, -50, -50, 50, 50, true);
        expect(engine.ui_isScreenDomain!(first.registry, first.entity)).toBe(true);
        const second = make(false);
        expect(second.entity).toBe(first.entity);
        expect(engine.ui_isScreenDomain!(second.registry, second.entity)).toBe(false);
        expect(engine.ui_isScreenDomain!(first.registry, first.entity)).toBe(true);
        engine.uiLayout_update(second.registry, -50, -50, 50, 50, true);
        expect(engine.ui_isScreenDomain!(second.registry, second.entity)).toBe(false);
        expect(engine.ui_isScreenDomain!(first.registry, first.entity)).toBe(true);
        expect(engine.uiHitTest_pick!(first.registry, 0, 0)).toBe(first.entity);
        expect(engine.uiLayout_update(first.registry, -50, -50, 50, 50, false)).toBe(false);
    });
    it('does not classify a despawned entity using the previous layout entry', () => {
        const { app, registry, entity } = make(true);
        engine.uiLayout_update(registry, -50, -50, 50, 50, true);
        expect(engine.ui_isScreenDomain!(registry, entity)).toBe(true);
        app.world.despawn(entity);
        expect(engine.ui_isScreenDomain!(registry, entity)).toBe(false);
    });
    it('uses only the drawn domain when the camera and HUD viewports do not overlap', () => {
        const { app, registry, entity: hud } = make(true);
        const world = app.world;
        world.insert(hud, Interactable);
        const sprite = world.spawn();
        world.insert(sprite, Transform);
        world.insert(sprite, Sprite, { size: { x: 20, y: 20 } });
        world.insert(sprite, Interactable);
        engine.uiLayout_update(registry, -50, -50, 50, 50, true);
        engine.transform_update(registry);

        const projection = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1,0, 0,0,0,1]);
        const camera = { ...UICameraInfo._default, valid: true, viewProjection: projection, vpW: 100, vpH: 100 };
        const overlay = { ...ScreenOverlay._default, active: true, projection, vpX: 100, vpW: 100, vpH: 100 };
        expect(uiHitAtScreen(world, camera, overlay, 50, 50)).toBe(sprite);
        expect(uiHitAtScreen(world, camera, overlay, 100, 50)).toBe(hud);
        expect(uiHitAtScreen(world, camera, overlay, 150, 50)).toBe(hud);
        expect(uiHitAtScreen(world, camera, overlay, 200, 50)).toBeNull();
    });

    it('selects UI at its own perspective depth and discards candidates beyond the far plane', () => {
        const { app, registry, entity: hud } = make(true);
        const world = app.world;
        const panel = (x: number, z: number) => {
            const anchor = world.spawn(), canvas = world.spawn();
            world.insert(anchor, Transform, { position: { x, y: 0, z } });
            world.insert(canvas, Transform);
            world.insert(canvas, Canvas);
            world.insert(canvas, UINode, { width: px(1), height: px(1) });
            world.setParent(canvas, anchor);
            return canvas;
        };
        const visible = panel(2, -4), clipped = panel(9, -18);
        engine.uiLayout_update(registry, -50, -50, 50, 50, true);
        // Center the computed boxes on their world anchors.
        for (const canvas of [visible, clipped]) {
            world.update(canvas, Transform, transform => { transform.position.x = 0; transform.position.y = 0; });
        }
        world.ensureTransformsComposed();

        const projection = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1.25,-1, 0,0,-2.25,0]);
        const overlayProjection = new Float32Array([.02,0,0,0, 0,.02,0,0, 0,0,-1,0, 0,0,0,1]);
        const camera = { ...UICameraInfo._default, valid: true, viewProjection: projection, vpW: 100, vpH: 100 };
        const overlay = { ...ScreenOverlay._default, active: true, projection: overlayProjection, vpW: 100, vpH: 100 };
        expect(world.get(clipped, Transform).worldPosition).toEqual({ x: 9, y: 0, z: -18 });
        expect(uiPickAllWorld(world, 0, 0)).not.toContain(visible);
        expect(uiPickAllWorld(world, 9, 0)).toContain(clipped);
        expect([...uiPickAllAtScreen(world, 75, 50, camera, overlay)]).toEqual([hud, visible]);
        expect([...uiPickAllAtScreen(world, 100, 50, camera, overlay)]).toEqual([]);
        expect(uiHitAtScreen(world, camera, overlay, 75, 50)).toBeNull();
    });
    it('selects and clicks a tilted Canvas child within the drawn perspective quad', () => {
        const { app, registry, entity: canvas } = make(true);
        const world = app.world;
        const anchor = world.spawn(), child = world.spawn();
        world.insert(anchor, Transform, {
            position: { x: 0, y: 0, z: -4 },
            rotation: { x: 0.5, y: 0, z: 0, w: Math.sqrt(3) / 2 },
        });
        world.insert(child, Transform);
        world.insert(child, UINode, {
            position: UIPositionType.Absolute, width: px(4), height: px(4),
            insetLeft: px(2), insetTop: px(2),
        });
        world.insert(child, Interactable);
        world.setParent(canvas, anchor);
        world.setParent(child, canvas);
        engine.uiLayout_update(registry, -4, -4, 4, 4, true);
        world.ensureTransformsComposed();
        const projection = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1.25,-1, 0,0,-2.25,0]);
        const camera = { ...UICameraInfo._default, valid: true, viewProjection: projection, vpW: 100, vpH: 100 };
        const pixelY = (localY: number) => 50 + 25 * localY / (4 - localY * Math.sqrt(3) / 2);
        const picks = (y: number) => [...uiPickAllAtScreen(world, 50, pixelY(y), camera, undefined)];
        const hit = (y: number) => uiHitAtScreen(world, camera, ScreenOverlay._default, 50, pixelY(y));

        expect(picks(1.8)).toEqual([child, canvas]);
        expect(hit(1.8)).toBe(child);
        expect(picks(-2.75)).toEqual([canvas]);
        expect(hit(-2.75)).toBeNull();

        expect(hit(-1.8)).toBe(child);
        // Bring the far plane forward to 5. The center is still inside the
        // frustum, but the point towards the far edge of the quad is clipped.
        projection[10] = -1.5;
        projection[14] = -2.5;
        expect(picks(-1.8)).toEqual([]);
        expect(hit(-1.8)).toBeNull();
        expect(hit(0)).toBe(child);
    });

    it.each(['screen', 'world'] as const)('keeps selection and game hits in sync as a %s mask is added or removed', domain => {
        const screen = domain === 'screen';
        const { app, registry, entity: canvas } = make(true);
        const world = app.world;
        if (!screen) {
            const anchor = world.spawn();
            world.insert(anchor, Transform, { position: { x: 0, y: 0, z: -4 } });
            world.setParent(canvas, anchor);
        }
        const mask = world.spawn(), child = world.spawn();
        for (const entity of [mask, child]) world.insert(entity, Transform);
        world.insert(mask, UINode, {
            position: UIPositionType.Absolute, width: px(2), height: px(2), insetLeft: px(0), insetTop: px(0),
        });
        world.insert(child, UINode, {
            position: UIPositionType.Absolute, width: px(2), height: px(2), insetLeft: px(3), insetTop: px(0),
        });
        world.insert(child, Interactable);
        world.setParent(mask, canvas);
        world.setParent(child, mask);
        engine.uiLayout_update(registry, -5, -5, 5, 5, true);
        world.ensureTransformsComposed();

        const projection = new Float32Array(screen
            ? [.2,0,0,0, 0,.2,0,0, 0,0,-1,0, 0,0,0,1]
            : [.5,0,0,0, 0,.5,0,0, 0,0,-1.25,-1, 0,0,-2.25,0]);
        const camera = { ...UICameraInfo._default, valid: !screen, viewProjection: projection, vpW: 100, vpH: 100 };
        const overlay = { ...ScreenOverlay._default, active: screen, projection, vpW: 100, vpH: 100 };
        const { x, y } = world.get(child, Transform).worldPosition;
        const pxScale = screen ? 10 : 25 / 4;
        const sx = 50 + x * pxScale, sy = 50 + y * pxScale;
        const expectChild = (visible: boolean) => {
            const hits = [...uiPickAllAtScreen(world, sx, sy, camera, overlay)];
            expect(hits).toEqual(visible ? [child, canvas] : [canvas]);
            expect(uiHitAtScreen(world, camera, overlay, sx, sy)).toBe(visible ? child : null);
        };
        expectChild(true);
        world.insert(mask, UIMask);
        expectChild(false);
        world.update(mask, UIMask, data => { data.enabled = false; });
        expectChild(true);
        world.update(mask, UIMask, data => { data.enabled = true; });
        expectChild(false);
        world.remove(mask, UIMask);
        expectChild(true);
    });

    it('refreshes screen membership when only non-layout descendants change', () => {
        const { app, registry, entity: canvas } = make(true);
        const world = app.world;
        const decoration = world.spawn();
        world.insert(decoration, Transform);
        world.setParent(decoration, canvas);
        const layout = (dirty = false) => engine.uiLayout_update(registry, -50, -50, 50, 50, dirty);
        const isScreen = (entity: number) => engine.ui_isScreenDomain!(registry, entity);

        expect(layout(true)).toBe(true);
        expect(isScreen(decoration)).toBe(true);
        world.removeParent(decoration);
        expect(layout()).toBe(false);
        expect(isScreen(decoration)).toBe(false);
        world.setParent(decoration, canvas);
        expect(layout()).toBe(false);
        expect(isScreen(decoration)).toBe(true);

        world.despawn(decoration);
        const replacement = world.spawn();
        world.insert(replacement, Transform);
        expect(entityIndex(replacement)).toBe(entityIndex(decoration));
        expect(isScreen(replacement)).toBe(false);
        expect(layout()).toBe(false);
        expect(isScreen(replacement)).toBe(false);
        world.setParent(replacement, canvas);
        expect(layout()).toBe(false);
        expect(isScreen(replacement)).toBe(true);
        expect(isScreen(decoration)).toBe(false);
    });
    it('retains each world’s hit, pick list and input change cursor across interleaved queries', () => {
        const hud = make(true), preview = make(true);
        for (const view of [hud, preview]) {
            view.app.world.insert(view.entity, Interactable);
            engine.uiLayout_update(view.registry, -50, -50, 50, 50, true);
            engine.transform_update(view.registry);
            expect(engine.uiHitTest_inputsChanged!(view.registry)).toBe(true);
        }
        expect(engine.uiHitTest_inputsChanged!(hud.registry)).toBe(false);
        const none = 0xffffffff;
        engine.uiHitTest_update(hud.registry, 0, 0, 100, 0, 0, -1);
        engine.uiHitTest_update(preview.registry, 500, 500, 100, 0, 0, -1);
        expect(engine.uiHitTest_getHitEntityInWorld!(hud.registry)).toBe(hud.entity);
        expect(engine.uiHitTest_getHitEntityInWorld!(preview.registry)).toBe(none);
        expect(engine.uiHitTest_getHitEntity()).toBe(none);

        expect(engine.uiHitTest_pickAll!(hud.registry, 0, 0)).toBe(1);
        expect(engine.uiHitTest_pickAll!(preview.registry, 500, 500)).toBe(0);
        expect(engine.uiHitTest_pickResultInWorld!(hud.registry, 0)).toBe(hud.entity);
        expect(engine.uiHitTest_pickResultInWorld!(preview.registry, 0)).toBe(none);
        expect(engine.uiHitTest_pickResult!(0)).toBe(none);
        hud.app.world.despawn(hud.entity);
        expect(engine.uiHitTest_getHitEntityInWorld!(hud.registry)).toBe(none);
        expect(engine.uiHitTest_pickResultInWorld!(hud.registry, 0)).toBe(none);
    });
});
