// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    cellBuild.ts
 * @brief   One cell of a Foliage, from where its plants may stand to the geometry of them: the part that is only computation.
 *
 * @details Growing a cell is two things. Working out where its plants stand and what they look like — a few thousand questions of the
 *          ground, then tens of thousands of vertices — is arithmetic on data, 4 to 12 ms of it a cell. Putting the result in the world
 *          (two meshes on the GPU and an entity) is the engine's, and quick.
 *
 *          The first is here, as one function of plain data, so it runs the same wherever it is called: on a worker, which is where it
 *          belongs, or on the main thread where a worker cannot be given the ground (a terrain with modifiers laid on it, a game's own
 *          provider). One implementation is also why the two cannot come to disagree about a cell.
 */
import { MeshChannel, type MeshData } from '../asset/meshFormat';
import { fieldPoint, type FieldArea, type FieldAxes } from './fieldArea';
import { buildPlantCards, buildGrassMesh, rankedPlants, buildInstancedMesh, scatterCell, type Ground, type Plant } from './builder';

/** The ground a cell's plants stand on, as the terrain answers it. */
export interface CellGround {
    heightAt(x: number, z: number): number | null;
    normalAt(x: number, z: number): readonly [number, number, number] | null;
}

/** What a cell is grown against: the ground (or a flat height where there is none), the water, the zones that keep plants out. */
export interface CellSurroundings {
    ground: CellGround | null;
    /** The height of the ground where there is no terrain: the Foliage entity's own. */
    flatY: number;
    water: { depthAt(x: number, z: number, y: number): number | null } | null;
    zones: { excluding(x: number, z: number, radius: number, tags: readonly string[], seed: number): unknown } | null;
    density?: DensityMap | null;
    /** How large a plant stands by where it is, 0 to 1 of its own size: read as the density map is. */
    scale?: DensityMap | null;
}

/** A blade's or a plant's own colours, where no material paints it. */
export type CellPaint = { base: [number, number, number]; tip: [number, number, number] } | null;

/** One cell to grow: plain data, so it can be sent to a worker as it is. */
export interface FoliageCellSpec {
    /** The cell's centre and dimensions in the world, and how many plants are tried in it. */
    centerX: number;
    centerZ: number;
    size: number;
    sizeZ?: number;
    /** The grid axes when the sampled cell is turned or mirrored. */
    gridAxes?: FieldAxes;
    /** Scale inherited by the generated mesh when it is parented to the field. */
    parentScale?: { x: number; y: number; z: number };
    count: number;
    seed: number;
    cellKey: number;
    minScale: number;
    maxScale: number;
    minUp: number;
    heightMin: number;
    heightMax: number;
    /** The deepest water a plant may stand in. */
    waterDepth: number;
    /** How far from a zone's edge a plant is kept, and what it is kept out as. */
    zonePadding: number;
    tags: string[];
    /** The Foliage entity's height: the plants carry the ground's height relative to it. */
    baseY: number;
    /** The copies of a mesh carry, in a second uv, where each vertex of a head sits from its plant's axis: what a shader turns the head about. */
    seats?: boolean;
    paint: CellPaint;
    /**
     * The far versions: how many there are (1 to 3), the share of its plants each keeps of the one before, the most a kept plant is
     * grown by, and whether a mesh's far version is cards (a tree) or the plant itself, fewer and larger. With `only`, the cell is that one
     * version alone (0 the near one), marked with its band: each version is then a layer of cells of its own, grown only as far out as it is drawn.
     */
    far: { levels: number; keep: number; grow: number; cards: boolean; only?: number | null; up?: number; tilt?: number };
    /** Grass, as blades of this size; or copies of a mesh, with the card its far version is drawn as. */
    look: { kind: 'grass'; bladeHeight: number; bladeWidth: number; bladeLean?: number }
        | { kind: 'mesh'; card: { u0: number; v0: number; u1: number; v1: number }; tent: boolean };
}

/** How densely plants stand over an area, read from an image's red: 0 none, 255 as many as the field asks. Nothing grows off it. */
export interface DensityMap extends FieldArea {
    width: number;
    height: number;
    values: Uint8Array;
}

