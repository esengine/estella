// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    placement.ts
 * @brief   Where a scene document places each entity, for a bake.
 *
 * Every collector (the editor's and the command line's) reads placement through here, so two doors into one bake give
 * one answer, to the bit, and agree on whether it is stale. The rule is the frame's (TransformSystem): a child's matrix
 * is its parent's times its own, a root without a Transform is identity, and a folder without one passes its parent's on.
 */

import { composeTRS, multiplyAffine } from '../math/mat4';
import type { BakeComponentLike } from './mobility';

/** An entity as a scene document states it. */
export interface BakeEntityLike {
    id: number;
    parent?: number | null;
    components?: readonly BakeComponentLike[];
}

/** Where one entity stands: its world matrix (column-major) and, for a light, where it is and how it is turned. */
export interface BakePlacement {
    matrix: number[];
    position: [number, number, number];
    rotation: { x: number; y: number; z: number; w: number };
}

type Vec = { x?: number; y?: number; z?: number; w?: number };

// The Transform component's fields are float32, so the bake composes what the frame composes.
const f = (v: number | undefined, fallback: number): number => Math.fround(typeof v === 'number' ? v : fallback);

function localMatrix(data: { position?: Vec; rotation?: Vec; scale?: Vec }): number[] {
    const p = data.position ?? {}, q = data.rotation ?? {}, s = data.scale ?? {};
    return composeTRS({ x: f(p.x, 0), y: f(p.y, 0), z: f(p.z, 0) },
                      { x: f(q.x, 0), y: f(q.y, 0), z: f(q.z, 0), w: f(q.w, 1) },
                      { x: f(s.x, 1), y: f(s.y, 1), z: f(s.z, 1) });
}

/** The rotation of a matrix's upper 3x3 with its scale taken out. */
function rotationOf(m: readonly number[]): BakePlacement['rotation'] {
    const len = (i: number): number => Math.hypot(m[i]!, m[i + 1]!, m[i + 2]!) || 1;
    const sx = len(0), sy = len(4), sz = len(8);
    const r00 = m[0]! / sx, r10 = m[1]! / sx, r20 = m[2]! / sx;
    const r01 = m[4]! / sy, r11 = m[5]! / sy, r21 = m[6]! / sy;
    const r02 = m[8]! / sz, r12 = m[9]! / sz, r22 = m[10]! / sz;
    const trace = r00 + r11 + r22;
    if (trace > 0) {
        const s = 0.5 / Math.sqrt(trace + 1);
        return { w: 0.25 / s, x: (r21 - r12) * s, y: (r02 - r20) * s, z: (r10 - r01) * s };
    }
    if (r00 > r11 && r00 > r22) {
        const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
        return { w: (r21 - r12) / s, x: 0.25 * s, y: (r01 + r10) / s, z: (r02 + r20) / s };
    }
    if (r11 > r22) {
        const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
        return { w: (r02 - r20) / s, x: (r01 + r10) / s, y: 0.25 * s, z: (r12 + r21) / s };
    }
    const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
    return { w: (r10 - r01) / s, x: (r02 + r20) / s, y: (r12 + r21) / s, z: 0.25 * s };
}

/**
 * Every entity's placement, resolved through the document's hierarchy. A root's placement is its own Transform exactly
 * (its rotation as authored), so a flat scene places as it always has.
 */
export function bakePlacements(entities: readonly BakeEntityLike[]): Map<number, BakePlacement> {
    const byId = new Map(entities.map((e) => [e.id, e]));
    const matrices = new Map<number, number[] | null>();
    const out = new Map<number, BakePlacement>();
    const matrixOf = (id: number, depth = 0): number[] | null => {
        if (matrices.has(id)) return matrices.get(id)!;
        const entity = byId.get(id);
        const tf = entity?.components?.find((c) => c.type === 'Transform')?.data as Parameters<typeof localMatrix>[0] | undefined;
        const parent = entity?.parent;
        // A cycle or a parent the document does not hold is a root.
        const above = parent != null && byId.has(parent) && depth < entities.length ? matrixOf(parent, depth + 1) : null;
        const local = tf ? localMatrix(tf) : null;
        const matrix = local ? (above ? multiplyAffine(above, local) : local) : above;
        matrices.set(id, matrix);
        return matrix;
    };
    for (const entity of entities) {
        const tf = entity.components?.find((c) => c.type === 'Transform')?.data as { rotation?: Vec } | undefined;
        const matrix = matrixOf(entity.id) ?? composeTRS({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 1, y: 1, z: 1 });
        const root = entity.parent == null || !byId.has(entity.parent);
        const q = tf?.rotation ?? {};
        out.set(entity.id, {
            matrix,
            position: [matrix[12]!, matrix[13]!, matrix[14]!],
            rotation: root ? { x: f(q.x, 0), y: f(q.y, 0), z: f(q.z, 0), w: f(q.w, 1) } : rotationOf(matrix),
        });
    }
    return out;
}
