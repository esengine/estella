// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import type { PageTable } from './pages';
import { sphereNodeKey, type SphereNode } from './sphere';

export interface PlanetPageCut {
    /** The distance-selected cut that the atlas should load. */
    target: ReadonlyMap<string, SphereNode>;
    /** A complete cut for the same selection, with a common minimum level. */
    ready: ReadonlyMap<string, SphereNode>;
    wanted: ReadonlyMap<string, SphereNode>;
}

export interface PlanetPageCutCache {
    selection?: { table: PageTable; revision: number; chosen: readonly SphereNode[]; levels: number; cut: PlanetPageCut };
}

/** A partially resident cut can join nodes at distances where their morph ranges do not meet. */
export function resolvePlanetPageCut(table: PageTable, chosen: readonly SphereNode[], levels: number,
                                     cache: PlanetPageCutCache): PlanetPageCut {
    const previous = cache.selection;
    if (previous?.table === table && previous.revision === table.revision
        && previous.chosen === chosen && previous.levels === levels) return previous.cut;

    const target = new Map<string, SphereNode>();
    for (const node of chosen) target.set(sphereNodeKey(node), node);
    const wanted = new Map<string, SphereNode>();
    let ready = target;
    for (let floor = 0; floor < levels; floor++) {
        let complete = true;
        for (const [key, node] of ready) {
            const page = table.get(key);
            if (!page) complete = false;
            if (!page || page.stale) wanted.set(key, node);
        }
        if (complete) break;

        // Raising the finest level uniformly is another valid distance-selected cut.
        // Keep requesting the finer pages while this coarser cut is displayed.
        const next = new Map<string, SphereNode>();
        if (floor + 1 < levels) {
            for (const [key, node] of ready) {
                if (node.level > floor) next.set(key, node);
                else {
                    const parent = { face: node.face, level: floor + 1, ix: node.ix >> 1, iz: node.iz >> 1 };
                    next.set(sphereNodeKey(parent), parent);
                }
            }
        }
        ready = next;
    }

    const cut = { target, ready, wanted };
    cache.selection = { table, revision: table.revision, chosen, levels, cut };
    return cut;
}

/** Keep the finer previous cut when its pages and the new cut's working set fit together. */
export function canHoldPlanetPageCut(table: PageTable, cut: PlanetPageCut, previous: ReadonlyMap<string, SphereNode>): boolean {
    if (cut.ready === cut.target || previous.size <= cut.ready.size) return false;
    const required = new Set(cut.target.keys());
    for (const key of cut.wanted.keys()) required.add(key);
    for (const key of cut.ready.keys()) required.add(key);
    for (const key of previous.keys()) {
        if (!table.get(key)) return false;
        required.add(key);
    }
    return required.size <= table.capacity;
}