/** The share of plants that stand at (x, z), 0 to 1: the four texels about it blended. */
export function densityAt(map: DensityMap, x: number, z: number): number {
    const dx = x - map.originX, dz = z - map.originZ;
    const axes = map.gridAxes;
    const u = (axes ? dx * axes[0] + dz * axes[1] : dx) / map.sizeX;
    const v = (axes ? dx * axes[2] + dz * axes[3] : dz) / map.sizeZ;
    if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return 0;
    const fx = Math.min(u * map.width - 0.5, map.width - 1), fz = Math.min(v * map.height - 0.5, map.height - 1);
    const x0 = Math.max(Math.floor(fx), 0), z0 = Math.max(Math.floor(fz), 0);
    const x1 = Math.min(x0 + 1, map.width - 1), z1 = Math.min(z0 + 1, map.height - 1);
    const tx = Math.min(Math.max(fx - x0, 0), 1), tz = Math.min(Math.max(fz - z0, 0), 1);
    const at = (ix: number, iz: number): number => map.values[iz * map.width + ix]!;
    return ((at(x0, z0) * (1 - tx) + at(x1, z0) * tx) * (1 - tz) + (at(x0, z1) * (1 - tx) + at(x1, z1) * tx) * tz) / 255;
}

/** A number from 0 to 1 that is a place's own, whichever cell or thread asks: which plants a density thins out. */
function lot(x: number, z: number, seed: number): number {
    let h = Math.imul(Math.floor(x * 64) | 0, 374761393) ^ Math.imul(Math.floor(z * 64) | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Both placement paths use the water query's depth at the candidate's ground height. */
function waterTooDeep(water: CellSurroundings['water'], limit: number, x: number, z: number, y: number): boolean {
    const depth = water?.depthAt(x, z, y);
    return depth != null && depth > limit;
}

/** Where a plant may stand in a cell, as `scatterCell` asks it. */
export function cellGround(spec: FoliageCellSpec, around: CellSurroundings): Ground {
    return (x, z) => {
        if (around.zones?.excluding(x, z, Math.max(0, spec.zonePadding), spec.tags, spec.seed)) return null;
        if (around.density && lot(x, z, spec.seed) >= densityAt(around.density, x, z)) return null;
        // With a terrain, a plant stands where there is ground and nowhere else; with none, the area is flat at the entity's height.
        const y = around.ground ? around.ground.heightAt(x, z) : around.flatY;
        if (y === null) return null;
        // Nor under water deeper than it may stand in.
        if (waterTooDeep(around.water, spec.waterDepth, x, z, y)) return null;
        if (!around.ground) return { y, up: 1 };
        const n = around.ground.normalAt(x, z);
        return { y, up: n ? n[1] : 1 };
    };
}

/** A plant under this share of its own size is not there. */
const LEAST_SIZE = 0.03;

/** The plants at the size the scale map gives each where it stands (their places are from the cell's centre), without those it takes to nothing. */
export function plantsSized(plants: readonly Plant[], map: DensityMap, centerX: number, centerZ: number, axes?: FieldAxes): Plant[] {
    const out: Plant[] = [];
    for (const p of plants) {
        const [x, z] = fieldPoint(centerX, centerZ, p.x, p.z, axes);
        const share = densityAt(map, x, z);
        if (share >= LEAST_SIZE) out.push(share >= 1 ? p : { ...p, scale: p.scale * share });
    }
    return out;
}

/**
 * The geometry of a cell: its near mesh and its far one, or none where nothing grows in it. `source` is the plant's own mesh for a
 * cell of copies, and not read for grass.
 */
export function buildFoliageCell(spec: FoliageCellSpec, around: CellSurroundings, source: MeshData | null): MeshData[] {
    const sized = cellPlants(spec, around);
    if (sized.length === 0) return [];
    const levels = Math.min(Math.max(Math.floor(spec.far.levels), 1), 3);
    const share = (level: number): number => Math.pow(Math.min(Math.max(spec.far.keep, 0.01), 1), level);
    // Where each version is a layer of its own the shader widens every blade as its neighbours thin, at any distance; here a far blade is made wider once.
    const wider = (level: number): number => (spec.far.only != null ? 1 : Math.min(Math.sqrt(1 / share(level)), Math.max(spec.far.grow, 1)));
    const only = spec.far.only ?? null;
    const band = only === null ? undefined : only;
    const copies = (level: number): MeshData | null => {
        const kept = keptAt(spec, sized, level);
        return kept.length === 0 ? null : buildInstancedMesh(source!, kept, spec.paint, band, !!spec.seats);
    };
    // A far blade is one quad, a little taller and as much wider as covers the ground of the ones left out: grass grows broader, not higher.
    const blades = (level: number): MeshData | null => {
        if (spec.look.kind !== 'grass') return null;
        const blade = { height: spec.look.bladeHeight, width: spec.look.bladeWidth, lean: spec.look.bladeLean, paint: spec.paint, band };
        if (level === 0) return buildGrassMesh(sized, { ...blade, segments: 3, thin: 1 });
        const kept = rankedPlants(sized, share(level), 1);
        return kept.length === 0 ? null : buildGrassMesh(kept, { ...blade, height: blade.height * 1.1, width: blade.width * wider(level), segments: 1, thin: 1 });
    };
    if (spec.look.kind === 'mesh' && !source) throw new Error('a cell of copies needs the mesh it copies');
    const version = spec.look.kind === 'mesh' ? copies : blades;
    if (only !== null) {
        const mesh = version(Math.min(Math.max(Math.floor(only), 0), levels));
        return mesh ? [mesh] : [];
    }
    if (spec.look.kind === 'mesh' && spec.far.cards) {
        return [copies(0)!, buildPlantCards(source!, spec.look.card, spec.paint, spec.look.tent, sized)];
    }
    // A far version with no plant left is the end of them: past the last, the cell draws nothing.
    const out: MeshData[] = [];
    for (let level = 0; level <= levels; level++) {
        const mesh = version(level);
        if (!mesh) break;
        out.push(mesh);
    }
    return out;
}

/** A cell's plants, where they stand relative to its centre (in the parented mesh's space), at their sizes: none where nothing grows. */
export function cellPlants(spec: FoliageCellSpec, around: CellSurroundings): Plant[] {
    const sample = cellGround(spec, around);
    const axes = spec.gridAxes;
    // A turned cell scatters relative to its own centre; terrain, water and exclusion queries still use world XZ.
    const ground: Ground = axes ? (x, z) => sample(...fieldPoint(spec.centerX, spec.centerZ, x, z, axes)) : sample;
    const plants = scatterCell({
        centerX: axes ? 0 : spec.centerX, centerZ: axes ? 0 : spec.centerZ, size: spec.size, sizeZ: spec.sizeZ, count: spec.count, seed: spec.seed, cellKey: spec.cellKey,
        minScale: spec.minScale, maxScale: spec.maxScale, minUp: spec.minUp, heightMin: spec.heightMin, heightMax: spec.heightMax,
    }, ground);
    if (plants.length === 0) return [];
    const sized = around.scale ? plantsSized(plants, around.scale, spec.centerX, spec.centerZ, axes) : plants;
    // Sample the ground and maps in world space, then put the plant anchors in the parented mesh's space.
    const sx = spec.parentScale?.x ?? 1, sy = spec.parentScale?.y ?? 1, sz = spec.parentScale?.z ?? 1;
    for (const p of sized) {
        p.x /= axes ? Math.abs(sx) : sx;
        p.y = (p.y - spec.baseY) / sy;
        p.z /= axes ? Math.abs(sz) : sz;
    }
    return sized;
}

/** The plants a mesh field's version `level` keeps of a cell's (0 all of them): fewer, and larger to cover the ground of those left out. */
function keptAt(spec: FoliageCellSpec, sized: readonly Plant[], level: number): readonly Plant[] {
    if (level === 0) return sized;
    const share = Math.pow(Math.min(Math.max(spec.far.keep, 0.01), 1), level);
    return rankedPlants(sized, share, spec.far.grow, undefined, spec.far.up ?? 0, spec.far.tilt ?? 0);
}

/** One version of a mesh field's cell, as plants each drawn by its own instance of the field's shared mesh. */
export interface CellVersion {
    /** 0 the near version, 1 to 3 a far one; the cards are a far version of their own. */
    level: number;
    cards: boolean;
    plants: readonly Plant[];
}

/**
 * The versions of a mesh field's cell, as buildFoliageCell makes them but as plants rather than copies: the plants are drawn as instances
 * of one mesh the field shares, so a cell costs its placements and not its plants' vertices. The same plants as the copies would be.
 */
export function foliageCellVersions(spec: FoliageCellSpec, around: CellSurroundings): CellVersion[] {
    const sized = cellPlants(spec, around);
    if (sized.length === 0) return [];
    const levels = Math.min(Math.max(Math.floor(spec.far.levels), 1), 3);
    if (spec.far.only != null) {
        const level = Math.min(Math.max(Math.floor(spec.far.only), 0), levels);
        const plants = keptAt(spec, sized, level);
        return plants.length === 0 ? [] : [{ level, cards: false, plants }];
    }
    if (spec.far.cards) return [{ level: 0, cards: false, plants: sized }, { level: 1, cards: true, plants: sized }];
    const out: CellVersion[] = [];
    for (let level = 0; level <= levels; level++) {
        const plants = keptAt(spec, sized, level);
        if (plants.length === 0) break;
        out.push({ level, cards: false, plants });
    }
    return out;
}

/** Texels along a side of a cell's grass grid: half a metre apart over a 16 m cell, finer than any ground a blade stands on. */
export const GRASS_GRID_SIDE = 33;

/** A cell's grass grid: what the shader stands the shared patch's blades on (u_grassGrid), and the heights its 0 and 1 stand for. */
export interface GrassGrid {
    side: number;
    /** RGBA a texel, rows along x from the cell's least z: height in red and green (16 bits), share standing in blue, size in alpha. */
    bytes: Uint8Array;
    /** The height of the grid's 0 and how far its 1 is above it, in the cell's mesh space (from the field's own height). */
    min: number;
    range: number;
    /** The cell's sides in its mesh space, which the patch is laid over. */
    sizeX: number;
    sizeZ: number;
}

/** A cell's sides in the space its mesh is drawn in (the field's scale taken out), as cellPlants puts its plants. */
function localSides(spec: FoliageCellSpec): { x: number; z: number; sx: number; sz: number } {
    const sx = spec.parentScale?.x ?? 1, sz = spec.parentScale?.z ?? 1;
    const ax = spec.gridAxes ? Math.abs(sx) : sx, az = spec.gridAxes ? Math.abs(sz) : sz;
    return { x: spec.size / Math.abs(ax), z: (spec.sizeZ ?? spec.size) / Math.abs(az), sx: ax, sz: az };
}

/**
 * What a cell of grass is, for the GPU to grow it from: the ground under it at GRASS_GRID_SIDE by GRASS_GRID_SIDE places, how many of
 * the blades stand at each (the density map, and none in a zone, in water too deep, on a slope too steep or out of the band of heights)
 * and how tall they are (the scale map). Cells that cross a terrain edge or the water-depth limit use exact per-blade placement.
 * Interpolating these boundaries could leave blades without ground or in deep water. Null when there is no grass to place.
 */
export function grassCellGrid(spec: FoliageCellSpec, around: CellSurroundings): GrassGrid | 'edge' | null {
    const n = GRASS_GRID_SIDE, sides = localSides(spec);
    const sy = spec.parentScale?.y ?? 1;
    const heights = new Float32Array(n * n), stand = new Float32Array(n * n), size = new Float32Array(n * n);
    let any = false, hasPlantableGround = false, hasBlockedGround = false, min = Infinity, max = -Infinity;
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
            const k = j * n + i;
            // The place in the field's own units, then in the world, as cellPlants scatters and stands a plant.
            const fx = (i / (n - 1) - 0.5) * sides.x * sides.sx, fz = (j / (n - 1) - 0.5) * sides.z * sides.sz;
            const [x, z] = spec.gridAxes ? fieldPoint(spec.centerX, spec.centerZ, fx, fz, spec.gridAxes) : [spec.centerX + fx, spec.centerZ + fz];
            const y = around.ground ? around.ground.heightAt(x, z) : around.flatY;
            if (y === null || waterTooDeep(around.water, spec.waterDepth, x, z, y)) {
                if (hasPlantableGround) return 'edge';
                hasBlockedGround = true;
                continue;
            }
            if (hasBlockedGround) return 'edge';
            hasPlantableGround = true;
            heights[k] = (y - spec.baseY) / sy;
            let share = around.density ? densityAt(around.density, x, z) : 1;
            if (share > 0 && around.zones?.excluding(x, z, Math.max(0, spec.zonePadding), spec.tags, spec.seed)) share = 0;
            if (share > 0 && (y < spec.heightMin || y > spec.heightMax)) share = 0;
            if (share > 0 && around.ground) {
                const up = around.ground.normalAt(x, z)?.[1] ?? 1;
                share *= Math.min(Math.max((up - spec.minUp) / 0.04 + 0.5, 0), 1);
            }
            stand[k] = share;
            size[k] = around.scale ? densityAt(around.scale, x, z) : 1;
            if (share > 0) any = true;
        }
    }
    if (!any) return null;
    for (const h of heights) { if (h < min) min = h; if (h > max) max = h; }
    const range = Math.max(max - min, 1e-6);
    const bytes = new Uint8Array(n * n * 4);
    for (let k = 0; k < n * n; k++) {
        const q = Math.round(((heights[k]! - min) / range) * 65535);
        bytes[k * 4] = q >> 8;
        bytes[k * 4 + 1] = q & 255;
        bytes[k * 4 + 2] = Math.round(Math.min(Math.max(stand[k]!, 0), 1) * 255);
        bytes[k * 4 + 3] = Math.round(Math.min(Math.max(size[k]!, 0), 1) * 255);
    }
    return { side: n, bytes, min, range, sizeX: sides.x, sizeZ: sides.z };
}

