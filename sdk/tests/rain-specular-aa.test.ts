// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { atmosphereEffects } from '../src/postprocess/sources/atmosphere';
import { Material } from '../src/render/material';
import { withWgslTwin } from '../src/shaders/wgsl/twin';

it('filters the rain film before fragments diverge in both shader languages', () => {
    const compile = vi.spyOn(Material, 'compileShader').mockReturnValue(1 as never);
    try {
        atmosphereEffects.createRain();
        const source = compile.mock.calls[0][0];
        const wgslStart = '#pragma fragment wgsl';
        const translated = withWgslTwin(source);
        const wgsl = translated.slice(translated.indexOf(wgslStart));
        for (const [shader, dx, dy] of [[source, 'dFdx', 'dFdy'], [wgsl, 'dpdx', 'dpdy']]) {
            const landOnly = shader.search(/if[^\n]*d >= 1\.0[^\n]*surface\.water/);
            expect(landOnly).toBeGreaterThan(0);
            for (const derivative of [dx, dy]) {
                const normalRead = shader.indexOf(`${derivative}(surface.normal)`);
                expect(normalRead).toBeGreaterThan(0);
                expect(normalRead).toBeLessThan(landOnly);
                const rayRead = shader.indexOf(`${derivative}(screenRay)`);
                expect(rayRead).toBeGreaterThan(0);
                expect(rayRead).toBeLessThan(landOnly);
                expect(shader).toContain(`abs(${derivative}(hasFilmNormal))`);
            }
            expect(shader).toMatch(/filmKernel \* groundNormalWeight\)? \* groundNormalWeight/);
        }
    } finally {
        compile.mockRestore();
    }
});
