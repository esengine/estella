// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  modelBake.ts — from polygons to the `.esmesh` a scene draws, and the report
 *        that says what came out.
 *
 *        The report exists because the caller often cannot look: a model that says
 *        "2 open edges" or "this shell is inside out" gets fixed on the next call,
 *        where the same fault in a lit picture reads as a slightly odd shadow.
 */
import { CullMode, MATERIAL_FORMAT_VERSION } from 'esengine';
import { MeshChannel, MeshChannelType, packChannels, type MeshData, type MeshMorphTargets } from '../../../sdk/src/asset/meshFormat';
import { unwrapLightmapUV } from '../../../sdk/src/lightmap/unwrap';
import { BlendMode } from '../../../sdk/src/render/blend';
import { generateTangents } from '../assets/meshTangents';
import { hairMaps, hairRig, hasCards, type HairMaps } from './hair';
import { pieceInAtlas } from './pieceAtlas';
import { triangulateFace } from './triangulate';
import { faceUvs } from './modelUv';
import { adjustWeights, bindMatrices, computeWeights, computeWornWeights, drapeRig, resolveJoints, shapeDeltas, tailRig, type ControllerIk, type RigGoal, type RigJoint, type RigSpring, type SkinWeights } from './rig';
import type { NormalBakeReport } from './normalBake';
import type { StainParams } from './stain';
import { buildPolyMesh, expandModelSource, ModelBuildError, validateModelSource, writtenStepReports, type ModelSource, type StepReport } from './modelSource';
import { treeLeafPicture, treeLook, type TreeBark } from './tree';
import { bakeTreeFar } from './treeFar';
import { rockGrainOf, type RockGrain } from './rockGrain';
import type { TreeLeaf } from './treeGrowth';
import {
    boundsOf, collectEdges, cross, dot, faceArea, faceNormal, length, normalize, sub,
    type PolyMesh, type Vec3, compact, paintAtVertices,
} from './polyMesh';

const DEFAULT_SMOOTH_ANGLE = 30;
const DEFAULT_NORMAL_SIZE = 1024;
const HEAVY_TRIANGLES = 300000;
/** How many times over a step has to multiply the triangles after a decimate before the report says it undid one. */
const REFINED_PAST_DECIMATE = 2;
export const HAIR_CUTOFF = 0.35;
const LIGHTMAP_TRIANGLES = 150000;

export interface ModelReport {
    vertices: number;
    triangles: number;
    faces: number;
    /** Separate connected pieces. A building of a body and a roof that never share a vertex is two, and that is fine. */
    shells: number;
    bounds: { min: Vec3; max: Vec3; size: Vec3; center: Vec3 };
    /** How many faces carry each tag. */
    tags: Record<string, number>;
    /** Edges with one face: a hole you can see into. */
    openEdges: number;
    /** Edges with three or more faces: something a later bevel will refuse. */
    nonManifoldEdges: number;
    /** Faces with no area, which draw nothing and shade badly beside them. */
    degenerateFaces: number;
    /** Edges whose two faces run it the same way: one of them faces the wrong way, whatever the rest of the shell does. */
    flippedEdges: number;
    /** Closed shells whose faces point inward, which render as their own inside. */
    insideOutShells: number;
    steps: StepReport[];
    /** For a rigged model: each joint, and how many vertices it moves the most. */
    joints?: Record<string, number>;
    /** What a normal map carries, once one has been baked. */
    normalBake?: NormalBakeReport;
    /** For a fractured model: how many pieces it is in. */
    pieces?: number;
    /** The findings above that are worth stopping for, as sentences. */
    warnings: string[];
}

export interface BakedModel {
    poly: PolyMesh;
    data: MeshData;
    report: ModelReport;
    /** Present on a rigged model. */
    rig?: { joints: RigJoint[]; skin: SkinWeights; ik?: readonly ControllerIk[]; goals?: readonly RigGoal[]; springs?: readonly RigSpring[] };
    /** Present on a model of hair cards: the textures they read, and where its chains start if it swings. */
    hair?: { maps: HairMaps; chainRoots?: number[] };
    /** Present where a source has shapes: three offsets per surface vertex, for each. */
    shapes?: { names: string[]; deltas: Float32Array[]; targetNormals?: Map<number, Map<number, readonly Vec3[]>> };
    /**
     * Present on a fractured model: each piece as a mesh of its own, about its own middle, with where that middle is
     * in the model. Put back at their centres they are the model; let go, they are what it breaks into.
     */
    shards?: { center: Vec3; size: Vec3; volume: number; data: MeshData }[];
    /** Present on a fractured model: the pieces in their places as one mesh, each face saying which piece it is of. `poly` is the model before the cut, which is what is drawn; this is what it is cut into, to be looked at. */
    cut?: { poly: PolyMesh; triangles: { v: [number, number, number]; face: number }[] };
    /** True where the model has leaf cards (the tree step): its faces read a sprig's picture, cut out by its alpha, which the caller writes beside it. */
    leaves?: boolean;
    /** A tree with no leaves at all: its wood reads the same picture, and its far cards are cut out by theirs. */
    bare?: boolean;
    /** The tree's mesh holds the frame its picture's relief is read in: the caller writes that relief beside the picture and names it in the material. */
    relief?: true;
    /** What the bark of a tree with leaf cards is, for whoever draws its picture. */
    bark?: TreeBark;
    /**
     * A tree with leaf cards as it is drawn far off: two cards crossed through its trunk, and the picture of the tree they show
     * (linear RGBA, from the top). Drawn with the tree's own material and this picture in place of its leaves'.
     */
    far?: { data: MeshData; width: number; height: number; rgba: Uint8Array; normal: Uint8Array };
    /** Its mesh holds what the wind reads, and this is how tall it stands and how much of the wind it takes: its material is a Tree's. */
    sway?: { height: number; wind: number };
    /** What its leaf cards show, for the same. */
    leafShape?: TreeLeaf;
    /** A rock's stone: the grain its material lays over it, drawn as a picture the caller writes beside it (rockGrain.ts). */
    grain?: RockGrain;
    /** One triangle per entry: its three positions' indices, and the face it came from. */
    triangles: { v: [number, number, number]; face: number }[];
    /** Present where a source has a normalBake: what bakeNormalMap carries, onto a mesh already unwrapped and given tangents for it. */
    detail?: { high: PolyMesh; size: number; distance?: number; smoothAngle: number; lowColors?: Uint8Array; surface?: { roughness: number; metallic: number }; occlusion?: { size?: number; reach?: number; samples?: number }; stains?: StainParams[] };
}

