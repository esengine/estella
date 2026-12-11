// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    source.ts
 * @brief   Where the ground's height and paint come from: a field over an area, or noise that goes on for ever.
 *
 * @details The terrain draws from height pages (pages.ts) and answers the CPU (what stands on it, what floats over it) from the same
 *          numbers, so both ask one source. Positions are in the terrain's own space (its entity at the origin), heights in world units
 *          above it.
 *            - An area is a heightfield (a heightmap, or noise made once and worn by rain) over `sizeX` by `sizeZ`, painted by its splatmap
 *              or by height and slope, with dirt where the rain ran.
 *            - An infinite ground is noise read at any (x, z), so it never ends and the same seed is the same ground everywhere. Rain cannot
 *              be run over ground that has no edge, so its wear is the noise's own: each octave is damped where the octaves under it are
 *              already steep, which leaves smooth valleys between sharp ridges and gullies down the slopes.
 */
import { normalizeLegacyPaint, paintWeights, sampleSplatBanks } from './paint';
import { initialPaintWeights, materialPaintWeights, writeMaterialPaintWeights, writeWeightBytes, type TerrainPaintTarget } from './paintLayers';
import type { TerrainData } from './terrainPlugin';
import { sampleHeight, sampleHeightSmooth, terrainNormal, terrainNormalSmooth, type Heightfield } from './heightfield';

/** The ground a terrain draws, as the pages and the CPU read it. */
export interface TerrainSource {
    /** Whether the ground goes on for ever (no edge to clip, no area to bake). */
    readonly infinite: boolean;
    /** The area the ground covers, [minX, minZ, maxX, maxZ] in the terrain's space; null for an infinite one. */
    readonly bounds: readonly [number, number, number, number] | null;
    /** The least and the most the height can be: what the pages encode their heights over. */
    readonly minHeight: number;
    readonly maxHeight: number;
    /** The height at (x, z), or null off the area (or where a provider has not answered yet). */
    height(x: number, z: number): number | null;
    /** The ground's unit normal at (x, z), or null where the height is not known. */
    normal(x: number, z: number): [number, number, number] | null;
    /** The weights of the layers (up to eight; the first four by default grass, dirt, snow, rock) at (x, z), where the ground there is `h` high and faces `ny` up. */
    paint(x: number, z: number, h: number, ny: number): LayerWeights;
    /**
     * The same weights in an array the source keeps and writes over at its next call: for a caller that reads them at once and asks
     * again (a page is thousands of samples), which then makes no array a sample. Absent, `paint` is asked.
     */
    paintShared?(x: number, z: number, h: number, ny: number): LayerWeights;
    /**
     * The ground over a grid of `count` by `count` samples `spacing` apart from (x0, z0), when the source samples whole regions (a
     * provider, which may answer later); without it the pages read `height` and `paint` point by point.
     */
    region?(x0: number, z0: number, spacing: number, count: number, options?: TerrainRegionOptions): TerrainRegionSamples | Promise<TerrainRegionSamples>;
}

/** Controls the fallback data a terrain source can use for a regional query. */
export interface TerrainRegionOptions {
    /** Allow the overview to fill in tiles that could not be read when drawing a page. */
    allowOverview?: boolean;
}

/**
 * Region samples: heights and optional banks of four weights per sample. `paint`
 * covers layers 1–4 and `paint2` covers 5–8. When either is supplied, an omitted
 * bank contributes zero. When both are omitted, pages sample the source's paint.
 * A zero byte in `paintMask` also delegates paint for that sample. The region may
 * supply a fallback, otherwise the source's point paint is used.
 */
export interface TerrainRegionSamples {
    heights: Float32Array;
    paint?: Float32Array;
    paint2?: Float32Array;
    paintMask?: Uint8Array;
    paintFallback?: TerrainSource['paint'];
    /** Equivalent fallback whose weights may be reused. Read immediately and keep them out of user repaint callbacks. */
    paintFallbackShared?: TerrainSource['paint'];
}

