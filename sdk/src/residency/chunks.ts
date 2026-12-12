// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    chunks.ts
 * @brief   The one owner of procedural chunks: what is made round the streaming sources, in what order, within the frame's budget,
 *          and when it is let go.
 *
 * @details A cooked world's cells are scenes, brought in by the WorldStreamer. What a game makes as it runs (the ground's collision
 *          round what moves, plants round the eye, and later what stands in a biome) is chunks of layers, and this is the single
 *          author of their lifetime, as the streamer is of cells. A layer says how it is cut, how far round its sources it is wanted
 *          and how one chunk is made, published and released; the layer never decides on its own that a chunk exists.
 *
 *            - Each layer requests chunks within its load radius, nearest first by default. Chunks under a source are made
 *              at once. Sliced work and the remaining chunks share the frame's budget (Bakes).
 *            - A chunk past every source's unload radius is released: whatever it published (meshes, colliders, entities) goes with
 *              it, so a source walking for ever holds a bounded number of chunks.
 *            - A layer's `generation` names its inputs. When it changes every chunk is made again; until a chunk's new version is
 *              published its old one stays, so nothing standing on it falls, and an answer that arrives for an older generation (a
 *              provider still working on the planet just left) is thrown away, never published.
 *            - A chunk whose making throws is failed until the generation changes, and says why.
 */
import { RuntimeConfig } from '../defaults';
import { createAbort, type AbortHandle } from '../util/abort';
import type { App } from '../app/app';
import { defineResource } from '../ecs/resource';
import { defineSystem, Schedule } from '../ecs/system';
import { Camera, ProjectionType, Transform, type CameraData, type TransformData } from '../ecs/component';
import { EditorView, editorViewBasis, editorViewClipFar, editorViewpoint } from '../camera/EditorView';
import { cameraFarPlane } from '../camera/cameraAspect';
import { orthographicGroundPoint } from '../camera/orthographic';
import { q } from '../math/quat';
import type { Vec3 } from '../types';
import { WorldStreamingSource, type WorldStreamingSourceData } from './components';
import { bakesOf } from '../runtime/bakes';
import { holdShaderWarmup } from '../render/shaderWarmup';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { log } from '../util/logger';

/** Express a point along the grid axes, keeping the layer's corner as the coordinate origin. */
function gridPoint(grid: Pick<ChunkLayer<unknown>, 'originX' | 'originZ' | 'gridAxes'>, point: ChunkSource): ChunkSource {
    if (!grid.gridAxes) return point;
    const [xx, xz, zx, zz] = grid.gridAxes;
    const dx = point.x - grid.originX, dz = point.z - grid.originZ;
    return { x: grid.originX + dx * xx + dz * xz, z: grid.originZ + dx * zx + dz * zz, y: point.y, eye: point.eye };
}

type ChunkAnswer<T> = T | null | Promise<T | null>;

/** Main-thread work that can yield between bounded pieces before it answers with a complete chunk. */
export class ChunkWork<T> {
    constructor(readonly steps: Generator<void, ChunkAnswer<T>, void>) {}
}

/** A place a layer is wanted round, on the layer's plane (the ground by default), in world units. */
export interface ChunkSource {
    x: number; z: number;
    /** Its height, where a layer is not on a plane (a planet's collision reads the whole position). */
    y?: number;
    /**
     * True where the world is drawn from here (the editor's eye, a camera): a layer's `innerRadius` is measured from it. From any other
     * source (a streaming source on a player) every chunk out to the load radius is wanted, as the eye may stand anywhere round it.
     */
    eye?: boolean;
}

interface WorldChunkSource extends ChunkSource { orthoForward?: Vec3; orthoHalfDepth?: number }

type ChunkGeneration = number | string | symbol;

/** One kind of chunk: how it is cut, where it is wanted and how it is made. */
export interface ChunkLayer<T> {
    /** Footprint center for orthographic fallback cameras on this XZ layer. Explicit streaming sources still use their positions. */
    cameraGround?: Vec3;