// ---- Report -----------------------------------------------------------------------

/** Shells as lists of faces: faces sharing a vertex are one. */
function findShells(mesh: PolyMesh): number[][] {
    const parent = mesh.positions.map((_, i) => i);
    const find = (i: number): number => {
        let at = i;
        while (parent[at] !== at) { parent[at] = parent[parent[at]!]!; at = parent[at]!; }
        return at;
    };
    for (const face of mesh.faces) for (let i = 1; i < face.v.length; i++) parent[find(face.v[i]!)] = find(face.v[0]!);
    const shells = new Map<number, number[]>();
    mesh.faces.forEach((face, f) => {
        if (face.v.length === 0) return;
        const root = find(face.v[0]!);
        const at = shells.get(root);
        if (at) at.push(f); else shells.set(root, [f]);
    });
    return [...shells.values()];
}

function signedVolume(mesh: PolyMesh, faces: readonly number[], tris: readonly [number, number, number][][]): number {
    let v = 0;
    for (const f of faces) {
        for (const [a, b, c] of tris[f]!) v += dot(mesh.positions[a]!, cross(mesh.positions[b]!, mesh.positions[c]!));
    }
    return v / 6;
}

// ---- Bake -------------------------------------------------------------------------

/** Per-corner normals: each face's, averaged with those of the faces round that vertex within @p smoothAngle. */
export function cornerNormals(mesh: PolyMesh, smoothAngle: number): Vec3[][] {
    const normals = mesh.faces.map((f) => faceNormal(mesh, f));
    const cosine = Math.cos((smoothAngle * Math.PI) / 180);
    const around = new Map<number, number[]>();
    mesh.faces.forEach((face, f) => {
        for (const v of face.v) {
            const at = around.get(v);
            if (at) at.push(f); else around.set(v, [f]);
        }
    });
    const areas = mesh.faces.map((f) => faceArea(mesh, f));
    return mesh.faces.map((face, f) => face.v.map((v, corner) => {
        if (face.cornerNormals) return face.cornerNormals[corner] as Vec3;
        if (smoothAngle <= 0 && !face.smooth) return normals[f]!;
        let sum: Vec3 = [0, 0, 0];
        for (const g of around.get(v)!) {
            const skin = face.smooth && mesh.faces[g]!.smooth;
            if (!skin && dot(normals[f]!, normals[g]!) < cosine) continue;
            const w = areas[g]!;
            sum = [sum[0] + normals[g]![0] * w, sum[1] + normals[g]![1] * w, sum[2] + normals[g]![2] * w];
        }
        return length(sum) > 0 ? normalize(sum) : normals[f]!;
    }));
}

const NO_SWAY: readonly [number, number] = [0, 0];

