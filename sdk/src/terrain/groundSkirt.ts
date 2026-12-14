// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    groundSkirt.ts
 * @brief   Soil banked round the foot of something that stands in the ground, so it does not meet the ground in a ruled line.
 *
 * @details A foundation, a pillar or a wall pushed into the ground is cut off where the two cross, and no shading hides that: the outline
 *          itself is a box in a field. Here the ground is left as it is and a bank of soil is laid over the crossing: a strip round the
 *          footprint that stands against the sides, falls away outward and ends under the ground, uneven along its length, with a few
 *          stones on it. The ground is asked where it is (a terrain or the nearest planet), so the bank follows a slope and goes round a
 *          foundation whose far side stands deep in the hill.
 *
 *          It is the mesh of the entity's own MeshRenderer, so its material can be anything. Ground Blend suits it: the low outer part
 *          gives way to the picture of the ground behind it, whatever that ground is drawn with.
 */
import type { App } from '../app/app';
import type { Entity, Quat, Vec3 } from '../types';
import { defineComponent, MeshRenderer, Transform, type ComponentDef, type MeshRendererData, type TransformData } from '../ecs/component';
import { defineSystem, Schedule } from '../ecs/system';
import { Assets } from '../asset/AssetPlugin';
import { MeshChannel, MeshChannelType, packChannels, type MeshData } from '../asset/meshFormat';
import { q } from '../math/quat';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { PlanetRegistryRes } from './planetQuery';
import { TerrainsRes } from './terrainPlugin';

/** The fields of the `GroundSkirt` component. @experimental */
export interface GroundSkirtData {
    /** The footprint it goes round, along the entity's own x and z and centred on it, in world units. */
    sizeX: number;
    sizeZ: number;
    /** How far out from the footprint the soil reaches, in world units. */
    width: number;
    /** How high it stands against the sides, above the ground there, in world units. */
    height: number;
    /** How much its width and height wander along its length: 0 is even, 1 all but gone in places. */
    uneven: number;
    /** How far apart the stones on it are, in world units along its length; 0 lays none. */
    stoneGap: number;
    /** How big the biggest stones are, across, in world units. */
    stoneSize: number;
    /** The length of one repeat of its texture, in world units. */
    tile: number;
    seed: number;
}

/**
 * Banks soil round the foot of what stands here: draws a strip that follows the ground round the footprint as the mesh of the same
 * entity's MeshRenderer. The ground itself is not changed.
 *
 * @experimental
 */
export const GroundSkirt: ComponentDef<GroundSkirtData> = defineComponent<GroundSkirtData>('GroundSkirt', {
    sizeX: 400, sizeZ: 400, width: 70, height: 25, uneven: 0.6, stoneGap: 60, stoneSize: 16, tile: 150, seed: 1,
}, {
    worldUnitFields: ['sizeX', 'sizeZ', 'width', 'height', 'stoneGap', 'stoneSize', 'tile'],
    fields: {
        sizeX: { min: 0, unit: 'wu', category: 'Footprint', tooltip: 'The footprint it goes round, along the entity\'s own x axis and centred on it.' },
        sizeZ: { min: 0, unit: 'wu', category: 'Footprint', tooltip: 'The footprint it goes round, along the entity\'s own z axis and centred on it.' },
        width: { min: 0, unit: 'wu', category: 'Soil', tooltip: 'How far out from the footprint the soil reaches.' },
        height: { min: 0, unit: 'wu', category: 'Soil', tooltip: 'How high the soil stands against the sides, above the ground there.' },
        uneven: { min: 0, max: 1, step: 0.01, category: 'Soil', tooltip: 'How much its width and height wander along its length. 0 is even.' },
        tile: { min: 0.01, unit: 'wu', category: 'Soil', tooltip: 'The length of one repeat of its texture.' },
        stoneGap: { min: 0, unit: 'wu', category: 'Stones', tooltip: 'How far apart the stones on it are, along its length. 0 lays none.' },
        stoneSize: { min: 0, unit: 'wu', category: 'Stones', tooltip: 'How big the biggest stones are, across.' },
        seed: { step: 1, category: 'Soil', tooltip: 'Another seed is another bank of the same size.' },
    },
});

