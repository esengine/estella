// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    regions.ts
 * @brief   Cut the walkable spans into regions — connected patches that a single
 *          simple outline can describe.
 *
 * Monotone partitioning yields regions with no holes, so the contour tracer is one walk around one boundary. The
 * price is less round polygons, against partitioners that need a hole-stitching stage.
 */

import { NAV_AREA_NULL } from './heightfield';
import type { NavCompactField } from './compact';

/** A sweep that touched more than one region behind it inherits none. */
const AMBIGUOUS = -1;

interface Sweep {
    /** Region behind this run, or {@link AMBIGUOUS} when there was more than one. */
    nei: number;
    /** How many of this run's spans touch `nei`. */
    ns: number;
    /** Decided at the end of the row. */
    id: number;
}

/**
 * Fills `chf.regs` and returns how many ids were handed out; 0 is "no region". `minRegionArea` is in spans: an
 * isolated patch smaller than that is a voxel artefact.
 */
export function buildRegionsMonotone(chf: NavCompactField, minRegionArea: number, border = 0): number {
    const { width: w, depth: d } = chf;
    const regs = chf.regs;
    regs.fill(0);

    let nextId = 1;
    const sweeps: Sweep[] = [];
    const prev = new Map<number, number>();

    for (let z = 0; z < d; z++) {
        prev.clear();
        let rid = 1;
        for (let x = 0; x < w; x++) {
            const c = x + z * w;
            const start = chf.cellIndex[c]!;
            const end = start + chf.cellCount[c]!;
            for (let i = start; i < end; i++) {
                if (chf.areas[i] === NAV_AREA_NULL) continue;

                let sweepId = 0;
                const back = chf.neighbourSpan(x, z, i, 0);
                if (back >= 0 && chf.areas[back] === chf.areas[i] && regs[back]! > 0) {
                    sweepId = regs[back]!;
                }
                if (sweepId === 0) {
                    sweepId = rid++;
                    sweeps[sweepId] = { nei: 0, ns: 0, id: 0 };
                }

                const under = chf.neighbourSpan(x, z, i, 3);
                if (under >= 0 && regs[under]! > 0 && chf.areas[under] === chf.areas[i]) {
                    const nr = regs[under]!;
                    const sweep = sweeps[sweepId]!;
                    if (sweep.nei === 0 || sweep.nei === nr) {
                        sweep.nei = nr;
                        sweep.ns++;
                        prev.set(nr, (prev.get(nr) ?? 0) + 1);
                    } else {
                        sweep.nei = AMBIGUOUS;
                    }
                }

                regs[i] = sweepId;
            }
        }

        // A run inherits only when it covers the whole run behind it; otherwise the region would be a hole-prone Y.
        for (let i = 1; i < rid; i++) {
            const sweep = sweeps[i]!;
            sweep.id = sweep.nei > 0 && prev.get(sweep.nei) === sweep.ns ? sweep.nei : nextId++;
        }

        for (let x = 0; x < w; x++) {
            const c = x + z * w;
            const start = chf.cellIndex[c]!;
            const end = start + chf.cellCount[c]!;
            for (let i = start; i < end; i++) {
                const r = regs[i]!;
                if (r > 0 && r < rid) regs[i] = sweeps[r]!.id;
            }
        }
    }

    removeSmallRegions(chf, nextId, minRegionArea, border);
    return nextId;
}

/**
 * Size is judged over the whole connected group of regions: a room the sweep cut in six is not six islands. In a
 * tile (`border` > 0) a group reaching the edge is kept, since it goes on in the next tile.
 */
function removeSmallRegions(chf: NavCompactField, regionCount: number, minRegionArea: number, border = 0): void {
    if (minRegionArea <= 0) return;
    const { width: w, depth: d } = chf;
    const spanCount = new Int32Array(regionCount);
    const linked: Set<number>[] = Array.from({ length: regionCount }, () => new Set<number>());
    const atEdge = new Uint8Array(regionCount);

    for (let z = 0; z < d; z++) {
        for (let x = 0; x < w; x++) {
            const c = x + z * w;
            const start = chf.cellIndex[c]!;
            const end = start + chf.cellCount[c]!;
            for (let i = start; i < end; i++) {
                const r = chf.regs[i]!;
                if (r === 0) continue;
                spanCount[r]!++;
                if (border > 0 && (x === border || z === border || x === w - border - 1 || z === d - border - 1)) atEdge[r] = 1;
                for (let dir = 0; dir < 4; dir++) {
                    const ni = chf.neighbourSpan(x, z, i, dir);
                    if (ni < 0) continue;
                    const nr = chf.regs[ni]!;
                    if (nr !== 0 && nr !== r) linked[r]!.add(nr);
                }
            }
        }
    }

    const visited = new Uint8Array(regionCount);
    const doomed = new Set<number>();
    for (let r = 1; r < regionCount; r++) {
        if (visited[r] || spanCount[r] === 0) continue;
        const group: number[] = [];
        const stack = [r];
        visited[r] = 1;
        let total = 0;
        let reachesEdge = false;
        while (stack.length) {
            const cur = stack.pop()!;
            group.push(cur);
            total += spanCount[cur]!;
            if (atEdge[cur]) reachesEdge = true;
            for (const nr of linked[cur]!) {
                if (visited[nr]) continue;
                visited[nr] = 1;
                stack.push(nr);
            }
        }
        if (total < minRegionArea && !reachesEdge) for (const g of group) doomed.add(g);
    }

    if (doomed.size === 0) return;
    for (let i = 0; i < chf.spanCount; i++) {
        if (doomed.has(chf.regs[i]!)) chf.regs[i] = 0;
    }
}
