// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Which cameras a post-process volume gives a stack to.
 *
 * A first-person view model is a second camera that clears depth only and draws the held gun over the world's finished
 * image. Given the scene's global stack too, it ran height fog and sky over that whole image with its own cleared depth
 * reading as infinitely far, and the world under the gun was painted out (2026-11-11). And a camera under a
 * player was placed at its LOCAL position, near the origin, for the weight of a local volume.
 */
import { describe, it, expect, vi } from 'vitest';
import { App } from '../src/app/app';
import { Assets, type AssetsData } from '../src/asset/AssetPlugin';
import { DEFAULT_EDITOR_VIEW, EditorView } from '../src/camera/EditorView';
import { EDITOR_VIEW_ENTITY } from '../src/camera/uiLayoutRect';
import { Transform } from '../src/ecs/component';
import { editorViewVolumeSystem, postProcessVolumeSystem, cleanupVolumeSystem, PostProcessVolumeConfigResource, setVolumeTextureResources } from '../src/postprocess/volumeSystem';
import { PostProcess, PostProcessAPI } from '../src/postprocess/PostProcessAPI';
import { postProcessPlugin } from '../src/postprocess/PostProcessPlugin';
import { registerAgxEffectSources } from '../src/postprocess/sources/agx';
import { setUnderwaterResolver, type UnderwaterState } from '../src/postprocess/underwater';
import { registerUnderwaterEffect } from '../src/water/underwater';
import type { Entity, Vec3 } from '../src/types';
import type { ShaderHandle } from '../src/render/material';
import { resetRenderOrigin, setRenderOriginStep } from '../src/render/renderOrigin';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

function volumeApi() {
    const api = new PostProcessAPI();
    // Exercise the real camera bindings without opening a graphics device.
    api.volumeShaders.set('vignette', 0 as ShaderHandle);
    return api;
}

const at = (x: number, y: number, z: number, world?: { x: number; y: number; z: number }) => ({
    position: { x, y, z }, worldPosition: world ?? { x, y, z },
});
const camera = (clearFlags: number) => ({ isActive: true, clearFlags, projectionType: 0 });
const vignette = { type: 'vignette', enabled: true, uniforms: { u_intensity: 0.4, u_softness: 0.5 } };

const run = (api: unknown, volumes: unknown[], cameras: unknown[], world?: App['world']) =>
    (postProcessVolumeSystem as unknown as { _fn: (...a: unknown[]) => void })._fn(api, volumes, cameras, world);