/** Where the ground is at points of the footprint's plane: for each (x, z) in the entity's space, the ground's y there, or null where one cannot be said. @experimental */
export type SkirtGround = (points: Float64Array, count: number) => Float64Array | null;

/** Rows out from the side, as shares of the width; the first stands a little inside the side, so nothing shows between them. */
const ROWS = [0, 0.12, 0.3, 0.52, 0.76, 1] as const;
/** The rows where the ground is read; between them it is taken as straight. */
const READ_ROWS = [0, 0.5, 1] as const;
const CORNER_STEPS = 4;
const MOST_COLUMNS = 512;

function hash(a: number, b: number, seed: number): number {
    let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise over the footprint's plane, 0 to 1: read by place, so the bank joins up with itself round the corners. */
function noise(x: number, z: number, seed: number): number {
    const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = hash(ix, iz, seed), b = hash(ix + 1, iz, seed), c = hash(ix, iz + 1, seed), d = hash(ix + 1, iz + 1, seed);
    return (a + (b - a) * ux) * (1 - uz) + (c + (d - c) * ux) * uz;
}

interface Column { x: number; z: number; nx: number; nz: number }

/** The footprint's outline, counter-clockwise from above, with the way out at each point; the corners are gone round in a few steps. */
function outline(halfX: number, halfZ: number, step: number): Column[] {
    const out: Column[] = [];
    const corners = [[halfX, halfZ], [halfX, -halfZ], [-halfX, -halfZ], [-halfX, halfZ]] as const;
    for (let side = 0; side < 4; side++) {
        const [x0, z0] = corners[side]!, [x1, z1] = corners[(side + 1) % 4]!;
        const angle = -side * Math.PI / 2;
        const nx = Math.cos(angle), nz = Math.sin(angle);
        const cells = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / step));
        for (let i = 0; i <= cells; i++) out.push({ x: x0 + (x1 - x0) * i / cells, z: z0 + (z1 - z0) * i / cells, nx, nz });
        for (let i = 1; i < CORNER_STEPS; i++) {
            const a = angle - (i / CORNER_STEPS) * Math.PI / 2;
            out.push({ x: x1, z: z1, nx: Math.cos(a), nz: Math.sin(a) });
        }
    }
    return out;
}

/** A stone: an octahedron cut once and pushed about, eight faces made thirty-two, each with its own flat normal. */
function stone(seed: number): number[][] {
    const at = (v: readonly number[]): number[] => {
        const len = Math.hypot(v[0]!, v[1]!, v[2]!), k = [v[0]! / len, v[1]! / len, v[2]! / len];
        const r = 0.72 + 0.28 * hash(Math.round(k[0]! * 97) * 31 + Math.round(k[1]! * 89), Math.round(k[2]! * 83), seed);
        return [k[0]! * r, k[1]! * r * 0.66, k[2]! * r];
    };
    const faces: number[][] = [];
    for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
        const a = [sx, 0, 0], b = [0, sy, 0], c = [0, 0, sz];
        const ab = [sx, sy, 0], bc = [0, sy, sz], ca = [sx, 0, sz];
        const flip = sx * sy * sz < 0;
        for (const t of [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]) {
            const [p, r, s] = flip ? [t[0]!, t[2]!, t[1]!] : [t[0]!, t[1]!, t[2]!];
            faces.push([...at(p), ...at(r), ...at(s)]);
        }
    }
    return faces;
}

/**
 * The bank's geometry in the entity's own space, or null where the ground under it cannot be said yet or it has no size.
 * @experimental
 */