function toMeshData(mesh: PolyMesh, triangles: readonly [number, number, number][][], source: ModelSource, rig?: BakedModel['rig'], shapes?: BakedModel['shapes'], sway = false): MeshData {
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
        { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
        // What the wind is told of a tree's vertices, where a lightmap's uv would be: a thing that sways holds no baked light.
        ...(sway ? [{ semantic: MeshChannel.TexCoord1, components: 2, type: MeshChannelType.Float32 }] : []),
        ...(rig ? [
            { semantic: MeshChannel.Joints, components: 4, type: MeshChannelType.UInt16 },
            { semantic: MeshChannel.Weights, components: 4, type: MeshChannelType.Float32 },
        ] : []),
    ]);
    const normals = cornerNormals(mesh, source.smoothAngle ?? DEFAULT_SMOOTH_ANGLE);
    const paint = paintAtVertices(mesh);
    const uvScale = source.uvScale ?? 1;
    const seen = new Map<string, number>();
    const pos: number[] = [], nrm: number[] = [], uv: number[] = [], col: number[] = [], rides: number[] = [], source_: number[] = [], cornerOf: [number, number][] = [];
    const indices: number[] = [];
    const uvs = new Map<number, Map<number, readonly [number, number]>>();
    const vertexOf = (f: number, v: number): number => {
        const face = mesh.faces[f]!;
        const n = normals[f]![face.v.indexOf(v)]!;
        const p = mesh.positions[v]!;
        let corners = uvs.get(f);
        if (!corners) { corners = faceUvs(mesh, face, uvScale); uvs.set(f, corners); }
        const [tu, tv] = corners.get(v)!;
        const tint = face.smoothColor ? paint.get(v) ?? face.color : face.color;
        const color = (tint ?? [1, 1, 1, 1]).map((c) => Math.round(c * 255));
        const held = (sway && face.cornerSway?.[face.v.indexOf(v)]) || NO_SWAY;
        const key = `${v}|${n.map((x) => x.toFixed(4))}|${tu.toFixed(5)},${tv.toFixed(5)}|${color}${sway ? `|${held[0].toFixed(4)},${held[1].toFixed(4)}` : ''}`;
        let at = seen.get(key);
        if (at === undefined) {
            at = pos.length / 3;
            seen.set(key, at);
            pos.push(p[0], p[1], p[2]);
            nrm.push(n[0], n[1], n[2]);
            uv.push(tu, tv);
            rides.push(held[0], held[1]);
            col.push(...color);
            source_.push(v);
            cornerOf.push([f, face.v.indexOf(v)]);
        }
        return at;
    };
    triangles.forEach((tris, f) => {
        for (const [a, b, c] of tris) indices.push(vertexOf(f, a), vertexOf(f, b), vertexOf(f, c));
    });
    const vertexCount = pos.length / 3;
    const vertices = new Uint8Array(vertexCount * vertexStride);
    const view = new DataView(vertices.buffer);
    const offset = (semantic: number): number => channels.find((c) => c.semantic === semantic)!.offset;
    const [posAt, uvAt, colorAt, normalAt] = [
        offset(MeshChannel.Position), offset(MeshChannel.TexCoord0), offset(MeshChannel.Color), offset(MeshChannel.Normal),
    ];
    for (let i = 0; i < vertexCount; i++) {
        const at = i * vertexStride;
        for (let k = 0; k < 3; k++) {
            view.setFloat32(at + posAt + k * 4, pos[i * 3 + k]!, true);
            view.setFloat32(at + normalAt + k * 4, nrm[i * 3 + k]!, true);
        }
        view.setFloat32(at + uvAt, uv[i * 2]!, true);
        view.setFloat32(at + uvAt + 4, uv[i * 2 + 1]!, true);
        for (let k = 0; k < 4; k++) view.setUint8(at + colorAt + k, col[i * 4 + k]!);
        if (sway) for (let k = 0; k < 2; k++) view.setFloat32(at + offset(MeshChannel.TexCoord1) + k * 4, rides[i * 2 + k]!, true);
        if (rig) {
            const from = source_[i]! * 4;
            const [jointAt, weightAt] = [offset(MeshChannel.Joints), offset(MeshChannel.Weights)];
            for (let k = 0; k < 4; k++) {
                view.setUint16(at + jointAt + k * 2, rig.skin.joints[from + k]!, true);
                view.setFloat32(at + weightAt + k * 4, rig.skin.weights[from + k]!, true);
            }
        }
    }
    const { min, max } = boundsOf(mesh);
    return {
        channels, vertexStride, vertexCount, vertices,
        indices: new Uint32Array(indices),
        aabbMin: [...min] as [number, number, number],
        aabbMax: [...max] as [number, number, number],
        ...(rig ? { inverseBindMatrices: bindMatrices(rig.joints) } : {}),
        ...(shapes ? { morph: morphOf(mesh, shapes, source_, cornerOf, normals, source.smoothAngle ?? DEFAULT_SMOOTH_ANGLE) } : {}),
    };
}

/** Offsets for the baked vertices: positions from the surface's, normals from what the surface's corners become in that shape. */
function morphOf(mesh: PolyMesh, shapes: NonNullable<BakedModel['shapes']>, sourceOf: readonly number[], cornerOf: readonly [number, number][], rest: Vec3[][], smoothAngle: number): MeshMorphTargets {
    const count = sourceOf.length;
    const deltas = new Float32Array(shapes.names.length * count * 6);
    shapes.deltas.forEach((d, s) => {
        const moved: PolyMesh = { ...mesh, positions: mesh.positions.map((p, v) => [p[0] + d[v * 3]!, p[1] + d[v * 3 + 1]!, p[2] + d[v * 3 + 2]!]) };
        const normals = cornerNormals(moved, smoothAngle);
        const overrides = shapes.targetNormals?.get(s);
        for (let i = 0; i < count; i++) {
            const at = (s * count + i) * 6;
            const v = sourceOf[i]!;
            const [f, c] = cornerOf[i]!;
            const target = overrides?.get(f) ?? normals[f]!;
            for (let k = 0; k < 3; k++) {
                deltas[at + k] = d[v * 3 + k]!;
                deltas[at + 3 + k] = target[c]![k]! - rest[f]![c]![k]!;
            }
        }
    });
    return { names: shapes.names, hasNormals: true, deltas };
}

/** Gives the base UV the unwrap's: no two triangles share texels, so a texture can be painted for this one model. */
function copyLightmapUvToBase(mesh: MeshData): void {
    const from = mesh.channels.find((c) => c.semantic === MeshChannel.TexCoord1)!.offset;
    const to = mesh.channels.find((c) => c.semantic === MeshChannel.TexCoord0)!.offset;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
    for (let i = 0; i < mesh.vertexCount; i++) {
        const at = i * mesh.vertexStride;
        view.setFloat32(at + to, view.getFloat32(at + from, true), true);
        view.setFloat32(at + to + 4, view.getFloat32(at + from + 4, true), true);
    }
}

/**
 * Whitens a mesh's vertex colours in place, for a colour map that holds them instead: the two multiply, and painted twice
 * a colour would come out squared. Answers what they were, 4 bytes a vertex: where a map finds no surface, it falls back on them.
 */
