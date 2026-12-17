// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    clusterLod.ts
 * @brief   Cut a dense static mesh into a hierarchy of triangle clusters a view can pick from piece by piece.
 *
 *          Neighbouring clusters are grouped, each group is halved with its shared border held still, and the result is
 *          split again as the next level. Every cluster of a group shares the group's bounds, so a group swaps for its
 *          simplified form as a whole, and the held border makes the swap meet its neighbours exactly.
 */
import { MeshoptClusterizer, MeshoptSimplifier } from 'meshoptimizer';
import type { MeshData } from 'esengine';
import { canSimplify, simplifierStreams } from './meshSimplify';

export const CLUSTER_MAX_TRIANGLES = 128;
/** Above what 128 triangles of a closed surface need. */
const CLUSTER_MAX_VERTICES = 192;
/** A group that keeps more than this share of its triangles was not simplified: its clusters stay as they are. */
const STUCK_SHARE = 0.85;
/**
 * Four pairing rounds make groups of up to sixteen. A small group's held border is long for its area: on a 1.4M-triangle
 * model, groups of four needed 0.3 of the radius in error to reach the size groups of sixteen reach at 0.01.
 */
const PAIRING_ROUNDS = 4;
/** Includes the lone clusters merged in after the pairing rounds. */
const GROUP_MAX_CLUSTERS = 24;
/**
 * A full attribute swing's cost as a share of the group's radius; the simplifier adds attribute error to distance, so it
 * must be in mesh units. Small because fine shading is the normal map's job: on a 1.4M-triangle model 0.05 kept 3% of
 * the triangles near with 3.5% of pixels off by over a tenth, while 2 cut that to 0.3% for 2x triangles near, 10x far.
 */
const ATTRIBUTE_SHARE = 0.05;
/** Its own sphere and error, then its group's. */
export const CLUSTER_BOUNDS_FLOATS = 10;

/**
 * A mesh as clusters at every level of detail. `indices.subarray(0, leafIndexCount)` is level 0, the source triangles
 * reordered; the simplified levels after it name the same vertices, since a collapse keeps whole vertices.
 */
export interface ClusterLod {
    indices: Uint32Array;
    /** Two per cluster: first index and index count in `indices`. */
    ranges: Uint32Array;
    /**
     * Per cluster: centre xyz, radius and error of the cluster, then of the group that replaces it. A cluster nothing
     * replaces has `Infinity` for its group's error.
     */
    bounds: Float32Array;
    clusterCount: number;
    leafIndexCount: number;
    /** Levels built, level 0 included. */
    levels: number;
}

interface Sphere { x: number; y: number; z: number; radius: number; error: number }

interface Cluster {
    indices: Uint32Array;
    self: Sphere;
    parent: Sphere | null;
}

/** Box centre and farthest point: not the smallest sphere, but always a holding one. */
function sphereOfVertices(indices: Uint32Array, positions: Float32Array): Sphere {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const i of indices) {
        const x = positions[i * 3]!, y = positions[i * 3 + 1]!, z = positions[i * 3 + 2]!;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
    let r2 = 0;
    for (const i of indices) {
        const dx = positions[i * 3]! - cx, dy = positions[i * 3 + 1]! - cy, dz = positions[i * 3 + 2]! - cz;
        r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
    }
    return { x: cx, y: cy, z: cz, radius: Math.sqrt(r2), error: 0 };
}

/**
 * Holding every sphere with the largest error keeps a group's on-screen error at or above its clusters' from any eye.
 */
function sphereOfSpheres(spheres: Sphere[]): Sphere {
    let x = 0, y = 0, z = 0, error = 0;
    for (const s of spheres) { x += s.x; y += s.y; z += s.z; error = Math.max(error, s.error); }
    x /= spheres.length; y /= spheres.length; z /= spheres.length;
    let radius = 0;
    for (const s of spheres) radius = Math.max(radius, Math.hypot(s.x - x, s.y - y, s.z - z) + s.radius);
    return { x, y, z, radius, error };
}