/** The weights of a terrain's layers at a point, in order: four or eight of them (a missing one weighs nothing). */
export type LayerWeights = readonly number[];

/** The pixels of a splatmap, as the terrain read them. */
export interface Splat { width: number; height: number; pixels: Uint8Array }

/** What an area's ground is made of, as plain data a worker can rebuild it from. */
export interface FieldSourceData {
    field: Heightfield;
    params: Pick<TerrainData, 'sizeX' | 'sizeZ' | 'height' | 'rockSlope' | 'dirtHeight' | 'snowHeight'> & { smooth?: boolean; cellSize?: number };
    splat: Splat | null;
    splat2: Splat | null;
    flow: Float32Array | null;
    paintLayout?: TerrainPaintTarget[];
    range: [number, number];
}

/**
 * An area's ground: a field of heights (0 to 1 over `range`, from 0 to `height` by default), centred on the terrain, with its splatmap
 * and where its rain ran.
 */
export class FieldSource implements TerrainSource {
    readonly infinite = false;
    readonly bounds: readonly [number, number, number, number];
    readonly minHeight: number;
    readonly maxHeight: number;
    readonly pageSlopeRadius: readonly [x: number, z: number];
    /** Farthest height sample the field's interpolation can read, in texels. */
    readonly heightFilterRadius: 1 | 2;

    constructor(
        readonly field: Heightfield,
        private readonly data: FieldSourceData['params'],
        private splat: Splat | null,
        private readonly flow: Float32Array | null,
        range: readonly [number, number] = [0, data.height],
        private splat2: Splat | null = null,
        public paintLayout?: TerrainPaintTarget[],
    ) {
        this.bounds = [-data.sizeX / 2, -data.sizeZ / 2, data.sizeX / 2, data.sizeZ / 2];
        [this.minHeight, this.maxHeight] = range;
        // A page's shading uses the same footprint at every LOD. Retain at least the finest mesh cell's
        // width on each side so a dense, low-precision height image does not turn its quantization into stripes.
        const cell = Math.max(data.cellSize ?? 0, 0);
        this.heightFilterRadius = data.smooth && field.width >= 3 && field.height >= 3 ? 2 : 1;
        const texels = this.heightFilterRadius === 2 ? 0.25 : 1;
        this.pageSlopeRadius = [
            Math.max(cell, data.sizeX * texels / Math.max(field.width - 1, 1)),
            Math.max(cell, data.sizeZ * texels / Math.max(field.height - 1, 1)),
        ];
    }

    /**
     * The splatmaps a brush paints into, as fine as the field up to 1024 per side. Seed the first from height and slope only
     * when there are no authored weights. Make an empty second map when `second` asks for layers 5 to 8.
     */
    ensureSplats(second: boolean): { a: Splat; b: Splat | null } {
        const { a, b, publish } = this.prepareSplats(second);
        publish?.();
        return { a, b };
    }