function whitenVertexColors(mesh: MeshData): Uint8Array {
    const { offset } = mesh.channels.find((c) => c.semantic === MeshChannel.Color)!;
    const out = new Uint8Array(mesh.vertexCount * 4);
    for (let v = 0; v < mesh.vertexCount; v++) {
        const at = v * mesh.vertexStride + offset;
        out.set(mesh.vertices.subarray(at, at + 4), v * 4);
        mesh.vertices.fill(255, at, at + 4);
    }
    return out;
}

/** The mesh with the frame a normal map is read in, from the UVs and normals as stored. */
function withTangents(mesh: MeshData): MeshData {
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
    const read = (semantic: number, components: number): Float32Array => {
        const { offset } = mesh.channels.find((c) => c.semantic === semantic)!;
        const out = new Float32Array(mesh.vertexCount * components);
        for (let v = 0; v < mesh.vertexCount; v++) for (let k = 0; k < components; k++) out[v * components + k] = view.getFloat32(v * mesh.vertexStride + offset + k * 4, true);
        return out;
    };
    const tangents = generateTangents(read(MeshChannel.Position, 3), read(MeshChannel.Normal, 3), read(MeshChannel.TexCoord0, 2), mesh.indices);
    const stride = mesh.vertexStride + 16;
    const vertices = new Uint8Array(mesh.vertexCount * stride);
    const out = new DataView(vertices.buffer);
    for (let v = 0; v < mesh.vertexCount; v++) {
        vertices.set(mesh.vertices.subarray(v * mesh.vertexStride, (v + 1) * mesh.vertexStride), v * stride);
        for (let k = 0; k < 4; k++) out.setFloat32(v * stride + mesh.vertexStride + k * 4, tangents[v * 4 + k]!, true);
    }
    return {
        ...mesh, vertices, vertexStride: stride,
        channels: [...mesh.channels, { semantic: MeshChannel.Tangent, components: 4, type: MeshChannelType.Float32, offset: mesh.vertexStride }],
    };
}

/**
 * The source a tree's material is written from: cut out by its picture whether or not it said so (its leaf cards, and the cards that
 * stand for it far off), and letting light through its leaves.
 */
export function treeMaterialSource(source: ModelSource, tree: { bare?: boolean }): ModelSource {
    return { ...source, material: { ...source.material, alpha: 'cutout', cutoff: source.material?.cutoff ?? 0.35, translucency: source.material?.translucency ?? (tree.bare ? 0 : 0.6) } };
}

/**
 * The material a tree's far cards are drawn with: the tree's own, with the cards' normal map (@p normalMap, as the material names it)
 * and one side of each face drawn, since a card is two faces back to back and each is lit as the side it shows.
 */
export function treeFarMaterialDoc(source: ModelSource, tree: { bare?: boolean; sway?: { height: number; wind: number } }, normalMap: string): Record<string, unknown> {
    // Far off a trunk's foot is a few pixels: the cards stay in the opaque pass, without the fade into the ground.
    const { ground: _near, ...material } = source.material ?? {};
    return { ...modelMaterialDoc(treeMaterialSource({ ...source, material }, tree), false, { sway: tree.sway ?? null, normal: normalMap })!, cull: CullMode.Back };
}

/** The source a rock's material is written from: its own, with the grain of its stone (@p texture, as the material names it) laid over it. */
export function rockMaterialSource(source: ModelSource, grain: RockGrain, texture: string): ModelSource {
    const tuned = source.material?.detail;
    return { ...source, material: { ...source.material, detail: { texture, size: grain.size, strength: tuned?.strength ?? grain.strength, bump: tuned?.bump ?? grain.bump } } };
}

/** The furthest a tree's vertex is moved by the wind, as a share of its height: what the Tree shader stops at. */
export const TREE_SWAY_REACH = 0.15;

