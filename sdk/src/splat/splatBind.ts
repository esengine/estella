// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    splatBind.ts
 * @brief   Splats bound to a skinned body: each takes the joints and weights of the body's vertices nearest it.
 *
 * A capture of a person carries no skeleton. Laid over a rigged mesh of the same person, each splat is moved as the body's
 * surface beside it is: its centre, in the body's own space, takes the blend of the bones of the few vertices closest to it,
 * weighted by how close they are, so a splat between two vertices of an elbow bends as the skin between them does.
 */
import { isNormalizedChannelType, MeshChannel, MeshChannelType, type MeshData } from '../asset/meshFormat';

/** The joints and weights each splat takes, four a splat, weights summing to one. @experimental */
export interface SplatSkin {
    joints: Uint16Array;
    weights: Float32Array;
    /** How many joints the body's bind pose has: what the joint indices are below. */
    jointCount: number;
    /** The body's bind pose, 16 floats a joint, carried into the splats' mesh. */
    inverseBindMatrices: Float32Array;
}

/** How many of the body's vertices a splat takes its weights from. */
export const SPLAT_BIND_NEIGHBOURS = 4;

/** A channel of a mesh, one number a component, read as the shader reads it (normalized types as 0..1). */
export function readMeshChannel(mesh: MeshData, semantic: number): { components: number; values: Float32Array } | null {
    const channel = mesh.channels.find((c) => c.semantic === semantic);
    if (!channel) return null;
    const n = mesh.vertexCount, k = channel.components;
    const out = new Float32Array(n * k);
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
    const normalized = isNormalizedChannelType(channel.type);
    for (let v = 0; v < n; v++) {
        const base = v * mesh.vertexStride + channel.offset;
        for (let c = 0; c < k; c++) {
            let value: number;
            switch (channel.type) {
                case MeshChannelType.Float32: value = view.getFloat32(base + c * 4, true); break;
                case MeshChannelType.UNorm8: case MeshChannelType.UInt8: value = view.getUint8(base + c); break;
                case MeshChannelType.UNorm16: case MeshChannelType.UInt16: value = view.getUint16(base + c * 2, true); break;
                default: throw new Error(`a mesh channel of an unknown type ${channel.type}`);
            }
            out[v * k + c] = normalized ? value / (channel.type === MeshChannelType.UNorm8 ? 255 : 65535) : value;
        }
    }
    return { components: k, values: out };
}

/**
 * The joints and weights for splats whose centres (`centres`, x y z a splat) are given in the body mesh's own space. Throws
 * for a body that is not skinned, or whose skin is split into chunks.
 * @experimental
 */
