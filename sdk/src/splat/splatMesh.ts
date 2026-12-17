// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    splatMesh.ts
 * @brief   A splat cloud as the mesh the Splat shader draws, and the back-to-front order it is drawn in.
 *
 * Each splat is four vertices at its centre that the shader pushes out to the ellipse its Gaussian covers on screen. The
 * covariance rides as three standard deviations (the normal) and three correlations (the second uv, and two bytes of the
 * vertex colour); the colour rides in the first uv as two whole numbers, so it reaches the fragment unchanged, and the
 * other two bytes of the vertex colour say which corner the vertex is.
 */
import { MeshChannel, MeshChannelType, packChannels, type MeshData } from '../asset/meshFormat';
import type { SplatCloud } from './splatFormat';
import type { SplatSkin } from './splatBind';

/** How far out a splat is drawn, in standard deviations: past it the Gaussian is under 1/255 of its opacity. */
export const SPLAT_EXTENT_SIGMAS = Math.sqrt(8);

/** The vertices of one splat, and the indices of its two triangles. */
export const SPLAT_VERTICES = 4;
export const SPLAT_INDICES = 6;

/** The narrowest a splat is kept, as a share of its widest axis: a flat one still has a covariance the shader can invert. */
const MIN_AXIS_SHARE = 1e-3;

export interface SplatMesh {
    mesh: MeshData;
    /** The centres in the mesh's units, x y z per splat: what the order is taken from. */
    centres: Float32Array;
}

/** Writes splat `s`'s two triangles at `out[at..at+6)`. */
function writeQuad(out: Uint32Array, at: number, s: number): void {
    const v = s * SPLAT_VERTICES;
    out[at] = v; out[at + 1] = v + 1; out[at + 2] = v + 2;
    out[at + 3] = v + 2; out[at + 4] = v + 1; out[at + 5] = v + 3;
}

/** Where the splats go and what moves them. @experimental */
export interface SplatMeshOptions {
    /** A column-major affine matrix the splats are carried through after scaling, into the space the mesh is drawn in. */
    place?: readonly number[];
    /** The joints and weights each splat takes (bindSplatsToSkin), for a mesh drawn by a MeshSkin. */
    skin?: SplatSkin;
}

