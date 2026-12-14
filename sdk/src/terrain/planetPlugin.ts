// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    planetPlugin.ts
 * @brief   The `Planet` component: ground on a sphere, drawn as six quadtrees round the eye, from a provider a game names.
 *
 * @details The same machinery as flat ground (terrainPlugin.ts) with a sphere under it: the tree is cut by the eye's distance to each node (sphere.ts), a
 *          node is the one shared patch drawn as an instance, its page (heights, normals, paint) is made from the provider by direction (planetPages.ts) into
 *          the one atlas, and the Planet shader (planetShader.ts) puts every vertex of the patch on the sphere. From the ground the finest nodes are under the
 *          eye; from space the whole planet is a handful of coarse ones, so a planet seen from far off and from underfoot is one thing.
 *
 *          The planet entity is its centre and stands unrotated and unscaled: its children are the nodes, placed in its space. The first slice draws the ground;
 *          collision, the layers' textures, the sea and the sky of a round world are the next ones.
 */
import type { App, Plugin } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import {
    defineComponent, MeshRenderer, RuntimeOnly, Transform,
    type ComponentDef, type MeshRendererData, type TransformData,
} from '../ecs/component';
import { Assets, type AssetsData } from '../asset/AssetPlugin';
import type { MaterialShaderSource } from '../asset/loaders/MaterialShaderAssetLoader';
import { CullMode, Material, MATERIAL_FORMAT_VERSION } from '../render/material';
import { BlendMode } from '../render/blend';
import { DeviceStatus, deviceGeneration, getDeviceStatus } from '../render/renderer';
import { updateTextureSubregion } from '../runtime/runtimeAssets';
import { onPrepareRenderView, renderViewpoint } from '../camera/RenderViewpoint';
import { v3 } from '../math/vec3';
import { log } from '../util/logger';
import { onRenderOriginPushed, renderOrigin } from '../render/renderOrigin';
import { bakesOf, type WorkJob } from '../runtime/bakes';
import { holdShaderWarmup } from '../render/shaderWarmup';
import { workerLane } from '../runtime/jobs';
import type { Color, Entity, Quat, Vec3 } from '../types';
import { discardUnwantedPageReplies, uploadPageReplies, pageRequestReserve, orderPageRequests, PageTable,
    PAGE_SIDE, PAGE_TEXELS, PATCH_CELLS, type Page, type PageImage } from './pages';
import { canHoldPlanetPageCut, resolvePlanetPageCut, type PlanetPageCutCache, type PlanetPageSelection, type PlanetVisibleCut } from './planetPageCut';
import { sphereEdgeMorph } from './planetEdgeStitch';
import { PlanetPageJoins } from './planetPageJoins';
import { buildPatchMesh } from './patch';
import { dropWorldTranslation, placeWorldTranslation } from '../render/worldTranslation';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { ImageRevisions, refreshGroundLayers, releaseLayerArrays, type GroundLayerState } from './layerArrays';
import { bindLayerRepeatPhases } from './groundPhases';
import { PLANET_MACRO_FINE_OFFSET, PLANET_MACRO_FINE_SCALE, PLANET_MACRO_HASH_SCALE } from './planetShader';
import { createPageAtlases, releasePageAtlases } from './atlases';
import { currentPageDrawFailure, type PageDrawFailure } from './pageDevice';
import { PlanetRegistry, PlanetRegistryRes } from './planetQuery';
import { buildLakeMesh, buildSphereMesh, planetSeaWavePhases, SEA_FOAM_DEPTH_FRACTION } from './planetSea';
import { invalidatePlanetCollision, removePlanetCollision, updatePlanetCollision } from './planetCollision';
import { planetProvider, type PlanetLake, type PlanetProvider } from './planetProvider';
import { baseOfProvider, changedPlanetLevels, levelReachesNode, levelledPlanetProvider, levelsOfProvider, planetLevelOfZone, type PlanetLevel } from './planetLevels';
import { checkPlanetRecipe, planetRecipeProvider, type PlanetRecipe } from './planetRecipe';
import { preparePlanetPage, type PlanetPageSource } from './planetPages';
import { firstSend, forgetSent, planPool } from '../runtime/planPool';
import type { PageRequest } from '../worldgen/planWorker';
import { samplePlanetPoint } from './planetPointSamples';
import { qualityProfileOf } from '../render/qualityRuntime';
import { defaultQualityProfile, type QualityProfile } from '../render/quality';
import { RuntimeConfig } from '../defaults';
import { FACES, MAX_PLANET_TREE_LEVELS, facePlace, fitSphereRange, levelsFor, nodeHeightBox, nodePoint, orthographicSphereEye, perspectiveSphereTarget, sphereLodRadius, type SphereNode, type SphereTreeParams } from './sphere';
import { orthographicLodDistance } from '../render/lodDistance';
import { PAGE_SHARE } from './pageFit';
import { NodePlacementTracker, syncPageMesh, type NodePlacement } from './nodePlacement';

// At this scale, the chords of a uniform sea sphere can lie metres below sea level.
const SEA_CAP_MIN_PLANET_RADIUS = 65_536;
const SEA_RINGS = 96;
const SEA_SEGMENTS = SEA_RINGS * 2;
const SEA_CAP_RINGS = 24;
const SEA_CELL_SAGITTA = Math.sin(Math.PI / (2 * SEA_RINGS)) ** 2;

function needsSeaCap(radius: number, shallowDepth: number): boolean {
    // At the equator, the middle of a uniform mesh cell can sit this far below
    // the sphere. Add rings near the camera when that error approaches the foam band.
    return radius >= SEA_CAP_MIN_PLANET_RADIUS || radius * SEA_CELL_SAGITTA > Math.max(shallowDepth * SEA_FOAM_DEPTH_FRACTION, 1e-3);
}

function seaCapRotation(target: Vec3): Quat {
    // Turn local +Y toward the camera's part of the sphere, including at the south pole.
    const across = Math.hypot(target.x, target.z);
    if (across === 0) return target.y < 0 ? { x: 1, y: 0, z: 0, w: 0 } : { x: 0, y: 0, z: 0, w: 1 };
    const halfAngle = Math.atan2(across, target.y) * 0.5;
    const axis = Math.sin(halfAngle) / across;
    return { x: target.z * axis, y: 0, z: -target.x * axis, w: Math.cos(halfAngle) };
}

/** The fields of the `Planet` component. @experimental */
export interface PlanetData {
    /** The planet's radius in metres. */
    radius: number;
    /** The generator the ground is made by (registerPlanetProvider), the world it belongs to as the game names it, its version and its seed. */
    provider: string;
    /** A recipe the engine's own generator makes the ground from (a `.planet.json`, planetRecipe.ts): set, it takes the place of `provider`. */
    recipe: string;
    world: string;
    generatorVersion: number;
    seed: number;
    /** The finest cell of the ground's mesh, in metres, and how far out the finest cells reach before the ground coarsens (above 1 is further). */
    cellSize: number;
    detail: number;
    /** The four layers' colours: grass, dirt, snow, rock. */
    layerColor0: Color;
    layerColor1: Color;
    layerColor2: Color;
    layerColor3: Color;
    /** The size, in metres, of the ground's own wander in brightness, and how strong it is (0 to 1). */
    macroScale: number;
    macroVariation: number;
    /** Whether bodies and characters collide with the ground; how far round each thing that moves it is built for collision; its layer and friction. */
    collision: boolean;
    collisionDistance: number;
    collisionLayer: number;
    friction: number;
    /** Whether the planet has a sea: a sphere at `seaLevel` above the radius, which the ground that dips below it stands in. */
    sea: boolean;
    seaLevel: number;
    /** The sea's colour and how much of it there is over what is under it (0 to 1). */
    seaColor: Color;
    seaOpacity: number;
    /** The colour of the water over a shallow bottom, where it is clear. With alpha 0 (the default) it is worked out from the sea colour. */
    seaShallowColor: Color;
    /** The longest of the sea's waves, crest to crest, in metres, and how steep they are (0 is a mirror). */
    seaWaveLength: number;
    seaWaveSteepness: number;
    /** How choppy the small ripples over the sea's waves are: 0 is glass between them. */
    seaRipples: number;
    /** How deep the sea is before its bottom is lost to its colour, in metres: shallower it is clearer and paler, and it breaks white at the shore. */
    seaShallowDepth: number;
    /** How hard the planet pulls what is on it, in metres a second squared at the surface; 0 pulls nothing. Bodies are pulled toward the centre of the nearest planet that pulls (physics3d/planetGravity.ts). */
    gravity: number;
    /** The terrain layers (`.esterrainlayer` files, up to four) the ground is drawn with, in the order the paint weighs them. Empty draws the four layer colours. */
    layers: string[];
    /**
     * Whether the layers are tinted by the four layer colours: grey pictures of grain, each in the colour this planet gives that layer, so a game with
     * many worlds keeps one set of pictures. False draws the layers in their own colours.
     */
    tintLayers: boolean;
}

// The calls in the defaults are marked pure: a blank package must be able to drop the Planet definition (check-lean-bundle).
const rgb = (r: number, g: number, b: number): Color => ({ r, g, b, a: 1 });

/**
 * Ground on a sphere. Presence is the opt-in; its children are the quadtree's nodes.
 *
 * @experimental
 */