/** @param toSource Maps a group's compact vertex back to the mesh's, when the streams are such a copy. */
function split(indices: Uint32Array, positions: Float32Array, toSource: Uint32Array | null): Uint32Array[] {
    const built = MeshoptClusterizer.buildMeshlets(indices, positions, 3, CLUSTER_MAX_VERTICES, CLUSTER_MAX_TRIANGLES, 0);
    const out: Uint32Array[] = [];
    for (let m = 0; m < built.meshletCount; m++) {
        const { vertices, triangles } = MeshoptClusterizer.extractMeshlet(built, m);
        const cluster = new Uint32Array(triangles.length);
        for (let k = 0; k < triangles.length; k++) {
            const v = vertices[triangles[k]!]!;
            cluster[k] = toSource ? toSource[v]! : v;
        }
        if (cluster.length > 0) out.push(cluster);
    }
    return out;
}

/**
 * Edges each pair of clusters shares, by welded position, so clusters either side of a UV seam are neighbours.
 */
function sharedEdges(clusters: Cluster[], ids: number[], weld: Uint32Array, vertexCount: number): Map<number, number>[] {
    const owner = new Map<number, number>();
    const adjacency: Map<number, number>[] = ids.map(() => new Map());
    const outline = new Map<number, number>();
    ids.forEach((id, node) => {
        const tri = clusters[id]!.indices;
        outline.clear();
        for (let t = 0; t < tri.length; t += 3) {
            for (let e = 0; e < 3; e++) {
                const a = weld[tri[t + e]!]!, b = weld[tri[t + (e + 1) % 3]!]!;
                if (a === b) continue;
                const key = a < b ? a * vertexCount + b : b * vertexCount + a;
                outline.set(key, (outline.get(key) ?? 0) + 1);
            }
        }
        for (const [key, uses] of outline) {
            if (uses !== 1) continue;
            const other = owner.get(key);
            if (other === undefined) { owner.set(key, node); continue; }
            if (other === node) continue;
            adjacency[node]!.set(other, (adjacency[node]!.get(other) ?? 0) + 1);
            adjacency[other]!.set(node, (adjacency[other]!.get(node) ?? 0) + 1);
        }
    });
    return adjacency;
}

/** Heaviest edges first; each node joins one neighbour at most. */
function pair(members: number[][], adjacency: Map<number, number>[]): { members: number[][]; adjacency: Map<number, number>[] } {
    const edges: [number, number, number][] = [];
    adjacency.forEach((near, a) => { for (const [b, w] of near) if (a < b) edges.push([w, a, b]); });
    edges.sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
    const into = new Int32Array(members.length).fill(-1);
    const merged: number[][] = [];
    for (const [, a, b] of edges) {
        if (into[a]! >= 0 || into[b]! >= 0) continue;
        into[a] = into[b] = merged.length;
        merged.push([...members[a]!, ...members[b]!]);
    }
    members.forEach((m, a) => {
        if (into[a]! < 0) {
            into[a] = merged.length;
            merged.push(m);
        }
    });
    const next: Map<number, number>[] = merged.map(() => new Map());
    adjacency.forEach((near, a) => {
        for (const [b, w] of near) {
            const from = into[a]!, to = into[b]!;
            if (from !== to) next[from]!.set(to, (next[from]!.get(to) ?? 0) + w);
        }
    });
    return { members: merged, adjacency: next };
}

/**
 * A cluster left alone after pairing joins the neighbouring group it shares most with: simplified alone, its whole
 * outline is held and it gives up almost nothing.
 */
