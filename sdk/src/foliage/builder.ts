// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    builder.ts
 * @brief   Where plants stand, and the geometry of a patch of them.
 *
 * @details A field of grass is tens of thousands of blades and a forest is thousands of trees, which no engine draws one entity at a time. The
 *          ground is cut into cells and every cell is ONE mesh with all its plants in it, so a field is a few hundred draws that
 *          culling can drop whole. Each cell is built at the detail its distance deserves — fewer, broader blades; a tree
 *          reduced to a few rings or two crossed cards — and the engine's own level-of-detail picks among them.
 *
 *          What the wind needs is painted into the vertices, because a plant is not a thing the vertex stage can see once it is
 *          merged: the colour's red is how far up the plant the vertex is (the tip moves and the root does not), green is a
 *          phase of the plant's own so a meadow does not sway as one, and blue is how much light reaches it (the base of a
 *          clump is darker). The Foliage material reads them; a mesh drawn without it shows them as colour, so a field with
 *          no material is painted in its own colours instead.
 */
import { MeshChannel, MeshChannelType, packChannels, type MeshData } from '../asset/meshFormat';
import { composeTRS } from '../math/mat4';
import { q } from '../math/quat';
import { coniferSections } from './conifer';

/** One plant, in the space of the cell that holds it. */
export interface Plant {
    x: number;
    y: number;
    z: number;
    /** Turn about the vertical, radians. */
    yaw: number;
    scale: number;
    /** How many times wider it is than its scale makes it, across the ground only: a far version's plant, standing for those left out. 1 when absent. */
    spread?: number;
    /** How far its top (the last tenth of its height) is tipped over, in radians, toward the way it is turned: a far version's flower. 0 when absent. */
    tilt?: number;
    /** 0 to 1: its own phase in the wind, and how dark its roots are. */
    phase: number;
    shade: number;
    /** The ground's normal it leans with (a stone on a slope), after its turn; upright when absent. */
    up?: readonly [number, number, number];
    /** Who it is, within what grew it: what became of it is kept against this. Only a kind that can be touched has one. */
    key?: string;
    /** How far it leans, sideways per unit of height along x and z: a shear, so any material bends with it. */
    shear?: readonly [number, number];
}

/** What a place is, as the ground answers: how high it is and how much it faces up. */
export type Ground = (x: number, z: number) => { y: number; up: number } | null;

export interface ScatterParams {
    /** The cell: its centre and its width, in the space the ground answers in. */
    centerX: number;
    centerZ: number;
    size: number;
    /** The depth of a rectangular cell. Omit it for a square. */
    sizeZ?: number;
    count: number;
    seed: number;
    /** An integer naming the cell, so two cells never roll the same dice. */
    cellKey: number;
    minScale: number;
    maxScale: number;
    /** The least a place may face up (the normal's y) and still grow something. */
    minUp: number;
    heightMin: number;
    heightMax: number;
}