    /** @internal Seed missing maps for a dab without changing the ground until a sample changes. */
    prepareSplats(second: boolean): { a: Splat; b: Splat | null; publish?: () => void } {
        let a = this.splat, b = this.splat2;
        const f = this.field, width = Math.min(f.width, 1024), height = Math.min(f.height, 1024);
        if (!a) {
            const pixels = new Uint8Array(width * height * 4);
            if (!b) {
                const sx = this.data.sizeX, sz = this.data.sizeZ;
                for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
                    const x = (i / (width - 1) - 0.5) * sx, z = (j / (height - 1) - 0.5) * sz;
                    const h = this.height(x, z) ?? this.minHeight, n = this.pageNormal(x, z);
                    const w = initialPaintWeights(paintWeights((h - this.minHeight) / this.span, n[1], this.data), this.paintLayout);
                    writeWeightBytes(pixels, (j * width + i) * 4, w);
                }
            }
            a = { width, height, pixels };
        }
        if (second && !b) b = { width: a.width, height: a.height, pixels: new Uint8Array(a.width * a.height * 4) };
        const publish = a !== this.splat || b !== this.splat2 ? () => { this.splat = a; this.splat2 = b; } : undefined;
        return { a, b, publish };
    }

    /** The splatmaps now, null where the ground has none. */
    splats(): { a: Splat | null; b: Splat | null } {
        return { a: this.splat, b: this.splat2 };
    }

    private get span(): number {
        return Math.max(this.maxHeight - this.minHeight, 1e-6);
    }

    /** The ground as data (its arrays are shared, not copied): `FieldSource.fromData` makes the same ground from it. */
    toData(): FieldSourceData {
        const d = this.data;
        return {
            field: this.field, params: { sizeX: d.sizeX, sizeZ: d.sizeZ, height: d.height, rockSlope: d.rockSlope, dirtHeight: d.dirtHeight, snowHeight: d.snowHeight, ...(d.smooth ? { smooth: true } : {}), ...(d.cellSize === undefined ? {} : { cellSize: d.cellSize }) },
            splat: this.splat, splat2: this.splat2, flow: this.flow, paintLayout: this.paintLayout, range: [this.minHeight, this.maxHeight],
        };
    }

    static fromData(d: FieldSourceData): FieldSource {
        return new FieldSource(d.field, d.params, d.splat, d.flow, d.range, d.splat2, d.paintLayout);
    }

    height(x: number, z: number): number | null {
        const u = x / this.data.sizeX + 0.5, v = z / this.data.sizeZ + 0.5;
        if (u < 0 || u > 1 || v < 0 || v > 1) return null;
        return this.minHeight + (this.data.smooth ? sampleHeightSmooth(this.field, u, v) : sampleHeight(this.field, u, v)) * this.span;
    }

    /** The ground's normal at (x, z), or null off the area. */
    normal(x: number, z: number): [number, number, number] | null {
        const u = x / this.data.sizeX + 0.5, v = z / this.data.sizeZ + 0.5;
        if (u < 0 || u > 1 || v < 0 || v > 1) return null;
        return (this.data.smooth ? terrainNormalSmooth : terrainNormal)(this.field, u, v, this.data.sizeX, this.data.sizeZ, this.span);
    }

    /** The slope used for lighting and seeded layer weights, sampled independently of the page's level. */
    pageNormal(x: number, z: number, ground: Pick<TerrainSource, 'height'> = this): [number, number, number] {
        const [minX, minZ, maxX, maxZ] = this.bounds;
        const [rx, rz] = this.pageSlopeRadius;
        const left = Math.max(x - rx, minX), right = Math.min(x + rx, maxX);
        const back = Math.max(z - rz, minZ), front = Math.min(z + rz, maxZ);
        const sx = right > left ? ((ground.height(right, z) ?? this.minHeight) - (ground.height(left, z) ?? this.minHeight)) / (right - left) : 0;
        const sz = front > back ? ((ground.height(x, front) ?? this.minHeight) - (ground.height(x, back) ?? this.minHeight)) / (front - back) : 0;
        const len = Math.sqrt(sx * sx + 1 + sz * sz);
        return [-sx / len, 1 / len, -sz / len];
    }

    private readonly sharedPaint_: number[] = [];
    private readonly sharedWeights_: number[] = Array<number>(8).fill(0);

    paint(x: number, z: number, h: number, ny: number): LayerWeights {
        return this.weigh(x, z, h, ny, false);
    }

    paintShared(x: number, z: number, h: number, ny: number): LayerWeights {
        return this.weigh(x, z, h, ny, true);
    }

    /** @internal Read paint with the same height and slope as a page sample at this point. */
    paintAt(x: number, z: number, ground: Pick<TerrainSource, 'height'>): LayerWeights {
        return this.weigh(x, z, 0, 1, false, ground);
    }

    private weigh(x: number, z: number, h: number, ny: number, shared: boolean,
                  ground?: Pick<TerrainSource, 'height'>): LayerWeights {
        const u = Math.min(Math.max(x / this.data.sizeX + 0.5, 0), 1), v = Math.min(Math.max(z / this.data.sizeZ + 0.5, 0), 1);
        let w: number[] | undefined;
        if (this.splat || this.splat2) {
            const banks = this.splat2 ? 8 : 4;
            let painted: number[];
            if (shared) {
                painted = this.sharedPaint_;
                for (let c = 0; c < banks; c++) painted[c] = 0;
            } else painted = Array<number>(banks).fill(0);
            sampleSplatBanks(painted, this.splat, this.splat2, u, v);
            if (this.paintLayout?.length || normalizeLegacyPaint(painted)) w = painted;
        }
        if (!w) {
            if (ground) {
                h = ground.height(x, z) ?? this.minHeight;
                ny = this.pageNormal(x, z, ground)[1];
            }
            const weights = paintWeights((h - this.minHeight) / this.span, ny, this.data);
            w = this.paintLayout?.length ? [...initialPaintWeights(weights, this.paintLayout)] : weights;
        }
        if (this.flow && (!this.paintLayout?.length || this.paintLayout.some(t => t.slot === 0 && t.materialIndex >= 0 && t.blend === 'weight')
            && this.paintLayout.some(t => t.slot === 1 && t.materialIndex >= 0 && t.blend === 'weight'))) {
            // Where the rain ran it took the grass and left dirt; the other layers stay as they are.
            const fx = Math.round(u * (this.field.width - 1)), fy = Math.round(v * (this.field.height - 1));
            const channel = smooth(0.45, 0.85, this.flow[fy * this.field.width + fx]!) * 0.8 * w[0]!;
            w[0] = w[0]! - channel;
            w[1] = w[1]! + channel;
        }
        if (!this.paintLayout?.length) return w;
        if (!shared) return materialPaintWeights(w, this.paintLayout);
        writeMaterialPaintWeights(w, this.paintLayout, this.sharedWeights_);
        return this.sharedWeights_;
    }
}

