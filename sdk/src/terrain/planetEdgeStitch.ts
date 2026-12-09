// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import { TERRAIN_PATCH_CELLS } from './patchTopology';
import { direction, faceOf, nodeAt, nodeRect, sphereNodeKey, type SphereNode } from './sphere';

const MAX_EDGE_LEVEL_STEP = Math.log2(TERRAIN_PATCH_CELLS);

function* sphereEdgeLevels(levels: number, node: SphereNode, drawn: ReadonlyMap<string, SphereNode>, from: number): Generator<number> {
    const { u0, v0, span } = nodeRect(levels, node);
    const u = u0 + span / 2, v = v0 + span / 2, over = span / 1024;
    const edges = [
        [u0 - over, v, node.ix], [u0 + span + over, v, node.ix + 1],
        [u, v0 - over, node.iz], [u, v0 + span + over, node.iz + 1],
    ] as const;
    for (const [eu, ev, line] of edges) {
        // The common edge must also lie on a grid line of the coarser patch.
        const last = line === 0 ? levels - 1 : node.level + 31 - Math.clz32(line & -line);
        if (last < from) {
            yield levels;
            continue;
        }
        const other = Math.abs(eu) <= 1 && Math.abs(ev) <= 1
            ? { face: node.face, u: eu, v: ev } : faceOf(...direction(node.face, eu, ev));
        let level = from;
        while (level <= last && !drawn.has(sphereNodeKey(nodeAt(levels, other.face, level, other.u, other.v)))) level++;
        yield level <= last ? level : levels;
    }
}

function sphereAncestor(node: SphereNode, level: number): SphereNode {
    const step = level - node.level;
    return { face: node.face, level, ix: node.ix >> step, iz: node.iz >> step };
}

/** Merge fine leaves where their edge is shorter than one cell of the adjacent patch. */
export function stitchableSphereCut(levels: number, cut: ReadonlyMap<string, SphereNode>): ReadonlyMap<string, SphereNode> {
    const stride = 2 ** (MAX_EDGE_LEVEL_STEP + 1);
    for (;;) {
        let coarsest = 0;
        for (const node of cut.values()) coarsest = Math.max(coarsest, node.level);
        if (coarsest <= MAX_EDGE_LEVEL_STEP) return cut;
        const parents = new Map<string, SphereNode>();
        for (const node of cut.values()) {
            const firstTooCoarse = node.level + MAX_EDGE_LEVEL_STEP + 1;
            if (firstTooCoarse > coarsest) continue;
            // Most fine patches do not touch the edge of a patch this far up the tree.
            if (node.ix % stride !== 0 && (node.ix + 1) % stride !== 0
                && node.iz % stride !== 0 && (node.iz + 1) % stride !== 0) continue;
            let required = node.level;
            for (const neighbour of sphereEdgeLevels(levels, node, cut, firstTooCoarse)) {
                if (neighbour < levels) required = Math.max(required, neighbour - MAX_EDGE_LEVEL_STEP);
            }
            if (required > node.level) {
                const parent = sphereAncestor(node, required);
                parents.set(sphereNodeKey(parent), parent);
            }
        }
        if (!parents.size) return cut;

        const next = new Map<string, SphereNode>();
        for (const node of [...cut.values(), ...parents.values()]) {
            let level = node.level + 1;
            while (level < levels && !parents.has(sphereNodeKey(sphereAncestor(node, level)))) level++;
            if (level === levels) next.set(sphereNodeKey(node), node);
        }
        cut = next;
    }
}

/** Four base-8 edge values, in the order -u, +u, -v, +v. Zero keeps the normal morph,
 * one keeps the current grid for a finer neighbour, and higher values snap to a coarser grid. */
export function sphereEdgeMorph(levels: number, node: SphereNode, drawn: ReadonlyMap<string, SphereNode>): number {
    let packed = 0, weight = 1;
    for (const level of sphereEdgeLevels(levels, node, drawn, node.level)) {
        // A neighbour without a leaf at this level or any parent has smaller leaves along the edge.
        const mode = level === levels ? 1 : level === node.level ? 0 : level - node.level + 1;
        packed += mode * weight;
        weight *= 8;
    }
    return packed;
}
