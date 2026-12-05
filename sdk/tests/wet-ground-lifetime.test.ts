// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it } from 'vitest';
import { App } from '../src/app/app';
import { PostProcess, PostProcessAPI } from '../src/postprocess/PostProcessAPI';
import { wetGroundSystem } from '../src/postprocess/wetGround';
import { applyWetGroundToEffects, setWetGround, WET_MAP_TEXTURE } from '../src/postprocess/wetGroundState';
import { SceneManager } from '../src/scene/sceneManagerResource';
import type { SceneManagerState } from '../src/scene/sceneManager';

const map = { ref: 'wet:1', x: -5, z: -5, size: 10, metre: 1 };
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