export const Planet: ComponentDef<PlanetData> = /* @__PURE__ */ defineComponent<PlanetData>('Planet', {
    // Lengths at the reference 100 units a metre (ecs/worldUnits.ts), scaled to the project's: a 4 km planet with 1.5 m cells in either kind of project.
    radius: 400000, provider: '', recipe: '', world: '', generatorVersion: 1, seed: 1, cellSize: 150, detail: 1.5,
    layerColor0: /* @__PURE__ */ rgb(0.28, 0.46, 0.2), layerColor1: /* @__PURE__ */ rgb(0.45, 0.36, 0.24), layerColor2: /* @__PURE__ */ rgb(0.93, 0.95, 0.98), layerColor3: /* @__PURE__ */ rgb(0.4, 0.38, 0.36),
    macroScale: 9000, macroVariation: 0.35, collision: true, collisionDistance: 6400, collisionLayer: 0, friction: 0.6, gravity: 0, sea: false, seaLevel: 0, seaColor: /* @__PURE__ */ rgb(0.06, 0.28, 0.42), seaOpacity: 0.82, seaShallowColor: { r: 0.17, g: 0.63, b: 0.69, a: 0 }, seaWaveLength: 3000, seaWaveSteepness: 0.5, seaRipples: 0, seaShallowDepth: 800, layers: [] as string[], tintLayers: false,
}, {
    // A planet's lengths are world units: its defaults were written in metres for a project of a unit a metre, and in a project of a hundred
    // a metre (the default) a new planet was forty metres across with centimetre cells.
    worldUnitFields: ['radius', 'cellSize', 'macroScale', 'collisionDistance', 'seaLevel', 'seaWaveLength', 'seaShallowDepth'],
    assetFields: [{ field: 'recipe', type: 'json' }],
    fields: {
        radius: { min: 1, category: 'Shape', tooltip: 'The planet\'s radius, in world units. The planet stands at its entity, unrotated and unscaled.' },
        provider: { category: 'Shape', tooltip: 'The generator the ground is made by, registered with registerPlanetProvider. The same provider, world, seed and version are the same ground everywhere.' },
        recipe: { category: 'Shape', tooltip: 'A planet recipe (.planet.json): the ground written as steps of shape and rules of paint, made by the generator the engine carries, in the editor as in the game. Set, it takes the place of the provider.' },
        world: { category: 'Shape', tooltip: 'The world (a planet) the ground belongs to, as the game names it; handed to the provider.' },
        generatorVersion: { min: 1, step: 1, category: 'Shape', tooltip: 'The generator version the planet was made with. A version the provider no longer has fails the planet rather than growing other ground under what was built on it.' },
        seed: { step: 1, category: 'Shape', tooltip: 'Another seed is another planet.' },
        cellSize: { min: 0.01, category: 'Detail', tooltip: 'The finest cell of the ground\'s mesh, in world units: what it is drawn at near the eye. Further off the cells double, level by level.' },
        detail: { min: 0.25, max: 8, step: 0.05, category: 'Detail', tooltip: 'Above 1 the finest cells reach further out before the ground coarsens.' },
        layerColor0: { label: 'Grass', category: 'Layers' },
        layerColor1: { label: 'Dirt', category: 'Layers' },
        layerColor2: { label: 'Snow', category: 'Layers' },
        layerColor3: { label: 'Rock', category: 'Layers' },
        macroScale: { min: 1, category: 'Layers', tooltip: 'The size, in world units, of the ground\'s own wander in brightness.' },
        macroVariation: { min: 0, max: 1, step: 0.01, category: 'Layers', tooltip: 'How strongly the ground\'s brightness wanders.' },
        sea: { category: 'Sea', tooltip: 'Whether the planet has a sea: a sphere at the sea level, in which the ground that dips below it stands.' },
        seaLevel: { category: 'Sea', tooltip: 'The height of the sea above the planet\'s radius, in world units.' },
        seaColor: { category: 'Sea' },
        seaOpacity: { min: 0, max: 1, step: 0.01, category: 'Sea', tooltip: 'How much of the sea there is over what is under it.' },
        seaShallowColor: { category: 'Sea', tooltip: 'The colour of the water over a shallow bottom, where it is clear: turquoise over sand, darker deep down in the sea colour. With alpha 0 it is worked out from the sea colour.' },
        seaWaveLength: { min: 0.1, category: 'Sea', tooltip: 'The longest of the waves, crest to crest, in world units. Shorter trains ride on it.' },
        seaWaveSteepness: { min: 0, max: 2, step: 0.01, category: 'Sea', tooltip: 'How steep the waves are: 0 is a mirror.' },
        seaRipples: { min: 0, max: 2, step: 0.01, category: 'Sea', tooltip: 'How choppy the small ripples over the waves are. They break the sun\'s glint into sparkles; 0 is glass between the waves.' },
        seaShallowDepth: { min: 0.01, category: 'Sea', tooltip: 'How deep the water is before its bottom is lost to its colour, in world units. Shallower, it is clearer and paler, and it breaks white along the shore.' },
        gravity: { min: 0, category: 'Physics', tooltip: 'How hard the planet pulls bodies toward its centre, in metres a second squared at the surface (9.81 is the Earth\'s). Needs 3D physics; the world\'s own gravity is taken off the bodies it pulls.' },
        layers: { category: 'Layers', tooltip: 'The terrain layers (.esterrainlayer, up to four) the ground is drawn with, in the order the paint weighs them, each read on the planes of the world\'s axes. Empty draws the four layer colours.' },
        tintLayers: { category: 'Layers', tooltip: 'Multiply the pictures of the layers by the four layer colours: for grey pictures of grain that take the colours of each planet. Off draws the layers in their own colours.' },
        collision: { category: 'Collision', tooltip: 'Whether 3D bodies and characters collide with the ground: the finest tiles round each of them are built as collision geometry.' },
        collisionDistance: { min: 1, category: 'Collision', tooltip: 'How far round each moving body and character the ground is built for collision, in world units.' },
        collisionLayer: { min: 0, max: 15, step: 1, category: 'Collision', advanced: true, tooltip: 'The collision layer the ground is in (0 to 15).' },
        friction: { min: 0, category: 'Collision', advanced: true, tooltip: 'The ground\'s friction.' },
    },
});

/** The most layers a planet draws: one paint atlas of four weights. */
const MAX_LAYERS = 4;

type PlanetPagePixels = Pick<PageImage, 'heights' | 'paint' | 'min' | 'max'>;

interface PlanetAtlas {
    table: PageTable;
    heights: number;
    paint: number;
    joins?: PlanetPageJoins;
}

interface SeaMesh {
    handle: number;
    users: number;
    release(): void;
}

interface Built extends PlanetAtlas, GroundLayerState {
    signature: string;
    data: PlanetData;
    provider: PlanetProvider | null;
    /** What the planet is made against, and how its tree is cut. */
    source: PlanetPageSource | null;
    tree: SphereTreeParams | null;
    epoch: number;
    draws: number;
    /** CPU copies of the six coarse pages, to populate a new or restored atlas before displaying it. */
    rootImages?: Map<string, PlanetPagePixels>;
    refillRoots?: boolean;
    replacementAtlas?: PlanetAtlas;
    replacementGround?: Built;
    refusedAtlas?: { size: number; generation: number };
    mesh: number;
    instance: number;
    renderCentre?: Vec3;
    renderMacroScale?: number;
    drawRoot?: Entity;
    nodes: Map<string, Entity>;
    spare: Entity[];
    wanted: Map<string, SphereNode>;
    requestCentres?: { radius: number; levels: number; points: Map<string, [number, number, number]> };
    pageWork?: { key: string; job: WorkJob<PageImage>; image?: PageImage };
    pageJobs?: Map<string, WorkJob<PageImage>>;
    pageReplies?: Map<string, PageImage>;
    fit: number;
    cut?: PlanetPageSelection & { budget: number; held: number; requestedFinest: number };
    pageCut?: PlanetPageCutCache;
    visibleCut?: PlanetVisibleCut;
    placement?: NodePlacement;
    edges?: { drawn: ReadonlyMap<string, SphereNode>; values: Map<string, number> };
    asked: Set<string>;
    pageRequestsInFlight: number;
    pending: boolean;
    failure: string | null;
    prepareFailure?: PageDrawFailure;
    layerTiles?: readonly number[];
    /** The painters' revision the pages were last painted at. */
    painted: number;
    /** The sea's entity, mesh and material instance, when the planet has one. */
    sea: { entity: Entity; mesh: SeaMesh; material: number; base: number; cap: boolean; centre: Vec3; rotation?: Quat; eyeInside?: number; frame?: { centre: Vec3; waveLength: number } } | null;
    seaLoading?: Promise<void>;
    seaFailedOn?: number;
    /** The lakes the provider's ground holds above the sea, drawn with the sea's shader: one entity, mesh and material instance a lake. */
    lakes: Lakes | null;
    lakesLoading?: Promise<void>;
    lakesFailedOn?: number;
}

interface Lakes {
    /** What they were made for: the provider, seed, radius and sea level. */
    key: string;
    /** The lakes drawn, as the provider gave them. */
    found: readonly PlanetLake[];
    assets: AssetsData;
    base: number;
    each: { entity: Entity; mesh: number; material: number; radius: number; frame?: { centre: Vec3; waveLength: number } }[];
}

interface PlanetPageBox {
    radius: number;
    levels: number;
    min: number;
    max: number;
    position: TransformData['position'];
    scale: TransformData['scale'];
}

/** Where a planet stands: still being made, ready, or failed (with why). */
export interface PlanetStatus { state: 'loading' | 'ready' | 'failed'; reason?: string }

function currentPrepareFailure(built: Built): string | undefined {
    return built.prepareFailure && currentPageDrawFailure(built.prepareFailure, deviceGeneration(), built.table.atlasSize);
}

/** The planets of an app, for what asks about them. @experimental */
export class Planets {
    readonly built_ = new Map<Entity, Built>();

    /** How a planet stands, or null for an entity that is not one. */
    status(entity: Entity): PlanetStatus | null {
        const b = this.built_.get(entity);
        if (!b) return null;
        const reason = b.failure ?? currentPrepareFailure(b);
        return reason ? { state: 'failed', reason } : { state: b.instance && b.source ? 'ready' : 'loading' };
    }
}

/**
 * The recipes planets name, each read once and made into its provider. A recipe's file changing on disk is read again: the provider it makes is
 * another, and the planet makes its ground again while the old one stands.
 */
class PlanetRecipes {
    private readonly entries_ = new Map<string, { provider: PlanetProvider | null; failure: string; loading: boolean }>();
    private stopWatching_: (() => void) | null = null;

    provider(app: App, path: string): PlanetProvider | null {
        const assets = app.getResource(Assets);
        if (!this.stopWatching_) {
            this.stopWatching_ = assets.onSourceChanged((changed) => {
                for (const key of this.entries_.keys()) if (assets.sourceIdentity(key) === changed) this.entries_.delete(key);
            });
        }
        let entry = this.entries_.get(path);
        if (!entry) {
            entry = { provider: null, failure: '', loading: true };
            this.entries_.set(path, entry);
            const mine = entry;
            void assets.load<{ data: unknown }>('json', path).then((result) => {
                if (this.entries_.get(path) !== mine) return;
                const wrong = checkPlanetRecipe(result.data);
                if (wrong) mine.failure = `the planet recipe ${path}: ${wrong}`;
                else mine.provider = planetRecipeProvider(path, result.data as PlanetRecipe);
                mine.loading = false;
            }, (e: unknown) => {
                if (this.entries_.get(path) !== mine) return;
                mine.failure = `the planet recipe ${path} could not be read: ${e instanceof Error ? e.message : String(e)}`;
                mine.loading = false;
            });
        }
        return entry.provider;
    }