/** A deterministic 32-bit generator: the same seed grows the same field on every host. */
export function rng(seed: number): () => number {
    let a = seed | 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * The plants of one cell: `count` tries at random places, each kept only where the ground is gentle enough and in the height band.
 * Positions come back relative to the cell's centre, with the ground's height already in them.
 */
export function scatterCell(p: ScatterParams, ground: Ground): Plant[] {
    const random = rng(Math.imul(p.seed | 0, 73856093) ^ Math.imul(p.cellKey | 0, 19349663) ^ 0x9e3779b9);
    const out: Plant[] = [];
    const sizeZ = p.sizeZ ?? p.size;
    for (let i = 0; i < p.count; i++) {
        const x = p.centerX + (random() - 0.5) * p.size;
        const z = p.centerZ + (random() - 0.5) * sizeZ;
        const yaw = random() * Math.PI * 2;
        const scale = p.minScale + (p.maxScale - p.minScale) * random();
        const phase = random();
        const shade = 0.7 + 0.3 * random();
        const g = ground(x, z);
        if (!g || g.up < p.minUp || g.y < p.heightMin || g.y > p.heightMax) continue;
        out.push({ x: x - p.centerX, y: g.y, z: z - p.centerZ, yaw, scale, phase, shade });
    }
    return out;
}

/** A band as a colour's alpha: thirds, which a byte holds exactly; 1 where there is none (the shader is then told there are no bands). */
const bandAlpha = (band: number | undefined): number => (band === undefined ? 1 : Math.min(Math.max(Math.round(band), 0), 3) / 3);

/** The vertices a patch is made of, before they are packed. */
interface Builder {
    /** What every vertex's colour carries in its alpha: which far version the mesh is (see BladeParams.band). */
    alpha: number;
    pos: number[];
    uv: number[];
    color: number[];
    nrm: number[];
    idx: number[];
    /** The second uv, where the mesh has one: for each vertex of a plant's head, where it sits from the plant's axis (see buildInstancedMesh). */
    seat?: number[];
}

const newBuilder = (alpha = 1): Builder => ({ alpha, pos: [], uv: [], color: [], nrm: [], idx: [] });

function vertex(b: Builder, x: number, y: number, z: number, u: number, v: number,
                r: number, g: number, bl: number, nx: number, ny: number, nz: number): number {
    b.pos.push(x, y, z);
    b.uv.push(u, v);
    b.color.push(r, g, bl);
    b.nrm.push(nx, ny, nz);
    return b.pos.length / 3 - 1;
}

const colorByte = (value: number): number => Math.round(Math.min(Math.max(value, 0), 1) * 255);

/** Lay out a foliage mesh once. A builder that knows its counts can write straight into these buffers. */
function patchWriter(vertexCount: number, indices: Uint32Array, alpha: number, hasSeat: boolean) {
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
        { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
        ...(hasSeat ? [{ semantic: MeshChannel.TexCoord1, components: 2, type: MeshChannelType.Float32 }] : []),
    ]);
    const vertices = new Uint8Array(Math.max(1, vertexCount) * vertexStride);
    const view = new DataView(vertices.buffer);
    const posAt = channels[0]!.offset, uvAt = channels[1]!.offset, colorAt = channels[2]!.offset, normalAt = channels[3]!.offset;
    const seatAt = hasSeat ? channels[4]!.offset : -1;
    const min: MeshData['aabbMin'] = vertexCount ? [Infinity, Infinity, Infinity] : [0, 0, 0];
    const max: MeshData['aabbMax'] = vertexCount ? [-Infinity, -Infinity, -Infinity] : [0, 0, 0];
    const mesh: MeshData = { channels, vertexStride, vertexCount, vertices, indices, aabbMin: min, aabbMax: max };
    const alphaBits = colorByte(alpha) << 24;
    let at = 0;
    const write = (x: number, y: number, z: number, u: number, v: number,
                   r: number, g: number, b: number, nx: number, ny: number, nz: number, seatX = 0, seatZ = 0): void => {
        view.setFloat32(at + posAt, x, true);
        view.setFloat32(at + posAt + 4, y, true);
        view.setFloat32(at + posAt + 8, z, true);
        view.setFloat32(at + uvAt, u, true);
        view.setFloat32(at + uvAt + 4, v, true);
        view.setUint32(at + colorAt, colorByte(r) | (colorByte(g) << 8) | (colorByte(b) << 16) | alphaBits, true);
        view.setFloat32(at + normalAt, nx, true);
        view.setFloat32(at + normalAt + 4, ny, true);
        view.setFloat32(at + normalAt + 8, nz, true);
        if (hasSeat) {
            view.setFloat32(at + seatAt, seatX, true);
            view.setFloat32(at + seatAt + 4, seatZ, true);
        }
        if (x < min[0]) min[0] = x;
        if (y < min[1]) min[1] = y;
        if (z < min[2]) min[2] = z;
        if (x > max[0]) max[0] = x;
        if (y > max[1]) max[1] = y;
        if (z > max[2]) max[2] = z;
        at += vertexStride;
    };
    return { mesh, write };
}

function pack(b: Builder): MeshData {
    const { mesh, write } = patchWriter(b.pos.length / 3, new Uint32Array(b.idx), b.alpha, b.seat !== undefined);
    for (let i = 0; i < mesh.vertexCount; i++) {
        const xyz = i * 3, uv = i * 2;
        write(b.pos[xyz]!, b.pos[xyz + 1]!, b.pos[xyz + 2]!, b.uv[uv]!, b.uv[uv + 1]!,
            b.color[xyz]!, b.color[xyz + 1]!, b.color[xyz + 2]!, b.nrm[xyz]!, b.nrm[xyz + 1]!, b.nrm[xyz + 2]!,
            b.seat?.[uv], b.seat?.[uv + 1]);
    }
    return mesh;
}

/** How blades are drawn. */
export interface BladeParams {
    height: number;
    width: number;
    /** Segments up a blade; the more, the smoother its bend. */
    segments: number;
    /** How far the tip is thrown over, as a share of the blade's height, the way the blade faces. 0.12 when absent. */
    lean?: number;
    /** Every n-th plant only, drawn broader to make up for the ones left out. */
    thin: number;
    /** Paint a colour the plain material shows, instead of the wind's weights. */
    paint?: { base: [number, number, number]; tip: [number, number, number] } | null;
    /** Which version of its cell this mesh is, 0 the near one to 3, written to every vertex for the Foliage shader to draw it only in its own band of distances. Absent: drawn at any. */
    band?: number;
    /** Each blade's root (x, z) in its second uv: the patch every cell of a field shares, its blades stood on the ground by the shader (u_grassGridOn). */
    roots?: boolean;
}

