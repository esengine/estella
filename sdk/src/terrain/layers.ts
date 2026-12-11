// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    layers.ts
 * @brief   A terrain layer (`.esterrainlayer`): one kind of ground (grass, a path's dirt, sand, rock) as the textures an artist made for it,
 *          and how they are laid; and the layers of a terrain packed into the texture arrays its shader reads.
 *
 * @details A layer names up to three textures, read as data and laid by world position:
 *            - albedo: the colour (sRGB);
 *            - normal: a tangent-space normal map, green up (the OpenGL convention);
 *            - mask: red the ambient occlusion, green the roughness, blue the height (where two layers meet, the higher shows).
 *          A texture a layer leaves out is made up: white albedo, a flat normal, and a mask from the layer's occlusion, roughness and
 *          albedo luminance (half height without albedo). The layers are packed at one size (the largest of their textures, to a power of two within `maxSize`), the tint
 *          multiplied into the albedo and the normal's strength into its slope, so the shader reads three arrays and nothing per layer
 *          but its tile.
 */
import type { AssetLoader, LoadContext } from '../asset/AssetLoader';
import { resolveIndexedProjectRef } from '../asset/documentRef';
import { worldUnitScale } from '../ecs/worldUnits';
import { decodeGroundNormalAxis, encodeGroundNormalAxis } from './groundNormal';
import { mapTerrainLayerTextureRefs } from './layerRefs';

/** One kind of ground, as a `.esterrainlayer` file holds it. @experimental */
export interface TerrainLayerDef {
    /** Texture references, including paths relative to the layer document. An empty or missing slot uses a default. */
    albedo?: string;
    normal?: string;
    mask?: string;
    /** How many world units one repeat of the textures covers. */
    tile: number;
    /** Multiplies the albedo, 0 to 1 a channel. */
    tint: [number, number, number];
    /** The roughness where there is no mask, 0 to 1. */
    roughness: number;
    /** How strongly the normal map bends the light: 1 as drawn, 0 flat. */
    normalStrength: number;
    /**
     * How much the layer's own height decides where it meets another, 0 to 1: 0 blends by the paint alone (a smooth edge, for grass into sand),
     * 1 by the layers' heights (stones standing through grass). Absent, it is the material's `u_heightBlend`.
     */
    heightBlend?: number;
    /**
     * How much of the sky's light reaches the layer, times its mask's occlusion (red), 0 to 1: a ground that the plants on it shade from
     * the sky takes less of it than the bare rock beside it, as a material's ambient occlusion does. The sun and other lights are not
     * dimmed. Absent, it is 1: the mask alone.
     */
    occlusion?: number;
}

/** A layer file that names no tile repeats every 4 m: 400 units at the engine's reference, in the project's own (ecs/worldUnits.ts). */
const DEFAULT_TILE = 400;
const DEFAULTS: TerrainLayerDef = { tile: DEFAULT_TILE, tint: [1, 1, 1], roughness: 0.9, normalStrength: 1 };

/** A layer from a file's JSON, with what it leaves out at its defaults; throws naming the first field it cannot take. */
export function parseTerrainLayer(json: unknown, file = 'terrain layer'): TerrainLayerDef {
    if (!json || typeof json !== 'object') throw new Error(`${file}: an object`);
    const o = json as Record<string, unknown>;
    const num = (key: string, fallback: number, min: number, max: number): number => {
        const v = o[key];
        if (v === undefined) return fallback;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`${file}.${key}: a number from ${min} to ${max}, not ${JSON.stringify(v)}`);
        return v;
    };
    const path = (key: string): string | undefined => {
        const v = o[key];
        if (v === undefined || v === '') return undefined;
        if (typeof v !== 'string') throw new Error(`${file}.${key}: a texture path, not ${JSON.stringify(v)}`);
        return v;
    };
    const tint = o.tint === undefined ? DEFAULTS.tint : o.tint;
    if (!Array.isArray(tint) || tint.length !== 3 || tint.some((c) => typeof c !== 'number' || !Number.isFinite(c)))
        throw new Error(`${file}.tint: three numbers, red, green and blue`);
    return {
        albedo: path('albedo'), normal: path('normal'), mask: path('mask'),
        tile: num('tile', DEFAULT_TILE * worldUnitScale(), 1e-3, 1e6),
        tint: tint as [number, number, number],
        roughness: num('roughness', DEFAULTS.roughness, 0, 1),
        normalStrength: num('normalStrength', DEFAULTS.normalStrength, 0, 4),
        ...(o.heightBlend === undefined ? {} : { heightBlend: num('heightBlend', 0, 0, 1) }),
        ...(o.occlusion === undefined ? {} : { occlusion: num('occlusion', 1, 0, 1) }),
    };
}