/** What shapes an infinite ground: the noise's seed and scale, and how worn and how ridged it is. */
export type NoiseParams = Pick<TerrainData, 'seed' | 'frequency' | 'octaves' | 'persistence' | 'ridged' | 'warp' | 'erosion' | 'sizeX' | 'height'
    | 'rockSlope' | 'dirtHeight' | 'snowHeight'>;

/**
 * Ground that goes on for ever: fractal noise read at any point, `frequency` hills to every `sizeX` world units, `height` tall at most.
 * `erosion` damps each octave by how steep the ones under it already are, which is what rain does to real ground.
 */
export class NoiseSource implements TerrainSource {
    readonly infinite = true;
    readonly bounds = null;
    readonly minHeight = 0;
    readonly maxHeight: number;

    constructor(private readonly p: NoiseParams) {
        this.maxHeight = p.height;
    }

    /** The ground as data: `NoiseSource.fromData` makes the same ground from it. */
    toData(): NoiseParams {
        return { ...this.p };
    }

    static fromData(p: NoiseParams): NoiseSource {
        return new NoiseSource(p);
    }

    height(x: number, z: number): number {
        return this.sample(x, z)[0] * this.p.height;
    }

    /** The normal at (x, z), from the noise's own slope. */
    normal(x: number, z: number): [number, number, number] {
        const [, dx, dz] = this.sample(x, z);
        const sx = dx * this.p.height, sz = dz * this.p.height;
        const len = Math.hypot(sx, 1, sz);
        return [-sx / len, 1 / len, -sz / len];
    }

    paint(_x: number, _z: number, h: number, ny: number): [number, number, number, number] {
        return paintWeights(h / Math.max(this.p.height, 1e-6), ny, this.p);
    }

