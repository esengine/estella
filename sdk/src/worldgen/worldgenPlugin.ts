// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    worldgenPlugin.ts
 * @brief   A generated world in the scene: a `WorldGen` names the game's rules, `WorldZone`s plan it, and what the rules place is
 *          published in chunks round the streaming sources.
 *
 * @details One plan (plan.ts) a WorldGen, read from the terrain's surface and the water, and laid over by the world's changes
 *          (diffs.ts) before anything is shown. Each of the rules' layers is a layer of procedural chunks (residency/chunks.ts), so
 *          it is made nearest first within the frame's budget, let go past its `drawDistance`, and made again with its old chunk kept
 *          until then when the ground or the water changes; a zone or a change touches only the chunks it reaches.
 *
 *            - Plant parts use shared geometry and per-instance LOD; other decoration is merged per mesh and material in a chunk.
 *            - What a game interacts with is an entity of its own, carrying a `PlacedObject` with its placement id and kind, so the
 *              game can find it, act on it and record what it did (`diffs.remove(id)` when it is felled).
 *            - The ground is painted by the biomes, when the WorldGen says so.
 *
 *          A server without a renderer makes the plan and the interactive entities, and nothing that is only drawn.
 */
import type { PlanetLake } from '../terrain/planetProvider';
import { REFERENCE_UNITS_PER_METER, worldUnitsPerMeter } from '../ecs/worldUnits';
import { worldgenLimits } from '../worldgenLimits';
import type { App, Plugin } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { defineResource } from '../ecs/resource';
import {
    defineComponent, getComponent, MeshRenderer, RuntimeOnly, SceneOwner, Transform,
    type ComponentDef, type MeshRendererData,
} from '../ecs/component';
import { parentEntity } from '../ecs/hierarchy';
import type { World } from '../ecs/world';
import { Assets } from '../asset/AssetPlugin';
import { AssetScope, ownedAssetLease, type AssetLease } from '../asset/AssetLease';
import type { MeshData } from '../asset/meshFormat';
import { log } from '../util/logger';
import type { Entity, Vec3 } from '../types';
import { isGroundLoadingIn, Terrains, TerrainsRes } from '../terrain/terrainPlugin';
import { flattenModifier } from '../terrain/source';
import { buildPlantCards, buildInstancedMesh, type Plant } from '../foliage/builder';
import { ChunkWork, chunksOf, ProceduralChunksRes, streamingSourcesOf, type ChunkLayerStatus, type ChunkSource } from '../residency/chunks';
import { holdShaderWarmup } from '../render/shaderWarmup';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { dropWorldTranslation, placeWorldTranslation } from '../render/worldTranslation';
import { plantGrowthOf, prepareKinds, PlantLevelSource, type GrownCell, type ReadyKinds } from '../foliage/plantGrowth';
import { plantInteractionOf } from '../foliage/plantInteraction';
import { PlanetRegistryRes, type PlanetFacts, type PlanetPainter } from '../terrain/planetQuery';
import { faceOf } from '../terrain/sphere';
import { farRulesOf, makeFacePlan } from './facePlan';
import { makePlanePlan } from './planePlan';
import type { WaterQueryData } from '../water/waterQuery';
import { workerLane, type JobPool } from '../runtime/jobs';
import { firstSend, forgetSent, planPool } from '../runtime/planPool';
import type { GroundPageRequest, PlacementsRequest, PlanSpec, PlaneSpec } from './planWorker';
import type { PageImage } from '../terrain/pages';
import { FaceZones, faceHalf, planetFaces, type PlanetFace, GROUND_STEP } from './planetSurface';
import { expandPlants, type PlantSet } from './plants';
import { WorldPlan, type Placement } from './plan';
import { worldRules, worldRulesRevision, type PlacementLayer, type RecipeMember, type WorldRules } from './rules';
import { Zones, type ZoneDef } from './zones';
import { PlacementDiffs } from './diffs';
import { isRulesFile } from './rulesAsset';
import { lodCullSizeWithin, lodSizeAtDistance, lodSphereRadius } from '../render/lodDistance';
import { enableSceneOrigins, sceneOriginOf } from '../scene/sceneOrigins';
import { q } from '../math/quat';

/** The fields of the `WorldGen` component. @experimental */
export interface WorldGenData {
    /** The rules the world is laid out by, as the game registered them, and the version of them the world was made with. */
    rules: string;
    version: number;
    /** The world (a planet, a level) as the game names it, and its seed. */
    world: string;
    seed: number;
    /** Whether the biomes paint the terrain. */
    paintGround: boolean;
    /** {@link WorldSurface}: a plane (a Terrain of x and z), or a planet (the entity is also a `Planet`, and the world is laid out over its six faces). */
    surface: number;
    /** The height of the sea above a planet's radius: a point lower than this is under water. */
    seaLevel: number;
    /**
     * How far apart the ground is read for a world on a planet, in its units (default 1.5). A world of large things seen from far reads it further apart:
     * what it costs to lay a square out falls with the square of this.
     */
    groundStep: number;
}

/** What a world is laid out on. */
export const WorldSurface = { Plane: 0, Planet: 1 } as const;

/**
 * A generated world: the rules it is laid out by. Presence is the opt-in; placements use the ground's world axes.
 *
 * @experimental
 */
export const WorldGen: ComponentDef<WorldGenData> = defineComponent<WorldGenData>('WorldGen', {
    rules: '', version: 1, world: '', seed: 1, paintGround: true, surface: WorldSurface.Plane, seaLevel: 0, groundStep: GROUND_STEP * REFERENCE_UNITS_PER_METER,
}, {
    // As the Planet's: world lengths, written at the reference 100 units a metre.
    worldUnitFields: ['seaLevel', 'groundStep'],
    discoverAssets({ rules }) {
        return typeof rules === 'string' && isRulesFile(rules) ? [{ type: 'world-rules', path: rules }] : [];
    },
    fields: {
        rules: { tooltip: 'The rules the world is laid out by: a .esworld file, or the id of rules the game registered with registerWorldRules.' },
        version: { min: 1, step: 1, tooltip: 'The version of the rules the world was made with. A version the rules no longer have fails the world rather than laying out another one.' },
        world: { tooltip: 'The world (a planet, a level) as the game names it.' },
        seed: { step: 1, tooltip: 'Another seed lays out another world by the same rules.' },
        paintGround: { tooltip: 'Whether the biomes paint the terrain.' },
        surface: { enum: [{ label: 'Plane', value: WorldSurface.Plane }, { label: 'Planet', value: WorldSurface.Planet }], tooltip: 'Plane: laid out over a Terrain. Planet: this entity is also a Planet, and the world is laid out over its six faces.' },
        seaLevel: { shownWhen: { field: 'surface', values: [WorldSurface.Planet] }, tooltip: 'The height of the sea above the planet\'s radius: ground lower than this is under water.' },
        groundStep: { min: 0.1, shownWhen: { field: 'surface', values: [WorldSurface.Planet] }, tooltip: 'How far apart the ground is read under what is placed, in world units. Larger is quicker to lay out and follows the ground less closely: several metres for trees seen from the air, a metre and a half for a world walked on foot.' },
    },
});

/** How a `WorldZone` is shaped. */
export const ZoneShapeKind = { Circle: 0, Box: 1 } as const;

/** The fields of the `WorldZone` component. @experimental */
export interface WorldZoneData {
    /** What the zone is for (home, road, landing, building, resource, view): the game's own words. */
    kind: string;
    shape: number;
    radius: number;
    sizeX: number;
    sizeZ: number;
    /** Over how many world units past its outline it fades out. */
    falloff: number;
    priority: number;
    /** The tags of what it keeps out, separated by commas; `*` keeps out everything. */
    excludes: string;
    /** A biome it holds over its area; empty holds none. */
    biome: string;
    /** Whether it levels the terrain under it to the ground's height at its centre. */
    flatten: boolean;
}

/**
 * An area of a generated world planned by hand: kept clear, held to a biome, or both. It follows its entity's position and its turn
 * about the vertical.
 *
 * @experimental
 */
export const WorldZone: ComponentDef<WorldZoneData> = defineComponent<WorldZoneData>('WorldZone', {
    kind: 'reserve', shape: ZoneShapeKind.Circle, radius: 10, sizeX: 20, sizeZ: 20, falloff: 4, priority: 0, excludes: '*', biome: '', flatten: false,
}, {
    fields: {
        kind: { tooltip: 'What the zone is for (home, road, landing, building, resource, view): the game\'s own words.' },
        shape: { enum: [{ label: 'Circle', value: ZoneShapeKind.Circle }, { label: 'Box', value: ZoneShapeKind.Box }] },
        radius: { min: 0, shownWhen: { field: 'shape', values: [ZoneShapeKind.Circle] }, tooltip: 'The circle\'s radius, in world units.' },
        sizeX: { min: 0, shownWhen: { field: 'shape', values: [ZoneShapeKind.Box] }, tooltip: 'The box\'s size along its own x.' },
        sizeZ: { min: 0, shownWhen: { field: 'shape', values: [ZoneShapeKind.Box] }, tooltip: 'The box\'s size along its own z.' },
        falloff: { min: 0, tooltip: 'Over how many world units past the outline the zone fades out: what it keeps out thins there.' },
        priority: { step: 1, tooltip: 'Where zones overlap, the higher priority holds the biome.' },
        excludes: { tooltip: 'The tags of what the zone keeps out, separated by commas (a layer, a recipe, its tags, decor, interactive); * keeps out everything; empty keeps nothing out.' },
        biome: { tooltip: 'A biome the zone holds over its area; empty holds none.' },
        flatten: { tooltip: 'Level the terrain under the zone to the ground\'s height at its centre, blending back over its falloff: a plot to build on.' },
    },
});

