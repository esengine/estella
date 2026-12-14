// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    plantGrowth.ts
 * @brief   Growing plants a cell at a time inside the frame's budget: what `PlacedFoliage` and a generated world's plants share.
 *
 * @details A cell is an entity that stands at once, empty, and fills in over the frames after it. Every kind in it and every part of that kind is
 *          ONE entity holding where each plant stands (`MeshInstances`), drawing the part's mesh, which every cell shares: the geometry exists
 *          once however many plants there are, a plant costs sixty-four bytes, and the engine culls each plant against the view and picks its
 *          mesh by its distance (the part's cheaper mesh past the kind's `lodDistance`, nothing past `drawDistance`). The far version (a tree's
 *          crossed cards) is the same, a set of its own that begins where the kind ends: the hierarchical level of detail, with nothing on this
 *          side choosing between the two. Draws that share a mesh and a material are one draw in the engine, so a forest of cells is a few.
 *          The pieces wait in one queue for the whole app and are made while the frame's budget lasts, nearest asked first; a cell let go
 *          first leaves its pieces unmade.
 */
import type { App } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { defineResource } from '../ecs/resource';
import { getComponent, MeshRenderer, RuntimeOnly, Transform, type MeshRendererData } from '../ecs/component';
import { engineApi } from '../ecs/bridge/engineApi';
import type { CppRegistry } from '../wasm';
import { MeshInstanceRange } from '../wasm/wasm.generated';
import { plantRange } from './instanceBands';
import { withScratch } from '../wasm/wasmScratch';
import { Assets } from '../asset/AssetPlugin';
import { AssetScope, ownedAssetLease, type AssetLease } from '../asset/AssetLease';
import { Quality } from '../render/qualityRuntime';
import type { Assets as AssetsApi } from '../asset/Assets';
import { log } from '../util/logger';
import { runWithConcurrency } from '../util/runWithConcurrency';
import { RuntimeConfig } from '../defaults';
import { bakesOf } from '../runtime/bakes';
import { holdShaderWarmup } from '../render/shaderWarmup';
import type { Entity } from '../types';
import { buildPlacements, PLACEMENT_FLOATS, softenNormals, thinPlants, type Plant } from './builder';
import type { PlacedKind, PlacedPart } from './plantKind';
import type { MeshData } from '../asset/meshFormat';
import { lodSphereRadius } from '../render/lodDistance';
import { plantLevelDistance, type PlantLevel, type PlantLevelMaker } from './plantLevels';

/**
 * Where a host lends its `PlantLevelMaker`: the editor sets it on Play's app, so the plants of a world's rules have the cheaper meshes there
 * that a build bakes for the package. An app without it draws a part that names no cheaper mesh whole, as it always did.
 *
 * @experimental
 */
export const PlantLevelSource = defineResource<{ make: PlantLevelMaker | null }>({ make: null }, 'PlantLevelSource');


/** A part with what it needs in hand: the handles of its meshes (shared by every cell) and of its material and texture. */
export interface ReadyPart {
    part: PlacedPart; mesh: number; lod1: number; lod2?: number; material: number; texture: number;
    /** Where the levels made for a part that names none take over (`plantLevelDistance`), for a kind that gives no distance of its own. */
    levelsAt?: [number, number];
}

/** Every kind's parts in hand, and the parts that stand for each far off; `owned` are the meshes made here, which `releaseKinds` gives back. */
export interface ReadyKinds { kinds: ReadyPart[][]; far: ReadyPart[][]; owned: number[]; lease: AssetLease<AssetScope> }

/** One set of placements in a cell: the entity holding them, the kind and the plants it was made for. */
export interface PlacementSet {
    entity: Entity;
    kind: number;
    plants: readonly Plant[];
    /** Made to show plants that turned into this kind (a stump), rather than the ones grown as it. */
    turned: boolean;
}