    /** The height (0 to 1) at (x, z) and its slope along x and z, per world unit. */
    sample(x: number, z: number): [number, number, number] {
        const p = this.p;
        const scale = Math.max(p.frequency, 1e-6) / Math.max(p.sizeX, 1e-6);
        let u = x * scale, v = z * scale;
        const warp = Math.min(Math.max(p.warp, 0), 1);
        if (warp > 0) {
            // Pushed about by noise of its own, up to half a hill: valleys wind and ridges bend.
            u += (noised(u + 5.2, v + 1.3, p.seed + 7001)[0] * 2 - 1) * warp * 0.5;
            v += (noised(u + 8.3, v + 2.8, p.seed + 7003)[0] * 2 - 1) * warp * 0.5;
        }
        const octaves = Math.max(1, Math.min(8, Math.floor(p.octaves)));
        const wear = Math.min(Math.max(p.erosion, 0), 4);
        let amp = 1, freq = 1, sum = 0, norm = 0, dx = 0, dz = 0;
        // The slope the octaves so far have built up, which damps the ones that follow.
        let gx = 0, gz = 0;
        for (let o = 0; o < octaves; o++) {
            const [n, nx, nz] = noised(u * freq, v * freq, p.seed + o * 101);
            let value = n, ddx = nx * freq, ddz = nz * freq;
            if (p.ridged > 0) {
                // Folded about its middle into a crest, rounded over its last few hundredths: a slope that turned there at once would
                // jump the wear the octaves after it take from it, and with it the ground.
                const s = n * 2 - 1, root = Math.sqrt(s * s + RIDGE_ROUND * RIDGE_ROUND);
                const fold = (root - RIDGE_ROUND) / RIDGE_SPAN, turn = (s / root / RIDGE_SPAN) * 2;
                value = n * (1 - p.ridged) + (1 - fold) * p.ridged;
                ddx = ddx * (1 - p.ridged) - turn * ddx * p.ridged;
                ddz = ddz * (1 - p.ridged) - turn * ddz * p.ridged;
            }
            gx += ddx * amp; gz += ddz * amp;
            const damp = wear > 0 ? 1 / (1 + wear * (gx * gx + gz * gz) * 0.25) : 1;
            sum += value * amp * damp;
            dx += ddx * amp * damp; dz += ddz * amp * damp;
            norm += amp;
            amp *= p.persistence;
            freq *= 2;
        }
        return [sum / norm, (dx / norm) * scale, (dz / norm) * scale];
    }
}

/** How round a ridge's crest is, in the noise's own 0 to 1 (folded, -1 to 1), and what the rounded fold reaches at the ends. */
const RIDGE_ROUND = 0.06;
const RIDGE_SPAN = Math.sqrt(1 + RIDGE_ROUND * RIDGE_ROUND) - RIDGE_ROUND;

/** A 32-bit integer hash, stable across hosts, so a seed makes the same ground everywhere. */
function hash2(x: number, y: number, seed: number): number {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967295;
}

/** Value noise at (x, y), 0 to 1, and its derivatives along x and y. */
export function noised(x: number, y: number, seed: number): [number, number, number] {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const dsx = 6 * fx * (1 - fx), dsy = 6 * fy * (1 - fy);
    const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
    const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
    const k1 = b - a, k2 = c - a, k3 = a - b - c + d;
    return [a + k1 * sx + k2 * sy + k3 * sx * sy, (k1 + k3 * sy) * dsx, (k2 + k3 * sx) * dsy];
}

function smooth(a: number, b: number, x: number): number {
    const t = Math.min(Math.max((x - a) / (b - a || 1e-6), 0), 1);
    return t * t * (3 - 2 * t);
}

/**
 * A change made to the ground over part of the world (a building's plot levelled, a riverbed cut): in world space, a height in and a
 * height out. Modifiers are applied in the order they were set, inside their bounds only.
 */