export function buildGroundSkirt(skirt: GroundSkirtData, ground: SkirtGround): MeshData | null {
    const halfX = skirt.sizeX / 2, halfZ = skirt.sizeZ / 2, width = skirt.width;
    if (!(halfX > 0) || !(halfZ > 0) || !(width > 0)) return null;
    const around = 2 * (skirt.sizeX + skirt.sizeZ);
    const columns = outline(halfX, halfZ, Math.max(width * 0.45, around / (MOST_COLUMNS - 4 * (CORNER_STEPS + 1))));
    const uneven = Math.min(Math.max(skirt.uneven, 0), 1), seed = skirt.seed | 0;
    const wander = Math.max(width * 1.4, 1e-3), inside = Math.min(width * 0.08, halfX, halfZ), sink = Math.max(skirt.height * 0.25, width * 0.05);
    const n = columns.length;
    const widths = columns.map(({ x, z, nx, nz }) => width * (1 - uneven * 0.75 * noise((x + nx * width) / wander, (z + nz * width) / wander, seed)));
    const heights = columns.map(({ x, z, nx, nz }) => skirt.height * (1 - uneven * noise((x + nx * width) / wander, (z + nz * width) / wander, seed + 71)));

    const reads = new Float64Array(n * READ_ROWS.length * 2);
    READ_ROWS.forEach((t, r) => columns.forEach((c, i) => {
        const d = t * widths[i]!;
        reads[(r * n + i) * 2] = c.x + c.nx * d;
        reads[(r * n + i) * 2 + 1] = c.z + c.nz * d;
    }));
    const read = ground(reads, n * READ_ROWS.length);
    if (!read) return null;
    const groundY = (i: number, t: number): number => {
        const u = Math.min(Math.max(t, 0), 1) * 2, r = Math.min(Math.floor(u), 1), f = u - r;
        return read[r * n + i]! * (1 - f) + read[(r + 1) * n + i]! * f;
    };
    /** How high the soil stands over the ground, `t` of the way out: steep at the side and easing away, as loose soil lies. */
    const bank = (i: number, t: number): number => heights[i]! * (1 - t) ** 1.7;

    const position: number[] = [], normal: number[] = [], uv: number[] = [], color: number[] = [], index: number[] = [];
    const tile = Math.max(skirt.tile, 1e-3);
    for (let i = 0; i < n; i++) {
        const c = columns[i]!, w = widths[i]!;
        ROWS.forEach((t, r) => {
            // Inside, the row goes round a smaller footprint, so the strip does not fold over itself at a corner.
            const x = r === 0 ? Math.min(Math.max(c.x, inside - halfX), halfX - inside) : c.x + c.nx * t * w;
            const z = r === 0 ? Math.min(Math.max(c.z, inside - halfZ), halfZ - inside) : c.z + c.nz * t * w;
            const bump = r === 0 || r === ROWS.length - 1 ? 0 : (noise(x / (wander * 0.3), z / (wander * 0.3), seed + 13) - 0.5) * heights[i]! * 0.5 * uneven;
            position.push(x, groundY(i, t) + bank(i, t) + bump - (r === ROWS.length - 1 ? sink : 0), z);
            normal.push(0, 0, 0);
            uv.push(x / tile, z / tile);
            // Darker against the side, where less of the sky reaches.
            const shade = Math.round(255 * (0.62 + 0.38 * Math.min(1, t / 0.4)));
            color.push(shade, shade, shade, 255);
        });
    }
    const rows = ROWS.length;
    for (let i = 0; i < n; i++) for (let r = 0; r < rows - 1; r++) {
        const a = i * rows + r, b = a + 1, d = ((i + 1) % n) * rows + r, e = d + 1;
        index.push(a, b, d, b, e, d);
    }
    for (let k = 0; k < index.length; k += 3) {
        const [a, b, c] = [index[k]! * 3, index[k + 1]! * 3, index[k + 2]! * 3];
        const ux = position[b]! - position[a]!, uy = position[b + 1]! - position[a + 1]!, uz = position[b + 2]! - position[a + 2]!;
        const vx = position[c]! - position[a]!, vy = position[c + 1]! - position[a + 1]!, vz = position[c + 2]! - position[a + 2]!;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        for (const v of [a, b, c]) { normal[v] = normal[v]! + nx; normal[v + 1] = normal[v + 1]! + ny; normal[v + 2] = normal[v + 2]! + nz; }
    }

    if (skirt.stoneGap > 0 && skirt.stoneSize > 0) {
        const count = Math.min(512, Math.round(around / skirt.stoneGap));
        for (let s = 0; s < count; s++) {
            const i = Math.min(n - 1, Math.floor(hash(s, 1, seed) * n)), c = columns[i]!;
            const t = 0.2 + 0.75 * hash(s, 2, seed), d = t * widths[i]!;
            const size = skirt.stoneSize * 0.5 * (0.3 + 0.7 * hash(s, 3, seed) ** 2);
            const along = (hash(s, 4, seed) - 0.5) * width * 0.3;
            const cx = c.x + c.nx * d - c.nz * along, cz = c.z + c.nz * d + c.nx * along;
            const cy = groundY(i, t) + bank(i, t) + size * 0.12;
            const yaw = hash(s, 5, seed) * Math.PI * 2, cos = Math.cos(yaw), sin = Math.sin(yaw);
            const shade = Math.round(255 * (0.72 + 0.28 * hash(s, 6, seed)));
            for (const face of stone(seed * 31 + s)) {
                const first = position.length / 3, p = [0, 3, 6].map((o) => {
                    const x = face[o]! * size, z = face[o + 2]! * size;
                    return [x * cos + z * sin, face[o + 1]! * size, z * cos - x * sin];
                });
                const [a, b, e] = p as [number[], number[], number[]];
                const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!, vx = e[0]! - a[0]!, vy = e[1]! - a[1]!, vz = e[2]! - a[2]!;
                for (const v of p) {
                    position.push(cx + v[0]!, cy + v[1]!, cz + v[2]!);
                    normal.push(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
                    uv.push((cx + v[0]! + v[1]!) / tile, (cz + v[2]! + v[1]!) / tile);
                    color.push(shade, shade, shade, 255);
                }
                index.push(first, first + 1, first + 2);
            }
        }
    }
    return pack(position, normal, uv, color, index);
}

function pack(position: readonly number[], normal: readonly number[], uv: readonly number[], color: readonly number[], index: readonly number[]): MeshData {
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
        { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
    ]);
    const vertexCount = position.length / 3, vertices = new Uint8Array(vertexCount * vertexStride), view = new DataView(vertices.buffer);
    const at = (semantic: number): number => channels.find((c) => c.semantic === semantic)!.offset;
    const posAt = at(MeshChannel.Position), uvAt = at(MeshChannel.TexCoord0), colorAt = at(MeshChannel.Color), normalAt = at(MeshChannel.Normal);
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < vertexCount; v++) {
        const base = v * vertexStride, len = Math.hypot(normal[v * 3]!, normal[v * 3 + 1]!, normal[v * 3 + 2]!) || 1;
        for (let k = 0; k < 3; k++) {
            const p = position[v * 3 + k]!;
            view.setFloat32(base + posAt + k * 4, p, true);
            view.setFloat32(base + normalAt + k * 4, normal[v * 3 + k]! / len, true);
            if (p < min[k]!) min[k] = p;
            if (p > max[k]!) max[k] = p;
        }
        view.setFloat32(base + uvAt, uv[v * 2]!, true);
        view.setFloat32(base + uvAt + 4, uv[v * 2 + 1]!, true);
        for (let k = 0; k < 4; k++) view.setUint8(base + colorAt + k, color[v * 4 + k]!);
    }
    return { channels, vertexStride, vertexCount, vertices, indices: Uint32Array.from(index), aabbMin: min, aabbMax: max };
}

