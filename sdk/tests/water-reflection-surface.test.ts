// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { lightingEffects } from '../src/postprocess/sources/lighting';
import { Material } from '../src/render/material';
import { WATER_SHADER_TEMPLATE } from '../src/water/waterShader';

it('records the same wave normal that lights distant water', () => {
    const source = WATER_SHADER_TEMPLATE.source;
    const start = source.indexOf('coatNormal = oceanNormal;');
    expect(start).toBeGreaterThan(0);
    expect(source.slice(start, source.indexOf('return;', start)))
        .toMatch(/fragSurface\s*=\s*packWaterSurface\(oceanNormal,\s*roughness\);/);
    expect(source).toContain('coatRoughness = roughness;');
    expect(source).toContain('SurfaceExt ext = surfaceExtNone(coatNormal);');
    expect(source).toContain('fragSurface = packWaterSurface(normalize(coatNormal), coatRoughness);');
    expect(source).toContain('return vec4(packNormal(normal), roughness, 0.72);');
});

it('applies the wet-ground model only to non-water surfaces in SSR', () => {
    const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(1 as never);
    try {
        lightingEffects.createSsrApply();
        expect(compile.mock.calls[0][0]).toContain('float wetUp = !sf.water &&');
    } finally {
        compile.mockRestore();
    }
});