/** The fields of the `PlacedObject` component. @experimental */
export interface PlacedObjectData {
    /** The placement's id: what a save records when the game changes it. */
    id: string;
    /** What the game interacts with it as. */
    kind: string;
}

/**
 * Marks an entity a generated world placed for the game to interact with. Written by the engine; a scene does not author it.
 *
 * @experimental
 */
export const PlacedObject: ComponentDef<PlacedObjectData> = defineComponent<PlacedObjectData>('PlacedObject', { id: '', kind: '' });

/** Where a WorldGen stands: being made, ready, or failed (with why); and each of its layers' chunks. */
export interface WorldGenStatus {
    state: 'loading' | 'ready' | 'failed';
    reason?: string;
    layers: Record<string, ChunkLayerStatus>;
}

interface BuiltWorld {
    /** Registered chunk layers survive a rule change until a new plan takes over. */
    layerIds: Set<string>;
    publishedLayers: boolean;
    assets: AssetLease<AssetScope>;
    retired: boolean;
    meshData: Map<number, MeshData | null | Promise<MeshData | null>>;
    signature: string;
    planId: number;
    inputs: Set<string>;
    data: WorldGenData;
    rules: WorldRules | null;
    plan: WorldPlan | null;
    /** The same plan with the sparser spacing the layers that have a `farSpacing` are planned at for their far versions; null when none has one. */
    farPlan: WorldPlan | null;
    failure: string | null;
    /** The terrain's and the water's revisions the plan was read from. */
    ground: string;
    /** The plane's fallback height while it has no terrain. */
    flatY: number;
    /** Subscriptions and terrain effects owned by this generation, not by its retained chunks. */
    listeners: (() => void)[];
    levelled: Set<string>;
    paint: Terrains['paint_'];
    /** The maker of the ground's pages this world handed its terrain, and the plan it was made for. */
    pager?: Terrains['pager_'];
    pagerKey?: string;
    /** Zones that level their ground and wait for it to be known. */
    levelling: Set<string>;
    /** The rules' plants as kinds, and their parts once the assets are in hand (null while they are being loaded, or when the rules have no plants). */
    plants: PlantSet | null;
    plantsReady: ReadyKinds | null;
    /** A planet's six faces, each laid out as a plane (null for a world on a plane). */
    faces: FaceUnit[] | null;
    planetGroundGeneration?: number;
    planetPaint?: PlanetPainter;
    /** A world on a planet whose plan waits for the planet to say what it is (its ground and layers), which it does a frame after it is made. */
    waitingForPlanet: boolean;
    /** The planet's lakes the faces were planned with. */
    planetLakes?: readonly PlanetLake[];
}

/** One face of a planet's world: its plane, its plan (and the sparser one for far versions) and the zones over it. */
interface FaceUnit { face: PlanetFace; plan: WorldPlan; farPlan: WorldPlan | null; zones: FaceZones }

/** One piece of a world laid out and published in chunks: the whole of a plane, or a face of a planet. */
interface Unit {
    flatY?: number;
    /** Names its layers' chunks: empty for a plane, `f0` to `f5` for a face. */
    key: string;
    /** What lays this unit out off the main thread, when something can: asked for the square of a layer, it answers with what is placed there. */
    away?: (layer: string, far: boolean, x0: number, z0: number, x1: number, z1: number) => Promise<Placement[]> | null;
    plan: WorldPlan;
    farPlan: WorldPlan | null;
    face: PlanetFace | null;
    /** The area in the unit's plane its chunks are counted over, or null for no end. */
    bounds: [number, number, number, number] | null;
    /** Whether the ground at a point of the plane is known (a chunk waits for the corners of its square). */
    known(x: number, z: number): boolean;
    /** Whether any terrain being prepared reaches the square, even if its corners sit outside the terrain. */
    loadingIn?: (area: readonly [number, number, number, number]) => boolean;
}

/** A chunk of a layer: what it places (its decoration merged by mesh, its interactive placements), and what it put in the world. */
interface PlacedChunk {
    assets?: AssetLease<AssetScope>;
    /** A kind of decoration: its near mesh and, when it has one, its far cards; drawn near out to `lodDistance`, out to `drawDistance`. */
    decor: { mesh: number; material: number; data: MeshData; far: MeshData | null; origin: [number, number, number]; lodDistance: number; drawDistance: number }[];
    objects: Placement[];
    /** The plants of the rules' `plants` in it, by kind, standing relative to `at` (the chunk's centre), and what grew them once published. */
    planted: Map<number, Plant[]> | null;
    at: [number, number, number];
    /**
     * Where the planet stood when the chunk was worked out, for one on a planet: its places are the world's as it stood then, and a planet that is
     * moved (a game that keeps the eye at the origin and moves the world past it) is somewhere else by the time the chunk is put in the world.
     */
    about: [number, number, number] | null;
    flatY?: number;
    /** The chunk's side. */
    side: number;
    nearDrawLimit: number;
    grown: GrownCell | null;
    /** Made for the far layer: only the far versions of its plants, which are shown from past what their kinds draw as themselves. */
    far: boolean;
    /** How many times thinner than the layer's own spacing the plants were planned (its `farSpacing` squared): the far version does not thin them again. */
    thinnedBy: number;
    entities: Entity[];
    meshes: number[];
}

/** The water, as worldgen asks it (the water module is optional: read by name, not imported). */
interface WaterQuery { depthAt(x: number, z: number, y: number): number | null; shoreAt?(x: number, z: number): number | null; queryData?(): WaterQueryData | null; readonly empty?: boolean; revision_: number; baking: boolean }

type PlacementFrameKind = 'planet' | 'flat' | 'terrain';

function placementFrameKind(chunk: PlacedChunk): PlacementFrameKind {
    if (chunk.about) return 'planet';
    return chunk.flatY === undefined ? 'terrain' : 'flat';
}

interface PlacementFrame {
    kind: PlacementFrameKind;
    chunks: Set<PlacedChunk>;
    /** A planar plan names fixed world positions; a planet plan names positions relative to its centre. */
    origin: Vec3 | null;
    root?: Entity;
}

interface PlacementFrames {
    position: Vec3;
    surfaces: Map<PlacementFrameKind, PlacementFrame>;
}

function inheritsRotationOrScale(world: World, entity: Entity): boolean {
    for (let current: Entity | undefined = entity; current !== undefined; current = parentEntity(world, current)) {
        const transform = world.tryGet(current, Transform);
        if (!transform) continue;
        const { rotation, scale } = transform;
        if (rotation.x !== 0 || rotation.y !== 0 || rotation.z !== 0 ||
            scale.x !== 1 || scale.y !== 1 || scale.z !== 1) return true;
    }
    return false;
}

function waterOf(app: App): WaterQuery | null {
    const w = (app as unknown as { getResourceByName?: (name: string) => unknown }).getResourceByName?.('Waters') as Partial<WaterQuery> | undefined;
    return w && typeof w.depthAt === 'function' ? w as WaterQuery : null;
}

const layerIdOf = (entity: Entity, layer: string, key = ''): string => `worldgen:${entity}:${key ? `${key}:` : ''}${layer}`;
function zoneIdOf(app: App, entity: Entity): string {
    const origin = sceneOriginOf(app, entity);
    const scene = app.world.tryGet(entity, SceneOwner)?.scene;
    return origin !== undefined && scene !== undefined
        ? `zone:scene:${JSON.stringify([scene, origin])}`
        : `zone:${entity}`;
}
const FACE_KEYS = ['f0', 'f1', 'f2', 'f3', 'f4', 'f5'] as const;

/** Run-time access to the generated worlds. */
export class WorldGens {
    /** @internal */ readonly built_ = new Map<Entity, BuiltWorld>();
    /** @internal */ app_: App | null = null;
    private readonly zones_ = new Map<string, Zones>();
    private readonly diffs_ = new Map<string, PlacementDiffs>();
    /** @internal Authored projections belong to a named world, shared by all of its generators. */
    readonly authored_ = new Map<string, Set<string>>();
    /** @internal A flatten modifier remains until its last live plan lets it go. */
    readonly levelled_ = new Map<string, { signature: string; owners: Set<BuiltWorld> }>();
    /** @internal The interactive entity of each placement id published now. */
    readonly objects_ = new Map<string, Entity>();

    /** The zones of a world (by its name), which a game adds to as it plans and builds. Shared by every WorldGen of that world. */
    zones(world = this.first_()?.data.world ?? ''): Zones {
        let z = this.zones_.get(world);
        if (!z) { z = new Zones(); this.zones_.set(world, z); }
        return z;
    }

    /** The changes made to a world (by its name), which a save stores and reads back. */
    diffs(world = this.first_()?.data.world ?? ''): PlacementDiffs {
        let d = this.diffs_.get(world);
        if (!d) { d = new PlacementDiffs(); this.diffs_.set(world, d); }
        return d;
    }

    /** A WorldGen's plan, or the first one's: what stands where, asked of anywhere, loaded or not. Null until it is made or if it failed. */
    plan(entity?: Entity): WorldPlan | null {
        return (entity !== undefined ? this.built_.get(entity) : this.first_())?.plan ?? null;
    }

    /** The interactive entity standing for placement `id`, or null where its chunk is not published or the placement is removed. */
    objectOf(id: string): Entity | null {
        return this.objects_.get(id) ?? null;
    }