describe('volume texture bindings', () => {
    const eye = 10 as Entity;
    const grade = { type: 'lutGrade', enabled: true, uniforms: {}, textures: { u_lut: 'look.png' } };
    const display = { type: 'displayLut', enabled: true, uniforms: {}, textures: { u_lut: 'look.png' } };
    const volume = [1, { isGlobal: true, priority: 0, weight: 1, effects: [grade, display] }, at(0, 0, 0)];

    function makeApp(handle: () => number) {
        const app = App.new();
        app.insertResource(Assets, { getTexture: (ref: string) => ref === 'look.png' ? { handle: handle() } : undefined } as AssetsData);
        postProcessPlugin.build(app);
        const api = app.getResource(PostProcess);
        api.volumeShaders.set('lutGrade', 0 as ShaderHandle);
        return { app, api, draw: () => run(api, [volume], [[eye, camera(3), at(0, 0, 0)]]) };
    }

    function textures(api: PostProcessAPI, cameraEntity: Entity = eye) {
        const stack = api.getStack(cameraEntity)!;
        return [stack.passes[0]!.textureUniforms.get('u_lut') ?? 0, stack.displayLut.texture];
    }

    it('keeps the scene and display LUTs in the assets of their own game or editor app', () => {
        const editor = makeApp(() => 11);
        const game = makeApp(() => 21);
        editor.app.insertResource(EditorView, { ...DEFAULT_EDITOR_VIEW, active: true });
        const view = editorViewVolumeSystem(editor.app) as unknown as { _fn: (...args: unknown[]) => void };
        game.draw();
        view._fn(editor.api, [volume]);
        expect(textures(game.api)).toEqual([21, 21]);
        expect(textures(editor.api, EDITOR_VIEW_ENTITY as Entity)).toEqual([11, 11]);
    });

    it('rebinds unchanged volume references when a texture arrives, changes or is evicted', () => {
        let handle = 0;
        const { api, draw } = makeApp(() => handle);
        for (handle of [0, 7, 8, 0]) {
            draw();
            expect(textures(api)).toEqual([handle, handle]);
        }
    });

    it('binds a display-only stack when the amount becomes positive and releases it at zero', () => {
        const { api } = makeApp(() => 7);
        for (const amount of [0, 0.5, 0]) {
            const effect = { ...display, uniforms: { u_intensity: amount } };
            run(api, [[1, { isGlobal: true, priority: 0, weight: 1, effects: [effect] }, at(0, 0, 0)]],
                [[eye, camera(3), at(0, 0, 0)]]);
            expect(api.getStack(eye)?.displayLut ?? null).toEqual(amount ? { texture: 7, amount } : null);
        }
    });

    it('uploads and caches the built-in AgX tables through each app’s own texture creator', () => {
        registerAgxEffectSources();
        const first = new PostProcessAPI();
        const second = new PostProcessAPI();
        const firstUpload = vi.fn(() => 11);
        const secondUpload = vi.fn(() => 21);
        setVolumeTextureResources(first, { resolve: () => 0, create: firstUpload });
        setVolumeTextureResources(second, { resolve: () => 0, create: secondUpload });
        for (const [api, handle] of [[first, 11], [second, 21]] as const) {
            api.volumeShaders.set('agx', 0 as ShaderHandle);
            for (const shader of [0, 1]) {
                const effect = { type: 'agx', enabled: true, shader, uniforms: {} };
                run(api, [[1, { isGlobal: true, priority: 0, weight: 1, effects: [effect] }, at(0, 0, 0)]],
                    [[eye, camera(3), at(0, 0, 0)]]);
                expect([...api.getStack(eye)!.passes[0]!.textureUniforms.values()]).toEqual([handle, handle, handle]);
            }
        }
        expect(firstUpload).toHaveBeenCalledTimes(3);
        expect(secondUpload).toHaveBeenCalledTimes(3);
    });
});