    /** Why a recipe has no provider yet: still being read, or what was wrong with it. */
    why(path: string): string {
        const entry = this.entries_.get(path);
        return !entry || entry.loading ? `the planet recipe ${path} is being read` : entry.failure;
    }

    dispose(): void {
        this.stopWatching_?.();
        this.stopWatching_ = null;
        this.entries_.clear();
    }
}

export class PlanetPlugin implements Plugin {
    private readonly levelled_ = new Map<Entity, { base: PlanetProvider; asked: string; key: string; provider: PlanetProvider }>();
    name = 'planet';
    /** No planet, no work; the frame after the last one goes still lets it go. */
    readonly activeWhen = [Planet];

    private stock_ = 0;
    private planets_: Planets | null = null;
    private releaseHooks_: (() => void) | undefined;
    private readonly layerRevisions_ = new ImageRevisions();
    private quality_: Readonly<QualityProfile> = defaultQualityProfile('high');
    private readonly pageBoxes_ = new WeakMap<Page, PlanetPageBox>();
    private readonly placementTracker_ = new NodePlacementTracker();
    private readonly failedJoins_ = new WeakSet<PlanetPageJoins>();
    private readonly seaMeshes_ = new WeakMap<AssetsData, Map<boolean, SeaMesh>>();
    private readonly recipes_ = new PlanetRecipes();