    status(entity: Entity): WorldGenStatus | null {
        const built = this.built_.get(entity);
        if (!built) return null;
        const layers: Record<string, ChunkLayerStatus> = {};
        const chunks = this.app_?.hasResource(ProceduralChunksRes) ? this.app_.getResource(ProceduralChunksRes) : null;
        for (const l of built.rules?.layers ?? []) {
            // A planet's layer is one of chunks on each of its six faces: counted together.
            for (const key of built.faces ? FACE_KEYS : ['']) {
                const s = chunks?.status(layerIdOf(entity, l.id, key));
                if (!s) continue;
                const had = layers[l.id];
                layers[l.id] = had
                    ? { ready: had.ready + s.ready, stale: had.stale + s.stale, pending: had.pending + s.pending, making: had.making + s.making, failed: had.failed + s.failed, reason: had.reason ?? s.reason }
                    : s;
            }
        }
        if (built.failure) return { state: 'failed', reason: built.failure, layers };
        return { state: built.plan ? 'ready' : 'loading', layers };
    }

    private first_(): BuiltWorld | undefined {
        return this.built_.values().next().value;
    }
}

/** The resource the plugin installs. @experimental */
/**
 * How many chunks at most span a layer's draw distance. A chunk is a set of draws the renderer looks at one by one each frame, whether or
 * not it is in view, so a layer drawn a kilometre out in chunks of eighty metres was hundreds of sets a frame for a handful of plants each.
 */
export const CHUNKS_PER_REACH = 6;

/**
 * The side of a layer's chunks: its `chunkSize`, or a sixth of its draw distance where that is larger. Only how placements are grouped to
 * stream and draw changes with it, never where they stand. @experimental
 */
export function layerChunkSize(layer: Pick<PlacementLayer, 'chunkSize' | 'drawDistance'>): number {
    return Math.max(layer.chunkSize ?? 64, Math.ceil(layer.drawDistance / CHUNKS_PER_REACH));
}

export const WorldGenRes = defineResource<WorldGens>(new WorldGens(), 'WorldGens');

/**
 * Runs an asset load again when it fails, a few times and a little later each time. Reading a project's files is slowest while the project is still being
 * opened (the asset database is scanned and cooked against it), and a load that waited out its timeout then is not a world that cannot be shown.
 */
async function retried<T>(load: () => Promise<T>, attempts = 5): Promise<T> {
    for (let n = 1; ; n++) {
        try { return await load(); } catch (error) {
            if (n >= attempts) throw error;
            log.warn('worldgen', `loading the world's assets failed (${error instanceof Error ? error.message : String(error)}); trying again`);
            await new Promise<void>((resolve) => setTimeout(resolve, 2000 * n));
        }
    }
}

// The worker pool is shared across worlds and apps, so plan keys must be unique across both.
let nextPlanId = 0;

export class WorldGenPlugin implements Plugin {
    name = 'worldgen';

    /** Stops listening for changes to rules and their assets. */
    private watching_: (() => void) | null = null;
    private releaseWarmup_: (() => void) | null = null;
    private offDespawn_: (() => void) | null = null;
    private readonly frames_ = new Map<Entity, PlacementFrames>();