function partition(clusters: Cluster[], ids: number[], weld: Uint32Array, vertexCount: number): number[][] {
    let graph = { members: ids.map((_, node) => [node]), adjacency: sharedEdges(clusters, ids, weld, vertexCount) };
    for (let round = 0; round < PAIRING_ROUNDS; round++) graph = pair(graph.members, graph.adjacency);
    const { members, adjacency } = graph;
    const gone = new Uint8Array(members.length);
    members.forEach((m, a) => {
        if (m.length !== 1) return;
        let best = -1, bestWeight = 0;
        for (const [b, w] of adjacency[a]!) {
            if (gone[b] || members[b]!.length >= GROUP_MAX_CLUSTERS) continue;
            if (w > bestWeight) { best = b; bestWeight = w; }
        }
        if (best < 0) return;
        members[best]!.push(...m);
        gone[a] = 1;
    });
    return members.filter((_, a) => !gone[a]).map(m => m.map(node => ids[node]!));
}

/**
 * Static meshes only (bones and morphs are addressed by vertex, which a level drops), and more than a few clusters' worth.
 */
export function canClusterMesh(data: MeshData): boolean {
    return canSimplify(data) && data.indices.length / 3 > CLUSTER_MAX_TRIANGLES * 4;
}

/** Null where {@link canClusterMesh} refuses. */
export async function buildClusterLod(data: MeshData): Promise<ClusterLod | null> {
    if (!canClusterMesh(data)) return null;
    await Promise.all([MeshoptClusterizer.ready, MeshoptSimplifier.ready]);

    const { positions, attributes, attributeStride, weights } = simplifierStreams(data);
    const vertexCount = data.vertexCount;
    const weld = MeshoptSimplifier.generatePositionRemap(positions, 3);

    const clusters: Cluster[] = split(data.indices, positions, null).map(indices => ({
        indices, self: sphereOfVertices(indices, positions), parent: null,
    }));
    let leafIndexCount = 0;
    for (const c of clusters) leafIndexCount += c.indices.length;

    // Positions of clusters that stopped simplifying; later levels meet them there, so they stay locked.
    const frozen = new Uint8Array(vertexCount);
    const groupOf = new Int32Array(vertexCount);
    const shared = new Uint8Array(vertexCount);
    const local = new Int32Array(vertexCount).fill(-1);

    let level: number[] = clusters.map((_, id) => id);
    let levels = 1;
    while (level.length > 1) {
        const groups = partition(clusters, level, weld, vertexCount);

        groupOf.fill(-1);
        shared.fill(0);
        groups.forEach((group, g) => {
            for (const id of group) for (const i of clusters[id]!.indices) {
                const p = weld[i]!;
                if (groupOf[p] === -1) groupOf[p] = g;
                else if (groupOf[p] !== g) shared[p] = 1;
            }
        });

        const next: number[] = [];
        for (const group of groups) {
            let count = 0;
            for (const id of group) count += clusters[id]!.indices.length;

            // Compact per-group streams: the simplifier walks every vertex it is given, and the whole mesh per group
            // never finishes on a dense mesh.
            const toSource: number[] = [];
            const merged = new Uint32Array(count);
            let at = 0;
            for (const id of group) for (const i of clusters[id]!.indices) {
                if (local[i] === -1) { local[i] = toSource.length; toSource.push(i); }
                merged[at++] = local[i]!;
            }
            const groupPositions = new Float32Array(toSource.length * 3);
            const groupAttributes = new Float32Array(toSource.length * attributeStride);
            const lock = new Uint8Array(toSource.length);
            toSource.forEach((source, v) => {
                groupPositions.set(positions.subarray(source * 3, source * 3 + 3), v * 3);
                groupAttributes.set(attributes.subarray(source * attributeStride, (source + 1) * attributeStride), v * attributeStride);
                const p = weld[source]!;
                lock[v] = shared[p] || frozen[p] ? 1 : 0;
                local[source] = -1;
            });

            const target = Math.floor(count / 3 / 2) * 3;
            const bounds = sphereOfSpheres(group.map(id => clusters[id]!.self));
            const scale = bounds.radius * ATTRIBUTE_SHARE;
            const groupWeights = weights.map(w => w * scale);
            let [kept, error] = MeshoptSimplifier.simplifyWithAttributes(merged, groupPositions, 3, groupAttributes,
                attributeStride, groupWeights, lock, target, 3e38, ['ErrorAbsolute']);
            // A group cut into UV islands holds every seam and stops shrinking; retry free to collapse across seams,
            // the group border still locked.
            if (kept.length === 0 || kept.length > count * STUCK_SHARE) {
                [kept, error] = MeshoptSimplifier.simplifyWithAttributes(merged, groupPositions, 3, groupAttributes,
                    attributeStride, groupWeights, lock, target, 3e38, ['ErrorAbsolute', 'Permissive']);
            }
            if (kept.length === 0 || kept.length > count * STUCK_SHARE) {
                for (const id of group) for (const i of clusters[id]!.indices) frozen[weld[i]!] = 1;
                continue;
            }

            // Max, not sum: summed over a dozen levels the bound kept twice the triangles, and max already keeps a
            // level's error at or above its children's, which is all the selection needs.
            bounds.error = Math.max(bounds.error, error);
            for (const id of group) clusters[id]!.parent = bounds;
            const source = Uint32Array.from(toSource);
            for (const indices of split(kept, groupPositions, source)) {
                next.push(clusters.length);
                clusters.push({ indices, self: bounds, parent: null });
            }
        }
        if (next.length === 0) break;
        level = next;
        levels++;
    }

    let total = 0;
    for (const c of clusters) total += c.indices.length;
    const indices = new Uint32Array(total);
    const ranges = new Uint32Array(clusters.length * 2);
    const bounds = new Float32Array(clusters.length * CLUSTER_BOUNDS_FLOATS);
    let first = 0;
    clusters.forEach((c, id) => {
        indices.set(c.indices, first);
        ranges[id * 2] = first;
        ranges[id * 2 + 1] = c.indices.length;
        first += c.indices.length;
        const p = c.parent;
        bounds.set([c.self.x, c.self.y, c.self.z, c.self.radius, c.self.error,
            p ? p.x : c.self.x, p ? p.y : c.self.y, p ? p.z : c.self.z, p ? p.radius : c.self.radius, p ? p.error : Infinity],
            id * CLUSTER_BOUNDS_FLOATS);
    });
    return { indices, ranges, bounds, clusterCount: clusters.length, leafIndexCount, levels };
}

