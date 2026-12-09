// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { rippleSlotFor, waterRest, splashHeight, WATER_2D_RIPPLE_UNIFORMS, type Water2DData } from '../src/render/water2d';
import { WATER_2D, WATER_2D_RIPPLES } from '../src/render/water2dShader';
import { builtinShaderTemplate } from '../src/render/builtinShaders';

const water: Water2DData = { splashOnEnter: true, splashStrength: 4, maxSplash: 24, enabled: true };

describe('Water 2D ripples', () => {
    it('take an unused slot first, then the one that started longest ago', () => {
        const idle = { x: 0, y: -1000, z: 0, w: 0 };
        expect(rippleSlotFor([{ x: 1, y: 5, z: 2, w: 0 }, idle, idle])).toBe(1);
        expect(rippleSlotFor([{ x: 1, y: 5, z: 2, w: 0 }, { x: 2, y: 3, z: 2, w: 0 }, { x: 3, y: 4, z: 2, w: 0 }])).toBe(1);
    });

    it('are as high as the body was fast, up to the most a body can make', () => {
        expect(splashHeight(water, -200)).toBe(8);
        expect(splashHeight(water, 5000)).toBe(24);
        expect(splashHeight({ ...water, splashStrength: 0 }, 300)).toBe(0);
    });

    it('rest the headroom below the sprite top, across its width, by its pivot and scale', () => {
        const transform = { worldPosition: { x: 100, y: 50, z: 0 }, worldScale: { x: 2, y: 1, z: 1 } } as never;
        const sprite = { size: { x: 200, y: 120 }, pivot: { x: 0.5, y: 0.5 } } as never;
        expect(waterRest(transform, sprite, 16)).toEqual({ y: 50 + 60 - 16, left: -100, right: 300 });
    });
});

describe('the Water 2D template', () => {
    it('declares every ripple slot the component writes, and reads the picture behind it', () => {
        expect(WATER_2D_RIPPLE_UNIFORMS).toHaveLength(WATER_2D_RIPPLES);
        for (const name of WATER_2D_RIPPLE_UNIFORMS) expect(WATER_2D).toContain(`#pragma param ${name} vec4`);
        expect(WATER_2D).toContain('#pragma param u_screenColor texture');
        expect(WATER_2D).toContain('#pragma param u_headroom float');
    });

    it('is a built-in template, its ripples resting until a splash starts one', () => {
        const template = builtinShaderTemplate('water-2d');
        expect(template).toBeDefined();
        expect(template!.defaults.u_ripple0).toEqual({ x: 0, y: -1000, z: 0, w: 0 });
        expect(template!.defaults.u_headroom).toBe(16);
    });
});

describe('Water2D in a running app', () => {
    it('ripples where a body crosses the surface, as high as it was fast, and where a script asks', async () => {
        const { App } = await import('../src/app/app');
        const { installWater2D, Water2D, Water2DSplashes } = await import('../src/render/water2d');
        const { Material } = await import('../src/render/material');
        const { Sprite, Transform, getComponent, ensureBuiltinComponentsRegistered } = await import('../src/ecs/component');
        const { createMockModule } = await import('./mocks/wasm');
        await import('../src/physics/PhysicsComponents');
        ensureBuiltinComponentsRegistered();
        const RigidBody2D = getComponent('RigidBody2D')!;
        const app = App.new();
        const module = createMockModule();
        app.world.connectCpp(module.getRegistry(), module);
        const at = (x: number, y: number) => ({ position: { x, y, z: 0 }, worldPosition: { x, y, z: 0 }, worldScale: { x: 1, y: 1, z: 1 } });
        const release = installWater2D(app);
        try {
            const idle = { x: 0, y: -1000, z: 0, w: 0 };
            const uniforms: Record<string, unknown> = { u_headroom: 16 };
            for (const name of WATER_2D_RIPPLE_UNIFORMS) uniforms[name] = { ...idle };
            const base = Material.create({ shader: 1 as never, uniforms: uniforms as never });
            const pool = app.world.spawn();
            app.world.insert(pool, Transform, at(0, -150));
            app.world.insert(pool, Sprite, { size: { x: 600, y: 300 }, material: base });
            app.world.insert(pool, Water2D, {});
            const rock = app.world.spawn();
            app.world.insert(rock, Transform, at(120, 40));
            app.world.insert(rock, RigidBody2D, {});

            await app.tick(0.1);
            const instance = app.world.get(pool, Sprite).material;
            expect(instance).not.toBe(base);
            expect(Material.getUniform(instance, 'u_ripple0')).toEqual(idle);

            // The surface rests at -150 + 150 - 16 = -16: from 40 to -30 in a tenth of a second is 700 a second, so 24 (the most).
            app.world.insert(rock, Transform, at(120, -30));
            await app.tick(0.1);
            const first = Material.getUniform(instance, 'u_ripple0') as { x: number; z: number };
            expect(first.x).toBe(120);
            expect(first.z).toBe(24);

            app.getResource(Water2DSplashes).splash(pool, -200, 5);
            await app.tick(0.1);
            expect(Material.getUniform(instance, 'u_ripple1')).toMatchObject({ x: -200, z: 5 });
            expect(Material.getUniform(base, 'u_ripple0')).toEqual(idle);
        } finally {
            release();
            app.quit();
        }
    });
});