export function bindSplatsToSkin(centres: Float32Array, body: MeshData, neighbours = SPLAT_BIND_NEIGHBOURS): SplatSkin {
    if (!body.inverseBindMatrices || body.inverseBindMatrices.length === 0) throw new Error('the body mesh is not skinned: it has no bind pose');
    if (body.skinChunks) throw new Error('the body mesh\'s skin is split into chunks (more joints than one draw carries), which splats cannot follow yet');
    const positions = readMeshChannel(body, MeshChannel.Position);
    const joints = readMeshChannel(body, MeshChannel.Joints);
    const weights = readMeshChannel(body, MeshChannel.Weights);
    if (!positions || !joints || !weights) throw new Error('the body mesh has no joints and weights on its vertices');
    const vertexCount = body.vertexCount;
    if (vertexCount === 0) throw new Error('the body mesh has no vertices');
    const p = positions.values, pk = positions.components;
    const jointCount = body.inverseBindMatrices.length / 16;

    // A grid of the body's vertices, about two to a cell.
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < vertexCount; v++) for (let c = 0; c < 3; c++) {
        const x = p[v * pk + c]!;
        if (x < lo[c]!) lo[c] = x;
        if (x > hi[c]!) hi[c] = x;
    }
    const span = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!, 1e-9);
    const res = Math.max(1, Math.min(128, Math.round(Math.cbrt(vertexCount / 2))));
    const cell = span / res;
    const dims = [0, 1, 2].map((c) => Math.max(1, Math.ceil((hi[c]! - lo[c]!) / cell) + 1));
    const cellOf = (x: number, c: number): number => Math.max(0, Math.min(dims[c]! - 1, Math.floor((x - lo[c]!) / cell)));
    const cellCount = dims[0]! * dims[1]! * dims[2]!;
    const start = new Uint32Array(cellCount + 1);
    const cellIndex = new Uint32Array(vertexCount);
    for (let v = 0; v < vertexCount; v++) {
        const id = (cellOf(p[v * pk]!, 0) * dims[1]! + cellOf(p[v * pk + 1]!, 1)) * dims[2]! + cellOf(p[v * pk + 2]!, 2);
        cellIndex[v] = id;
        start[id + 1]!++;
    }
    for (let i = 0; i < cellCount; i++) start[i + 1]! += start[i]!;
    const fill = start.slice(0, cellCount);
    const order = new Uint32Array(vertexCount);
    for (let v = 0; v < vertexCount; v++) order[fill[cellIndex[v]!]!++] = v;

    const n = centres.length / 3;
    const outJoints = new Uint16Array(n * 4);
    const outWeights = new Float32Array(n * 4);
    const k = Math.min(neighbours, vertexCount);
    const bestV = new Int32Array(k), bestD = new Float64Array(k);
    const influence = new Map<number, number>();
    const jv = joints.values, jk = joints.components, wv = weights.values, wk = weights.components;
    for (let s = 0; s < n; s++) {
        const x = centres[s * 3]!, y = centres[s * 3 + 1]!, z = centres[s * 3 + 2]!;
        bestD.fill(Infinity); bestV.fill(-1);
        const cx = cellOf(x, 0), cy = cellOf(y, 1), cz = cellOf(z, 2);
        // Rings of cells outward until the k-th nearest is closer than anything the next ring could hold.
        for (let ring = 0; ; ring++) {
            for (let ix = cx - ring; ix <= cx + ring; ix++) {
                if (ix < 0 || ix >= dims[0]!) continue;
                for (let iy = cy - ring; iy <= cy + ring; iy++) {
                    if (iy < 0 || iy >= dims[1]!) continue;
                    for (let iz = cz - ring; iz <= cz + ring; iz++) {
                        if (iz < 0 || iz >= dims[2]!) continue;
                        if (Math.max(Math.abs(ix - cx), Math.abs(iy - cy), Math.abs(iz - cz)) !== ring) continue;
                        const id = (ix * dims[1]! + iy) * dims[2]! + iz;
                        for (let o = start[id]!; o < start[id + 1]!; o++) {
                            const v = order[o]!;
                            const dx = p[v * pk]! - x, dy = p[v * pk + 1]! - y, dz = p[v * pk + 2]! - z;
                            const d = dx * dx + dy * dy + dz * dz;
                            if (d >= bestD[k - 1]!) continue;
                            let at = k - 1;
                            while (at > 0 && bestD[at - 1]! > d) { bestD[at] = bestD[at - 1]!; bestV[at] = bestV[at - 1]!; at--; }
                            bestD[at] = d; bestV[at] = v;
                        }
                    }
                }
            }
            // A vertex in a cell past this ring is at least `ring` cells away (also for a splat outside the grid, held to its edge cell).
            const reach = ring * cell;
            if (bestV[k - 1]! >= 0 && reach * reach >= bestD[k - 1]!) break;
            if (ring > Math.max(dims[0]!, dims[1]!, dims[2]!) + 1) break;
        }
        influence.clear();
        for (let i = 0; i < k; i++) {
            const v = bestV[i]!;
            if (v < 0) continue;
            // Closer vertices count for more; one the splat sits on counts for all.
            const w = 1 / (bestD[i]! + 1e-12 * span * span);
            for (let c = 0; c < Math.min(jk, wk); c++) {
                const weight = wv[v * wk + c]!;
                if (weight <= 0) continue;
                const joint = jv[v * jk + c]!;
                influence.set(joint, (influence.get(joint) ?? 0) + weight * w);
            }
        }
        const top = [...influence.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
        const sum = top.reduce((acc, [, w]) => acc + w, 0);
        for (let i = 0; i < 4; i++) {
            const [joint, weight] = top[i] ?? [0, 0];
            outJoints[s * 4 + i] = joint;
            outWeights[s * 4 + i] = sum > 0 ? weight / sum : (i === 0 ? 1 : 0);
        }
    }
    return { joints: outJoints, weights: outWeights, jointCount, inverseBindMatrices: body.inverseBindMatrices };
}
