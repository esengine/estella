// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  modelImport.ts
 * @brief The format-independent half of model import: products built from a {@link ModelImportResult}.
 *
 * Readers (glTF, FBX) produce the result; the `.esmesh`, `.esmaterial`, `.estimeline` and `.esprefab` products are
 * all built here so every format follows one set of rules.
 */
import { buildSkinnedMesh, type SkinBuildOptions } from '../../../sdk/src/asset/skinChunks';
import {
    MeshChannel, MeshChannelType, encodeMesh, unwrapLightmapUV, PREFAB_FORMAT_VERSION, TIMELINE_FORMAT_VERSION,
    MATERIAL_FORMAT_VERSION, BlendMode, CullMode,
    type MeshData, type MaterialAssetData, type PrefabData, type PrefabEntityData,
    type PrefabComponentData as ComponentData,
} from 'esengine';
import { canSimplify, simplifyMesh, type SimplifierFlag, canReduce, reduceMesh } from './meshSimplify';
import { CLUSTER_MAX_TRIANGLES, withClusters } from './clusterLod';
import { SPARSE_LIGHTMAP_UV, OVERLAPPING_LIGHTMAP_UV } from '../../../sdk/src/lightmap/atlas';
import { GENERATED_LOD_SIZES } from '../../../sdk/src/render/lodDistance';
import type { CompoundColliderPart3D } from 'esengine/physics3d';

/** One primitive's worth of geometry, named for the file it will be written to. */
export interface ImportedMesh {
    /** `<file stem>` for a single primitive, `<stem>_<mesh>_<primitive>` otherwise. */
    name: string;
    data: MeshData;
    vertexCount: number;
    triangleCount: number;
    material?: ImportedMaterial;
    /** Source node indices of the joints its `Joints` channel indexes, in order; absent when unskinned. */
    skinJoints?: number[];
    /** The weight each morph target starts at, where the source states them. */
    morphWeights?: number[];
    /** Cheaper stand-ins, finest first, written as `<name>_lod<n>.esmesh` (@ref generateLods). */
    lods?: GeneratedLod[];
}

/** One cheaper level of a mesh, and the screen height below which it replaces the one above. */
export interface GeneratedLod {
    data: MeshData;
    triangleCount: number;
    /** Fraction of the viewport height — the unit a `LODGroup` threshold is in. */
    size: number;
}

/** Where a material's image comes from: a product this import writes, or a file already on disk. */
export interface ImportedImageRef {
    /** Product name (no directory) when written, else the source's own uri. */
    file: string;
    /** True for a uri the source points at: an existing file is referenced, never copied. */
    external: boolean;
    /** Import settings from the source's sampler; absent where it names none. */
    settings?: {
        filterMode?: 'nearest' | 'linear'; wrapMode?: 'repeat' | 'clamp' | 'mirror'; sRGB?: boolean; mipCoverage?: number;
    };
}

/**
 * A material, split by what can carry it: baseColor (`texture(uv) * vertexColor * tint`) goes on the MeshRenderer,
 * the shading around it becomes an `.esmaterial` (@ref materialProducts). What neither can express is reported.
 */
export interface ImportedMaterial {
    /** The source's material index; the product is named after it. */
    index: number;
    name: string;
    /** The tint multiplied into the vertex colors. */
    baseColor: [number, number, number, number];
    /** KHR_materials_unlit: base colour and alpha only, independent of lighting. */
    unlit?: boolean;
    blendMode?: BlendMode;
    baseColorTexture?: ImportedImageRef;
    /** Tangent-space normal map, read against the mesh's own tangent frame where it has one (see meshTangents.ts). */
    normalTexture?: ImportedImageRef;
    /** Tangent-space X/Y scale, applied before renormalizing the sampled normal. */
    normalScale?: number;
    emissive?: [number, number, number];
    emissiveTexture?: ImportedImageRef;
    /** Ambient occlusion in the map's red channel, scaled by @ref occlusionStrength. */
    occlusionTexture?: ImportedImageRef;
    /** Hair strand-direction and highlight-shift maps, from the material's extras (`flow_map`, `shift_map`). */
    flowTexture?: ImportedImageRef;
    shiftTexture?: ImportedImageRef;
    /** How far in from the cutoff a hair card's edge fades (`extras.suggested_tipSoftness`). */
    tipSoftness?: number;
    occlusionStrength?: number;
    /** KHR_texture_transform as the Model shader's Tiling, Offset and Rotation (radians), in the engine's uv (V up).
     *  Absent for identity. */
    uvTransform?: { tiling: [number, number]; offset: [number, number]; rotation: number };
    metallic?: number;
    roughness?: number;
    /** glTF's packing: roughness in green, metal in blue, multiplying the factors. */
    metallicRoughnessTexture?: ImportedImageRef;
    /** Legacy glTF specular/glossiness: diffuse uses baseColor; specular is linear RGB and gloss is linear alpha. */
    specularGlossiness?: { specular: [number, number, number]; glossiness: number };
    specularGlossinessTexture?: ImportedImageRef;
    /**
     * Separate metalness, roughness (or glossiness) and occlusion images, each read from red. Image preparation packs
     * them into `metallicRoughnessTexture` and removes this.
     */
    separateMaps?: {
        metalness?: ImportedImageRef; roughness?: ImportedImageRef; roughnessIsGlossiness?: boolean; occlusion?: ImportedImageRef;
    };
    /** KHR_materials_clearcoat: a smooth lacquer over the surface. */
    clearcoat?: number;
    clearcoatRoughness?: number;
    /** KHR_materials_sheen: the soft rim light of cloth. */
    sheenColor?: [number, number, number];
    sheenRoughness?: number;
    /** KHR_materials_anisotropy: a highlight stretched along grooves, turned by `anisotropyRotation` radians. */
    anisotropy?: number;
    anisotropyRotation?: number;
    /** KHR_materials_ior and KHR_materials_specular's factor. */
    ior?: number;
    specular?: number;
    /** KHR_materials_diffuse_transmission: light that scatters through a thin surface, tinted. */
    translucency?: number;
    translucencyColor?: [number, number, number];
    /** KHR_materials_transmission, and KHR_materials_volume's thickness and tint. */
    transmission?: number;
    thickness?: number;
    attenuationColor?: [number, number, number];
    /** KHR_materials_iridescence: a thin film over the surface. */
    iridescence?: number;
    iridescenceIor?: number;
    iridescenceThickness?: number;
    alphaCutoff?: number;
    opaque: boolean;
    cullBackfaces: boolean;
}

/** A material product: the shading a MeshRenderer's own fields cannot say. */
export interface ImportedMaterialAsset {
    /** `<stem>_m<material index>`: stable across re-imports, so overrides keep matching. */
    name: string;
    data: MaterialAssetData;
    /** Every image it references, so the caller can carry the sampler settings over. */
    images: ImportedImageRef[];
}

/** Every image reference carried by an imported material, shared by preparation, copying and missing-file cleanup. */
export const IMPORTED_MATERIAL_IMAGE_SLOTS = [
    'baseColorTexture', 'normalTexture', 'emissiveTexture', 'occlusionTexture',
    'metallicRoughnessTexture', 'specularGlossinessTexture', 'flowTexture', 'shiftTexture',
] as const;

/** An image the source carries inline, to be written beside the meshes. */
export interface ImportedTexture {
    /** `<stem>_<image index>.<ext>`: an inline image has no name of its own. */
    name: string;
    bytes: Uint8Array;
}