/**
 * A patch of grass: a tapered, slightly bent blade for each plant, facing where its yaw says. The normal leans toward the ground's up
 * so a meadow is lit as one surface and not as ten thousand knives.
 */
export function buildGrassMesh(plants: readonly Plant[], blade: BladeParams): MeshData {
    const segments = Math.max(1, Math.floor(blade.segments));
    const thin = Math.max(1, Math.floor(blade.thin));
    const bladeCount = plants.length ? Math.floor((plants.length - 1) / thin) + 1 : 0;
    const verticesPerBlade = 2 * segments + 1;
    const indices = new Uint32Array(bladeCount * (2 * segments - 1) * 3);
    const { mesh, write } = patchWriter(bladeCount * verticesPerBlade, indices, bandAlpha(blade.band), !!blade.roots);
    const widen = Math.sqrt(thin);
    const over = blade.lean ?? 0.12;
    let base = 0, index = 0;
    for (let i = 0; i < plants.length; i += thin) {
        const p = plants[i]!;
        const h = blade.height * p.scale * (widen > 1 ? 1.1 : 1);
        const w = blade.width * p.scale * widen * 0.5;
        const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw);
        // The blade's width runs along (cos, 0, -sin) and it faces (sin, 0, cos).
        const fx = sin, fz = cos;
        const nx = fx * 0.75, ny = 0.65, nz = fz * 0.75;
        for (let s = 0; s <= segments; s++) {
            const t = s / segments;
            const half = s === segments ? 0 : w * (1 - t * 0.85);
            const lean = t * t * h * over;
            const y = p.y + t * h;
            const cx = p.x + fx * lean, cz = p.z + fz * lean;
            const color = blade.paint ? paintColor(blade.paint, t, p.shade) : null;
            const r = color?.[0] ?? t, g = color?.[1] ?? p.phase, b = color?.[2] ?? p.shade * (0.55 + 0.45 * t);
            write(cx - cos * half, y, cz + sin * half, 0, t, r, g, b, nx, ny, nz, p.x, p.z);
            if (s === segments) break;
            write(cx + cos * half, y, cz - sin * half, 1, t, r, g, b, nx, ny, nz, p.x, p.z);
            const left = base + 2 * s;
            indices[index++] = left;
            indices[index++] = left + 1;
            indices[index++] = left + 2;
            // The top ring has one vertex, so its last segment uses a single triangle.
            if (s + 1 < segments) {
                indices[index++] = left + 1;
                indices[index++] = left + 3;
                indices[index++] = left + 2;
            }
        }
        base += verticesPerBlade;
    }
    return mesh;
}

function paintColor(paint: NonNullable<BladeParams['paint']>, t: number, shade: number): [number, number, number] {
    const light = shade * (0.55 + 0.45 * t);
    return [
        (paint.base[0] + (paint.tip[0] - paint.base[0]) * t) * light,
        (paint.base[1] + (paint.tip[1] - paint.base[1]) * t) * light,
        (paint.base[2] + (paint.tip[2] - paint.base[2]) * t) * light,
    ];
}

/** Reads a channel of a source mesh as floats. */
function reader(mesh: MeshData, semantic: number, components: number): ((v: number, out: number[]) => boolean) {
    const channel = mesh.channels.find((c) => c.semantic === semantic);
    if (!channel || channel.type !== MeshChannelType.Float32 || channel.components < components) return () => false;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
    return (v, out) => {
        for (let k = 0; k < components; k++) out[k] = view.getFloat32(v * mesh.vertexStride + channel.offset + k * 4, true);
        return true;
    };
}

/** Reads a source mesh's own vertex colour, whichever way it is stored, or null where it has none worth keeping (no channel, or white throughout). */
function ownColours(mesh: MeshData): ((v: number, out: number[]) => void) | null {
    const channel = mesh.channels.find((c) => c.semantic === MeshChannel.Color);
    if (!channel || channel.components < 3) return null;
    if (channel.type !== MeshChannelType.Float32 && channel.type !== MeshChannelType.UNorm8) return null;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
    const float = channel.type === MeshChannelType.Float32;
    const read = (v: number, out: number[]): void => {
        const at = v * mesh.vertexStride + channel.offset;
        for (let k = 0; k < 3; k++) out[k] = float ? view.getFloat32(at + k * 4, true) : view.getUint8(at + k) / 255;
    };
    const c = [1, 1, 1];
    for (let v = 0; v < mesh.vertexCount; v++) {
        read(v, c);
        if (c[0]! < 0.995 || c[1]! < 0.995 || c[2]! < 0.995) return read;
    }
    return null;
}