/**
 * The patch of blades every cell of a grass field draws for its version `level` (0 the near one), each blade's root in its second uv:
 * the field's own count of blades over one cell's square at the field's sizes, on flat ground, the shader standing them where the cell's
 * grid says. A far version holds the blades the near one ranks first, so a blade does not jump from one to the next.
 */
export function buildGrassTemplate(spec: FoliageCellSpec, level: number, straight = false): MeshData | null {
    if (spec.look.kind !== 'grass') return null;
    const sides = localSides(spec);
    const plants = scatterCell({
        centerX: 0, centerZ: 0, size: sides.x, sizeZ: sides.z, count: spec.count, seed: spec.seed, cellKey: 0,
        minScale: spec.minScale, maxScale: spec.maxScale, minUp: 0, heightMin: -Infinity, heightMax: Infinity,
    }, () => ({ y: 0, up: 1 }));
    const share = Math.pow(Math.min(Math.max(spec.far.keep, 0.01), 1), level);
    const kept = level === 0 ? plants : rankedPlants(plants, share, 1);
    if (kept.length === 0) return null;
    const blade = { height: spec.look.bladeHeight, width: spec.look.bladeWidth, lean: spec.look.bladeLean, paint: spec.paint, band: level, roots: true };
    // The near version's straight blades (past its curved ones) are its own blades, as tall, in one triangle each.
    if (level === 0) return buildGrassMesh(kept, { ...blade, segments: straight ? 1 : 3, thin: 1 });
    return buildGrassMesh(kept, { ...blade, height: blade.height * 1.1, segments: 1, thin: 1 });
}

