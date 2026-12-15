import { describe, it, expect } from 'vitest';
import { decodeSkyCapture, skyEffectSource, skyStillBakeSource, stillSkyBake, defineSkyEffect, isCustomSky, CUSTOM_SKY_RANGE } from '../src/postprocess/customSky';
import { getEffectDef } from '../src/postprocess/effects';

describe('custom sky', () => {
    const STILL = {
        type: 'still-test', label: 'Still',
        uniforms: [{ name: 'u_glow', label: 'Glow', min: 0, max: 2, step: 0.1, defaultValue: 1 }],
        glsl: 'vec3 skyRadiance(vec3 d, vec3 s, vec3 c, float e) { return vec3(u_glow); }',
        wgsl: 'fn skyRadiance(d : vec3f, s : vec3f, c : vec3f, e : f32) -> vec3f { return vec3f(mc.u_glow); }',
    };

    it('reads a still sky from its panorama once it is whole, in both languages, and works it out until then', () => {
        const src = skyEffectSource({ ...STILL, still: true });
        for (const line of ['#pragma param u_skyStillOn float', '#pragma param u_skyStill texture', 'distance(sun, u_skyStillSun.xyz)', 'distance(sunColor, mc.u_skyStillLight.rgb)', '? esStillRadiance(dir)', 'col = esStillRadiance(dir)']) {
            expect(src).toContain(line);
        }
        expect(skyEffectSource(STILL)).not.toContain('u_skyStill');
    });

    it('bakes a still sky with a shared exponent before brightness, a texel to the direction the reader looks it up by', () => {
        const src = skyStillBakeSource({ ...STILL, still: true });
        for (const line of ['#pragma param u_bakeB vec4', '#pragma param u_glow float default(1) range(0,2)', 'esStillDir(gl_FragCoord.xy / u_bakeB.xy)',
                            'esStillDir(v.pos.xy / mc.u_bakeB.xy)', 'exp2(code * 32.0 - 8.0)']) {
            expect(src).toContain(line);
        }
        expect(src).not.toContain('u_intensity');
        const display = skyEffectSource({ ...STILL, still: true });
        expect(display.match(/exp2\(c\.a \* 32\.0 - 8\.0\)/g)).toHaveLength(2);
    });

    it('has a bake for a sky defined still, and none once it is defined again without', () => {
        defineSkyEffect({ ...STILL, still: true });
        expect(stillSkyBake('still-test')).toBeTypeOf('function');
        defineSkyEffect(STILL);
        expect(stillSkyBake('still-test')).toBeUndefined();
    });

    it('decodes the RGBM capture and turns the readback\'s bottom-up rows over', () => {
        // Two rows of one texel: the readback's first row is the panorama's LAST (the ground), its second the zenith.
        const rgba = new Uint8Array([255, 0, 0, 128, /* bottom */ 0, 0, 255, 255 /* top */]);
        const p = decodeSkyCapture(rgba, 1, 2);
        expect(p.rgb[2]).toBeCloseTo(CUSTOM_SKY_RANGE, 3); // zenith first: blue at the full range
        expect(p.rgb[0]).toBeCloseTo(0);
        expect(p.rgb[3]).toBeCloseTo(CUSTOM_SKY_RANGE * 128 / 255, 3); // then the ground: red at half
    });

    it('wraps the author\'s function in both languages, with the capture switch and the coverage marker', () => {
        const src = skyEffectSource({
            type: 't', label: 'T',
            uniforms: [{ name: 'u_glow', label: 'Glow', min: 0, max: 2, step: 0.1, defaultValue: 1 }],
            textures: { tNoise: () => ({ width: 1, height: 1, pixels: new Uint8Array(4), wrap: 'repeat' }) },
            glsl: 'vec3 skyRadiance(vec3 d, vec3 s, vec3 c, float e) { return vec3(u_glow); }',
            wgsl: 'fn skyRadiance(d : vec3f, s : vec3f, c : vec3f, e : f32) -> vec3f { return vec3f(mc.u_glow); }',
        });
        for (const line of ['#pragma domain PostProcess', '#pragma lights', '#pragma param u_skyCapture', '#pragma param u_sceneCoverage',
                            '#pragma param u_glow float default(1) range(0,2)', '#pragma param tNoise texture', '#pragma fragment wgsl']) {
            expect(src).toContain(line);
        }
        expect(src.match(/skyRadiance\(/g)!.length).toBeGreaterThanOrEqual(6);
    });

    it('lays a sky added over another under what the scene covered, read from the scene as drawn, in both languages', () => {
        const sky = { type: 't', label: 'T', glsl: '', wgsl: '' };
        const under = skyEffectSource(sky);
        expect(under).not.toContain('u_sceneColor');
        expect(under).not.toContain('u_backgroundSky');
        const over = skyEffectSource({ ...sky, over: true }).replace(/\s+/g, ' ');
        for (const line of ['#pragma param u_sceneColor texture', '#pragma param u_backgroundSky float',
                            'float room = 1.0 - src.a;',
                            'if (u_hasSkySource > 0.5) { room = 1.0 - surface.a; foreground = surface.rgb; }',
                            'else if (u_backgroundSky > 0.5) { if (depth >= 1.0) { room = 1.0; foreground = vec3(0.0); } }',
                            'else { room = 1.0 - texture(u_sceneColor, v_texCoord).a; }',
                            'var room = 1.0 - src.a;',
                            'if (mc.u_hasSkySource > 0.5) { room = 1.0 - surface.a; foreground = surface.rgb; }',
                            'else if (mc.u_backgroundSky > 0.5) { if (depth >= 1.0) { room = 1.0; foreground = vec3f(0.0); } }',
                            'else { room = 1.0 - textureSampleLevel(u_sceneColor, u_sceneColor_s, v.v_texCoord, 0.0).a; }']) {
            expect(over).toContain(line);
        }
    });

    it('draws the cloud shadow map of the sun from the shadow the sky gives, and leaves the surfaces as the scene lit them', () => {
        const sky = { type: 't', label: 'T', glsl: '', wgsl: '' };
        const without = skyEffectSource(sky);
        expect(without).not.toContain('skyShadow');
        expect(without).not.toContain('u_cloudShadowPass');
        const src = skyEffectSource({ ...sky, groundShadow: true });
        // Declares what the engine finds a caster by, and draws the map's texel in the alpha, in both languages.
        for (const param of ['u_castCloudShadows', 'u_cloudShadowExtentKm', 'u_cloudShadowPass', 'u_cloudShadowRect', 'u_cloudShadowInv3']) {
            expect(src).toContain(`#pragma param ${param} `);
        }
        expect(src).toContain('fragColor = vec4(1.0, 1.0, 1.0, clamp(skyShadow(at.xyz / at.w + u_renderOrigin.xyz, sun), 0.0, 1.0));');
        expect(src).toContain('return vec4f(1.0, 1.0, 1.0, clamp(skyShadow(at.xyz / at.w + frame.renderOrigin.xyz, sun), 0.0, 1.0));');
        // A surface is not multiplied by it any more: the sun's light was dimmed where the surface was shaded.
        expect(src).not.toContain('src.rgb * clamp(skyShadow(');
        // The sun is found before the map is drawn, in both languages.
        expect(src.indexOf('findSun(lightDir')).toBeLessThan(src.indexOf('skyShadow(at'));
        expect(src.indexOf('let found = findSun()')).toBeLessThan(src.lastIndexOf('skyShadow(at'));
    });

    it('registers an effect that can light the scene', () => {
        defineSkyEffect({ type: 'unitSky', label: 'Unit Sky', glsl: '', wgsl: '' });
        expect(isCustomSky('unitSky')).toBe(true);
        expect(isCustomSky('skyAtmosphere')).toBe(false);
        const names = getEffectDef('unitSky')!.uniforms.map((u) => u.name);
        expect(names).toEqual(expect.arrayContaining(['u_intensity', 'u_lightScene']));
    });
});