/**
 * Copies of a mesh, one per plant, as one mesh: placed, turned about the vertical and scaled, with the wind's weights painted by how
 * high each vertex stands on its own copy (a tree's trunk hardly moves, its crown does). With `seats` the mesh has a second uv: for a
 * vertex of a plant's head (the last tenth of its height) where it sits from the plant's own axis, across the ground, and zero below
 * it. It is the pivot a shader turns the head about (the Foliage shader's u_faceEye), as a pivot painted into a uv is elsewhere.
 */
/** The share of a plant's height where its top begins to tip, and where it is tipped whole. */
const TIP_FROM = 0.9, TIP_WHOLE = 0.95;

export function buildInstancedMesh(source: MeshData, plants: readonly Plant[], paint?: BladeParams['paint'], band?: number, seats = false): MeshData {
    const b = newBuilder(bandAlpha(band));
    if (seats) b.seat = [];
    const readPosition = reader(source, MeshChannel.Position, 3);
    const readNormal = reader(source, MeshChannel.Normal, 3);
    const readUv = reader(source, MeshChannel.TexCoord0, 2);
    // A field with no material is painted, and a mesh that has colours of its own is painted in those: a grey rock or a dark spruce
    // came out the stock green of grass from root to tip, whatever its model said. One with no colours, or all white, has none to keep.
    const readOwn = paint ? ownColours(source) : null;
    const minY = source.aabbMin[1], span = Math.max(1e-6, source.aabbMax[1] - source.aabbMin[1]);
    const p3 = [0, 0, 0], n3 = [0, 1, 0], uv2 = [0, 0], own = [1, 1, 1];
    for (const plant of plants) {
        const base = b.pos.length / 3;
        const cos = Math.cos(plant.yaw), sin = Math.sin(plant.yaw);
        const lean = plant.up ? leanTo(plant.up) : null;
        const q = [0, 0, 0], m = [0, 0, 0], axis = [0, 0, 0];
        const tilt = plant.tilt ?? 0, top = source.aabbMax[1] * plant.scale;
        for (let v = 0; v < source.vertexCount; v++) {
            readPosition(v, p3);
            if (!readNormal(v, n3)) { n3[0] = 0; n3[1] = 1; n3[2] = 0; }
            if (!readUv(v, uv2)) { uv2[0] = 0; uv2[1] = 0; }
            const t = Math.min(Math.max((p3[1]! - minY) / span, 0), 1);
            const wide = plant.spread ?? 1;
            const x = p3[0]! * plant.scale * wide;
            let y = p3[1]! * plant.scale, z = p3[2]! * plant.scale * wide;
            // A normal turns the other way from what stretches its surface.
            if (wide !== 1) {
                n3[0] = n3[0]! / wide;
                n3[2] = n3[2]! / wide;
                const l = Math.hypot(n3[0]!, n3[1]!, n3[2]!) || 1;
                n3[0] /= l;
                n3[1] = n3[1]! / l;
                n3[2] /= l;
            }
            // The top is tipped about the plant's own highest point, and what is under it stays: a stem does not lean, its flower does.
            if (tilt !== 0 && t > TIP_FROM) {
                const a = tilt * Math.min((t - TIP_FROM) / (TIP_WHOLE - TIP_FROM), 1), c = Math.cos(a), sn = Math.sin(a);
                const dy = y - top, ny = n3[1]!, nz = n3[2]!;
                y = top + dy * c - z * sn; z = dy * sn + z * c;
                n3[1] = ny * c - nz * sn; n3[2] = ny * sn + nz * c;
            }
            let color: readonly [number, number, number];
            if (!paint) color = [t, plant.phase, plant.shade * (0.6 + 0.4 * t)];
            else if (readOwn) { readOwn(v, own); color = [own[0]! * plant.shade, own[1]! * plant.shade, own[2]! * plant.shade]; }
            else color = paintColor(paint, t, plant.shade);
            q[0] = x * cos + z * sin; q[1] = y; q[2] = -x * sin + z * cos;
            m[0] = n3[0]! * cos + n3[2]! * sin; m[1] = n3[1]!; m[2] = -n3[0]! * sin + n3[2]! * cos;
            if (lean) { lean(q); lean(m); }
            vertex(b, plant.x + q[0]!, plant.y + q[1]!, plant.z + q[2]!, uv2[0]!, uv2[1]!, color[0], color[1], color[2], m[0]!, m[1]!, m[2]!);
            if (b.seat) {
                // From the point of the plant's axis at this vertex's own height, leaned as the plant is.
                axis[0] = 0; axis[1] = y; axis[2] = 0;
                if (lean) lean(axis);
                const head = t > TIP_FROM;
                b.seat.push(head ? q[0]! - axis[0]! : 0, head ? q[2]! - axis[2]! : 0);
            }
        }
        for (const i of source.indices) b.idx.push(base + i);
    }
    return pack(b);
}

