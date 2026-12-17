// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  fabric.ts
 * @brief A fitted section, intermediate folds and an arbitrary hem, all editable in space.
 */
import { append, MAX_FACES, type Placed } from './modelOps';
import { add, cross, length, normalize, scale, sub, type Face, type PolyMesh, type Vec3 } from './polyMesh';

interface Fabric extends Placed {
    grid: Vec3[][];
    divisions?: readonly [number, number];
    closed?: boolean;
    thickness?: number;
    lining?: readonly number[];
    smoothColor?: boolean;
    endColor?: readonly number[];
    hem?: number;
    trim?: readonly number[];
}

export function checkGrid(g: unknown): string | null {
    if (!Array.isArray(g) || g.length < 2 || !Array.isArray(g[0]) || g[0].length < 2) return 'needs at least two rows of two points';
    const n = g[0].length;
    for (const [i, row] of g.entries()) {
        if (!Array.isArray(row) || row.length !== n || !row.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) {
            return `row ${i} must contain ${n} [x, y, z] points`;
        }
    }
    return null;
}

export function checkFabric(p: Fabric): string | null {
    const [du, dv] = p.divisions ?? [3, 3];
    if (![du, dv].every(n => Number.isInteger(n) && n >= 1 && n <= 64)) return 'divisions must be two integers in 1..64';
    const n = p.grid[0]!.length;
    if (p.closed && n < 3) return 'closed rows need at least three points';
    if ((p.thickness ?? 0) < 0 || (p.hem ?? 0) < 0) return 'hem and thickness must be non-negative';
    if (p.lining && !p.thickness) return 'a lining needs thickness';
    if (p.trim && !p.hem && !p.thickness) return 'trim needs hem or thickness';
    for (const color of [p.trim, p.lining, p.color, p.endColor]) {
        if (color && (![3, 4].includes(color.length) || color.some(c => !Number.isFinite(c) || c < 0 || c > 1))) return 'use linear RGB or RGBA in 0..1';
    }
    const u = (n - (p.closed ? 0 : 1)) * du, v = (p.grid.length - 1) * dv + (p.hem ? 1 : 0);
    const count = p.thickness ? 2 * (u * v + u + (p.closed ? 0 : v)) : u * v;
    return count <= MAX_FACES ? null : 'too many fabric faces';
}

// Unlike a free path, every row must produce exactly the same number of points.
// A repeated spatial point in one row never shifts the correspondence of later folds.
function spline(points: Vec3[], steps: number, loop: boolean): Vec3[] {
    const n = points.length;
    const get = (i: number) => points[loop ? (i + n) % n : Math.max(0, Math.min(n - 1, i))]!;
    const out: Vec3[] = [];
    for (let i = 0; i < n - (loop ? 0 : 1); i++) {
        const a = get(i), b = get(i + 1);
        const m = !loop && i === 0 ? sub(b, a) : scale(sub(b, get(i - 1)), 0.5);
        const k = !loop && i === n - 2 ? sub(b, a) : scale(sub(get(i + 2), a), 0.5);
        for (let j = 0; j < steps; j++) {
            const t = j / steps, s = 1 - t;
            out.push(add(add(scale(a, s * s * (1 + 2 * t)), scale(b, t * t * (1 + 2 * s))),
                add(scale(m, s * s * t), scale(k, -s * t * t))));
        }
    }
    if (!loop) out.push(get(n - 1));
    return out;
}

type UV = readonly [number, number];
type Tint = NonNullable<Face['color']>;
const rgba = (c?: readonly number[]): Tint | undefined => c && [c[0]!, c[1]!, c[2]!, c[3] ?? 1];