    /** What the layer is, for the progress shown while its chunks are made. */
    readonly label: string;
    /**
     * The world plane the chunk grid lies on. `'xz'` (the default) is the ground of a 3D world and chunks are cut along world x and z. `'xy'` is a 2D
     * world, whose ground is the screen plane: chunks are cut along world x and y, and every place below called z is world y. It decides how the world's own
     * streaming sources (and the camera) are read; a layer's own `sources()` already answer in the layer's plane.
     */
    plane?: 'xz' | 'xy';
    /** The world position of chunk (0, 0)'s corner, and the side of a chunk along the plane's two axes (x, then z, or y on 'xy'). */
    originX: number;
    originZ: number;
    sizeX: number;
    sizeZ: number;
    /** Optional orthonormal grid axes in the layer's plane: the projected x axis (x, z), then its z axis (x, z). */
    gridAxes?: readonly [number, number, number, number];
    /** The chunks there are, [x0, z0, x1, z1) in chunk coordinates; null for no end. */
    extent: readonly [number, number, number, number] | null;
    /** Chunks within this of a source are wanted; one is let go once past `unloadRadius` of every source. */
    loadRadius: number;
    unloadRadius: number;
    /**
     * Chunks whose centre is nearer than this to every source are not wanted, measured in three dimensions where `centreY` says how high
     * a chunk's centre stands (else across the plane): a far version of plants is drawn only beyond where it takes over, and the chunks
     * inside that were made, kept and drawn to show nothing. One is let go once it is `unloadRadius - loadRadius` further in than this.
     * 0 or absent: every chunk out to `loadRadius` is wanted.
     */
    innerRadius?: number;
    /** How high chunk (cx, cz)'s centre stands, for `innerRadius`; null where it is not known (the source's own height is used). */
    centreY?(cx: number, cz: number): number | null;
    /**
     * Past the load radius a chunk of an older generation is let go, where by default it is kept until it leaves the unload radius (so
     * nothing standing on it falls). It is never made again there: plants drawn in spans that moved stood beside what replaced them.
     */
    dropStale?: boolean;
    /** Names the layer's inputs: when it changes every chunk is made again, and answers for an older one are thrown away. */
    generation: ChunkGeneration;
    /** Where the layer is wanted round; absent, the world's streaming sources (or the eye, where there are none). */
    sources?(): Iterable<ChunkSource>;
    /**
     * True while nothing of the layer can be made (what it stands on is still being made): its chunks stay wanted and none is
     * asked for, where asking each one every frame to hear "not yet" is a thousand calls a frame for a field of grass.
     */
    waiting?: boolean;
    /** True when `make` answers later, off the main thread: the layer is then asked for every chunk it wants, at once, and is not held to the frame's time. */
    async?: boolean;
    /**
     * Layers with the same key share a turn starting distant chunks on the main thread. Groups take turns going first so a dense
     * field cannot keep a larger one waiting. Nearby chunks go first. Omit to keep the usual distance order.
     */
    budgetGroup?: string;
    /** Makes a chunk. Null is "not yet" and is asked again later. A promise answers later, and a ChunkWork is stepped within the frame budget. */
    make(cx: number, cz: number, signal: AbortSignal): ChunkAnswer<T> | ChunkWork<T>;
    /** Puts a made chunk into the world. An older version of it, if one was published, has just been released. */
    publish(cx: number, cz: number, value: T): void;
    /** Takes a published chunk out of the world. The scheduler retains this callback with the publication that owns it. */
    release(cx: number, cz: number, value: T): void;
    /** Disposes an async answer that arrived after its generation or chunk was dropped. */
    discard?(value: T): void;
    /** Ends this definition's registration. Chunks it published retain their own cleanup until released. */
    detached?(): void;
}

/** Where one chunk stands: being made, published (for the layer's generation now, or an older one), or failed. */
export type ChunkState = 'making' | 'ready' | 'stale' | 'failed';

/** A layer's chunks, counted. */
export interface ChunkLayerStatus {
    /** Published for the generation now. */
    ready: number;
    /** Published for an older generation, waiting to be made again. */
    stale: number;
    /** Wanted and not published yet (including those being made). */
    pending: number;
    making: number;
    failed: number;
    /** Why the first failed chunk failed. */
    reason?: string;
}

interface Making<T> {
    generation: ChunkGeneration;
    abort: AbortHandle;
    work?: ChunkWork<T>;
}

interface Chunk<T> {
    cx: number;
    cz: number;
    /** What is published now, and for which generation. */
    value: T | null;
    publishedFor: ChunkGeneration | null;
    publishedBy?: ChunkLayer<T>;
    release?: ChunkLayer<T>['release'];
    /** Being made: for which generation, and how to stop it. */
    making: Making<T> | null;
    failedFor: ChunkGeneration | null;
    reason?: string;
}

interface Layer<T> {
    def: ChunkLayer<T>;
    chunks: Map<string, Chunk<T>>;
    /** The chunks within the load radius of a source, as of the last frame. */
    wanted: Set<string>;
    /** The last walk of the cells round the sources, kept while they stand where they stood: see {@link WALK_SLACK}. */
    walk?: {
        from: string; at: readonly ChunkSource[]; near: Map<string, number>; keep: Set<string>;
        heightGeneration?: ChunkGeneration; settledFor?: ChunkGeneration;
    };
}