/** Loads `.esterrainlayer` files as checked layers. @experimental */
export class TerrainLayerAssetLoader implements AssetLoader<TerrainLayerDef> {
    readonly type = 'terrain-layer';
    readonly fieldBinding = 'source';
    readonly extensions = ['.esterrainlayer'];

    async load(path: string, ctx: LoadContext): Promise<TerrainLayerDef> {
        const text = await ctx.loadText(ctx.catalog.getBuildPath(path));
        const layer = parseTerrainLayer(JSON.parse(text), path);
        const document = ctx.sourceAddressOf?.(path) ?? path;
        mapTerrainLayerTextureRefs(layer, ref =>
            resolveIndexedProjectRef(document, ref, candidate => ctx.assetTypeOf?.(candidate) !== undefined));
        return layer;
    }

    unload(): void {
        // A layer is plain data; the arrays made from it belong to the terrain that packed them.
    }
}

/** An image read as data: RGBA, top row first. */
export interface LayerImage { width: number; height: number; pixels: Uint8Array }

/** A layer with its textures read (null where it has none). */
export interface LayerSource { def: TerrainLayerDef; albedo: LayerImage | null; normal: LayerImage | null; mask: LayerImage | null }

/** The layers packed: one image a layer in each of the three arrays, all `size` by `size`. */
export interface PackedLayers { size: number; albedo: Uint8Array[]; normal: Uint8Array[]; mask: Uint8Array[]; tiles: number[]; heightBlends: number[] }

/** Wrap and sample to the common slice size, decoding colour or packed normals before filtering. */
function resample(image: LayerImage, size: number, tint?: TerrainLayerDef['tint'], normals?: Uint32Array): Uint8Array {
    if (!tint && !normals && image.width === size && image.height === size) return image.pixels;
    if (image.width > size || image.height > size) return downsample(image, size, tint, normals);
    const out = new Uint8Array(size * size * 4);
    const { width: w, height: h, pixels: p } = image;
    const channels = tint || normals ? 3 : 4;
    for (let y = 0; y < size; y++) {
        const fy = ((y + 0.5) / size) * h - 0.5, y0 = Math.floor(fy), ty = fy - y0;
        const ya = ((y0 % h) + h) % h, yb = (ya + 1) % h;
        for (let x = 0; x < size; x++) {
            const fx = ((x + 0.5) / size) * w - 0.5, x0 = Math.floor(fx), tx = fx - x0;
            const xa = ((x0 % w) + w) % w, xb = (xa + 1) % w;
            const dst = (y * size + x) * 4;
            const aa = (ya * w + xa) * 4, ab = (ya * w + xb) * 4;
            const ba = (yb * w + xa) * 4, bb = (yb * w + xb) * 4;
            const na = normals ? normalTexel(p, aa, normals) : 0, nb = normals ? normalTexel(p, ab, normals) : 0;
            const nd = normals ? normalTexel(p, ba, normals) : 0, ne = normals ? normalTexel(p, bb, normals) : 0;
            for (let c = 0; c < channels; c++) {
                const shift = c * 8;
                let a = normals ? (na >>> shift) & 255 : p[aa + c]!, b = normals ? (nb >>> shift) & 255 : p[ab + c]!;
                let d = normals ? (nd >>> shift) & 255 : p[ba + c]!, e = normals ? (ne >>> shift) & 255 : p[bb + c]!;
                if (tint) {
                    a = SRGB_TO_LINEAR[a]!; b = SRGB_TO_LINEAR[b]!;
                    d = SRGB_TO_LINEAR[d]!; e = SRGB_TO_LINEAR[e]!;
                }
                const value = (a + (b - a) * tx) * (1 - ty) + (d + (e - d) * tx) * ty;
                out[dst + c] = tint ? encodeResampledAlbedo(value * tint[c]!) : Math.round(value);
            }
            if (channels === 3) out[dst + 3] = 255;
        }
    }
    return out;
}

interface SampleWeight { index: number; weight: number }

