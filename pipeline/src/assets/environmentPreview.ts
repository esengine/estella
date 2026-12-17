// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    environmentPreview.ts
 * @brief   An environment without a scene: its sky as a picture, a diffuse grey ball and a mirror ball.
 *
 * Rotated about +Y as the SDK's `skyRadiance` does. Linear light is clamped and gamma-encoded with no
 * tone curve, so a bright sun reads as white.
 */
import { evalIrradianceSH, panoramaDirection, panoramaUV } from 'esengine';
import { decodeRgbm } from './environmentImport';

/** Row 0 = top. */
export interface RgbmImage {
    width: number;
    height: number;
    rgba: Uint8Array;
}

export interface EnvironmentPreviewInput {
    /** The nine RGB coefficients, as the `.esenv` stores them. */
    irradiance: readonly number[];
    /** Null when the import wrote none; the mirror then shows the irradiance. */
    sky: RgbmImage | null;
    maxRange: number;
    /** `environmentRotation`, in degrees. */
    rotationDeg: number;
    /** 1 for a neutral preview. */
    exposure?: number;
}

export interface PreviewImage {
    width: number;
    height: number;
    /** RGBA8, row 0 = top. Transparent outside a sphere. */
    rgba: Uint8Array;
}

const encode = (linear: number): number =>
    Math.round(Math.min(1, Math.max(0, Math.pow(Math.max(0, linear), 1 / 2.2))) * 255);

/** Maps a world direction into the environment's own frame, as the frame does. */
function environmentRotation(rotationDeg: number) {
    const yaw = (rotationDeg * Math.PI) / 180;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return (dx: number, dy: number, dz: number): [number, number, number] => [c * dx + s * dz, dy, -s * dx + c * dz];
}

function skyTexel(rgba: Uint8Array, offset: number, maxRange: number): [number, number, number] {
    return decodeRgbm(rgba[offset]!, rgba[offset + 1]!, rgba[offset + 2]!, rgba[offset + 3]!, maxRange);
}

function sampleSky(sky: RgbmImage, maxRange: number, u: number, v: number, out: Float32Array): void {
    const { width, height, rgba } = sky;
    const fx = u * width - 0.5, fy = v * height - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const left = ((x0 % width) + width) % width;
    const right = left + 1 === width ? 0 : left + 1;
    const top = Math.max(0, Math.min(height - 1, y0)) * width;
    const bottom = Math.max(0, Math.min(height - 1, y0 + 1)) * width;
    const a = skyTexel(rgba, (top + left) * 4, maxRange);
    const b = skyTexel(rgba, (top + right) * 4, maxRange);
    const c = skyTexel(rgba, (bottom + left) * 4, maxRange);
    const d = skyTexel(rgba, (bottom + right) * 4, maxRange);
    for (let k = 0; k < 3; k++) {
        out[k] = (a[k]! * (1 - tx) + b[k]! * tx) * (1 - ty) + (c[k]! * (1 - tx) + d[k]! * tx) * ty;
    }
}

/** A picture of the world, not the source: read through the rotation, so the centre faces +Z as on the balls. */
export function previewPanorama(input: EnvironmentPreviewInput, width: number): PreviewImage {
    const height = Math.max(1, Math.round(width / 2));
    const rgba = new Uint8Array(width * height * 4);
    const exposure = input.exposure ?? 1;
    const lin = new Float32Array(3);
    const rotate = environmentRotation(input.rotationDeg);
    const { sky, maxRange } = input;
    // Yaw changes longitude independently of latitude, so one equatorial sample per column serves all rows.
    const longitudes = sky ? Float64Array.from({ length: width }, (_, x) =>
        panoramaUV(...rotate(...panoramaDirection((x + 0.5) / width, 0.5)))[0]) : null;
    for (let y = 0; y < height; y++) {
        const v = (y + 0.5) / height;
        for (let x = 0; x < width; x++) {
            if (sky && longitudes) sampleSky(sky, maxRange, longitudes[x]!, v, lin);
            else sampleIrradiance(input.irradiance, rotate(...panoramaDirection((x + 0.5) / width, v)), lin);
            const o = (y * width + x) * 4;
            rgba[o] = encode(lin[0]! * exposure); rgba[o + 1] = encode(lin[1]! * exposure);
            rgba[o + 2] = encode(lin[2]! * exposure); rgba[o + 3] = 255;
        }
    }
    return { width, height, rgba };
}

function sampleIrradiance(irradiance: readonly number[], direction: [number, number, number], out: Float32Array): void {
    const [r, g, b] = evalIrradianceSH(irradiance, ...direction);
    out[0] = Math.max(0, r); out[1] = Math.max(0, g); out[2] = Math.max(0, b);
}

/** A sphere seen from +Z: a mid-grey matte ball, or a perfect mirror whose centre shows +Z. */
export function previewBall(input: EnvironmentPreviewInput, mode: 'diffuse' | 'mirror', size: number): PreviewImage {
    const rgba = new Uint8Array(size * size * 4);
    const exposure = input.exposure ?? 1;
    const lin = new Float32Array(3);
    const albedo = 0.5;
    const rotate = environmentRotation(input.rotationDeg);
    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            const x = ((px + 0.5) / size) * 2 - 1;
            const y = 1 - ((py + 0.5) / size) * 2;
            const r2 = x * x + y * y;
            if (r2 > 1) continue;
            const nz = Math.sqrt(1 - r2);
            const o = (py * size + px) * 4;
            if (mode === 'diffuse') {
                const [r, g, b] = evalIrradianceSH(input.irradiance, ...rotate(x, y, nz));
                lin[0] = Math.max(0, r) * albedo; lin[1] = Math.max(0, g) * albedo; lin[2] = Math.max(0, b) * albedo;
            } else {
                // The view vector v is -Z, so its reflection v - 2(v.n)n has z = 2 nz^2 - 1.
                const direction = rotate(2 * nz * x, 2 * nz * y, 2 * nz * nz - 1);
                if (input.sky) sampleSky(input.sky, input.maxRange, ...panoramaUV(...direction), lin);
                else sampleIrradiance(input.irradiance, direction, lin);
            }
            rgba[o] = encode(lin[0]! * exposure); rgba[o + 1] = encode(lin[1]! * exposure);
            rgba[o + 2] = encode(lin[2]! * exposure); rgba[o + 3] = 255;
        }
    }
    return { width: size, height: size, rgba };
}
