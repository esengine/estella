// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    layerArrays.ts
 * @brief   A ground's layer files (`.esterrainlayer`) read and packed into the texture arrays its shader samples.
 */
import type { App } from '../app/app';
import { Assets } from '../asset/AssetPlugin';
import type { Assets as AssetStore } from '../asset/Assets';
import { AssetScope } from '../asset/AssetLease';
import { platformLoadImagePixels } from '../platform/base';
import { decodeImagePixels } from '../asset/imageDecode';
import { decodePngData } from '../asset/pngData';
import { isTextureRecipePath, renderTextureRecipe } from '../asset/textureRecipe';
import { isMiniGame } from '../platform';
import { createTextureArrayFromPixels } from '../runtime/runtimeAssets';
import { getResourceManager, provideTextureContent, textureRefill, withdrawTextureContent, type TextureRefill } from '../wasm/resourceManager';
import { TextureContent } from '../wasm';
import { log } from '../util/logger';
import { Material } from '../render/material';
import { packLayers, type LayerImage, type LayerSource, type PackedLayers, type TerrainLayerDef } from './layers';
import {
    DEFAULT_LAYER_FAR_SCALE, GROUND_HEX_BLOCK, GROUND_HEX_X, GROUND_NOISE_PERIOD, LAYER_HEX_FIELDS,
    LAYER_REPEAT_AXES, LAYER_REPEAT_BANDS, STRATA_DETAIL_SCALE, layerBlendFields, layerMacroFields, legacyLayerBlendFields,
} from './layerSurfaceShader';
import type { Vec3 } from '../types';

function bindPackedLayerScalars(material: number, uniform: string, values: readonly number[]): void {
    for (let first = 0; first < values.length; first += 4) {
        const [x = 0, y = 0, z = 0, w = 0] = values.slice(first, first + 4);
        Material.setUniform(material, `${uniform}${first / 4}`, { x, y, z, w });
    }
}

/** Keep the fraction of each world-anchored texture period before converting the location to a GPU float. */
export function bindLayerRepeatPhases(material: number, origin: Vec3, tiles: readonly number[], farScale = DEFAULT_LAYER_FAR_SCALE): void {
    const near = tiles.map(Math.fround);
    const wide = near.map(tile => Math.fround(tile * Math.fround(farScale)));
    for (const [axisIndex, coordinate] of [origin.x, origin.y, origin.z].entries()) {
        for (const [bandIndex, periods] of [near, wide].entries()) {
            const phases = periods.map(period => (coordinate % period) / period);
            bindPackedLayerScalars(material, `u_ground${LAYER_REPEAT_BANDS[bandIndex]}${LAYER_REPEAT_AXES[axisIndex]}`, phases);
        }
    }
}

export function bindGroundHexPhases(material: number, origin: Vec3, tiles: readonly number[]): void {
    const phases = tiles.map(value => {
        const tile = Math.fround(value);
        const x = (origin.x * GROUND_HEX_X - origin.z * 2) / tile;
        const z = origin.z * 4 / tile;
        // Use blocks to carry the integer cell across the float uniform boundary.
        const blockX = Math.floor(x / GROUND_HEX_BLOCK), blockZ = Math.floor(z / GROUND_HEX_BLOCK);
        return [blockX, blockZ, x - blockX * GROUND_HEX_BLOCK, z - blockZ * GROUND_HEX_BLOCK];
    });
    for (const [field, name] of LAYER_HEX_FIELDS.entries()) {
        bindPackedLayerScalars(material, `u_groundHex${name}`, phases.map(phase => phase[field]));
    }
}

export function bindLayerBlendPhases(material: number, origin: Vec3, tiles: readonly number[], legacy: boolean): void {
    for (const { axis, span, name } of legacy ? legacyLayerBlendFields : layerBlendFields) {
        const coordinate = axis === 'X' ? origin.x : origin.z;
        const phases = tiles.map(value => {
            const scale = Math.fround(value) * (legacy ? Math.fround(span) : span);
            return groundNoisePhase(coordinate, legacy ? Math.fround(scale) : scale);
        });
        bindPackedLayerScalars(material, name, phases);
    }
}