/** Use area overlap along a shrinking axis and the wrapped bilinear kernel along an expanding axis. */
function axisWeights(sourceSize: number, size: number): SampleWeight[][] {
    return Array.from({ length: size }, (_, i) => {
        if (sourceSize > size) {
            // Measure the overlap in integer units of 1/size source texels before normalizing.
            const start = i * sourceSize, end = start + sourceSize;
            const first = Math.floor(start / size), last = Math.ceil(end / size);
            const taps: SampleWeight[] = [];
            for (let index = first; index < last; index++) {
                const overlap = Math.min(end, (index + 1) * size) - Math.max(start, index * size);
                taps.push({ index, weight: overlap / sourceSize });
            }
            return taps;
        }
        const position = ((i + 0.5) / size) * sourceSize - 0.5;
        const left = Math.floor(position), fraction = position - left;
        const first = (left + sourceSize) % sourceSize;
        return fraction === 0 ? [{ index: first, weight: 1 }] :
            [{ index: first, weight: 1 - fraction }, { index: (first + 1) % sourceSize, weight: fraction }];
    });
}

function downsample(image: LayerImage, size: number, tint?: TerrainLayerDef['tint'], normals?: Uint32Array): Uint8Array {
    const { width, height, pixels } = image;
    const cols = axisWeights(width, size), rows = axisWeights(height, size);
    const out = new Uint8Array(size * size * 4);
    const channels = tint || normals ? 3 : 4;
    const sums = new Float64Array(4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            sums.fill(0);
            for (const row of rows[y]!) {
                const offset = row.index * width;
                for (const col of cols[x]!) {
                    const src = (offset + col.index) * 4;
                    const weight = row.weight * col.weight;
                    const normal = normals ? normalTexel(pixels, src, normals) : 0;
                    for (let c = 0; c < channels; c++) {
                        const byte = normals ? (normal >>> (c * 8)) & 255 : pixels[src + c]!;
                        sums[c] = sums[c]! + (tint ? SRGB_TO_LINEAR[byte]! : byte) * weight;
                    }
                }
            }
            const dst = (y * size + x) * 4;
            for (let c = 0; c < channels; c++) {
                const value = sums[c]!;
                out[dst + c] = tint ? encodeResampledAlbedo(value * tint[c]!) : Math.round(value);
            }
            if (channels === 3) out[dst + 3] = 255;
        }
    }
    return out;
}

/** Copies the same opaque texel over the whole slice. */
function solidLayer(n: number, r: number, g: number, b: number): Uint8Array {
    const out = new Uint8Array(n * 4);
    out[0] = r; out[1] = g; out[2] = b; out[3] = 255;
    for (let bytes = 4; bytes < out.length; bytes *= 2) out.copyWithin(bytes, 0, bytes);
    return out;
}

/** Decode and strengthen each possible RG normal once, without allocating a source-sized intermediate image. */
function normalTexels(strength: number): Uint32Array {
    return Uint32Array.from({ length: 65536 }, (_, i) => {
        const nx = decodeGroundNormalAxis(i & 255), ny = decodeGroundNormalAxis(i >>> 8);
        const z = Math.sqrt(Math.max(1 - nx * nx - ny * ny, 0));
        const x = nx * strength, y = ny * strength;
        const len = Math.hypot(x, y, z) || 1;
        return encodeGroundNormalAxis(x / len) | (encodeGroundNormalAxis(y / len) << 8) | (encodeGroundNormalAxis(z / len) << 16);
    });
}

function normalTexel(pixels: Uint8Array, offset: number, lookup: Uint32Array): number {
    return lookup[pixels[offset]! | (pixels[offset + 1]! << 8)]!;
}

function normalSlice(image: LayerImage | null, size: number, strength: number, lookups: Map<number, Uint32Array>): Uint8Array {
    if (!image || strength === 0) return solidLayer(size * size, 128, 128, 255);
    let lookup = lookups.get(strength);
    if (!lookup) {
        lookup = normalTexels(strength);
        lookups.set(strength, lookup);
    }
    // Filter Cartesian components like the GPU's sampler. Reconstructing Z from filtered RG flattens the resulting direction.
    if (image.width !== size || image.height !== size) return resample(image, size, undefined, lookup);
    const bend = new Uint8Array(size * size * 4);
    for (let k = 0; k < bend.length; k += 4) {
        const normal = normalTexel(image.pixels, k, lookup);
        bend[k] = normal & 255;
        bend[k + 1] = (normal >>> 8) & 255;
        bend[k + 2] = normal >>> 16;
        bend[k + 3] = 255;
    }
    return bend;
}