describe('which cameras a volume gives a stack to', () => {
    it('gives none to a camera that draws over another camera (clears depth only, or nothing)', () => {
        const api = volumeApi();
        const volume = [1, { isGlobal: true, priority: 0, weight: 1, effects: [vignette] }, at(0, 0, 0)];
        run(api, [volume], [[10, camera(3), at(0, 1, 0)], [11, camera(2), at(0, 1, 0)], [12, camera(0), at(0, 1, 0)]]);
        expect([...api.state.cameraBindings.keys()]).toEqual([10]);
    });

    it('lets go of a stack a camera held before it became an overlay', () => {
        const api = volumeApi();
        const volume = [1, { isGlobal: true, priority: 0, weight: 1, effects: [vignette] }, at(0, 0, 0)];
        run(api, [volume], [[11, camera(3), at(0, 1, 0)]]);
        expect(api.getStack(11 as Entity)).not.toBeNull();
        run(api, [volume], [[11, camera(2), at(0, 1, 0)]]);
        expect(api.getStack(11 as Entity)).toBeNull();
    });

    it('weighs a local volume where a child camera is in the world, not at its local position', () => {
        const api = volumeApi();
        const local = [1, { isGlobal: false, shape: 0, size: { x: 4, y: 4, z: 4 }, blendDistance: 0, priority: 0, weight: 1, effects: [vignette] }, at(50, 0, 0)];
        // An eye 0.7 above its player, the player standing inside the volume at x = 50.
        run(api, [local], [[10, camera(3), at(0, 0.7, 0, { x: 50, y: 0.7, z: 0 })]]);
        expect(api.getStack(10 as Entity)).not.toBeNull();
    });

    it('uses the volume’s recomposed world center for both scene and editor views', () => {
        const app = App.new();
        const api = volumeApi();
        app.insertResource(PostProcessVolumeConfigResource, { enabled: true });
        app.insertResource(EditorView, { ...DEFAULT_EDITOR_VIEW, active: true, x: 50 });
        const transform = at(5, 0, 0);
        const compose = vi.spyOn(app.world, 'ensureTransformsComposed').mockImplementation(() => {
            transform.worldPosition = { x: 50, y: 0, z: 0 };
        });
        const volume = [1, { isGlobal: false, shape: 'box', size: { x: 4, y: 4 }, blendDistance: 0, priority: 0, weight: 1, effects: [vignette] }, transform];
        run(api, [volume], [[10, camera(3), at(50, 0, 200)], [11, camera(3), at(5, 0, 0)]], app.world);
        expect(api.getStack(10 as Entity)).not.toBeNull();
        expect(api.getStack(11 as Entity)).toBeNull();
        transform.worldPosition = { ...transform.position };
        const editor = editorViewVolumeSystem(app) as unknown as { _fn: (...args: unknown[]) => void };
        editor._fn(api, [volume]);
        expect(api.getStack(EDITOR_VIEW_ENTITY as Entity)).not.toBeNull();
        expect(compose).toHaveBeenCalledTimes(2);
        compose.mockRestore();
        cleanupVolumeSystem(api);
    });

    it.skipIf(!HAS_WASM)('keeps the editor look aligned with a parented volume at large coordinates', async () => {
        const module = await loadWasmModule();
        const registry = new module.Registry();
        const app = App.new();
        app.connectCpp(registry, module);
        const api = volumeApi();
        const world = app.world;
        const anchorX = 100_000_000;
        const root = world.spawn('Anchor'), child = world.spawn('Volume');
        world.insert(root, Transform, { position: { x: anchorX, y: 0, z: 0 } });
        world.insert(child, Transform, { position: { x: 1.5, y: 0, z: 0 } });
        world.setParent(child, root);
        const data = { isGlobal: false, shape: 'box', size: { x: 1, y: 2, z: 2 }, blendDistance: 0,
            priority: 0, weight: 1, effects: [vignette] };
        const view = { ...DEFAULT_EDITOR_VIEW, active: true, perspective: false, x: anchorX + 1.5 };
        app.insertResource(PostProcessVolumeConfigResource, { enabled: true });
        app.insertResource(EditorView, view);
        const editor = editorViewVolumeSystem(app) as unknown as { _fn: (...args: unknown[]) => void };
        const viewEntity = EDITOR_VIEW_ENTITY as Entity;

        setRenderOriginStep(2);
        try {
            module.transform_update(registry);
            expect(world.get(child, Transform).worldPosition.x).toBe(anchorX);
            const volumes = [[child, data, world.get(child, Transform)]];
            editor._fn(api, volumes);
            expect(api.getStack(viewEntity)).not.toBeNull();
            view.x = anchorX - 1.5;
            editor._fn(api, volumes);
            expect(api.getStack(viewEntity)).toBeNull();
        } finally {
            resetRenderOrigin();
            cleanupVolumeSystem(api);
            app.quit();
            registry.delete();
        }
    });

    it('uses the editor perspective eye when deciding whether to add underwater fog', () => {
        registerUnderwaterEffect();
        const app = App.new();
        const api = volumeApi();
        api.volumeShaders.set('underwater', 0 as ShaderHandle);
        app.insertResource(PostProcessVolumeConfigResource, { enabled: true });
        const view = { ...DEFAULT_EDITOR_VIEW, active: true, perspective: true, pitch: 0, y: -5 };
        app.insertResource(EditorView, view);
        setUnderwaterResolver(app.world, eye => eye.y >= 0 ? null : ({
            amount: 1, depth: -eye.y, absorption: [0.45, 0.09, 0.05], density: 0.006, scatter: [0.03, 0.2, 0.28],
            plane: [0, 1, 0, 0], band: 0.25, causticStrength: 0, causticScale: 10, causticSpeed: 0,
        }));
        const system = editorViewVolumeSystem(app) as unknown as { _fn: (...args: unknown[]) => void };
        const eye = EDITOR_VIEW_ENTITY as Entity;
        system._fn(api, []);
        expect(api.getStack(eye)).not.toBeNull();
        view.y = 5;
        system._fn(api, []);
        expect(api.getStack(eye)).toBeNull();
        cleanupVolumeSystem(api);
        setUnderwaterResolver(app.world, null);
    });

    it('uses the resolved orthographic editor plane when only the bottom of the view is submerged', () => {
        registerUnderwaterEffect();
        const app = App.new();
        const api = volumeApi();
        api.volumeShaders.set('underwater', 0 as ShaderHandle);
        app.insertResource(PostProcessVolumeConfigResource, { enabled: true });
        app.insertResource(EditorView, { ...DEFAULT_EDITOR_VIEW, active: true, y: 45 });
        const resolve = vi.fn((eye: Vec3, _near: number, halfSpan?: number): UnderwaterState | null => eye.y < (halfSpan ?? 0) ? ({
            amount: 1, depth: 0, absorption: [0.45, 0.09, 0.05],
            density: 0.006, scatter: [0.03, 0.2, 0.28],
            plane: [0, 1, 0, 0], band: 0.25,
            causticStrength: 0, causticScale: 10, causticSpeed: 0,
        }) : null);
        setUnderwaterResolver(app.world, resolve);
        const system = editorViewVolumeSystem(app) as unknown as { _fn: (...args: unknown[]) => void };
        const eye = EDITOR_VIEW_ENTITY as Entity;
        system._fn(api, [], new Map([[eye, 100]]));
        expect(resolve).toHaveBeenCalledWith({ x: 0, y: 45, z: 0 }, 0, 100);
        expect(api.getStack(eye)).not.toBeNull();
        system._fn(api, [], new Map([[eye, 30]]));
        expect(api.getStack(eye)).toBeNull();
        cleanupVolumeSystem(api);
        setUnderwaterResolver(app.world, null);
    });

    it.each(['leave', 'overlay', 'empty chain', 'plugin cleanup'])('preserves a replacement stack on %s', transition => {
        const api = volumeApi(), eye = 11 as Entity;
        const view = [eye, camera(3), at(0, 0, 0)];
        const data = { isGlobal: true, priority: 0, weight: 1, effects: [vignette] };
        const volume = [1, data, at(0, 0, 0)];
        run(api, [volume], [view]);
        const generated = api.getStack(eye)!;
        expect(generated).toBeTruthy();
        const custom = api.createStack();
        api.bind(eye, custom);
        switch (transition) {
            case 'leave': run(api, [], [view]); break;
            case 'overlay': run(api, [volume], [[eye, camera(2), at(0, 0, 0)]]); break;
            case 'empty chain':
                data.effects = [{ ...vignette, type: 'unavailable-effect' }];
                run(api, [volume], [view]);
                break;
            case 'plugin cleanup': cleanupVolumeSystem(api); break;
        }
        expect(api.getStack(eye)).toBe(custom);
        expect(custom.isDestroyed).toBe(false);
        cleanupVolumeSystem(api);
        expect(generated.isDestroyed).toBe(true);
        expect(api.volumeStacks.size).toBe(0);
        expect(api.getStack(eye)).toBe(custom);
    });
});