    build(app: App): void {
        enableSceneOrigins(app);
        const gens = new WorldGens();
        gens.app_ = app;
        app.insertResource(WorldGenRes, gens);
        this.offDespawn_ = app.world.onDespawn(entity => {
            for (const frame of this.frames_.get(entity)?.surfaces.values() ?? []) dropWorldTranslation(app.world, frame.root);
        });
        const syncFrames = () => {
            const { world } = app;
            if (this.frames_.size) world.ensureTransformsComposed();
            for (const [entity, frames] of this.frames_) {
                const transform = world.valid(entity) && world.has(entity, WorldGen) ? world.tryGet(entity, Transform) : null;
                if (transform) {
                    frames.position = renderWorldPosition(world, entity, transform);
                    for (const frame of frames.surfaces.values()) this.syncFrame(world, entity, frame, frames.position);
                } else {
                    for (const frame of frames.surfaces.values()) {
                        if (frame.root !== undefined) world.setEntitySelfActive(frame.root, false);
                    }
                }
            }
        };
        app.addSystemToSchedule(Schedule.FixedPreUpdate, defineSystem([], syncFrames, { name: 'WorldGenPhysicsFrames' }));
        app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([], syncFrames, { name: 'WorldGenPlacementFrames', runWhenPaused: true }));
        this.releaseWarmup_ = holdShaderWarmup(app, () => {
            for (const built of gens.built_.values()) {
                if (!built.failure && (!built.plan || (built.plants && !built.plantsReady))) return true;
            }
            return false;
        });
        app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
            this.sweep(app, gens);
            const planets = app.hasResource(PlanetRegistryRes) ? app.getResource(PlanetRegistryRes) : null;
            for (const entity of app.world.getEntitiesWithComponents([WorldGen, Transform])) {
                const data = app.world.get(entity, WorldGen) as WorldGenData;
                const signature = `${JSON.stringify(data)}#${worldRulesRevision()}`;
                let built = gens.built_.get(entity);
                const planet = data.surface === WorldSurface.Planet ? planets?.planets.get(entity) : undefined;
                if (!built || built.signature !== signature
                    || (built.faces && planet?.groundGeneration !== undefined && built.planetGroundGeneration !== planet.groundGeneration)
                    // A planet taken down (to be built again, its ground's source arrived) takes its world with it: the world waits for it again
                    // rather than making chunks on a planet that is not there.
                    || (built.faces && data.surface === WorldSurface.Planet && !planet)
                    // Its lakes arrived (or changed): what stands in them is laid out again.
                    || (built.faces && planet && built.planetLakes !== planet.lakes)) {
                    built = this.make(app, gens, entity, data, built);
                    gens.built_.set(entity, built);
                }
                if (built.waitingForPlanet && built.rules && planet) {
                    built.waitingForPlanet = false;
                    this.plan(app, gens, entity, built, built.rules);
                }
            }
            this.syncZones(app, gens);
            for (const [entity, built] of gens.built_) this.publish(app, gens, entity, built);
        }, { name: 'WorldGenSystem' }));
    }

    cleanup(app?: App): void {
        this.offDespawn_?.();
        this.offDespawn_ = null;
        this.releaseWarmup_?.();
        this.releaseWarmup_ = null;
        this.watching_?.();
        this.watching_ = null;
        if (!app?.hasResource(WorldGenRes)) return;
        const gens = app.getResource(WorldGenRes);
        for (const entity of [...gens.built_.keys()]) this.drop(app, gens, entity);
        this.syncZones(app, gens);
    }

    /** A WorldGen's rules and plan, or why it has none. */
    private make(app: App, gens: WorldGens, entity: Entity, data: WorldGenData, had: BuiltWorld | undefined): BuiltWorld {
        if (had) this.retire(app, gens, entity, had);
        const meshData: BuiltWorld['meshData'] = new Map();
        const assets = ownedAssetLease(`worldgen:${entity}`, (had?.assets.generation ?? 0) + 1, new AssetScope(), scope => {
            try { scope.releaseAll(); } finally { meshData.clear(); }
        });
        const built: BuiltWorld = { assets, retired: false, meshData, layerIds: had?.layerIds ?? new Set(), publishedLayers: false,
            signature: `${JSON.stringify(data)}#${worldRulesRevision()}`,
            planId: ++nextPlanId, inputs: new Set(), data: { ...data }, rules: null, plan: null, farPlan: null, failure: null,
            ground: '', flatY: 0, listeners: [], levelled: new Set(), paint: null, levelling: new Set(), plants: null, plantsReady: null, faces: null, waitingForPlanet: false };
        // Rules in a project file are read first, then made like rules registered by code.
        if (isRulesFile(data.rules)) {
            if (!app.hasResource(Assets)) {
                built.failure = `the world rules file ${data.rules} cannot be read without an asset system: register its rules in code instead`;
                log.error('worldgen', built.failure);
                return built;
            }
            const assets = app.getResource(Assets);
            built.inputs.add(data.rules);
            this.watchInputs(app, gens);
            void assets.acquireTyped<WorldRules>('world-rules', data.rules).then((receipt) => {
                if (built.retired || gens.built_.get(entity) !== built) { receipt.release(); return; }
                built.assets.value.add(receipt);
                this.adopt(app, gens, entity, built, receipt.value);
            }, (e: unknown) => {
                if (gens.built_.get(entity) !== built) return;
                built.failure = `the world rules file ${data.rules} could not be read: ${e instanceof Error ? e.message : String(e)}`;
                log.error('worldgen', built.failure);
            });
            return built;
        }
        const rules = worldRules(data.rules);
        if (!rules) {
            built.failure = `no world rules ${data.rules || '(none named)'} are registered`;
            log.error('worldgen', `the world ${data.world} cannot be laid out: ${built.failure}`);
            return built;
        }
        this.adopt(app, gens, entity, built, rules);
        return built;
    }

    private watchInputs(app: App, gens: WorldGens): void {
        if (this.watching_) return;
        const assets = app.getResource(Assets);
        const changed = (path: string) => {
            for (const built of gens.built_.values()) {
                for (const ref of built.inputs) {
                    if (assets.sourceIdentity(ref) !== path) continue;
                    built.signature = '';
                    break;
                }
            }
        };
        const stopSources = assets.onSourceChanged(changed);
        // A material can be rebuilt by a texture change while its own source stays the same.
        const stopAssets = assets.onInvalidate(({ ref }) => changed(assets.sourceIdentity(ref)));
        this.watching_ = () => { stopSources(); stopAssets(); };
    }

    /** Takes a WorldGen's rules, once they are known: checks the version, and makes the plan (loading what the recipes name first). */
    private adopt(app: App, gens: WorldGens, entity: Entity, built: BuiltWorld, rules: WorldRules): void {
        const data = built.data;
        if (!rules.versions.includes(data.version)) built.failure = `the world rules ${rules.id} have no version ${data.version} (they have ${rules.versions.join(', ')})`;
        else built.rules = rules;
        if (built.failure) {
            log.error('worldgen', `the world ${data.world} cannot be laid out: ${built.failure}`);
            return;
        }
        // The plants the recipes name: as kinds, and their parts read once there is a renderer to grow them with. A chunk waits for them.
        if (rules.plants && Object.keys(rules.plants).length > 0 && app.hasResource(Assets)) {
            const set = expandPlants(rules.plants);
            built.plants = set;
            for (const plant of Object.values(rules.plants)) {
                for (const part of [...plant.parts, ...plant.far]) {
                    for (const ref of [part.mesh, part.lod1Mesh, part.lod2Mesh, part.material, part.texture]) {
                        if (ref) built.inputs.add(ref);
                    }
                }
            }
            if (built.inputs.size) this.watchInputs(app, gens);
            void retried(() => prepareKinds(app.getResource(Assets), set.kinds, app.hasResource(PlantLevelSource) ? app.getResource(PlantLevelSource).make : null)).then((ready) => {
                if (built.retired || gens.built_.get(entity) !== built) { ready.lease.release(); return; }
                built.assets.value.add(ready.lease);
                built.plantsReady = ready;
            }, (e: unknown) => {
                if (built.retired) return;
                built.failure = `the plants' assets could not be loaded: ${e instanceof Error ? e.message : String(e)}`;
                log.error('worldgen', built.failure);
            });
        }
        // Recipes name their meshes and materials by path: with a renderer they are loaded first, and the plan is made with them.
        const refs = assetRefsOf(rules);
        if (refs.length > 0 && app.hasResource(Assets)) {
            for (const { ref } of refs) built.inputs.add(ref);
            this.watchInputs(app, gens);
            void retried(() => this.resolve(app, rules, refs)).then((resolved) => {
                if (built.retired || gens.built_.get(entity) !== built) { resolved.scope.releaseAll(); return; }
                built.assets.value.absorb(resolved.scope);
                built.rules = resolved.rules;
                this.plan(app, gens, entity, built, resolved.rules);
            }, (e: unknown) => {
                if (built.retired) return;
                built.failure = `the recipes' assets could not be loaded: ${e instanceof Error ? e.message : String(e)}`;
                log.error('worldgen', built.failure);
            });
            return;
        }
        this.plan(app, gens, entity, built, rules);
    }

    /** Loads the meshes and materials `refs` name, and gives back the rules with each path replaced by its handle. */
    private async resolve(app: App, rules: WorldRules, refs: { kind: 'mesh' | 'material'; ref: string }[]): Promise<{ rules: WorldRules; scope: AssetScope }> {
        const assets = app.getResource(Assets);
        const scope = new AssetScope();
        const handles = new Map<string, number>();
        const results = await Promise.allSettled(refs.map(async ({ kind, ref }) => {
            const receipt = scope.add(await assets.acquireTyped<{ handle: number }>(kind, ref));
            handles.set(`${kind}:${ref}`, receipt.value.handle);
        }));
        const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failed) { scope.releaseAll(); throw failed.reason; }
        const member = (m: RecipeMember): RecipeMember => ({
            ...m,
            mesh: typeof m.mesh === 'string' ? handles.get(`mesh:${m.mesh}`) ?? 0 : m.mesh,
            material: typeof m.material === 'string' ? handles.get(`material:${m.material}`) ?? 0 : m.material,
        });
        return { scope, rules: { ...rules, recipes: rules.recipes.map((r) => ({ ...r, anchor: member(r.anchor), members: r.members?.map(member) })) } };
    }

    /** Makes a WorldGen's plan from its rules, and what keeps it current. */
    private plan(app: App, gens: WorldGens, entity: Entity, built: BuiltWorld, rules: WorldRules): void {
        const data = built.data;
        if (data.surface === WorldSurface.Planet) {
            this.planPlanet(app, entity, built, rules);
            if (built.faces) this.watchPlacements(app, gens, entity, built);
            return;
        }
        const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
        const zones = gens.zones(data.world);
        const made = makePlanePlan({
            rules, farRules: farRulesOf(rules), seed: data.seed, world: data.world, zones,
            // A terrain can finish loading after the plan was created. Read its current
            // availability rather than capturing a flat fallback for the plan's lifetime.
            ground: {
                sampleAt: (x, z) => terrains?.sampleAt(x, z)
                    ?? (terrains?.hasActiveTerrain ? null : { height: built.flatY, normal: [0, 1, 0] }),
                paintAt: (x, z) => terrains?.paintAt(x, z) ?? null,
            },
            flatY: built.flatY,
            water: { depthAt: (x, z, y) => waterOf(app)?.depthAt(x, z, y) ?? null, shoreAt: (x, z) => waterOf(app)?.shoreAt?.(x, z) ?? null },
            layers: terrains ? terrains.layerNames() : [],
        });
        built.plan = made.plan;
        const plan = built.plan;
        built.farPlan = made.farPlan;
        // A zone that changes, or a placement a player changes, makes again only the chunks it reaches.
        built.listeners.push(zones.subscribe((bounds, zone) => {
            plan.invalidate();
            built.farPlan?.invalidate();
            const chunks = chunksOf(app);
            for (const l of rules.layers) {
                // A group kept out lets a neighbour it had beaten stand, which may beat its own: a few cells round are made again.
                const reach = l.spacing * 3;
                chunks.invalidate(layerIdOf(entity, l.id), bounds[0] - reach, bounds[1] - reach, bounds[2] + reach, bounds[3] + reach);
            }
            // A zone that holds a biome or sets a field changes the ground's paint under it.
            if (terrains && data.paintGround && (zone.biome || zone.fields)) terrains.repaint();
            // One that levels its ground lays a modifier on the terrain, and takes it off when it goes or stops levelling.
            if (terrains) {
                const now = zones.get(zone.id);
                if (now?.flatten !== undefined) this.level(terrains, gens, built, now);
                else this.unlevel(terrains, gens, built, zone.id);
            }
        }));
        this.watchPlacements(app, gens, entity, built);
        if (terrains && data.paintGround) {
            built.paint = this.painter(plan);
            terrains.setPaint(built.paint);
        }
        // Zones that were there before the plan was made level their ground now.
        if (terrains) for (const zone of zones.all()) if (zone.flatten !== undefined) this.level(terrains, gens, built, zone);
    }

    /**
     * Makes a planet's plans: one for each face of the cube, each on the face's plane. The plan of a face is the same plan as a plane's, read from the
     * planet's ground by direction and from noise in three dimensions, so a field wanders over an edge between two faces without a seam; a direction is
     * planned by the face it falls on, and the faces' plans paint the planet's ground by the same biomes that place what stands on it.
     */
    private planPlanet(app: App, entity: Entity, built: BuiltWorld, rules: WorldRules): void {
        const data = built.data;
        if (!app.hasResource(PlanetRegistryRes)) { built.failure = 'a world on a planet needs the Planet plugin'; log.error('worldgen', built.failure); return; }
        const registry = app.getResource(PlanetRegistryRes);
        const facts = (): PlanetFacts | null => registry.planets.get(entity) ?? null;
        const ground = facts();
        if (!ground) { built.waitingForPlanet = true; return; }
        built.planetGroundGeneration = ground.groundGeneration;
        built.planetLakes = ground.lakes;
        const farRules = farRulesOf(rules);
        built.faces = planetFaces(facts, Math.max(data.groundStep || GROUND_STEP * worldUnitsPerMeter(), 0.1)).map((face) => {
            const zones = new FaceZones(face);
            const { plan, farPlan } = makeFacePlan(face, {
                rules, farRules, seed: data.seed, world: data.world, seaLevel: data.seaLevel, lakes: ground.lakes, radius: ground.radius,
                layers: ground.layers, fieldNames: ground.fieldNames, zones: zones.zones,
            });
            // A zone that changes makes again only the chunks of this face it reaches, and paints the ground under it again.
            zones.zones.onChange = (bounds, zone) => {
                plan.invalidate();
                farPlan?.invalidate();
                const chunks = chunksOf(app);
                for (const l of rules.layers) {
                    const reach = l.spacing * 3;
                    chunks.invalidate(layerIdOf(entity, l.id, FACE_KEYS[face.face]), bounds[0] - reach, bounds[1] - reach, bounds[2] + reach, bounds[3] + reach);
                }
                if ((zone.biome || zone.fields) && built.planetPaint && registry.paintOf(entity) === built.planetPaint) {
                    registry.setPaint(entity, built.planetPaint, registry.remotePaintOf(entity));
                }
            };
            return { face, plan, farPlan, zones };
        });
        built.plan = built.faces[2]!.plan;
        const faces = built.faces;
        const plugin = this;
        // The ground is painted where the direction falls: by the plan of the face it is on. A worker paints it the same way from the same plans.
        if (data.paintGround) {
            const remote = facts()?.worker ? { get keys() { return faces.map((u) => plugin.planKey(built, u)); }, spec: (face: number) => plugin.planSpec(built, faces[face]!, facts()!) } : null;
            built.planetPaint = (dx, dy, dz, base, apart) => {
                const unit = faces[faceOf(dx, dy, dz).face]!;
                const at = unit.face.planeOf(dx, dy, dz);
                return at ? unit.face.spaced(apart ?? 0, () => unit.plan.paint(at.x, at.z, base)) : base;
            };
            registry.setPaint(entity, built.planetPaint, remote);
        }
    }

    /** Levels a zone's ground, or (the ground under its centre not known yet) keeps it to level once it is. */
    private level(terrains: Terrains, gens: WorldGens, built: BuiltWorld, zone: ZoneDef): void {
        const height = zone.flatten === 'ground' ? terrains.heightBeneathAt(zone.shape.x, zone.shape.z)
            : zone.flatten === 'at' ? zone.shape.y ?? terrains.heightBeneathAt(zone.shape.x, zone.shape.z) : zone.flatten;
        if (height === null || height === undefined) { built.levelling.add(zone.id); return; }
        const signature = JSON.stringify([zone.shape, zone.falloff, height]);
        let held = gens.levelled_.get(zone.id);
        if (!held) { held = { signature: '', owners: new Set() }; gens.levelled_.set(zone.id, held); }
        held.owners.add(built);
        built.levelled.add(zone.id);
        if (held.signature !== signature) {
            terrains.setModifier(flattenModifier(`zone:${zone.id}`, zone.shape, height, zone.falloff));
            held.signature = signature;
        }
        built.levelling.delete(zone.id);
    }

    private unlevel(terrains: Terrains | null, gens: WorldGens, built: BuiltWorld, id: string): void {
        built.levelling.delete(id);
        built.levelled.delete(id);
        const held = gens.levelled_.get(id);
        if (!held) return;
        held.owners.delete(built);
        if (held.owners.size === 0) {
            terrains?.deleteModifier(`zone:${id}`);
            gens.levelled_.delete(id);
        }
    }

    /** The ground's paint by a plan's biomes. */
    private painter(plan: WorldPlan) {
        return (x: number, z: number, _h: number, _ny: number, w: readonly number[]) => plan.paint(x, z, w);
    }

    /** Both near meshes and distant cards are owned by the group anchor's chunk in the plan's coordinates. */
    private watchPlacements(app: App, gens: WorldGens, entity: Entity, built: BuiltWorld): void {
        built.listeners.push(gens.diffs(built.data.world).subscribe(id => {
            let key = '';
            let unit: BuiltWorld | FaceUnit = built;
            if (built.faces) {
                const face = /^f([0-5]):/.exec(id);
                if (!face) return;
                const index = Number(face[1]);
                key = FACE_KEYS[index]!;
                unit = built.faces[index]!;
                id = id.slice(face[0].length);
            }
            if (!unit.plan) return;
            const chunks = chunksOf(app);
            const at = this.anchorOf(unit.plan, id);
            if (at) chunks.invalidate(layerIdOf(entity, at.layer, key), at.x, at.z, at.x, at.z);
            if (!built.plants || !at) return;
            const layer = built.rules?.layers.find(l => l.id === at.layer);
            const far = unit.farPlan && (layer?.farSpacing ?? 1) > 1 ? this.anchorOf(unit.farPlan, id) : at;
            if (far) chunks.invalidate(layerIdOf(entity, far.layer + ':far', key), far.x, far.z, far.x, far.z);
        }));
    }

    /** Where the group of placement `id` is anchored, from the layer and grid cell its id names. */
    private anchorOf(plan: WorldPlan, id: string): { layer: string; x: number; z: number } | null {
        const m = /^(.+)@\d+:(-?\d+),(-?\d+)\//.exec(id);
        if (!m) return null;
        const li = plan.layerIndex(m[1]!);
        if (li < 0) return null;
        const g = plan.group(li, Number(m[2]), Number(m[3]));
        return typeof g === 'string' ? null : { layer: m[1]!, x: g.x, z: g.z };
    }

    /** Puts the authored `WorldZone`s into their world's zones. */
    private syncZones(app: App, gens: WorldGens): void {
        const worlds = new Map([...gens.built_.values()].map(built => [built.data.world, built]));
        for (const [name, authored] of gens.authored_) {
            if (worlds.has(name)) continue;
            for (const id of authored) gens.zones(name).delete(id);
            gens.authored_.delete(name);
        }
        const world = app.world;
        const entities = world.getEntitiesWithComponents([WorldZone, Transform]);
        if (entities.length > 0 && worlds.size > 0) world.ensureTransformsComposed();
        for (const [name, built] of worlds) this.syncWorldZones(app, gens, name, built, entities);
    }

    private syncWorldZones(app: App, gens: WorldGens, name: string, built: BuiltWorld, entities: readonly Entity[]): void {
        const zones = gens.zones(name);
        const world = app.world;
        const seen = new Set<string>();
        for (const e of entities) {
            const z = world.get(e, WorldZone);
            const t = world.get(e, Transform);
            const p = renderWorldPosition(world, e, t), q = t.worldRotation;
            const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
            // On a planet a zone stands at a place in the world (its height too), and a box carries where its own x axis points.
            const onPlanet = built.data.surface === WorldSurface.Planet;
            const facing: [number, number, number] = [1 - 2 * (q.y * q.y + q.z * q.z), 2 * (q.x * q.y + q.w * q.z), 2 * (q.x * q.z - q.w * q.y)];
            const def: ZoneDef = {
                id: zoneIdOf(app, e), kind: z.kind, falloff: z.falloff, priority: z.priority,
                shape: z.shape === ZoneShapeKind.Box
                    ? { type: 'rect', x: p.x, z: p.z, halfX: z.sizeX / 2, halfZ: z.sizeZ / 2, yaw: -yaw, ...(onPlanet ? { y: p.y, facing } : {}) }
                    : { type: 'circle', x: p.x, z: p.z, radius: z.radius, ...(onPlanet ? { y: p.y } : {}) },
                excludes: z.excludes.split(',').map((s) => s.trim()).filter(Boolean),
                ...(z.biome ? { biome: z.biome } : {}),
                ...(z.flatten ? { flatten: 'ground' as const } : {}),
            };
            zones.set(def);
            seen.add(def.id);
        }
        for (const id of gens.authored_.get(name) ?? []) if (!seen.has(id)) zones.delete(id);
        gens.authored_.set(name, seen);
    }

    /** Hands each of the rules' layers to the chunks, made from the plan: of the one plane, or of each face of a planet. */
    private publish(app: App, gens: WorldGens, entity: Entity, built: BuiltWorld): void {
        if (built.failure) { this.dropLayers(app, built.layerIds); return; }
        const plan = built.plan, rules = built.rules;
        if (!plan || !rules) return;
        const layerIds = built.publishedLayers ? built.layerIds : new Set<string>();
        const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
        const water = waterOf(app);
        if (built.faces) {
            const registry = app.getResource(PlanetRegistryRes);
            const facts = registry.planets.get(entity);
            if (!facts) return;
            // The world's zones, over each face: those whose centre falls on it, in its plane.
            const world = [...gens.zones(built.data.world).all()];
            for (const unit of built.faces) unit.zones.sync(world);
            const half = faceHalf(facts.radius);
            const pool = planPool();
            for (const unit of built.faces) {
                this.publishUnit(app, gens, entity, built, {
                    key: FACE_KEYS[unit.face.face]!, plan: unit.plan, farPlan: unit.farPlan, face: unit.face,
                    bounds: [-half, -half, half, half], known: (x, z) => unit.face.ground(x, z) !== null,
                    away: pool && facts.worker ? this.awayOf(pool, built, unit, facts) : undefined,
                }, `planet:${facts.radius}`, false, layerIds);
            }
            this.adoptLayers(app, built, layerIds);
            return;
        }
        const hasTerrain = terrains?.hasActiveTerrain ?? false;
        if (!hasTerrain) {
            const world = app.world;
            world.ensureTransformsComposed();
            built.flatY = renderWorldPosition(world, entity, world.get(entity, Transform)).y;
        }
        // The fallback plane's height also changes what both the main-thread and worker plans place.
        const ground = `${terrains?.revision_ ?? 0}:${water?.revision_ ?? 0}:${hasTerrain ? '' : built.flatY}`;
        if (ground !== built.ground) { plan.invalidate(); built.farPlan?.invalidate(); built.ground = ground; }
        const waitingForWater = !!water?.baking;
        if (terrains) {
            for (const id of [...built.levelling]) {
                const zone = gens.zones(built.data.world).get(id);
                if (zone?.flatten !== undefined) this.level(terrains, gens, built, zone); else this.unlevel(terrains, gens, built, id);
            }
        }
        // A world on a terrain of an area ends where the terrain does: its chunks are counted over that, and not over a radius of empty world.
        this.publishUnit(app, gens, entity, built, {
            key: '', plan, farPlan: built.farPlan, face: null, bounds: terrains?.areaBounds() ?? null,
            flatY: hasTerrain ? undefined : built.flatY,
            known: (x, z) => !terrains || terrains.groundKnownAt(x, z),
            loadingIn: terrains ? (area) => isGroundLoadingIn(app, area) : undefined,
            away: this.awayOnPlane(gens, built, terrains, water, waitingForWater || !!terrains?.loading),
        }, ground, waitingForWater, layerIds);
        this.adoptLayers(app, built, layerIds);
    }

    private adoptLayers(app: App, built: BuiltWorld, layerIds: Set<string>): void {
        if (built.publishedLayers) return;
        const chunks = app.getResource(ProceduralChunksRes);
        for (const id of built.layerIds) {
            if (!layerIds.has(id)) chunks.remove(id);
        }
        built.layerIds = layerIds;
        built.publishedLayers = true;
    }

    private dropLayers(app: App, layerIds: Set<string>): void {
        if (layerIds.size === 0) return;
        const chunks = app.getResource(ProceduralChunksRes);
        for (const id of layerIds) chunks.remove(id);
        layerIds.clear();
    }

    /**
     * What lays a plane's world out on workers, when the ground and the water can be handed to them as data (a terrain of a field or of noise, with nothing laid over it;
     * water that is baked): the chunks are spread over the workers, and a worker is sent the plan the first time it is asked a square of it. Null when they cannot, and
     * the world is laid out here.
     */
    private awayOnPlane(gens: WorldGens, built: BuiltWorld, terrains: Terrains | null, water: WaterQuery | null, waiting: boolean): Unit['away'] | undefined {
        const pool = planPool();
        // The ground's pages go where the plan is: a world that paints the ground has its biomes read on the workers, or here when they cannot have the plan.
        const mine = built.paint !== null && terrains?.paint_ === built.paint;
        const none = (): undefined => { if (mine && terrains && built.pager && terrains.pager_ === built.pager) terrains.setPager(null); built.pager = null; built.pagerKey = undefined; return undefined; };
        if (!pool || waiting || built.data.surface !== WorldSurface.Plane) return none();
        const ground = terrains?.groundData() ?? null;
        if (terrains?.hasActiveTerrain && !ground) return none();
        const waterData = water ? water.queryData?.() ?? null : null;
        // Water that cannot be handed over keeps the plan here; water there is none of is handed over as none.
        if (water && !waterData && water.queryData && !water.empty) return none();
        const zones = gens.zones(built.data.world);
        const key = `${built.planId}:plane:${built.ground}:z${zones.revision}`;
        const flatY = built.flatY;
        const spec = (): PlaneSpec => ({
            plane: true, rules: { ...built.rules!, fields: undefined, plants: undefined } as WorldRules, seed: built.data.seed, world: built.data.world,
            ground, flatY, water: waterData, layers: terrains ? terrains.layerNames() : [], zones: [...zones.all()], limits: { ...worldgenLimits() },
        });
        // The same key and the same workers as the placements: a worker that has laid a square out has the plan a page of it is painted from.
        const workerAt = (x: number, z: number): number => Math.abs((Math.floor(x / 256) * 73856093) ^ (Math.floor(z / 256) * 19349663)) % pool.size;
        if (mine && terrains && ground && built.pagerKey !== key) {
            const origin = ground.origin;
            built.pagerKey = key;
            built.pager = (x0, z0, size) => {
                // Asked for a ground that has changed since (a modifier laid on it, another terrain): not this plan's to make.
                if (built.pagerKey !== key || terrains.groundData() === null) return null;
                const worker = workerAt(x0 + origin.x, z0 + origin.z);
                const first = firstSend(worker, key);
                const request: GroundPageRequest = { id: 0, type: 'groundPage', key, x0, z0, size, paint: true, ...(first ? { spec: spec() } : {}) };
                return pool.run<PageImage>(worker, request as unknown as Record<string, unknown>, [], true).catch((e: unknown) => {
                    forgetSent(worker, key);
                    throw e;
                });
            };
            terrains.setPager(built.pager);
        }
        return (layer, far, x0, z0, x1, z1) => {
            // Squares are spread over the workers by where they are, so neighbours share a worker and what it has worked out.
            const worker = workerAt(x0, z0);
            const first = firstSend(worker, key);
            const request: PlacementsRequest = { id: 0, key, layer, far, x0, z0, x1, z1, ...(first ? { spec: spec() } : {}) };
            return pool.run<Placement[]>(worker, request as unknown as Record<string, unknown>).catch((e: unknown) => {
                forgetSent(worker, key);
                throw e;
            });
        };
    }

    /** The name of a face's plan for workers: what it was made from, so a plan made from other rules, zones or sea is a new one. */
    private planKey(built: BuiltWorld, unit: FaceUnit): string {
        return `${built.planId}:f${unit.face.face}:z${unit.zones.zones.revision}`;
    }

    /** What a worker makes a face's plan from: plain data, the rules without what is code (the fields a game registered) or what only the main thread reads (the plants' kinds). */
    private planSpec(built: BuiltWorld, unit: FaceUnit, facts: PlanetFacts): PlanSpec {
        const data = built.data;
        return {
            rules: { ...built.rules!, fields: undefined, plants: undefined } as WorldRules, seed: data.seed, world: data.world, seaLevel: data.seaLevel, groundStep: unit.face.step,
            face: unit.face.face, radius: facts.radius, centre: facts.centre, layers: [...facts.layers], fieldNames: [...facts.fieldNames],
            ...(facts.lakes?.length ? { lakes: facts.lakes.map((l) => ({ direction: l.direction, level: l.level, shore: [...l.shore] })) } : {}),
            zones: [...unit.zones.zones.all()], provider: facts.worker!, limits: { ...worldgenLimits() },
        };
    }

    /** Asks the pool for a square of a face's plan: the plan is sent with the first question a worker is asked of it, and named after that. */
    private awayOf(pool: JobPool, built: BuiltWorld, unit: FaceUnit, facts: PlanetFacts): NonNullable<Unit['away']> {
        // The squares of a face are spread over the workers by where they are, as a plane's are, so neighbours share a worker and the ground it has
        // read: a face on one worker laid a place out a square at a time while the others stood idle. A worker is sent the plan with the first square it
        // is asked of it.
        // Among the workers that are not the ground's: the planet's pages have the others to themselves (workerLane).
        const workerAt = (x: number, z: number): number =>
            workerLane(pool, (Math.floor(x / 2048) * 73856093) ^ (Math.floor(z / 2048) * 19349663) ^ (unit.face.face * 83492791), false);
        return (layer, far, x0, z0, x1, z1) => {
            const key = this.planKey(built, unit);
            const worker = workerAt(x0, z0);
            const first = firstSend(worker, key);
            const request: PlacementsRequest = { id: 0, key, layer, far, x0, z0, x1, z1, ...(first ? { spec: this.planSpec(built, unit, facts) } : {}) };
            return pool.run<Placement[]>(worker, request as unknown as Record<string, unknown>).catch((e: unknown) => {
                // A worker that does not know the plan (it was restarted) is sent it again with the next question.
                forgetSent(worker, key);
                throw e;
            });
        };
    }

    /** One unit's layers as chunks: nearest first within the frame's budget, with the far versions of its plants a layer of their own. */
    private publishUnit(app: App, gens: WorldGens, entity: Entity, built: BuiltWorld, unit: Unit, ground: string, waiting: boolean, layerIds: Set<string>): void {
        const rules = built.rules!;
        const diffs = gens.diffs(built.data.world);
        const rendering = app.hasResource(Assets);
        const chunks = chunksOf(app);
        const { plan, bounds, face } = unit;
        const discard = (value: PlacedChunk): void => { value.assets?.release(); };
        const known = (x0: number, z0: number, side: number): boolean => {
            const x1 = x0 + side, z1 = z0 + side;
            return !unit.loadingIn?.([x0, z0, x1, z1]) &&
                unit.known(x0, z0) && unit.known(x1, z0) && unit.known(x0, z1) && unit.known(x1, z1);
        };
        // Where the layer is wanted round: the world's streaming sources, put in the face's plane on a planet.
        const sourcesFor = face ? (reach: number) => (): Iterable<ChunkSource> => face.sourcesOnFace(streamingSourcesOf(app), reach) : null;
        for (const layer of rules.layers) {
            const size = layerChunkSize(layer);
            const extent: [number, number, number, number] | null = bounds
                ? [Math.floor(bounds[0] / size), Math.floor(bounds[1] / size), Math.ceil(bounds[2] / size), Math.ceil(bounds[3] / size)] : null;
            const nearId = layerIdOf(entity, layer.id, unit.key);
            layerIds.add(nearId);
            chunks.set<PlacedChunk>(nearId, {
                label: 'Laying out the world',
                async: !!unit.away,
                originX: 0, originZ: 0, sizeX: size, sizeZ: size, extent,
                loadRadius: layer.drawDistance, unloadRadius: layer.drawDistance + size,
                generation: `${built.planId}:${ground}`,
                ...(sourcesFor ? { sources: sourcesFor(layer.drawDistance + size) } : {}),
                make: (cx, cz) => {
                    const x0 = cx * size, z0 = cz * size;
                    // The plants' parts are read before any chunk: a chunk made without them would leave the plants out until it is made again.
                    if (rendering && built.plants && !built.plantsReady) return null;
                    const prepare = (placed: readonly Placement[]) => this.chunk(app, built.meshData, placed, diffs, layer, x0, z0, size, rendering, built.plants, unit);
                    const away = unit.away?.(layer.id, false, x0, z0, x0 + size, z0 + size);
                    if (away) return this.ownChunk(built, () => away.then(prepare));
                    if (waiting || !known(x0, z0, size)) return null;
                    const bounds = [x0, z0, x0 + size, z0 + size, [layer.id]] as const;
                    // Interactive entities still stand immediately where a source is, including in games run without a renderer.
                    if (!rendering || plan.hasInteractive(layer.id)) return this.ownChunk(built, () => prepare(plan.placementsIn(...bounds)));
                    return this.planningChunk(built, plan.placementSteps(...bounds), prepare);
                },
                publish: (_cx, _cz, value) => this.place(app, gens, entity, built, value),
                release: (_cx, _cz, value) => this.unplace(app, gens, entity, value),
                discard,
            });
            // The plants' far versions are a layer of their own, wanted as far as the furthest of them goes: they are cheap, so the whole world stands at once,
            // where the plants themselves are only grown near the eye. They are shown from past what their kinds draw as themselves.
            const farId = layerIdOf(entity, `${layer.id}:far`, unit.key);
            if (!rendering || !built.plants || built.plants.reach <= 0) {
                if (layerIds.delete(farId)) chunks.remove(farId);
                continue;
            }
            // A far cell is as many chunks wide as the shortest span a far version is shown over allows: the far versions are one draw a kind a cell, and a ring
            // of ground cover a few chunks wide would otherwise be thousands of them.
            const farSide = Math.max(Math.min(Math.max(Math.floor(built.plants.span / size), 1), 2), Math.ceil(built.plants.reach / CHUNKS_PER_REACH / size));
            const fsize = size * farSide;
            const fextent: [number, number, number, number] | null = bounds
                ? [Math.floor(bounds[0] / fsize), Math.floor(bounds[1] / fsize), Math.ceil(bounds[2] / fsize), Math.ceil(bounds[3] / fsize)] : null;
            layerIds.add(farId);
            chunks.set<PlacedChunk>(farId, {
                label: 'Laying out the far plants',
                async: !!unit.away,
                originX: 0, originZ: 0, sizeX: fsize, sizeZ: fsize, extent: fextent,
                loadRadius: built.plants.reach, unloadRadius: built.plants.reach + fsize,
                generation: `${built.planId}:${ground}`,
                ...(sourcesFor ? { sources: sourcesFor(built.plants.reach + fsize) } : {}),
                make: (cx, cz) => {
                    const x0 = cx * fsize, z0 = cz * fsize;
                    if (!built.plantsReady) return null;
                    const sparse = (layer.farSpacing ?? 1) > 1 && unit.farPlan;
                    const prepare = (placed: readonly Placement[]) => this.chunk(app, built.meshData, placed, diffs, layer, x0, z0, fsize, rendering, built.plants, unit, true, sparse ? layer.farSpacing! ** 2 : 1);
                    const away = unit.away?.(layer.id, true, x0, z0, x0 + fsize, z0 + fsize);
                    if (away) return this.ownChunk(built, () => away.then(prepare));
                    if (waiting || !known(x0, z0, fsize)) return null;
                    const steps = (sparse || plan).placementSteps(x0, z0, x0 + fsize, z0 + fsize, [layer.id]);
                    return this.planningChunk(built, steps, prepare);
                },
                publish: (_cx, _cz, value) => this.place(app, gens, entity, built, value),
                release: (_cx, _cz, value) => this.unplace(app, gens, entity, value),
                discard,
            });
        }
    }

    private planningChunk(built: BuiltWorld, steps: Generator<void, Placement[], void>, prepare: (placed: readonly Placement[]) => PlacedChunk | Promise<PlacedChunk>): ChunkWork<PlacedChunk> {
        const own = (placed: Placement[]) => this.ownChunk(built, () => prepare(placed));
        return new ChunkWork((function* () {
            return own(yield* steps);
        })());
    }

    /** Pending and published chunks both borrow the generation they were built from. */
    private ownChunk(built: BuiltWorld, make: () => PlacedChunk | Promise<PlacedChunk>): PlacedChunk | Promise<PlacedChunk> | null {
        const assets = built.assets.retain();
        if (!assets) return null;
        const hold = (chunk: PlacedChunk): PlacedChunk => { chunk.assets = assets; return chunk; };
        try {
            const value = make();
            return value instanceof Promise ? value.then(hold, error => { assets.release(); throw error; }) : hold(value);
        } catch (error) { assets.release(); throw error; }
    }

    /** What one chunk of a layer places: its decoration merged by mesh, and its interactive placements, with the changes laid over. */
    private chunk(app: App, meshData: BuiltWorld['meshData'], plannedPlacements: readonly Placement[], diffs: PlacementDiffs, layer: PlacementLayer, x0: number, z0: number, size: number,
                  rendering: boolean, plants: PlantSet | null, { face, flatY }: Pick<Unit, 'face' | 'flatY'>, far = false, thinnedBy = 1): PlacedChunk | Promise<PlacedChunk> {
        const placements: Placement[] = [];
        const stood = face?.planet()?.centre;
        const about: [number, number, number] | null = stood ? [stood[0], stood[1], stood[2]] : null;
        for (const planned of plannedPlacements) {
            // On a planet a placement is taken from its face's plane to the planet, and named for its face: the same cell of two faces is two places.
            const p = face ? onPlanet(planned, face) : planned;
            if (diffs.isRemoved(p.id)) continue;
            const c = diffs.changeOf(p.id);
            placements.push(c ? { ...p, ...c } : p);
        }
        // Use an altitude near the placements for planar chunks so mesh vertices and instance offsets stay small.
        const centre: [number, number, number] = face ? face.world(x0 + size / 2, 0, z0 + size / 2)
            : [x0 + size / 2, placements[0]?.y ?? 0, z0 + size / 2];
        const objects = far ? [] : placements.filter((p) => p.interactive !== null);
        const decor = rendering && !far ? placements.filter((p) => p.interactive === null && p.mesh) : [];
        const meshes = [...new Set(decor.map((p) => p.mesh))];
        const finish = (): PlacedChunk => {
            const out: PlacedChunk = { decor: [], objects, planted: null, at: centre, about, flatY, side: size, nearDrawLimit: layer.drawDistance,
                grown: null, far, thinnedBy, entities: [], meshes: [] };
            // The plants: each at its kind (its colouring there), relative to the chunk's centre, sunk by what its kind says.
            if (plants && rendering) {
                const by = new Map<number, Plant[]>();
                for (const p of placements) {
                    // A plant's interactive entity carries its id, while the plant batch supplies its only visual.
                    if (p.plant === null) continue;
                    const k = plants.kindAt(p.plant, p.x, p.z);
                    if (k < 0) continue;
                    let list = by.get(k);
                    if (!list) by.set(k, list = []);
                    list.push({ ...(plants.kinds[k]?.interaction ? { key: p.id } : {}), x: p.x - out.at[0], y: p.y - out.at[1] - plants.sinkOf(p.plant), z: p.z - out.at[2], yaw: p.yaw, scale: p.scale * plants.unitOf(p.plant), phase: 0, shade: 1,
                        ...(leanOf(p) ? { up: leanOf(p)! } : {}) });
                }
                if (by.size > 0) out.planted = by;
            }
            const byKind = new Map<string, Placement[]>();
            for (const p of decor) {
                // A merged draw has one LODGroup. Only recipes using the same far representation can share it.
                const f = p.far;
                const k = f ? `${p.mesh}:${p.material}:${f.u0}:${f.v0}:${f.u1}:${f.v1}:${f.tent === true}` : `${p.mesh}:${p.material}`;
                let list = byKind.get(k);
                if (!list) byKind.set(k, list = []);
                list.push(p);
            }
            const origin = out.at;
            for (const list of byKind.values()) {
                const source = meshData.get(list[0]!.mesh);
                if (!source || source instanceof Promise) continue;
                const plants: Plant[] = list.map((p, i) => ({
                    x: p.x - origin[0], y: p.y - origin[1], z: p.z - origin[2], yaw: p.yaw, scale: p.scale, phase: (i * 0.618) % 1, shade: 1,
                    ...(leanOf(p) ? { up: leanOf(p)! } : {}),
                }));
                const far = list[0]!.far;
                out.decor.push({
                    mesh: list[0]!.mesh, material: list[0]!.material, data: buildInstancedMesh(source, plants), origin,
                    far: far ? buildPlantCards(source, far, undefined, far.tent, plants) : null,
                    lodDistance: layer.lodDistance ?? layer.drawDistance, drawDistance: layer.drawDistance,
                });
            }
            return out;
        };
        const missing = meshes.filter((m) => !meshData.has(m) || meshData.get(m) instanceof Promise);
        if (missing.length === 0) return finish();
        const assets = app.getResource(Assets);
        return Promise.all(missing.map((m) => {
            let got = meshData.get(m);
            if (got === undefined) {
                const read = assets.readMeshData(m).catch(() => null).then((d) => {
                    if (!d) log.warn('worldgen', `the geometry of mesh ${m} cannot be read, so what it draws is left out`);
                    meshData.set(m, d);
                    return d;
                });
                meshData.set(m, read);
                got = read;
            }
            return got;
        })).then(finish);
    }

    private syncFrame(world: World, entity: Entity, frame: PlacementFrame, generatorAt: Vec3): void {
        const oldRoot = frame.root;
        const position = frame.kind === 'flat' ? { ...frame.origin!, y: generatorAt.y } : (frame.origin ?? generatorAt);
        if (position.x !== generatorAt.x || position.y !== generatorAt.y || position.z !== generatorAt.z ||
            inheritsRotationOrScale(world, entity)) {
            frame.root = placeWorldTranslation(world, oldRoot, 'WorldGenPlacementFrame', position);
            const active = world.isEntityActive(entity);
            if (world.isEntityActive(frame.root) !== active) world.setEntitySelfActive(frame.root, active);
        } else {
            frame.root = undefined;
        }
        const parent = frame.root ?? entity;
        if (oldRoot !== frame.root) {
            // Planned offsets already use world axes, including baked vertices and ground normals.
            for (const chunk of frame.chunks) for (const child of chunk.entities) {
                if (world.valid(child) && parentEntity(world, child) === (oldRoot ?? entity)) world.setParent(child, parent);
            }
            if (frame.root === undefined) dropWorldTranslation(world, oldRoot);
        }
    }

    /** Puts a chunk in the world: a mesh a kind of decoration, an entity an interactive placement. */
    private place(app: App, gens: WorldGens, parent: Entity, built: BuiltWorld, chunk: PlacedChunk): void {
        const world = app.world;
        if (!world.valid(parent) || !world.has(parent, WorldGen) || !world.has(parent, Transform)) return;
        const assets = app.hasResource(Assets) ? app.getResource(Assets) : null;
        const planting = chunk.planted && built.plants && built.plantsReady;
        if (!planting && !chunk.decor.length && !chunk.objects.length) return;
        let frames = this.frames_.get(parent);
        if (!frames) {
            world.ensureTransformsComposed();
            frames = { position: renderWorldPosition(world, parent, world.get(parent, Transform)), surfaces: new Map() };
            this.frames_.set(parent, frames);
        }
        const surface = placementFrameKind(chunk);
        let frame = frames.surfaces.get(surface);
        if (!frame) {
            frame = { kind: surface, chunks: new Set(), origin: chunk.about ? null : frames.position };
            frames.surfaces.set(surface, frame);
            this.syncFrame(world, parent, frame, frames.position);
        }
        // A planet chunk keeps the offsets from its plan's centre even when the planet moves before publication.
        const base = chunk.about ? { x: chunk.about[0], y: chunk.about[1], z: chunk.about[2] }
            : { ...frame.origin!, y: chunk.flatY ?? frame.origin!.y };
        const placementParent = frame.root ?? parent;
        if (chunk.planted && built.plants && built.plantsReady) {
            // The plants of the chunk: its entity stands at once, and they grow in it over the frames, as a placed foliage's do.
            const e = world.spawn('WorldGenPlants');
            world.insert(e, RuntimeOnly);
            world.insert(e, Transform, { position: { x: chunk.at[0] - base.x, y: chunk.at[1] - base.y, z: chunk.at[2] - base.z } });
            world.setParent(e, placementParent);
            chunk.entities.push(e);
            chunk.grown = { entity: e, handles: [], dead: false, nearDrawLimit: chunk.nearDrawLimit };
            const growth = plantGrowthOf(app);
            const interactive = built.plants.kinds.some((k) => k.interaction);
            if (interactive) chunk.grown.sets = [];
            if (chunk.far) growth.growFar(app, chunk.grown, built.plants.kinds, built.plantsReady, chunk.planted, { x: chunk.at[0], z: chunk.at[2], half: chunk.side / 2 }, chunk.thinnedBy);
            else growth.growCell(app, chunk.grown, built.plants.kinds, built.plantsReady, chunk.planted);
            if (interactive) {
                const source = `world:${built.data.world}`;
                if (chunk.far) plantInteractionOf(app).addFarCell(chunk.grown, source, built.plants.kinds, built.plantsReady);
                else plantInteractionOf(app).addCell(chunk.grown, source, built.plants.kinds, built.plantsReady, chunk.planted, chunk.side / 2);
            }
        }
        for (const d of chunk.decor) {
            const handle = assets?.createMesh(d.data) ?? 0;
            if (!handle) continue;
            chunk.meshes.push(handle);
            const farHandle = d.far ? assets?.createMesh(d.far) ?? 0 : 0;
            if (farHandle) chunk.meshes.push(farHandle);
            const e = world.spawn('WorldGenDecor');
            // Made again from the rules whenever its chunk is: a scene or a save never holds it.
            world.insert(e, RuntimeOnly);
            world.insert(e, Transform, { position: { x: d.origin[0] - base.x, y: d.origin[1] - base.y, z: d.origin[2] - base.z } });
            world.insert(e, MeshRenderer, {
                mesh: handle, material: d.material, lit: true, opaque: true, cullBackfaces: false, color: { r: 1, g: 1, b: 1, a: 1 },
            } as Partial<MeshRendererData>);
            const lodDef = getComponent('LODGroup');
            if (lodDef) {
                // The layer's distances as the screen sizes the engine compares, on the sphere it will measure: the one round
                // what this chunk actually holds, which for a chunk with one group of rocks in it is a small part of the chunk.
                const radius = lodSphereRadius([d.data, farHandle ? d.far : null]);
                world.insert(e, lodDef, {
                    lod1: farHandle, lod2: 0, lod3: 0, lod1Size: farHandle ? lodSizeAtDistance(radius, d.lodDistance) : 0, lod2Size: 0, lod3Size: 0,
                    cullSize: lodCullSizeWithin(radius, d.drawDistance), hysteresis: 0.1, enabled: true,
                });
            }
            world.setParent(e, placementParent);
            chunk.entities.push(e);
        }
        for (const p of chunk.objects) {
            const e = world.spawn(`${p.interactive} ${p.id}`);
            world.insert(e, RuntimeOnly);
            world.insert(e, Transform, {
                position: { x: p.x - base.x, y: p.y - base.y, z: p.z - base.z },
                rotation: orientation(p),
                scale: { x: p.scale, y: p.scale, z: p.scale },
            });
            if (assets && p.mesh) {
                world.insert(e, MeshRenderer, {
                    mesh: p.mesh, material: p.material, lit: true, opaque: true, color: { r: 1, g: 1, b: 1, a: 1 },
                } as Partial<MeshRendererData>);
            }
            world.insert(e, PlacedObject, { id: p.id, kind: p.interactive! });
            world.setParent(e, placementParent);
            chunk.entities.push(e);
            gens.objects_.set(p.id, e);
        }
        if (chunk.entities.length) frame.chunks.add(chunk);
    }

    private unplace(app: App, gens: WorldGens, entity: Entity, chunk: PlacedChunk): void {
        if (chunk.grown) { plantGrowthOf(app).release(app, chunk.grown); chunk.grown = null; }
        const mine = new Set(chunk.entities);
        for (const p of chunk.objects) if (mine.has(gens.objects_.get(p.id)!)) gens.objects_.delete(p.id);
        for (const e of chunk.entities) if (app.world.valid(e)) app.world.despawn(e);
        const assets = app.hasResource(Assets) ? app.getResource(Assets) : null;
        for (const h of chunk.meshes) assets?.releaseBuiltMesh(h);
        chunk.entities.length = 0;
        chunk.meshes.length = 0;
        chunk.assets?.release();
        chunk.assets = undefined;
        const surfaces = this.frames_.get(entity)?.surfaces;
        const surface = placementFrameKind(chunk);
        const frame = surfaces?.get(surface);
        if (surfaces && frame?.chunks.delete(chunk) && frame.chunks.size === 0) {
            surfaces.delete(surface);
            if (surfaces.size === 0) this.frames_.delete(entity);
            dropWorldTranslation(app.world, frame.root);
        }
    }

    private retire(app: App, gens: WorldGens, entity: Entity, built: BuiltWorld): void {
        built.retired = true;
        for (const stop of built.listeners.splice(0)) stop();
        const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
        for (const id of built.levelled) this.unlevel(terrains, gens, built, id);
        built.levelling.clear();
        if (terrains && built.paint && terrains.paint_ === built.paint) {
            const remaining = [...gens.built_.values()].reverse().find(other => !other.retired && other.paint);
            terrains.setPaint(remaining?.paint ?? null);
        }
        if (built.planetPaint && app.hasResource(PlanetRegistryRes)) {
            const registry = app.getResource(PlanetRegistryRes);
            if (registry.paintOf(entity) === built.planetPaint) registry.setPaint(entity, null);
        }
        built.planetPaint = undefined;
        if (terrains && built.pager && terrains.pager_ === built.pager) terrains.setPager(null);
        built.pager = null;
        built.paint = null;
        built.assets.release();
    }

    private drop(app: App, gens: WorldGens, entity: Entity): void {
        const built = gens.built_.get(entity);
        if (built) {
            this.dropLayers(app, built.layerIds);
            this.retire(app, gens, entity, built);
        }
        const surfaces = this.frames_.get(entity)?.surfaces;
        this.frames_.delete(entity);
        for (const frame of surfaces?.values() ?? []) dropWorldTranslation(app.world, frame.root);
        gens.built_.delete(entity);
    }

    private sweep(app: App, gens: WorldGens): void {
        for (const entity of [...gens.built_.keys()]) {
            if (app.world.valid(entity) && app.world.has(entity, WorldGen) && app.world.has(entity, Transform)) continue;
            this.drop(app, gens, entity);
        }
    }
}