/** What a material has to say about a model, or null where a plain MeshRenderer says all of it. */
export function modelMaterialDoc(source: ModelSource, cullBackfaces: boolean, maps: { normal?: string | null; surface?: string | null; occlusion?: string | null; color?: string | null; emissive?: string | null; hair?: { flow: string; shift: string } | null; packed?: { occlusion?: true; glow?: true } | null; sway?: { height: number; wind: number } | null }): Record<string, unknown> | null {
    const { material } = source;
    // Ground Blend is the Model shader's and Tree Ground the Tree's: hair is drawn by a shader of its own, which has no fade.
    if (material?.ground && maps.hair) throw new ModelBuildError('material.ground fades a rock, a wall, a prop or a tree into the ground; hair is drawn by a shader of its own, which has no fade', null, null, null);
    if (maps.hair) {
        return {
            version: MATERIAL_FORMAT_VERSION,
            type: 'material',
            // Cut out and feathered by coverage, which only an unblended draw gets; both sides of a card show.
            shader: 'builtin:hair',
            blendMode: BlendMode.None,
            depthTest: true,
            depthWrite: true,
            cull: CullMode.None,
            properties: {
                u_flowMap: maps.hair.flow, u_shiftMap: maps.hair.shift,
                u_alphaCutoff: HAIR_CUTOFF, u_tipSoftness: 0.2,
                u_roughness: material?.roughness ?? 0.4, u_specular: 0.7, u_lobeGain: 0.5,
                u_shiftAmount: 0.35, u_translucency: 0.2, u_strandDiffuse: 0.45, u_rootDark: 0,
                u_clumpCount: 5, u_clumpTone: 0.25, u_clumpShift: 0.4, u_clumpGap: 0.4,
                u_hairShadow: 400,
            },
        };
    }
    // What the surface map carries is read from it: its red by the occlusion's sampler, its alpha as the share of the paint that glows.
    const occlusion = maps.occlusion ?? (maps.packed?.occlusion ? maps.surface : null);
    const glows = !!maps.packed?.glow && !!maps.surface && !!maps.color;
    // Ground Blend gave up the emission map for its fade (groundBlendShader.ts): a glow over a model that fades is a colour.
    if (material?.ground && (maps.emissive || glows)) throw new ModelBuildError('material.ground leaves no texture for a painted glow: Ground Blend has the emissive colour and not its map, so take the glow off the paint (a stain with `glow`) or leave the fade out', null, null, null);
    if (!material && !maps.surface && !occlusion && !maps.emissive && !maps.sway) return null;
    const blended = material?.alpha === 'blend';
    const ground = material?.ground;
    return {
        version: MATERIAL_FORMAT_VERSION,
        type: 'material',
        shader: maps.sway ? (ground ? 'builtin:tree-ground' : 'builtin:tree') : ground ? 'builtin:ground-blend' : 'builtin:model',
        blendMode: blended ? BlendMode.Normal : BlendMode.None,
        depthTest: true,
        // What is seen through a blended surface is drawn first, so it must not stop what lies behind it from being drawn.
        depthWrite: !blended,
        cull: cullBackfaces && !material?.alpha ? CullMode.Back : CullMode.None,
        properties: {
            ...(material?.alpha === 'cutout' ? { u_alphaCutoff: material.cutoff ?? 0.5 } : {}),
            // The tree's height is what its sway is a share of, and the reach how far a vertex may go: what culling allows for.
            ...(maps.sway ? { u_treeHeight: maps.sway.height, u_vertexReach: maps.sway.height * TREE_SWAY_REACH, u_windStrength: maps.sway.wind } : {}),
            ...(ground ? { u_blendDistance: ground.blend, u_blendNoise: ground.noise ?? 0.5, u_blendNoiseScale: ground.noiseScale ?? 40 } : {}),
            ...(material?.translucency ? { u_translucency: material.translucency } : {}),
            ...(material?.coat ? { u_clearcoat: material.coat, u_clearcoatRoughness: material.coatRoughness ?? 0.1 } : {}),
            ...(maps.emissive || glows ? {
                u_emissive: { r: material?.emissive?.[0] ?? 1, g: material?.emissive?.[1] ?? 1, b: material?.emissive?.[2] ?? 1, a: 1 },
                ...(maps.emissive ? { u_emissiveMap: maps.emissive } : { u_emissiveMap: maps.color, u_emissiveMask: 1 }),
            } : material?.emissive ? {
                u_emissive: { r: material.emissive[0]!, g: material.emissive[1]!, b: material.emissive[2]!, a: 1 },
                ...(maps.color ? { u_emissiveMap: maps.color } : {}),
            } : {}),
            ...(maps.normal ? { u_normalMap: maps.normal } : {}),
            ...(material?.detail?.texture ? { u_detailMap: material.detail.texture, u_detailSize: material.detail.size, u_detailStrength: material.detail.strength ?? 0.5, u_detailBump: material.detail.bump ?? 0.5 } : {}),
            ...(occlusion ? {
                u_occlusionMap: occlusion,
                u_occlusionStrength: typeof source.normalBake?.occlusion === 'object' ? source.normalBake.occlusion.strength ?? 1 : 1,
            } : {}),
            // A map holds the values and the factors multiply it, so they stand aside.
            ...(maps.surface
                ? { u_metallicRoughnessMap: maps.surface, u_roughness: 1, u_metallic: 1 }
                : { u_roughness: material?.roughness ?? 1, u_metallic: material?.metallic ?? 0 }),
        },
    };
}