/** A node of the source's hierarchy. */
export interface ImportedNode {
    /** The node's index in the source, so a re-import addresses the same entity. */
    index: number;
    name: string;
    translation: [number, number, number];
    /** Quaternion in (x, y, z, w) order. */
    rotation: [number, number, number, number];
    scale: [number, number, number];
    /** Indices into @ref ModelImportResult.meshes; one node can draw several primitives. */
    meshes: number[];
    children: ImportedNode[];
    /** A light the node carries, shining along its local -Z. */
    light?: ImportedLight;
    /** A camera the node carries, looking along its local -Z with +Y up. */
    camera?: ImportedCamera;
    /** Hierarchical visual visibility, independent of simulation and cameras. */
    visibility?: boolean;
    particle?: { emitter: Record<string, unknown>; units: Record<string, unknown>; texture?: ImportedImageRef };
    billboard?: 0 | 1;
    physics?: { bodyType: 0 | 1 | 2; mass: number; isSensor: boolean;
        parts: CompoundColliderPart3D[]; triangleMesh?: number; settings?: Record<string, unknown> };
    /** This node roots a spring chain; the bones below it are simulated. Lengths are in model metres. */
    springBone?: ImportedSpringBone;
    /** Each becomes its own entity below the node, so one bone can carry several. */
    springColliders?: ImportedSpringCollider[];
}

/** A spring chain as the source states it; omitted fields keep the component's (or the name rule's) default. */
export interface ImportedSpringBone {
    stiffness?: number;
    drag?: number;
    gravity?: [number, number, number];
    radius?: number;
    endLength?: number;
    /** Prefab entity ids of the colliders the chain is kept out of; left out, every collider in the model. */
    colliders?: string[];
}

/** A sphere (`shape` 0) or capsule (1); `offset` and `rotation` (x, y, z, w) place its centre and Y axis on the host. */
export interface ImportedSpringCollider {
    shape: 0 | 1;
    radius: number;
    height?: number;
    offset?: [number, number, number];
    rotation?: [number, number, number, number];
}

/** A light as a source states it. Intensity is unconverted: the engine's has no photometric unit. */
export interface ImportedLight {
    type: 'point' | 'directional' | 'spot';
    color: [number, number, number];
    intensity: number;
    /** Where it stops reaching, in metres; absent is unbounded. */
    range?: number;
    /** Full cone angles in degrees. */
    innerAngle?: number;
    outerAngle?: number;
}

export interface ImportedCamera {
    projection: 'perspective' | 'orthographic';
    /** Vertical field of view in degrees. */
    yfov?: number;
    /** Half the visible height, for an orthographic camera. */
    halfHeight?: number;
    near: number;
    far?: number;
    aspect?: number;
}

/** One of the source's animations as the `.estimeline` document it will be written to. */
export interface ImportedAnimation {
    /** `<stem>_<animation name>`. */
    name: string;
    document: Record<string, unknown>;
}

/**
 * What a source's specular map means: `color` is a highlight tint (no slot in metal/rough); `orm` is the Falcor-era
 * packing (Bistro, Sun Temple) of occlusion, roughness and metalness in red, green and blue.
 */
export type SpecularMapReading = 'color' | 'orm';

/** What a reader hands over: one file's worth of model, in the engine's terms. */
export interface ModelImportResult {
    meshes: ImportedMesh[];
    /** Images extracted from the file itself; external ones stay where they are. */
    textures: ImportedTexture[];
    /** Every external uri (buffers and images) in file order; these travel with the model into a project. */
    externalFiles: string[];
    /** The scene's node roots. Empty for a file with no nodes, whose meshes then sit flat. */
    nodes: ImportedNode[];
    /** The file's animations, each addressing nodes by their path under the prefab. */
    animations: ImportedAnimation[];
    /** What was skipped and why. */
    warnings: string[];
}

export type Trs = Pick<ImportedNode, 'translation' | 'rotation' | 'scale'>;

/**
 * Make sibling names unique: tracks address nodes by name path, so two siblings called "Arm" would make a track
 * drive whichever the walk reached first.
 */
export function disambiguateNodes(nodes: ImportedNode[]): void {
    const used = new Set<string>();
    for (const node of nodes) {
        if (used.has(node.name)) node.name = `${node.name}_${node.index}`;
        used.add(node.name);
        disambiguateNodes(node.children);
    }
}

/**
 * Each node's name path from the prefab root, matching {@link assembleModelPrefab}: a lone root node is the prefab
 * root (empty path); several roots hang under a holder and carry their own names.
 */
export function nodeChildPaths(nodes: ImportedNode[]): Map<number, string> {
    const paths = new Map<number, string>();
    const walk = (node: ImportedNode, prefix: string): void => {
        const path = prefix ? `${prefix}/${node.name}` : node.name;
        paths.set(node.index, path);
        for (const child of node.children) walk(child, path);
    };
    if (nodes.length === 1 && nodes[0]) {
        paths.set(nodes[0].index, '');
        for (const child of nodes[0].children) walk(child, '');
    } else {
        for (const node of nodes) walk(node, '');
    }
    return paths;
}

export function nodeNameFor(nodes: ImportedNode[], index: number): string {
    for (const node of nodes) {
        if (node.index === index) return node.name;
        const hit = nodeNameFor(node.children, index);
        if (hit) return hit;
    }
    return '';
}

/* -- Animation ---------------------------------------------------------- */

export interface OutKeyframe {
    time: number; value: number; inTangent: number; outTangent: number; interpolation: string;
}

/** Which Transform channels a source's animation path writes, in component order. */
export const ANIMATED_PATHS: Record<string, { property: string; channels: string[] }> = {
    translation: { property: 'position', channels: ['position.x', 'position.y', 'position.z'] },
    scale: { property: 'scale', channels: ['scale.x', 'scale.y', 'scale.z'] },
    rotation: { property: 'rotation', channels: ['rotation.x', 'rotation.y', 'rotation.z', 'rotation.w'] },
};

/**
 * Flips keyframe signs so consecutive quaternions lie in one hemisphere: interpolating q and -q componentwise would
 * take the long way round.
 */
export function alignQuaternionSigns(frames: OutKeyframe[][]): void {
    if (frames.length !== 4) return;
    for (let k = 1; k < (frames[0]?.length ?? 0); k++) {
        let dot = 0;
        for (let c = 0; c < 4; c++) dot += frames[c]![k]!.value * frames[c]![k - 1]!.value;
        if (dot >= 0) continue;
        for (let c = 0; c < 4; c++) {
            const kf = frames[c]![k]!;
            kf.value = -kf.value;
            kf.inTangent = -kf.inTangent;
            kf.outTangent = -kf.outTangent;
        }
    }
}

/**
 * One sampler's keyframes, one list per component. CUBICSPLINE stores `[inTangent, value, outTangent]` per key with
 * tangents already per second, the unit the evaluator uses, so they need no conversion.
 */
export function samplerKeyframes(times: ArrayLike<number>, values: ArrayLike<number>,
                                 comps: number, interpolation: string): OutKeyframe[][] {
    const cubic = interpolation === 'hermite';
    const out: OutKeyframe[][] = Array.from({ length: comps }, () => []);
    for (let k = 0; k < times.length; k++) {
        for (let c = 0; c < comps; c++) {
            const at = cubic ? (3 * k + 1) * comps + c : k * comps + c;
            out[c]!.push({
                time: times[k] ?? 0,
                value: values[at] ?? 0,
                inTangent: cubic ? (values[3 * k * comps + c] ?? 0) : 0,
                outTangent: cubic ? (values[(3 * k + 2) * comps + c] ?? 0) : 0,
                interpolation: cubic ? 'hermite' : interpolation,
            });
        }
    }
    return out;
}

