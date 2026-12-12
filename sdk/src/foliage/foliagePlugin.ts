// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    foliagePlugin.ts
 * @brief   Grass and trees across an area, drawn a cell at a time and swaying in the wind.
 *
 * @details The `Foliage` component says what grows where; this grows it. The entity stays as authored and the cells are its children.
 *          The cells are a layer of procedural chunks (residency/chunks.ts): grown round the streaming sources (or the eye) out to
 *          `drawDistance`, nearest first within the frame's budget, let go with their meshes past it, and grown again when a field or
 *          the ground changes, each old cell staying until its new one replaces it, so nothing is baked and nothing blinks out.
 *          Mesh instances switch detail per plant. Grass switches per cell, through its shader or a LODGroup.
 *          If there is a Terrain, plants stand on it, avoid what is too steep and wait for it to be built.
 */
import type { App, Plugin } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { defineResource } from '../ecs/resource';
import {
    defineComponent, getComponent, MeshRenderer, RuntimeOnly, Transform,
    type ComponentDef, type MeshRendererData, type TransformData,
} from '../ecs/component';
import { Assets } from '../asset/AssetPlugin';
import type { MeshData } from '../asset/meshFormat';
import { log } from '../util/logger';
import { chunksOf, ProceduralChunksRes, type ChunkLayerStatus } from '../residency/chunks';
import type { Entity } from '../types';
import { TerrainsRes } from '../terrain/terrainPlugin';
import { Material, clearMaterialUniforms, materialDeclaresUniform, setRuntimeMaterialUniform } from '../render/material';
import { holdShaderWarmup } from '../render/shaderWarmup';
import { onPrepareRenderView, renderViewpoint } from '../camera/RenderViewpoint';
import { onRenderOriginPushed, renderOrigin } from '../render/renderOrigin';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { currentWeather, currentWeatherDrive, WeatherDrive } from '../postprocess/weather';
import { isEditor, isPlayMode } from '../ecs/env';
import type { Zones } from '../worldgen/zones';
import { installFoliageContacts } from './foliageContacts';
import { lodCullSizeWithin, lodSizeAtDistance, lodSphereRadius } from '../render/lodDistance';
import { qualityProfileOf } from '../render/qualityRuntime';
import { buildFoliageCell, buildGrassTemplate, grassPatchBlades, grassStandingIndices, type GrassPatchBlades, foliageCellVersions, grassCellGrid, type CellSurroundings, type CellVersion, type DensityMap, type FoliageCellSpec, type GrassGrid } from './cellBuild';
import { createTextureFromPixels, updateTextureSubregion } from '../runtime/runtimeAssets';
import { getResourceManager, provideTextureContent, withdrawTextureContent } from '../wasm/resourceManager';
import { TextureContent } from '../wasm';
import { buildPlacements, buildPlantCards, buildPlantMesh, plantTint } from './builder';
import { writeMeshInstances } from './plantGrowth';
import { InstanceBands, plantRange } from './instanceBands';
import { fieldArea, fieldPoint, type FieldArea } from './fieldArea';
import { ImageRevisions, imagePixelsAt, type LayerSourceWatch } from '../terrain/layerArrays';
import { bakesOf } from '../runtime/bakes';
import { firstSend, forgetSent, planPool } from '../runtime/planPool';
import type { FoliageCellRequest, FoliageSurroundingsSpec, GrassGridRequest } from '../worldgen/planWorker';

/**
 * How many cells an area is cut into along x and z: as many as it takes for none to be wider than `cellSize`, however large the area.
 * Only those near the eye are ever grown, so the count costs nothing; a cap on it would leave each cell wider than the plants scattered in it.
 */
export function foliageCellsAcross(sizeX: number, sizeZ: number, cellSize: number): { x: number; z: number } {
    const side = Math.max(1, cellSize);
    return { x: Math.max(1, Math.ceil(sizeX / side)), z: Math.max(1, Math.ceil(sizeZ / side)) };
}

/** The fields of the `Foliage` component. @experimental */
export interface FoliageData {
    /** The plant to scatter. Empty grows grass, blades made here. */
    mesh: number;
    /** A cheaper mesh of the same plant (the same size and the same foot), drawn for it in its far versions. Empty draws the plant itself there. */
    farMesh: number;
    /** A material on the Foliage shader, which makes the wind. Empty draws the plants in their own colours, still. */
    material: number;
    densityMap: string;
    scaleMap: string;
    /** A picture over the area that colours the plants by where they stand, mixed in by its alpha (the material's shader reads it). */
    colorMap: number;
    /** How much of the colour map is mixed in where its alpha is whole. */
    colorMapStrength: number;
    /** A strip of colours each plant takes the colour of its top from, by a number of its own: as wide a share of the strip, as many of the plants. */
    palette: number;
    /** How many far versions a cell has, 1 to 3: each is the same plants, fewer and larger, and takes over `farStep` times further out than the last. */
    farLevels: number;
    /** The share of its plants each far version keeps of the one before. They thin to it plant by plant before it takes over, so nothing jumps. */
    farKeep: number;
    /** How many times further out each far version takes over than the one before: the first at `lodDistance`. */
    farStep: number;
    /** The most a plant kept in a far version is grown by, to cover the ground the ones left out did. */
    farGrow: number;
    /** The share of that growth a mesh plant's height takes, 0 to 1: at 0 it grows across the ground only, at 1 the same every way. Grass grows broader, never higher. */
    farGrowUp: number;
    /** How far the top of a mesh plant is tipped over in its far versions, in degrees, each plant its own way round. */
    farTilt: number;
    /** How far the head of a mesh plant turns to face the eye, 0 to 1: at the eye, and half the draw distance away. */
    faceEyeNear: number;
    faceEye: number;
    /** A mesh's far version is crossed cards of its texture (a tree). Off, it is the plant itself, fewer and larger (a flower). */
    farCards: boolean;
    /** How far up a plant the colour map begins: 0 colours it whole, 0.6 only its top (a flower's head, on a mesh whose red rises to it). */
    colorMapFrom: number;
    /** The area, centred on the entity, and the side of the cells it is cut into. */
    sizeX: number;
    sizeZ: number;
    cellSize: number;
    /** Plants per cell. */
    count: number;
    seed: number;
    minScale: number;
    maxScale: number;
    /** The least a place may face up (0 to 1) and still grow something: lower lets plants onto slopes. */
    minUp: number;
    /** The band of heights, in world units, plants grow in. */
    heightMin: number;
    heightMax: number;
    /** How deep under water, in world units, a plant may stand: 0 keeps them on dry ground; reeds stand in the shallows. */
    waterDepth: number;
    /** Grass: how tall and how wide a blade is, at scale 1. */
    bladeHeight: number;
    bladeWidth: number;
    /** How far a blade's tip is thrown over, as a share of its height. */
    bladeLean: number;
    /**
     * Grass the GPU grows: how far from the eye, in blade heights, the near version's blades are drawn curved. Past it they are drawn
     * straight, one triangle where a curved blade is five, as the far versions' are. 0 draws every near blade curved.
     */
    bladeDetail: number;
    /** Distance past which a cell is drawn as its far version, and past which it is not drawn. */
    lodDistance: number;
    drawDistance: number;
    /** Whether the generated cells cast shadows. Disable for dense short grass; it still receives lighting and shadows. */
    castShadows: boolean;
    /** WorldGen world whose zones reserve roads and buildings. Empty uses its first world; no WorldGen leaves the field unchanged. */
    zoneWorld: string;
    /** Extra comma-separated exclusion tags, in addition to foliage and grass/tree. */
    zoneTags: string;
    /** Additional world-space clearance from a zone's boundary. */
    zonePadding: number;
    /** The texture region for far cards or a conifer's crown, in UV coordinates: left, bottom, right, top. */
    cardU0: number;
    cardV0: number;
    cardU1: number;
    cardV1: number;
    /** 1 selects a conifer. A tiered mesh with a vertical colour strip keeps its trunk and skirts where possible. */
    cardTent: number;
}

/**
 * Plants across an area. Presence is the opt-in; its children are the cells that draw them.
 *
 * @experimental
 */
