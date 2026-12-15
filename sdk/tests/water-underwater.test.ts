// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { afterEach, describe, expect, it } from 'vitest';
import { anchorUnderwaterPlane, applyUnderwaterToEffects, setUnderwaterResolver, underwaterAt, lensReach, type UnderwaterState } from '../src/postprocess/underwater';
import { World } from '../src/ecs/world';
import { setWorldUnitsPerMeter } from '../src/ecs/worldUnits';
import { registerUnderwaterEffect, UNDERWATER_SHADER } from '../src/water/underwater';
import type { BlendedEffect } from '../src/postprocess/volumeBlending';

const state = (extra: Partial<UnderwaterState> = {}): UnderwaterState => ({
    amount: 1, depth: 40, absorption: [0.4, 0.1, 0.05], density: 0.02, scatter: [0.02, 0.2, 0.3],
    plane: [0, 1, 0, 5], band: 0.4, causticStrength: 0.6, causticScale: 2, causticSpeed: 0.35, ...extra,
});
const blank = (): BlendedEffect => ({ enabled: true, uniforms: new Map(), textures: new Map(), colors: new Map() });

describe('lensReach', () => {
    it('is a few near planes: how high above the surface part of the lens can still be in it', () => {
        expect(lensReach(1)).toBe(2.5);
        expect(lensReach(0.1)).toBeCloseTo(0.25, 10);
        expect(lensReach(-3)).toBe(0);
    });
});