/** The meshes and materials a rule set's recipes name by path. */
function assetRefsOf(rules: WorldRules): { kind: 'mesh' | 'material'; ref: string }[] {
    const seen = new Map<string, { kind: 'mesh' | 'material'; ref: string }>();
    for (const r of rules.recipes) for (const m of [r.anchor, ...(r.members ?? [])]) {
        if (typeof m.mesh === 'string' && m.mesh) seen.set(`mesh:${m.mesh}`, { kind: 'mesh', ref: m.mesh });
        if (typeof m.material === 'string' && m.material) seen.set(`material:${m.material}`, { kind: 'material', ref: m.material });
    }
    return [...seen.values()];
}

/** What a placement leans toward: the ground's normal when it is aligned, else which way is up where it stands on a round world; null when it stands along +Y. */
function leanOf(p: Placement): [number, number, number] | null {
    return p.attach === 'align' ? p.normal : (p.up ?? null);
}

/** A placement of a face's plane as it stands on the planet: its place in the world, its normal and up in the world, and its face in its names. */
function onPlanet(p: Placement, face: PlanetFace): Placement {
    const at = face.world(p.x, p.y, p.z);
    return {
        ...p, id: `f${face.face}:${p.id}`, group: `f${face.face}:${p.group}`, x: at[0], y: at[1], z: at[2],
        normal: face.worldNormal(p.normal, p.x, p.z), up: face.frameAt(p.x, p.z).dir,
    };
}

/** A placement's turn: about the vertical, and leaning with the ground when it is aligned (or with up, on a round world). */
function orientation(p: Placement): { x: number; y: number; z: number; w: number } {
    const yaw = q.axis('y', p.yaw);
    const lean = leanOf(p);
    if (!lean) return yaw;
    const tilt = q.rotationTo({ x: 0, y: 1, z: 0 }, { x: lean[0], y: lean[1], z: lean[2] });
    return q.mul(tilt, yaw);
}

export const worldGenPlugin: Plugin = new WorldGenPlugin();
