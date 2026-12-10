// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { PostProcess, PostProcessAPI } from '../src/postprocess/PostProcessAPI';
import { WetGround, wetGroundRemaining, wetGroundSystem } from '../src/postprocess/wetGround';
import { RainCover } from '../src/postprocess/rainDrops';
import { Material } from '../src/render/material';
import { Renderer } from '../src/render/renderer';
import { RenderTexture, type RenderTextureHandle } from '../src/render/renderTexture';
import { applyWetGroundToEffects, setWetGround, WET_MAP_TEXTURE } from '../src/postprocess/wetGroundState';
import { SceneManager } from '../src/scene/sceneManagerResource';
import type { SceneManagerState } from '../src/scene/sceneManager';
import { applyWeatherToEffects, blendWeather, WeatherDrive, WEATHER_CLEAR, WEATHER_NONE } from '../src/postprocess/weather';
import type { BlendedEffect } from '../src/postprocess/volumeBlending';

const map = { ref: 'wet:1', x: -5, z: -5, size: 10, metre: 1 };

it('keeps a weather-owned 3D rain pass drying when the preset clears', () => {
    const clear = blendWeather(WEATHER_CLEAR, WEATHER_NONE, 0);
    const resolved = new Map<string, BlendedEffect>();
    applyWeatherToEffects(resolved, clear, WeatherDrive.Rain, true);
    const rain = resolved.get('rain');
    expect(rain?.enabled).toBe(true);
    expect(['u_intensity', 'u_wetness', 'u_puddles', 'u_snowfall'].map(name => rain?.uniforms.get(name))).toEqual([0, 0, 0, 0]);

    const dry = new Map<string, BlendedEffect>();
    applyWeatherToEffects(dry, clear, WeatherDrive.Rain, false);
    expect(dry.has('rain')).toBe(false);

    const flat = new Map<string, BlendedEffect>([['rain2d', { enabled: true, uniforms: new Map(), textures: new Map(), colors: new Map() }]]);
    applyWeatherToEffects(flat, clear, WeatherDrive.Rain, true);
    expect(flat.has('rain')).toBe(false);
    expect(flat.get('rain2d')?.uniforms.has('u_intensity')).toBe(false);

    const disabled = { enabled: false, uniforms: new Map(), textures: new Map(), colors: new Map() };
    const authored = new Map<string, BlendedEffect>([['rain', disabled]]);
    applyWeatherToEffects(authored, clear, WeatherDrive.Rain, true);
    expect(authored.get('rain')).toBe(disabled);
    expect(disabled.enabled).toBe(false);
});

it('keeps puddle history longer than surface wetness and ends it at zero', () => {
    const wet = wetGroundRemaining(1, 0, 5, 5);
    const puddle = wetGroundRemaining(1, 0, 5, 5, true);
    expect(wet).toBeCloseTo(0.6);
    expect(puddle).toBeCloseTo(0.88);
    expect(wetGroundRemaining(wet, 0, 10, 5)).toBe(0);
    expect(wetGroundRemaining(puddle, 0, 40, 5, true)).toBe(0);
    expect(wetGroundRemaining(0, 0.5, 1, 5)).toBe(0.5);
});