interface WantedChunk {
    layer: Layer<unknown>;
    cx: number;
    cz: number;
    dist: number;
    work?: Chunk<unknown>;
}

function nearSource(w: WantedChunk): boolean {
    return w.dist <= Math.max(w.layer.def.sizeX, w.layer.def.sizeZ);
}

function groupedStart(w: WantedChunk): boolean {
    return w.dist > 0 && !w.work && !w.layer.def.async && w.layer.def.budgetGroup !== undefined;
}

/** Reorder only the slots of participating layers. Sources, resumed work and unrelated layers keep their distance order. */
function shareStarts(wanted: WantedChunk[], last: string | undefined): void {
    const first = wanted.find(groupedStart);
    if (!first || !wanted.some(w => groupedStart(w) && w.layer.def.budgetGroup !== first.layer.def.budgetGroup)) return;

    const starts = wanted.filter(groupedStart);
    const groups = new Set<string>();
    for (const w of starts) if (!nearSource(w)) groups.add(w.layer.def.budgetGroup!);
    if (!groups.size) return;
    // Start with the closest group. After that use a stable order even when the camera moves or a field finishes.
    const keys = [...groups];
    if (last !== undefined) keys.sort();
    const turn = last === undefined ? keys[0] : keys.find(key => key > last) ?? keys[0];
    const rank = (w: WantedChunk) => nearSource(w) ? 0 : w.layer.def.budgetGroup === turn ? 1 : 2;
    starts.sort((a, b) => rank(a) - rank(b));
    let next = 0;
    for (let i = 0; i < wanted.length; ++i) if (groupedStart(wanted[i]!)) wanted[i] = starts[next++]!;
}

/**
 * How far a source may move, as a share of a cell, before the cells round it are walked again. The walk is every cell within the
 * larger radius, each with a key and a distance, and then every one of them asked whether it is made: 9 ms a frame for six fields
 * of 8 m cells reaching 260 m, with the camera standing still and nothing left to make. A source that has not left its cell and
 * has moved less than this is where it was; and a layer with every chunk it wants made, for the generation it is at, is not asked.
 */
const WALK_SLACK = 1 / 16;


const keyOf = (cx: number, cz: number): string => `${cx},${cz}`;

/** What a published chunk's generation is set to when it is made out of date by hand: no layer's generation. */
const OUTDATED = Symbol('outdated');

function throwReleaseFailures(failures: unknown[], message: string): void {
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw Object.assign(new Error(message), { errors: failures });
}

/** The procedural chunks of every layer. Read {@link ProceduralChunks.status} for where they stand. */
export class ProceduralChunks {
    private readonly layers_ = new Map<string, Layer<unknown>>();
    private deferredForBudget_ = false;
    private lastBudgetGroup_?: string;
    private disposed_ = false;
    /** @internal Set by the plugin: the world's own sources, sampled once a frame. */
    sources_: () => WorldChunkSource[] = () => [];
    /** True while something else is showing this world (the editor's play realm has its own): no place is wanted, so every chunk is let go. */
    suspended = false;
    /**
     * @internal Set by the plugin: times a piece of a step under a name of the frame's profile. Making, stepping, publishing and releasing
     * are each timed per layer (`chunks.make:<label>` and so on), so a frame the chunks took is laid to the layer that took it.
     */
    measure_: <R>(name: string, fn: () => R) => R = (_name, fn) => fn();

    constructor(private readonly lifetime_?: AbortSignal) {}

    /** @internal An App can install a new scheduler once the previous run has ended. */
    get ownerEnded(): boolean { return this.lifetime_?.aborted ?? false; }

    /** Adds a layer under `id`, or takes the new definition of one already there (its chunks stay and follow the new generation). */
    set<T>(id: string, def: ChunkLayer<T>): void {
        if (this.disposed_) throw new Error('Cannot register a layer on a disposed chunk scheduler');
        const had = this.layers_.get(id);
        if (had) {
            const previous = had.def;
            had.def = def as ChunkLayer<unknown>;
            if (previous !== had.def) previous.detached?.();
        } else {
            this.layers_.set(id, { def: def as ChunkLayer<unknown>, chunks: new Map(), wanted: new Set() });
        }
    }

    /** Takes a layer away, releasing every chunk it published and stopping what is being made. */
    remove(id: string): void {
        const layer = this.layers_.get(id);
        if (!layer) return;
        this.layers_.delete(id);
        const failures: unknown[] = [];
        try {
            layer.def.detached?.();
        } catch (error) {
            failures.push(error);
        }
        for (const c of layer.chunks.values()) {
            try { this.drop(c); } catch (error) { failures.push(error); }
        }
        layer.chunks.clear();
        layer.wanted.clear();
        layer.walk = undefined;
        throwReleaseFailures(failures, `Failed to release procedural layer "${id}"`);
    }

