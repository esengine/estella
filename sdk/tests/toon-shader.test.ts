// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** There is one Toon shader, and it is lit by the engine's light loop. */
import { describe, expect, it } from 'vitest';
import { builtinShaderTemplate } from '../src/render/builtinShaders';

describe('the Toon shader', () => {
    const source = builtinShaderTemplate('toon')!.source;

    it('answers for each light the engine hands it, and walks no list of lamps of its own', () => {
        expect(source).toContain('#pragma lighting response');
        expect(source).toContain('vec3 lightResponse(vec3 toLight, float facing, float seen)');
        expect(source).toContain('vec3 lightResponseGloss(float NdotH, float facing, float seen)');
        expect(source).not.toContain('u_lights');
        expect(source.match(/applyLightingSurface\(/g)).toHaveLength(1);
    });

    it('is set by one set of parameters for a stepped surface and a drawn character', () => {
        for (const name of ['u_shadeColor', 'u_bands', 'u_shadeAt', 'u_bandSoftness', 'u_shadeMap', 'u_normalMap', 'u_specThreshold', 'u_rimStrength', 'u_alphaCutoff', 'u_rampMap', 'u_faceMap', 'u_outlineWidth', 'u_edgeLightWidth', 'u_hairRing']) {
            expect(source).toMatch(new RegExp(`#pragma param ${name} `));
        }
    });
});
