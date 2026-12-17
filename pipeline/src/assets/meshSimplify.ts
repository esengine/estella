// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    meshSimplify.ts
 * @brief   Simplify static meshes while preserving vertex channels and bounded surface error.
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { MeshChannel, MeshChannelType, type MeshData } from 'esengine';

export interface SimplifyOptions {
    /** Share of the triangles to keep, in (0, 1); more are kept where the error limit stops the collapse first. */
    ratio: number;
    /** Maximum surface error, relative to mesh extent unless flags include ErrorAbsolute. */
    maxError?: number;
    /** Far levels may use `Permissive` and `Prune`; a near level keeps `LockBorder` (the default), where a gap would show. */
    flags?: SimplifierFlag[];
}

export type SimplifierFlag = 'LockBorder' | 'Sparse' | 'ErrorAbsolute' | 'Prune' | 'Regularize' | 'Permissive' | 'RegularizeLight';

export interface Simplified {
    data: MeshData;
    triangles: number;
    /** Measured error in the same units as maxError. */
    error: number;
}

/** A UV seam distorts the texture, so it counts full; a normal is allowed more give. */
const NORMAL_WEIGHT = 0.5;
const UV_WEIGHT = 1.0;

const floatChannel = (data: MeshData, semantic: number, components: number) =>
    data.channels.find((c) => c.semantic === semantic && c.components >= components
        && c.type === MeshChannelType.Float32);

/** Skinned and morphing meshes keep one level of detail: both address vertices by index. */
export function canSimplify(data: MeshData): boolean {
    if (data.morph || data.inverseBindMatrices) return false;
    if (data.channels.some((c) => c.semantic === MeshChannel.Joints || c.semantic === MeshChannel.Weights)) return false;
    return !!floatChannel(data, MeshChannel.Position, 3) && data.indices.length >= 3;
}

/** Null where it cannot be made cheaper (skinned, morphing, already within the budget). */
export async function simplifyMesh(data: MeshData, options: SimplifyOptions): Promise<Simplified | null> {
    if (!canSimplify(data)) return null;
    return collapse(data, options);
}

/**
 * For {@link reduceMesh}. Skinned meshes qualify, since a collapse keeps whole vertices with their joints and weights;
 * morphing ones do not, since their deltas are addressed by vertex index.
 */
export function canReduce(data: MeshData): boolean {
    if (data.morph) return false;
    return !!floatChannel(data, MeshChannel.Position, 3) && data.indices.length >= 3;
}

/**
 * Cuts a far too dense import to about `ratio` of its triangles, the budget deciding rather than an error limit. Seams
 * are kept where that still reaches the budget and crossed where not. Null where nothing was taken out.
 */
export async function reduceMesh(data: MeshData, ratio: number): Promise<Simplified | null> {
    if (!canReduce(data) || ratio >= 1) return null;
    const target = data.indices.length / 3 * ratio;
    const kept = await collapse(data, { ratio, maxError: 1, flags: [] });
    if (kept && kept.triangles <= target * 1.25) return kept;
    const crossed = await collapse(data, { ratio, maxError: 1, flags: ['Permissive'] });
    return crossed && (!kept || crossed.triangles < kept.triangles) ? crossed : kept;
}

export interface SimplifierStreams {
    positions: Float32Array;
    /** Normal, UV sets and colour, whichever the mesh carries. */
    attributes: Float32Array;
    attributeStride: number;
    /** One weight per attribute float. */
    weights: number[];
}