    has(id: string): boolean {
        return this.layers_.has(id);
    }

    /** Where the chunk of layer `id` at world (x, z) (x, y on an 'xy' layer) stands, or null when it is not wanted, not made, or there is no such layer. */
    stateAt(id: string, x: number, z: number): ChunkState | null {
        const layer = this.layers_.get(id);
        if (!layer) return null;
        const d = layer.def;
        const at = gridPoint(d, { x, z });
        const c = layer.chunks.get(keyOf(Math.floor((at.x - d.originX) / d.sizeX), Math.floor((at.z - d.originZ) / d.sizeZ)));
        return c ? stateOf(c, d.generation) : null;
    }

    /** Layer `id`'s chunks counted, or null when there is no such layer. */
    status(id: string): ChunkLayerStatus | null {
        const layer = this.layers_.get(id);
        if (!layer) return null;
        const s: ChunkLayerStatus = { ready: 0, stale: 0, pending: pendingOf(layer), making: 0, failed: 0 };
        for (const c of layer.chunks.values()) {
            if (c.making) s.making++;
            if (stateOf(c, layer.def.generation) === 'failed') { s.failed++; s.reason ??= c.reason; }
            if (c.value !== null) { if (c.publishedFor === layer.def.generation) s.ready++; else s.stale++; }
        }
        return s;
    }

    /** How many chunks every layer still wants made. */
    get pending(): number {
        let n = 0;
        for (const layer of this.layers_.values()) n += pendingOf(layer);
        return n;
    }

    /** @internal Work that can still publish geometry before the first visible frame. */
    get warmingUp(): boolean {
        // A wanted chunk can be outside available ground and decline every attempt.
        // Hold for queued or running work; the makers hold for their own dependencies.
        if (this.deferredForBudget_) return true;
        for (const layer of this.layers_.values()) {
            for (const chunk of layer.chunks.values()) if (chunk.making) return true;
        }
        return false;
    }

    /**
     * Makes the published chunks of layer `id` that touch the world square [x0, x1] by [z0, z1] again, each keeping its old version
     * until the new one replaces it: what changed there (a zone, a felled tree) changed only them.
     */
    invalidate(id: string, x0: number, z0: number, x1: number, z1: number): void {
        const layer = this.layers_.get(id);
        if (!layer) return;
        const d = layer.def;
        if (d.gridAxes) {
            // The world rectangle may be turned in grid space. Enclose all four corners to invalidate every touched chunk.
            const a = gridPoint(d, { x: x0, z: z0 }), b = gridPoint(d, { x: x0, z: z1 });
            const c = gridPoint(d, { x: x1, z: z0 }), e = gridPoint(d, { x: x1, z: z1 });
            x0 = Math.min(a.x, b.x, c.x, e.x); x1 = Math.max(a.x, b.x, c.x, e.x);
            z0 = Math.min(a.z, b.z, c.z, e.z); z1 = Math.max(a.z, b.z, c.z, e.z);
        }
        const cx0 = Math.floor((x0 - d.originX) / d.sizeX), cx1 = Math.floor((x1 - d.originX) / d.sizeX);
        const cz0 = Math.floor((z0 - d.originZ) / d.sizeZ), cz1 = Math.floor((z1 - d.originZ) / d.sizeZ);
        // A height edit can bring a previously excluded cell into the band, even if no chunk exists there yet.
        if (d.innerRadius && d.centreY) layer.walk = undefined;
        else if (layer.walk) layer.walk.settledFor = undefined;
        for (const c of layer.chunks.values()) {
            if (c.cx < cx0 || c.cx > cx1 || c.cz < cz0 || c.cz > cz1) continue;
            if (c.value !== null) c.publishedFor = OUTDATED;
            c.failedFor = null;
            c.making?.abort.abort();
            c.making = null;
        }
    }

    /** Lets go of every chunk of every layer. */
    clear(): void {
        this.lastBudgetGroup_ = undefined;
        const failures: unknown[] = [];
        for (const id of [...this.layers_.keys()]) {
            try { this.remove(id); } catch (error) { failures.push(error); }
        }
        throwReleaseFailures(failures, 'Failed to release procedural layers');
    }

    /** Ends the scheduler and releases all its layers. */
    dispose(): void {
        if (this.disposed_) return;
        this.disposed_ = true;
        this.sources_ = () => [];
        this.clear();
    }

