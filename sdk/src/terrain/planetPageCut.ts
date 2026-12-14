// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import type { PageTable } from './pages';
import { FACES, faceOf, nodeAt, selectSphereNodes, sphereNodeKey, type SphereNode, type SphereTreeParams } from './sphere';
import { stitchableSphereCut } from './planetEdgeStitch';

const FALLBACK_RANGES = [0.875, 0.75, 0.5, 0.25, 0.125] as const;

export interface PlanetPageSelection {
    tree: SphereTreeParams;
    eye: readonly [number, number, number];
    levels: number;
    finest: number;
    share: number;
    /** Load intermediate cuts while the target streams, when the budget reserves their pages. */
    streamAncestors?: boolean;
    nodes: readonly SphereNode[];
}

export interface PlanetPageCut {
    levels: number;
    /** The distance-selected cut that the atlas should load. */
    target: ReadonlyMap<string, SphereNode>;
    /** A complete cut for the eye, possibly with shorter LOD ranges. */
    ready: ReadonlyMap<string, SphereNode>;
    range0: number;
    /** The coarsest coverage, kept resident as the eye travels between cuts. */
    roots: ReadonlyMap<string, SphereNode>;
    wanted: ReadonlyMap<string, SphereNode>;
    /**
     * The complete cuts between what is drawn and the target, the one that needs the fewest pages first: each can be drawn as soon as its
     * pages are there, so pages asked for in this order give the ground under the eye its detail long before the far side has any.
     */
    stages: readonly ReadonlyMap<string, SphereNode>[];
}

export interface PlanetVisibleCut {
    nodes: ReadonlyMap<string, SphereNode>;
    eye: readonly [number, number, number];
    range0: number;
    lodRadius: number;
}

export interface PlanetPageCutCache {
    selection?: {
        table: PageTable;
        revision: number;
        allowFallback: boolean;
        view: PlanetPageSelection;
        fallbacks: Map<string, ReadonlyMap<string, SphereNode>>;
        cut: PlanetPageCut;
    };
}

/** Use a complete distance cut so neighbouring patches morph with the same ranges. */
export function resolvePlanetPageCut(table: PageTable, view: PlanetPageSelection,
                                     cache: PlanetPageCutCache, allowFallback = true): PlanetPageCut {
    const previous = cache.selection;
    const sameView = previous?.view === view;
    const revision = table.revision;
    const samePages = previous?.table === table && previous.revision === revision;
    if (sameView && samePages && previous.allowFallback === allowFallback) return previous.cut;

    const sameTarget = previous && previous.view.levels === view.levels && sameSphereNodes(previous.view.nodes, view.nodes);
    const target = sameTarget ? previous.cut.target : stitchableSphereCut(view.levels, nodeMap(view.nodes));
    const targetRange = view.tree.range0 * view.share;
    // Only a fully resident target is independent of the eye. A streaming
    // fallback still has to be selected for the new view.
    const fallbacks = sameView ? previous.fallbacks : new Map<string, ReadonlyMap<string, SphereNode>>();
    if (sameTarget && samePages && previous.cut.ready === target && previous.cut.wanted.size === 0) {
        const cut = previous.cut.range0 === targetRange ? previous.cut : { ...previous.cut, range0: targetRange };
        cache.selection = { table, revision, allowFallback, view, fallbacks, cut };
        return cut;
    }

    const wanted = new Map<string, SphereNode>();
    const roots = previous?.view.levels === view.levels ? previous.cut.roots : planetRoots(view.levels);
    const check = (nodes: ReadonlyMap<string, SphereNode>, request = true): boolean => {
        let complete = true;
        for (const [key, node] of nodes) {
            const page = table.get(key);
            if (!page) complete = false;
            if (request && (!page || page.stale)) wanted.set(key, node);
        }
        return complete;
    };
    const haveRoots = check(roots);
    let range0 = targetRange;
    let ready = target;
    const stages: ReadonlyMap<string, SphereNode>[] = [];
    if (!check(target)) {
        ready = haveRoots ? roots : new Map();
        // A replacement atlas can wait for its target because another atlas is still drawn.
        if (allowFallback && target.size > roots.size) {
            // Shrinking the range lets the far side fall back without hiding fine ground near the eye.
            // When ancestors have no reserved slots, keep room for every page of the next cut.
            const required = view.streamAncestors === false ? new Set([...roots.keys(), ...target.keys()]) : null;
            const draws = (scale: number, finest: number): boolean => {
                const nextRange = targetRange * scale, id = `${scale}:${finest}`;
                let candidate = fallbacks.get(id);
                if (!candidate) {
                    const nodes = selectSphereNodes({ ...view.tree, range0: nextRange }, ...view.eye, view.levels, finest);
                    candidate = stitchableSphereCut(view.levels, nodeMap(nodes));
                    fallbacks.set(id, candidate);
                }
                if (!check(candidate, required === null)
                    || (required && new Set([...required, ...candidate.keys()]).size > table.capacity)) {
                    stages.unshift(candidate);
                    return false;
                }
                ready = candidate;
                range0 = nextRange;
                return true;
            };
            if (!FALLBACK_RANGES.some(scale => draws(scale, view.finest))) {
                // Every cut above needs the finest patch under the eye, the last of a chain of pages from the root down.
                // Until it is there the ground is drawn as fine as the chain has got.
                const shortest = FALLBACK_RANGES[FALLBACK_RANGES.length - 1]!;
                for (let finest = view.finest + 1; finest < view.levels - 1; finest++) if (draws(shortest, finest)) break;
            }
        }
    }
    // Nothing is drawn before every root is there.
    if (!haveRoots) stages.unshift(roots);
    const cut = { levels: view.levels, target, ready, range0, roots, wanted, stages };
    cache.selection = { table, revision, allowFallback, view, fallbacks, cut };
    return cut;
}

