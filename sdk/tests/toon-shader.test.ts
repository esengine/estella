// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** The Toon shader as a module offers it: there with the other character shaders, and saying what it is set by. */
import { describe, expect, it } from 'vitest';
import { CHARACTER_SHADER_TEMPLATES } from '../src/character/characterShaders';
import { BUILTIN_SHADER_MODULE } from '../src/render/builtinShaders';

describe('the Toon shader', () => {
    const toon = CHARACTER_SHADER_TEMPLATES.find((t) => t.id === 'toon-character')!;

    it('comes with the character shaders, from their module', () => {
        expect(toon).toBeDefined();
        expect(toon.label).toBe('Toon Character');
        expect(BUILTIN_SHADER_MODULE['toon-character']).toBe('esengine/character-shaders');
        expect(CHARACTER_SHADER_TEMPLATES.map((t) => t.id)).toEqual(['hair', 'skin', 'toon-character', 'eye']);
    });

    it('is set by a shade colour, where the shade starts, and how flat the lit side is', () => {
        for (const name of ['u_shadeColor', 'u_shadeAt', 'u_shadeEdge', 'u_shadeMap', 'u_shadeMapStrength', 'u_brightness', 'u_follow', 'u_rimColor', 'u_rim', 'u_rimWidth', 'u_gloss', 'u_glossRoughness', 'u_glossAt']) {
            expect(toon.source).toMatch(new RegExp(`#pragma param ${name} `));
        }
        expect(toon.source).toContain('#pragma domain Lit');
    });

    it('tells lit from shade by the light on a place over the light on its far side, not by how strong the light is', () => {
        // Both sides are lit as a white surface, and only their difference picks the band: the sky's light, which both have, drops out.
        expect(toon.source).toContain('applyLightingSurface(vec3(1.0), -N');
        expect(toon.source).toMatch(/\(lit - far\) \/ max\(max\(lit, far\)/);
    });
});