    /**
     * Releases distant chunks and starts the ones under a source immediately. Sliced work and other local chunks use the
     * remaining time while `hasTime` allows, nearest first unless layers opt into sharing turns through `budgetGroup`.
     */
    step(hasTime: () => boolean): boolean {
        this.deferredForBudget_ = false;
        const world = this.suspended ? [] : this.sources_();
        const wanted: WantedChunk[] = [];
        for (const layer of this.layers_.values()) {
            const d = layer.def;
            const ground = d.cameraGround;
            const worldSources: ChunkSource[] = d.sources ? [...d.sources()]
                : d.plane === 'xy' ? world.map(s => ({ x: s.x, z: s.y ?? 0 }))
                : ground ? world.map(s => s.orthoForward
                    ? orthographicGroundPoint({ x: s.x, y: s.y ?? ground.y, z: s.z }, s.orthoForward, ground, s.orthoHalfDepth) : s)
                : world;
            const sources = d.gridAxes ? worldSources.map(s => gridPoint(d, s)) : worldSources;
            // What decides the walk beside the sources: a layer that changes its reach or its cells is walked again.
            // While the ground is being replaced, a provisional height must not evict an already visible cell.
            const inner = d.innerRadius && d.innerRadius > 0 && !(d.waiting && d.centreY) ? d.innerRadius : 0;
            const from = `${d.loadRadius},${d.unloadRadius},${inner},${d.sizeX},${d.sizeZ},${d.originX},${d.originZ},${d.extent ? d.extent.join(',') : ''}|${d.gridAxes?.join(',') ?? ''}`;
            const slack = Math.min(d.sizeX, d.sizeZ) * WALK_SLACK;
            const was = layer.walk;
            // A stationary eye can cross the inner edge when the ground moves.
            const heightGeneration = inner && d.centreY ? d.generation : undefined;
            const sameGrid = was !== undefined && was.from === from && was.heightGeneration === heightGeneration;
            const stood = sameGrid && was.at.length === sources.length && sources.every((s, i) => {
                const o = was.at[i]!;
                return Math.abs(s.x - o.x) <= slack && Math.abs(s.z - o.z) <= slack
                    // Where the near edge is measured in three dimensions, rising or sinking moves it as walking does.
                    && (!inner || (!!s.eye === !!o.eye && (!s.eye || Math.abs((s.y ?? 0) - (o.y ?? 0)) <= slack)))
                    && Math.floor((s.x - d.originX) / d.sizeX) === Math.floor((o.x - d.originX) / d.sizeX)
                    && Math.floor((s.z - d.originZ) / d.sizeZ) === Math.floor((o.z - d.originZ) / d.sizeZ);
            });
            const near = stood ? was.near : new Map<string, number>();
            const keep = stood ? was.keep : new Set<string>();
            if (stood && was.settledFor === d.generation) continue;
            if (!stood) layer.walk = { from, heightGeneration, at: sources.map(({ x, z, y, eye }) => ({ x, z, y, eye })), near, keep };
            // Inside the near edge a chunk is wanted from a chunk's width before it (made before it shows) and kept to the band's
            // width past that, as the outer edge is.
            const side = Math.max(d.sizeX, d.sizeZ);
            const wantInner = inner - side, keepInner = wantInner - Math.max(0, d.unloadRadius - d.loadRadius);
            for (const s of stood ? [] : sources) {
                const reach = Math.max(d.loadRadius, d.unloadRadius);
                const x0 = Math.floor((s.x - reach - d.originX) / d.sizeX), x1 = Math.floor((s.x + reach - d.originX) / d.sizeX);
                const z0 = Math.floor((s.z - reach - d.originZ) / d.sizeZ), z1 = Math.floor((s.z + reach - d.originZ) / d.sizeZ);
                // A layer with an extent is walked over the part of the radius that lies in it, not over a radius that may be a thousand times the area.
                const ex = d.extent;
                const cx0 = ex ? Math.max(x0, ex[0]) : x0, cx1 = ex ? Math.min(x1, ex[2] - 1) : x1;
                const cz0 = ex ? Math.max(z0, ex[1]) : z0, cz1 = ex ? Math.min(z1, ex[3] - 1) : z1;
                for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
                    const mx = d.originX + cx * d.sizeX, mz = d.originZ + cz * d.sizeZ;
                    const dist = Math.hypot(Math.max(mx - s.x, 0, s.x - mx - d.sizeX), Math.max(mz - s.z, 0, s.z - mz - d.sizeZ));
                    const key = keyOf(cx, cz);
                    let centre = Infinity;
                    if (inner > 0 && s.eye && dist <= reach) {
                        const dy = (s.y ?? 0) - (d.centreY?.(cx, cz) ?? s.y ?? 0);
                        centre = Math.hypot(mx + d.sizeX / 2 - s.x, mz + d.sizeZ / 2 - s.z, dy);
                    }
                    if (dist <= d.unloadRadius && centre >= keepInner) keep.add(key);
                    if (dist <= d.loadRadius && centre >= wantInner && dist < (near.get(key) ?? Infinity)) near.set(key, dist);
                }
            }
            for (const [key, c] of layer.chunks) {
                const making = c.making;
                // An old request must free its slot even if its producer cannot cancel immediately.
                if (making && (making.generation !== d.generation || (making.work && !near.has(key)))) {
                    c.making = null;
                    making.abort.abort();
                    if (c.value === null) { layer.chunks.delete(key); continue; }
                }
                if (near.has(key) || (keep.has(key) && (!d.dropStale || c.publishedFor === d.generation || c.making))) continue;
                this.drop(c);
                layer.chunks.delete(key);
            }
            if (!stood) layer.wanted = new Set(near.keys());
            let unsettled = false;
            for (const [key, dist] of near) {
                const c = layer.chunks.get(key);
                const state = c ? stateOf(c, d.generation) : null;
                if (c?.making) unsettled = true;
                if (state === 'ready' || state === 'failed' || (c?.making && !c.making.work)) continue;
                unsettled = true;
                if (d.waiting) continue;
                if (c?.making?.work) { wanted.push({ layer, cx: c.cx, cz: c.cz, dist, work: c }); continue; }
                const [cx, cz] = key.split(',').map(Number) as [number, number];
                wanted.push({ layer, cx, cz, dist });
            }
            // Nothing to make and nothing on its way: until its sources move or its generation does, this layer has nothing to say.
            layer.walk!.settledFor = unsettled ? undefined : d.generation;
        }
        wanted.sort((a, b) => a.dist - b.dist);
        shareStarts(wanted, this.lastBudgetGroup_);
        const inFlight = new Map<Layer<unknown>, number>();
        for (const layer of this.layers_.values()) {
            let n = 0;
            for (const c of layer.chunks.values()) if (c.making) n++;
            inFlight.set(layer, n);
        }
        let nearLeft = false;
        let spent = false;
        let tookTurn = false;
        const takeTime = (): boolean => !spent && !(spent = !hasTime());
        for (const w of wanted) {
            const near = nearSource(w);
            if (w.work) {
                if (this.advance(w.layer, w.work, w.work.making!, takeTime)) {
                    if (near) nearLeft = true;
                } else if (!w.work.making) inFlight.set(w.layer, inFlight.get(w.layer)! - 1);
                continue;
            }
            // A layer whose chunks are answered later (off the main thread) takes no time from the frame: it is not held to the frame's budget.
            // Once the frame has said no it is not asked again for every chunk still wanted: there can be a thousand of them.
            if (w.dist > 0 && !w.layer.def.async && !takeTime()) {
                this.deferredForBudget_ = true;
                if (near) nearLeft = true;
                continue;
            }
            if ((inFlight.get(w.layer) ?? 0) >= RuntimeConfig.chunksInFlight) continue;
            // A frame with no time left must not cost the waiting group its turn.
            if (!tookTurn && !near && groupedStart(w)) {
                this.lastBudgetGroup_ = w.layer.def.budgetGroup;
                tookTurn = true;
            }
            const making = this.make(w.layer, w.cx, w.cz, takeTime);
            if (making) inFlight.set(w.layer, (inFlight.get(w.layer) ?? 0) + 1);
            if (making?.work && near) nearLeft = true;
        }
        return nearLeft;
    }

    /** Starts one chunk and returns any work still in flight. */
    private make(layer: Layer<unknown>, cx: number, cz: number, takeTime: () => boolean): Making<unknown> | null {
        const key = keyOf(cx, cz);
        let c = layer.chunks.get(key);
        if (!c) {
            c = { cx, cz, value: null, publishedFor: null, making: null, failedFor: null };
            layer.chunks.set(key, c);
        }
        const making: Making<unknown> = { generation: layer.def.generation, abort: createAbort() };
        let made: unknown;
        try {
            made = this.measure_(`chunks.make:${layer.def.label}`, () => layer.def.make(cx, cz, making.abort.signal));
        } catch (e) {
            this.fail(layer, c, making.generation, e);
            return null;
        }
        if (made instanceof ChunkWork) {
            making.work = made;
            c.making = making;
            this.advance(layer, c, making, takeTime);
        } else {
            this.answer(layer, c, making, made);
        }
        return c.making;
    }

    /** Runs another batch while the frame has time. True if planning needs another turn. */
    private advance(layer: Layer<unknown>, chunk: Chunk<unknown>, making: Making<unknown>, takeTime: () => boolean): boolean {
        try {
            while (takeTime()) {
                const next = this.measure_(`chunks.work:${layer.def.label}`, () => making.work!.steps.next());
                if (!next.done) continue;
                making.work = undefined;
                this.answer(layer, chunk, making, next.value);
                return false;
            }
        } catch (e) {
            chunk.making = null;
            this.fail(layer, chunk, making.generation, e);
            return false;
        }
        return true;
    }

    private answer(layer: Layer<unknown>, chunk: Chunk<unknown>, making: Making<unknown>, made: unknown): void {
        const { generation, abort } = making;
        const key = keyOf(chunk.cx, chunk.cz);
        if (!(made instanceof Promise)) {
            chunk.making = null;
            if (made !== null) this.publish(layer, chunk, made, generation);
            else if (chunk.value === null) layer.chunks.delete(key);
            return;
        }
        chunk.making = making;
        const discard = layer.def.discard;
        made.then((value) => {
            // Thrown away if the chunk was let go, made again, or the layer moved on while this was being made.
            const current = chunk.making === making;
            if (current) chunk.making = null;
            if (value === null) return;
            if (current && !abort.signal.aborted && layer.chunks.get(key) === chunk && generation === layer.def.generation) {
                this.publish(layer, chunk, value, generation);
            } else discard?.(value);
        }, (e: unknown) => {
            if (chunk.making?.abort !== abort || abort.signal.aborted) return;
            chunk.making = null;
            if (generation === layer.def.generation) this.fail(layer, chunk, generation, e);
        });
    }

    private publish(layer: Layer<unknown>, c: Chunk<unknown>, value: unknown, generation: ChunkGeneration): void {
        const def = layer.def, release = def.release;
        this.unpublish(c);
        c.value = value;
        c.publishedFor = generation;
        c.publishedBy = def;
        c.release = release;
        c.failedFor = null;
        c.reason = undefined;
        this.measure_(`chunks.publish:${def.label}`, () => def.publish(c.cx, c.cz, value));
    }

    private fail(layer: Layer<unknown>, c: Chunk<unknown>, generation: ChunkGeneration, e: unknown): void {
        c.failedFor = generation;
        c.reason = e instanceof Error ? e.message : String(e);
        log.error('chunks', `making chunk ${c.cx},${c.cz} of ${layer.def.label} failed`, e);
    }

    /** Releases what a chunk published and stops what it is making. */
    private drop(c: Chunk<unknown>): void {
        const making = c.making;
        c.making = null;
        try { making?.abort.abort(); } finally { this.unpublish(c); }
    }

    private unpublish(c: Chunk<unknown>): void {
        const { value, publishedBy, release } = c;
        if (value === null) return;
        c.value = null;
        c.publishedFor = null;
        c.publishedBy = undefined;
        c.release = undefined;
        if (release) this.measure_(`chunks.release:${publishedBy?.label ?? ''}`, () => release.call(publishedBy, c.cx, c.cz, value));
    }

    /** @internal The labels and progress of the layers still making chunks, for the bakes list. */
    progress_(): { label: string; progress: number; owner: object }[] {
        const out: { label: string; progress: number; owner: object }[] = [];
        for (const layer of this.layers_.values()) {
            const pending = pendingOf(layer);
            if (pending === 0) continue;
            const ready = layer.wanted.size - pending;
            out.push({ label: layer.def.label, progress: ready / layer.wanted.size, owner: layer });
        }
        return out;
    }
}