export function fabric(mesh: PolyMesh, p: Fabric): PolyMesh {
    const [du, dv] = p.divisions ?? [3, 3];
    const rows = p.grid.map(r => spline(r, du, !!p.closed));
    const cols = rows[0]!.map((_, i) => spline(rows.map(row => row[i]!), dv, false));
    const w = cols.length, u = p.closed ? w : w - 1, v = cols[0]!.length - 1;
    const positions: Vec3[] = [], tex: number[] = [];
    for (const col of cols) {
        if (p.hem) {
            const a = col[v]!, d = sub(col[v - 1]!, a);
            // Width is measured on the garment, and limited to the last span on a tight fold.
            const f = Math.min(0.9, p.hem / length(d));
            col.splice(v, 0, add(a, scale(d, f)));
            tex.push(1 - f / v);
        }
    }
    const h = v + (p.hem ? 1 : 0);
    for (let y = 0; y <= h; y++) for (const col of cols) positions.push(col[y]!);
    const front = positions.length;
    const loops: number[][] = [], uv: UV[][] = [], tint: (Tint | undefined)[] = [];
    const trim = rgba(p.trim), lining = rgba(p.lining);
    const start = rgba(p.color) ?? [1, 1, 1, 1], end = rgba(p.endColor);
    const normals: Vec3[] = positions.map(() => [0, 0, 0]);
    const corner = (x: number, y: number): UV => [x / u, y <= v - 1 ? y / v : y === h ? 1 : tex[x % w]!];
    for (let y = 0; y < h; y++) for (let x = 0; x < u; x++) {
        const a = y * w + x, b = y * w + ((x + 1) % w);
        const quad = [a, a + w, b + w, b];
        const n = cross(sub(positions[b + w]!, positions[a]!), sub(positions[b]!, positions[a + w]!));
        if (!Number.isFinite(length(n)) || length(n) === 0) throw new Error(`collapsed fabric cell at ${x}, ${y}`);
        for (const i of quad) normals[i] = add(normals[i]!, n);
        loops.push(quad);
        uv.push([corner(x, y), corner(x, y + 1), corner(x + 1, y + 1), corner(x + 1, y)]);
        const t = Math.min(1, y / Math.max(1, v - 1));
        const gradient: Tint | undefined = end && [
            start[0] * (1 - t) + end[0] * t, start[1] * (1 - t) + end[1] * t,
            start[2] * (1 - t) + end[2] * t, start[3] * (1 - t) + end[3] * t,
        ];
        tint.push(y === v && trim ? trim : gradient);
    }
    const count = loops.length;
    if (p.thickness) {
        for (let i = 0; i < front; i++) {
            if (!length(normals[i]!)) throw new Error('fabric reverses at a control point');
            positions.push(sub(positions[i]!, scale(normalize(normals[i]!), p.thickness)));
        }
        for (let i = 0; i < count; i++) {
            loops.push(loops[i]!.map(k => k + front).reverse());
            uv.push([...uv[i]!].reverse());
            tint.push(lining ?? tint[i]);
        }
        const rim = (a: number, b: number) => {
            loops.push([b, a, a + front, b + front]);
            uv.push([[0, 0], [1, 0], [1, 1], [0, 1]]);
            tint.push(trim);
        };
        for (let x = 0; x < u; x++) {
            const z = (x + 1) % w;
            rim(z, x);
            rim(h * w + x, h * w + z);
        }
        if (!p.closed) for (let y = 0; y < h; y++) {
            rim(y * w, (y + 1) * w);
            rim((y + 2) * w - 1, (y + 1) * w - 1);
        }
    }
    const out = append(mesh, positions, loops, p);
    for (let i = 0; i < loops.length; i++) {
        const face = out.faces[mesh.faces.length + i]!;
        face.cornerUvs = uv[i]!;
        face.smooth = i < count * (p.thickness ? 2 : 1);
        // Keep trim, side walls and solid lining out of the gradient.
        if (p.smoothColor && end && face.smooth && (i < count || !lining)
            && (!trim || i % count < v * u)) face.smoothColor = true;
        if (tint[i]) face.color = tint[i];
    }
    return out;
}
