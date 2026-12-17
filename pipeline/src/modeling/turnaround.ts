// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  turnaround.ts
 * @brief Horizontal rings traced on two aligned orthographic drawings. Unlike a loft, a shifting centre never tilts the
 *        section away from the measured scanline.
 */
import { append, MAX_FACES, type Placed } from './modelOps';
import type { PolyMesh, Vec3 } from './polyMesh';

type Row = readonly [number, number, number, number, number];
interface Turnaround extends Placed {
    /** Front centre X, common floor Y and profile centre X, in image pixels. */
    origin: Vec3;
    unitsPerPixel: number;
    /** Image Y, front left/right, profile back/front. Profile looks right. */
    rows: readonly Row[];
    sides?: number;
    cap?: boolean;
}

export function checkRows(value: unknown): string | null {
    if (!Array.isArray(value) || value.length < 2) return 'needs at least two measurements, top to bottom';
    let previous = -Infinity;
    for (const [i, row] of value.entries()) {
        if (!Array.isArray(row) || row.length !== 5 || !row.every(Number.isFinite)) {
            return `row ${i} must be [y, left, right, back, front] in pixels`;
        }
        if (row[0] <= previous) return `row ${i} must be below the previous row`;
        if (row[1] >= row[2] || row[3] >= row[4]) return `row ${i} needs positive width and depth`;
        previous = row[0];
    }
    return null;
}

export function checkTurnaround(p: Pick<Turnaround, 'unitsPerPixel' | 'sides' | 'rows' | 'cap'>): string | null {
    const n = p.sides ?? 24;
    if (p.unitsPerPixel <= 0) return 'unitsPerPixel must be positive';
    // Four cardinal points give the exact extrema in both views.
    if (n < 4 || n > 256 || n % 4) return 'sides must be a multiple of 4 between 4 and 256';
    if (n * (p.rows.length - 1) + (p.cap === false ? 0 : 2) > MAX_FACES) return 'too many rows or sides';
    return null;
}

export function turnaround(mesh: PolyMesh, p: Turnaround): PolyMesh {
    const [cx, floor, cz] = p.origin;
    const u = p.unitsPerPixel, n = p.sides ?? 24;
    const positions: Vec3[] = [], loops: number[][] = [];
    for (const [y, left, right, back, front] of p.rows) {
        const start = positions.length;
        for (let i = 0; i < n; i++) {
            const angle = 2 * Math.PI * i / n;
            const x = (left + right + (right - left) * Math.cos(angle)) / 2;
            const z = (back + front + (front - back) * Math.sin(angle)) / 2;
            const point: Vec3 = [(x - cx) * u, (floor - y) * u, (z - cz) * u];
            if (!point.every(Number.isFinite)) throw new Error('turnaround dimensions exceed the model coordinate range');
            positions.push(point);
            if (start) {
                const a = start + i, b = start + (i + 1) % n;
                loops.push([a - n, b - n, b, a]);
            }
        }
    }
    const sides = loops.length;
    if (p.cap !== false) {
        loops.push(Array.from({ length: n }, (_, i) => n - 1 - i),
            Array.from({ length: n }, (_, i) => positions.length - n + i));
    }
    const out = append(mesh, positions, loops, p);
    for (let i = 0; i < sides; i++) out.faces[mesh.faces.length + i]!.smooth = true;
    return out;
}