/** The wanted chunks not yet published for the generation now (nor failed for it). */
function pendingOf(layer: Layer<unknown>): number {
    let n = 0;
    for (const key of layer.wanted) {
        const c = layer.chunks.get(key);
        const state = c ? stateOf(c, layer.def.generation) : null;
        if (state !== 'ready' && state !== 'failed') n++;
    }
    return n;
}

function stateOf(c: Chunk<unknown>, generation: ChunkGeneration): ChunkState {
    if (c.failedFor === generation) return 'failed';
    if (c.value !== null) return c.publishedFor === generation ? 'ready' : 'stale';
    return 'making';
}

/** The resource; {@link chunksOf} installs it where it is missing. @experimental */
export const ProceduralChunksRes = defineResource<ProceduralChunks>(new ProceduralChunks(), 'ProceduralChunks');

export function streamingSourcesOf(app: App): ChunkSource[] {
    return worldChunkSources(app, false);
}

/** How long a preview viewpoint stands after it was last named: a panel that draws a camera every second keeps it alive. */
const PREVIEW_VIEWPOINT_MS = 3000;
const previewViewpoints = new WeakMap<App, Map<string, { at: Vec3; until: number }>>();

/**
 * A place the editor draws the world from besides its own view, by `key` (a camera it previews), or `null` to let it go. Chunks
 * (plants, rules, voxels) are grown round it as round the view, so a preview of a camera standing elsewhere shows the grass there
 * and not bare ground; it lapses `holdMs` after it was last named. Only an editor's chunks read it: a game grows round its own
 * cameras and streaming sources already. @experimental
 */