/** One animated node: the entity a track addresses, and the channels driving it. */
export interface AnimatedNode {
    /** The track's label. */
    node: string;
    childPath: string;
    component: string;
    channels: Map<string, OutKeyframe[]>;
}

/**
 * An animation as an `.estimeline` document, one track per entity and component (a track drives one component on
 * one entity, so a node whose shape and placement both move is two tracks).
 */
export function timelineDocument(duration: number,
                                 byNode: Map<string, AnimatedNode>): Record<string, unknown> {
    return {
        version: TIMELINE_FORMAT_VERSION,
        type: 'timeline',
        duration,
        // Neither format states looping; the import does not guess.
        wrapMode: 'once',
        tracks: [...byNode.values()].map((entry) => ({
            type: 'property', name: entry.node, childPath: entry.childPath,
            component: entry.component,
            channels: [...entry.channels].map(([property, keyframes]) => ({ property, keyframes })),
        })),
    };
}

/**
 * Start a clip at its first key and return the seconds removed. A clip exported from frame 1 otherwise holds still
 * for a frame each loop, and a character moved by it stutters.
 */
export function trimClipLeadIn(document: Record<string, unknown>): number {
    const tracks = (document.tracks ?? []) as { channels?: { keyframes?: { time: number }[] }[]; events?: { time: number }[] }[];
    let first = Infinity;
    for (const track of tracks) {
        for (const channel of track.channels ?? []) {
            for (const key of channel.keyframes ?? []) first = Math.min(first, key.time);
        }
        for (const event of track.events ?? []) first = Math.min(first, event.time);
    }
    const duration = document.duration as number;
    if (!(first > 1e-6) || !Number.isFinite(first) || !(duration > first)) return 0;
    for (const track of tracks) {
        for (const channel of track.channels ?? []) {
            for (const key of channel.keyframes ?? []) key.time -= first;
        }
        for (const event of track.events ?? []) event.time -= first;
    }
    document.duration = duration - first;
    return first;
}

/** The source's animation name (spaces, slashes...) made safe for a file name. */
export function animationProductName(stem: string, name: string): string {
    return `${stem}_${name.replace(/[^\w.-]+/g, '_')}`;
}

/* -- Products ----------------------------------------------------------- */

/** Cells per side of the grid a lightmap UV set is judged on. */
const LAYOUT_GRID = 256;

/**
 * How a mesh's TexCoord1 triangles fill the unit square: the share covered, and how many layers deep they overlap
 * (1 = none). Both are counted on one grid, so a sliver that misses every cell centre counts for neither.
 */
export function lightmapUVLayout(data: ImportedMesh['data']): { coverage: number; overlap: number } {
    const channel = data.channels.find((c) => c.semantic === MeshChannel.TexCoord1);
    if (!channel) return { coverage: 0, overlap: 1 };
    const view = new DataView(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength);
    const G = LAYOUT_GRID;
    const u = (v: number) => view.getFloat32(v * data.vertexStride + channel.offset, true) * G;
    const w = (v: number) => view.getFloat32(v * data.vertexStride + channel.offset + 4, true) * G;
    const cells = new Uint8Array(G * G);
    let hits = 0, covered = 0;
    const idx = data.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
        const x = [u(idx[i]!), u(idx[i + 1]!), u(idx[i + 2]!)];
        const y = [w(idx[i]!), w(idx[i + 1]!), w(idx[i + 2]!)];
        const area = (x[1]! - x[0]!) * (y[2]! - y[0]!) - (x[2]! - x[0]!) * (y[1]! - y[0]!);
        if (Math.abs(area) < 1e-12) continue;
        const x0 = Math.max(0, Math.floor(Math.min(...x))), x1 = Math.min(G - 1, Math.ceil(Math.max(...x)));
        const y0 = Math.max(0, Math.floor(Math.min(...y))), y1 = Math.min(G - 1, Math.ceil(Math.max(...y)));
        for (let cy = y0; cy <= y1; cy++) {
            for (let cx = x0; cx <= x1; cx++) {
                const px = cx + 0.5, py = cy + 0.5;
                const w0 = ((x[1]! - px) * (y[2]! - py) - (x[2]! - px) * (y[1]! - py)) / area;
                const w1 = ((x[2]! - px) * (y[0]! - py) - (x[0]! - px) * (y[2]! - py)) / area;
                if (w0 < 0 || w1 < 0 || w0 + w1 > 1) continue;
                hits++;
                if (cells[cy * G + cx] === 0) { cells[cy * G + cx] = 1; covered++; }
            }
        }
    }
    return { coverage: covered / (G * G), overlap: covered > 0 ? hits / covered : 1 };
}

/**
 * Gives every bakeable mesh a lightmap UV set in place, and says which it skipped. Skinned meshes are skipped (a bake
 * cannot follow bones); a mesh with a usable layout keeps it, since art may be painted against it.
 */
export function applyLightmapUV(meshes: ImportedMesh[]): string[] {
    const warnings: string[] = [];
    for (const mesh of meshes) {
        if (mesh.skinJoints && mesh.skinJoints.length > 0) {
            warnings.push(`${mesh.name}: skinned, so it gets no lightmap UV — bones move it and`
                + ' a bake cannot');
            continue;
        }
        if (mesh.data.channels.some((c) => c.semantic === MeshChannel.TexCoord1)) {
            const { coverage, overlap } = lightmapUVLayout(mesh.data);
            if (overlap > OVERLAPPING_LIGHTMAP_UV) {
                warnings.push(`${mesh.name}: its second UV set lies ${overlap.toFixed(1)} layers deep on`
                    + ' itself, so parts of it would share light — a lightmap UV is unwrapped in its place');
            } else if (coverage < SPARSE_LIGHTMAP_UV) {
                warnings.push(`${mesh.name}: its second UV set covers ${(coverage * 100).toFixed(1)}% of its`
                    + ' square, too little to bake into — a lightmap UV is unwrapped in its place');
            } else {
                warnings.push(`${mesh.name}: already carries a second UV set, which is kept`);
                continue;
            }
        }
        try {
            const { mesh: unwrapped, charts, coverage } = unwrapLightmapUV(mesh.data);
            mesh.data = unwrapped;
            mesh.vertexCount = unwrapped.vertexCount;
            if (coverage < 0.15) {
                warnings.push(`${mesh.name}: ${charts} chart(s) fill only`
                    + ` ${Math.round(coverage * 100)}% of its atlas — a wider chart angle packs`
                    + ' tighter, at the cost of more stretch');
            }
        } catch (err) {
            warnings.push(`${mesh.name}: no lightmap UV (${(err as Error).message})`);
        }
    }
    return warnings;
}

/** What a generated level keeps and where it takes over — each level is cheaper than the last. */
const LOD_RATIOS = [0.5, 0.2, 0.07];
const LOD_SIZES = GENERATED_LOD_SIZES;
/** A level that sheds less than this share of the one above is not worth a draw swap. */
const LOD_MIN_SAVING = 0.15;
/** The collapse may move the surface this far, relative to the mesh's extent. */
const LOD_ERROR = [0.01, 0.03, 0.08];
/** The near level keeps its borders; far levels, seen small, may collapse across them and shed specks. */
const LOD_FLAGS: SimplifierFlag[][] = [['LockBorder'], ['Prune', 'Permissive'], ['Prune', 'Permissive']];

export interface LodOptions {
    /** How many levels to make below the original, 1–3. */
    levels: number;
    /** A mesh with fewer triangles than this has nothing worth swapping. */
    minTriangles: number;
}

/** Product name (no extension) of a mesh's level `n`. */
export function lodName(mesh: Pick<ImportedMesh, 'name'>, level: number): string {
    return `${mesh.name}_lod${level}`;
}