/** A plant at the origin, upright, unturned, at its own size, with the number and shade that leave a colour as it is. */
const UNIT_PLANT: Plant = { x: 0, y: 0, z: 0, yaw: 0, scale: 1, phase: 1, shade: 1 };

/**
 * The one mesh every plant of a field draws, placed by its own matrix (buildPlacements): buildInstancedMesh's copy of the source for a
 * plant at the origin. What a copy carried of its plant is the instance's tint instead (plantTint): its shade, and its own number
 * in green where the colour is the wind's data (a field with a material), the mesh's green being 1.
 */
export function buildPlantMesh(source: MeshData, paint?: BladeParams['paint'], band?: number, seats = false): MeshData {
    return buildInstancedMesh(source, [UNIT_PLANT], paint, band, seats);
}

/** The tint an instance of buildPlantMesh is drawn with: its plant's shade, and with no paint (the wind's data) its number in green. */
export function plantTint(plant: Plant, painted: boolean): readonly [number, number, number, number] {
    return painted ? [plant.shade, plant.shade, plant.shade, 1] : [1, plant.phase, plant.shade, 1];
}

/**
 * Copies of an authored mesh, one per plant, as one mesh, with every channel of the source kept: the colour, the second uv and the tangent that a
 * normal map reads are what the artist made, and the wind's painted weights do not replace them (see buildInstancedMesh for a mesh that is painted).
 * Each copy is turned about the vertical, scaled, leaned with the ground where it has an `up`, and placed; positions, normals and tangents are carried, other channels are copied as they are.
 */
export function buildPlacedMesh(source: MeshData, plants: readonly Plant[]): MeshData {
    const stride = source.vertexStride, count = source.vertexCount;
    const vertices = new Uint8Array(Math.max(1, count * plants.length) * stride);
    const indices = new Uint32Array(source.indices.length * plants.length);
    const at = (semantic: number) => source.channels.find((c) => c.semantic === semantic && c.type === MeshChannelType.Float32 && c.components >= 3)?.offset ?? -1;
    const posAt = at(MeshChannel.Position), normalAt = at(MeshChannel.Normal), tangentAt = at(MeshChannel.Tangent);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    // The vertices are read and written as 32-bit words: a vertex is `stride / 4` of them and a channel starts at a whole word, which the packed
    // format guarantees. This is the hot loop of growing a cell (a cell of grass is a hundred thousand vertices), so no DataView, no calls in it.
    const words = stride >> 2, p = posAt >> 2, nr = normalAt >> 2, tg = tangentAt >> 2;
    const f32 = new Float32Array(vertices.buffer), raw = new Uint32Array(vertices.buffer);
    // The source once, as aligned words: read as floats for the channels that move, copied whole for the rest.
    const own = new Uint8Array(count * stride);
    own.set(source.vertices.subarray(0, count * stride));
    const base = new Float32Array(own.buffer), rawBase = new Uint32Array(own.buffer);
    const hasNormal = normalAt >= 0, hasTangent = tangentAt >= 0;
    plants.forEach((plant, n) => {
        const cos = Math.cos(plant.yaw), sin = Math.sin(plant.yaw), scale = plant.scale;
        // A plant on a slope that leans with it (a stone), turned after its yaw about the vertical; most stand upright, and skip it.
        const lean = plant.up ? leanTo(plant.up) : null;
        const first = n * count * words;
        // Every channel copied as it is; the three that move are then rewritten.
        raw.set(rawBase, first);
        for (let v = 0, o = first; v < count; v++, o += words) {
            if (posAt >= 0) {
                const x = base[v * words + p]! * scale, y = base[v * words + p + 1]! * scale, z = base[v * words + p + 2]! * scale;
                let wx = x * cos + z * sin, wy = y, wz = -x * sin + z * cos;
                if (lean) { const q = [wx, wy, wz]; lean(q); wx = q[0]!; wy = q[1]!; wz = q[2]!; }
                wx += plant.x; wy += plant.y; wz += plant.z;
                f32[o + p] = wx; f32[o + p + 1] = wy; f32[o + p + 2] = wz;
                if (wx < min[0]) min[0] = wx; if (wx > max[0]) max[0] = wx;
                if (wy < min[1]) min[1] = wy; if (wy > max[1]) max[1] = wy;
                if (wz < min[2]) min[2] = wz; if (wz > max[2]) max[2] = wz;
            }
            if (hasNormal) {
                const x = base[v * words + nr]!, y = base[v * words + nr + 1]!, z = base[v * words + nr + 2]!;
                f32[o + nr] = x * cos + z * sin; f32[o + nr + 2] = -x * sin + z * cos;
                if (lean) { const q = [f32[o + nr]!, y, f32[o + nr + 2]!]; lean(q); f32[o + nr] = q[0]!; f32[o + nr + 1] = q[1]!; f32[o + nr + 2] = q[2]!; }
            }
            if (hasTangent) {
                const x = base[v * words + tg]!, y = base[v * words + tg + 1]!, z = base[v * words + tg + 2]!;
                f32[o + tg] = x * cos + z * sin; f32[o + tg + 2] = -x * sin + z * cos;
                if (lean) { const q = [f32[o + tg]!, y, f32[o + tg + 2]!]; lean(q); f32[o + tg] = q[0]!; f32[o + tg + 1] = q[1]!; f32[o + tg + 2] = q[2]!; }
            }
        }
        const firstIndex = n * source.indices.length, shift = n * count;
        for (let i = 0; i < source.indices.length; i++) indices[firstIndex + i] = source.indices[i]! + shift;
    });
    if (plants.length === 0) { min.fill(0); max.fill(0); }
    return { channels: source.channels, vertexStride: stride, vertexCount: count * plants.length, vertices, indices, aabbMin: min, aabbMax: max };
}