export interface TerrainModifier {
    readonly id: string;
    /** The world square it can change, [minX, minZ, maxX, maxZ], its edge included. */
    readonly bounds: readonly [number, number, number, number];
    /** The world height at world (x, z), given the height the ground has there. */
    apply(x: number, z: number, h: number): number;
    /**
     * The world heights it can make, [lowest, highest], where they may lie past the ground's own: an island raised over the highest hill,
     * a lake's floor cut under the lowest valley. The ground's range grows to hold them; without it a height past the range is held at its edge.
     */
    readonly heights?: readonly [number, number];
    /**
     * How far it can move the ground from the ground's own height, [down, up] (down negative): for a change made relative to the ground
     * (a channel added onto it, keeping its detail), whose heights follow the ground's own range rather than any of their own.
     */
    readonly shifts?: readonly [number, number];
}

function modifierTouches(m: TerrainModifier, x0: number, z0: number, x1: number, z1: number): boolean {
    const b = m.bounds;
    return b[0] <= x1 && b[2] >= x0 && b[1] <= z1 && b[3] >= z0;
}

/** A source with the modifiers laid over it: what the pages, the queries and collision all read. */
export class ModifiedSource implements TerrainSource {
    readonly infinite: boolean;
    readonly bounds: TerrainSource['bounds'];
    /** The terrain's world position: its space is this far from the world's. Kept current by the terrain. */
    origin: { x: number; y: number; z: number };

    constructor(readonly base: TerrainSource, private readonly modifiers: () => Iterable<TerrainModifier>,
                origin: { x: number; y: number; z: number }, private readonly step: number) {
        this.infinite = base.infinite;
        this.bounds = base.bounds;
        this.origin = { ...origin };
    }

    /** The lowest height the ground can have: its own, or lower where a modifier cuts under it (in the terrain's space). */
    get minHeight(): number {
        let lo = this.base.minHeight;
        const own = lo;
        for (const m of this.modifiers()) {
            if (m.heights) lo = Math.min(lo, m.heights[0] - this.origin.y);
            if (m.shifts) lo = Math.min(lo, own + m.shifts[0]);
        }
        return lo;
    }

    /** The highest height the ground can have: its own, or higher where a modifier raises it over that. */
    get maxHeight(): number {
        let hi = this.base.maxHeight;
        const own = hi;
        for (const m of this.modifiers()) {
            if (m.heights) hi = Math.max(hi, m.heights[1] - this.origin.y);
            if (m.shifts) hi = Math.max(hi, own + m.shifts[1]);
        }
        return hi;
    }

    height(x: number, z: number): number | null {
        const h = this.base.height(x, z);
        if (h === null) return null;
        const modified = this.applyModifiers(x, z, h, this.modifiers());
        return Math.min(Math.max(modified, this.minHeight), this.maxHeight);
    }

    normal(x: number, z: number): [number, number, number] | null {
        if (!this.touched(x - this.step, z - this.step, x + this.step, z + this.step)) return this.base.normal(x, z);
        const e = this.step;
        const l = this.height(x - e, z), r = this.height(x + e, z), d = this.height(x, z - e), u = this.height(x, z + e);
        if (l === null || r === null || d === null || u === null) return null;
        const sx = (r - l) / (2 * e), sz = (u - d) / (2 * e), len = Math.hypot(sx, 1, sz);
        return [-sx / len, 1 / len, -sz / len];
    }

    paint(x: number, z: number, h: number, ny: number): LayerWeights {
        return this.base.paint(x, z, h, ny);
    }