/**
 * Cuts a model to at most `maxTriangles` in all, every mesh by the same share, and says what it did. Mutates in place.
 * Skinned meshes are cut too; morphing ones are left alone.
 */
export async function capTriangles(meshes: ImportedMesh[], maxTriangles: number): Promise<string[]> {
    const warnings: string[] = [];
    const total = meshes.reduce((n, m) => n + m.triangleCount, 0);
    if (!(maxTriangles > 0) || total <= maxTriangles) return warnings;
    const ratio = maxTriangles / total;
    let after = 0;
    for (const mesh of meshes) {
        const made = canReduce(mesh.data) ? await reduceMesh(mesh.data, ratio) : null;
        if (made) {
            mesh.data = made.data;
            mesh.vertexCount = made.data.vertexCount;
            mesh.triangleCount = made.triangles;
        } else if (mesh.data.morph) {
            warnings.push(`${mesh.name}: morphing, so Max Triangles left its ${mesh.triangleCount} triangles as they are`);
        }
        after += mesh.triangleCount;
    }
    if (after > maxTriangles * 1.5) {
        warnings.push(`Max Triangles asked for ${maxTriangles} and the model kept ${after}: its shape allows no fewer without tearing`);
    }
    return warnings;
}

/**
 * Gives every mesh that can take one a cluster hierarchy (@ref withClusters), and says which dense meshes could not.
 * Mutates in place; small meshes are skipped silently.
 */
export async function clusterMeshes(meshes: ImportedMesh[]): Promise<string[]> {
    const warnings: string[] = [];
    for (const mesh of meshes) {
        const made = await withClusters(mesh.data);
        if (made) {
            mesh.data = made;
        } else if (mesh.triangleCount > CLUSTER_MAX_TRIANGLES * 4) {
            warnings.push(`${mesh.name}: skinned or morphing, so Cluster LOD left its ${mesh.triangleCount} triangles drawn whole`);
        }
    }
    return warnings;
}

/** A mesh with fewer triangles than this has nothing worth swapping for a cheaper level. */
export const LOD_MIN_TRIANGLES = 256;

/**
 * Level `level` (0 = first cheaper one) collapsed from the original `data`; null when the mesh cannot be simplified
 * or the result would not shed enough of `above`'s triangles to be worth a swap.
 */
export async function generatedLodLevel(data: MeshData, level: number, above: number): Promise<{ data: MeshData; triangles: number } | null> {
    const made = await simplifyMesh(data, { ratio: LOD_RATIOS[level]!, maxError: LOD_ERROR[level]!, flags: LOD_FLAGS[level]! });
    if (!made || made.triangles > above * (1 - LOD_MIN_SAVING)) return null;
    return { data: made.data, triangles: made.triangles };
}

/**
 * Makes the levels a `LODGroup` swaps in, and says what it left alone. Mutates in place, after any unwrap, so levels
 * include the lightmap UV. Skinned and morphing meshes keep one level.
 */
export async function generateLods(meshes: ImportedMesh[], options: LodOptions): Promise<string[]> {
    const warnings: string[] = [];
    const levels = Math.min(LOD_RATIOS.length, Math.max(0, Math.floor(options.levels)));
    if (levels === 0) return warnings;
    for (const mesh of meshes) {
        if (mesh.triangleCount < options.minTriangles) continue;
        // A clustered mesh's clusters are its levels.
        if (mesh.data.clusters) continue;
        if (!canSimplify(mesh.data)) {
            if (mesh.skinJoints?.length || mesh.data.morph) {
                warnings.push(`${mesh.name}: skinned or morphing, so it keeps a single level of detail`);
            }
            continue;
        }
        const out: GeneratedLod[] = [];
        let above = mesh.triangleCount;
        for (let level = 0; level < levels; level++) {
            // Collapse from the original each time: stacking collapses compounds their error.
            const made = await generatedLodLevel(mesh.data, level, above);
            if (!made) break;
            out.push({ data: made.data, triangleCount: made.triangles, size: LOD_SIZES[level]! });
            above = made.triangles;
        }
        if (out.length > 0) mesh.lods = out;
    }
    return warnings;
}

/**
 * Builds every skinned mesh's GPU form (skinChunks.ts): influence limit, chunks of at most `maxBonesPerChunk` bones,
 * and byte joint indices and weights. Mutates in place, last before writing: a chunk is a run of triangles in
 * written order.
 */
export function buildSkins(meshes: ImportedMesh[], options: SkinBuildOptions): string[] {
    const notes: string[] = [];
    for (const mesh of meshes) {
        if (!mesh.skinJoints?.length) continue;
        const { mesh: built, report } = buildSkinnedMesh(mesh.data, options);
        mesh.data = built;
        if (report.chunks > 1) {
            notes.push(`${mesh.name}: ${mesh.skinJoints.length} joints, drawn in ${report.chunks} chunks of at most `
                + `${report.maxBonesInChunk} bones (${report.duplicatedVertices} vertices shared between chunks)`);
        }
        if (report.limitedVertices > 0) {
            notes.push(`${mesh.name}: ${report.limitedVertices} vertices kept their ${options.influenceLimit} heaviest joints`);
        }
        if (report.droppedClusters) notes.push(`${mesh.name}: chunked, so its cluster LOD was dropped`);
    }
    return notes;
}

export function encodeGeneratedLod(lod: GeneratedLod): Uint8Array {
    return encodeMesh(lod.data);
}

export function encodeImportedMesh(mesh: ImportedMesh): Uint8Array {
    return encodeMesh(mesh.data);
}

/** How a product is spelled where a component refers to it. */
export interface ProductRefs {
    /** Project-relative directory prepended to every product name, e.g. `assets/models/`. */
    prefix?: string;
    /** Canonical geometry product stems. Nodes, materials, skin bindings and animation paths keep their own identity. */
    meshNames?: ReadonlyMap<ImportedMesh, string>;
    /** A generated filename may move to keep existing files independent. */
    productName?: (name: string) => string;
    /** An external image uri (relative to the source) → the ref a component carries. */
    external?: (uri: string) => string;
    /** Give skin, hair and eye materials the character shaders instead of the Model shader ({@link characterShading}). */
    characters?: boolean;
    /** Turn hair-chain bones and collider empties found by name into spring components ({@link springBoneComponents}). */
    springBones?: boolean;
}

/** How the products go together. */
export interface PrefabAssembly {
    refs?: ProductRefs;
    /** The source's hierarchy; without it every mesh sits at the origin. */
    nodes?: ImportedNode[];
    /** Uniform scale on the root, from model metres to world units. */
    scale?: number;
    /** The clip the root's player points at; left stopped, since what plays is the scene's decision. */
    timeline?: string;
}

function productRef(name: string, refs: ProductRefs): string {
    return (refs.prefix ?? '') + (refs.productName?.(name) ?? name);
}

/** How a component spells a reference to an image: a project-relative path. */
function imageRef(image: ImportedImageRef, refs: ProductRefs): string {
    return image.external
        ? refs.external?.(image.file) ?? image.file
        : productRef(image.file, refs);
}

/**
 * How a material spells the same reference. It resolves relative refs against its own directory, where every product
 * lands, so a product is its bare name; an existing project file takes a logical path (as `rewriteMaterialRefs` writes).
 */
function materialImageRef(image: ImportedImageRef, refs: ProductRefs): string {
    const dir = refs.prefix ?? '';
    const ref = imageRef(image, refs);
    if (ref.startsWith(dir)) {
        const beside = ref.slice(dir.length);
        if (beside.length > 0 && !beside.includes('/')) return beside;
    }
    return ref.startsWith('assets/') || ref.startsWith('/') ? ref : `/${ref}`;
}

