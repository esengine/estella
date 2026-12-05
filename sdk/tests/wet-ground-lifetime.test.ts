// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it } from 'vitest';
import { App } from '../src/app/app';
import { PostProcess, PostProcessAPI } from '../src/postprocess/PostProcessAPI';
import { wetGroundRemaining, wetGroundSystem } from '../src/postprocess/wetGround';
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