/** Validates, builds and bakes @p raw. Throws a ModelBuildError naming the step that failed; writes nothing, so a failure leaves nothing half made. */
export function bakeModel(raw: unknown, onStep?: (index: number, total: number, op: string) => void): BakedModel {
    // The plain steps: the report counts them, and a step's own fields are read back by its index among them.
    const asWritten = validateModelSource(raw);
    const source = expandModelSource(asWritten);
    const built = buildPolyMesh(source, onStep);
    const { steps, high, notes } = built;
    // A fractured model is two things: its pieces, which the report and the views are of, and the model before the cut,
    // which is what is drawn until it breaks.
    const pieces = built.mesh.faces.some((f) => f.piece !== undefined) ? built.mesh : null;
    if (pieces && !pieces.whole) throw new Error('fracture has to be the last step: what comes after it would change the pieces and not the model they are cut from');
    const mesh = pieces?.whole ?? built.mesh;
    if (mesh.faces.length === 0) throw new Error('the steps leave no faces; a model starts with a box, cylinder, cone, sphere, plane or prism');

    const triangles = mesh.faces.map((f) => triangulateFace(mesh, f));
    let rig: BakedModel['rig'];
    if (source.rig) {
        const joints = resolveJoints(source.rig);
        const found = adjustWeights(mesh, joints, source.rig.worn ? computeWornWeights(mesh, joints, new Set(source.rig.worn)) : computeWeights(mesh, joints), source.rig.adjust ?? []);
        const draped = source.rig.drape ? drapeRig(mesh, joints, found, source.rig.drape) : null;
        const tailed = source.rig.tails ? tailRig(mesh, draped?.joints ?? joints, draped?.skin ?? found, source.rig.tails) : null;
        const springs = [...(draped?.springs ?? []), ...(tailed?.springs ?? [])];
        rig = { joints: tailed?.joints ?? draped?.joints ?? joints, skin: tailed?.skin ?? draped?.skin ?? found, ik: source.controller?.ik ?? [], goals: source.rig.goals ?? [], ...(springs.length ? { springs } : {}) };
    }
    const cards = hasCards(mesh);
    const swing = cards && source.hairSway ? hairRig(mesh, source.hairSway) : null;
    if (swing) rig = { joints: swing.joints, skin: swing.skin, ik: [], goals: [] };
    const targetNormals = new Map<number, Map<number, readonly Vec3[]>>();
    const deltas = source.shapes?.map((shape, index) => {
        if ('moves' in shape) return shapeDeltas(mesh, shape);
        const portrait = source.steps.find(step => step.id === shape.blink && step.op === 'portrait');
        if (!portrait) throw new Error(`shape "${shape.name}" needs a portrait step named "${shape.blink}"`);
        // Replay the same construction so transforms after the portrait apply
        // to both poses. Topology-changing operations cannot reorder the lids.
        const closed = buildPolyMesh({ ...source, steps: source.steps.map(step =>
            step === portrait ? { ...step, closed: true } : step) }).mesh;
        if (closed.positions.length !== mesh.positions.length || closed.faces.length !== mesh.faces.length ||
            closed.faces.some((f, i) => f.v.length !== mesh.faces[i]!.v.length || f.v.some((v, j) => v !== mesh.faces[i]!.v[j]))) {
            throw new Error(`shape "${shape.name}" changes topology between open and closed eyes`);
        }
        // Keep only the changed custom normals. Ordinary geometric normals
        // already follow the displaced vertices in morphOf.
        const overrides = new Map<number, readonly Vec3[]>();
        closed.faces.forEach((face, i) => {
            const rest = mesh.faces[i]!.cornerNormals;
            if (rest && face.cornerNormals?.some((n, j) => n.some((x, k) => x !== rest[j]![k]))) {
                overrides.set(i, face.cornerNormals);
            }
        });
        if (overrides.size) targetNormals.set(index, overrides);
        const delta = new Float32Array(mesh.positions.length * 3);
        closed.positions.forEach((p, i) => {
            for (let k = 0; k < 3; k++) delta[i * 3 + k] = p[k]! - mesh.positions[i]![k]!;
        });
        return delta;
    });
    const shapes = source.shapes && deltas ? {
        names: source.shapes.map(s => s.name), deltas, ...(targetNormals.size ? { targetNormals } : {}),
    } : undefined;
    const bake = source.normalBake;
    const size = bake?.size ?? DEFAULT_NORMAL_SIZE;
    // A mesh that moves takes no lightmap: a bake holds still. A normal map moves with it, and needs texels of its own all the same.
    // A normal bake and an atlas lay texels of their own in the second uv, which is where the wind's numbers would go.
    const swaying = mesh.faces.some((f) => f.cornerSway) && (source.material?.wind ?? 1) > 0, sways = swaying && !bake && !source.uvAtlas && !rig && !shapes;
    const baked = toMeshData(mesh, triangles, source, rig, shapes, sways);
    const triangleCount = triangles.reduce((n, t) => n + t.length, 0);
    let layoutNote: string | null = null;
    let unwrapped = baked;
    if (bake || source.uvAtlas) {
        try {
            unwrapped = unwrapLightmapUV(baked, bake ? { atlasSize: size, paddingTexels: 4 } : {}).mesh;
        } catch {
            throw new Error(`${triangleCount} triangles break into too many pieces to lay out in one texture: decimate further, or give the surface less to carve before it`);
        }
        copyLightmapUvToBase(unwrapped);
    } else if (cards) {
        // Cards are read from a strand texture by the frame it runs in, and nobody bakes light onto hair.
        unwrapped = withTangents(baked);
    } else if (sways) {
        // Its second uv is the wind's.
    } else if (!rig && !shapes) {
        // This is optional, and costs minutes past a point where nobody would bake light onto the model anyway. Nothing else needs it.
        layoutNote = 'it has no lightmap UV: baked light will not land on it, and is not worth it at this density';
        if (triangleCount <= LIGHTMAP_TRIANGLES) {
            try {
                unwrapped = unwrapLightmapUV(baked).mesh;
                layoutNote = null;
            } catch {
                layoutNote = 'it has no lightmap UV: its surface breaks into too many pieces to lay out';
            }
        }
    }
    // A tree that reads its own picture reads that picture's relief too (its bark's ridges, each leaf's fold), and holds the frame
    // a normal map is read in, laid out by its uv.
    const carded = mesh.faces.some((f) => f.tag === 'leaf' && f.cornerNormals), barked = mesh.faces.some((f) => f.tag === 'bark' && f.cornerUvs);
    const relief = source.steps.some((s) => s.op === 'tree') && barked && (carded || !mesh.faces.some((f) => f.tag === 'leaf')) && !source.material?.texture && !bake;
    if (bake || relief) unwrapped = withTangents(unwrapped);
    const lowColors = bake?.color ? whitenVertexColors(unwrapped) : undefined;

    const edges = [...collectEdges(mesh).values()];
    const openEdges = edges.filter((e) => e.faces.length === 1).length;
    const nonManifoldEdges = edges.filter((e) => e.faces.length > 2).length;
    const degenerateFaces = mesh.faces.filter((f) => faceArea(mesh, f) < 1e-10).length;
    let flippedEdges = 0;
    for (const e of edges) {
        if (e.faces.length !== 2) continue;
        const runs = (f: number): boolean => {
            const v = mesh.faces[f]!.v;
            return v.some((a, i) => a === e.a && v[(i + 1) % v.length] === e.b);
        };
        if (runs(e.faces[0]!) === runs(e.faces[1]!)) flippedEdges++;
    }
    const shells = findShells(mesh);
    const edgeFaces = new Map<number, boolean>();
    for (const e of edges) for (const f of e.faces) if (e.faces.length !== 2) edgeFaces.set(f, true);
    const insideOutShells = shells.filter((faces) =>
        faces.every((f) => !edgeFaces.has(f)) && signedVolume(mesh, faces, triangles) < 0).length;

    const { min, max } = boundsOf(mesh);
    const tags: Record<string, number> = {};
    for (const f of mesh.faces) if (f.tag) tags[f.tag] = (tags[f.tag] ?? 0) + 1;

    const warnings: string[] = [...notes, ...(layoutNote ? [layoutNote] : []), ...(swaying && !sways ? ['the tree will not sway: a normalBake, a uvAtlas, a rig or shapes take the second uv the wind reads'] : [])];
    if (!bake?.surface && (high ?? mesh).faces.some((f) => f.roughness !== undefined || f.metallic !== undefined)) {
        const uniform = mesh.faces.every((f) => f.roughness === mesh.faces[0]!.roughness && f.metallic === mesh.faces[0]!.metallic);
        warnings.push(`faces say their own roughness or metallic, and nothing carries that: give normalBake \`surface: true\`${uniform ? ', or say it once in `material`' : ''}`);
    }
    if (triangleCount > HEAVY_TRIANGLES) warnings.push(`${triangleCount} triangles is a lot to draw: end with a \`decimate\`, and \`normalBake\` to keep the detail`);
    if (openEdges && !cards) warnings.push(`${openEdges} open edge${openEdges > 1 ? 's' : ''}: the surface has holes you can see into`);
    if (nonManifoldEdges) warnings.push(`${nonManifoldEdges} edge${nonManifoldEdges > 1 ? 's' : ''} shared by more than two faces, which a later bevel refuses: \`weld\` may have joined things that should stay apart, or on an organic skin two parts just touch, so overlap them or raise blend`);
    if (flippedEdges) warnings.push(`${flippedEdges} edge${flippedEdges > 1 ? 's' : ''} between faces wound opposite ways: part of the surface faces inward`);
    if (degenerateFaces) warnings.push(`${degenerateFaces} face${degenerateFaces > 1 ? 's' : ''} with no area; \`weld\` removes them`);
    if (insideOutShells) warnings.push(`${insideOutShells} closed shell${insideOutShells > 1 ? 's are' : ' is'} inside out`);

    const jointReport = rig ? Object.fromEntries(rig.joints.map((j, i) => [j.name, rig!.skin.dominant[i]!])) : undefined;
    if (rig && !cards) {
        // A tip often moves nothing: it marks where the last bone ends.
        const idle = rig.joints.filter((j, i) => j.children.length > 0 && rig!.skin.dominant[i] === 0).map((j) => j.name);
        if (idle.length) warnings.push(`joint${idle.length > 1 ? 's' : ''} ${idle.join(', ')} move${idle.length > 1 ? '' : 's'} no vertex the most: too near another, or outside the surface`);
    }

    // A decimate is the triangles its author means the model to have. A step after it that splits faces to carry its own detail (a
    // patterned stain, a displace, a sculpt) takes them back without saying so: a rock decimated to 1100 came out at 214,534, and a
    // field of them was gigabytes. Said once for each such step, against what the decimate before it left.
    let decimated: { label: string; triangles: number } | null = null;
    let was = 0;
    for (const s of steps) {
        if (s.op === 'decimate' && source.steps[s.index]!.faces === undefined) decimated = { label: s.label, triangles: s.triangles };
        else if (decimated && s.triangles > was * REFINED_PAST_DECIMATE && s.triangles > decimated.triangles * REFINED_PAST_DECIMATE) {
            warnings.push(`${s.label} split the ${was} triangles it was given into ${s.triangles}, after ${decimated.label} had left ${decimated.triangles}: its detail wants finer faces than the decimate kept. Put it before the decimate and let \`normalBake\` carry it to the thinned surface (\`color: true\` for a stain's colours), or give it a \`detail\` no finer than the faces it is given (a larger number)`);
        }
        was = s.triangles;
    }

    for (const s of steps) {
        const step = source.steps[s.index]!;
        if (s.op !== 'decimate' || step.faces !== undefined) continue;
        const target = (step.triangles as number | undefined) ?? Math.round(s.trianglesBefore! * (step.ratio as number));
        if (s.trianglesAfter! > target * 1.1) warnings.push(`${s.label} stopped at ${s.trianglesAfter} triangles of the ${target} asked: the surface would have moved more than \`error\` allows. Raise it to go further`);
    }

    // The engine's delta texture is 2048 square, the most WebGL2 guarantees; past it the mesh draws, but never changes shape.
    if (shapes && shapes.names.length * unwrapped.vertexCount * 2 > 2048 * 2048) {
        warnings.push(`${shapes.names.length} shapes over ${unwrapped.vertexCount} vertices is more than the engine holds (${2048 * 2048} deltas, two each): it would draw but never change shape. Lower the resolution or use fewer shapes`);
    }

    const roundVec = (v: readonly number[]): Vec3 => v.map((x) => Math.round(x * 1e5) / 1e5) as unknown as Vec3;

    // The pieces of a fractured model, each a mesh about its own middle.
    const cut = pieces ?? mesh;
    const pieceIds = [...new Set(cut.faces.map((f) => f.piece).filter((k): k is number => k !== undefined))].sort((a, b) => a - b);
    if (pieceIds.length && (rig || shapes)) throw new Error('a model that is rigged or has shapes moves as one skin and cannot also be in pieces: fracture a model of its own');
    if (pieceIds.length && cut.faces.some((f) => f.piece === undefined)) warnings.push('some faces are of no piece: they are drawn with the whole and go with none of the pieces when it breaks. Fracture every face, or keep what does not break in a model of its own');
    const shards = pieceIds.map((k) => {
        const part = compact({ positions: cut.positions, faces: cut.faces.filter((f) => f.piece === k) });
        const box = boundsOf(part);
        const center: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
        const about: PolyMesh = { positions: part.positions.map((q: Vec3) => sub(q, center)), faces: part.faces };
        const tris = about.faces.map((f) => triangulateFace(about, f));
        return {
            center: roundVec(center), size: roundVec(sub(box.max, box.min)),
            volume: Math.round(Math.abs(signedVolume(about, about.faces.map((_, i) => i), tris)) * 1e6) / 1e6,
            // Drawn with the whole's material: where that reads maps laid out for the whole, the piece says where in them it is.
            data: (bake || source.uvAtlas ? pieceInAtlas(about, center, tris, unwrapped, mesh, triangles, !!lowColors) : null) ?? toMeshData(about, tris, source),
        };
    });
    // A tree with leaf cards, and a bare one, is also made as it stands far off; one with a solid crown is its own far tree. One that
    // reads a picture of the caller's is not: its cards are cut by that.
    const treeStep = source.steps.find((s) => s.op === 'tree'), wooded = !!treeStep && mesh.faces.some((f) => f.tag === 'bark' && f.cornerUvs);
    const leafy = wooded && mesh.faces.some((f) => f.tag === 'leaf' && f.cornerNormals), bare = wooded && !mesh.faces.some((f) => f.tag === 'leaf');
    const look = leafy || bare ? treeLook(treeStep as Record<string, unknown>) : null;
    const crossed = look && !source.material?.texture && !bake ? bakeTreeFar(mesh, triangles, treeLeafPicture(256, look.bark, look.leafShape), 256, source.material?.cutoff ?? 0.35) : null;
    const far = crossed ? { data: withTangents(toMeshData(crossed.poly, crossed.poly.faces.map((f) => triangulateFace(crossed.poly, f)), { version: 1, steps: [], smoothAngle: 0 }, undefined, undefined, sways)), width: crossed.width, height: crossed.height, rgba: crossed.rgba, normal: crossed.normal } : null;
    // A rock is given the grain of its stone, unless its source laid a grain of its own over it.
    const stoneOf = (s: { op: string; parts?: unknown }): Record<string, unknown> | undefined => s.op === 'rock' ? s : s.op === 'organic' && Array.isArray(s.parts) ? (s.parts as Record<string, unknown>[]).find((part) => part.shape === 'rock') : undefined;
    const rockStep = source.steps.map((s) => stoneOf(s as { op: string; parts?: unknown })).find((s) => s);
    const grain = rockStep && !source.material?.detail?.texture ? rockGrainOf(rockStep as Record<string, unknown>, Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2])) : null;
    if (source.material?.detail && !source.material.detail.texture && !grain) {
        throw new ModelBuildError('material.detail without a texture tunes the grain a rock is given, and this model has no rock: give it a texture and a size', null, null, null);
    }
    return {
        poly: mesh,
        data: unwrapped,
        ...(grain ? { grain } : {}),
        ...(rig ? { rig } : {}),
        ...(shapes ? { shapes } : {}),
        ...(look ? { ...(leafy ? { leaves: true } : { bare: true }), ...look } : {}),
        ...(relief ? { relief: true as const } : {}),
        ...(far ? { far } : {}),
        ...(sways ? { sway: { height: Math.max(...mesh.positions.map((q) => q[1])), wind: source.material?.wind ?? 1 } } : {}),
        ...(shards.length ? { shards, cut: { poly: cut, triangles: cut.faces.flatMap((f, face) => triangulateFace(cut, f).map((v) => ({ v, face }))) } } : {}),
        ...(cards ? { hair: { maps: hairMaps((source.steps.find((s) => s.op === 'hair')?.seed as number | undefined) ?? 1), ...(swing ? { chainRoots: swing.chainRoots } : {}) } } : {}),
        ...(bake && high ? { detail: { high, size, ...(bake.distance !== undefined ? { distance: bake.distance } : {}), smoothAngle: source.smoothAngle ?? DEFAULT_SMOOTH_ANGLE, ...(lowColors ? { lowColors } : {}), ...(bake.occlusion ? { occlusion: typeof bake.occlusion === 'object' ? bake.occlusion : {} } : {}), ...(bake.surface ? { surface: { roughness: source.material?.roughness ?? 1, metallic: source.material?.metallic ?? 0 } } : {}), ...(built.stains ? { stains: built.stains } : {}) } } : {}),
        triangles: triangles.flatMap((tris, face) => tris.map((v) => ({ v, face }))),
        report: {
            vertices: unwrapped.vertexCount,
            triangles: triangleCount,
            faces: mesh.faces.length,
            shells: shells.length,
            bounds: {
                min: roundVec(min), max: roundVec(max),
                size: roundVec(sub(max, min)),
                center: roundVec([(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]),
            },
            tags, openEdges, nonManifoldEdges, flippedEdges, degenerateFaces, insideOutShells, steps: writtenStepReports(steps, asWritten), ...(jointReport ? { joints: jointReport } : {}), ...(shards.length ? { pieces: shards.length } : {}), warnings,
        },
    };
}
