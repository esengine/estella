// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { Transform } from '../src/ecs/component';
import { AppContext, setDefaultContext } from '../src/ecs/context';
import { setEditorMode, setPlayMode } from '../src/ecs/env';
import { MeshChannel } from '../src/asset/meshFormat';
import { SURFACE_SUN_VISIBILITY_GLSL } from '../src/render/shaderLib';
import { buildSprayDrops, WATER_SPRAY_SHADER } from '../src/water/spray';
import { WATER_SHADER_TEMPLATE } from '../src/water/waterShader';
import { WaterBody, WaterForm, WaterPlugin, WatersRes } from '../src/water/waterPlugin';
import { WaterZone } from '../src/water/zone';
import { createMockModule } from './mocks/wasm';

describe('breaker spray', () => {
    it('uses the water surface shadow query for direct sun', () => {
        expect(WATER_SPRAY_SHADER).toContain(SURFACE_SUN_VISIBILITY_GLSL);
        expect(WATER_SPRAY_SHADER).toContain('sunSurfaceVisibility(P,');
        expect(WATER_SHADER_TEMPLATE.source).toContain(SURFACE_SUN_VISIBILITY_GLSL);
    });

    it('is one quad a drop, each corner carrying the drop\'s number and its own uv', () => {
        const mesh = buildSprayDrops(3);
        expect(mesh.vertexCount).toBe(12);
        expect(mesh.indices).toHaveLength(18);
        const view = new DataView(mesh.vertices.buffer);
        const at = (semantic: number) => mesh.channels.find((c) => c.semantic === semantic)!.offset;
        for (let d = 0; d < 3; d++) {
            const corners = [0, 1, 2, 3].map((k) => {
                const o = (d * 4 + k) * mesh.vertexStride;
                expect(view.getFloat32(o + at(MeshChannel.Position), true)).toBe(d);
                return [view.getFloat32(o + at(MeshChannel.TexCoord0), true), view.getFloat32(o + at(MeshChannel.TexCoord0) + 4, true)];
            });
            expect(corners).toEqual([[0, 0], [1, 0], [1, 1], [0, 1]]);
            expect([...mesh.indices.slice(d * 6, d * 6 + 6)]).toEqual([0, 1, 2, 0, 2, 3].map((i) => d * 4 + i));
        }
    });

    it('waits for a lip as far ahead of its crest as one can be thrown', () => {
        // The shader's early return and the tip it works out later (spray.ts, both languages): the first must never be short of the second.
        expect(WATER_SPRAY_SHADER.split('(min(tallest, 0.09 * length_) + 0.65 * tallest) / length_')).toHaveLength(3);
        const length = 24, start = 1.9199;
        for (let top = 0.1; top <= 12; top += 0.1) for (let over = 0; over <= 1; over += 0.02) {
            const skin = 0.15 * top, r = (top - 0.94 * skin) / 1.94, turn = start - 2.4435 * over;
            const tip = Math.min(1, 0.09 * length / top) * top - (r + skin) * Math.cos(start) + r * Math.cos(turn);
            expect(tip).toBeLessThanOrEqual(Math.min(top, 0.09 * length) + 0.65 * top);
        }
    });

    it('declares every value the plugin passes on from the water', () => {
        const plugin = readFileSync(path.resolve(__dirname, '../src/water/waterPlugin.ts'), 'utf8');
        const set = /const SPRAY_TAKES = new Set\(\[([\s\S]*?)\]\)/.exec(plugin)![1]!;
        const names = [...set.matchAll(/'(u_\w+)'/g)].map((m) => m[1]!);
        expect(names.length).toBeGreaterThan(0);
        for (const name of names) expect(WATER_SPRAY_SHADER).toMatch(new RegExp(`#pragma param ${name} `));
    });

    it('is off unless a zone asks, and a zone that asks runs where nothing draws', async () => {
        expect(WaterZone._default.spray).toBe(0);
        setDefaultContext(new AppContext());
        setEditorMode(false);
        setPlayMode(false);
        const app = App.new(), module = createMockModule();
        app.connectCpp(module.getRegistry(), module);
        app.addPlugin(new WaterPlugin());
        const spawn = () => {
            const entity = app.world.spawn();
            app.world.insert(entity, Transform, { position: { x: 0, y: 0, z: 0 }, worldPosition: { x: 0, y: 0, z: 0 } });
            return entity;
        };
        app.world.insert(spawn(), WaterZone, { ...WaterZone._default, sizeX: 100, sizeZ: 100, resolution: 32, surf: 1, spray: 1 });
        app.world.insert(spawn(), WaterBody, { ...WaterBody._default, form: WaterForm.Lake, sizeX: 60, sizeZ: 60 });
        const errors = vi.spyOn(console, 'error');
        for (let i = 0; i < 40; i++) { app.tick(1 / 60); await new Promise((r) => setTimeout(r, 0)); }
        expect(app.getResource(WatersRes).sample(0, 0, 0)).not.toBeNull();
        expect(errors).not.toHaveBeenCalled();
        errors.mockRestore();
    });
});