describe('applyUnderwaterToEffects', () => {
    it('does nothing out of the water', () => {
        const effects = new Map<string, BlendedEffect>();
        applyUnderwaterToEffects(effects, null);
        applyUnderwaterToEffects(effects, state({ amount: 0 }));
        expect(effects.size).toBe(0);
    });

    it('brings the effect, with the water\'s own numbers, to a scene that authored none', () => {
        const effects = new Map<string, BlendedEffect>();
        applyUnderwaterToEffects(effects, state());
        const e = effects.get('underwater')!;
        expect(e.enabled).toBe(true);
        expect(e.uniforms.get('u_density')).toBe(0.02);
        expect(e.uniforms.get('u_amount')).toBe(1);
        expect(e.uniforms.get('u_cameraDepth')).toBe(40);
        expect(e.colors.get('u_absorption')).toEqual({ r: 0.4, g: 0.1, b: 0.05, a: 1 });
        expect(e.colors.get('u_scatterColor')).toEqual({ r: 0.02, g: 0.2, b: 0.3, a: 1 });
        // The waterline: where the surface is at the camera, and how soft the line across the lens is.
        expect([e.uniforms.get('u_planeNx'), e.uniforms.get('u_planeNy'), e.uniforms.get('u_planeNz'), e.uniforms.get('u_planeD')]).toEqual([0, 1, 0, 5]);
        expect(e.uniforms.get('u_band')).toBe(0.4);
        // The surface's caustics, so the camera sees the light the surface draws.
        expect([e.uniforms.get('u_causticStrength'), e.uniforms.get('u_causticScale'), e.uniforms.get('u_causticSpeed')]).toEqual([0.6, 2, 0.35]);
    });

    it('keeps explicit overrides and fills each missing optical property from the same body', () => {
        const authored = blank();
        authored.uniforms.set('u_density', 0.5);
        authored.uniforms.set('u_amount', 0.5);
        authored.colors.set('u_absorption', { r: 1, g: 1, b: 1, a: 1 });
        const effects = new Map<string, BlendedEffect>([['underwater', authored]]);
        applyUnderwaterToEffects(effects, state({ amount: 0.5, depth: 7 }));
        expect(authored.uniforms.get('u_density')).toBe(0.5);
        expect(authored.colors.get('u_absorption')).toEqual({ r: 1, g: 1, b: 1, a: 1 });
        expect(authored.colors.get('u_scatterColor')).toEqual({ r: 0.02, g: 0.2, b: 0.3, a: 1 });
        // The authored amount is a ceiling on how much the effect shows, and the camera's own submersion scales it.
        expect(authored.uniforms.get('u_amount')).toBeCloseTo(0.25, 10);
        expect(authored.uniforms.get('u_cameraDepth')).toBe(7);
    });

    it('dims what lies under the water by the water above it, as the surface material dims the bed seen from above', () => {
        const effects = new Map<string, BlendedEffect>();
        applyUnderwaterToEffects(effects, state({ bedShade: 0.4 }));
        expect(effects.get('underwater')!.uniforms.get('u_bedShade')).toBe(0.4);
        const unsaid = new Map<string, BlendedEffect>();
        applyUnderwaterToEffects(unsaid, state());
        expect(unsaid.get('underwater')!.uniforms.get('u_bedShade')).toBe(1);
        const authored = blank();
        authored.uniforms.set('u_bedShade', 0);
        applyUnderwaterToEffects(new Map([['underwater', authored]]), state({ bedShade: 0.4 }));
        expect(authored.uniforms.get('u_bedShade')).toBe(0);
        // Each colour through the depth of water above the point it lands on, and never the sky, which is nowhere.
        expect(UNDERWATER_SHADER).toContain('bool hasHit = surfaceDepth < 1.0 && (!ortho || surfaceDepth > rayStartDepth());');
        expect(UNDERWATER_SHADER).toContain('if (hasHit) colour *= exp(-sigma * (max(lightSurface - dot(lightUp, target), 0.0) * u_bedShade));');
    });

    it('inherits surface optics when the volume only adjusts the light shafts', () => {
        const effect = blank();
        effect.uniforms.set('u_shaftStrength', 0.18);
        applyUnderwaterToEffects(new Map([['underwater', effect]]), state());
        expect(effect.uniforms.get('u_shaftStrength')).toBe(0.18);
        expect(effect.uniforms.get('u_density')).toBe(0.02);
        expect(effect.colors.get('u_absorption')).toEqual({ r: 0.4, g: 0.1, b: 0.05, a: 1 });
    });

    it('anchors procedural caustics using the resolved volume scale on either side of the origin', () => {
        const effect = blank();
        effect.uniforms.set('u_causticScale', 8);
        applyUnderwaterToEffects(new Map([['underwater', effect]]), state({ causticScale: 2 }));
        const eye = { x: 100_000_260, y: 2, z: -100_000_260 };
        anchorUnderwaterPlane(effect, eye);
        expect(effect.colors.get('u_causticPatternAnchor')).toEqual({ r: 100_000_256, g: -100_000_256, b: 0, a: 0 });
        const phase = effect.colors.get('u_causticPatternPhase');
        expect(phase).toMatchObject({ r: 32, g: -32 });
        anchorUnderwaterPlane(effect, { ...eye, x: eye.x + 1 });
        expect(effect.colors.get('u_causticPatternPhase')).toEqual(phase);
    });

    it('binds the wave surface and the projected sunlight as separate textures from the same frame', () => {
        const effects = new Map<string, BlendedEffect>();
        const rect = { x: -10, y: 20, z: 40, w: 0.5 }, elevation = { x: -3, y: 7, z: 0, w: 1 };
        applyUnderwaterToEffects(effects, state({ opticalField: { texture: 18, surfaceTexture: 19, rect, rectLow: { x: 0.75, y: -0.125 }, heightOrigin: 100_000_000, elevation } }));
        const effect = effects.get('underwater')!;
        expect(effect.textures.get('u_lensSurface')).toMatch(/#19$/);
        expect(effect.textures.get('u_causticField')).toMatch(/#18$/);
        expect(effect.colors.get('u_causticElevation')).toEqual({ r: -3, g: 7, b: 0, a: 1 });
        expect(effect.uniforms.get('u_causticHeightOrigin')).toBe(100_000_000);
        expect(effect.colors.get('u_causticRectLow')).toEqual({ r: 0.75, g: -0.125, b: 0, a: 0 });
    });

    it('leaves an effect the scene switched off alone', () => {
        const off = blank();
        off.enabled = false;
        const effects = new Map<string, BlendedEffect>([['underwater', off]]);
        applyUnderwaterToEffects(effects, state());
        expect(off.uniforms.size).toBe(0);
    });
});

describe('the water query', () => {
    it('samples each eye and only uses the resolver for its own world', () => {
        const world = new World();
        const other = new World();
        const eye = { x: 0, y: -12, z: 0 };
        setUnderwaterResolver(world, (at, near) => at.y < lensReach(near) ? state({ depth: -at.y }) : null);
        expect(underwaterAt(world, eye, 0.1)?.depth).toBe(12);
        expect(underwaterAt(world, { ...eye, y: 10 }, 0.1)).toBeNull();
        expect(underwaterAt(other, eye, 0.1)).toBeNull();
        setUnderwaterResolver(world, null);
        expect(underwaterAt(world, eye, 0.1)).toBeNull();
    });
});

describe('the lengths of the underwater effect', () => {
    afterEach(() => setWorldUnitsPerMeter(100));

    it('are left to the shader at the reference of 100 units a metre', () => {
        registerUnderwaterEffect();
        const effects = new Map<string, BlendedEffect>();
        applyUnderwaterToEffects(effects, state());
        const under = effects.get('underwater')!;
        for (const name of ['u_range', 'u_shaftRange', 'u_lightFalloff']) expect(under.uniforms.has(name)).toBe(false);
    });

    it('follow a metre project, though the effect is added after the volumes were blended: shafts walked 20 m, not 2000', () => {
        registerUnderwaterEffect();
        setWorldUnitsPerMeter(1);
        const effects = new Map<string, BlendedEffect>();
        applyUnderwaterToEffects(effects, state());
        const under = effects.get('underwater')!;
        expect(under.uniforms.get('u_shaftRange')).toBeCloseTo(20, 9);
        expect(under.uniforms.get('u_range')).toBeCloseTo(400, 9);
        expect(under.uniforms.get('u_lightFalloff')).toBeCloseTo(0, 9);
    });

    it('leave a length a volume stated as it was stated', () => {
        registerUnderwaterEffect();
        setWorldUnitsPerMeter(1);
        const authored = blank();
        authored.uniforms.set('u_shaftRange', 7);
        applyUnderwaterToEffects(new Map([['underwater', authored]]), state());
        expect(authored.uniforms.get('u_shaftRange')).toBe(7);
        expect(authored.uniforms.get('u_range')).toBeCloseTo(400, 9);
    });
});