it('bakes identical wetness steps for the same elapsed time across frame rates', () => {
    let next = 1;
    vi.spyOn(Material, 'compileShader').mockReturnValue(1);
    vi.spyOn(Material, 'create').mockImplementation(() => next++);
    vi.spyOn(Material, 'setUniform').mockImplementation(() => {});
    vi.spyOn(Material, 'release').mockImplementation(() => {});
    vi.spyOn(Material, 'releaseShader').mockImplementation(() => {});
    vi.spyOn(RenderTexture, 'create').mockImplementation(() => ({ target: next++, texture: next++ } as RenderTextureHandle));
    vi.spyOn(RenderTexture, 'release').mockImplementation(() => {});
    const bake = vi.spyOn(Renderer, 'bakeMaterial').mockReturnValue(1);
    vi.spyOn(Renderer, 'bakeState').mockReturnValue(1);
    const wet = new WetGround(), cover = new RainCover();
    const plan = { x: 0, z: 0, cell: 1, cells: 256 };
    const advance = (dt: number, eyeY = 0) => wet.advance(cover, plan, dt, [0.5, 0, 0, 1], [20, 90, 60, 240], 3, 0.5, eyeY);
    const simulate = (frames: number, dt: number) => {
        wet.restart();
        expect(advance(0)).toBe(0);
        bake.mockClear();
        for (let frame = 0; frame < frames; frame++) advance(dt);
        return bake.mock.calls.filter(call => call[7][3] === 0).map(call => ({ material: call[0], dt: call[7][1] }));
    };
    try {
        const frequent = simulate(12, 1 / 60);
        const slow = simulate(1, 0.2);
        expect(slow.map(pass => pass.dt)).toEqual(frequent.map(pass => pass.dt));
        expect(slow).toHaveLength(4);
        expect(slow[0]?.material).toBe(slow[2]?.material);
        expect(slow[1]?.material).toBe(slow[3]?.material);
        expect(slow[0]?.material).not.toBe(slow[1]?.material);

        bake.mockClear();
        expect(advance(0.1, 6)).toBeCloseTo(0.1);
        const steps = bake.mock.calls.filter(call => call[7][3] === 0);
        // The first draw reads the heights recorded over 0; the next reads the heights already written over 6.
        expect(steps.map(call => call[7])).toEqual([[-6, 0.05, 0, 0], [0, 0.05, 0, 0]]);

        wet.restart();
        const distant = { ...plan, x: 2 ** 29, z: -(2 ** 29) };
        const advanceAt = (window: typeof distant, dt: number) =>
            wet.advance(cover, window, dt, [0.5, 0, 0, 1], [20, 90, 60, 240], 3, 0.5, 0);
        expect(advanceAt(distant, 0)).toBe(0);
        bake.mockClear();
        expect(advanceAt({ ...distant, x: distant.x + 1, z: distant.z - 2 }, 0.1)).toBeCloseTo(0.1);
        const scrolled = bake.mock.calls.filter(call => call[7][3] === 0);
        expect(scrolled.map(call => call[8])).toEqual([[-1, 2, 1, 256], [0, 0, 1, 256]]);
    } finally {
        wet.release();
        cover.dispose();
        vi.restoreAllMocks();
    }
});

function effects() {
    const effect = () => ({ enabled: true, uniforms: new Map<string, number>(), textures: new Map<string, string>() });
    return new Map([['rain', effect()], ['ssr', effect()]]);
}

it('binds rain and reflection to the current app’s wet map only', () => {
    const a = new PostProcessAPI(), b = new PostProcessAPI();
    const resolved = effects();
    setWetGround(a, map);
    applyWetGroundToEffects(a, resolved);
    for (const effect of resolved.values()) {
        expect(effect.uniforms.get('u_wetMapSize')).toBe(10);
        expect(effect.textures.get(WET_MAP_TEXTURE)).toBe(map.ref);
    }
    applyWetGroundToEffects(b, resolved);
    for (const effect of resolved.values()) {
        expect(effect.uniforms.get('u_wetMapSize')).toBe(0);
        expect(effect.textures.has(WET_MAP_TEXTURE)).toBe(false);
    }
});

it('clears the previous scene’s wet map before its first new volume resolve', async () => {
    const app = App.new();
    const api = new PostProcessAPI();
    let scene = {};
    app.insertResource(PostProcess, api);
    app.insertResource(SceneManager, {
        getActive: () => 'station', getScene: () => scene,
    } as unknown as SceneManagerState);
    const wet = wetGroundSystem(app);
    try {
        await wet.begin._fn();
        setWetGround(api, map);
        await wet.begin._fn();
        const resolved = effects();
        applyWetGroundToEffects(api, resolved);
        expect(resolved.get('rain')?.textures.get(WET_MAP_TEXTURE)).toBe(map.ref);

        // Reloading keeps the name but has a new context and new ground.
        scene = {};
        await wet.begin._fn();
        applyWetGroundToEffects(api, resolved);
        expect(resolved.get('rain')?.uniforms.get('u_wetMapSize')).toBe(0);
        expect(resolved.get('ssr')?.textures.has(WET_MAP_TEXTURE)).toBe(false);
    } finally { wet.dispose(); }
});