/** `data` must carry a float position ({@link canReduce}). */
export function simplifierStreams(data: MeshData): SimplifierStreams {
    const { vertexCount, vertexStride } = data;
    const view = new DataView(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength);
    const position = floatChannel(data, MeshChannel.Position, 3)!;
    const normal = floatChannel(data, MeshChannel.Normal, 3);
    const uv = floatChannel(data, MeshChannel.TexCoord0, 2);
    const uv1 = floatChannel(data, MeshChannel.TexCoord1, 2);
    const color = data.channels.find(c => c.semantic === MeshChannel.Color && c.components >= 3
        && (c.type === MeshChannelType.Float32 || c.type === MeshChannelType.UNorm8));

    const positions = new Float32Array(vertexCount * 3);
    const attributeStride = (normal ? 3 : 0) + (uv ? 2 : 0) + (uv1 ? 2 : 0) + (color?.components ?? 0);
    const attributes = new Float32Array(vertexCount * attributeStride);
    for (let v = 0; v < vertexCount; v++) {
        const at = v * vertexStride;
        for (let k = 0; k < 3; k++) positions[v * 3 + k] = view.getFloat32(at + position.offset + k * 4, true);
        let a = v * attributeStride;
        if (normal) for (let k = 0; k < 3; k++) attributes[a++] = view.getFloat32(at + normal.offset + k * 4, true);
        if (uv) for (let k = 0; k < 2; k++) attributes[a++] = view.getFloat32(at + uv.offset + k * 4, true);
        if (uv1) for (let k = 0; k < 2; k++) attributes[a++] = view.getFloat32(at + uv1.offset + k * 4, true);
        if (color) for (let k = 0; k < color.components; k++) {
            attributes[a++] = color.type === MeshChannelType.UNorm8 ? view.getUint8(at + color.offset + k) / 255
                : view.getFloat32(at + color.offset + k * 4, true);
        }
    }
    const weights = [...(normal ? [NORMAL_WEIGHT, NORMAL_WEIGHT, NORMAL_WEIGHT] : []),
                     ...(uv ? [UV_WEIGHT, UV_WEIGHT] : []), ...(uv1 ? [UV_WEIGHT, UV_WEIGHT] : []),
                     ...Array<number>(color?.components ?? 0).fill(1)];
    return { positions, attributes, attributeStride, weights };
}

async function collapse(data: MeshData, options: SimplifyOptions): Promise<Simplified | null> {
    await MeshoptSimplifier.ready;

    const { vertexCount, vertexStride } = data;
    const { positions, attributes, attributeStride, weights } = simplifierStreams(data);

    const triangles = data.indices.length / 3;
    const targetTriangles = Math.max(1, Math.floor(triangles * options.ratio));
    if (targetTriangles >= triangles) return null;
    const flags = options.flags ?? ['LockBorder'];
    const [kept, error] = attributeStride > 0
        ? MeshoptSimplifier.simplifyWithAttributes(data.indices, positions, 3, attributes, attributeStride, weights,
            null, targetTriangles * 3, options.maxError ?? 0.05, flags)
        : MeshoptSimplifier.simplify(data.indices, positions, 3, targetTriangles * 3, options.maxError ?? 0.05, flags);
    if (kept.length === 0 || kept.length >= data.indices.length) return null;

    const remap = new Int32Array(vertexCount).fill(-1);
    let used = 0;
    for (const i of kept) if (remap[i] < 0) remap[i] = used++;
    const vertices = new Uint8Array(used * vertexStride);
    for (let v = 0; v < vertexCount; v++) {
        const to = remap[v];
        if (to >= 0) vertices.set(data.vertices.subarray(v * vertexStride, (v + 1) * vertexStride), to * vertexStride);
    }
    const indices = new Uint32Array(kept.length);
    for (let i = 0; i < kept.length; i++) indices[i] = remap[kept[i]!]!;

    return {
        // A source cluster hierarchy names triangles that no longer exist.
        data: { ...data, vertexCount: used, vertices, indices, clusters: undefined },
        triangles: indices.length / 3,
        error,
    };
}

/**
 * The one far-proxy policy both a build and the editor's Play use, so Play shows the proxy the package ships. Free to
 * cross seams, within `maxWorldError` world units.
 */
export async function simplifyFarProxyMesh(data: MeshData, ratio: number, maxWorldError: number): Promise<MeshData> {
    return (await simplifyMesh(data, { ratio, maxError: maxWorldError, flags: ['ErrorAbsolute', 'Permissive'] }))?.data ?? data;
}
