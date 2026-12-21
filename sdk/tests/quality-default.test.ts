// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { QualityController, defaultQualityMode, defaultQualityProfile, parseQualityConfig } from '../src/render/quality';
import { MiniGamePlatformAdapter } from '../src/platform/minigame/adapter';
import { browserIsHandheld } from '../src/platform/web';
import { withReducedDynamicGI, withoutFogSunShafts, withTemporalAntialiasing } from '../src/postprocess/volumeSystem';
import type { PostProcessAPI } from '../src/postprocess/PostProcessAPI';

describe('the level a project gets that names none', () => {
    it('is medium on a phone or tablet and nothing managed elsewhere', () => {
        expect(defaultQualityMode(true)).toBe('medium');
        expect(defaultQualityMode(false)).toBe('off');
        expect(new QualityController({ mode: defaultQualityMode(true) }).report().level).toBe('medium');
        expect(new QualityController({ mode: defaultQualityMode(false) }).enabled).toBe(false);
    });

    it('is the level the project set for phones, where it set one', () => {
        expect(defaultQualityMode(true, 'off')).toBe('off');
        expect(defaultQualityMode(true, 'low')).toBe('low');
        expect(defaultQualityMode(false, 'low')).toBe('off');
        expect(parseQualityConfig({ handheldMode: 'high' }).handheldMode).toBe('high');
        expect(parseQualityConfig({ handheldMode: 'ultra' })).not.toHaveProperty('handheldMode');
    });

    it('tells a mini-game phone from the same game in a desktop client', () => {
        const host = (platform: string) => new MiniGamePlatformAdapter({
            id: 'wechat', global: { getSystemInfoSync: () => ({ platform }) },
        } as never);
        expect(['ios', 'android', 'ohos'].map((p) => host(p).isHandheld())).toEqual([true, true, true]);
        expect(['windows', 'mac', 'devtools'].map((p) => host(p).isHandheld())).toEqual([false, false, false]);
    });

    it('tells a handheld browser, an iPad that says it is a Mac among them', () => {
        const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
        expect(browserIsHandheld('Mozilla/5.0 (Linux; Android 15; 24129PN74C) Chrome/120.0 Mobile', 5)).toBe(true);
        expect(browserIsHandheld('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1', 5)).toBe(true);
        expect(browserIsHandheld(mac, 5)).toBe(true);
        expect(browserIsHandheld(mac, 0)).toBe(false);
        expect(browserIsHandheld('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', 10)).toBe(false);
    });
});

describe('the temporal smoothing a level asks for', () => {
    const asking = { antialiasing: defaultQualityProfile('medium').antialiasing } as unknown as PostProcessAPI;

    it('goes on a camera with depth', () => {
        expect(withTemporalAntialiasing(asking, new Map(), true).has('taa')).toBe(true);
    });

    it('leaves an orthographic camera as authored: jittered, sprites and text go soft', () => {
        expect(withTemporalAntialiasing(asking, new Map(), false).size).toBe(0);
    });

    it('still gives an orthographic camera the pass its author listed', () => {
        const listed = new Map([['taa', { enabled: true, uniforms: new Map(), textures: new Map(), colors: new Map() }]]);
        expect(withTemporalAntialiasing(asking, listed, false).has('taa')).toBe(true);
    });

    it('goes after the lighting and the fog and before the bloom, the grading and the grain', () => {
        const effect = { enabled: true, uniforms: new Map(), textures: new Map(), colors: new Map() };
        const chain = new Map(['nebula', 'starfield', 'ssao', 'bloom', 'colorGrade', 'sharpen', 'filmGrain', 'vignette'].map((type) => [type, effect]));
        expect([...withTemporalAntialiasing(asking, chain, true).keys()])
            .toEqual(['nebula', 'starfield', 'ssao', 'taa', 'bloom', 'colorGrade', 'sharpen', 'filmGrain', 'vignette']);
        const exposed = new Map(['ssao', 'distanceFog', 'autoExposure', 'tonemap'].map((type) => [type, effect]));
        expect([...withTemporalAntialiasing(asking, exposed, true).keys()]).toEqual(['ssao', 'distanceFog', 'taa', 'autoExposure', 'tonemap']);
        const lit = new Map(['ssao', 'heightFog'].map((type) => [type, effect]));
        expect([...withTemporalAntialiasing(asking, lit, true).keys()]).toEqual(['ssao', 'heightFog', 'taa']);
    });
});