/** One grown cell: its entity (none where nothing stands), what it owns so far, and whether it has been let go. */
export interface GrownCell {
    entity: Entity | null;
    handles: number[];
    dead: boolean;
    assets?: AssetLease<AssetScope>;
    /** The streaming radius of the near layer when this cell belongs to a generated world. */
    nearDrawLimit?: number;
    /** Its placement sets, kept where a plant in it can change; absent, they are made and forgotten. */
    sets?: PlacementSet[];
    /** @internal Allows paired representations to switch all parts of a kind together. */
    drawBand?: { parentOf(kind: number): Entity; ready(kind: number): void };
}

/** Who decides what a cell's sets show, where its plants can be touched. */
export interface PlacementObserver {
    placementsOf(cell: GrownCell, set: PlacementSet): readonly Plant[];
    removeCell(cell: GrownCell): void;
}

/**
 * Loads the meshes, materials and textures of every part of every kind, once. A part whose normals are turned toward up (`soft`) is a mesh of its own,
 * made here, and a part whose geometry cannot be read is left out.
 */
export async function prepareKinds(assets: AssetsApi, kinds: readonly PlacedKind[], makeLevels?: PlantLevelMaker | null): Promise<ReadyKinds> {
    const owned: number[] = [];
    const scope = new AssetScope();
    const handles = new Map<string, Promise<number>>();
    const noted = new Set<string>();
    const shared = (key: string, make: () => Promise<number>): Promise<number> => {
        const known = handles.get(key);
        if (known) return known;
        const pending = make().catch(error => {
            handles.delete(key);
            throw error;
        });
        handles.set(key, pending);
        return pending;
    };
    const load = (type: 'mesh' | 'material' | 'texture', path: string): Promise<number> => shared(`${type}:${path}`, async () => {
        const receipt = type === 'texture' ? await assets.acquireTexture(path) : await assets.acquireTyped<{ handle: number }>(type, path);
        scope.add(receipt);
        return receipt.value.handle;
    });
    const handleOf = async (path: string, soft: number): Promise<number> => {
        const loaded = await load('mesh', path);
        if (!soft) return loaded;
        const key = `soft:${soft}:${path}`;
        return shared(key, async () => {
            const source = await assets.readMeshData(loaded);
            const made = source ? assets.createMesh(softenNormals(source, soft)) : 0;
            if (made === 0) {
                handles.delete(key);
                return loaded;
            }
            owned.push(made);
            scope.add(ownedAssetLease(key, made, made, handle => assets.releaseBuiltMesh(handle), 'mesh'));
            return made;
        });
    };
    // The cheaper meshes of a part that names none: the ones a build baked, or ones made now where the host lends a maker. Where they take over
    // follows from the size of the mesh, as a model's levels do.
    const builtLevels = async (part: PlacedPart, mesh: number): Promise<{ lod1: number; lod2: number; levelsAt: [number, number] } | null> => {
        const source = await assets.readMeshData(mesh);
        if (!source) return null;
        const radius = lodSphereRadius([source]);
        const soft = part.soft ?? 0;
        let levels: PlantLevel<number>[];
        if (part.builtLevels?.length) {
            levels = [];
            for (const built of part.builtLevels.slice(0, 2)) levels.push({ mesh: await handleOf(built.mesh, soft), level: built.level });
        } else {
            levels = await shared(`levels:${soft}:${part.mesh}`, async () => {
                const own = (data: MeshData): number => {
                    const handle = assets.createMesh(soft ? softenNormals(data, soft) : data);
                    if (handle === 0) return 0;
                    owned.push(handle);
                    scope.add(ownedAssetLease(`levels:${part.mesh}:${handle}`, handle, handle, h => assets.releaseBuiltMesh(h), 'mesh'));
                    return handle;
                };
                const made = (await makeLevels!(source)).slice(0, 2).map(({ mesh: data, level }) => ({ mesh: own(data), level }));
                const kept = made.filter(({ mesh: handle }) => handle !== 0);
                madeLevels.set(kept[0]?.mesh ?? 0, kept);
                return kept[0]?.mesh ?? 0;
            }).then(first => madeLevels.get(first) ?? []);
        }
        const [first, second] = levels;
        if (!first || first.mesh === 0) return null;
        return {
            lod1: first.mesh, lod2: second?.mesh ?? 0,
            levelsAt: [plantLevelDistance(radius, first.level), second ? plantLevelDistance(radius, second.level) : 0],
        };
    };
    const madeLevels = new Map<number, PlantLevel<number>[]>();
    const ready = async (part: PlacedPart, withLod: boolean): Promise<ReadyPart | null> => {
        // Drawn on meshes, though no scene names them: their textures start small and stream, as a scene's mesh textures do.
        // Asked only where the host says it: it saves memory, and a plant must grow without it. Once a surface, as loads are.
        const surface = `${part.material ?? ''}|${part.texture ?? ''}`;
        if (!noted.has(surface)) {
            noted.add(surface);
            assets.noteMeshSurface?.({ material: part.material || undefined, texture: part.texture || undefined });
        }
        let mesh = 0;
        try { mesh = await handleOf(part.mesh, part.soft ?? 0); } catch { mesh = 0; }
        if (mesh === 0) { log.warn('foliage', `the geometry of ${part.mesh} cannot be read, so its plants are left out`); return null; }
        let lod1 = 0;
        if (withLod && part.lod1Mesh) {
            try {
                lod1 = await handleOf(part.lod1Mesh, part.soft ?? 0);
            } catch {
                lod1 = 0;
            }
        }
        let lod2 = 0;
        if (withLod && part.lod2Mesh) {
            try {
                lod2 = await handleOf(part.lod2Mesh, part.soft ?? 0);
            } catch {
                lod2 = 0;
            }
        }
        let levelsAt: [number, number] | undefined;
        if (withLod && !part.lod1Mesh && (part.builtLevels?.length || makeLevels)) {
            const made = await builtLevels(part, mesh).catch(() => null);
            if (made) ({ lod1, lod2, levelsAt } = made);
        }
        return {
            part, mesh, lod1, ...(lod2 ? { lod2 } : {}), ...(levelsAt ? { levelsAt } : {}),
            material: part.material ? await load('material', part.material) : 0,
            texture: part.texture ? await load('texture', part.texture) : 0,
        };
    };
    const lease = ownedAssetLease('foliage-parts', 0, scope, held => {
        try { held.releaseAll(); } finally { owned.length = 0; }
    });
    const parts: (ReadyPart | null)[][] = kinds.map(kind => new Array<ReadyPart | null>(kind.parts.length));
    const distant: (ReadyPart | null)[][] = kinds.map(kind => new Array<ReadyPart | null>(kind.far?.length ?? 0));
    const tasks: (() => Promise<void>)[] = [];
    kinds.forEach((kind, i) => {
        kind.parts.forEach((part, j) => tasks.push(async () => { parts[i]![j] = await ready(part, true); }));
        kind.far?.forEach((part, j) => tasks.push(async () => { distant[i]![j] = await ready(part, false); }));
    });
    try {
        await runWithConcurrency(tasks, RuntimeConfig.preloadConcurrency);
    } catch (error) {
        lease.release();
        throw error;
    }
    const loadedParts = (parts: readonly (ReadyPart | null)[]) => parts.filter(part => part !== null);
    return { kinds: parts.map(loadedParts), far: distant.map(loadedParts), owned, lease };
}

