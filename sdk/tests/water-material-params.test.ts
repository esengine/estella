// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { reflectEsshader } from '../src/render/shaderReflect';
import { WATER_SHADER_TEMPLATE } from '../src/water/waterShader';

const params = reflectEsshader(WATER_SHADER_TEMPLATE.source).params;
const plugin = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'water', 'waterPlugin.ts'), 'utf8');
/** Every uniform the water plugin writes onto the surface's material instances. */
const written = new Set([...plugin.matchAll(/(?:set|Material\.setUniform\([^,]+,)\s*\(?'(u_\w+)'/g)].map((m) => m[1]!));

describe('the Water material, as Details shows it', () => {
    it('shares one lighting evaluation across the apron and coast, including wet reflections', () => {
        expect(WATER_SHADER_TEMPLATE.source.match(/applyLightingSurface\(/g)).toHaveLength(1);
        // Old overdraw order versus the transmitted colour plus a weight for
        // the common lighting pass. Includes total reflection and dry sand.
        const mix = (a: number, b: number, weight: number) => a + (b - a) * weight;
        for (const trace of [0, .2, 1]) for (const wet of [0, .64, 1]) for (const edge of [0, .31, 1]) {
            const lit = 1.71, reflected = .83, seen = .32, ground = .43;
            const colour = mix(lit, reflected, trace) + seen;
            const old = mix(mix(ground, colour, wet), colour, edge);
            const thin = mix(edge, 1, wet);
            const transmitted = mix(ground, reflected * trace + seen, thin);
            expect(transmitted + lit * (1 - trace) * thin).toBeCloseTo(old, 12);
        }
    });

    it('can transport breaker foam and filter capillary roughness independently on each body of water', () => {
        for (const [name, group] of [['u_surfTransport', 'Foam'], ['u_rippleVariance', 'Ripples']] as const) {
            expect(WATER_SHADER_TEMPLATE.defaults).toHaveProperty(name, 0);
            expect(params.find(p => p.name === name)).toMatchObject({ group, ui: 'slider' });
        }
    });

    it('leaves foam trails opt-in for existing beaches', () => {
        expect(WATER_SHADER_TEMPLATE.defaults).toHaveProperty('u_surfTrail', 0);
        expect(params.find(p => p.name === 'u_surfTrail')).toMatchObject({ group: 'Foam', ui: 'slider' });
        expect(WATER_SHADER_TEMPLATE.defaults).toMatchObject({ u_foamHalfLife: 2.5, u_foamPorosity: 0, u_bubbleScatter: .7 });
    });

    it('hides every parameter the water writes each frame: an edit to one would be overwritten', () => {
        expect(written.size).toBeGreaterThan(20);
        const shown = params.filter((p) => written.has(p.name) && p.ui !== 'hidden').map((p) => p.name);
        expect(shown).toEqual([]);
    });

    it('puts every parameter an author sets in a group, so the inspector is sections and not one list of seventy', () => {
        const loose = params.filter((p) => p.ui !== 'hidden' && !p.group).map((p) => p.name);
        expect(loose).toEqual([]);
        expect(new Set(params.filter((p) => p.ui !== 'hidden').map((p) => p.group))).toEqual(new Set(['Colour', 'Surface', 'Ripples', 'Foam', 'Detail', 'Caustics']));
    });

    it('gives a new material none of the hidden parameters, only what an author sets', () => {
        const hidden = params.filter((p) => p.ui === 'hidden').map((p) => p.name);
        expect(hidden.length).toBeGreaterThan(20);
        for (const name of hidden) expect(WATER_SHADER_TEMPLATE.defaults).not.toHaveProperty(name);
        expect(WATER_SHADER_TEMPLATE.defaults).toHaveProperty('u_shallowColor');
        expect(WATER_SHADER_TEMPLATE.defaults).toHaveProperty('u_foamWidth');
    });
});