/**
 * The Model shader parameter each layer field becomes. Unstated fields are not written.
 */
const MATERIAL_LAYER_PROPERTIES: readonly [keyof ImportedMaterial, string][] = [
    ['clearcoat', 'u_clearcoat'], ['clearcoatRoughness', 'u_clearcoatRoughness'],
    ['sheenColor', 'u_sheenColor'], ['sheenRoughness', 'u_sheenRoughness'],
    ['anisotropy', 'u_anisotropy'], ['anisotropyRotation', 'u_anisotropyRotation'],
    ['ior', 'u_ior'], ['specular', 'u_specular'],
    ['translucency', 'u_translucency'], ['translucencyColor', 'u_translucencyColor'],
    ['transmission', 'u_transmission'], ['thickness', 'u_thickness'], ['attenuationColor', 'u_attenuationColor'],
    ['iridescence', 'u_iridescence'], ['iridescenceIor', 'u_iridescenceIor'],
    ['iridescenceThickness', 'u_iridescenceThickness'],
];

/**
 * Whether this material says anything a MeshRenderer's own fields cannot. Metal/rough at the engine defaults needs
 * nothing, but glTF defaults both factors to 1, so most materials do.
 */
function needsMaterial(material: ImportedMaterial | undefined): material is ImportedMaterial {
    return !!material && !!(material.unlit || material.normalTexture || material.emissive || material.emissiveTexture
        || material.occlusionTexture || material.alphaCutoff || material.metallicRoughnessTexture || material.specularGlossiness
        || (material.normalScale ?? 1) !== 1 || material.uvTransform
        || (material.metallic ?? 0) !== 0 || (material.roughness ?? 1) !== 1
        || MATERIAL_LAYER_PROPERTIES.some(([field]) => material[field] !== undefined));
}

/** The character shader a material's name asks for, when it names skin, hair or an eye. */
export type CharacterShading = 'skin' | 'hair' | 'eye';

const CHARACTER_TOKENS: readonly [CharacterShading, readonly string[]][] = [
    ['eye', ['eye', 'eyes', 'eyeball', 'eyeballs', 'iris', 'cornea']],
    ['hair', ['hair', 'hairs', 'ponytail', 'bangs', 'fringe']],
    ['skin', ['skin', 'face', 'head', 'neck']],
];

/**
 * A material's character shading from the words of its name and colour texture name (`T_C004_BodySkin` is c, body,
 * skin). Whole words only, so `Eyelashes` and `Headband` are neither. Names are a convention, so this is opt-in.
 */
export function characterShading(material: ImportedMaterial): CharacterShading | undefined {
    const file = material.baseColorTexture?.file ?? '';
    const words = `${material.name} ${file.slice(file.lastIndexOf('/') + 1)}`
        .replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
    for (const [shading, names] of CHARACTER_TOKENS) {
        if (words.some((word) => names.includes(word))) return shading;
    }
    return undefined;
}

/**
 * Sorts hair triangles innermost first. Hair is a shell of cards, so from outside, inner cards are behind outer ones
 * from any side: one fixed index order is back-to-front for blending. An approximation (a ponytail leaving the shell
 * is not ordered). Applies to meshes {@link characterShading} calls hair, LODs included.
 */
export function orderHairTriangles(meshes: ImportedMesh[]): void {
    for (const mesh of meshes) {
        if (!mesh.material || characterShading(mesh.material) !== 'hair') continue;
        const centre = hairCentre(mesh.data);
        if (!centre) continue;
        sortTriangles(mesh.data, centre);
        for (const lod of mesh.lods ?? []) sortTriangles(lod.data, centre);
    }
}

function positionsOf(data: MeshData): Float32Array | undefined {
    const channel = data.channels.find((c) => c.semantic === MeshChannel.Position && c.type === MeshChannelType.Float32 && c.components >= 3);
    if (!channel) return undefined;
    const view = new DataView(data.vertices.buffer, data.vertices.byteOffset, data.vertices.byteLength);
    const out = new Float32Array(data.vertexCount * 3);
    for (let i = 0; i < data.vertexCount; i++) {
        for (let k = 0; k < 3; k++) out[i * 3 + k] = view.getFloat32(i * data.vertexStride + channel.offset + k * 4, true);
    }
    return out;
}

function hairCentre(data: MeshData): [number, number, number] | undefined {
    const [lx, ly, lz] = data.aabbMin, [hx, hy, hz] = data.aabbMax;
    return [(lx + hx) / 2, (ly + hy) / 2, (lz + hz) / 2];
}

function sortTriangles(data: MeshData, centre: [number, number, number]): void {
    const positions = positionsOf(data);
    const count = Math.floor(data.indices.length / 3);
    if (!positions || count < 2) return;
    const key = new Float64Array(count);
    for (let t = 0; t < count; t++) {
        let x = 0, y = 0, z = 0;
        for (let k = 0; k < 3; k++) {
            const v = data.indices[t * 3 + k]! * 3;
            x += positions[v]!; y += positions[v + 1]!; z += positions[v + 2]!;
        }
        key[t] = Math.hypot(x / 3 - centre[0], y / 3 - centre[1], z / 3 - centre[2]);
    }
    const order = Array.from({ length: count }, (_, t) => t).sort((a, b) => key[a]! - key[b]! || a - b);
    const sorted = new Uint32Array(data.indices.length);
    order.forEach((from, to) => { sorted.set(data.indices.subarray(from * 3, from * 3 + 3), to * 3); });
    data.indices = sorted;
}

/** Whether a material gets a product: it says something a MeshRenderer cannot, or its name asks for a character shader. */
function hasProduct(material: ImportedMaterial, refs: ProductRefs): boolean {
    return needsMaterial(material) || (!!refs.characters && characterShading(material) !== undefined);
}

/**
 * Hair shader gains matching Blender's Principled (measured at roughness 0.43, specular 0.3). The strand lobe peaks at
 * about half the light, far brighter than a glTF's F0 = 0.04 x specular under a lamp, so it is turned down on its own.
 */
const HAIR_LOBE_GAIN = 0.1;
const HAIR_ENV_GAIN = 0.65;
const HAIR_SHADOW_DENSITY = 400;

/**
 * Character shader parameters from the source. A glTF states no subsurface scattering or second strand highlight, so
 * those are written as off and the result shades like the Principled shader it was authored against.
 */