/** Retires the owner's receipt. Published cells keep this generation alive until they are replaced. */
export function releaseKinds(ready: ReadyKinds): void {
    ready.lease.release();
}

/** Tells the engine where the plants of a `MeshInstances` entity stand (buildPlacements' records). An empty list clears it. */
export function writeMeshInstances(app: App, entity: Entity, data: Float32Array): void {
    const api = engineApi(app);
    const set = api?.meshInstances_set;
    if (!set || !api._malloc || !api._free || !api.HEAPU8) return;
    const registry = app.world.getCppRegistry() as CppRegistry;
    if (data.length === 0) { set(registry, entity, 0, 0); return; }
    withScratch({ _malloc: api._malloc, _free: api._free }, (alloc) => {
        const ptr = alloc(data.byteLength);
        // Read after the allocation: it may have grown the memory, which replaces the buffer.
        new Float32Array(api.HEAPU8!.buffer, ptr, data.length).set(data);
        set(registry, entity, ptr, data.length / PLACEMENT_FLOATS);
    });
}

/** The growth of every plant in an app: the pieces waiting. */
export class PlantGrowth {
    /** The pieces not yet made, in the order they were asked. */
    readonly queue: { cell: GrownCell; run: () => void }[] = [];
    app_: App | null = null;
    /** @internal Installed with the plant interaction, the first time a kind wants it. */
    observer_: PlacementObserver | null = null;