/** Floats a placement takes in the engine's `MeshInstances`: three rows of a model matrix (translation last), then a tint. */
export const PLACEMENT_FLOATS = 16;

/**
 * Where each plant stands, as the placements of a `MeshInstances`: the same turn about the vertical, scale, lean with the ground and position that
 * buildPlacedMesh bakes into vertices, left as a matrix for the engine to apply to the one mesh every plant of the kind shares. `tint` is
 * multiplied into the renderer's colour per plant.
 */
export function buildPlacements(plants: readonly Plant[], tintOf?: (plant: Plant) => readonly [number, number, number, number]): Float32Array {
    const out = new Float32Array(plants.length * PLACEMENT_FLOATS);
    const column = [0, 0, 0];
    plants.forEach((plant, n) => {
        const cos = Math.cos(plant.yaw), sin = Math.sin(plant.yaw), scale = plant.scale;
        const lean = plant.up ? leanTo(plant.up) : null;
        const at = n * PLACEMENT_FLOATS;
        // The columns of the turn about the vertical, (cos, 0, -sin), (0, 1, 0) and (sin, 0, cos), each leant and scaled; the rows are written across them.
        for (let c = 0; c < 3; c++) {
            column[0] = c === 0 ? cos : c === 2 ? sin : 0;
            column[1] = c === 1 ? 1 : 0;
            column[2] = c === 0 ? -sin : c === 2 ? cos : 0;
            if (lean) lean(column);
            // A far version's plant is wider across the ground than its scale, as buildInstancedMesh makes it.
            const across = c === 1 ? scale : scale * (plant.spread ?? 1);
            for (let row = 0; row < 3; row++) out[at + row * 4 + c] = column[row]! * across;
        }
        if (plant.shear) {
            out[at + 1] = out[at + 1]! + plant.shear[0] * scale;
            out[at + 9] = out[at + 9]! + plant.shear[1] * scale;
        }
        out[at + 3] = plant.x;
        out[at + 7] = plant.y;
        out[at + 11] = plant.z;
        if (tintOf) {
            const tint = tintOf(plant);
            out[at + 12] = tint[0]; out[at + 13] = tint[1]; out[at + 14] = tint[2]; out[at + 15] = tint[3];
        } else {
            out[at + 12] = out[at + 13] = out[at + 14] = out[at + 15] = 1;
        }
    });
    return out;
}

/**
 * The mesh with its normals turned toward up by `amount` (0 leaves them, 1 makes them all up): a card that stands for a crown lit as a rounded thing
 * rather than as the flat it is. A copy; the source is shared by every plant of the kind.
 */