interface Frame { origin: Vec3; rotation: Quat; scale: Vec3 }

/** The ground a skirt at `frame` asks, and what changes when that ground does; null where there is no ground at all. */
function groundOf(app: App, { origin, rotation, scale }: Frame): { ground: SkirtGround; key: string; waiting: boolean } | null {
    const ax = q.rotate(rotation, { x: scale.x, y: 0, z: 0 }), ay = q.rotate(rotation, { x: 0, y: 1, z: 0 }), az = q.rotate(rotation, { x: 0, y: 0, z: scale.z });
    const tall = scale.y || 1;
    /** A point of the entity's plane in the world, and how far along the entity's up a world point lies from it. */
    const world = (x: number, z: number): [number, number, number] => [origin.x + ax.x * x + az.x * z, origin.y + ax.y * x + az.y * z, origin.z + ax.z * x + az.z * z];
    const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
    if (terrains?.hasActiveTerrain) {
        return {
            key: `t${(terrains as unknown as { revision_?: number }).revision_ ?? 0}`, waiting: terrains.loading,
            ground: (points, count) => {
                const out = new Float64Array(count);
                for (let i = 0; i < count; i++) {
                    const p = world(points[i * 2]!, points[i * 2 + 1]!);
                    const h = terrains.heightAt(p[0], p[2]);
                    if (h === null) return null;
                    out[i] = (h - p[1]) * ay.y / tall;
                }
                return out;
            },
        };
    }
    const registry = app.hasResource(PlanetRegistryRes) ? app.getResource(PlanetRegistryRes) : null;
    const entity = registry?.nearest(origin.x, origin.y, origin.z) ?? null;
    const planet = entity === null ? undefined : registry!.planets.get(entity);
    if (!planet) return null;
    const [cx, cy, cz] = planet.centre;
    return {
        key: `p${entity}:${planet.groundGeneration ?? 0}:${planet.worker?.levels?.length ?? 0}:${cx},${cy},${cz}`, waiting: !planet.sampleMany,
        ground: (points, count) => {
            const directions = new Float32Array(count * 3), reach = new Float64Array(count);
            const exact = new Float64Array(count * 3);
            for (let i = 0; i < count; i++) {
                const p = world(points[i * 2]!, points[i * 2 + 1]!), dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
                const len = Math.hypot(dx, dy, dz) || 1;
                exact[i * 3] = directions[i * 3] = dx / len;
                exact[i * 3 + 1] = directions[i * 3 + 1] = dy / len;
                exact[i * 3 + 2] = directions[i * 3 + 2] = dz / len;
                reach[i] = len;
            }
            const heights = planet.sampleMany?.(directions, count)?.heights;
            if (!heights) return null;
            return reach.map((len, i) => (planet.radius + heights[i]! - len) * (exact[i * 3]! * ay.x + exact[i * 3 + 1]! * ay.y + exact[i * 3 + 2]! * ay.z) / tall);
        },
    };
}