    /** How many pieces are still waiting to be made. */
    get pending(): number { return this.queue.length; }

    /** Pieces made so far, and the milliseconds spent making them: what the growth has cost, for a profile to read. */
    made = 0;
    spentMs = 0;

    /**
     * Makes one entity under `parent` for an instance set that draws `part`'s mesh. `from` and `to` are the distances
     * from the eye between which a plant is drawn (0 for no limit); `lod` is the distance past which the part's cheaper mesh stands in, and `shadow` the one past which it casts no shadow. All of them are scaled by the quality level's `detailScale`.
     */
    private place(app: App, parent: Entity, name: string, part: ReadyPart, lod: number, from: number, to: number, shadow?: number,
                  far = false, lod2 = 0, nearDrawLimit?: number, distanceRange = MeshInstanceRange.MeshBounds, fadeShare = 0): Entity {
        const world = app.world;
        // The quality level's share of the kind's distances: a weaker device changes to the cheaper mesh sooner and draws less far.
        const quality = app.hasResource(Quality) ? app.getResource(Quality) : null;
        const detail = quality && quality.enabled ? quality.profile.detailScale : 1;
        const shadowDistance = (shadow ?? (lod > 0 ? lod * 2 : 0)) * detail;
        // Levels made for a part that names none take over where its size says, unless the kind gives its own distances; its shadows reach as the kind says.
        if (part.levelsAt) {
            if (!(lod > 0)) lod = part.levelsAt[0];
            if (!(lod2 > 0)) lod2 = part.levelsAt[1];
        }
        lod *= detail; lod2 *= detail; from *= detail;
        // The far version costs the same at any distance, so only where it begins moves, not where it ends.
        if (to > 0 && !far) to *= detail;
        // The full meshes only stream up to the near layer's radius. Match the cards' start to that same limit.
        if (nearDrawLimit !== undefined) {
            if (far) from = Math.min(from || nearDrawLimit, nearDrawLimit);
            else to = Math.min(to || nearDrawLimit, nearDrawLimit);
        }
        const e = world.spawn(name);
        world.insert(e, RuntimeOnly);
        world.insert(e, Transform, {});
        world.insert(e, MeshRenderer, {
            mesh: part.mesh, material: part.material, texture: part.texture, lit: true, opaque: part.part.opaque !== false, cullBackfaces: false,
            castShadows: part.part.castShadows !== false,
            color: { r: part.part.tint[0], g: part.part.tint[1], b: part.part.tint[2], a: part.part.tint[3] },
        } as Partial<MeshRendererData>);
        const placements = getComponent('MeshInstances');
        if (placements) world.insert(e, placements, {
            lod1Mesh: part.lod1, lodDistance: part.lod1 ? lod : 0,
            lod2Mesh: part.lod2 ?? 0, lod2Distance: part.lod2 ? lod2 : 0,
            minDistance: from, drawDistance: to, shadowDistance, distanceRange,
            ...(fadeShare > 0 && !far ? { fadeShare } : {}),
        });
        world.setParent(e, parent);
        return e;
    }

