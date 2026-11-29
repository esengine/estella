// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { NavGrid, Cell } from './NavGrid';

interface Components { labels: Int32Array; boundaries: number[][] }
interface Cache { revision: number; radii: Map<number, Components> }
const caches = new WeakMap<NavGrid, Cache>();
const fits = (grid: NavGrid, x: number, y: number, radius: number) =>
    grid.isWalkable(x, y) && (radius <= 0 || grid.clearanceAt(x, y) >= radius);

/** A failed search establishes connectivity once for subsequent requests on this map. */
export function rememberGridComponents(grid: NavGrid, radius: number): void {
    let cache = caches.get(grid);
    if (!cache || cache.revision !== grid.topologyRevision) {
        cache = { revision: grid.topologyRevision, radii: new Map() };
        caches.set(grid, cache);
    }
    if (cache.radii.has(radius)) return;
    // Bound storage when a game asks for many different body sizes.
    if (cache.radii.size >= 4) cache.radii.delete(cache.radii.keys().next().value!);
    const { width, height } = grid;
    const labels = new Int32Array(width * height), boundaries: number[][] = [];
    for (let i = 0; i < labels.length; i++) {
        if (labels[i] || !fits(grid, i % width, Math.floor(i / width), radius)) continue;
        const group = [i], boundary: number[] = [];
        boundaries.push(boundary);
        const label = boundaries.length;
        labels[i] = label;
        for (let head = 0; head < group.length; head++) {
            const at = group[head]!, x = at % width, y = Math.floor(at / width);
            let bordersBlocker = false;
            for (const next of [x > 0 ? at - 1 : -1, x + 1 < width ? at + 1 : -1,
                y > 0 ? at - width : -1, y + 1 < height ? at + width : -1]) {
                if (next < 0 || labels[next]) continue;
                if (!fits(grid, next % width, Math.floor(next / width), radius)) {
                    bordersBlocker = true;
                    continue;
                }
                labels[next] = label;
                group.push(next);
            }
            if (bordersBlocker) boundary.push(at);
        }
    }
    cache.radii.set(radius, { labels, boundaries });
}

/** Retarget a disconnected query using Manhattan or octile distance to the goal. */
export function cachedGridGoal(
    grid: NavGrid, start: Cell, goal: Cell, radius: number,
    distance: (x: number, y: number) => number,
): Cell | null {
    const cache = caches.get(grid);
    if (!cache || cache.revision !== grid.topologyRevision) return null;
    const components = cache.radii.get(radius);
    if (!components) return null;
    const startIndex = grid.index(start.x, start.y);
    const label = components.labels[startIndex]!;
    const goalLabel = components.labels[grid.index(goal.x, goal.y)]!;
    // A cramped starting cell may escape into an adjacent component; use the search.
    if (!label || !goalLabel || label === goalLabel) return null;
    const { width } = grid;
    let best = startIndex;
    let nearest = distance(start.x, start.y);
    // An interior cell can always step closer to an in-bounds target. Visit
    // boundary cells in flood-fill order to keep ties identical.
    for (const cell of components.boundaries[label - 1]!) {
        const score = distance(cell % width, Math.floor(cell / width));
        if (score < nearest) {
            nearest = score;
            best = cell;
        }
    }
    return { x: best % width, y: Math.floor(best / width) };
}