function characterProperties(shading: CharacterShading, material: ImportedMaterial, properties: Record<string, unknown>,
                             bind: (name: string, image?: ImportedImageRef) => void): void {
    // Skin and hair read the glTF packing as `u_ormMap` with roughness as a scale on it, so a factor of 0 (an FBX
    // without one) would be a mirror and is left out.
    const rough = material.roughness !== undefined && material.roughness > 0 ? material.roughness : undefined;
    for (const key of ['u_metallic', 'u_roughness', 'u_metallicRoughnessMap', 'u_occlusionMap', 'u_occlusionStrength']) delete properties[key];
    if (shading !== 'eye') {
        bind('u_ormMap', material.metallicRoughnessTexture);
        if (rough !== undefined && !material.metallicRoughnessTexture) properties.u_roughness = rough;
    }
    if (shading === 'skin') {
        properties.u_sssWrap = 0; properties.u_translucency = 0; properties.u_lobe2 = 0; properties.u_fuzz = 0;
        properties.u_blurRed = 0; properties.u_blurGreen = 0;
    }
    if (shading === 'hair') {
        // Some highlight shift and a tinted second lobe are kept, or the cards read as plates.
        properties.u_translucency = 0; properties.u_shiftAmount = 0.3; properties.u_rootDark = 0;
        properties.u_secondaryTint = { r: 0.12, g: 0.07, b: 0.04, a: 1 };
        // The Hair shader ignores the packed roughness, so the factor is the whole answer.
        if (rough !== undefined) properties.u_roughness = rough;
        // Principled's F0 is 0.04 x the factor, the Hair shader's 0.046; HAIR_ENV_GAIN takes back its brighter
        // environment reflection.
        properties.u_specular = ((material.specular ?? 1) * 0.04 / 0.046) * HAIR_ENV_GAIN;
        properties.u_lobeGain = HAIR_LOBE_GAIN;
        // Principled diffuse (strand diffuse stays lit edge-on and flattens the locks) plus a hair shadow density,
        // standing in for Blender's traced layers.
        properties.u_strandDiffuse = 0; properties.u_hairShadow = HAIR_SHADOW_DENSITY;
        // A card with KHR_materials_anisotropy keeps its authored stretched-GGX highlight instead of the strand lobes.
        if (material.anisotropy !== undefined && material.anisotropy > 0) {
            properties.u_anisotropy = material.anisotropy;
            properties.u_specular = material.specular ?? 1;
        }
        // Clumping into a few locks of varied tone and highlight gives cards cut from one texture some depth.
        properties.u_clumpCount = 7; properties.u_clumpTone = 0.4; properties.u_clumpShift = 0.5; properties.u_clumpGap = 0.55;
        properties.u_alphaCutoff = material.alphaCutoff ?? 0.5;
        bind('u_flowMap', material.flowTexture);
        bind('u_shiftMap', material.shiftTexture);
        if (material.tipSoftness !== undefined) properties.u_tipSoftness = material.tipSoftness;
    } else delete properties.u_alphaCutoff;
    if (shading === 'eye') {
        delete properties.u_normalMap;
        // A glTF eye is a painted texture and a roughness: the Eye shader's extras (sclera tint and wrap, which
        // turned painted irises red, lid shadow) are off, and both glossy layers take the source roughness.
        properties.u_scleraColor = { r: 1, g: 1, b: 1, a: 1 };
        properties.u_scleraWrap = 0;
        properties.u_lidShadow = 0;
        const eyeRough = rough ?? 0.5;
        properties.u_corneaRoughness = Math.max(eyeRough, 0.01);
        properties.u_scleraRoughness = Math.max(eyeRough, 0.1);
        properties.u_specular = material.specular ?? 1;
    }
}

function materialName(stem: string, material: ImportedMaterial): string {
    return `${stem}_m${material.index}`;
}

/**
 * Every image the materials reference, keyed by the ref's `file`, with its references' import settings merged: the
 * first reference to name a key keeps it.
 */
export function importedImageSettings(meshes: ImportedMesh[]):
    Map<string, { external: boolean; settings: NonNullable<ImportedImageRef['settings']> }> {
    const out = new Map<string, { external: boolean; settings: NonNullable<ImportedImageRef['settings']> }>();
    for (const mesh of meshes) {
        const m = mesh.material;
        for (const slot of IMPORTED_MATERIAL_IMAGE_SLOTS) {
            const image = m?.[slot];
            if (!image) continue;
            const seen = out.get(image.file);
            out.set(image.file, { external: image.external, settings: { ...image.settings, ...seen?.settings } });
        }
    }
    return out;
}

/**
 * One `.esmaterial` per source material that needs one. Render state is always written because a material replaces
 * the draw's own: an opaque model would start blending the moment it gained a material.
 */
export function materialProducts(meshes: ImportedMesh[], stem: string,
                                 refs: ProductRefs = {}): ImportedMaterialAsset[] {
    const out: ImportedMaterialAsset[] = [];
    const seen = new Set<number>();
    for (const mesh of meshes) {
        const material = mesh.material;
        if (!material || !hasProduct(material, refs) || seen.has(material.index)) continue;
        seen.add(material.index);
        if (material.unlit) {
            out.push({
                name: materialName(stem, material),
                data: {
                    version: MATERIAL_FORMAT_VERSION, type: 'material', shader: 'builtin:sprite-unlit',
                    blendMode: material.blendMode ?? (material.opaque ? BlendMode.None : BlendMode.Normal),
                    depthTest: true, depthWrite: material.opaque,
                    cull: material.cullBackfaces ? CullMode.Back : CullMode.None,
                    properties: { u_alphaCutoff: material.alphaCutoff ?? 0 },
                },
                images: [],
            });
            continue;
        }
        // Character shaders cannot express specular/glossiness; such a material stays on the Model shader.
        const shading = refs.characters && !material.specularGlossiness ? characterShading(material) : undefined;

        const images: ImportedImageRef[] = [];
        const properties: Record<string, unknown> = {};
        const bind = (name: string, image?: ImportedImageRef): void => {
            if (!image) return;
            images.push(image);
            properties[name] = materialImageRef(image, refs);
        };
        bind('u_normalMap', material.normalTexture);
        bind('u_emissiveMap', material.emissiveTexture);
        bind('u_occlusionMap', material.occlusionTexture);
        bind('u_metallicRoughnessMap', material.specularGlossiness ? material.specularGlossinessTexture : material.metallicRoughnessTexture);
        if (material.normalScale !== undefined) properties.u_normalScale = material.normalScale;
        if (material.specularGlossiness) {
            const [r, g, b] = material.specularGlossiness.specular;
            properties.u_specularColor = { r, g, b, a: 1 };
            properties.u_glossiness = material.specularGlossiness.glossiness;
        }
        // Written even at the engine defaults, which differ from glTF's 1 and 1.
        if (material.metallic !== undefined) properties.u_metallic = material.metallic;
        if (material.roughness !== undefined) properties.u_roughness = material.roughness;
        if (material.emissive) {
            const [r, g, b] = material.emissive;
            properties.u_emissive = { r, g, b, a: 1 };
        }
        if (material.occlusionStrength !== undefined) {
            properties.u_occlusionStrength = material.occlusionStrength;
        }
        if (material.alphaCutoff !== undefined) properties.u_alphaCutoff = material.alphaCutoff;
        if (material.uvTransform && !shading) {
            const { tiling, offset, rotation } = material.uvTransform;
            properties.u_uvTiling = { x: tiling[0], y: tiling[1] };
            properties.u_uvOffset = { x: offset[0], y: offset[1] };
            if (rotation !== 0) properties.u_uvRotation = rotation;
        }
        if (shading) characterProperties(shading, material, properties, bind);
        else for (const [field, parameter] of MATERIAL_LAYER_PROPERTIES) {
            const value = material[field];
            if (value === undefined) continue;
            properties[parameter] = Array.isArray(value)
                ? { r: value[0], g: value[1], b: value[2], a: 1 } : value;
        }

        out.push({
            name: materialName(stem, material),
            data: {
                version: MATERIAL_FORMAT_VERSION,
                type: 'material',
                shader: shading ? `builtin:${shading}` : 'builtin:model',
                ...(material.specularGlossiness ? { switches: { ES_SPECULAR_GLOSSINESS: true } } : {}),
                // Hair is cut out and feathered by coverage, which only an unblended draw gets.
                blendMode: material.opaque || shading === 'hair' ? BlendMode.None : BlendMode.Normal,
                // Blended surfaces still test against opaque geometry in front.
                depthTest: true,
                depthWrite: material.opaque || shading === 'hair',
                cull: material.cullBackfaces ? CullMode.Back : CullMode.None,
                properties,
            },
            images,
        });
    }
    return out;
}