    /** @internal Writes a set as its observer says it should be now. */
    writeSet(app: App, cell: GrownCell, set: PlacementSet): void {
        if (!app.world.valid(set.entity)) return;
        const plants = this.observer_ ? this.observer_.placementsOf(cell, set) : set.plants;
        writeMeshInstances(app, set.entity, buildPlacements(plants));
    }

    /** Places a set, remembering it where the cell's plants can change, and shows it as it should be now. */
    private track(app: App, cell: GrownCell, entity: Entity, kind: number, plants: readonly Plant[], turned: boolean, records?: () => Float32Array): void {
        if (cell.sets) {
            const set: PlacementSet = { entity, kind, plants, turned };
            cell.sets.push(set);
            if (this.observer_) {
                this.writeSet(app, cell, set);
                return;
            }
        }
        if (plants.length > 0) writeMeshInstances(app, entity, records ? records() : buildPlacements(plants));
    }

    /** @internal The sets that show plants that have turned into `kindIndex`, made at once: there are few, and a stump must stand when its tree starts down. */
    placeTurned(app: App, cell: GrownCell, kinds: readonly PlacedKind[], ready: ReadyKinds, kindIndex: number): void {
        const kind = kinds[kindIndex], parts = ready.kinds[kindIndex], parent = cell.entity;
        if (!kind || !parts || parent === null || !app.world.valid(parent)) return;
        const drawParent = cell.drawBand?.parentOf(kindIndex) ?? parent;
        parts.forEach((r, j) => {
            const e = this.place(app, drawParent, `turned ${kindIndex}:${j}`, r, kind.lodDistance, 0, kind.drawDistance, kind.shadowDistance,
                false, 0, undefined, MeshInstanceRange.MeshBounds, kind.fadeShare ?? 0);
            this.track(app, cell, e, kindIndex, [], true);
        });
    }

    /**
     * Grows `cell`, whose entity the caller has made and stands at the cell's centre: the plants of each kind in `byKind` (relative to that centre),
     * a piece of work a kind's part.
     */
    growCell(app: App, cell: GrownCell, kinds: readonly PlacedKind[], ready: ReadyKinds, byKind: ReadonlyMap<number, readonly Plant[]>): void {
        const world = app.world, entity = cell.entity;
        if (entity === null) return;
        cell.assets ??= ready.lease.retain() ?? undefined;
        if (!cell.assets) return;
        for (const [kindIndex, plants] of byKind) {
            const kind = kinds[kindIndex], parts = ready.kinds[kindIndex];
            if (!kind || !parts) continue;
            const hasFar = !!ready.far[kindIndex]?.length && kind.farDistance > 0;
            const nearDrawLimit = hasFar ? cell.nearDrawLimit : undefined;
            const distanceRange = plantRange(false, hasFar);
            if (nearDrawLimit === 0) continue;
            // Every mesh part and LOD in this kind receives the same transforms.
            let records: Float32Array | undefined;
            const packed = () => records ??= buildPlacements(plants);
            let remaining = parts.length;
            let failed = false;
            parts.forEach((r, j) => {
                this.queue.push({ cell, run: () => {
                    if (!world.valid(entity)) return;
                    try {
                        const parent = cell.drawBand?.parentOf(kindIndex) ?? entity;
                        const mesh = this.place(app, parent, `${kindIndex}:${j}`, r, kind.lodDistance, 0,
                            kind.drawDistance, kind.shadowDistance, false, kind.lod2Distance ?? 0, nearDrawLimit, distanceRange, kind.fadeShare ?? 0);
                        this.track(app, cell, mesh, kindIndex, plants, false, packed);
                    } catch (error) {
                        failed = true;
                        log.error('foliage', 'growing a piece of a cell of plants failed', error);
                    }
                    if (--remaining === 0 && !failed) cell.drawBand?.ready(kindIndex);
                } });
            });
        }
    }