export function previewViewpoint(app: App, key: string, at: Vec3 | null, holdMs = PREVIEW_VIEWPOINT_MS): void {
    let points = previewViewpoints.get(app);
    if (!points) previewViewpoints.set(app, points = new Map());
    if (at) points.set(key, { at: { x: at.x, y: at.y, z: at.z }, until: performance.now() + holdMs });
    else points.delete(key);
}

function previewSourcesOf(app: App): WorldChunkSource[] {
    const points = previewViewpoints.get(app);
    if (!points || points.size === 0) return [];
    const now = performance.now(), out: WorldChunkSource[] = [];
    for (const [key, point] of points) {
        if (point.until < now) points.delete(key);
        else out.push({ ...point.at, eye: true });
    }
    return out;
}

function worldChunkSources(app: App, cameraRays: boolean): WorldChunkSource[] {
    const world = app.world;
    if (app.hasResource(EditorView)) {
        const view = app.getResource(EditorView);
        const at = editorViewpoint(view);
        // A perspective view's point is its eye; a parallel one's is what it looks at.
        if (at) return [cameraRays && !view.perspective
            ? { ...at, orthoForward: editorViewBasis(view).forward, orthoHalfDepth: editorViewClipFar(view) } : { ...at, eye: view.perspective }, ...previewSourcesOf(app)];
    }
    world.ensureTransformsComposed();
    const out: WorldChunkSource[] = [];
    for (const e of world.getEntitiesWithComponents([WorldStreamingSource, Transform])) {
        if (!(world.get(e, WorldStreamingSource) as WorldStreamingSourceData).enabled) continue;
        const t = world.get(e, Transform) as TransformData;
        const { x, y, z } = renderWorldPosition(world, e, t);
        out.push({ x, y, z });
    }
    if (out.length > 0) return out;
    for (const e of world.getEntitiesWithComponents([Camera, Transform])) {
        const camera = world.get(e, Camera) as CameraData;
        if (!camera.isActive) continue;
        const t = world.get(e, Transform) as TransformData;
        const at = renderWorldPosition(world, e, t);
        const ortho = cameraRays && camera.projectionType === ProjectionType.Orthographic;
        out.push(ortho ? { ...at, orthoForward: q.rotate(t.worldRotation, { x: 0, y: 0, z: -1 }), orthoHalfDepth: cameraFarPlane(camera.farPlane) }
            : { ...at, eye: camera.projectionType !== ProjectionType.Orthographic });
    }
    return out;
}