    build(app: App): void {
        const planets = new Planets();
        this.planets_ = planets;
        const registry = new PlanetRegistry();
        app.insertResource(PlanetRegistryRes, registry);
        const stopOrigin = onRenderOriginPushed(app.world, () => {
            for (const [entity, built] of planets.built_) {
                const transform = app.world.tryGet(entity, Transform);
                if (!transform) continue;
                const centre = renderWorldPosition(app.world, entity, transform);
                if (built.instance) this.setGroundCentre(built, centre);
                if (built.sea) this.setSeaCentre(built.sea, centre, built.data.seaWaveLength);
            }
        });
        const stopDespawn = app.world.onDespawn(entity => {
            if (registry.paintRevisionOf(entity)) registry.setPaint(entity, null);
            this.dropPlanet(app, planets, registry, entity);
        });
        const stopPreparation = holdShaderWarmup(app, () => {
            if (!app.hasResource(Assets)) return 0;
            let remaining = 0;
            for (const [entity, built] of planets.built_) {
                if (built.failure || currentPrepareFailure(built) || !app.world.isEntityActive(entity)) continue;
                remaining += built.wanted.size + (!built.instance || built.packing ? 1 : 0);
                if (built.refillRoots) remaining++;
                if (built.data.sea && built.seaLoading) remaining++;
                if (built.replacementAtlas && built.wanted.size === 0) remaining++;
            }
            return remaining;
        });
        const stopView = onPrepareRenderView(app, view => {
            for (const [entity, built] of planets.built_) {
                const sea = built.sea;
                const radius = built.data.radius + built.data.seaLevel;
                if (!sea || radius <= 0 || !app.world.isEntityActive(entity)) continue;
                const eye = v3.sub(view.position, sea.centre);
                // The sea is drawn from both sides for an eye under it. From over it, what faces away is its far side, which the shader leaves out.
                const inside = Math.hypot(eye.x, eye.y, eye.z) < radius ? 1 : 0;
                if (sea.eyeInside !== inside) {
                    Material.setUniform(sea.material, 'u_seaEyeInside', inside);
                    sea.eyeInside = inside;
                }
                if (!sea.cap) continue;
                const target = view.perspective ? perspectiveSphereTarget(eye, view.forward, radius)
                    : orthographicSphereEye(eye, view.forward, radius, 0, view.orthoHalfDepth);
                const rotation = seaCapRotation(target);
                const last = sea.rotation;
                if (last && last.x === rotation.x && last.y === rotation.y && last.z === rotation.z && last.w === rotation.w) continue;
                Material.setUniform(sea.material, 'u_seaCapRotation', rotation);
                sea.rotation = rotation;
            }
        });
        this.releaseHooks_ = () => { stopOrigin(); stopDespawn(); stopPreparation(); stopView(); };
        app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
            if (!app.hasResource(Assets)) return;
            this.quality_ = qualityProfileOf(app);
            // A planet whose entity has gone is let go.
            for (const entity of planets.built_.keys()) {
                if (app.world.valid(entity) && app.world.has(entity, Planet) && app.world.has(entity, Transform)) continue;
                this.dropPlanet(app, planets, registry, entity);
            }
            const entities = app.world.getEntitiesWithComponents([Planet, Transform]);
            if (entities.length > 0) app.world.ensureTransformsComposed();
            for (const entity of entities) {
                const data = app.world.get(entity, Planet) as PlanetData;
                const signature = signatureOf(data);
                const base = (data.recipe ? this.recipes_.provider(app, data.recipe) : planetProvider(data.provider)) ?? null;
                const provider = base ? this.levelled(app, entity, data, base) : null;
                let built = planets.built_.get(entity);
                // Only the plots levelled changed: the ground they reach is made again in place, and the rest of it stays.
                if (built && provider && built.provider && built.provider !== provider && built.source && !built.replacementGround
                    && built.signature === signature && baseOfProvider(built.provider) === baseOfProvider(provider)) {
                    this.relevel(app, entity, built, provider);
                }
                if (!built || built.signature !== signature
                    || (built.provider !== provider && !built.replacementGround && !built.visibleCut?.nodes.size)) {
                    if (built) this.dropPlanet(app, planets, registry, entity);
                    built = this.make(signature, data, (built?.epoch ?? 0) + 1, provider);
                    planets.built_.set(entity, built);
                }
                built.data = { ...data };
                if (built.failure || !built.source || !built.tree) continue;
                this.configureGround(app, registry, entity, built);
                const at = renderWorldPosition(app.world, entity, app.world.get(entity, Transform));
                this.publishSurface(app, registry, entity, built, built.source, at);
                const drawRoot = placeWorldTranslation(app.world, built.drawRoot, 'PlanetDrawRoot', at);
                built.drawRoot = drawRoot;
                this.syncDrawRootActivity(app, drawRoot, true);
                this.keepSea(app, entity, drawRoot, built, at);
                this.keepLakes(app, entity, drawRoot, built, at);
                if (!built.instance) {
                    if (!built.pending) void this.prepare(app, built);
                    continue;
                }
                this.draw(app, entity, built, at);
                const next = this.advanceGroundReplacement(app, registry, entity, built, provider, at);
                if (next) {
                    planets.built_.set(entity, next);
                    this.publishSurface(app, registry, entity, next, next.source!, at);
                }
            }
        }, { name: 'PlanetSystem' }));
        const syncActivity = () => this.syncActivity(app, planets, registry);
        app.addSystemToSchedule(Schedule.FixedPreUpdate, defineSystem([], syncActivity, { name: 'PlanetPhysicsActivity' }));
        app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([], syncActivity, { name: 'PlanetActivity', runWhenPaused: true }));
    }

    /**
     * The planet's provider with the plots its world's zones level laid over it (planetLevels.ts): the same object while those zones stay as they
     * are, and another when one levelling changes, which `relevel` takes in place.
     */
    private levelled(app: App, entity: Entity, data: PlanetData, base: PlanetProvider): PlanetProvider {
        const gens = app.getResourceByName?.('WorldGens') as { zones?(world?: string): { revision: number; all(): Iterable<Parameters<typeof planetLevelOfZone>[0]> } } | undefined;
        const zones = gens?.zones?.(data.world || undefined) ?? null;
        const last = this.levelled_.get(entity);
        if (!zones) {
            if (last) this.levelled_.delete(entity);
            return base;
        }
        const t = app.world.get(entity, Transform) as TransformData;
        const at = renderWorldPosition(app.world, entity, t);
        const asked = `${zones.revision}:${at.x}:${at.y}:${at.z}:${data.radius}`;
        if (last && last.base === base && last.asked === asked) return last.provider;
        const levels: PlanetLevel[] = [];
        for (const zone of zones.all()) {
            const level = planetLevelOfZone(zone, [at.x, at.y, at.z], data.radius);
            if (level) levels.push(level);
        }
        const key = JSON.stringify(levels);
        // A zone that changed without levelling anything (one that keeps plants out) leaves the ground, and the provider, as they were.
        const provider = last && last.base === base && last.key === key ? last.provider : levelledPlanetProvider(base, levels);
        this.levelled_.set(entity, { base, asked, key, provider });
        return provider;
    }

    cleanup(app?: App): void {
        if (app) this.placementTracker_.dispose(app);
        this.recipes_.dispose();
        this.layerRevisions_.stop();
        this.releaseHooks_?.();
        this.releaseHooks_ = undefined;
        const planets = this.planets_;
        if (app && planets) {
            const registry = app.hasResource(PlanetRegistryRes) ? app.getResource(PlanetRegistryRes) : undefined;
            for (const entity of planets.built_.keys()) this.dropPlanet(app, planets, registry, entity);
        } else planets?.built_.clear();
        if (this.stock_) Material.release(this.stock_);
        this.stock_ = 0;
    }

    /** What a planet is made against, from its fields: its provider, and the cut its tree is made with. */
    private make(signature: string, data: PlanetData, epoch: number, provider: PlanetProvider | null): Built {
        const built: Built = {
            signature, data: { ...data }, provider, source: null, tree: null, epoch, draws: 0, table: new PageTable(this.quality_.terrainAtlasSize),
            heights: 0, paint: 0, mesh: 0, instance: 0, nodes: new Map(), spare: [], wanted: new Map(), fit: 1, asked: new Set(), pageRequestsInFlight: 0, pending: false, failure: null, arrays: [], packed: '', packing: false,
            painted: 0, sea: null, lakes: null,
        };
        if (!provider) {
            built.failure = data.recipe ? this.recipes_.why(data.recipe)
                : data.provider ? `the planet provider "${data.provider}" is not registered` : 'the planet names no provider';
            return built;
        }
        if (!provider.versions.includes(data.generatorVersion)) {
            built.failure = `the planet provider ${provider.id} has no version ${data.generatorVersion} (it has ${provider.versions.join(', ') || 'none'})`;
            return built;
        }
        let range: [number, number];
        try {
            range = provider.range(data.seed, data.generatorVersion, data.radius);
        } catch (error) {
            built.failure = `the planet provider ${provider.id} could not read its height range`;
            log.warn('planet', built.failure, error);
            return built;
        }
        const [minHeight, maxHeight] = range;
        if (!Number.isFinite(minHeight) || !Number.isFinite(maxHeight) || minHeight > maxHeight) {
            built.failure = `the planet provider ${provider.id} returned an invalid height range`;
            return built;
        }
        const leafSize = PATCH_CELLS * Math.max(data.cellSize, 1e-3);
        const levels = levelsFor(data.radius, leafSize);
        if (levels > MAX_PLANET_TREE_LEVELS) {
            built.failure = `a planet of radius ${data.radius} m with ${data.cellSize} m cells needs ${levels} levels of tree; ${MAX_PLANET_TREE_LEVELS} is the most (raise cellSize)`;
            return built;
        }
        built.tree = { radius: data.radius, minHeight, maxHeight, leafSize, range0: leafSize * 2.5 * Math.max(data.detail, 0.25) };
        built.source = { provider, world: data.world, seed: data.seed, version: data.generatorVersion, radius: data.radius, levels, minHeight, maxHeight };
        return built;
    }

    private configureGround(app: App, registry: PlanetRegistry, entity: Entity, built: Built): void {
        const tree = built.tree!;
        const range0 = tree.leafSize * 2.5 * Math.max(built.data.detail, 0.25) * this.quality_.detailScale;
        if (range0 !== tree.range0) built.tree = { ...tree, range0 };
        built.source!.paint = () => registry.paintOf(entity);
        this.refreshPaint(built, registry.paintRevisionOf(entity));
        this.resizeAtlas(app, built, this.quality_.terrainAtlasSize);
    }

    /** Build the new provider's cut offscreen so the old ground and its queries stay available together. */
    private advanceGroundReplacement(app: App, registry: PlanetRegistry, entity: Entity, built: Built,
                                     provider: PlanetProvider | null, at: Vec3): Built | undefined {
        if (built.replacementGround && built.replacementGround.provider !== provider) this.cancelGroundReplacement(app, built);
        if (built.provider === provider || getDeviceStatus() !== DeviceStatus.Live) return;
        const next = built.replacementGround ??= this.make(built.signature, built.data, built.epoch + 1, provider);
        if (next.failure) return;
        next.data = { ...built.data };
        this.configureGround(app, registry, entity, next);
        if (!next.instance) {
            if (!next.pending) void this.prepare(app, next);
            return;
        }
        const root = next.drawRoot = placeWorldTranslation(app.world, next.drawRoot, 'PlanetDrawRoot', at);
        this.syncDrawRootActivity(app, root, false);
        this.draw(app, entity, next, at);
        const cut = next.pageCut?.selection?.cut;
        const layerKey = JSON.stringify(next.data.layers);
        const layersReady = !next.data.layers.length || (!next.packing && next.packed === layerKey
            && (!built.completeLayerPack || next.completeLayerPack === layerKey));
        if (!cut || cut.ready !== cut.target || cut.wanted.size || next.replacementAtlas || !next.nodes.size || !layersReady) return;

        if (built.sea) {
            app.world.setParent(built.sea.entity, root);
            next.sea = built.sea;
            built.sea = null;
        }
        if (built.lakes) {
            for (const lake of built.lakes.each) app.world.setParent(lake.entity, root);
            next.lakes = built.lakes;
            built.lakes = null;
        }
        built.replacementGround = undefined;
        this.destroy(app, built);
        this.syncDrawRootActivity(app, root, true);
        app.pipeline?.demand.request();
        return next;
    }

    private cancelGroundReplacement(app: App, built: Built): void {
        const next = built.replacementGround;
        if (!next) return;
        built.replacementGround = undefined;
        this.destroy(app, next);
    }

    /**
     * Takes a provider that levels other plots than the planet's did. The pages and collision tiles a changed plot reaches are made again from it,
     * each standing until its replacement is ready; the pages asked for before are asked again, so a reply made from the old ground is let go.
     */
    private relevel(app: App, entity: Entity, built: Built, provider: PlanetProvider): void {
        const changed = changedPlanetLevels(levelsOfProvider(built.provider!) ?? [], levelsOfProvider(provider) ?? []);
        built.provider = provider;
        const source = built.source = { ...built.source!, provider };
        if (!changed.length) return;
        if (built.asked.size > 0) built.asked = new Set();
        built.pageWork = undefined;
        built.pageJobs?.clear();
        built.pageReplies?.clear();
        built.rootImages?.clear();
        built.table.markStale((key) => {
            const [face, level, ix, iz] = key.split(':').map(Number) as [number, number, number, number];
            const node = { face, level, ix, iz };
            return changed.some((l) => levelReachesNode(l, source.levels, node, source.radius));
        });
        invalidatePlanetCollision(app, entity, source, changed);
        app.pipeline?.demand.request();
    }

    /** Keep the resident geometry and paint until each page can take its new paint in place. */
    private refreshPaint(built: Built, revision: number): void {
        if (built.painted === revision) return;
        built.painted = revision;
        this.cancelAtlasReplacement(built);
        if (built.asked.size > 0) built.asked = new Set();
        built.pageWork = undefined;
        built.pageJobs?.clear();
        built.pageReplies?.clear();
        built.rootImages?.clear();
        built.table.markStale(() => true);
    }

    /** The stock material: the Planet shader, compiled once. */
    private async stock(app: App): Promise<number> {
        if (this.stock_) return this.stock_;
        const source = await app.getResource(Assets).load<MaterialShaderSource>('material-shader', 'builtin:planet');
        if (getDeviceStatus() !== DeviceStatus.Live) return 0;
        const shader = source.compile([]);
        if (this.stock_) return this.stock_;
        this.stock_ = Material.createFromAsset({
            version: MATERIAL_FORMAT_VERSION, type: 'material', shader: 'builtin:planet', blendMode: BlendMode.None,
            depthTest: true, depthWrite: true, cull: CullMode.Back, properties: {},
        }, shader);
        return this.stock_;
    }

    private async prepare(app: App, built: Built): Promise<void> {
        if (built.pending || getDeviceStatus() !== DeviceStatus.Live || currentPrepareFailure(built)) return;
        built.pending = true;
        const epoch = built.epoch, draws = built.draws, generation = deviceGeneration();
        let mesh = 0, instance = 0;
        let atlas: PlanetAtlas | undefined;
        let assets: AssetsData | undefined;
        try {
            const material = await this.stock(app);
            if (built.epoch !== epoch || built.draws !== draws || deviceGeneration() !== generation
                || getDeviceStatus() !== DeviceStatus.Live) return;
            if (!material) throw new Error('the engine refused the planet material');
            assets = app.getResource(Assets);
            mesh = assets.createMesh(buildPatchMesh(PATCH_CELLS, true));
            if (!mesh) throw new Error('the engine refused the planet mesh');
            atlas = this.createAtlas(app, built.table, built);
            if (!atlas) throw new Error('the engine refused the planet atlases');
            instance = Material.createInstance(material);
            if (!instance) throw new Error('the engine refused the planet material instance');
            const set = (name: string, value: Parameters<typeof Material.setUniform>[2]): void => { Material.setUniform(instance, name, value); };
            this.bindAtlas({ instance }, atlas);
            set('u_planetPages', 1);
            set('u_pageTexels', PAGE_TEXELS);
            set('u_patchCells', PATCH_CELLS);
            set('u_planetRadius', built.data.radius);
            set('u_planetLevels', built.source!.levels);
            set('u_heightRange', { x: built.tree!.minHeight, y: Math.max(built.tree!.maxHeight - built.tree!.minHeight, 1e-6) });
            set('u_lodRange0', built.tree!.range0);
            Object.assign(built, atlas, { mesh, instance });
            built.prepareFailure = undefined;
        } catch (e) {
            if (built.epoch === epoch && built.draws === draws) {
                built.prepareFailure = { generation, size: built.table.atlasSize, reason: e instanceof Error ? e.message : String(e) };
                log.warn('planet', 'preparing the planet draw failed', e);
            }
        } finally {
            built.pending = false;
            if (!built.instance) {
                if (instance) Material.release(instance);
                if (atlas) this.releaseAtlas(atlas);
                if (mesh) assets?.releaseBuiltMesh(mesh);
            }
        }
        if (built.instance) app.pipeline?.demand.request();
    }

    private createAtlas(app: App, table: PageTable, built: Built): PlanetAtlas | undefined {
        const joins = PlanetPageJoins.create(table);
        const [heights = 0, paint = 0] = createPageAtlases(app, 2, table.atlasSize, () => {
            table.clear();
            joins?.clear();
            if (built.table === table) {
                this.forgetAtlasWork(built);
                built.refillRoots = Boolean(built.rootImages?.size);
            }
        }).textures;
        return heights && paint ? { table, heights, paint, joins } : undefined;
    }

    private bindAtlas(built: Pick<Built, 'instance'>, atlas: PlanetAtlas): void {
        Material.setUniform(built.instance, 'u_heightPages', Material.tex(atlas.heights));
        Material.setUniform(built.instance, 'u_paintPages', Material.tex(atlas.paint));
        Material.setUniform(built.instance, 'u_atlasTexels', atlas.table.atlasSize);
        Material.setUniform(built.instance, 'u_planetPageJoins', atlas.joins?.firstRow ?? 0);
    }

    private uploadPage(app: App, atlas: PlanetAtlas, key: string, image: PlanetPagePixels): boolean {
        try {
            return atlas.table.upload(key, image.min, image.max, slot => {
                const [ox, oy] = atlas.table.origin(slot);
                updateTextureSubregion(app.wasmModule, atlas.heights, ox, oy, PAGE_SIDE, PAGE_SIDE, image.heights);
                updateTextureSubregion(app.wasmModule, atlas.paint, ox, oy, PAGE_SIDE, PAGE_SIDE, image.paint);
            }) !== null;
        } catch (error) {
            log.warn('planet', `uploading a page (${key}) failed`, error);
            return false;
        }
    }

    private syncAtlasJoins(app: App, atlas: PlanetAtlas, nodes: ReadonlyMap<string, SphereNode>, levels: number): boolean {
        const joins = atlas.joins;
        if (!joins) return true;
        try {
            joins.sync(nodes, levels, (y, rows, data) =>
                updateTextureSubregion(app.wasmModule, atlas.heights, 0, y, atlas.table.atlasSize, rows, data));
            this.failedJoins_.delete(joins);
            return true;
        } catch (error) {
            if (!this.failedJoins_.has(joins)) {
                this.failedJoins_.add(joins);
                log.warn('planet', 'updating the terrain atlas edge joins failed', error);
            }
            app.pipeline?.demand.request();
            return false;
        }
    }

    private resizeAtlas(app: App, built: Built, size: number): void {
        if (built.refillRoots) return;
        const replacement = built.replacementAtlas;
        if (replacement) {
            if (replacement.table.atlasSize === size && replacement.table.size && built.table.size) return;
            this.cancelAtlasReplacement(built);
        }
        if (built.table.atlasSize === size) {
            built.refusedAtlas = undefined;
            return;
        }
        if (built.pending) return;
        if (!built.instance) {
            built.table = new PageTable(size);
            return;
        }
        const roots = built.rootImages;
        if (!roots || roots.size !== FACES.length || getDeviceStatus() !== DeviceStatus.Live) return;
        const generation = deviceGeneration();
        if (built.refusedAtlas?.size === size && built.refusedAtlas.generation === generation) return;

        // Build the replacement's complete surface while the old atlas still backs the draws.
        let atlas: PlanetAtlas | undefined;
        try {
            atlas = this.createAtlas(app, new PageTable(size), built);
            if (!atlas) throw new Error('the engine refused the replacement atlas');
            for (const [key, image] of roots) {
                if (!this.uploadPage(app, atlas, key, image)) throw new Error('the replacement atlas cannot fit the coarse pages');
            }
        } catch (e) {
            if (atlas) this.releaseAtlas(atlas);
            built.refusedAtlas = { size, generation };
            log.warn('planet', `replacing the atlas at ${size} texels failed`, e);
            return;
        }
        built.refusedAtlas = undefined;
        // Keep the current draw cut while the requested atlas streams its own cut.
        // The requests describe the unchanged terrain source and can feed either atlas.
        if (built.visibleCut?.nodes.size) built.replacementAtlas = atlas;
        else this.useAtlas(app, built, atlas);
    }

    private useAtlas(app: App, built: Built, atlas: PlanetAtlas): void {
        const old = { table: built.table, heights: built.heights, paint: built.paint };
        built.replacementAtlas = undefined;
        this.forgetAtlasView(built);
        this.bindAtlas(built, atlas);
        Object.assign(built, atlas);
        this.releaseAtlas(old);
        app.pipeline?.demand.request();
    }

    private cancelAtlasReplacement(built: Built): void {
        if (!built.replacementAtlas) return;
        this.releaseAtlas(built.replacementAtlas);
        built.replacementAtlas = undefined;
    }

    private eye(app: App, centre: Vec3, tree: SphereTreeParams): [number, number, number] {
        const view = renderViewpoint(app);
        if (!view) return [0, tree.radius + tree.maxHeight * 2, 0];
        const { x, y, z } = view.position;
        const local = { x: x - centre.x, y: y - centre.y, z: z - centre.z };
        const radius = tree.radius + tree.maxHeight;
        const distance = orthographicLodDistance(view.orthoHalfHeight);
        const eye = !view.perspective && distance !== undefined && radius > 0
            ? orthographicSphereEye(local, view.forward, radius, distance, view.orthoHalfDepth) : local;
        return [eye.x, eye.y, eye.z];
    }

    private cutOf(built: Built, eye: readonly [number, number, number], table: PageTable): NonNullable<Built['cut']> {
        const tree = built.tree!;
        const levels = built.source!.levels;
        const requestedFinest = Math.max(0, levels - this.quality_.planetDrawLevels);
        const budget = Math.floor(table.capacity * PAGE_SHARE);
        const previous = built.cut;
        if (previous && previous.tree === tree && previous.budget === budget && previous.requestedFinest === requestedFinest && previous.held === built.fit
            && previous.eye[0] === eye[0] && previous.eye[1] === eye[1] && previous.eye[2] === eye[2]) return previous;
        const fit = fitSphereRange(tree, eye, levels, requestedFinest, budget, built.fit);
        const cut = { tree, eye, levels, budget, requestedFinest, held: built.fit, ...fit };
        built.fit = cut.share;
        built.cut = cut;
        return cut;
    }

    /** Chooses the nodes for the eye, makes the pages they want within the budget, and places the nodes. */
    private draw(app: App, entity: Entity, built: Built, centre: Vec3): void {
        if (getDeviceStatus() !== DeviceStatus.Live) return;
        if (built.refillRoots || (built.table.size === 0 && built.rootImages?.size)) {
            // Restore the displayed atlas first. An atlas resize can resume
            // once the planet has a complete coarse cut again.
            this.cancelAtlasReplacement(built);
            built.refillRoots = false;
            for (const [key, image] of built.rootImages ?? []) {
                if (built.table.get(key)) continue;
                if (!this.uploadPage(app, built, key, image)) {
                    built.refillRoots = true;
                    break;
                }
            }
            app.pipeline?.demand.request();
        }
        const replacement = built.replacementAtlas;
        const atlas = replacement ?? built;
        const table = atlas.table;
        const tree = built.tree!;
        const eye = this.eye(app, centre, tree);
        const cut = this.cutOf(built, eye, table);
        table.tick();

        const pageCut = resolvePlanetPageCut(table, cut, built.pageCut ??= {}, !replacement);
        built.wanted.clear();
        for (const [key, node] of pageCut.wanted) {
            if (!built.refillRoots || !built.rootImages?.has(key)) built.wanted.set(key, node);
        }
        // The old draw still names its atlas slots until the new pages and their joins are ready together.
        if (replacement && pageCut.ready === pageCut.target && pageCut.wanted.size === 0
            && this.syncAtlasJoins(app, replacement, pageCut.target, cut.levels)) {
            this.useAtlas(app, built, replacement);
        }
        const previous = built.visibleCut?.nodes.size ? built.visibleCut : undefined;
        let view = previous && (built.replacementAtlas || canHoldPlanetPageCut(table, pageCut, previous, eye)) ? previous : {
            nodes: pageCut.ready, eye, range0: pageCut.range0,
            lodRadius: sphereLodRadius(tree, Math.hypot(...eye)),
        };
        // A distant jump can need the coarsest cut even when none of its pages were visible.
        for (const key of pageCut.roots.keys()) table.touch(key);
        if (!built.replacementAtlas) for (const key of view.nodes.keys()) table.touch(key);
        if (pageCut.ready !== pageCut.target) for (const key of pageCut.target.keys()) table.touch(key);
        if (view.nodes !== pageCut.ready) for (const key of pageCut.ready.keys()) table.touch(key);
        this.makePages(app, entity, built, eye, pageCut.target.size, pageCut.roots, atlas);
        this.pack(app, built);
        this.setGroundCentre(built, centre);
        // A rejected join upload leaves the previous rows intact. Keep their
        // mesh, page slots and morph parameters together until a cut can draw.
        const joined = !built.replacementAtlas && this.syncAtlasJoins(app, built, view.nodes, cut.levels);
        if (!joined) {
            if (previous || ![...pageCut.roots.keys()].every(key => table.get(key))) return;
            // With no previous draw, the complete set of equal-level roots
            // needs no edge records and can cover the planet during the retry.
            view = { ...view, nodes: pageCut.roots };
        }
        const set = (name: string, value: Parameters<typeof Material.setUniform>[2]): void => { Material.setUniform(built.instance, name, value); };
        set('u_planetPageJoins', joined ? built.joins?.firstRow ?? 0 : 0);
        set('u_lodRange0', view.range0);
        set('u_terrainLodRadius', view.lodRadius);
        // Not the pass's camera: a shadow is drawn from the light, and its ground must be the one the eye sees.
        set('u_terrainEye', { x: view.eye[0], y: view.eye[1], z: view.eye[2], w: 1 });
        const d = built.data;
        for (const [i, c] of [d.layerColor0, d.layerColor1, d.layerColor2, d.layerColor3].entries()) set(`u_tint${i}`, { x: c.r, y: c.g, z: c.b, w: c.a });
        set('u_tintLayers', d.tintLayers ? 1 : 0);
        set('u_macroVariation', d.macroVariation);
        this.place(app, built.drawRoot!, built, view.nodes);
        built.table.publishDrawn(view.nodes);
        built.visibleCut = view;
    }

    private setGroundCentre(built: Built, centre: Vec3): void {
        const o = renderOrigin();
        const x = centre.x - o.x, y = centre.y - o.y, z = centre.z - o.z;
        const scale = Math.fround(Math.max(built.data.macroScale, 1));
        const last = built.renderCentre;
        if (last && last.x === x && last.y === y && last.z === z && built.renderMacroScale === scale) return;
        built.renderCentre = { x, y, z };
        built.renderMacroScale = scale;
        const material = built.instance;
        Material.setUniform(material, 'u_planetCenter', { x, y, z, w: 0 });
        this.setLayerPhases(built);
        Material.setUniform(material, 'u_macroScale', scale);
        for (const [octave, frequency, bias] of [
            ['Coarse', 1, 0], ['Fine', Math.fround(PLANET_MACRO_FINE_SCALE), PLANET_MACRO_FINE_OFFSET],
        ] as const) {
            // Keep the lattice fractions and the periodic part of the hash before narrowing the planet's position to float.
            const at = [x, y, z].map(value => -value / scale * frequency + bias);
            const cells = at.map(Math.floor);
            const [u, v, w] = at.map((value, axis) => value - cells[axis]!);
            const [a, b, c] = PLANET_MACRO_HASH_SCALE.map((value, axis) => {
                const phase = cells[axis]! * Math.fround(value);
                return phase - Math.floor(phase);
            });
            Material.setUniform(material, `u_planetMacro${octave}Uv`, { x: u!, y: v!, z: w!, w: 0 });
            Material.setUniform(material, `u_planetMacro${octave}Hash`, { x: a!, y: b!, z: c!, w: 0 });
        }

        const radius = built.data.radius;
        const distance = Math.hypot(x, y, z);
        // Above this radius world-space float coordinates start losing millimetres.
        // Only views near the surface need a second reference point.
        if (radius < 65536 || Math.abs(distance - radius) > radius * 0.5) {
            Material.setUniform(material, 'u_planetAnchor', { x: 0, y: 0, z: 0, w: 0 });
            return;
        }
        const nx = -x / distance, ny = -y / distance, nz = -z / distance;
        Material.setUniform(material, 'u_planetAnchor', { x: nx, y: ny, z: nz, w: 1 });
        const altitude = radius - distance;
        Material.setUniform(material, 'u_planetAnchorPosition', { x: nx * altitude, y: ny * altitude, z: nz * altitude, w: 0 });
        for (let face = 0; face < FACES.length; face++) {
            const uv = facePlace(face, nx, ny, nz);
            if (!uv) continue;
            const u = Math.fround(uv.u), v = Math.fround(uv.v);
            Material.setUniform(material, `u_planetAnchorFace${face}`, { x: u, y: v, z: uv.u - u, w: uv.v - v });
        }
    }

    private setSeaCentre(sea: NonNullable<Built['sea']>, centre: Vec3, waveLength: number): void {
        sea.centre = centre;
        // Use the same origin as the nodes' boxes, subtracting before the uniform is narrowed to float.
        const o = renderOrigin();
        const relative = { x: centre.x - o.x, y: centre.y - o.y, z: centre.z - o.z };
        const last = sea.frame;
        if (last && last.waveLength === waveLength && last.centre.x === relative.x
                 && last.centre.y === relative.y && last.centre.z === relative.z) return;
        sea.frame = { centre: relative, waveLength };
        const { material } = sea;
        const { warpFoam, waves, fifthWave, ripples } = planetSeaWavePhases(relative, waveLength);
        Material.setUniform(material, 'u_planetCenter', { ...relative, w: 1 });
        Material.setUniform(material, 'u_seaWarpFoamPhase', warpFoam);
        Material.setUniform(material, 'u_seaWavePhase', waves);
        Material.setUniform(material, 'u_seaWavePhaseFifth', fifthWave);
        ripples.forEach((phase, i) => Material.setUniform(material, `u_seaRipplePhase${i}`, phase));
    }

    private acquireSeaMesh(assets: AssetsData, cap: boolean): SeaMesh | null {
        let meshes = this.seaMeshes_.get(assets);
        if (!meshes) {
            meshes = new Map();
            this.seaMeshes_.set(assets, meshes);
        }
        const existing = meshes.get(cap);
        if (existing) {
            existing.users++;
            return existing;
        }
        const handle = assets.createMesh(buildSphereMesh(SEA_RINGS, SEA_SEGMENTS, cap ? SEA_CAP_RINGS : 1));
        if (!handle) return null;
        const mesh: SeaMesh = {
            handle, users: 1,
            release() {
                if (--mesh.users > 0) return;
                meshes.delete(cap);
                assets.releaseBuiltMesh(handle);
            },
        };
        meshes.set(cap, mesh);
        return mesh;
    }

    /** The sea: a sphere at the sea level standing at the planet, made when the planet has one and let go when it has not. */
    private keepSea(app: App, entity: Entity, drawRoot: Entity, built: Built, centre: Vec3): void {
        const d = built.data;
        if (!d.sea || !app.hasResource(Assets)) {
            built.seaFailedOn = undefined;
            built.seaLoading = undefined;
            this.dropSea(app, built);
            return;
        }
        if (!built.sea) {
            const device = deviceGeneration();
            if (built.seaLoading || built.seaFailedOn === device || getDeviceStatus() !== DeviceStatus.Live) return;
            const current = (): boolean => built.seaLoading === loading && this.planets_?.built_.get(entity) === built;
            const loading: Promise<void> = this.makeSea(app, entity, drawRoot, built, current).catch((error: unknown) => {
                if (!current()) return;
                built.seaFailedOn = device;
                log.warn('planet', 'Could not make the sea', error);
            }).finally(() => {
                if (current()) built.seaLoading = undefined;
            });
            built.seaLoading = loading;
            return;
        }
        this.updateSea(app, built.sea, d, centre);
    }

    private updateSea(app: App, sea: NonNullable<Built['sea']>, d: PlanetData, centre: Vec3): void {
        const world = app.world;
        this.setSeaCentre(sea, centre, d.seaWaveLength);
        const r = d.radius + d.seaLevel;
        // A live waterline or shallow-depth edit can make the uniform mesh too coarse.
        // Keep the denser mesh for the rest of this sea's lifetime.
        if (!sea.cap && needsSeaCap(r, d.seaShallowDepth)) {
            const assets = app.getResource(Assets);
            const mesh = this.acquireSeaMesh(assets, true);
            if (mesh) {
                world.update(sea.entity, MeshRenderer, renderer => { renderer.mesh = mesh.handle; });
                sea.mesh.release();
                sea.mesh = mesh;
                sea.cap = true;
            }
        }
        const t = world.get(sea.entity, Transform) as TransformData;
        if (t.scale.x !== r) world.insert(sea.entity, Transform, { ...t, scale: { x: r, y: r, z: r } });
        const c = d.seaColor;
        Material.setUniform(sea.material, 'u_seaColor', { x: c.r, y: c.g, z: c.b, w: 1 });
        Material.setUniform(sea.material, 'u_seaOpacity', d.seaOpacity);
        Material.setUniform(sea.material, 'u_seaShallowColor', { x: d.seaShallowColor.r, y: d.seaShallowColor.g, z: d.seaShallowColor.b, w: d.seaShallowColor.a });
        Material.setUniform(sea.material, 'u_seaRadius', r);
        Material.setUniform(sea.material, 'u_waveLength', d.seaWaveLength);
        Material.setUniform(sea.material, 'u_waveSteepness', d.seaWaveSteepness);
        Material.setUniform(sea.material, 'u_ripples', d.seaRipples);
        Material.setUniform(sea.material, 'u_shallowDepth', d.seaShallowDepth);
    }

    /** Makes the sea: the sphere, a material on the Planet Sea shader that blends over what is under it and is hidden by what is nearer, and the entity. */
    private async makeSea(app: App, entity: Entity, drawRoot: Entity, built: Built, current: () => boolean): Promise<void> {
        const world = app.world, assets = app.getResource(Assets);
        const source = await assets.load<MaterialShaderSource>('material-shader', 'builtin:planet-sea');
        if (!current() || !world.valid(drawRoot) || !world.tryGet(entity, Planet)?.sea
            || !app.hasResource(Assets) || app.getResource(Assets) !== assets || getDeviceStatus() !== DeviceStatus.Live) return;
        const transform = world.tryGet(entity, Transform);
        if (!transform) return;
        const cap = needsSeaCap(built.data.radius + built.data.seaLevel, built.data.seaShallowDepth);
        const mesh = this.acquireSeaMesh(assets, cap);
        if (!mesh) throw new Error('The graphics device refused the sea mesh');
        let base = 0, material = 0;
        try {
            base = Material.createFromAsset({
                version: MATERIAL_FORMAT_VERSION, type: 'material', shader: 'builtin:planet-sea', blendMode: BlendMode.Normal,
                depthTest: true, depthWrite: false, cull: CullMode.None, properties: { u_surfaceDepth: 1 },
            }, source.compile([]));
            material = base ? Material.createInstance(base) : 0;
            if (!material) throw new Error('The graphics device refused the sea material');

            const e = world.spawn('PlanetSea');
            world.insert(e, RuntimeOnly);
            world.insert(e, Transform, {});
            // Both sides: from under the water its surface is seen from inside the sphere.
            world.insert(e, MeshRenderer, { mesh: mesh.handle, material, lit: true, opaque: false, cullBackfaces: false, castShadows: false, color: { r: 1, g: 1, b: 1, a: 1 } } as Partial<MeshRendererData>);
            world.setParent(e, drawRoot);
            const centre = renderWorldPosition(world, entity, transform);
            built.sea = { entity: e, mesh, material, base, cap, centre };
        } finally {
            if (!built.sea) {
                if (material) Material.release(material);
                if (base) Material.release(base);
                mesh.release();
            }
        }
        this.updateSea(app, built.sea, built.data, built.sea.centre);
        app.pipeline?.demand.request();
    }

    /** The lakes: made when the planet's provider has some over its sea, made again when what they stand on changes, let go with the planet. */
    private keepLakes(app: App, entity: Entity, drawRoot: Entity, built: Built, centre: Vec3): void {
        const d = built.data, provider = built.provider;
        const key = provider?.lakes && app.hasResource(Assets) ? `${provider.id}|${d.seed}|${d.generatorVersion}|${d.radius}|${d.sea ? d.seaLevel : -Infinity}` : '';
        if (built.lakes && built.lakes.key !== key) this.dropLakes(app, built);
        if (!key) { built.lakesFailedOn = undefined; return; }
        if (!built.lakes) {
            const device = deviceGeneration();
            if (built.lakesLoading || built.lakesFailedOn === device || getDeviceStatus() !== DeviceStatus.Live) return;
            const current = (): boolean => built.lakesLoading === loading && this.planets_?.built_.get(entity) === built;
            const loading: Promise<void> = this.makeLakes(app, entity, drawRoot, built, key, current).catch((error: unknown) => {
                if (!current()) return;
                built.lakesFailedOn = device;
                log.warn('planet', 'Could not make the lakes', error);
            }).finally(() => {
                if (current()) built.lakesLoading = undefined;
            });
            built.lakesLoading = loading;
            return;
        }
        this.updateLakes(built.lakes, d, centre);
    }

    private updateLakes(lakes: Lakes, d: PlanetData, centre: Vec3): void {
        const c = d.seaColor;
        for (const lake of lakes.each) {
            const o = renderOrigin();
            const relative = { x: centre.x - o.x, y: centre.y - o.y, z: centre.z - o.z };
            const last = lake.frame;
            if (!last || last.waveLength !== d.seaWaveLength || last.centre.x !== relative.x || last.centre.y !== relative.y || last.centre.z !== relative.z) {
                lake.frame = { centre: relative, waveLength: d.seaWaveLength };
                const { warpFoam, waves, fifthWave, ripples } = planetSeaWavePhases(relative, d.seaWaveLength);
                Material.setUniform(lake.material, 'u_planetCenter', { ...relative, w: 1 });
                Material.setUniform(lake.material, 'u_seaWarpFoamPhase', warpFoam);
                Material.setUniform(lake.material, 'u_seaWavePhase', waves);
                Material.setUniform(lake.material, 'u_seaWavePhaseFifth', fifthWave);
                ripples.forEach((phase, i) => Material.setUniform(lake.material, `u_seaRipplePhase${i}`, phase));
            }
            Material.setUniform(lake.material, 'u_seaColor', { x: c.r, y: c.g, z: c.b, w: 1 });
            Material.setUniform(lake.material, 'u_seaOpacity', d.seaOpacity);
            Material.setUniform(lake.material, 'u_seaShallowColor', { x: d.seaShallowColor.r, y: d.seaShallowColor.g, z: d.seaShallowColor.b, w: d.seaShallowColor.a });
            Material.setUniform(lake.material, 'u_seaRadius', lake.radius);
            Material.setUniform(lake.material, 'u_waveLength', d.seaWaveLength);
            Material.setUniform(lake.material, 'u_waveSteepness', d.seaWaveSteepness);
            Material.setUniform(lake.material, 'u_ripples', d.seaRipples);
            Material.setUniform(lake.material, 'u_shallowDepth', d.seaShallowDepth);
        }
    }

    /** Makes the lakes: a disc of the sea's shader in each hollow the provider fills, standing at its middle under the planet's draw root. */
    private async makeLakes(app: App, entity: Entity, drawRoot: Entity, built: Built, key: string, current: () => boolean): Promise<void> {
        const world = app.world, assets = app.getResource(Assets), d = built.data;
        const all = await built.provider!.lakes!(d.seed, d.generatorVersion, d.radius);
        const source = await assets.load<MaterialShaderSource>('material-shader', 'builtin:planet-sea');
        if (!current() || !world.valid(drawRoot)
            || !app.hasResource(Assets) || app.getResource(Assets) !== assets || getDeviceStatus() !== DeviceStatus.Live) return;
        // Water below the sea is the sea's.
        const found = all.filter((lake) => !d.sea || lake.level > d.seaLevel);
        const lakes: Lakes = { key, found, assets, base: 0, each: [] };
        try {
            if (found.length) {
                lakes.base = Material.createFromAsset({
                    version: MATERIAL_FORMAT_VERSION, type: 'material', shader: 'builtin:planet-sea', blendMode: BlendMode.Normal,
                    depthTest: true, depthWrite: false, cull: CullMode.None, properties: { u_surfaceDepth: 1 },
                }, source.compile([]));
                if (!lakes.base) throw new Error('The graphics device refused the lake material');
            }
            for (const lake of found) {
                const radius = d.radius + lake.level;
                const mesh = assets.createMesh(buildLakeMesh(lake, radius));
                if (!mesh) throw new Error('The graphics device refused a lake mesh');
                const material = Material.createInstance(lakes.base);
                if (!material) { assets.releaseBuiltMesh(mesh); throw new Error('The graphics device refused a lake material'); }
                const e = world.spawn('PlanetLake');
                world.insert(e, RuntimeOnly);
                const [x, y, z] = lake.direction;
                world.insert(e, Transform, { position: { x: x * radius, y: y * radius, z: z * radius } });
                world.insert(e, MeshRenderer, { mesh, material, lit: true, opaque: false, cullBackfaces: false, castShadows: false, color: { r: 1, g: 1, b: 1, a: 1 } } as Partial<MeshRendererData>);
                world.setParent(e, drawRoot);
                lakes.each.push({ entity: e, mesh, material, radius });
            }
        } catch (error) {
            this.releaseLakes(app, lakes);
            throw error;
        }
        built.lakes = lakes;
        this.updateLakes(lakes, d, renderWorldPosition(world, entity, world.get(entity, Transform)));
        app.pipeline?.demand.request();
    }

    private releaseLakes(app: App, lakes: Lakes): void {
        for (const lake of lakes.each) {
            if (app.world.valid(lake.entity)) app.world.despawn(lake.entity);
            lakes.assets.releaseBuiltMesh(lake.mesh);
            Material.release(lake.material);
        }
        if (lakes.base) Material.release(lakes.base);
        lakes.each = [];
    }

    private dropLakes(app: App, built: Built): void {
        built.lakesLoading = undefined;
        if (!built.lakes) return;
        this.releaseLakes(app, built.lakes);
        built.lakes = null;
    }

    private dropSea(app: App, built: Built): void {
        if (!built.sea) return;
        if (app.world.valid(built.sea.entity)) app.world.despawn(built.sea.entity);
        built.sea.mesh.release();
        Material.release(built.sea.material);
        Material.release(built.sea.base);
        built.sea = null;
    }

    private setLayerPhases(built: Built): void {
        const { renderCentre, layerTiles } = built;
        if (!renderCentre || !layerTiles?.length) return;
        bindLayerRepeatPhases(built.instance, { x: -renderCentre.x, y: -renderCentre.y, z: -renderCentre.z }, layerTiles);
    }

    /** Packs the layers into the arrays the material reads, when what they name changed: the ground keeps the arrays it has until the new ones are made. */
    private pack(app: App, built: Built): void {
        void refreshGroundLayers(app, built, this.layerRevisions_, MAX_LAYERS, 'planet', (ground, tiles) => {
            ground.layerTiles = tiles.length > 0 ? tiles : undefined;
            this.setLayerPhases(ground);
        });
    }

    /** Whether a worker makes this planet's pages: its provider can be loaded in one, and so can whatever paints its ground. */
    private pagesAway(app: App, entity: Entity, src: PlanetPageSource): boolean {
        if (!planPool() || !src.provider.workerSource) return false;
        const registry = app.hasResource(PlanetRegistryRes) ? app.getResource(PlanetRegistryRes) : null;
        // A painter that only the main thread can run (a world with no plan a worker could make) keeps its pages here.
        return !(registry?.paintOf(entity) && !registry.remotePaintOf(entity));
    }

    /** One node's page: made by a worker when the planet's provider can be loaded in one, here when it cannot. */
    private pageOf(app: App, entity: Entity, src: PlanetPageSource, node: SphereNode): Promise<PageImage> {
        const pool = planPool()!;
        const provider = src.provider;
        const remote = (app.hasResource(PlanetRegistryRes) ? app.getResource(PlanetRegistryRes) : null)?.remotePaintOf(entity) ?? null;
        // A page can be made by any worker that makes the ground, so the pages under the eye (all on one face) are spread over them, and asked
        // for as urgent: on the one worker its face named, in line behind the world's plants, the ground stayed at its coarsest.
        const worker = workerLane(pool, (node.ix * 73856093) ^ (node.iz * 19349663) ^ (node.level * 83492791) ^ node.face, true);
        const keys = remote ? [...remote.keys] : null;
        const request: PageRequest = {
            id: 0, type: 'page', node, levels: src.levels, radius: src.radius, minHeight: src.minHeight, maxHeight: src.maxHeight,
            provider: { source: provider.workerSource!, seed: src.seed, version: src.version, world: src.world, ...(levelsOfProvider(provider) ? { levels: levelsOfProvider(provider) } : {}) },
            paintKeys: keys, specs: keys ? keys.map((k, f) => (firstSend(worker, k) ? remote!.spec(f) as PageRequest['specs'][number] : null)) : [],
        };
        return pool.run<PageImage>(worker, request as unknown as Record<string, unknown>, [], true).catch((e: unknown) => {
            if (keys) for (const k of keys) forgetSent(worker, k);
            throw e;
        });
    }

    private orderPageWork(built: Built, eye: readonly [number, number, number]) {
        let tree: SphereTreeParams | undefined;
        let centres = built.requestCentres;
        // The eye moves while pages wait. Their centres are fixed in planet space.
        return orderPageRequests(built.wanted, built.asked, (node, key) => {
            if (!tree || !centres) {
                tree = built.tree!;
                const levels = built.source!.levels;
                if (!centres || centres.radius !== tree.radius || centres.levels !== levels) {
                    built.requestCentres = centres = { radius: tree.radius, levels, points: new Map() };
                }
            }
            let point = centres.points.get(key);
            if (!point) {
                // Limit the cache to one atlas worth of centres while travelling across the planet.
                if (centres.points.size >= built.table.capacity) centres.points.clear();
                point = nodePoint(tree, centres.levels, node, 0.5, 0.5, 0);
                centres.points.set(key, point);
            }
            return Math.hypot(point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]);
        }, built.pageCut?.selection?.cut.stages);
    }

    /** Makes the wanted pages, coarse and near first, for as long as the frame can spare. */
    private makePages(app: App, entity: Entity, built: Built, eye: [number, number, number], chosen: number,
                      roots?: ReadonlyMap<string, SphereNode>, atlas: PlanetAtlas = built): void {
        const bakes = bakesOf(app);
        const replies = built.pageReplies, asked = built.asked;
        discardUnwantedPageReplies(replies, asked, built.wanted);
        if (built.wanted.size === 0) {
            built.pageWork = undefined;
            built.pageJobs?.clear();
            built.requestCentres?.points.clear();
            bakes.mark(built, 'Building the planet', 1);
            return;
        }
        const src = built.source!;
        let made = 0;
        const store = (key: string, image: PageImage): boolean => {
            if (!this.uploadPage(app, atlas, key, image)) return false;
            if (roots?.has(key)) {
                const { heights, paint, min, max } = image;
                (built.rootImages ??= new Map()).set(key, { heights, paint, min, max });
            }
            // The final page can be ready before the camera sees any work outstanding.
            app.pipeline?.demand.request();
            return true;
        };
        if (replies?.size) {
            if (getDeviceStatus() !== DeviceStatus.Live) return;
            if (!uploadPageReplies(replies, asked, built.wanted, store, () => bakes.hasTime(built))) {
                bakes.mark(built, 'Building the planet', chosen / (chosen + built.wanted.size || 1));
                return;
            }
        }
        const epoch = built.epoch, draws = built.draws, painted = built.painted;
        const limit = RuntimeConfig.terrainPagesInFlight;
        const pending = () => built.pageRequestsInFlight + (replies?.size ?? 0);
        const reserve = pageRequestReserve(pending(), limit, asked, built.wanted);
        if (built.pageWork && !built.wanted.has(built.pageWork.key)) built.pageWork = undefined;
        for (const key of built.pageJobs?.keys() ?? []) {
            if (!built.wanted.has(key)) built.pageJobs!.delete(key);
        }
        const away = !built.pageWork && reserve === 0 && this.pagesAway(app, entity, src);
        const requestLimit = limit + reserve;
        const request = (key: string, result: Promise<PageImage | WorkJob<PageImage>>): void => {
            asked.add(key);
            built.pageRequestsInFlight++;
            const settle = (): boolean => {
                built.pageRequestsInFlight--;
                return built.asked === asked && built.epoch === epoch && built.draws === draws && built.painted === painted
                    && !!built.heights && built.wanted.has(key);
            };
            void result.then((page) => {
                // A completed page for an old cut must not displace the current cut's resident pages.
                if (!settle()) {
                    asked.delete(key);
                    return;
                }
                if ('next' in page) {
                    asked.delete(key);
                    (built.pageJobs ??= new Map()).set(key, page);
                } else {
                    (built.pageReplies ??= new Map()).set(key, page);
                }
            }, (e) => {
                asked.delete(key);
                if (settle()) log.warn('planet', `the provider failed a page (${key})`, e);
            });
        };
        let order: ReturnType<PlanetPlugin['orderPageWork']> | undefined;
        for (;;) {
            if (!built.pageWork) {
                const ready = built.pageJobs?.entries().next();
                if (ready && !ready.done) {
                    const [key, job] = ready.value;
                    built.pageJobs!.delete(key);
                    built.pageWork = { key, job };
                } else {
                    if (pending() >= requestLimit) break;
                    const { value: next, done } = (order ??= this.orderPageWork(built, eye)).next();
                    if (done) break;
                    if (away) { request(next.key, this.pageOf(app, entity, src, next.node)); continue; }
                    const job = preparePlanetPage(src, next.node);
                    if (job instanceof Promise) { request(next.key, job); continue; }
                    built.pageWork = { key: next.key, job };
                }
            }
            const work = built.pageWork;
            if (!work.image) {
                try {
                    const progress = work.job.next();
                    if (progress.done) work.image = progress.value;
                } catch (e) {
                    built.pageWork = undefined;
                    log.warn('planet', `encoding a page (${work.key}) failed`, e);
                    break;
                }
            }
            if (work.image) {
                if (!store(work.key, work.image)) break;
                built.wanted.delete(work.key);
                built.pageWork = undefined;
                made++;
            }
            if (!bakes.hasTime(built)) break;
        }
        // How much of what the eye wants is there. Pages made by a worker land between frames, so the ones made in this frame say nothing of it.
        const wanting = built.wanted.size;
        bakes.mark(built, 'Building the planet', away ? chosen / (chosen + wanting || 1) : made === 0 ? 0 : 1 - built.wanted.size / (built.wanted.size + made));
    }

    /** A resident page belongs to one node. Repainting can update its height range in place. */
    private pageBox(page: Page, tree: SphereTreeParams, levels: number, node: SphereNode): PlanetPageBox {
        const { min, max } = page;
        const { radius } = tree;
        const previous = this.pageBoxes_.get(page);
        if (previous && previous.radius === radius && previous.levels === levels && previous.min === min && previous.max === max) return previous;

        const { lo, hi } = nodeHeightBox(radius, min, max, levels, node);
        // Transform stores float32. Cache the same values the registry will read back.
        const f32 = Math.fround;
        const box = {
            radius, levels, min, max,
            position: { x: f32(lo[0]!), y: f32(lo[1]!), z: f32(lo[2]!) },
            scale: {
                x: f32(Math.max(hi[0]! - lo[0]!, 1e-3)),
                y: f32(Math.max(hi[1]! - lo[1]!, 1e-3)),
                z: f32(Math.max(hi[2]! - lo[2]!, 1e-3)),
            },
        };
        this.pageBoxes_.set(page, box);
        return box;
    }

    /** Puts a node entity on each node drawn (reusing the ones it had), and takes the rest away. */
    private place(app: App, drawRoot: Entity, built: Built, drawn: ReadonlyMap<string, SphereNode>): void {
        const world = app.world, tree = built.tree!, levels = built.source!.levels;
        const placement = this.placementTracker_.capture(app, drawn, built.table, drawRoot, built.mesh, built.instance);
        if (this.placementTracker_.canReuse(app, built.nodes, built.placement, placement)) {
            built.placement = placement;
            return;
        }
        if (built.edges?.drawn !== drawn) built.edges = { drawn, values: new Map() };
        const edges = built.edges.values;

        for (const [key, e] of built.nodes) {
            if (drawn.has(key)) continue;
            built.nodes.delete(key);
            if (!world.valid(e)) continue;
            const mr = world.tryGet(e, MeshRenderer);
            if (mr?.enabled) world.insert(e, MeshRenderer, { ...mr, enabled: false });
            built.spare.push(e);
        }
        for (const [key, n] of drawn) {
            const page = built.table.get(key)!;
            let e = built.nodes.get(key);
            if (e === undefined || !world.valid(e)) {
                e = built.spare.pop();
                if (e === undefined || !world.valid(e)) {
                    e = world.spawn('PlanetNode');
                    world.insert(e, RuntimeOnly);
                    world.insert(e, Transform, {});
                    world.setParent(e, drawRoot);
                }
                built.nodes.set(key, e);
            }
            const [ox, oy] = built.table.origin(page.slot);
            // The tint names the page, the level and the face, and the node's place on its face (see the Planet shader's hook).
            const r = (ox + 0.5) / built.table.atlasSize;
            const g = (oy + 0.5) / built.table.atlasSize;
            let edgeMorph = edges.get(key);
            if (edgeMorph === undefined) {
                edgeMorph = sphereEdgeMorph(levels, n, drawn);
                edges.set(key, edgeMorph);
            }
            // Drawn nodes are limited by quality from the root down, regardless of the tree's absolute depth.
            const depth = levels - 1 - n.level;
            const b = depth + 1 + 16 * n.face + 128 * edgeMorph;
            const a = n.ix * 2048 + n.iz + 1;
            const { position, scale } = this.pageBox(page, tree, levels, n);
            const t = world.get(e, Transform) as TransformData;
            if (t.position.x !== position.x || t.position.y !== position.y || t.position.z !== position.z || t.scale.x !== scale.x || t.scale.y !== scale.y || t.scale.z !== scale.z) {
                world.insert(e, Transform, { ...t, position: { ...position }, scale: { ...scale } });
            }
            syncPageMesh(world, e, built.mesh, built.instance, r, g, b, a);
        }
        built.placement = placement;
    }

    private publishSurface(app: App, registry: PlanetRegistry, entity: Entity, built: Built, source: PlanetPageSource, at: Vec3): void {
        registry.planets.set(entity, {
            groundGeneration: built.epoch,
            ...(built.lakes ? { lakes: built.lakes.found } : {}),
            ...(built.data.sea ? { sea: { level: built.data.seaLevel, color: [built.data.seaColor.r, built.data.seaColor.g, built.data.seaColor.b] as const } } : {}),
            centre: [at.x, at.y, at.z], radius: built.data.radius, gravity: built.data.gravity,
            height: (dx, dy, dz) => samplePlanetPoint(source, dx, dy, dz)?.heights[0] ?? null,
            paint: (dx, dy, dz) => { const got = samplePlanetPoint(source, dx, dy, dz); return got?.paint ? Array.from(got.paint.subarray(0, 4)) : null; },
            sampleMany: (directions, count) => {
                const got = source.provider.sample({ world: source.world, seed: source.seed, version: source.version, radius: source.radius, directions, count });
                return got instanceof Promise ? null : got;
            },
            worker: source.provider.workerSource ? { source: source.provider.workerSource, seed: source.seed, version: source.version, world: source.world, ...(levelsOfProvider(source.provider) ? { levels: levelsOfProvider(source.provider) } : {}) } : null,
            fieldNames: source.provider.fields ?? [],
            fieldsAt: source.provider.fields ? (dx, dy, dz) => { const got = samplePlanetPoint(source, dx, dy, dz); return got?.fields ? Array.from(got.fields) : null; } : null,
            layers: built.data.layers.map((ref, i) => (ref.split('/').pop() ?? '').replace(/\.[^.]*$/, '') || `layer${i}`),
        });
        updatePlanetCollision(app, entity, source, built.epoch, built.data, at);
    }

    /** Keep resident pages for a hidden planet, while withdrawing its world queries and colliders. */
    private syncActivity(app: App, planets: Planets, registry: PlanetRegistry): void {
        const { world } = app;
        for (const [entity, built] of planets.built_) {
            if (built.drawRoot === undefined) continue;
            const active = world.isEntityActive(entity) && world.has(entity, Planet) && world.has(entity, Transform);
            if (!active) {
                if (registry.planets.delete(entity)) removePlanetCollision(app, entity);
            } else if (!registry.planets.has(entity) && built.source) {
                const transform = world.tryGet(entity, Transform);
                if (transform) this.publishSurface(app, registry, entity, built, built.source, renderWorldPosition(world, entity, transform));
            }
            this.syncDrawRootActivity(app, built.drawRoot, active && registry.planets.has(entity));
        }
    }

    private syncDrawRootActivity(app: App, drawRoot: Entity, active: boolean): void {
        const { world } = app;
        if (world.isEntityActive(drawRoot) !== active) world.setEntitySelfActive(drawRoot, active);
    }

    private dropPlanet(app: App, planets: Planets, registry: PlanetRegistry | undefined, entity: Entity): void {
        const built = planets.built_.get(entity);
        if (!built) return;
        planets.built_.delete(entity);
        this.levelled_.delete(entity);
        registry?.planets.delete(entity);
        this.destroy(app, built);
        removePlanetCollision(app, entity);
    }

    private destroy(app: App, built: Built): void {
        built.epoch++;
        this.cancelGroundReplacement(app, built);
        this.dropSea(app, built);
        this.dropLakes(app, built);
        this.releaseDraw(app, built);
        dropWorldTranslation(app.world, built.drawRoot);
        built.drawRoot = undefined;
    }

    private forgetAtlasWork(built: Built): void {
        built.draws++;
        built.asked = new Set();
        built.wanted.clear();
        built.pageWork = undefined;
        built.pageJobs?.clear();
        built.pageReplies?.clear();
        this.forgetAtlasView(built);
    }

    private forgetAtlasView(built: Built): void {
        built.pageCut = undefined;
        built.visibleCut = undefined;
        built.placement = undefined;
    }

    private releaseDraw(app: App, built: Built): void {
        this.forgetAtlasWork(built);
        built.refillRoots = false;
        this.cancelAtlasReplacement(built);
        built.rootImages?.clear();
        bakesOf(app).clear(built);
        const world = app.world;
        for (const e of [...built.nodes.values(), ...built.spare]) if (world.valid(e)) world.despawn(e);
        built.nodes.clear();
        built.spare.length = 0;
        this.releaseAtlas(built);
        if (built.instance) Material.release(built.instance);
        if (built.mesh && app.hasResource(Assets)) app.getResource(Assets).releaseBuiltMesh(built.mesh);
        releaseLayerArrays(built.arrays);
        built.arrays = [];
        built.layerTiles = undefined;
        built.renderCentre = undefined;
        built.packed = '';
        built.attemptedLayerPack = undefined;
        built.completeLayerPack = undefined;
        built.layerSources = undefined;
        built.instance = built.mesh = built.heights = built.paint = 0;
        built.joins = undefined;
    }

    private releaseAtlas(atlas: PlanetAtlas): void {
        releasePageAtlases([atlas.heights, atlas.paint]);
        atlas.table.clear();
    }
}

/** Only changes to the sampled ground or page grid require rebuilding the planet. */
function signatureOf(d: PlanetData): string {
    return JSON.stringify([d.radius, d.provider, d.world, d.generatorVersion, d.seed, d.cellSize]);
}

export const planetPlugin = /* @__PURE__ */ new PlanetPlugin();