export const Foliage: ComponentDef<FoliageData> = defineComponent<FoliageData>('Foliage', {
    mesh: 0, farMesh: 0, material: 0, densityMap: '', scaleMap: '', colorMap: 0, colorMapStrength: 1, colorMapFrom: 0, palette: 0,
    farLevels: 1, farKeep: 0.34, farStep: 2, farGrow: 2, farGrowUp: 0, farTilt: 0, faceEyeNear: 0, faceEye: 0, farCards: true,
    sizeX: 400, sizeZ: 400, cellSize: 40, count: 500, seed: 1,
    minScale: 0.8, maxScale: 1.25, minUp: 0.7, heightMin: -100000, heightMax: 100000, waterDepth: 0,
    bladeHeight: 14, bladeWidth: 1.6, bladeLean: 0.12, bladeDetail: 0, lodDistance: 140, drawDistance: 420, castShadows: true,
    zoneWorld: '', zoneTags: '', zonePadding: 0,
    cardU0: 0, cardV0: 0, cardU1: 1, cardV1: 1, cardTent: 0,
}, {
    assetFields: [{ field: 'mesh', type: 'mesh' }, { field: 'farMesh', type: 'mesh' }, { field: 'material', type: 'material' }, { field: 'densityMap', type: 'image' }, { field: 'scaleMap', type: 'image' }, { field: 'colorMap', type: 'texture' }, { field: 'palette', type: 'texture' }],
    fields: {
        mesh: { tooltip: 'The plant to scatter. Empty grows grass.', category: 'Plant' },
        farMesh: { label: 'Far Mesh', category: 'Far version', tooltip: 'A cheaper mesh of the same plant, the same size and standing on the same foot, drawn in its far versions: most plants are far away, so this is where most of a field’s triangles go. Empty draws the plant itself there.' },
        material: { tooltip: 'A material on the Foliage shader, which makes the wind. Empty draws the plants still, in their own colours.', category: 'Plant' },
        densityMap: { tooltip: 'An image over the area whose red says how many of the plants stand where: none at black, all of them at white. Its Use is Data. Empty grows them everywhere.', category: 'Placement' },
        scaleMap: { tooltip: 'An image over the area whose red says how large the plants stand where: full size at white, smaller toward black, none at black. A sward that shrinks to nothing has a soft edge where one that only thins has a ragged one. Its Use is Data. Empty leaves every plant its own size.', category: 'Placement' },
        colorMap: { tooltip: 'A picture over the area that colours the plants by where they stand, mixed in by its alpha. Needs a material.', category: 'Plant' },
        colorMapStrength: { min: 0, max: 1, step: 0.01, slider: true, category: 'Plant', tooltip: 'How much of the colour map is mixed in where its alpha is whole.' },
        palette: { tooltip: 'A strip of colours each plant takes the colour of its top from, by a number of its own: as wide a share of the strip, as many of the plants. Needs a material; the top begins at its Tip From.', category: 'Plant' },
        colorMapFrom: { min: 0, max: 1, step: 0.01, slider: true, category: 'Plant', tooltip: 'How far up a plant the colour map begins: 0 colours it whole, higher only its top.' },
        sizeX: { min: 1, category: 'Area', tooltip: 'World size along x, centred on this entity.' },
        sizeZ: { min: 1, category: 'Area', tooltip: 'World size along z, centred on this entity.' },
        cellSize: { min: 4, category: 'Area', tooltip: 'Side of the cells the area is cut into. Each is one mesh, culled whole.' },
        count: { min: 0, step: 1, category: 'Area', tooltip: 'Plants per cell.' },
        seed: { step: 1, category: 'Area', tooltip: 'Another seed grows the same plants in other places.' },
        minScale: { min: 0.01, category: 'Plant' },
        maxScale: { min: 0.01, category: 'Plant' },
        minUp: { min: 0, max: 1, step: 0.01, category: 'Placement', tooltip: 'The least a place may face up and still grow something. Lower lets plants onto slopes.' },
        heightMin: { category: 'Placement', tooltip: 'The lowest world height plants grow at.' },
        heightMax: { category: 'Placement', tooltip: 'The highest world height plants grow at.' },
        waterDepth: { min: 0, category: 'Placement', tooltip: 'How deep under water a plant may stand. 0 keeps them on dry ground; reeds stand in the shallows.' },
        bladeHeight: { min: 0.1, category: 'Grass', tooltip: 'Height of a blade at scale 1.' },
        bladeWidth: { min: 0.01, category: 'Grass', tooltip: 'Width of a blade at its base, at scale 1.' },
        bladeLean: { min: 0, max: 2, step: 0.01, slider: true, category: 'Grass', tooltip: 'How far a blade’s tip is thrown over, as a share of its height, each blade its own way. Upright blades are needles with the ground between them; blades that lie over cover it.' },
        bladeDetail: { label: 'Curved Blades To', min: 0, max: 400, step: 1, category: 'Grass', tooltip: 'How far from the eye, in blade heights, near blades are drawn curved. Past it they are drawn straight, one triangle where a curved blade is five: a blade a few pixels tall shows no curve, and most of the near blades in view are that far. 0, the default, draws them all curved; 30 is a start. Needs grass the GPU grows (a material on the Foliage shader).' },
        farLevels: { min: 1, max: 3, step: 1, category: 'Distance', tooltip: 'How many far versions a cell has: each is the same plants, fewer and larger, and takes over further out than the last.' },
        farKeep: { min: 0.1, max: 1, step: 0.01, slider: true, category: 'Distance', tooltip: 'The share of its plants each far version keeps of the one before. They thin to it plant by plant before it takes over.' },
        farStep: { min: 1.2, max: 4, step: 0.05, category: 'Distance', tooltip: 'How many times further out each far version takes over than the one before. The first takes over at the LOD distance.' },
        farGrow: { min: 1, max: 6, step: 0.1, category: 'Distance', tooltip: 'The most a plant kept in a far version is grown by, to cover the ground the ones left out did.' },
        farGrowUp: { min: 0, max: 1, step: 0.01, slider: true, category: 'Distance', tooltip: 'The share of that growth the height of a mesh plant takes: at 0 it grows across the ground only (a clump of flowers is no taller than a flower), at 1 the same every way.' },
        farTilt: { min: 0, max: 90, step: 1, slider: true, category: 'Distance', tooltip: 'How far the top of a mesh plant is tipped over in its far versions, each plant its own way round. A flat flower is edge on to a low eye a field away; tipped, half the field shows its face.' },
        faceEyeNear: { min: 0, max: 1, step: 0.01, slider: true, category: 'Distance', tooltip: 'How far the head of a mesh plant (the last tenth of its height) is turned to face the eye, close to. Needs a material.' },
        faceEye: { min: 0, max: 1, step: 0.01, slider: true, category: 'Distance', tooltip: 'How far it is turned to face the eye half the draw distance away and beyond: a far flower stands for a clump, and a clump shows its colour from the side. Needs a material.' },
        farCards: { category: 'Far version', tooltip: 'A mesh\'s far version is crossed cards of its texture (a tree). Off, it is the plant itself, fewer and larger (a flower).' },
        lodDistance: { min: 1, category: 'Distance', tooltip: 'Past this a cell is drawn as its far version: fewer, broader blades, or a tree as crossed cards.' },
        drawDistance: { min: 1, category: 'Distance', tooltip: 'Past this a cell is not drawn.' },
        castShadows: { category: 'Distance', tooltip: 'Generated cells cast shadows. Turn off for dense short grass to avoid drawing every cell again into each shadow cascade. Lighting and received shadows remain.' },
        zoneWorld: { category: 'Placement', tooltip: 'WorldGen world whose building and road exclusion zones this field respects. Empty uses the first world.' },
        zoneTags: { category: 'Placement', tooltip: 'Extra comma-separated tags used by zone exclusions. foliage and grass (or tree for a mesh) are included automatically.' },
        zonePadding: { min: 0, category: 'Placement', tooltip: 'Extra world-space clearance from building and road zones.' },
        cardU0: { label: 'Card left', category: 'Far version', tooltip: 'The part of the plant\'s texture a far tree shows (left, bottom, right, top).' },
        cardV0: { label: 'Card bottom', category: 'Far version' },
        cardU1: { label: 'Card right', category: 'Far version' },
        cardV1: { label: 'Card top', category: 'Far version' },
        cardTent: { label: 'Card shape', category: 'Far version', enum: [{ label: 'Rectangle', value: 0 }, { label: 'Tent (conifer)', value: 1 }], tooltip: 'Tent preserves the trunk and tiers of a conifer painted with a vertical colour strip when the mesh can be simplified. Other trees use crossed triangles.' },
    },
});

interface PlacementMaps {
    density: Pick<DensityMap, 'width' | 'height' | 'values'> | null;
    scale: Pick<DensityMap, 'width' | 'height' | 'values'> | null;
}

/** The ground under one grass cell. Each resident distance band holds one bit, including on empty ground. */
interface GrassSurface {
    grid: GrassGrid | null;
    texture: number;
    bands: number;
}

function hasCompletePlacementMaps(data: FoliageData, maps: PlacementMaps): boolean {
    return (!data.densityMap || maps.density !== null) && (!data.scaleMap || maps.scale !== null);
}

interface BuiltFoliage extends PlacementMaps {
    signature: string;
    mapSources?: LayerSourceWatch;
    data: FoliageData;
    source: MeshData | null;
    /** The geometry of its far mesh, where it has one. */
    farSource?: MeshData | null;
    /** The field's own instance of its material (0 with none): what its cells are drawn with and where everything the field itself says is written, so two fields on one material do not write over each other. */
    instance: number;
    loading: boolean;
    /**
     * Its plant is a mesh whose geometry could not be read (a handle let go while an asset was reloaded, or not loaded yet):
     * nothing grows until it can be, rather than grass drawn with the plant's material. `retryAt` is the frame to ask again.
     */
    meshMissing?: { retryAt: number };
    epoch: number;
    /** What its cells are being grown for now: a cell that lands for an earlier one is not put in the world. */
    generation?: string;
    /**
     * The meshes its plants are drawn as, where its plant is a mesh: one a version (a band, the cards), a plant's worth each, which every
     * cell draws once a plant by `MeshInstances`. Made on first use; each cell drawing one holds it (holdShared).
     */
    shared?: Map<string, number>;
    /** Ground is independent of the blade mesh. Only bands of the current generation can acquire these surfaces. */
    surfaces?: Map<string, GrassSurface>;
    /** Its cells' geometry made on the workers, for the surroundings `key` names; null where they cannot be given those. */
    away?: { key: string; grow: ((cell: FoliageCellSpec) => Promise<MeshData[]>) | null; grid?: ((cell: FoliageCellSpec) => Promise<GrassGrid | 'edge' | null>) | null };
    /** The grass grids asked of the workers and not answered yet, by cell: every band of a cell waits on the one ask. */
    gridAsks?: Map<string, Promise<GrassGrid | 'edge' | null | 'here'>>;
    /** A worker has failed one of its grass grids (said once). */
    gridFailed?: boolean;
}

