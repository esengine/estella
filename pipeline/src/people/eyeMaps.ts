// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  eyeMaps.ts — the two pictures the Eye shader builds an iris from: where the cornea's dome is, and which way it faces.
 *
 *        An eye seen from in front fills its picture, the pupil at the middle (as the person step maps one). The dome is a
 *        cap over the iris, a little wider than it, standing highest at the middle. The shader bends the view through it,
 *        which is what makes an iris sit behind its cornea and move as the eye turns.
 */

export interface EyeMaps {
    size: number;
    /** White over the iris and the dome, falling off at its rim: read as data. */
    depth: Uint8Array;
    /** The dome's normals, as a normal map stores them: read as data. */
    normal: Uint8Array;
}

/**
 * @param irisSize  The iris's radius as a share of the picture, which the material's `u_irisSize` also has to say.
 * @param bulge     How steep the dome's rim is, 0..1.
 */
export function eyeMaps(size = 256, irisSize = 0.21, bulge = 0.6): EyeMaps {
    if (!Number.isInteger(size) || size < 16 || size > 2048) throw new Error(`size ${size} must be a whole number, 16..2048`);
    if (!(irisSize > 0.02 && irisSize < 0.5)) throw new Error(`irisSize ${irisSize} must be more than 0.02 and less than 0.5`);
    const depth = new Uint8Array(size * size * 4), normal = new Uint8Array(size * size * 4);
    const rim = irisSize * 1.18;
    const height = (u: number, v: number): number => {
        const r = Math.hypot(u - 0.5, v - 0.5) / rim;
        return r >= 1 ? 0 : Math.sqrt(1 - r * r);
    };
    const step = 1 / size;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size, v = 1 - (y + 0.5) / size;
        const at = (y * size + x) * 4;
        const h = Math.min(1, height(u, v) * 1.6);
        depth[at] = depth[at + 1] = depth[at + 2] = Math.round(h * 255); depth[at + 3] = 255;
        // The slope of the cap, as a normal: flat outside it, leaning out toward its rim.
        const dx = (height(u + step, v) - height(u - step, v)) / (2 * step), dy = (height(u, v + step) - height(u, v - step)) / (2 * step);
        const nx = -dx * rim * bulge, ny = -dy * rim * bulge;
        const l = Math.hypot(nx, ny, 1);
        normal[at] = Math.round((nx / l * 0.5 + 0.5) * 255); normal[at + 1] = Math.round((ny / l * 0.5 + 0.5) * 255); normal[at + 2] = Math.round((1 / l * 0.5 + 0.5) * 255); normal[at + 3] = 255;
    }
    return { size, depth, normal };
}