    get region(): TerrainSource['region'] {
        const region = this.base.region?.bind(this.base);
        if (!region) return undefined;
        return (x0, z0, spacing, count, options) => {
            const got = region(x0, z0, spacing, count, options);
            const lay = (r: TerrainRegionSamples) => {
                const { x: ox, z: oz } = this.origin;
                const reach = spacing * (count - 1);
                // Regional sources repeat the terrain edge into page padding. Apply edits at the same clamped positions.
                const [left, back, right, front] = this.bounds ?? [-Infinity, -Infinity, Infinity, Infinity];
                const clampX = (x: number) => Math.min(Math.max(x, left), right);
                const clampZ = (z: number) => Math.min(Math.max(z, back), front);
                const minX = clampX(x0) + ox, minZ = clampZ(z0) + oz;
                const maxX = clampX(x0 + reach) + ox, maxZ = clampZ(z0 + reach) + oz;
                const modifiers: TerrainModifier[] = [];
                for (const m of this.modifiers()) {
                    if (modifierTouches(m, minX, minZ, maxX, maxZ)) modifiers.push(m);
                }
                if (!modifiers.length) return r;
                const lo = this.minHeight, hi = this.maxHeight;
                const heights = new Float32Array(r.heights);
                for (let j = 0; j < count; j++) {
                    const z = clampZ(z0 + j * spacing);
                    for (let i = 0; i < count; i++) {
                        const k = j * count + i;
                        const h = this.applyModifiers(clampX(x0 + i * spacing), z, heights[k]!, modifiers);
                        heights[k] = Math.min(Math.max(h, lo), hi);
                    }
                }
                return { ...r, heights };
            };
            return got instanceof Promise ? got.then(lay) : lay(got);
        };
    }

    /** Whether any modifier can change something in the square [x0, x1] by [z0, z1] of the terrain's space. */
    touched(x0: number, z0: number, x1: number, z1: number): boolean {
        const ox = this.origin.x, oz = this.origin.z;
        for (const m of this.modifiers()) {
            if (modifierTouches(m, x0 + ox, z0 + oz, x1 + ox, z1 + oz)) return true;
        }
        return false;
    }

    private applyModifiers(x: number, z: number, h: number, modifiers: Iterable<TerrainModifier>): number {
        const wx = x + this.origin.x, wz = z + this.origin.z, oy = this.origin.y;
        let out = h + oy;
        for (const m of modifiers) {
            const b = m.bounds;
            if (wx < b[0] || wx > b[2] || wz < b[1] || wz > b[3]) continue;
            out = m.apply(wx, wz, out);
        }
        return out - oy;
    }
}

/**
 * Levels the ground to world height `height` over a circle or a turned rectangle, blending back to the ground over `falloff` world
 * units past its outline: a plot built on, a landing pad, a road's bed.
 */
export function flattenModifier(id: string, shape:
    | { type: 'circle'; x: number; z: number; radius: number }
    | { type: 'rect'; x: number; z: number; halfX: number; halfZ: number; yaw?: number }, height: number, falloff: number): TerrainModifier {
    const reach = (shape.type === 'circle' ? shape.radius : Math.hypot(shape.halfX, shape.halfZ)) + Math.max(falloff, 0);
    const outside = (x: number, z: number): number => {
        if (shape.type === 'circle') return Math.hypot(x - shape.x, z - shape.z) - shape.radius;
        const c = Math.cos(-(shape.yaw ?? 0)), s = Math.sin(-(shape.yaw ?? 0));
        const dx = x - shape.x, dz = z - shape.z;
        const lx = Math.abs(dx * c - dz * s) - shape.halfX, lz = Math.abs(dx * s + dz * c) - shape.halfZ;
        return Math.hypot(Math.max(lx, 0), Math.max(lz, 0)) + Math.min(Math.max(lx, lz), 0);
    };
    return {
        id,
        bounds: [shape.x - reach, shape.z - reach, shape.x + reach, shape.z + reach],
        heights: Number.isFinite(height) ? [height, height] : undefined,
        apply(x, z, h) {
            const d = outside(x, z);
            if (d <= 0) return height;
            if (falloff <= 0 || d >= falloff) return h;
            const t = 1 - d / falloff, w = t * t * (3 - 2 * t);
            return h + (height - h) * w;
        },
    };
}