const COLOUR_MAP_UNIFORMS = ['u_colorMap', 'u_colorMapArea', 'u_colorMapFrameCorner', 'u_colorMapAxes', 'u_colorMapFrom', 'u_colorMapStrength'] as const;
const PALETTE_UNIFORMS = ['u_palette', 'u_paletteOn'] as const;
/** Older Foliage shaders accept only a strength. Keep its weather override on the field's instance. */
function applyLegacyWind(instance: number, wind: number): void {
    const material = Material.get(instance);
    if (!material?.parent) return;
    if (wind !== 1 && !materialDeclaresUniform(instance, 'u_swayWind')) {
        const strength = Material.getUniform(material.parent, 'u_windStrength');
        if (typeof strength === 'number') {
            setRuntimeMaterialUniform(instance, 'u_windStrength', strength * wind);
            return;
        }
    }
    setRuntimeMaterialUniform(instance, 'u_windStrength', undefined);
}

/**
 * One grown cell: its entity (none where nothing grew), the meshes it owns, the shared meshes it holds, and the entities under it that
 * draw with the field's instance (where it is not the cell itself).
 */
interface GrownCell { entity: Entity | null; handles: number[]; shared?: number[]; drawn?: Entity[]; dispose?: () => void }

function releaseGrassTexture(surface: GrassSurface): void {
    if (!surface.texture) return;
    withdrawTextureContent(surface.texture);
    getResourceManager()?.releaseTexture(surface.texture);
    surface.texture = 0;
}

function holdGrassSurface(surfaces: Map<string, GrassSurface>, key: string, surface: GrassSurface, band: number, cell: GrownCell): GrownCell {
    surfaces.set(key, surface);
    surface.bands |= band;
    const dispose = cell.dispose;
    cell.dispose = () => {
        try { dispose?.(); } finally {
            surface.bands &= ~band;
            if (!surface.bands) {
                if (surfaces.get(key) === surface) surfaces.delete(key);
                releaseGrassTexture(surface);
            }
        }
    };
    return cell;
}

/** The water, as foliage asks it (the water module is optional: read by name, not imported). */
interface WaterQuery {
    depthAt(x: number, z: number, y: number): number | null; revision_: number; baking: boolean;
    /** The water as data a worker can answer from, and whether there is none at all. */
    queryData?(): FoliageSurroundingsSpec['water']; readonly empty?: boolean;
}

function waterOf(app: App): WaterQuery | null {
    const w = (app as unknown as { getResourceByName?: (name: string) => unknown }).getResourceByName?.('Waters') as Partial<WaterQuery> | undefined;
    return w && typeof w.depthAt === 'function' ? w as WaterQuery : null;
}

/** Optional world generation: querying zones must not pull that module into a foliage-only game. */
function zonesOf(app: App, world: string | undefined): Zones | null {
    const gens = app.getResourceByName?.('WorldGens') as { zones?(world?: string): Zones } | undefined;
    return gens?.zones?.(world || undefined) ?? null;
}

/** The chunk layer a Foliage's cells are. */
/** The most far versions a cell has. */
const FAR_LEVELS = 3;
/** The layer of a GPU-grown grass field's near version past its curved blades (Foliage.bladeDetail): its own layer, after the far ones. */
const STRAIGHT = FAR_LEVELS + 1;

function mapOf(map: BuiltFoliage['density'], area: FieldArea): DensityMap | null {
    return map ? { ...map, ...area } : null;
}

/** A field's layer of cells; with `level`, the layer of one version of them (0 the near one). */
const layerOf = (entity: Entity, level = 0): string => (level === 0 ? `foliage:${entity}` : `foliage:${entity}:${level}`);
/**
 * Whether a field's versions are layers of their own, each grown only as far out as it is drawn and told apart by the shader: what a
 * material makes possible, for grass and for a mesh whose far version is itself. Else a cell holds its versions and a LODGroup picks one.
 */
const farLevelsOf = (data: FoliageData, mesh: boolean): number =>
    (data.material && (!mesh || !data.farCards) ? Math.min(Math.max(Math.floor(data.farLevels), 1), FAR_LEVELS) : 0);
/** How many frames a field whose mesh could not be read waits before it asks again. */
const MESH_RETRY_FRAMES = 30;
/** Where far version `level` (1 on) takes over from the one before. */
const takesOverAt = (data: FoliageData, level: number): number => data.lodDistance * Math.pow(Math.max(data.farStep, 1.01), level - 1);

/** Says which instance a standing cell draws with (0 when it is gone), keeping the count of cells on each. */
function drawWith(field: FoliageField, cell: Entity, instance: number): void {
    const was = field.cellInstance_.get(cell) ?? 0;
    if (was === instance) return;
    if (was) {
        const left = (field.instanceCells_.get(was) ?? 1) - 1;
        if (left > 0) field.instanceCells_.set(was, left); else field.instanceCells_.delete(was);
    }
    if (instance) {
        field.cellInstance_.set(cell, instance);
        field.instanceCells_.set(instance, (field.instanceCells_.get(instance) ?? 0) + 1);
    } else {
        field.cellInstance_.delete(cell);
    }
}

/** The instance each GPU-grown grass cell draws with, a child of its field's, holding the cell's own grid: a field's, by cell. */
const gridInstances = new WeakMap<FoliageField, Map<Entity, number>>();

function gridInstancesOf(field: FoliageField): Map<Entity, number> {
    let map = gridInstances.get(field);
    if (!map) gridInstances.set(field, map = new Map());
    return map;
}

/** The blades of each shared grass patch, by its handle: which of the patch's indices draw which blade, to pick a cell's standing ones. */
const patchBlades = new Map<number, GrassPatchBlades | null>();

/** How many hold each shared plant mesh, a field's: its field while it is current, and every cell that draws it. */
const sharedHolds = new WeakMap<FoliageField, Map<number, number>>();

function holdShared(field: FoliageField, handle: number): void {
    let holds = sharedHolds.get(field);
    if (!holds) sharedHolds.set(field, holds = new Map());
    holds.set(handle, (holds.get(handle) ?? 0) + 1);
}

/** Lets a shared plant mesh go once nothing holds it: a cell of an old generation draws it until its replacement stands. */
function dropShared(field: FoliageField, handle: number): void {
    const holds = sharedHolds.get(field);
    const left = (holds?.get(handle) ?? 1) - 1;
    if (left > 0) { holds!.set(handle, left); return; }
    holds?.delete(handle);
    patchBlades.delete(handle);
    const app = field.app_;
    if (app?.hasResource(Assets)) app.getResource(Assets).releaseBuiltMesh(handle);
}

/** A field's own holds on its shared meshes, given up when it is grown anew or goes. */
function retireShared(field: FoliageField, built: BuiltFoliage): void {
    const shared = built.shared;
    built.shared = undefined;
    if (shared) for (const handle of shared.values()) dropShared(field, handle);
}

/** Run-time facts about the foliage the plugin has grown. */
export class FoliageField {
    /** @internal */ readonly built_ = new Map<Entity, BuiltFoliage>();
    /** Instances of materials no field draws with any more, let go once the cells grown with them are gone. */
    readonly retired_: { instance: number; frames: number }[] = [];
    /** @internal The instance each standing cell draws with, and how many draw with each: a retired one is let go only once none does. */
    readonly cellInstance_ = new Map<Entity, number>();
    /** @internal */ readonly instanceCells_ = new Map<number, number>();

    /** @internal */ app_: App | null = null;

    /** @internal Cells whose geometry has come back from a worker and is waiting to be put in the world, a few a frame. */
    readonly landed_: (() => void)[] = [];

    /** How many cells near enough to be drawn, across every field, are still waiting to be grown. */
    get pending(): number {
        let n = 0;
        for (const [entity, b] of this.built_) {
            for (let level = 0; level <= STRAIGHT; level++) n += this.statusOf_(entity, level)?.pending ?? 0;
            if (b.loading) n++;
        }
        return n;
    }

    /** How many cells are grown and standing now, across every field. */
    get cellCount(): number {
        let n = 0;
        for (const entity of this.built_.keys()) {
            for (let level = 0; level <= STRAIGHT; level++) {
                const s = this.statusOf_(entity, level);
                if (s) n += s.ready + s.stale;
            }
        }
        return n;
    }

    private statusOf_(entity: Entity, level = 0): ChunkLayerStatus | null {
        const app = this.app_;
        return app?.hasResource(ProceduralChunksRes) ? app.getResource(ProceduralChunksRes).status(layerOf(entity, level)) : null;
    }
}

/** The resource the plugin installs. @experimental */
export const FoliageRes = defineResource<FoliageField>(new FoliageField(), 'Foliage');

export class FoliagePlugin implements Plugin {
    name = 'foliage';
    /** No foliage, no work; the frame after the last one goes still runs its sweep. */
    readonly activeWhen = [Foliage];
    private clearHooks_: (() => void) | null = null;
    private images_ = new ImageRevisions();
    private bands_!: InstanceBands;
    /** Frames the system has run: when a field waiting for its mesh asks again. */
    private frame_ = 0;