describe('the height fog a level draws in the scene', () => {
    const effect = (volumetric: number) => new Map([['heightFog', { enabled: true, uniforms: new Map([['u_volumetric', volumetric], ['u_density', 0.001]]),
        textures: new Map(), colors: new Map() }]]);

    it('is Low\'s, which marches no light through the air', () => {
        expect(['low', 'medium', 'high'].map((l) => defaultQualityProfile(l as 'low').fogSunShafts)).toEqual([false, true, true]);
        const out = withoutFogSunShafts({ fogSunShafts: false } as unknown as PostProcessAPI, effect(0.8)).get('heightFog')!.uniforms;
        expect([out.get('u_volumetric'), out.get('u_sceneFog'), out.get('u_density')]).toEqual([0, 1, 0.001]);
    });

    it('is asked for where the author marched none either, and leaves the author\'s values and the other levels alone', () => {
        expect(withoutFogSunShafts({ fogSunShafts: false } as unknown as PostProcessAPI, effect(0)).get('heightFog')!.uniforms.get('u_sceneFog')).toBe(1);
        const authored = effect(0.8);
        withoutFogSunShafts({ fogSunShafts: false } as unknown as PostProcessAPI, authored);
        expect(authored.get('heightFog')!.uniforms.get('u_volumetric')).toBe(0.8);
        expect(withoutFogSunShafts({ fogSunShafts: true } as unknown as PostProcessAPI, authored)).toBe(authored);
    });
});

describe('the cheaper dynamic GI a level asks for', () => {
    const effect = (uniforms: Array<[string, number]>) => new Map([['dynamicGI', { enabled: true, uniforms: new Map(uniforms), textures: new Map(), colors: new Map() }]]);
    const asking = { dynamicGIReduced: true } as unknown as PostProcessAPI;
    const full = { dynamicGIReduced: false } as unknown as PostProcessAPI;

    it('is written on the effects, so a level put in force after the stack was built still reaches it', () => {
        const u = withReducedDynamicGI(asking, effect([])).get('dynamicGI')!.uniforms;
        expect([u.get('u_halfRes'), u.get('u_probeStride'), u.get('u_cardSlices')]).toEqual([1, 4, 8]);
        expect(u.get('u_probeDensity')).toBeCloseTo(2 / 3);
    });

    it('never makes what the volume set dearer, and leaves the volume itself alone', () => {
        const authored = effect([['u_probeStride', 8], ['u_cardSlices', 2], ['u_probeDensity', 0.5]]);
        const u = withReducedDynamicGI(asking, authored).get('dynamicGI')!.uniforms;
        expect([u.get('u_probeStride'), u.get('u_cardSlices'), u.get('u_probeDensity')]).toEqual([8, 8, 0.5]);
        expect(authored.get('dynamicGI')!.uniforms.has('u_halfRes')).toBe(false);
    });

    it('does nothing at a level that runs it whole, or with no dynamic GI listed', () => {
        const authored = effect([]);
        expect(withReducedDynamicGI(full, authored)).toBe(authored);
        expect(withReducedDynamicGI(asking, new Map()).size).toBe(0);
    });
});

describe('the temporal pass a level that draws smaller asks for', () => {
    const effect = { enabled: true, uniforms: new Map(), textures: new Map(), colors: new Map() };
    const api = (drawsBelowOutputSize: boolean) => ({ antialiasing: 'temporal', drawsBelowOutputSize }) as unknown as PostProcessAPI;

    it('is the upscaling one, in the same place TAA goes, and TAA when the level draws at full size', () => {
        const chain = new Map(['ssao', 'bloom'].map((type) => [type, effect]));
        expect([...withTemporalAntialiasing(api(true), chain, true).keys()]).toEqual(['ssao', 'tsr', 'bloom']);
        expect([...withTemporalAntialiasing(api(false), chain, true).keys()]).toEqual(['ssao', 'taa', 'bloom']);
    });

    it('leaves a chain that lists either one alone', () => {
        const listed = new Map([['tsr', effect]]);
        expect([...withTemporalAntialiasing(api(false), listed, true).keys()]).toEqual(['tsr']);
    });
});