/** The blades of a grass patch ({@link buildGrassTemplate}): each one's root, and the run of the patch's indices that draws it. */
export interface GrassPatchBlades {
    roots: Float32Array;
    firstIndex: Uint32Array;
    indexCount: Uint32Array;
    indices: Uint32Array;
}

/** Finds a patch's blades from its triangles: a run of triangles whose first vertices share a root is one blade. Null for a patch
 *  without roots. */
export function grassPatchBlades(patch: MeshData): GrassPatchBlades | null {
    const seat = patch.channels.find((c) => c.semantic === MeshChannel.TexCoord1);
    if (!seat || patch.indices.length === 0) return null;
    const view = new DataView(patch.vertices.buffer, patch.vertices.byteOffset, patch.vertices.byteLength);
    const rootX = (v: number) => view.getFloat32(v * patch.vertexStride + seat.offset, true);
    const rootZ = (v: number) => view.getFloat32(v * patch.vertexStride + seat.offset + 4, true);
    const roots: number[] = [], first: number[] = [], count: number[] = [];
    let x = NaN, z = NaN;
    for (let t = 0; t < patch.indices.length; t += 3) {
        const v = patch.indices[t]!;
        const rx = rootX(v), rz = rootZ(v);
        if (rx !== x || rz !== z) {
            x = rx; z = rz;
            roots.push(rx, rz); first.push(t); count.push(0);
        }
        count[count.length - 1]! += 3;
    }
    return { roots: new Float32Array(roots), firstIndex: new Uint32Array(first), indexCount: new Uint32Array(count), indices: patch.indices };
}