function sameSphereNodes(a: readonly SphereNode[], b: readonly SphereNode[]): boolean {
    return a === b || (a.length === b.length && a.every((node, i) => {
        const next = b[i]!;
        return node.face === next.face && node.level === next.level && node.ix === next.ix && node.iz === next.iz;
    }));
}

function nodeMap(nodes: readonly SphereNode[]): ReadonlyMap<string, SphereNode> {
    const map = new Map<string, SphereNode>();
    for (const node of nodes) map.set(sphereNodeKey(node), node);
    return map;
}

function planetRoots(levels: number): ReadonlyMap<string, SphereNode> {
    const roots = new Map<string, SphereNode>();
    for (let face = 0; face < FACES.length; face++) {
        const root = { face, level: levels - 1, ix: 0, iz: 0 };
        roots.set(sphereNodeKey(root), root);
    }
    return roots;
}

/** Decide which complete cut has the finer patch under this eye. */
function finerUnderEye(previous: ReadonlyMap<string, SphereNode>, ready: ReadonlyMap<string, SphereNode>,
                       levels: number, eye: readonly [number, number, number]): boolean {
    const { face, u, v } = faceOf(...eye);
    for (let level = levels - 1; level >= 0; level--) {
        const key = sphereNodeKey(nodeAt(levels, face, level, u, v));
        if (previous.has(key)) return false;
        if (ready.has(key)) return true;
    }
    return false;
}

/** Keep nearby detail during streaming while both cuts fit in the atlas. */
export function canHoldPlanetPageCut(table: PageTable, cut: PlanetPageCut, previous: PlanetVisibleCut,
                                    eye: readonly [number, number, number]): boolean {
    if (cut.ready === cut.target || cut.ready === previous.nodes || !previous.nodes.size) return false;
    // The finest LOD range can be much shorter than the resident patch. Use
    // actual coverage at the new eye to decide whether that detail is useful.
    if (cut.ready.size && !finerUnderEye(previous.nodes, cut.ready, cut.levels, eye)) return false;
    const required = new Set(cut.target.keys());
    for (const key of cut.roots.keys()) required.add(key);
    for (const key of cut.wanted.keys()) required.add(key);
    for (const key of cut.ready.keys()) required.add(key);
    for (const key of previous.nodes.keys()) {
        if (!table.get(key)) return false;
        required.add(key);
    }
    return required.size <= table.capacity;
}