/** The `LODGroup` that points at a mesh's generated levels; none when it made none. */
function lodComponent(mesh: ImportedMesh, refs: ProductRefs): ComponentData[] {
    if (!mesh.lods || mesh.lods.length === 0) return [];
    const data: Record<string, unknown> = {};
    const product = { name: refs.meshNames?.get(mesh) ?? mesh.name };
    mesh.lods.forEach((lod, i) => {
        data[`lod${i + 1}`] = productRef(`${lodName(product, i + 1)}.esmesh`, refs);
        data[`lod${i + 1}Size`] = lod.size;
    });
    return [{ type: 'LODGroup', data }];
}

function meshComponent(mesh: ImportedMesh, stem: string, refs: ProductRefs): ComponentData {
    const texture = mesh.material?.baseColorTexture
        ? imageRef(mesh.material.baseColorTexture, refs) : null;
    const hasNormals = mesh.data.channels.some(c => c.semantic === MeshChannel.Normal);
    const color = mesh.material?.baseColor;
    // With a material, all shading moves to it: its shader reads its own samplers, not the component's.
    const material = mesh.material && hasProduct(mesh.material, refs)
        ? productRef(`${materialName(stem, mesh.material)}.esmaterial`, refs) : null;
    // Without normals the engine draws the unlit variant, which samples no normal map.
    const normalMap = !material && hasNormals && mesh.material?.normalTexture
        ? imageRef(mesh.material.normalTexture, refs) : null;
    return { type: 'MeshRenderer', data: {
        mesh: productRef(`${refs.meshNames?.get(mesh) ?? mesh.name}.esmesh`, refs),
        // Geometry with normals was authored to be shaded; `lit` is written explicitly since a user can turn it off.
        ...(mesh.material?.unlit ? { lit: false } : hasNormals ? { lit: true } : {}),
        ...(texture ? { texture } : {}),
        ...(normalMap ? { normalMap } : {}),
        ...(material ? { material } : {}),
        ...(color ? { color: { r: color[0], g: color[1], b: color[2], a: color[3] } } : {}),
        ...(mesh.material?.opaque ? { opaque: true } : {}),
        ...(mesh.material?.cullBackfaces ? { cullBackfaces: true } : {}),
        enabled: true,
    } };
}

/**
 * The mesh's joints as the `n<index>` entity ids {@link assembleModelPrefab} emits, so a re-import keeps pointing at
 * the same entities.
 */
function skinComponent(mesh: ImportedMesh): ComponentData[] {
    if (!mesh.skinJoints) return [];
    return [{ type: 'MeshSkin', data: { joints: mesh.skinJoints.map(i => `n${i}`) } }];
}

/**
 * The mesh's starting morph weights, written whenever it has targets, even at rest: clips and the inspector address
 * the component.
 */
function morphComponent(mesh: ImportedMesh): ComponentData[] {
    const targets = mesh.data.morph?.names.length ?? 0;
    if (targets === 0) return [];
    const authored = mesh.morphWeights ?? [];
    return [{ type: 'MeshMorph', data: {
        weights: Array.from({ length: targets }, (_, i) => authored[i] ?? 0),
    } }];
}

/** Only what differs from a Transform's defaults, so a diff shows the placement. */
function transformComponent(trs?: Trs, scale?: number): ComponentData {
    const s = trs?.scale ?? [1, 1, 1];
    const k = scale ?? 1;
    const [x, y, z] = trs?.translation ?? [0, 0, 0];
    const [rx, ry, rz, rw] = trs?.rotation ?? [0, 0, 0, 1];
    return { type: 'Transform', data: {
        ...(x || y || z ? { position: { x, y, z } } : {}),
        ...(rx || ry || rz || rw !== 1 ? { rotation: { w: rw, x: rx, y: ry, z: rz } } : {}),
        ...(s[0] * k !== 1 || s[1] * k !== 1 || s[2] * k !== 1
            ? { scale: { x: s[0] * k, y: s[1] * k, z: s[2] * k } } : {}),
    } };
}

/** An unbounded light's reach, clamped: far enough to be no reach at all. */
const UNBOUNDED_LIGHT_RANGE = 4096;
const LIGHT_TYPE = { point: 0, directional: 1, spot: 3 } as const;

/**
 * A KHR_lights_punctual light. Point and spot candela become an inverse-square Light at candela / pi (a Light's
 * intensity is irradiance over pi); range is in metres, so it scales with the model.
 */
function lightComponent(light: ImportedLight, scale = 1): ComponentData {
    const [r, g, b] = light.color;
    const positional = light.type !== 'directional';
    return { type: 'Light', data: {
        type: LIGHT_TYPE[light.type],
        color: { r, g, b, a: 1 },
        intensity: positional ? light.intensity / Math.PI : light.intensity,
        ...(positional ? { radius: (light.range ?? UNBOUNDED_LIGHT_RANGE) * scale, inverseSquare: true } : {}),
        ...(light.type === 'spot' ? { innerAngle: light.innerAngle ?? 0, outerAngle: light.outerAngle ?? 90 } : {}),
    } };
}

/** Never active: a model's camera must not take over the scene it is placed in. */
function cameraComponent(camera: ImportedCamera): ComponentData {
    return { type: 'Camera', data: {
        projectionType: camera.projection === 'perspective' ? 0 : 1,
        ...(camera.yfov !== undefined && camera.yfov > 0 ? { fov: camera.yfov } : {}),
        ...(camera.halfHeight !== undefined ? { orthoSize: camera.halfHeight } : {}),
        // A plane the file leaves at 0 is one it did not state.
        ...(camera.near > 0 ? { nearPlane: camera.near } : {}),
        ...(camera.far !== undefined && camera.far > camera.near ? { farPlane: camera.far } : {}),
        ...(camera.aspect ? { aspectRatio: camera.aspect } : {}),
        isActive: false,
    } };
}

function entity(id: string, name: string, parent: string | null,
                components: ComponentData[]): PrefabEntityData {
    return { prefabEntityId: id, name, parent, children: [], visible: true, components };
}

/** The node's stated SpringBone, plus a child entity per collider it hosts. Lengths are model metres times the import scale. */
function addExplicitSpringBones(node: ImportedNode, self: PrefabEntityData, entities: PrefabEntityData[], scale: number): void {
    (node.springColliders ?? []).forEach((c, i) => {
        const id = `${self.prefabEntityId}_sbc${i}`;
        const [x, y, z] = c.offset ?? [0, 0, 0];
        const [rx, ry, rz, rw] = c.rotation ?? [0, 0, 0, 1];
        self.children.push(id);
        entities.push(entity(id, `${node.name}_collider${i}`, self.prefabEntityId, [
            { type: 'Transform', data: {
                ...(x || y || z ? { position: { x, y, z } } : {}),
                ...(rx || ry || rz || rw !== 1 ? { rotation: { w: rw, x: rx, y: ry, z: rz } } : {}),
            } },
            { type: 'SpringBoneCollider', data: { shape: c.shape, radius: c.radius, ...(c.shape === 1 ? { height: c.height ?? 0 } : {}) } },
        ]));
    });
    const s = node.springBone;
    if (!s) return;
    self.components.push({ type: 'SpringBone', data: {
        ...(s.stiffness !== undefined ? { stiffness: s.stiffness } : {}),
        ...(s.drag !== undefined ? { drag: s.drag } : {}),
        ...(s.gravity ? { gravity: { x: s.gravity[0] * scale, y: s.gravity[1] * scale, z: s.gravity[2] * scale } } : {}),
        ...(s.radius !== undefined ? { radius: s.radius * scale } : {}),
        ...(s.endLength !== undefined ? { endLength: s.endLength * scale } : {}),
        ...(s.colliders ? { colliders: [...s.colliders] } : {}),
    } });
}