/** The Foliage shader's grassHash, in the shader's 32-bit floats: a blade's own number from its root. */
function grassHash(x: number, y: number): number {
    const f = Math.fround;
    const fract32 = (v: number) => f(v - Math.floor(v));
    let qx = fract32(f(x * f(0.1031))), qy = fract32(f(y * f(0.1031))), qz = qx;
    const d = f(f(f(qx * f(qy + f(33.33))) + f(qy * f(qz + f(33.33)))) + f(qz * f(qx + f(33.33))));
    qx = f(qx + d); qy = f(qy + d); qz = f(qz + d);
    return fract32(f(f(qx + qy) * qz));
}

/**
 * The patch's indices that draw the blades standing in a cell: the test the Foliage shader's grassPlace makes of each blade, on the cell's
 * grid turned by `turn` (the columns of a 2x2) and slid by `shift`, as the cell's material instance is given them. A hair generous, as the
 * shader's arithmetic is not this one's to the last bit: a blade let through here that the shader finds bare is still folded there.
 */
export function grassStandingIndices(blades: GrassPatchBlades, grid: GrassGrid, turn: readonly [number, number, number, number],
                                     shift: readonly [number, number]): Uint32Array {
    const side = grid.side, last = side - 1, bytes = grid.bytes;
    const sizeX = Math.max(grid.sizeX, 1e-3), sizeZ = Math.max(grid.sizeZ, 1e-3);
    const [a, b, c, d] = turn;
    const kept: number[] = [];
    let total = 0;
    const n = blades.firstIndex.length;
    for (let i = 0; i < n; i++) {
        const rx = blades.roots[i * 2]!, rz = blades.roots[i * 2 + 1]!;
        let ax = a * rx + c * rz + shift[0] + sizeX * 0.5, az = b * rx + d * rz + shift[1] + sizeZ * 0.5;
        ax -= sizeX * Math.floor(ax / sizeX);
        az -= sizeZ * Math.floor(az / sizeZ);
        const fx = Math.min(Math.max(ax / sizeX * last, 0), last), fz = Math.min(Math.max(az / sizeZ * last, 0), last);
        const ix = Math.min(Math.floor(fx), last), iz = Math.min(Math.floor(fz), last);
        const jx = Math.min(ix + 1, last), jz = Math.min(iz + 1, last);
        const tx = fx - ix, tz = fz - iz;
        const at = (x: number, z: number, k: number) => bytes[(z * side + x) * 4 + k]! / 255;
        const mixed = (k: number) => {
            const near = at(ix, iz, k) + (at(jx, iz, k) - at(ix, iz, k)) * tx;
            const far = at(ix, jz, k) + (at(jx, jz, k) - at(ix, jz, k)) * tx;
            return near + (far - near) * tz;
        };
        const stand = mixed(2);
        if (stand <= 0 || mixed(3) < 0.03 - 0.004 || grassHash(rx, rz) >= stand + 0.01) continue;
        kept.push(i);
        total += blades.indexCount[i]!;
    }
    const out = new Uint32Array(total);
    let o = 0;
    for (const i of kept) {
        const from = blades.firstIndex[i]!;
        out.set(blades.indices.subarray(from, from + blades.indexCount[i]!), o);
        o += blades.indexCount[i]!;
    }
    return out;
}

/** The buffers of a cell's meshes, to hand them between threads without a copy. */
export function cellTransfers(meshes: readonly MeshData[]): ArrayBuffer[] {
    const out: ArrayBuffer[] = [];
    for (const m of meshes) out.push(m.vertices.buffer as ArrayBuffer, m.indices.buffer as ArrayBuffer);
    return out;
}