function linearFromSrgb8(byte: number): number {
    const c = byte / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

const SRGB_TO_LINEAR = Array.from({ length: 256 }, (_, byte) => linearFromSrgb8(byte));

function srgb8FromLinear(c: number): number {
    const encoded = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(encoded * 255);
}

// One bucket spans less than the smallest step between sRGB byte thresholds.
// Check that threshold in linear space to round accurately without a power per resampled channel.
const LINEAR_BUCKETS = 4096;
const SRGB_AT_BUCKET_START = Uint8Array.from({ length: LINEAR_BUCKETS + 1 }, (_, i) => srgb8FromLinear(i / LINEAR_BUCKETS));
const SRGB_BYTE_MIDPOINT = Array.from({ length: 255 }, (_, i) => linearFromSrgb8(i + 0.5)).concat(Infinity);

function encodeResampledAlbedo(value: number): number {
    const byte = SRGB_AT_BUCKET_START[Math.floor(value * LINEAR_BUCKETS)]!;
    return byte + Number(value >= SRGB_BYTE_MIDPOINT[byte]!);
}

function tintedAlbedo(image: LayerImage | null, size: number, tint: TerrainLayerDef['tint']): Uint8Array {
    const clamped = tint.map((channel) => Math.min(1, Math.max(0, channel))) as TerrainLayerDef['tint'];
    const [r, g, b] = clamped;
    if (!image) return solidLayer(size * size, srgb8FromLinear(r), srgb8FromLinear(g), srgb8FromLinear(b));
    if (image.width !== size || image.height !== size) return resample(image, size, clamped);
    // Albedo is stored as sRGB, so decode each possible authored channel, tint in linear light, then encode for upload.
    const transfer = (channel: number) => Uint8Array.from(SRGB_TO_LINEAR, (value) => srgb8FromLinear(value * channel));
    const red = transfer(r), green = transfer(g), blue = transfer(b);
    const colour = new Uint8Array(image.pixels);
    for (let i = 0; i < colour.length; i += 4) {
        colour[i] = red[colour[i]!]!;
        colour[i + 1] = green[colour[i + 1]!]!;
        colour[i + 2] = blue[colour[i + 2]!]!;
        colour[i + 3] = 255;
    }
    return colour;
}

/** Packs `layers` into the three arrays, at the size of their largest texture to a power of two no larger than `maxSize`. */
export function packLayers(layers: readonly LayerSource[], maxSize = 1024): PackedLayers {
    let largest = 16;
    for (const l of layers) for (const img of [l.albedo, l.normal, l.mask]) if (img) largest = Math.max(largest, img.width, img.height);
    const size = Math.min(2 ** Math.ceil(Math.log2(largest)), Math.max(maxSize, 16));
    const n = size * size;
    const albedo: Uint8Array[] = [], normal: Uint8Array[] = [], mask: Uint8Array[] = [];
    const normalLookups = new Map<number, Uint32Array>();
    for (const { def, albedo: a, normal: nm, mask: m } of layers) {
        const colour = tintedAlbedo(a, size, def.tint);
        albedo.push(colour);
        normal.push(normalSlice(nm, size, def.normalStrength, normalLookups));
        const open = def.occlusion ?? 1;
        if (m) {
            const read = new Uint8Array(resample(m, size));
            if (open !== 1) for (let k = 0; k < n; k++) read[k * 4] = Math.round(read[k * 4]! * open);
            mask.push(read);
        } else if (!a) {
            mask.push(solidLayer(n, Math.round(255 * open), Math.round(def.roughness * 255), 128));
        } else {
            // Without a mask the layer stands as high as its colour is bright, as a ground of stones between sand does.
            const made = new Uint8Array(n * 4);
            const rough = Math.round(def.roughness * 255);
            for (let k = 0; k < n; k++) {
                made[k * 4] = Math.round(255 * open);
                made[k * 4 + 1] = rough;
                made[k * 4 + 2] = Math.round(colour[k * 4]! * 0.299 + colour[k * 4 + 1]! * 0.587 + colour[k * 4 + 2]! * 0.114);
                made[k * 4 + 3] = 255;
            }
            mask.push(made);
        }
    }
    // A layer with no height blend of its own is -1: the shader reads the material's.
    return { size, albedo, normal, mask, tiles: layers.map((l) => l.def.tile), heightBlends: layers.map((l) => l.def.heightBlend ?? -1) };
}