/** The App's procedural chunks, installed (with the system that steps them, after Update) on first use. */
export function chunksOf(app: App): ProceduralChunks {
    if (app.hasResource(ProceduralChunksRes)) {
        const current = app.getResource(ProceduralChunksRes);
        if (!current.ownerEnded) return current;
    }
    const chunks = new ProceduralChunks(app.signal);
    chunks.sources_ = () => worldChunkSources(app, true);
    chunks.measure_ = (name, fn) => app.measureFrameScope(name, fn);
    const bakes = bakesOf(app);
    const shown = new Set<object>();
    const releaseWarmup = holdShaderWarmup(app, () => chunks.warmingUp);
    // A plugin of its own, so the stepping system is the App's: added inside another plugin's build it would take that
    // plugin's activeWhen gate and stop with it, whoever else had chunks to build (issue #246).
    app.addPlugin({ name: 'proceduralChunks', build: () => {
        app.insertResource(ProceduralChunksRes, chunks);
        app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([], () => {
            // Chunks beside a source that are still to be made here are a hole the player is standing next to: the frame gives more.
            app.measureFrameScope('chunks.step', () => bakes.urge(chunks, chunks.step(() => bakes.hasTime(chunks))));
            const now = new Set<object>();
            for (const p of chunks.progress_()) { bakes.mark(p.owner, p.label, p.progress); now.add(p.owner); }
            for (const owner of shown) if (!now.has(owner)) bakes.clear(owner);
            shown.clear();
            for (const owner of now) shown.add(owner);
        }, { name: 'ProceduralChunkSystem' }));
    }, cleanup: () => {
        try {
            chunks.dispose();
        } finally {
            for (const owner of shown) bakes.clear(owner);
            shown.clear();
            bakes.clear(chunks);
            releaseWarmup();
        }
    } });
    return app.getResource(ProceduralChunksRes);
}