/** `scale` is world units per metre. Null when the cloud is empty. @experimental */
export function buildSplatMesh(cloud: SplatCloud, scale: number, options: SplatMeshOptions = {}): SplatMesh | null {
    const n = cloud.count;
    if (n === 0) return null;
    const { place, skin } = options;
    if (skin && skin.joints.length !== n * 4) throw new Error(`the skin is for ${skin.joints.length / 4} splats, and the cloud holds ${n}`);
    const wideJoints = skin ? skin.jointCount > 256 : false;
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.TexCoord1, components: 2, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
        ...(skin ? [
            { semantic: MeshChannel.Joints, components: 4, type: wideJoints ? MeshChannelType.UInt16 : MeshChannelType.UInt8 },
            { semantic: MeshChannel.Weights, components: 4, type: MeshChannelType.UNorm16 },
        ] : []),
    ]);
    const at = (semantic: number): number => channels.find((c) => c.semantic === semantic)!.offset;
    const posAt = at(MeshChannel.Position) / 4, sigmaAt = at(MeshChannel.Normal) / 4, colourAt = at(MeshChannel.TexCoord0) / 4;
    const corrAt = at(MeshChannel.TexCoord1) / 4, cornerAt = at(MeshChannel.Color);
    const jointsAt = skin ? at(MeshChannel.Joints) : 0, weightsAt = skin ? at(MeshChannel.Weights) : 0;
    const vertices = new Uint8Array(n * SPLAT_VERTICES * vertexStride);
    const bytes = new DataView(vertices.buffer);
    const m = place ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const f32 = new Float32Array(vertices.buffer);
    const stride4 = vertexStride / 4;
    const indices = new Uint32Array(n * SPLAT_INDICES);
    const centres = new Float32Array(n * 3);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const { positions: p, scales: sc, rotations: q, colors: c } = cloud;
    for (let i = 0; i < n; i++) {
        const ux = p[i * 3]! * scale, uy = p[i * 3 + 1]! * scale, uz = p[i * 3 + 2]! * scale;
        const x = m[0]! * ux + m[4]! * uy + m[8]! * uz + m[12]!;
        const y = m[1]! * ux + m[5]! * uy + m[9]! * uz + m[13]!;
        const z = m[2]! * ux + m[6]! * uy + m[10]! * uz + m[14]!;
        centres[i * 3] = x; centres[i * 3 + 1] = y; centres[i * 3 + 2] = z;
        // Covariance R S S R^T, from the turn and the scales.
        const widest = Math.max(sc[i * 3]!, sc[i * 3 + 1]!, sc[i * 3 + 2]!) * scale;
        const floor = Math.max(widest * MIN_AXIS_SHARE, 1e-12);
        const sx = Math.max(sc[i * 3]! * scale, floor), sy = Math.max(sc[i * 3 + 1]! * scale, floor), sz = Math.max(sc[i * 3 + 2]! * scale, floor);
        const qx = q[i * 4]!, qy = q[i * 4 + 1]!, qz = q[i * 4 + 2]!, qw = q[i * 4 + 3]!;
        const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qw * qz), r02 = 2 * (qx * qz + qw * qy);
        const r10 = 2 * (qx * qy + qw * qz), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qw * qx);
        const r20 = 2 * (qx * qz - qw * qy), r21 = 2 * (qy * qz + qw * qx), r22 = 1 - 2 * (qx * qx + qy * qy);
        // The splat's axes, scaled, carried through the placement: A = M R S, and the covariance A A^T.
        const e00 = r00 * sx, e01 = r01 * sy, e02 = r02 * sz;
        const e10 = r10 * sx, e11 = r11 * sy, e12 = r12 * sz;
        const e20 = r20 * sx, e21 = r21 * sy, e22 = r22 * sz;
        const a0 = m[0]! * e00 + m[4]! * e10 + m[8]! * e20, a1 = m[0]! * e01 + m[4]! * e11 + m[8]! * e21, a2 = m[0]! * e02 + m[4]! * e12 + m[8]! * e22;
        const b0 = m[1]! * e00 + m[5]! * e10 + m[9]! * e20, b1 = m[1]! * e01 + m[5]! * e11 + m[9]! * e21, b2 = m[1]! * e02 + m[5]! * e12 + m[9]! * e22;
        const d0 = m[2]! * e00 + m[6]! * e10 + m[10]! * e20, d1 = m[2]! * e01 + m[6]! * e11 + m[10]! * e21, d2 = m[2]! * e02 + m[6]! * e12 + m[10]! * e22;
        const xx = a0 * a0 + a1 * a1 + a2 * a2, yy = b0 * b0 + b1 * b1 + b2 * b2, zz = d0 * d0 + d1 * d1 + d2 * d2;
        const xy = a0 * b0 + a1 * b1 + a2 * b2, xz = a0 * d0 + a1 * d1 + a2 * d2, yz = b0 * d0 + b1 * d1 + b2 * d2;
        const sigX = Math.sqrt(xx), sigY = Math.sqrt(yy), sigZ = Math.sqrt(zz);
        const rhoXY = xy / (sigX * sigY), rhoXZ = xz / (sigX * sigZ), rhoYZ = Math.max(-1, Math.min(1, yz / (sigY * sigZ)));
        const yz16 = Math.round((rhoYZ * 0.5 + 0.5) * 65535);
        const reach = SPLAT_EXTENT_SIGMAS;
        if (x - sigX * reach < min[0]) min[0] = x - sigX * reach; if (x + sigX * reach > max[0]) max[0] = x + sigX * reach;
        if (y - sigY * reach < min[1]) min[1] = y - sigY * reach; if (y + sigY * reach > max[1]) max[1] = y + sigY * reach;
        if (z - sigZ * reach < min[2]) min[2] = z - sigZ * reach; if (z + sigZ * reach > max[2]) max[2] = z + sigZ * reach;
        const rg = c[i * 4]! * 256 + c[i * 4 + 1]!, ba = c[i * 4 + 2]! * 256 + c[i * 4 + 3]!;
        for (let k = 0; k < SPLAT_VERTICES; k++) {
            const v = i * SPLAT_VERTICES + k;
            const o = v * stride4;
            f32[o + posAt] = x; f32[o + posAt + 1] = y; f32[o + posAt + 2] = z;
            f32[o + sigmaAt] = sigX; f32[o + sigmaAt + 1] = sigY; f32[o + sigmaAt + 2] = sigZ;
            f32[o + colourAt] = rg; f32[o + colourAt + 1] = ba;
            f32[o + corrAt] = rhoXY; f32[o + corrAt + 1] = rhoXZ;
            const cb = v * vertexStride + cornerAt;
            vertices[cb] = k & 1 ? 255 : 0;
            vertices[cb + 1] = k & 2 ? 255 : 0;
            vertices[cb + 2] = yz16 >> 8;
            vertices[cb + 3] = yz16 & 255;
            if (skin) {
                const vb = v * vertexStride;
                for (let j = 0; j < 4; j++) {
                    const joint = skin.joints[i * 4 + j]!;
                    if (wideJoints) bytes.setUint16(vb + jointsAt + j * 2, joint, true);
                    else vertices[vb + jointsAt + j] = joint;
                    bytes.setUint16(vb + weightsAt + j * 2, Math.round(skin.weights[i * 4 + j]! * 65535), true);
                }
            }
        }
        writeQuad(indices, i * SPLAT_INDICES, i);
    }
    const mesh: MeshData = { channels, vertexStride, vertexCount: n * SPLAT_VERTICES, vertices, indices, aabbMin: min, aabbMax: max };
    if (skin) mesh.inverseBindMatrices = skin.inverseBindMatrices;
    return { mesh, centres };
}