/**
 * `data` as an `.esmesh` carries a hierarchy: its own triangles in cluster order, the coarser levels beside them.
 * Null where {@link canClusterMesh} refuses.
 */
export async function withClusters(data: MeshData): Promise<MeshData | null> {
    const lod = await buildClusterLod(data);
    if (!lod) return null;
    return {
        ...data,
        indices: lod.indices.slice(0, lod.leafIndexCount),
        clusters: { coarseIndices: lod.indices.slice(lod.leafIndexCount), ranges: lod.ranges, bounds: lod.bounds },
    };
}

/**
 * The clusters a view draws: those whose own error is at most `threshold` on screen while their group's is above it.
 * `onScreen` must not shrink when the sphere grows to hold the old one or the error grows, as error over distance to
 * the sphere's surface does not.
 */
export function selectClusters(lod: ClusterLod, threshold: number,
    onScreen: (x: number, y: number, z: number, radius: number, error: number) => number): number[] {
    const b = lod.bounds;
    const out: number[] = [];
    for (let id = 0; id < lod.clusterCount; id++) {
        const at = id * CLUSTER_BOUNDS_FLOATS;
        if (onScreen(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!, b[at + 4]!) > threshold) continue;
        if (b[at + 9] !== Infinity && onScreen(b[at + 5]!, b[at + 6]!, b[at + 7]!, b[at + 8]!, b[at + 9]!) <= threshold) continue;
        out.push(id);
    }
    return out;
}
