// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  cage.ts
 * @brief Indexed control surfaces. A loop refers only to this step's vertices, even after an earlier step changes size.
 */
import { append, MAX_FACES, type Placed } from './modelOps';
import { faceArea, type PolyMesh, type Vec3 } from './polyMesh';

const MAX_CORNERS = 32;
// Bound the total work too. A cage of disconnected quads at the face limit still fits.
const MAX_ENTRIES = MAX_FACES * 4;

export function checkLoops(v: unknown): string | null {
    if (!Array.isArray(v) || !v.length || v.length > MAX_FACES) return `must contain 1..${MAX_FACES} face loops`;
    let corners = 0;
    for (let i = 0; i < v.length; i++) {
        const loop = v[i];
        if (!Array.isArray(loop) || loop.length < 3 || loop.length > MAX_CORNERS) {
            return `[${i}] must list 3..${MAX_CORNERS} vertex indices`;
        }
        corners += loop.length;
        if (corners > MAX_ENTRIES) return `may contain at most ${MAX_ENTRIES} corners in total`;
        for (const index of loop) {
            if (!Number.isSafeInteger(index) || index < 0) return `[${i}] needs non-negative integer vertex indices`;
        }
        if (new Set(loop).size !== loop.length) return `[${i}] repeats a vertex index. Give each corner once`;
    }
    return null;
}

export function checkColors(v: unknown): string | null {
    if (!Array.isArray(v) || !v.length || v.length > MAX_FACES) return `must contain 1..${MAX_FACES} face colors`;
    for (let i = 0; i < v.length; i++) {
        const c = v[i];
        if (!Array.isArray(c) || (c.length !== 3 && c.length !== 4)
            || !Array.from(c).every((x) => Number.isFinite(x) && x >= 0 && x <= 1)) {
            return `[${i}] must be [r, g, b] or [r, g, b, a], each 0..1 (linear)`;
        }
    }
    return null;
}

export function cage(mesh: PolyMesh, p: Placed & {
    vertices: Vec3[]; loops: number[][]; colors?: number[][]; smooth?: boolean; smoothColor?: boolean;
}): PolyMesh {
    const { vertices, loops, colors } = p;
    if (!Array.isArray(vertices) || vertices.length < 3 || vertices.length > MAX_ENTRIES) {
        throw new Error(`vertices must contain 3..${MAX_ENTRIES} positions`);
    }
    for (const [i, point] of vertices.entries()) {
        if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) {
            throw new Error(`vertices[${i}] must be a finite [x, y, z]`);
        }
    }
    const badLoop = checkLoops(loops);
    if (badLoop) throw new Error(`loops ${badLoop}`);
    if (colors !== undefined) {
        const badColor = checkColors(colors);
        if (badColor) throw new Error(`colors ${badColor}`);
        if (colors.length !== loops.length) throw new Error(`colors has ${colors.length} entries for ${loops.length} loops. Give one color per face`);
    }
    for (const [i, loop] of loops.entries()) {
        for (const index of loop) {
            if (index >= vertices.length) throw new Error(`loops[${i}] refers to vertex ${index}. This cage has indices 0..${vertices.length - 1}`);
        }
    }
    const out = append(mesh, vertices, loops, p);
    for (let i = 0; i < loops.length; i++) {
        const face = out.faces[mesh.faces.length + i]!;
        const area = faceArea(out, face);
        if (!Number.isFinite(area) || area === 0) throw new Error(`loops[${i}] must enclose a finite, non-zero area`);
        if (p.smooth !== undefined) face.smooth = p.smooth;
        if (p.smoothColor) face.smoothColor = true;
        const color = colors?.[i];
        if (color) face.color = [color[0]!, color[1]!, color[2]!, color[3] ?? 1];
    }
    return out;
}