/** Reused between sorts of clouds of one size, so a sort a frame allocates nothing. */
export class SplatSorter {
    private keys_ = new Uint16Array(0);
    private depth_ = new Float32Array(0);
    private readonly counts_ = new Uint32Array(65536);

    /**
     * The splats' triangles from the farthest to the nearest along `forward` (the view's direction, in the mesh's own space) from
     * `eye`, into `out` (6 indices a splat). A counting sort on 16-bit depths: splats closer than 1/65536 of the cloud's depth
     * keep their file order.
     */
    sort(centres: Float32Array, eye: readonly [number, number, number], forward: readonly [number, number, number], out: Uint32Array): void {
        const n = centres.length / 3;
        if (this.depth_.length < n) { this.depth_ = new Float32Array(n); this.keys_ = new Uint16Array(n); }
        const depth = this.depth_, keys = this.keys_, counts = this.counts_;
        let lo = Infinity, hi = -Infinity;
        const [ex, ey, ez] = eye, [fx, fy, fz] = forward;
        for (let i = 0; i < n; i++) {
            const d = (centres[i * 3]! - ex) * fx + (centres[i * 3 + 1]! - ey) * fy + (centres[i * 3 + 2]! - ez) * fz;
            depth[i] = d;
            if (d < lo) lo = d;
            if (d > hi) hi = d;
        }
        const k = hi > lo ? 65535 / (hi - lo) : 0;
        counts.fill(0);
        // The far end first: the largest depth takes key 0.
        for (let i = 0; i < n; i++) {
            const key = Math.min(65535, Math.floor((hi - depth[i]!) * k));
            keys[i] = key;
            counts[key]!++;
        }
        let run = 0;
        for (let b = 0; b < 65536; b++) { const c = counts[b]!; counts[b] = run; run += c; }
        for (let i = 0; i < n; i++) writeQuad(out, counts[keys[i]!]!++ * SPLAT_INDICES, i);
    }
}