export function softenNormals(source: MeshData, amount: number): MeshData {
    const normal = source.channels.find((c) => c.semantic === MeshChannel.Normal && c.type === MeshChannelType.Float32 && c.components >= 3);
    const a = Math.min(Math.max(amount, 0), 1);
    if (!normal || a <= 0) return source;
    const vertices = new Uint8Array(source.vertices.subarray(0, source.vertexCount * source.vertexStride));
    const f32 = new Float32Array(vertices.buffer), words = source.vertexStride >> 2, at = normal.offset >> 2;
    for (let v = 0; v < source.vertexCount; v++) {
        const o = v * words + at;
        const x = f32[o]! * (1 - a), y = f32[o + 1]! * (1 - a) + a, z = f32[o + 2]! * (1 - a);
        const len = Math.hypot(x, y, z) || 1;
        f32[o] = x / len; f32[o + 1] = y / len; f32[o + 2] = z / len;
    }
    return { ...source, vertices };
}

/**
 * The plants a far version keeps of a share `keep`: those whose own number (`phase`) is under it (the number the Foliage shader thins by,
 * so the version holds exactly the plants still drawn where it takes over; `slack` keeps a few more for the switch), each grown to cover
 * the ground of those left out, `most` times at most. `up` is the share of that growth its height takes: at 0 it grows across the ground
 * only (a clump of flowers is no taller than a flower), at 1 the same every way.
 */
export function rankedPlants(plants: readonly Plant[], keep: number, most: number, slack = 1.25, up = 0, tilt = 0): readonly Plant[] {
    const share = Math.min(Math.max(keep, 1e-3), 1);
    if (share >= 1) return plants;
    const grow = Math.min(Math.sqrt(1 / share), Math.max(most, 1));
    const out: Plant[] = [];
    const tall = 1 + (grow - 1) * Math.min(Math.max(up, 0), 1);
    for (const p of plants) if (p.phase < share * slack) out.push({ ...p, scale: p.scale * tall, spread: (p.spread ?? 1) * (grow / tall), ...(tilt ? { tilt } : null) });
    return out;
}

/**
 * The plants a far version draws, when it draws a share `keep` of them (above 0 to 1): every n-th, n the nearest whole number to 1 / keep, each grown by the
 * square root of n (to a most of twice) so the ground they cover is what it was. The same plants every time: what is kept is a matter of order.
 * `already` is how many times thinner the plants were planned than they would be (a far plan with sparser spacing): the n-th is then every n / `already`-th.
 */
export function thinPlants(plants: readonly Plant[], keep: number, already = 1): readonly Plant[] {
    const n = Math.max(1, Math.round(1 / Math.min(Math.max(keep, 1e-3), 1)));
    if (n === 1) return plants;
    const grow = Math.min(Math.sqrt(n), 2), every = Math.max(1, Math.round(n / Math.max(already, 1)));
    const out: Plant[] = [];
    for (let i = 0; i < plants.length; i += every) out.push({ ...plants[i]!, scale: plants[i]!.scale * grow });
    return out;
}

/** The turn that takes up (0, 1, 0) to `n` the shortest way, applied to a vector in place; null when `n` is up. */
function leanTo(n: readonly [number, number, number]): ((v: number[]) => void) | null {
    const tilt = q.rotationTo({ x: 0, y: 1, z: 0 }, { x: n[0], y: n[1], z: n[2] });
    if (tilt.w === 1) return null;
    // Compose once per plant so every vertex and normal uses the same turn.
    const m = composeTRS({ x: 0, y: 0, z: 0 }, tilt, { x: 1, y: 1, z: 1 });
    return (v) => {
        const [x, y, z] = v as [number, number, number];
        v[0] = m[0]! * x + m[4]! * y + m[8]! * z;
        v[1] = m[1]! * x + m[5]! * y + m[9]! * z;
        v[2] = m[2]! * x + m[6]! * y + m[10]! * z;
    };
}

/** The rectangle of the plant's texture a card shows, in uv. */
export interface CardRect {
    u0: number;
    v0: number;
    u1: number;
    v1: number;
}

/** A strip-painted conifer can keep its silhouette even from above. One ring per tier, one tapered
 * trunk and no underside caps (the field draws both faces). Keep the cheaper card for small meshes. */