    build(app: App): void {
        const field = new FoliageField();
        field.app_ = app;
        app.insertResource(FoliageRes, field);
        // Cells still to be grown, or grown and not yet put in the world, draw with shaders nothing has asked for yet.
        holdShaderWarmup(app, () => (app.hasResource(Assets) ? field.pending + field.landed_.length : 0));
        const clearContacts = installFoliageContacts(app);
        const bands = this.bands_ = new InstanceBands(app.world);
        const stopView = onPrepareRenderView(app, view => bands.setView(view));
        const clearOrigin = onRenderOriginPushed(app.world, () => {
            for (const [entity, built] of field.built_) {
                if (built.data.colorMap && built.data.colorMapStrength > 0) this.wash(app, entity, built);
            }
        });
        this.clearHooks_ = () => { clearContacts(); clearOrigin(); stopView(); };

        app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
            if (!app.hasResource(Assets)) return;
            const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
            this.sweep(app, field);
            const weather = currentWeather();
            const playing = !isEditor() || isPlayMode();
            const wind = weather && playing && (currentWeatherDrive() & WeatherDrive.Wind) ? weather.wind : 1;
            for (const { instance } of field.retired_) {
                if (field.instanceCells_.has(instance)) applyLegacyWind(instance, wind);
            }
            // Cells made on the workers are put in the world here, within the frame's budget: making them cost the frame nothing, and
            // a dozen landing at once must not cost it a dozen uploads.
            const bakes = bakesOf(app);
            for (let first = true; field.landed_.length > 0 && (first || bakes.hasTime(field)); first = false) field.landed_.shift()!();
            bakes.mark(field, 'Growing the plants', field.landed_.length === 0 ? 1 : 0.5);
            // Plants are grown again when the ground they stand on or the water they keep out of changes, and wait while either is
            // being made: a plant placed before its terrain is read would stand on nothing.
            const water = waterOf(app);
            const revision = (terrains?.revision_ ?? 0) * 100003 + (water?.revision_ ?? 0);
            const waiting = !!terrains?.loading || !!water?.baking;
            const detail = qualityProfileOf(app).detailScale;
            const view = renderViewpoint(app);
            bands.setView(view);
            const orthographic = view?.perspective === false;
            this.frame_++;
            for (const entity of app.world.getEntitiesWithComponents([Foliage, Transform])) {
                const authored = app.world.get(entity, Foliage) as FoliageData;
                const data: FoliageData = detail === 1 ? authored : { ...authored, lodDistance: authored.lodDistance * detail, drawDistance: authored.drawDistance * detail };
                // The colour map is read by the material each frame: changing it grows nothing again.
                const { colorMap: _c, colorMapStrength: _s, colorMapFrom: _f, palette: _p, ...grown } = data;
                const signature = JSON.stringify(grown);
                let built = field.built_.get(entity);
                const mapsChanged = built?.mapSources?.current() === false;
                const needsInitialMaps = mapsChanged && built && (built.loading || built.meshMissing || !hasCompletePlacementMaps(data, built));
                if (!built || built.signature !== signature || needsInitialMaps) {
                    // The instance outlives a rebuild on the same material; one on a material no longer the field's is let go once its old cells are.
                    const kept = built && built.data.material === data.material ? built.instance : 0;
                    if (built && built.instance && !kept) field.retired_.push({ instance: built.instance, frames: 600 });
                    const instance = kept || (data.material ? Material.createInstance(data.material) : 0);
                    // From one material to another the plants' geometry is the same (only a field with no material paints its own
                    // colours into it), so the cells standing take the new instance at once: the old one is then drawn by no cell, and
                    // none is left on an instance whose material has been let go — its shader goes with that material, and a cell drawn
                    // with it shows its plants' data as colour until its new version is published.
                    if (built && built.instance && !kept && instance && built.data.material) {
                        for (const [name, value] of Material.get(built.instance)?.uniforms ?? []) Material.setUniform(instance, name, value);
                        const moving = [...field.cellInstance_].filter(([, used]) => used === built!.instance).map(([cell]) => cell);
                        const grids = gridInstancesOf(field);
                        for (const cell of moving) {
                            // A cell of GPU-grown grass draws with a child of the field's instance that holds its grid: a new child of the new one.
                            const old = grids.get(cell);
                            let drawn = instance;
                            if (old) {
                                drawn = Material.createInstance(instance);
                                for (const [name, value] of Material.get(old)?.uniforms ?? []) Material.setUniform(drawn, name, value);
                                grids.set(cell, drawn);
                                Material.release(old);
                            }
                            if (app.world.valid(cell) && app.world.has(cell, MeshRenderer)) {
                                app.world.insert(cell, MeshRenderer, { ...(app.world.get(cell, MeshRenderer) as MeshRendererData), material: drawn });
                            }
                            drawWith(field, cell, instance);
                        }
                    }
                    if (built) retireShared(field, built);
                    const mapSources = data.densityMap || data.scaleMap ? this.watchPlacementMaps(app, data) : undefined;
                    built = { signature, mapSources, data: { ...data }, source: null, instance, density: null, scale: null, loading: true, epoch: (built?.epoch ?? 0) + 1 };
                    field.built_.set(entity, built);
                    void this.start(app, entity, built);
                } else if (mapsChanged) {
                    void this.refreshPlacementMaps(app, entity, built);
                }
                if (built.meshMissing && !built.loading && this.frame_ >= built.meshMissing.retryAt && data.mesh
                    && app.getResource(Assets).pathForHandle('mesh', data.mesh)) {
                    // The mesh can be read again (its asset came back under the same handle): grow it as it was meant.
                    retireShared(field, built);
                    built = { ...built, source: null, density: null, scale: null, loading: true, meshMissing: undefined, shared: undefined, epoch: built.epoch + 1 };
                    field.built_.set(entity, built);
                    void this.start(app, entity, built);
                }
                built.data = { ...data };
                this.wash(app, entity, built);
                if (built.instance) applyLegacyWind(built.instance, wind);
                const zones = zonesOf(app, data.zoneWorld);
                this.layer(app, entity, built, `${revision}:${zones?.revision ?? 0}`, waiting, orthographic);
            }
        }, { name: 'FoliageSystem' }));
    }

    cleanup(app?: App): void {
        this.clearHooks_?.();
        this.clearHooks_ = null;
        this.images_.stop();
        if (!app?.hasResource(FoliageRes)) return;
        const field = app.getResource(FoliageRes);
        for (const entity of field.built_.keys()) {
            if (app.hasResource(ProceduralChunksRes)) for (let level = 0; level <= STRAIGHT; level++) app.getResource(ProceduralChunksRes).remove(layerOf(entity, level));
        }
        for (const built of field.built_.values()) {
            if (built.instance) Material.release(built.instance);
            retireShared(field, built);
        }
        for (const r of field.retired_) Material.release(r.instance);
        field.retired_.length = 0;
        field.cellInstance_.clear();
        field.instanceCells_.clear();
        field.built_.clear();
        // What had come back and not landed is let go with the field: its cells are no longer anyone's.
        field.landed_.length = 0;
    }

    /** Reads plant geometry and placement maps before its cells can grow. */
    private async start(app: App, entity: Entity, built: BuiltFoliage): Promise<void> {
        const data = built.data;
        const field = app.getResource(FoliageRes);
        const sources = built.mapSources;
        const current = () => field.built_.get(entity) === built && sources?.current() !== false;
        try {
            if (data.mesh) {
                built.source = await app.getResource(Assets).readMeshData(data.mesh);
                if (!current()) return;
                if (data.farMesh) {
                    built.farSource = await app.getResource(Assets).readMeshData(data.farMesh);
                    if (!current()) return;
                }
                if (!built.source) {
                    // Grown as grass with the plant's material it drew a square of pale blades where the plants were meant to stand.
                    built.meshMissing = { retryAt: this.frame_ + MESH_RETRY_FRAMES };
                    log.warn('foliage', `the geometry of mesh ${data.mesh} cannot be read yet, so its plants wait for it`);
                }
            }
            if (sources) {
                const maps = await this.readPlacementMaps(app, data, sources, current);
                if (maps && current()) Object.assign(built, maps);
            }
        } catch (e) {
            if (current()) log.error('foliage', 'growing the foliage failed', e);
        } finally {
            built.loading = false;
        }
    }

    private watchPlacementMaps(app: App, data: FoliageData): LayerSourceWatch {
        const sources = this.images_.watch(app);
        if (data.densityMap) sources.record(data.densityMap);
        if (data.scaleMap) sources.record(data.scaleMap);
        return sources;
    }

    private async readPlacementMaps(app: App, data: FoliageData, sources: LayerSourceWatch, current: () => boolean): Promise<PlacementMaps | undefined> {
        const read = async (path: string): Promise<PlacementMaps['density']> => {
            if (!path) return null;
            const image = await imagePixelsAt(app, path, sources.record);
            if (!current() || !image) return null;
            const values = new Uint8Array(image.width * image.height);
            for (let i = 0; i < values.length; i++) values[i] = image.pixels[i * 4]!;
            return { width: image.width, height: image.height, values };
        };
        const density = await read(data.densityMap);
        if (!current()) return;
        const scale = await read(data.scaleMap);
        if (!current()) return;
        return { density, scale };
    }

    private async refreshPlacementMaps(app: App, entity: Entity, built: BuiltFoliage): Promise<void> {
        const field = app.getResource(FoliageRes), data = built.data;
        const sources = this.watchPlacementMaps(app, data);
        built.mapSources = sources;
        const current = () => field.built_.get(entity) === built && built.mapSources === sources && sources.current();
        try {
            const maps = await this.readPlacementMaps(app, data, sources, current);
            // Keep both maps and the current mesh generation if only part of the replacement could be read.
            if (!maps || !current() || !hasCompletePlacementMaps(data, maps)) return;
            built.generation = undefined;
            field.built_.set(entity, { ...built, ...maps, away: undefined, epoch: built.epoch + 1 });
            app.pipeline?.demand.request();
        } catch (e) {
            if (current()) log.warn('foliage', 'updating the placement maps failed', e);
        }
    }

    /**
     * The field's cells as a layer of chunks: the area's grid, wanted out to `drawDistance` round the streaming sources, grown again
     * (each old cell kept till its new one stands) when a field, the ground or the water changes.
     */
    private layer(app: App, entity: Entity, built: BuiltFoliage, revision: string, waiting: boolean, orthographic: boolean): void {
        const t = app.world.get(entity, Transform) as TransformData;
        const centre = renderWorldPosition(app.world, entity, t);
        const data = built.data, cells = this.cellsAcross(data);
        const area = fieldArea(t, centre, data.sizeX, data.sizeZ);
        const assets = app.getResource(Assets);
        // A parallel view selects one mesh per cell by its projected size.
        // Perspective fields can stream each distance band on its own.
        const far = orthographic ? 0 : farLevelsOf(data, !!built.source);
        const generation = `${built.epoch}:${revision}:${centre.x}:${centre.y}:${centre.z}:${t.worldScale.x}:${t.worldScale.y}:${t.worldScale.z}:${area.gridAxes?.join() ?? ""}:${far}`;
        // Published cells keep their previous surface until the replacement for each band is ready.
        if (built.generation !== generation) built.surfaces = undefined;
        built.generation = generation;
        // Instance placement and the grass height grid both sample the ground here, even when workers can build meshes.
        const instanced = !!built.source && !!getComponent('MeshInstances')
            && (!built.instance || materialDeclaresUniform(built.instance, 'u_plantNumberFromInstance'));
        const grid = !built.source && far > 0 && !!built.instance && materialDeclaresUniform(built.instance, 'u_grassGridOn');
        const mode = instanced ? 'instances' : grid ? 'grid' : 'mesh';
        const away = waiting || built.loading || instanced ? null : this.awayFor(app, entity, built, revision, centre.y, area);
        const budgetGroup = layerOf(entity);
        const side = Math.max(1, data.cellSize);
        const sizeX = area.sizeX / cells.x, sizeZ = area.sizeZ / cells.z;
        // How high a cell's centre stands, which is where the shader measures a cell's distance from: asked once a cell for every version.
        const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
        const heights = new Map<number, number>();
        const centreY = (cx: number, cz: number): number => {
            const key = cz * 65536 + cx;
            let y = heights.get(key);
            if (y === undefined) {
                const [x, z] = fieldPoint(area.originX, area.originZ, (cx + 0.5) * sizeX, (cz + 0.5) * sizeZ, area.gridAxes);
                y = (terrains?.hasActiveTerrain ? terrains.heightAt(x, z) : null) ?? centre.y;
                heights.set(key, y);
            }
            return y;
        };
        // The near version of GPU-grown grass is drawn curved to `curved` and straight past it, each a layer of cells that the shader shows
        // in its own span of distance, as it does the versions.
        const nearEnd = far === 0 ? data.drawDistance : Math.min(takesOverAt(data, 1), data.drawDistance);
        const curved = data.bladeDetail > 0 ? data.bladeDetail * data.bladeHeight : 0;
        const split = mode === 'grid' && curved > 0 && curved < nearEnd && materialDeclaresUniform(built.instance, 'u_grassSpan');
        for (let level = 0; level <= STRAIGHT; level++) {
            const straight = level === STRAIGHT;
            const version = straight ? 0 : level;
            // A far version is drawn from where it takes over (a cell's centre that far from the eye) to where the next does, and the field
            // melts into the ground by the draw distance: one that takes over past it is never seen, and is not grown.
            const from = straight ? curved : level === 0 ? 0 : takesOverAt(data, level);
            if ((straight && !split) || version > far || from >= data.drawDistance) { chunksOf(app).remove(layerOf(entity, level)); continue; }
            // A version is grown as far out as it is drawn: to where the next takes over, and the last to the draw distance.
            const versionReach = far === 0 || version === far ? data.drawDistance : Math.min(takesOverAt(data, version + 1) + side, data.drawDistance);
            const reach = split && level === 0 ? Math.min(curved + side, versionReach) : versionReach;
            const only = far === 0 ? null : version;
            const span: readonly [number, number] | null = !split || version !== 0 ? null : straight ? [curved, 1e30] : [0, curved];
            chunksOf(app).set<GrownCell>(layerOf(entity, level), {
                label: 'Growing the plants',
                budgetGroup,
                // Made on the workers where they can be (a grass grid too): the layer then takes none of the frame's budget to make, only to land.
                async: (mode === 'mesh' || mode === 'grid') && away !== null,
                waiting: waiting || built.loading || !!built.meshMissing,
                ...area,
                cameraGround: centre,
                sizeX, sizeZ,
                extent: [0, 0, cells.x, cells.z],
                loadRadius: reach,
                unloadRadius: reach + side * 1.5,
                // Inside where it takes over a version's cells draw nothing: over half of a far version's cells, made and drawn for none.
                innerRadius: from,
                centreY,
                // Nothing stands on a plant: a cell of an older field past where it is grown goes, rather than drawing beside its replacement.
                dropStale: true,
                generation,
                // Plants stand on the ground and keep out of the water: while either is still being made, they wait.
                make: (cx, cz, signal) => (waiting || built.loading || built.meshMissing ? null : this.grow(app, entity, built, cx, cz, mode, away, generation, signal, only, span)),
                publish: (_cx, _cz, cell) => { if (cell.entity !== null) app.world.setParent(cell.entity, entity); },
                release: (_cx, _cz, cell) => {
                    const field = app.hasResource(FoliageRes) ? app.getResource(FoliageRes) : null;
                    if (cell.entity !== null && field) drawWith(field, cell.entity, 0);
                    if (field) for (const drawn of cell.drawn ?? []) drawWith(field, drawn, 0);
                    if (cell.entity !== null && app.world.valid(cell.entity)) app.world.despawn(cell.entity);
                    for (const handle of cell.handles) assets.releaseBuiltMesh(handle);
                    if (field) for (const handle of cell.shared ?? []) dropShared(field, handle);
                    cell.dispose?.();
                },
            });
        }
    }

    /** Writes the colour map and the palette to the field's instance of its material. */
    private wash(app: App, entity: Entity, built: BuiltFoliage): void {
        const material = built.instance, data = built.data;
        if (!material) return;
        const overrides = Material.get(material)?.uniforms;
        const t = app.world.tryGet(entity, Transform) as TransformData | null;
        const strength = data.colorMap && t ? data.colorMapStrength : 0;
        if (strength > 0 && t) {
            const centre = renderWorldPosition(app.world, entity, t);
            const { originX, originZ, sizeX, sizeZ, gridAxes } = fieldArea(t, centre, data.sizeX, data.sizeZ);
            Material.setUniform(material, 'u_colorMap', Material.tex(data.colorMap));
            Material.setUniform(material, 'u_colorMapArea', { x: originX, y: originZ, z: sizeX, w: sizeZ });
            if (materialDeclaresUniform(material, 'u_colorMapFrameCorner')) {
                // The field corner can lie between adjacent floats at large world coordinates.
                const origin = renderOrigin();
                Material.setUniform(material, 'u_colorMapFrameCorner', { x: originX - origin.x, y: originZ - origin.z, z: 1 });
            }
            const [xx, xz, zx, zz] = gridAxes ?? [1, 0, 0, 1];
            Material.setUniform(material, 'u_colorMapAxes', { x: xx, y: xz, z: zx, w: zz });
            Material.setUniform(material, 'u_colorMapFrom', data.colorMapFrom);
            Material.setUniform(material, 'u_colorMapStrength', strength);
        } else if (overrides?.has('u_colorMapStrength')) {
            clearMaterialUniforms(material, COLOUR_MAP_UNIFORMS);
        }
        if (data.palette) {
            Material.setUniform(material, 'u_palette', Material.tex(data.palette));
            Material.setUniform(material, 'u_paletteOn', 1);
        } else if (overrides?.has('u_paletteOn')) {
            clearMaterialUniforms(material, PALETTE_UNIFORMS);
        }
    }

    private cellsAcross(data: FoliageData): { x: number; z: number } {
        return foliageCellsAcross(data.sizeX, data.sizeZ, data.cellSize);
    }

    /**
     * What makes a Foliage's cells on the workers, when what they are grown against can be handed over as data: no terrain (a flat
     * area) or one a worker can rebuild, water that is baked or absent, and the zones, which are data already. Null when it cannot,
     * and the cells are made here. Cached until the surroundings or the field's map bounds change.
     */
    private awayFor(app: App, entity: Entity, built: BuiltFoliage, revision: string, flatY: number,
                    area: FieldArea): ((cell: FoliageCellSpec) => Promise<MeshData[]>) | null {
        const mapArea = built.density || built.scale ? `:${area.originX}:${area.originZ}:${area.sizeX}:${area.sizeZ}:${area.gridAxes?.join() ?? ""}` : '';
        const key = `foliage:${entity}:${built.epoch}:${revision}:${flatY}${mapArea}`;
        if (built.away?.key === key) return built.away.grow;
        const none = (): null => { built.away = { key, grow: null, grid: null }; return null; };
        const pool = planPool();
        if (!pool) return none();
        const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
        const hasTerrain = terrains?.hasActiveTerrain ?? false;
        const ground = hasTerrain ? terrains!.groundData() : null;
        if (hasTerrain && !ground) return none();
        const water = waterOf(app);
        const waterData = water?.queryData?.() ?? null;
        if (water && !waterData && !water.empty) return none();
        const zones = zonesOf(app, built.data.zoneWorld);
        const density = mapOf(built.density, area), scale = mapOf(built.scale, area);
        const around = (): FoliageSurroundingsSpec => ({ ground, flatY, water: waterData, zones: zones ? [...zones.all()] : [], density, scale });
        const source = built.source;
        const sourceKey = source ? `${key}:mesh` : undefined;
        // Cells are spread over the workers by where they are, as the world's squares are.
        const workerOf = (cell: FoliageCellSpec): number =>
            Math.abs((Math.floor(cell.centerX / 256) * 73856093) ^ (Math.floor(cell.centerZ / 256) * 19349663)) % pool.size;
        const send = <R>(worker: number, request: Record<string, unknown>): Promise<R> =>
            pool.run<R>(worker, request).catch((e: unknown) => {
                forgetSent(worker, key);
                throw e;
            });
        const grow = (cell: FoliageCellSpec): Promise<MeshData[]> => {
            const worker = workerOf(cell), first = firstSend(worker, key);
            const request: FoliageCellRequest = {
                id: 0, type: 'foliageCell', key, cell,
                ...(first ? { around: around() } : {}),
                ...(sourceKey ? { sourceKey, ...(first ? { source: source! } : {}) } : {}),
            };
            return send<MeshData[]>(worker, request as unknown as Record<string, unknown>);
        };
        const grid = (cell: FoliageCellSpec): Promise<GrassGrid | 'edge' | null> => {
            const worker = workerOf(cell), first = firstSend(worker, key);
            const request: GrassGridRequest = { id: 0, type: 'grassGrid', key, cell, ...(first ? { around: around() } : {}) };
            return send<GrassGrid | 'edge' | null>(worker, request as unknown as Record<string, unknown>);
        };
        built.away = { key, grow, grid: source ? null : grid };
        return grow;
    }

    /**
     * Grows cell (cx, cz): its plants, their meshes and the entity that draws them, not yet in the world (its parent is set on publishing).
     * The geometry is made on a worker where `away` can make it, and the cell lands a frame or two later; else it is made here.
     */
    private grow(app: App, parent: Entity, built: BuiltFoliage, cx: number, cz: number,
                 mode: 'instances' | 'grid' | 'mesh', away: ((cell: FoliageCellSpec) => Promise<MeshData[]>) | null,
                 generation: string, signal: AbortSignal, only: number | null,
                 span: readonly [number, number] | null = null): GrownCell | Promise<GrownCell | null> | null {
        const world = app.world;
        if (!world.valid(parent)) return null;
        const data = built.data;
        const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
        const t = world.tryGet(parent, Transform) as TransformData | null;
        if (!t) return null;
        const centre = renderWorldPosition(world, parent, t);
        const cells = this.cellsAcross(data), area = fieldArea(t, centre, data.sizeX, data.sizeZ);
        const sizeX = area.sizeX / cells.x, sizeZ = area.sizeZ / cells.z;
        const [worldX, worldZ] = fieldPoint(area.originX, area.originZ, (cx + 0.5) * sizeX, (cz + 0.5) * sizeZ, area.gridAxes);
        const parentScale = { x: t.worldScale.x || 1, y: t.worldScale.y || 1, z: t.worldScale.z || 1 };
        const localX = ((cx + 0.5) * sizeX - area.sizeX / 2) / Math.abs(parentScale.x);
        const localZ = ((cz + 0.5) * sizeZ - area.sizeZ / 2) / Math.abs(parentScale.z);
        const hasTerrain = terrains?.hasActiveTerrain ?? false;
        // The cell stands on the ground under its centre, not at the entity's height: how far a cell is (what thins its plants) is
        // measured from where they are. On a hill a cell at the entity's height was a hill's height away with the eye in the grass.
        const groundY = (hasTerrain ? terrains!.heightAt(worldX, worldZ) : null) ?? centre.y;
        const lift = (groundY - centre.y) / parentScale.y;
        // Plants thin, each by its own number, to what the next far version keeps before it takes over, and to none at the draw distance.
        const instanced = mode === 'instances';
        if (built.instance) {
            const thins = !built.source || !data.farCards;
            // Instanced plants switch at the placement origin in the renderer. Keep the shader's density fade,
            // but do not make a second decision at the same edge with different floating point precision.
            Material.setUniform(built.instance, 'u_thinLevels', only === null || instanced ? 0 : farLevelsOf(data, !!built.source));
            Material.setUniform(built.instance, 'u_bladeWidth', built.source ? 0 : data.bladeWidth);
            Material.setUniform(built.instance, 'u_bladeHeight', built.source ? 0 : data.bladeHeight);
            Material.setUniform(built.instance, 'u_thinGrow', Math.max(data.farGrow, 1));
            Material.setUniform(built.instance, 'u_thinDistance', thins ? data.lodDistance : 0);
            Material.setUniform(built.instance, 'u_thinKeep', Math.min(Math.max(data.farKeep, 0.01), 1));
            Material.setUniform(built.instance, 'u_thinStep', Math.max(data.farStep, 1.01));
            Material.setUniform(built.instance, 'u_thinEnd', thins ? data.drawDistance : 0);
            Material.setUniform(built.instance, 'u_faceEyeNear', Math.min(Math.max(data.faceEyeNear ?? 0, 0), 1));
            Material.setUniform(built.instance, 'u_faceEye', Math.min(Math.max(data.faceEye ?? 0, 0), 1));
            Material.setUniform(built.instance, 'u_faceEyeBy', Math.max(data.drawDistance * 0.5, 1e-3));
            if (materialDeclaresUniform(built.instance, 'u_plantNumberFromInstance')) Material.setUniform(built.instance, 'u_plantNumberFromInstance', instanced ? 1 : 0);
        }
        const spec: FoliageCellSpec = {
            centerX: worldX, centerZ: worldZ, size: sizeX, sizeZ, gridAxes: area.gridAxes, parentScale, count: Math.floor(data.count), seed: data.seed,
            cellKey: cz * 1000 + cx, minScale: data.minScale, maxScale: data.maxScale, minUp: data.minUp,
            heightMin: data.heightMin, heightMax: data.heightMax,
            waterDepth: data.waterDepth, zonePadding: data.zonePadding ?? 0,
            tags: ['foliage', data.mesh ? 'tree' : 'grass', ...(data.zoneTags ?? '').split(',').map((s) => s.trim()).filter(Boolean)],
            baseY: groundY,
            seats: !!built.source && !!built.instance && (data.faceEye > 0 || data.faceEyeNear > 0),
            paint: data.material ? null : { base: [0.14, 0.3, 0.08], tip: [0.55, 0.72, 0.25] },
            far: { levels: data.farLevels, keep: data.farKeep, grow: data.farGrow, cards: data.farCards, only, up: data.farGrowUp, tilt: (data.farTilt ?? 0) * Math.PI / 180 },
            look: built.source
                ? { kind: 'mesh', card: { u0: data.cardU0, v0: data.cardV0, u1: data.cardU1, v1: data.cardV1 }, tent: data.cardTent === 1 }
                : { kind: 'grass', bladeHeight: data.bladeHeight, bladeWidth: data.bladeWidth, bladeLean: data.bladeLean ?? 0.12 },
        };
        const surroundings = (): CellSurroundings => ({
            ground: hasTerrain ? terrains! : null, flatY: centre.y, water: waterOf(app), zones: zonesOf(app, data.zoneWorld),
            density: mapOf(built.density, area), scale: mapOf(built.scale, area),
        });
        // Where they stand is a few hundred questions of the ground, made here: no worker is needed for what is not geometry.
        if (instanced) {
            const versions = app.measureFrameScope('foliage.place', () => foliageCellVersions(spec, surroundings()));
            return app.measureFrameScope('foliage.landPlants', () => this.landPlants(app, built, cx, cz, localX, lift, localZ, versions, spec, only));
        }
        // Grass the GPU grows: a field whose versions are layers of their own, on a material that can stand blades by a grid.
        if (mode === 'grid' && only !== null) {
            const surfaces = built.surfaces ??= new Map<string, GrassSurface>();
            // The straight near blades are a band of their own on the cell's surface, beside the curved ones.
            const straight = !!span && span[0] > 0;
            const key = `${cx},${cz}`, band = 1 << (straight ? STRAIGHT : only);
            let surface = surfaces.get(key);
            if (away) {
                // The grid is made on a worker, one ask for every band of the cell, and the cell lands on a later frame within the field's
                // budget: made here, a turn of the view over a meadow stopped the frame for each cell it brought into reach. The layer is
                // asked for every cell at once, so nothing here may be made outside the landing queue: a grid a worker could not make is
                // made here as the cell lands, and the next ask sends the surroundings again.
                const fresh = !surface || (surface.bands & band) !== 0;
                const asks = built.gridAsks ??= new Map();
                let ask = fresh ? asks.get(key) : undefined;
                if (fresh && !ask) {
                    const gridAway = built.away?.grid;
                    const made: Promise<GrassGrid | 'edge' | null | 'here'> = gridAway ? gridAway(spec).catch((e: unknown) => {
                        if (!built.gridFailed) log.warn('foliage', 'a worker failed a grass grid; it is made on the main thread as the cell lands', e);
                        built.gridFailed = true;
                        return 'here' as const;
                    }) : Promise.resolve('here' as const);
                    asks.set(key, made);
                    void made.finally(() => { if (asks.get(key) === made) asks.delete(key); });
                    ask = made;
                }
                const field = app.getResource(FoliageRes);
                const current = (): boolean => !signal?.aborted && built.generation === generation && app.world.valid(parent);
                return Promise.resolve(fresh ? ask! : surface!.grid).then(async (answer) => {
                    // Boundary cells take the per-blade ground query, on a worker as a field of mesh cells does.
                    const meshes = answer === 'edge' && current()
                        ? await (built.away?.grow?.(spec).catch(() => null) ?? Promise.resolve(null)) : null;
                    return new Promise<GrownCell | null>((resolve, reject) => field.landed_.push(() => {
                        if (!current()) { resolve(null); return; }
                        try {
                            const grid = answer === 'here' ? app.measureFrameScope('foliage.grassGrid', () => grassCellGrid(spec, surroundings())) : answer;
                            if (grid === 'edge') {
                                resolve(this.land(app, built, cx, cz, localX, lift, localZ, meshes ?? buildFoliageCell(spec, surroundings(), built.source), true, span));
                                return;
                            }
                            if (!grid) { resolve({ entity: null, handles: [] }); return; }
                            // The bands of a cell that land together share its surface: whichever lands first makes it.
                            const here = surfaces.get(key);
                            const held = here && !(here.bands & band) ? here : { grid, texture: 0, bands: 0 };
                            const cell = app.measureFrameScope('foliage.landGrass', () => this.landGrass(app, built, cx, cz, localX, lift, localZ, spec, held, only, span));
                            resolve(holdGrassSurface(surfaces, key, held, band, cell));
                        } catch (e) { reject(e); }
                    }));
                });
            }
            // A second request for a resident band is an explicit chunk invalidation within this generation.
            if (!surface || (surface.bands & band)) {
                const grid = app.measureFrameScope('foliage.grassGrid', () => grassCellGrid(spec, surroundings()));
                if (grid === 'edge') {
                    surfaces.delete(key);
                    surface = undefined;
                } else surface = { grid, texture: 0, bands: 0 };
            }
            if (surface) {
                const cell = app.measureFrameScope('foliage.landGrass', () => this.landGrass(app, built, cx, cz, localX, lift, localZ, spec, surface, only, span));
                return holdGrassSurface(surfaces, key, surface, band, cell);
            }
            // Boundary cells use the regular per-blade ground query, on the worker when available.
        }
        const here = (): MeshData[] => buildFoliageCell(spec, surroundings(), built.source);
        if (away) {
            const field = app.getResource(FoliageRes);
            // A worker that fails a cell does not leave a hole in the field: that cell is made here, and so are the ones after it.
            const made = away(spec).catch((e: unknown) => {
                if (built.away?.grow) log.warn('foliage', 'the workers failed a cell; this field grows its cells on the main thread from here', e);
                if (built.away) built.away = { ...built.away, grow: null };
                return null;
            });
            return made.then((meshes) => new Promise<GrownCell | null>((resolve, reject) => {
                // Put in the world on a later frame, within its budget; not at all if the field has moved on while it was being made.
                field.landed_.push(() => {
                    if (signal?.aborted || built.generation !== generation || !app.world.valid(parent)) { resolve(null); return; }
                    try { resolve(this.land(app, built, cx, cz, localX, lift, localZ, meshes ?? here(), only !== null, span)); } catch (e) { reject(e); }
                });
            }));
        }
        return this.land(app, built, cx, cz, localX, lift, localZ, here(), only !== null, span);
    }

    /**
     * Puts a grass cell in the world as the GPU grows it: the patch of blades the field shares for this version, and a grid of the ground
     * under the cell (GRASS_GRID_SIDE texels a side, four bytes each) that the shader stands each blade on. A cell holds no blade of its own:
     * no geometry is made for it, on a worker or here, and none is kept to bring back after a lost device; its grid is sent again.
     */
    private landGrass(app: App, built: BuiltFoliage, cx: number, cz: number, localX: number, lift: number, localZ: number,
                      spec: FoliageCellSpec, surface: GrassSurface, only: number, span: readonly [number, number] | null = null): GrownCell {
        const grid = surface.grid;
        if (!grid) return { entity: null, handles: [] };
        const world = app.world, data = built.data, field = app.getResource(FoliageRes);
        const straight = !!span && span[0] > 0;
        const key = `grass:${only}${straight ? ':straight' : ''}`;
        built.shared ??= new Map();
        let patch = built.shared.get(key) ?? 0;
        if (!patch) {
            const made = buildGrassTemplate(spec, only, straight);
            patch = made ? app.getResource(Assets).createMesh(made) : 0;
            if (!patch) return { entity: null, handles: [] };
            patchBlades.set(patch, grassPatchBlades(made!));
            built.shared.set(key, patch);
            holdShared(field, patch);
        }
        // Turned and slid round the cell by a number of its own, so the one patch never shows as a pattern across cells. Never mirrored:
        // a mirrored blade shows its back where its front was, and is lit as its back, so a mirrored cell stood darker than its neighbours.
        const pick = Math.abs(Math.imul(cx + 7919, 73856093) ^ Math.imul(cz + 104729, 19349663) ^ Math.imul(spec.seed | 0, 83492791));
        const square = Math.abs(grid.sizeX - grid.sizeZ) < 1e-3 * Math.max(grid.sizeX, 1);
        const turns: [number, number, number, number][] = square
            ? [[1, 0, 0, 1], [0, 1, -1, 0], [-1, 0, 0, -1], [0, -1, 1, 0]]
            : [[1, 0, 0, 1], [-1, 0, 0, -1]];
        const [a, b, c, d] = turns[pick % turns.length]!;
        const shift: [number, number] = [((pick >>> 8) % 1009) / 1009 * grid.sizeX, ((pick >>> 18) % 1013) / 1013 * grid.sizeZ];
        // Only the blades that stand here are drawn: a mesh of the patch's vertices and the indices of those blades. Over half a meadow's
        // blades stand nowhere in their cell, and were drawn, every vertex of them, to be folded to a point.
        const blades = patchBlades.get(patch);
        const standing = blades ? app.measureFrameScope('foliage.grassStanding', () => grassStandingIndices(blades, grid, [a, b, c, d], shift)) : null;
        if (standing && standing.length === 0) return { entity: null, handles: [] };
        const needsTexture = !surface.texture;
        if (needsTexture) {
            const texture = createTextureFromPixels(app.wasmModule, { width: grid.side, height: grid.side, pixels: grid.bytes }, TextureContent.Composed, false,
                { filterMode: 'nearest', wrapMode: 'clamp', srgb: false });
            if (!texture) return { entity: null, handles: [] };
            surface.texture = texture;
            // One upload and one recovery callback for all bands standing on this grid.
            provideTextureContent(texture, () => { updateTextureSubregion(app.wasmModule, texture, 0, 0, grid.side, grid.side, grid.bytes); return true; });
        }
        const assets = app.getResource(Assets);
        let own = 0, instance = 0, cell: Entity | undefined;
        try {
            if (standing && typeof assets.borrowMesh === 'function') own = app.measureFrameScope('foliage.borrowMesh', () => assets.borrowMesh(patch, standing));
            instance = Material.createInstance(built.instance);
            Material.setUniform(instance, 'u_grassGridOn', 1);
            Material.setUniform(instance, 'u_grassGrid', Material.tex(surface.texture));
            Material.setUniform(instance, 'u_grassCell', { x: grid.sizeX, y: grid.sizeZ, z: grid.min, w: grid.range });
            Material.setUniform(instance, 'u_grassTurn', { x: a, y: b, z: c, w: d });
            Material.setUniform(instance, 'u_grassShift', { x: shift[0], y: shift[1], z: 0, w: 0 });
            if (span) Material.setUniform(instance, 'u_grassSpan', { x: span[0], y: span[1], z: 0, w: 0 });
            // Grow the flat patch's box by the blade height and the ground displacement.
            const reach = Math.max(Math.abs(grid.min), Math.abs(grid.min + grid.range)) + data.bladeHeight * Math.max(data.maxScale, 1) * 2;
            Material.setUniform(instance, 'u_vertexReach', reach);
            cell = world.spawn(`FoliageCell ${cx},${cz}`);
            world.insert(cell, RuntimeOnly);
            world.insert(cell, Transform, { position: { x: localX, y: lift, z: localZ } });
            world.insert(cell, MeshRenderer, {
                mesh: own || patch, material: instance, lit: true, opaque: true, cullBackfaces: false,
                castShadows: data.castShadows !== false, color: { r: 1, g: 1, b: 1, a: 1 },
            } as Partial<MeshRendererData>);
        } catch (error) {
            // An unpublished band gets no release callback. Other bands still own any existing texture.
            if (cell !== undefined && world.valid(cell)) world.despawn(cell);
            if (instance) Material.release(instance);
            if (own) assets.releaseBuiltMesh(own);
            if (needsTexture) releaseGrassTexture(surface);
            throw error;
        }
        holdShared(field, patch);
        drawWith(field, cell, built.instance);
        const grids = gridInstancesOf(field);
        grids.set(cell, instance);
        return {
            entity: cell, handles: own ? [own] : [], shared: [patch],
            dispose: () => {
                Material.release(grids.get(cell) ?? instance);
                grids.delete(cell);
            },
        };
    }

    /**
     * Puts a mesh field's cell in the world as placements: under the cell, an entity a version that draws the field's shared mesh for it once a
     * plant, from where the version takes over to where the next does. A cell costs its plants' matrices; the geometry is the field's, once.
     */
    private landPlants(app: App, built: BuiltFoliage, cx: number, cz: number, localX: number, lift: number, localZ: number,
                       versions: readonly CellVersion[], spec: FoliageCellSpec, only: number | null): GrownCell {
        if (versions.length === 0) return { entity: null, handles: [] };
        const world = app.world, data = built.data, field = app.getResource(FoliageRes);
        const placements = getComponent('MeshInstances')!;
        const painted = !!spec.paint;
        const cell = world.spawn(`FoliageCell ${cx},${cz}`);
        world.insert(cell, RuntimeOnly);
        world.insert(cell, Transform, { position: { x: localX, y: lift, z: localZ } });
        const shared: number[] = [], drawn: Entity[] = [];
        const last = only === null ? versions[versions.length - 1]!.level : farLevelsOf(data, true);
        const untrack: (() => void)[] = [];
        for (const version of versions) {
            const level = version.level;
            const from = level === 0 ? 0 : takesOverAt(data, level);
            if (from >= data.drawDistance) break;
            const next = level < last ? takesOverAt(data, level + 1) : Infinity;
            const hasNext = next < data.drawDistance;
            const mesh = this.sharedMesh(app, field, built, spec, version, only);
            if (!mesh) continue;
            holdShared(field, mesh);
            shared.push(mesh);
            const e = world.spawn(version.cards ? 'cards' : `plants ${level}`);
            world.insert(e, RuntimeOnly);
            world.insert(e, Transform, {});
            world.insert(e, MeshRenderer, {
                mesh, material: built.instance || data.material, lit: true, opaque: true, cullBackfaces: false,
                castShadows: data.castShadows !== false, color: { r: 1, g: 1, b: 1, a: 1 },
            } as Partial<MeshRendererData>);
            world.insert(e, placements, {
                lod1Mesh: 0, lodDistance: 0, lod2Mesh: 0, lod2Distance: 0,
                minDistance: from, drawDistance: hasNext ? next : data.drawDistance, shadowDistance: 0,
                distanceRange: plantRange(level > 0, hasNext),
            });
            world.setParent(e, cell);
            writeMeshInstances(app, e, buildPlacements(version.plants, (plant) => plantTint(plant, painted)));
            if (level > 0 || hasNext) untrack.push(this.bands_.add(e, from, hasNext ? next : Infinity));
            if (built.instance) { drawWith(field, e, built.instance); drawn.push(e); }
        }
        return { entity: cell, handles: [], shared, drawn, dispose: () => { for (const stop of untrack) stop(); } };
    }

    /** The field's mesh for one version of its plants, made the first time a cell asks for it. */
    private sharedMesh(app: App, field: FoliageField, built: BuiltFoliage, spec: FoliageCellSpec, version: CellVersion, only: number | null): number {
        const source = built.source;
        if (!source) return 0;
        // A band's mesh carries its band; versions a cell holds together are told apart by distance alone, and share the near one's.
        const far = version.level > 0 && !!built.farSource;
        const key = version.cards ? 'cards' : only === null ? (far ? 'far' : 'mesh') : `band:${version.level}`;
        built.shared ??= new Map();
        const known = built.shared.get(key);
        if (known) return known;
        const look = spec.look;
        const made = version.cards && look.kind === 'mesh'
            ? buildPlantCards(source, look.card, spec.paint, look.tent)
            : buildPlantMesh(far ? built.farSource! : source, spec.paint, only === null ? undefined : version.level, !!spec.seats);
        const handle = app.getResource(Assets).createMesh(made);
        if (handle === 0) { log.warn('foliage', 'the engine refused the geometry of a plant'); return 0; }
        built.shared.set(key, handle);
        holdShared(field, handle);
        return handle;
    }

    /** Puts a cell's geometry in the world: its meshes on the GPU and the entity that draws them (its parent is set on publishing). */
    private land(app: App, built: BuiltFoliage, cx: number, cz: number, localX: number, lift: number, localZ: number, meshes: MeshData[], banded = false,
                 span: readonly [number, number] | null = null): GrownCell {
        if (meshes.length === 0) return { entity: null, handles: [] };
        // A boundary cell of a near version split in two is grown by both its layers: each draws in its own span only, as a grid cell does.
        if (span && built.instance) {
            const instance = Material.createInstance(built.instance);
            Material.setUniform(instance, 'u_grassSpan', { x: span[0], y: span[1], z: 0, w: 0 });
            try {
                const grown = this.landWith(app, built, cx, cz, localX, lift, localZ, meshes, banded, instance);
                if (grown.entity === null) { Material.release(instance); return grown; }
                return { ...grown, dispose: () => Material.release(instance) };
            } catch (e) { Material.release(instance); throw e; }
        }
        return this.landWith(app, built, cx, cz, localX, lift, localZ, meshes, banded, built.instance || built.data.material);
    }

    private landWith(app: App, built: BuiltFoliage, cx: number, cz: number, localX: number, lift: number, localZ: number, meshes: MeshData[],
                     banded: boolean, material: number): GrownCell {
        const world = app.world, data = built.data;
        const assets = app.getResource(Assets);
        const handles: number[] = [];
        for (const mesh of meshes) {
            const handle = assets.createMesh(mesh);
            if (handle === 0) {
                log.warn('foliage', `the engine refused the geometry of cell ${cx},${cz}`);
                for (const h of handles) assets.releaseBuiltMesh(h);
                throw new Error(`the engine refused the geometry of cell ${cx},${cz}`);
            }
            handles.push(handle);
        }

        const cell = world.spawn(`FoliageCell ${cx},${cz}`);
        world.insert(cell, RuntimeOnly);
        world.insert(cell, Transform, { position: { x: localX, y: lift, z: localZ } });
        world.insert(cell, MeshRenderer, {
            mesh: handles[0]!, material, lit: true, opaque: true, cullBackfaces: false,
            castShadows: data.castShadows !== false,
            color: { r: 1, g: 1, b: 1, a: 1 },
        } as Partial<MeshRendererData>);
        // A version that is a layer of its own is drawn in its band by its shader and let go with its layer: nothing picks among versions.
        const lodDef = banded ? null : getComponent('LODGroup');
        if (lodDef) {
            // The component's distances as the screen sizes the engine compares, on the sphere it will measure: the one round the
            // plants this cell grew, not round the cell — a cell with a few plants at one edge is a fraction of its own square.
            const radius = lodSphereRadius(handles.length > 1 ? meshes : [meshes[0]]);
            const step = Math.max(data.farStep, 1.01);
            const sizeAt = (level: number): number => (handles[level] ? lodSizeAtDistance(radius, data.lodDistance * Math.pow(step, level - 1)) : 0);
            // An orthographic field moving from distance bands to screen LOD
            // still has its draw limit from the ground cells' streaming radius.
            const cullSize = farLevelsOf(data, !!built.source) > 0 ? 0 : lodCullSizeWithin(radius, data.drawDistance);
            world.insert(cell, lodDef, {
                lod1: handles[1] ?? 0, lod2: handles[2] ?? 0, lod3: handles[3] ?? 0,
                lod1Size: sizeAt(1), lod2Size: sizeAt(2), lod3Size: sizeAt(3),
                cullSize, hysteresis: 0.1, enabled: true,
            });
        }
        // Counted, so the instance outlives a change of material for as long as this cell does: a cell of the old generation stands
        // until its new version is published, and drawn with an instance already let go it would show its plants' data as colour.
        if (built.instance) drawWith(app.getResource(FoliageRes), cell, built.instance);
        return { entity: cell, handles };
    }

    private sweep(app: App, field: FoliageField): void {
        for (const [entity, built] of field.built_) {
            if (app.world.valid(entity) && app.world.has(entity, Foliage)) continue;
            if (app.hasResource(ProceduralChunksRes)) for (let level = 0; level <= STRAIGHT; level++) app.getResource(ProceduralChunksRes).remove(layerOf(entity, level));
            if (built.instance) field.retired_.push({ instance: built.instance, frames: 2 });
            retireShared(field, built);
            field.built_.delete(entity);
        }
        for (let i = field.retired_.length - 1; i >= 0; i--) {
            const r = field.retired_[i]!;
            if (r.frames > 0) r.frames--;
            if (r.frames > 0 || field.instanceCells_.has(r.instance)) continue;
            Material.release(r.instance);
            field.retired_.splice(i, 1);
        }
    }
}

export const foliagePlugin: Plugin = new FoliagePlugin();
