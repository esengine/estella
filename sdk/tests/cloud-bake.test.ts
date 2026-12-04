// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, vi } from 'vitest';
import { applyCloudBake, cloudPanoramaDir, cloudPanoramaUv } from '../src/postprocess/cloudBake';
import { getEffectDef } from '../src/postprocess/effects';
import { registerAtmosphereEffectSources } from '../src/postprocess/sources/atmosphere';
import { Renderer } from '../src/render/renderer';
import type { BlendedEffect } from '../src/postprocess/volumeBlending';

describe('the baked cloud panorama', () => {
    it('reads a direction back from the texel that was baked for it', () => {
        for (let i = 0; i < 200; i++) {
            const az = i * 2.399;
            const el = 0.02 + (i % 37) / 37 * 1.5;
            const d: [number, number, number] = [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)];
            const [u, v] = cloudPanoramaUv(d);
            expect(u).toBeGreaterThanOrEqual(0);
            expect(u).toBeLessThanOrEqual(1);
            const back = cloudPanoramaDir(u, v);
            for (let k = 0; k < 3; k++) expect(back[k]).toBeCloseTo(d[k]!, 9);
        }
    });

    it('puts the zenith in the middle and the horizon on the rim, which the corners clamp to', () => {
        expect(cloudPanoramaUv([0, 1, 0])).toEqual([0.5, 0.5]);
        const [u, v] = cloudPanoramaUv([1, 0, 0]);
        expect(u).toBeCloseTo(1, 12);
        expect(v).toBeCloseTo(0.5, 12);
        const corner = cloudPanoramaDir(1, 1);
        expect(corner[1]).toBeCloseTo(0, 12);
        expect(Math.hypot(...corner)).toBeCloseTo(1, 12);
    });

    it('draws the cloud pass with the read alone once the panorama is whole, and never for a sky on a planet', () => {
        const pass = getEffectDef('skyAtmosphere')?.multiPass?.find((p) => p.name === 'sky_clouds');
        const when = pass?.alternate?.when;
        expect(pass?.alternate?.key).toBe('sky_clouds_read');
        expect(when?.(new Map([['u_bakedClouds', 1]]))).toBe(false);
        expect(when?.(new Map([['u_cloudPanoramaOn', 1]]))).toBe(true);
        expect(when?.(new Map([['u_cloudPanoramaOn', 1], ['u_planetRadius', 6360000]]))).toBe(false);
    });

    it('allocates a panorama only when the sky can see clouds', () => {
        registerAtmosphereEffectSources();
        const create = vi.spyOn(Renderer, 'createRenderTarget').mockReturnValue(0 as never);
        const reportsSun = vi.spyOn(Renderer, 'hasPrimarySun').mockReturnValue(true);
        const sky: BlendedEffect = {
            enabled: true, uniforms: new Map([['u_bakedClouds', 1], ['u_clouds', 0], ['u_cloudPanoramaOn', 1]]),
            textures: new Map([['u_cloudPanorama', 'previous']]), colors: new Map(),
        };
        const effects = new Map([['skyAtmosphere', sky]]);
        try {
            applyCloudBake(effects, { x: 0, z: 0 }, null);
            expect(create).not.toHaveBeenCalled();
            expect(sky.uniforms.get('u_cloudPanoramaOn')).toBe(0);
            expect(sky.textures.has('u_cloudPanorama')).toBe(false);
            sky.uniforms.set('u_clouds', 0.8);
            sky.uniforms.set('u_cloud2Coverage', 0.1);
            sky.uniforms.set('u_altitude', 9);
            applyCloudBake(effects, { x: 0, z: 0 }, null);
            expect(create).not.toHaveBeenCalled();
            sky.uniforms.set('u_altitude', 5);
            applyCloudBake(effects, { x: 0, z: 0 }, null);
            expect(create).not.toHaveBeenCalled();
            // A rendered view with no scene sun uses the authored angles.
            applyCloudBake(effects, { x: 0, z: 0 }, null, null);
            expect(create).toHaveBeenCalledTimes(1);
        } finally {
            reportsSun.mockRestore();
            create.mockRestore();
        }
    });
});
