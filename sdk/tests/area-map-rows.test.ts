// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    area-map-rows.test.ts
 * @brief   Every image laid over an area has its first row along the least z, whether a system reads it or a shader samples it.
 */
import { describe, expect, it } from 'vitest';
import { densityAt, type DensityMap } from '../src/foliage/cellBuild';
import { FOLIAGE_SHADER_TEMPLATE } from '../src/foliage/foliageShader';
import { TERRAIN_LAYERS_SHADER_TEMPLATE, TERRAIN_SHADER_TEMPLATE } from '../src/terrain/terrainShader';
import { withWgslTwin } from '../src/shaders/wgsl/twin';

describe('the rows of an image over an area', () => {
    it('a map a system reads has its first row at the least z', () => {
        const map: DensityMap = { width: 1, height: 2, values: new Uint8Array([255, 0]), originX: 0, originZ: 0, sizeX: 10, sizeZ: 10 };
        expect(densityAt(map, 5, 1)).toBeGreaterThan(0.8);
        expect(densityAt(map, 5, 9)).toBeLessThan(0.2);
    });

    it('a map a shader samples is read with v turned, in both languages, and never straight', () => {
        // Colour and occlusion share one area projection on the ground, so only its `over` is flipped.
        for (const [source, coords] of [[TERRAIN_SHADER_TEMPLATE.source, ['over']], [TERRAIN_LAYERS_SHADER_TEMPLATE.source, ['over']],
                                        [FOLIAGE_SHADER_TEMPLATE.source, ['over']]] as const) {
            for (const at of coords) {
                expect(source).toContain(`vec2(${at}.x, 1.0 - ${at}.y)`);
                // Its own WGSL, or the one written from its GLSL as it compiles on WebGPU.
                expect(withWgslTwin(source)).toContain(`vec2f(${at}.x, 1.0 - ${at}.y)`);
                expect(source).not.toContain(`, ${at}, 0.0)`);
                expect(source).not.toContain(`, ${at})`);
            }
        }
    });

    it('skips both horizon textures when shadows are off or the ground lies outside the map', () => {
        const wgsl = withWgslTwin(TERRAIN_SHADER_TEMPLATE.source).split('#pragma fragment wgsl')[1]!;
        const horizon = wgsl.slice(wgsl.indexOf('fn tnHorizon('));
        const guard = horizon.slice(0, horizon.indexOf('textureSampleGrad('));
        expect(guard).toContain('mc.u_horizonShadow <= 0.0');
        expect(guard).toContain('!area.inside');
    });

    it('a layer read from the side takes its height through the strata warp, in both languages, and the warp is off by default', () => {
        const source = TERRAIN_LAYERS_SHADER_TEMPLATE.source;
        expect(source).toContain('#pragma param u_strataWarp float default(0)');
        // The warp is part of the side projection's local height, under both tiling scales.
        for (const read of ['tnLayers(paintA, paintB, localAt + bed', 'tnPlain(localRepeat.zy', 'tnPlain(localRepeat.xy',
            'tnPlain(wideRepeat.zy', 'tnPlain(wideRepeat.xy']) {
            expect(source).toContain(read);
        }
        const wgsl = withWgslTwin(source).split('#pragma fragment wgsl')[1]!;
        expect(wgsl).toContain('tnLayers(paintA, paintB, localAt + bed');
        for (const phase of ['xy', 'zw']) {
            expect(source).toMatch(new RegExp(`tnPeriodicGroundNoise\\(localAt\\.xz / [^;]+u_strataPhase\\.${phase}`));
            expect(wgsl).toMatch(new RegExp(`tnPeriodicGroundNoise\\([^;]+localAt\\.xz[^;]+mc\\.u_strataPhase\\.${phase}`));
        }
    });

    it('a hex cell is turned by no more than the material says, in both shaders and both languages', () => {
        for (const source of [TERRAIN_SHADER_TEMPLATE.source, TERRAIN_LAYERS_SHADER_TEMPLATE.source]) {
            expect(source).toContain('#pragma param u_antiTileTurn float default(1)');
            expect(source).toContain('float a = r.x * 6.2831853 * u_antiTileTurn;');
            expect(withWgslTwin(source)).toMatch(/let a = \(?r\.x \* 6\.2831853\)? \* mc\.u_antiTileTurn;/);
            expect(source).not.toContain('r.x * 6.2831853;');
        }
    });
});