/** Frames a skirt's entity must have stood still before its soil is laid: a thing being carried about has none. */
const STILL_FRAMES = 3;

/** Keeps the soil of every `GroundSkirt` lying on the ground. Called once by the terrain support. */
export function installGroundSkirts(app: App): void {
    interface Built { key: string; handle: number; wanted: string; still: number }
    const built = new Map<Entity, Built>();
    const letGo = (entity: Entity): void => {
        const held = built.get(entity);
        built.delete(entity);
        if (held?.handle && app.hasResource(Assets)) app.getResource(Assets).releaseBuiltMesh(held.handle);
    };
    const draw = (entity: Entity, mesh: number): void => {
        const renderer = app.world.has(entity, MeshRenderer) ? app.world.get(entity, MeshRenderer) as MeshRendererData : null;
        app.world.insert(entity, MeshRenderer, { ...renderer, enabled: mesh !== 0, mesh } as Partial<MeshRendererData>);
    };
    app.world.onDespawn(letGo);
    app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
        const world = app.world;
        if (!app.hasResource(Assets)) return;
        const assets = app.getResource(Assets);
        for (const entity of [...built.keys()]) if (!world.valid(entity) || !world.has(entity, GroundSkirt)) letGo(entity);
        const entities = world.getEntitiesWithComponents([GroundSkirt, Transform]);
        if (!entities.length) return;
        world.ensureTransformsComposed();
        for (const entity of entities) {
            const t = world.get(entity, Transform) as TransformData;
            const frame: Frame = { origin: renderWorldPosition(world, entity, t), rotation: t.worldRotation, scale: t.worldScale };
            const ground = groundOf(app, frame);
            const key = JSON.stringify([world.get(entity, GroundSkirt), frame, ground?.key ?? '']);
            let held = built.get(entity);
            if (!held) built.set(entity, held = { key: '', handle: 0, wanted: '', still: 0 });
            if (held.key === key) continue;
            if (held.wanted !== key) {
                held.wanted = key;
                held.still = 0;
                // What was laid for the place it has left is not carried along with it.
                if (held.handle) draw(entity, 0);
                continue;
            }
            if (++held.still < STILL_FRAMES || !ground || ground.waiting) continue;
            const mesh = buildGroundSkirt(world.get(entity, GroundSkirt) as GroundSkirtData, ground.ground);
            // No answer from the ground is "not yet"; a skirt with no size is done.
            if (!mesh && (world.get(entity, GroundSkirt) as GroundSkirtData).width > 0) { held.still = -30; continue; }
            const handle = mesh ? assets.createMesh(mesh) : 0;
            if (held.handle) assets.releaseBuiltMesh(held.handle);
            held.key = key;
            held.handle = handle;
            draw(entity, handle);
        }
    }, { name: 'GroundSkirtSystem' }));
}