/** A hair chain's root bone, `Hair_<region>_<chain>_00`: the driven joint the chain hangs from. */
const HAIR_CHAIN_ROOT = /^Hair_([A-Za-z]+(?:_[A-Za-z]+)*)_(\d{2})_00$/;
/** `SBC_Sphere_<name>_r<cm>` or `SBC_Capsule_<name>_r<cm>_h<cm>`, placed by the node; a capsule runs along local +Y. */
const SPRING_COLLIDER = /^SBC_(Sphere|Capsule)_(.+?)_r(\d+)(?:_h(\d+))?$/;

/** Starting looseness per strand kind (a fringe held close, a ponytail swinging), for an artist to adjust. */
const HAIR_FEEL: Record<string, { stiffness: number; drag: number }> = {
    Ponytail: { stiffness: 0.06, drag: 0.35 },
    Temple: { stiffness: 0.12, drag: 0.4 },
    Fringe: { stiffness: 0.2, drag: 0.45 },
    Crest: { stiffness: 0.15, drag: 0.3 },
    Crown: { stiffness: 0.2, drag: 0.5 },
};

/**
 * Builds hair motion from names: a `Hair_..._00` bone with a child becomes a SpringBone, an `SBC_` node a
 * SpringBoneCollider, and every chain avoids every collider. Sizes are model metres times the import scale.
 * Returns the counts made.
 */
export function springBoneComponents(entities: PrefabEntityData[], scale = 1): { chains: number; colliders: number } {
    const has = (e: PrefabEntityData, type: string): boolean => e.components.some(c => c.type === type);
    // What the file stated outright is already on the entities; names only fill in what it did not.
    const colliders: string[] = entities.filter(e => has(e, 'SpringBoneCollider')).map(e => e.prefabEntityId);
    for (const e of entities) {
        for (const c of e.components) {
            if (c.type === 'SpringBone' && c.data.colliders === undefined) c.data.colliders = [...colliders];
        }
    }
    for (const e of entities) {
        if (has(e, 'SpringBoneCollider')) continue;
        const m = SPRING_COLLIDER.exec(e.name);
        if (!m) continue;
        const radius = Number(m[3]) / 100;
        const capsule = m[1] === 'Capsule';
        if (capsule && m[4] === undefined) continue;
        e.components.push({ type: 'SpringBoneCollider', data: {
            shape: capsule ? 1 : 0, radius, ...(capsule ? { height: Number(m[4]) / 100 } : {}),
        } });
        colliders.push(e.prefabEntityId);
    }
    let chains = 0;
    for (const e of entities) {
        const m = HAIR_CHAIN_ROOT.exec(e.name);
        if (!m || e.children.length === 0 || has(e, 'SpringBone')) continue;
        const feel = HAIR_FEEL[m[1]!.split('_')[0]!] ?? { stiffness: 0.1, drag: 0.5 };
        e.components.push({ type: 'SpringBone', data: {
            stiffness: feel.stiffness, drag: feel.drag,
            gravity: { x: 0, y: -9.8 * scale, z: 0 },
            endLength: 0.04 * scale, radius: 0.005 * scale,
            colliders: [...colliders],
        } });
        chains++;
    }
    return { chains, colliders: colliders.length };
}

/**
 * The prefab that assembles the products: where each mesh sits and what it is drawn with. Nothing else records how
 * the separate files go together.
 */
export function assembleModelPrefab(name: string, meshes: ImportedMesh[],
                                    options: PrefabAssembly = {}): PrefabData {
    const refs = options.refs ?? {};
    const entities: PrefabEntityData[] = [];
    const nodes = options.nodes ?? [];

    const emitNode = (node: ImportedNode, parent: string | null, rootScale?: number): string => {
        const id = `n${node.index}`;
        const drawn = node.meshes.map(i => meshes[i]).filter((m): m is ImportedMesh => !!m);
        // A MeshRenderer draws one mesh: a single primitive rides the node, several become children at its origin.
        const own = drawn.length === 1 && drawn[0]
            ? [meshComponent(drawn[0], name, refs), ...lodComponent(drawn[0], refs), ...skinComponent(drawn[0]),
               ...morphComponent(drawn[0])] : [];
        const self = entity(id, node.name, parent, [
            transformComponent(node, rootScale), ...own,
            ...(node.light ? [lightComponent(node.light, options.scale ?? 1)] : []),
            ...(node.camera ? [cameraComponent(node.camera)] : []),
            ...(node.visibility !== undefined ? [{ type: 'NodeVisibility', data: { visible: node.visibility } }] : []),
        ]);
        entities.push(self);
        if (node.billboard !== undefined) self.components.push({ type: 'Billboard', data: { mode: node.billboard, enabled: true } });
        if (node.particle) self.components.push({ type: 'ParticleEmitter', data: { ...node.particle.emitter,
            ...(node.particle.texture ? { texture: imageRef(node.particle.texture, options.refs ?? {}) } : {}) } },
            { type: 'ParticleModelUnits', data: node.particle.units });
        if (node.physics) {
            const physics = node.physics;
            if (physics.parts.length) self.components.push(
                { type: 'RigidBody3D', data: { bodyType: physics.bodyType, ...physics.settings } },
                { type: 'CompoundCollider3D', data: { parts: physics.parts, mass: physics.mass, isSensor: physics.isSensor, enabled: true } },
            );
            if (physics.triangleMesh !== undefined) {
                const mesh = meshes[physics.triangleMesh]!;
                const collisionId = `${id}_collision`;
                self.children.push(collisionId);
                entities.push(entity(collisionId, `${node.name}_Collision`, id, [transformComponent(),
                    { type: 'RigidBody3D', data: { bodyType: 0 } },
                    { type: 'MeshCollider3D', data: { mesh: productRef(`${refs.meshNames?.get(mesh) ?? mesh.name}.esmesh`, refs), enabled: true } },
                ]));
            }
        }
        if (refs.springBones) addExplicitSpringBones(node, self, entities, options.scale ?? 1);
        if (own.length === 0) {
            drawn.forEach((mesh, i) => {
                const childId = `${id}_p${i}`;
                self.children.push(childId);
                entities.push(entity(childId, mesh.name, id,
                                     [transformComponent(), meshComponent(mesh, name, refs),
                                      ...lodComponent(mesh, refs), ...skinComponent(mesh), ...morphComponent(mesh)]));
            });
        }
        for (const child of node.children) self.children.push(emitNode(child, id));
        return id;
    };

    if (nodes.length === 1 && nodes[0]) {
        emitNode(nodes[0], null, options.scale);
    } else if (nodes.length > 1) {
        // Several roots get a holder, which also carries the import scale.
        const root = entity('root', name, null, [transformComponent(undefined, options.scale)]);
        entities.push(root);
        for (const node of nodes) root.children.push(emitNode(node, 'root'));
    } else {
        const root = entity('root', name, null, [transformComponent(undefined, options.scale)]);
        entities.push(root);
        meshes.forEach((mesh, i) => {
            const id = `m${i}`;
            root.children.push(id);
            entities.push(entity(id, mesh.name, 'root',
                                 [transformComponent(), meshComponent(mesh, name, refs),
                                  ...lodComponent(mesh, refs)]));
        });
    }
    if (refs.springBones) springBoneComponents(entities, options.scale ?? 1);
    // The player rides the root, which clip childPaths resolve from.
    if (options.timeline && entities[0]) {
        entities[0].components.push({ type: 'TimelinePlayer', data: {
            timeline: options.timeline, playing: false,
        } });
    }
    return {
        version: PREFAB_FORMAT_VERSION, name,
        rootEntityId: entities[0]!.prefabEntityId, entities,
    };
}
