// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  compareViews.ts
 * @brief Compares a rest mesh with a measured drawing. The drawing contributes pixels only, so changing a model never
 *        changes the registration it is checked against.
 */
import { needsPreparing, prepareModeling } from './booleans';
import { bakeModel, type BakedModel } from './modelBake';
import { validateModelSource } from './modelSource';
import { MODEL_VIEWS, type ModelSheet } from './modelViews';
import { dot } from './polyMesh';

export interface ViewCalibration {
    /** Pixel coordinates from the upper left. The first three match a turnaround step. */
    origin: readonly [frontX: number, floorY: number, sideX: number | null, backX: number];
    unitsPerPixel: number;
}

type Reference = Pick<ModelSheet, 'width' | 'height' | 'rgba'>;
type Point = { x: number; y: number };
const views = [
    { name: 'front', basis: MODEL_VIEWS.front, center: 0, color: [226, 22, 79] },
    { name: 'side', basis: MODEL_VIEWS.left, center: 2, color: [0, 128, 140] },
    { name: 'back', basis: MODEL_VIEWS.back, center: 3, color: [108, 52, 226] },
] as const;

function xAt(a: Point, b: Point, y: number): number {
    return a.x + (b.x - a.x) * ((y - a.y) / (b.y - a.y));
}

// Silhouette coverage is the union of projected triangles. A covered triangle
// cannot add an internal seam, regardless of its winding, depth or draw order.
function cover(mask: Uint8Array, stride: number, height: number, a: Point, b: Point, c: Point): void {
    if (a.y > b.y) [a, b] = [b, a];
    if (b.y > c.y) [b, c] = [c, b];
    if (a.y > b.y) [a, b] = [b, a];
    if ((b.x - a.x) * (c.y - a.y) === (c.x - a.x) * (b.y - a.y)) return;
    // Sample at pixel centres. Include one pixel beyond the image so cropping
    // through a solid part does not give it a spurious edge along the frame.
    const end = Math.min(height, Math.floor(c.y - 0.5));
    for (let y = Math.max(-1, Math.ceil(a.y - 0.5)); y <= end; y++) {
        const py = y + 0.5;
        const p = xAt(a, c, py);
        const q = py < b.y || b.y === c.y ? xAt(a, b, py) : xAt(b, c, py);
        const left = Math.max(-1, Math.ceil(Math.min(p, q) - 0.5));
        const right = Math.min(stride - 2, Math.floor(Math.max(p, q) - 0.5));
        const base = (y + 1) * stride + 1;
        if (left <= right) mask.fill(1, base + left, base + right + 1);
    }
}

/** Bounds are continuous screen coordinates before clipping. Pixel counts are
 * measured inside the image. The reference and the baked mesh stay untouched. */
export function compareModelViews(model: BakedModel, reference: Reference, calibration: ViewCalibration) {
    const { width, height } = reference;
    const { origin, unitsPerPixel } = calibration;
    if (!Array.isArray(origin) || origin.length !== 4 || !origin.every((v, i) => Number.isFinite(v) || (i === 2 && v === null))) {
        throw new Error('origin needs four finite pixel coordinates: front X, floor Y, side X (null to omit), back X');
    }
    if (!Number.isFinite(unitsPerPixel) || unitsPerPixel <= 0) throw new Error('unitsPerPixel must be finite and positive');
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || reference.rgba.length !== width * height * 4) {
        throw new Error('reference must have positive dimensions and four bytes per pixel');
    }
    const { poly, triangles } = model.cut ?? model;
    if (!triangles.length) throw new Error('no triangles to compare');
    const rgba = new Uint8Array(reference.rgba);
    const stride = width + 2;
    const mask = new Uint8Array(stride * (height + 2));
    const measurements = views.filter(v => origin[v.center] !== null).map(({ name, basis, center, color }) => {
        const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        const screen = poly.positions.map(point => {
            const x = origin[center]! + dot(point, basis.right) / unitsPerPixel;
            const y = origin[1] - dot(point, basis.up) / unitsPerPixel;
            if (!(Math.abs(x) <= Number.MAX_SAFE_INTEGER && Math.abs(y) <= Number.MAX_SAFE_INTEGER)) {
                throw new Error('projection exceeds the pixel coordinate range');
            }
            bounds.left = Math.min(bounds.left, x);
            bounds.right = Math.max(bounds.right, x);
            bounds.top = Math.min(bounds.top, y);
            bounds.bottom = Math.max(bounds.bottom, y);
            return { x, y };
        });
        mask.fill(0);
        for (const { v } of triangles) cover(mask, stride, height, screen[v[0]]!, screen[v[1]]!, screen[v[2]]!);
        let areaPixels = 0, outlinePixels = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = (y + 1) * stride + x + 1;
                if (!mask[i]) continue;
                areaPixels++;
                if (mask[i - 1] && mask[i + 1] && mask[i - stride] && mask[i + stride]) continue;
                const offset = (y * width + x) * 4;
                rgba.set(color, offset);
                rgba[offset + 3] = 255;
                outlinePixels++;
            }
        }
        const clipped = bounds.left < 0 || bounds.top < 0 || bounds.right > width || bounds.bottom > height;
        return { name, color, bounds, clipped, areaPixels, outlinePixels };
    });
    return { width, height, rgba, origin, unitsPerPixel, triangles: triangles.length, views: measurements };
}

export async function compareModelSource(raw: unknown, reference: Reference, calibration: ViewCalibration, wasmUrl?: string) {
    const source = validateModelSource(raw);
    if (needsPreparing(source.steps)) await prepareModeling(wasmUrl);
    return compareModelViews(bakeModel(source), reference, calibration);
}