    /**
     * Grows the far version of `cell`: each kind with one, its plants (thinned to the kind's `farKeep`) as a set of the far part's, drawn from
     * where the kind stops (`drawDistance`) out to `farDistance` from the eye. Cheap enough (a tree is two cards) to be made at once. `thinnedBy` is how many
     * times thinner they were planned already (a far plan), so they are not thinned twice.
     */
    growFar(app: App, cell: GrownCell, kinds: readonly PlacedKind[], ready: ReadyKinds, byKind: ReadonlyMap<number, readonly Plant[]>, _at?: { x: number; z: number; half?: number }, thinnedBy = 1): void {
        const entity = cell.entity;
        if (entity === null) return;
        cell.assets ??= ready.lease.retain() ?? undefined;
        if (!cell.assets) return;
        for (const [kindIndex, plants] of byKind) {
            const parts = ready.far[kindIndex], kind = kinds[kindIndex];
            if (!kind || !parts || parts.length === 0 || kind.farDistance <= 0) continue;
            const kept = thinPlants(plants, kind.farKeep ?? 1, thinnedBy);
            if (kept.length === 0) continue;
            const parent = cell.drawBand?.parentOf(kindIndex) ?? entity;
            const distanceRange = plantRange(!!ready.kinds[kindIndex]?.length, false);
            let records: Float32Array | undefined;
            const packed = () => records ??= buildPlacements(kept);
            for (const r of parts) this.track(app, cell, this.place(app, parent, `far ${kindIndex}`, r, 0,
                kind.drawDistance, kind.farDistance, 0, true, 0, cell.nearDrawLimit, distanceRange), kindIndex, kept, false, packed);
            cell.drawBand?.ready(kindIndex);
        }
    }

    /** Lets a cell go: what it made is despawned, and what it had not yet made is left unmade. */
    release(app: App, cell: GrownCell): void {
        cell.dead = true;
        this.observer_?.removeCell(cell);
        try {
            if (cell.entity !== null && app.world.valid(cell.entity)) app.world.despawn(cell.entity);
        } finally {
            cell.assets?.release();
            cell.assets = undefined;
            cell.handles.length = 0;
        }
    }

    /** One frame of it: the far versions shown where they should be, and the queue worked through while the frame's budget lasts, one piece at least. */
    step(app: App): void {
        const bakes = bakesOf(app);
        let first = true;
        while (this.queue.length > 0 && (first || bakes.hasTime(this))) {
            first = false;
            const piece = this.queue.shift()!;
            if (piece.cell.dead) continue;
            const t0 = performance.now();
            piece.run();
            this.spentMs += performance.now() - t0;
            this.made++;
        }
        bakes.mark(this, 'Growing the plants', this.queue.length === 0 ? 1 : 0.5);
    }
}

/** The resource every plant's growth shares. @experimental */
export const PlantGrowthRes = defineResource<PlantGrowth>(new PlantGrowth(), 'PlantGrowth');

/** The App's plant growth, installed (with the system that steps it) on first use. */
export function plantGrowthOf(app: App): PlantGrowth {
    if (!app.hasResource(PlantGrowthRes)) {
        const growth = new PlantGrowth();
        growth.app_ = app;
        // Chunks publish in PostUpdate, after growth has spent this frame's budget.
        // Their queued parts can still introduce new shader variants next frame.
        const releaseWarmup = holdShaderWarmup(app, () => app.hasResource(Assets) ? growth.pending : 0);
        // A plugin of its own, for the reason chunksOf has one: whoever asks first must not decide when it runs.
        app.addPlugin({ name: 'plantGrowth', build: () => {
            app.insertResource(PlantGrowthRes, growth);
            app.addSystemToSchedule(Schedule.Update, defineSystem([], () => { if (app.hasResource(Assets)) app.measureFrameScope('plants.grow', () => growth.step(app)); }, { name: 'PlantGrowthSystem' }));
        }, cleanup: releaseWarmup });
    }
    return app.getResource(PlantGrowthRes);
}
