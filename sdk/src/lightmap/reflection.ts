// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    reflection.ts
 * @brief   Reflection capture: the whole sphere seen from a point, as a panorama.
 *
 * Rays use {@link rayRadiance}, as the probe gather does, so both agree on what a wall gives off.
 */

import { panoramaDirection } from './panorama';
import type { Bvh } from './bvh';
import { rayRadiance, type HitLookup } from './solve';

/** A captured sphere: equirectangular RGB, the layout the prefilter reads. */
export interface CapturedPanorama {
    width: number;
    height: number;
    rgb: Float32Array;
}

/** What a ray that escapes the scene brings back, by direction. */
export type SkyRadiance = (dx: number, dy: number, dz: number,
                           out: Float32Array, at: number) => void;

/** A flat sky, for a bake with no environment to sample. */
export function flatSky(colour: readonly [number, number, number]): SkyRadiance {
    return (_dx, _dy, _dz, out, at) => {
        out[at] = colour[0]; out[at + 1] = colour[1]; out[at + 2] = colour[2];
    };
}

/**
 * Captures the sphere seen from `at` as an equirectangular panorama, mapped as the
 * environment importer's prefilter expects (centre column +Z, row 0 +Y).
 */
export function captureReflection(at: readonly [number, number, number],
                                  bvh: Bvh, lookup: HitLookup,
                                  atlas: Float32Array, atlasSize: number,
                                  width: number, height: number,
                                  sky: SkyRadiance): CapturedPanorama {
    const rgb = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [dx, dy, dz] = panoramaDirection((x + 0.5) / width, (y + 0.5) / height);
            const to = (y * width + x) * 3;
            if (!rayRadiance(bvh, lookup, atlas, atlasSize, at[0], at[1], at[2], dx, dy, dz,
                             rgb, to, to)) {
                sky(dx, dy, dz, rgb, to);
            }
        }
    }
    return { width, height, rgb };
}