export function bindLayerMacroPhases(material: number, origin: Vec3, tiles: readonly number[]): void {
    for (const { axis, span, name } of layerMacroFields) {
        const coordinate = axis === 'X' ? origin.x : origin.z;
        const phases = tiles.map(tile => groundNoisePhase(coordinate, Math.fround(Math.fround(tile) * Math.fround(span))));
        bindPackedLayerScalars(material, name, phases);
    }
}

function groundNoisePhase(coordinate: number, span: number): number {
    const period = span * GROUND_NOISE_PERIOD;
    // Center the remainder to retain precision near either side of world zero.
    return (coordinate - Math.round(coordinate / period) * period) / span;
}

export function bindStrataWarpPhase(material: number, origin: Vec3, span: number): void {
    const detail = span * STRATA_DETAIL_SCALE;
    Material.setUniform(material, 'u_strataPhase', {
        x: groundNoisePhase(origin.x, span), y: groundNoisePhase(origin.z, span),
        z: groundNoisePhase(origin.x, detail), w: groundNoisePhase(origin.z, detail),
    });
}
/** An image file's pixels exactly as stored (no premultiply, no colour conversion), by its project path or reference. */
export async function imagePixelsAt(app: App, path: string): Promise<{ width: number; height: number; pixels: Uint8Array; wide?: Uint16Array } | null> {
    if (!app.hasResource(Assets)) return null;
    const assets = app.getResource(Assets);
    try {
        // A recipe is drawn, and is then pixels as a decoded image's are.
        if (isTextureRecipePath(path)) return await renderTextureRecipe(path, (p) => assets.fetchBinary(p));
        const bitmap = typeof createImageBitmap === 'function' && typeof Blob !== 'undefined';
        const resolved = bitmap ? path : assets.resolveLoadPath(path);
        // Read PNG data before a platform image decoder can reduce its height or weight channels.
        if (bitmap || /\.png(?:[?#]|$)/i.test(resolved)) {
            const bytes = new Uint8Array(await assets.fetchBinary(path));
            const png = await decodePngData(bytes);
            if (png) return png;
            if (bitmap) return await decodeImagePixels(new Blob([bytes]));
        }
        const image = await platformLoadImagePixels(resolved);
        return { width: image.width, height: image.height, pixels: image.pixels };
    } catch (e) {
        log.warn('terrain', `reading ${path} failed`, e);
        return null;
    }
}

export class ImageRevisions {
    private counts_ = new Map<string, number>();
    private stop_: (() => void) | null = null;
    private assets_: AssetStore | null = null;

    of(app: App, paths: readonly string[]): string {
        if (!app.hasResource(Assets) || paths.every((p) => !p)) return '';
        const assets = app.getResource(Assets);
        this.attach(assets);
        return paths.map((p) => (p ? this.counts_.get(assets.sourceIdentity(p)) ?? 0 : 0)).join(',');
    }

    private attach(assets: AssetStore): void {
        if (assets !== this.assets_) {
            this.stop();
            this.assets_ = assets;
            this.stop_ = assets.onSourceChanged((path) => { this.counts_.set(path, (this.counts_.get(path) ?? 0) + 1); });
        }
    }

    /** Watches exactly the files a pack reads, including its image dependencies. */
    watch(app: App): LayerSourceWatch {
        const assets = app.getResource(Assets);
        this.attach(assets);
        const versions = new Map<string, { path: string; version: number }>();
        return {
            record: ref => {
                if (versions.has(ref)) return;
                const path = assets.sourceIdentity(ref);
                versions.set(ref, { path, version: this.counts_.get(path) ?? 0 });
            },
            current: () => {
                if (this.assets_ !== assets || !app.hasResource(Assets) || app.getResource(Assets) !== assets) return false;
                for (const [ref, { path, version }] of versions) {
                    if (assets.sourceIdentity(ref) !== path || (this.counts_.get(path) ?? 0) !== version) return false;
                }
                return true;
            },
        };
    }

    stop(): void {
        this.stop_?.();
        this.stop_ = null;
        this.assets_ = null;
        this.counts_.clear();
    }
}

export interface LayerSourceWatch {
    record(path: string): void;
    current(): boolean;
}

interface LayeredGround {
    data: { layers?: readonly string[] };
    instance: number;
    epoch: number;
    arrays: number[];
    packed: string;
    layerSources?: LayerSourceWatch;
    packing: boolean;
}

/** Refreshes the layer arrays while the previous ones remain bound. Resolves true when a new pack is bound. */
export function refreshGroundLayers<T extends LayeredGround>(app: App, ground: T, revisions: ImageRevisions,
    most: number, label: string, onBound?: (ground: T, tiles: readonly number[]) => void): Promise<boolean> | undefined {
    const refs = ground.data.layers ?? [];
    if (refs.length === 0 || ground.packing || !ground.instance) return;
    const wanted = JSON.stringify(refs);
    if (wanted === ground.packed && ground.layerSources?.current()) return;
    const { epoch, instance } = ground;
    const sources = revisions.watch(app);
    const still = (): boolean => ground.epoch === epoch && ground.instance === instance
        && JSON.stringify(ground.data.layers ?? []) === wanted && sources.current();
    ground.packing = true;
    return (async () => {
        let attempted = false;
        try {
            const got = await loadLayerArrays(app, refs, most, still, sources);
            if (got === undefined) return false;
            if (!still()) {
                if (got) releaseLayerArrays(got.arrays);
                return false;
            }
            attempted = true;
            if (!got) {
                log.warn(label, 'the engine refused the terrain layer texture arrays');
                return false;
            }
            bindLayerArrays(instance, got);
            releaseLayerArrays(ground.arrays);
            ground.arrays = got.arrays;
            onBound?.(ground, got.tiles);
            return true;
        } catch (e) {
            attempted = true;
            if (still()) log.error(label, 'packing the terrain layers failed', e);
            return false;
        } finally {
            // A superseded request made no change. If selected again, it must be allowed to run.
            if (attempted && still()) {
                ground.packed = wanted;
                ground.layerSources = sources;
            }
            ground.packing = false;
        }
    })();
}

/** Reads the layer files `refs` (at most `most`) and packs them, at half the size on a minigame, whose memory is smaller. */
export async function readAndPackLayers(app: App, refs: readonly string[], most: number, watch?: LayerSourceWatch): Promise<PackedLayers> {
    const assets = app.getResource(Assets);
    if (refs.length > most) log.warn('terrain', `a ground draws ${most} layers at most; it names ${refs.length}`);
    // Every layer's pictures are asked for at once: one that is a recipe is drawn on a worker, and twelve drawn one after another kept a ground
    // out of sight for as long as all of them took in a row.
    const scope = new AssetScope();
    try {
        const sources: LayerSource[] = await Promise.all(refs.slice(0, most).map(async (ref) => {
            watch?.record(ref);
            const { value: def } = scope.add(await assets.acquireTyped<TerrainLayerDef>('terrain-layer', ref));
            const image = async (path: string | undefined): Promise<LayerImage | null> => {
                if (!path) return null;
                watch?.record(path);
                const got = await imagePixelsAt(app, path);
                if (!got) log.warn('terrain', `the texture ${path} of terrain layer ${ref} could not be read`);
                return got;
            };
            const [albedo, normal, mask] = await Promise.all([image(def.albedo), image(def.normal), image(def.mask)]);
            return { def, albedo, normal, mask };
        }));
        return packLayers(sources, isMiniGame() ? 512 : 1024);
    } finally { AssetScope.closeAll([scope]); }
}

type LayerKind = 'albedo' | 'normal' | 'mask';

/**
 * One texture array per kind from `packed`. The device keeps no copy of them (four layers of three kinds are 48 MiB): after a device loss
 * `repack` packs the sources again, once for all the kinds, and each kind's layers are moved behind the handle it had, which is when the
 * device counts them restored. Null, with nothing left made, if the engine refuses one.
 */
export function createLayerArrays(app: App, packed: PackedLayers, kinds: readonly LayerKind[],
                                  repack: () => Promise<PackedLayers>): number[] | null {
    const { size } = packed;
    const make = (source: PackedLayers, kind: LayerKind, content: TextureContent): number => createTextureArrayFromPixels(app.wasmModule,
        { width: size, height: size, layers: source[kind] }, content, { filterMode: 'linear', wrapMode: 'repeat', mipmaps: true, srgb: kind === 'albedo' });
    const handles = kinds.map((kind) => make(packed, kind, TextureContent.Composed));
    if (handles.some((h) => !h)) {
        releaseLayerArrays(handles);
        return null;
    }
    const packs = new WeakMap<object, Promise<PackedLayers>>();
    handles.forEach((handle, i) => {
        const refill: TextureRefill = async (pass = {}) => {
            let loading = packs.get(pass);
            if (!loading) {
                loading = repack();
                packs.set(pass, loading);
            }
            const source = await loading;
            if (textureRefill(handle) !== refill) return false;
            const rm = getResourceManager();
            if (!rm?.adoptTextureContent) return false;
            const fresh = make(source, kinds[i]!, TextureContent.Transient);
            if (!fresh) return false;
            try { return rm.adoptTextureContent(handle, fresh); }
            finally { rm.releaseTexture(fresh); }
        };
        provideTextureContent(handle, refill);
    });
    return handles;
}

interface LayerArrays {
    arrays: number[];
    tiles: number[];
    heightBlends: number[];
}

/** Prepares layer arrays without modifying the live material. A superseded pack can be released before it is bound. */
async function loadLayerArrays(app: App, refs: readonly string[], most: number, still: () => boolean,
                               watch: LayerSourceWatch): Promise<LayerArrays | null | undefined> {
    const packed = await readAndPackLayers(app, refs, most, watch);
    if (!still()) return undefined;
    const arrays = createLayerArrays(app, packed, ['albedo', 'normal', 'mask'], () => readAndPackLayers(app, refs, most));
    if (!arrays) return null;
    return { arrays, tiles: packed.tiles, heightBlends: packed.heightBlends };
}

/** Publishes a prepared pack after its owning terrain has checked that the sources and material are still current. */
function bindLayerArrays(instance: number, { arrays, tiles, heightBlends }: LayerArrays): void {
    const set = (name: string, value: Parameters<typeof Material.setUniform>[2]): void => { Material.setUniform(instance, name, value); };
    set('u_albedoLayers', Material.tex(arrays[0]!));
    set('u_normalLayers', Material.tex(arrays[1]!));
    set('u_maskLayers', Material.tex(arrays[2]!));
    set('u_layerCount', tiles.length);
    const t = (i: number): number => tiles[i] ?? 4;
    set('u_tiles0', { x: t(0), y: t(1), z: t(2), w: t(3) });
    set('u_tiles1', { x: t(4), y: t(5), z: t(6), w: t(7) });
    const hb = (i: number): number => heightBlends[i] ?? -1;
    set('u_heightBlends0', { x: hb(0), y: hb(1), z: hb(2), w: hb(3) });
    set('u_heightBlends1', { x: hb(4), y: hb(5), z: hb(6), w: hb(7) });
}

/** Gives the engine back arrays made by {@link createLayerArrays}. */
export function releaseLayerArrays(handles: readonly number[]): void {
    const rm = getResourceManager();
    for (const handle of handles) {
        if (!handle) continue;
        withdrawTextureContent(handle);
        rm?.releaseTexture(handle);
    }
}
