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
import { DeviceStatus, getDeviceStatus } from '../render/renderer';
import { deviceStamp } from '../render/deviceSource';
import { defineSource, Stamp, type Source } from '../render/derivedState';
import { packLayers, type LayerImage, type LayerSource, type PackedLayers, type TerrainLayerDef } from './layers';

/** Reads image pixels without premultiplying or converting colors. Records the image and any recipe inputs before reading them. */
export async function imagePixelsAt(app: App, path: string, onRead?: (ref: string) => void): Promise<{ width: number; height: number; pixels: Uint8Array; wide?: Uint16Array } | null> {
    if (!app.hasResource(Assets)) return null;
    const assets = app.getResource(Assets);
    try {
        onRead?.(path);
        // Classify the bytes the catalog will deliver, including recipes addressed by ID and recipes already baked to PNG.
        const resolved = assets.catalog.getBuildPath(assets.resolveLoadPath(path));
        if (isTextureRecipePath(resolved)) return await renderTextureRecipe(path, ref => {
            if (ref !== path) onRead?.(ref);
            return assets.fetchBinary(ref);
        });
        const bitmap = typeof createImageBitmap === 'function' && typeof Blob !== 'undefined';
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

/**
 * The files packs and fields are read from, each a source of kept state (render/derivedState.ts): a file's revision moves when it
 * changes, when the name it was read by comes to mean another file, and when the asset store is replaced.
 */
export class ImageRevisions {
    private counts_ = new Map<string, number>();
    private paths_ = new Map<string, number>();
    private sources_ = new Map<string, Source>();
    private stop_: (() => void) | null = null;
    private assets_: AssetStore | null = null;

    private attach(assets: AssetStore): void {
        if (assets !== this.assets_) {
            this.stop();
            this.assets_ = assets;
            this.stop_ = assets.onSourceChanged((path) => { this.counts_.set(path, (this.counts_.get(path) ?? 0) + 1); });
        }
    }

    /** The file `ref` names in `app`'s asset store, as a source. */
    private sourceOf(app: App, assets: AssetStore, ref: string): Source {
        let source = this.sources_.get(ref);
        if (!source) {
            source = defineSource(`file ${ref}`, () => {
                if (this.assets_ !== assets || !app.hasResource(Assets) || app.getResource(Assets) !== assets) return -1;
                const path = assets.sourceIdentity(ref);
                let id = this.paths_.get(path);
                if (id === undefined) this.paths_.set(path, id = this.paths_.size);
                return id * 2 ** 26 + (this.counts_.get(path) ?? 0);
            });
            this.sources_.set(ref, source);
        }
        return source;
    }

    /** Watches exactly the files a pack reads, including its image dependencies, as they are read. */
    watch(app: App): LayerSourceWatch {
        const assets = app.getResource(Assets);
        this.attach(assets);
        const read = new Stamp();
        read.open();
        return {
            record: (ref) => read.add(this.sourceOf(app, assets, ref)),
            current: () => read.current(),
        };
    }

    stop(): void {
        this.stop_?.();
        this.stop_ = null;
        this.assets_ = null;
        this.counts_.clear();
        this.paths_.clear();
        this.sources_.clear();
    }
}

export interface LayerSourceWatch {
    record(path: string): void;
    current(): boolean;
}

export interface GroundLayerState {
    arrays: number[];
    /** The layer selection bound to the material. */
    packed: string;
    /** The last selection read, including a failed attempt at the current source revision. */
    attemptedLayerPack?: string;
    completeLayerPack?: string;
    layerSources?: LayerSourceWatch;
    /** A refusal of the pack, which holds for the device that gave it. */
    refusedOn?: Stamp;
    packing: boolean;
}

interface LayeredGround extends GroundLayerState {
    data: { layers?: readonly string[] };
    instance: number;
    epoch: number;
}

/** Refreshes the layer arrays while the previous ones remain bound. Resolves true when a new pack is bound. */
export function refreshGroundLayers<T extends LayeredGround>(app: App, ground: T, revisions: ImageRevisions,
    most: number, label: string, onBound?: (ground: T, tiles: readonly number[]) => void, requireComplete = false): Promise<boolean> | undefined {
    const refs = ground.data.layers ?? [];
    if (!ground.instance) return;
    if (refs.length === 0) {
        ground.packed = '';
        ground.attemptedLayerPack = undefined;
        ground.completeLayerPack = undefined;
        ground.layerSources = undefined;
        ground.refusedOn = undefined;
        if (ground.arrays.length > 0) {
            Material.setUniform(ground.instance, 'u_layerCount', 0);
            releaseLayerArrays(ground.arrays);
            ground.arrays = [];
            onBound?.(ground, []);
            app.pipeline?.demand.request();
        }
        return;
    }
    if (ground.packing) return;
    const wanted = JSON.stringify(refs);
    if (wanted === ground.attemptedLayerPack && ground.layerSources?.current()
        && (!ground.refusedOn || ground.refusedOn.current())) return;
    if (getDeviceStatus() !== DeviceStatus.Live) return;
    const started = deviceStamp();
    const { epoch, instance } = ground;
    const sources = revisions.watch(app);
    const still = (): boolean => ground.epoch === epoch && ground.instance === instance
        && JSON.stringify(ground.data.layers ?? []) === wanted && sources.current()
        && started.current() && getDeviceStatus() === DeviceStatus.Live;
    ground.packing = true;
    return (async () => {
        let attempted = false;
        let refused = false;
        try {
            const got = await loadLayerArrays(app, refs, most, still, sources, requireComplete || ground.completeLayerPack !== undefined);
            if (got === undefined) return false;
            if (!still()) {
                if (got) releaseLayerArrays(got.arrays);
                return false;
            }
            attempted = true;
            if (got === false) return false;
            if (!got) {
                refused = true;
                log.warn(label, 'the engine refused the terrain layer texture arrays');
                return false;
            }
            bindLayerArrays(instance, got);
            releaseLayerArrays(ground.arrays);
            ground.arrays = got.arrays;
            ground.packed = wanted;
            ground.completeLayerPack = got.complete ? wanted : undefined;
            onBound?.(ground, got.tiles);
            app.pipeline?.demand.request();
            return true;
        } catch (e) {
            attempted = true;
            if (still()) log.error(label, 'packing the terrain layers failed', e);
            return false;
        } finally {
            // A superseded request made no change. If selected again, it must be allowed to run.
            if (attempted && still()) {
                ground.attemptedLayerPack = wanted;
                ground.layerSources = sources;
                // A device can refuse a pack that a later device can use.
                ground.refusedOn = refused ? started : undefined;
            }
            ground.packing = false;
        }
    })();
}

/** Reads the layer files `refs` (at most `most`) and packs them, at half the size on a minigame, whose memory is smaller. */
export function readAndPackLayers(app: App, refs: readonly string[], most: number, watch?: LayerSourceWatch): Promise<PackedLayers> {
    return readLayerSources(app, refs, most, packGroundLayers, watch);
}

function packGroundLayers(sources: readonly LayerSource[]): PackedLayers {
    return packLayers(sources, isMiniGame() ? 512 : 1024);
}

async function readLayerSources<T>(app: App, refs: readonly string[], most: number,
                                   use: (sources: readonly LayerSource[]) => T, watch?: LayerSourceWatch): Promise<T> {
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
                const got = await imagePixelsAt(app, path, watch && (ref => watch.record(ref)));
                if (!got) log.warn('terrain', `the texture ${path} of terrain layer ${ref} could not be read`);
                return got;
            };
            const [albedo, normal, mask] = await Promise.all([image(def.albedo), image(def.normal), image(def.mask)]);
            return { def, albedo, normal, mask };
        }));
        return use(sources);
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
    const make = (source: PackedLayers, kind: LayerKind, content: TextureContent): number => createTextureArrayFromPixels(app.wasmModule,
        { width: source.size, height: source.size, layers: source[kind] }, content,
        { filterMode: 'linear', wrapMode: 'repeat', mipmaps: true, srgb: kind === 'albedo' });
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
    complete: boolean;
}

/** Prepares layer arrays without modifying the live material. A superseded pack can be released before it is bound. */
async function loadLayerArrays(app: App, refs: readonly string[], most: number, still: () => boolean,
                               watch: LayerSourceWatch, keepComplete: boolean): Promise<LayerArrays | null | false | undefined> {
    const prepared = await readLayerSources(app, refs, most, sources => {
        if (!still()) return undefined;
        const complete = sources.every(({ def, albedo, normal, mask }) =>
            (!def.albedo || albedo !== null) && (!def.normal || normal !== null) && (!def.mask || mask !== null));
        // A live reload may read a texture while it is being replaced. Keep the working pack until every named map can be read.
        if (keepComplete && !complete) return false;
        return { packed: packGroundLayers(sources), complete };
    }, watch);
    if (!still()) return undefined;
    if (!prepared) return prepared;
    const { packed, complete } = prepared;
    const arrays = createLayerArrays(app, packed, ['albedo', 'normal', 'mask'], () => readAndPackLayers(app, refs, most));
    return arrays ? { arrays, tiles: packed.tiles, heightBlends: packed.heightBlends, complete } : null;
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
