// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getEffectDef } from '../src/postprocess/effects';

describe('the sky\'s sun glow', () => {
    it('is a setting of the Sky Atmosphere that leaves a sky without it as it was', () => {
        const glow = getEffectDef('skyAtmosphere')!.uniforms.find((u) => u.name === 'u_sunGlow');
        expect(glow).toMatchObject({ defaultValue: 0, neutralValue: 0, min: 0, max: 4 });
    });

    it('is declared by every pass of the sky, so a volume that sets it is not told the shader lacks it', () => {
        const source = readFileSync(resolve(__dirname, '../src/postprocess/sources/atmosphere.ts'), 'utf8');
        expect(source.match(/#pragma param u_sunGlow float default\(0\)/g)).toHaveLength(3);
        expect(source).toMatch(/u_sunGlow \* u_sunBrightness \* celestialVisibility/);
    });
});