function reducedConifer(source: MeshData, rect: CardRect): MeshData | null {
    const sides = 8;
    // Two triangles per trunk side, one per tier side. At least two tiers and at most half the source triangles.
    const maxTiers = Math.floor(source.indices.length / (2 * 3 * sides)) - 2;
    if (maxTiers < 2) return null;
    const tree = coniferSections(source, reader(source, MeshChannel.Position, 3), reader(source, MeshChannel.TexCoord0, 2));
    if (!tree || tree.tiers.length > maxTiers) return null;
    const { u, stem, tiers } = tree;
    if (u < rect.u0 || u > rect.u1 || rect.v1 <= rect.v0 || tiers.some(t => t.base.v > rect.v1 || t.top.v < rect.v0)) return null;
    const b = newBuilder();
    const add = (r: number, y: number, v: number, x: number, z: number, slope: number) => {
        const length = Math.hypot(x, slope, z);
        return vertex(b, x * r, y, z * r, u, v, 1, 1, 1, x / length, slope / length, z / length);
    };
    // The rectangle is the foliage strip. Keep the trunk's own bark coordinates below it.
    const crop = (v: number) => Math.min(rect.v1, Math.max(rect.v0, v));
    for (const section of [stem, ...tiers]) {
        const { base, top } = section;
        const trunk = section === stem;
        const slope = (base.radius - top.radius) / (top.y - base.y);
        const tip = trunk ? -1 : add(0, top.y, crop(top.v), 0, 0, 1);
        const first = b.pos.length / 3;
        for (let i = 0; i < sides; i++) {
            const angle = 2 * Math.PI * i / sides, x = Math.sin(angle), z = Math.cos(angle);
            const a = add(base.radius, base.y, trunk ? base.v : crop(base.v), x, z, slope);
            const next = i + 1 === sides ? first : a + (trunk ? 2 : 1);
            if (trunk) {
                const high = add(top.radius, top.y, top.v, x, z, slope);
                b.idx.push(a, high, next, next, high, next + 1);
            } else b.idx.push(a, tip, next);
        }
    }
    return pack(b);
}

/** A field shares one distant tree at the origin. Merged cells and world decoration place the same tree per plant. */
export function buildPlantCards(source: MeshData, rect: CardRect, paint?: BladeParams['paint'], tent = false, plants: readonly Plant[] = [UNIT_PLANT]): MeshData {
    const reduced = tent && reducedConifer(source, rect);
    if (reduced) return buildInstancedMesh(reduced, plants, paint);
    const width = Math.max(source.aabbMax[0] - source.aabbMin[0], source.aabbMax[2] - source.aabbMin[2]);
    return buildBillboardMesh(plants, width, source.aabbMax[1] - source.aabbMin[1], rect, paint, tent);
}

/**
 * The far version of a plant: two cards crossed at right angles, as wide and as tall as the plant is, each showing the rectangle of the
 * plant's texture that is its picture. Cheap enough that a forest on the horizon is a few triangles a tree, and seen from any side.
 */
export function buildBillboardMesh(
    plants: readonly Plant[], width: number, height: number, rect: CardRect, paint?: BladeParams['paint'], triangle = false,
): MeshData {
    const b = newBuilder();
    const q = [0, 0, 0], up = [0, 1, 0];
    for (const plant of plants) {
        const w = width * plant.scale * 0.5, h = height * plant.scale;
        // A plant that leans (the ground's normal, or which way is up where it stands on a round world) has its cards lean with it, as its mesh does.
        const lean = plant.up ? leanTo(plant.up) : null;
        up[0] = 0; up[1] = 1; up[2] = 0;
        if (lean) lean(up);
        const corner = (x: number, y: number, z: number, u: number, v: number, c: readonly [number, number, number]): number => {
            q[0] = x; q[1] = y; q[2] = z;
            if (lean) lean(q);
            return vertex(b, plant.x + q[0]!, plant.y + q[1]!, plant.z + q[2]!, u, v, c[0], c[1], c[2], up[0]!, up[1]!, up[2]!);
        };
        for (const turn of [0, Math.PI / 2]) {
            const a = plant.yaw + turn;
            const cos = Math.cos(a), sin = Math.sin(a);
            const lower = paint ? paintColor(paint, 0, plant.shade) : [0, plant.phase, plant.shade * 0.6] as const;
            const upper = paint ? paintColor(paint, 1, plant.shade) : [1, plant.phase, plant.shade] as const;
            if (triangle) {
                // The card stands alone past the handoff. Its base must reach the root even without the detailed trunk.
                const uMid = (rect.u0 + rect.u1) / 2;
                const t0 = corner(-cos * w, 0, sin * w, rect.u0, rect.v0, lower);
                const t1 = corner(cos * w, 0, -sin * w, rect.u1, rect.v0, lower);
                const t2 = corner(0, h, 0, uMid, rect.v1, upper);
                b.idx.push(t0, t1, t2);
                continue;
            }
            const v0 = corner(-cos * w, 0, sin * w, rect.u0, rect.v0, lower);
            const v1 = corner(cos * w, 0, -sin * w, rect.u1, rect.v0, lower);
            const v2 = corner(cos * w, h, -sin * w, rect.u1, rect.v1, upper);
            const v3 = corner(-cos * w, h, sin * w, rect.u0, rect.v1, upper);
            b.idx.push(v0, v1, v2, v0, v2, v3);
        }
    }
    return pack(b);
}
