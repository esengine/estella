// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    terrainPlugin.ts
 * @brief   The `Terrain` component: a CDLOD quadtree of one shared patch with heights read from GPU pages.
 * @details Nodes are instanced MeshRenderers; pages are built coarse first. Collision tiles around movers and
 *          `heightAt` use the finest surface (surface.ts).
 */
import type { App, Plugin } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { defineResource, Time } from '../ecs/resource';
import { readProjection } from '../ecs/componentProjection';
import {
    defineComponent, MeshRenderer, RuntimeOnly, Transform,
    type ComponentDef, type TransformData,
} from '../ecs/component';
import { Assets, type AssetsData } from '../asset/AssetPlugin';
import type { MaterialShaderSource } from '../asset/loaders/MaterialShaderAssetLoader';
import { Material, MATERIAL_FORMAT_VERSION, clearMaterialUniforms, isTextureRef, materialDeclaresUniform, materialRevision, packUniformFloats, shaderDeclaresUniform } from '../render/material';
import { DeviceStatus, Renderer, canCancelMaterialBakes, cancelMaterialBakesFor, getDeviceStatus, type RenderTargetHandle } from '../render/renderer';
import { DeviceSource, deviceStamp } from '../render/deviceSource';
import { Derived, readSource, type Stamp } from '../render/derivedState';
import { BlendMode } from '../render/blend';
import { holdShaderWarmup, isShaderWarming } from '../render/shaderWarmup';
import { createTextureFromPixels, createTextureArrayFromPixels, updateTextureSubregion } from '../runtime/runtimeAssets';
import { getResourceManager } from '../wasm/resourceManager';
import { TextureContent } from '../wasm';
import { onPrepareRenderView, RenderViewpoint, renderViewpoint, type Viewpoint } from '../camera/RenderViewpoint';
import { onRenderOriginPushed, renderOrigin } from '../render/renderOrigin';
import { log } from '../util/logger';
import { bakesOf } from '../runtime/bakes';
import type { Color, Entity, Vec3, Vec4 } from '../types';
import { erosionJob, heightfieldFromPixels, heightfieldWithCells, HeightmapFormat, type Heightfield } from './heightfield';
import { findGroundPath, type ReachOptions, type ReachResult } from './reach';
import { paintWeights } from './paint';

export { paintWeights };
import { GroundEdit } from './groundEdit';
import { LandscapeRenderer } from './landscapeRenderer';
import { dropWorldTranslation, placeWorldTranslation } from '../render/worldTranslation';
import type { World } from '../ecs/world';
import { renderWorldPosition } from '../render/renderWorldPosition';
import type { LandscapeSpline } from './landscapeSpline';
import { dominantTerrainLayer, terrainPaintTargets, parseTerrainLayerInfo, parseTerrainPhysicalMaterial, type TerrainPhysicalMaterial, type TerrainPaintBinding, type TerrainPaintTarget } from './paintLayers';
import { collisionMaterialGroups } from './collisionMaterials';
import { FieldSource, ModifiedSource, NoiseSource, type NoiseParams, type TerrainModifier, type TerrainSource } from './source';
import { PageJoins, pageJoinRows } from './pageJoins';
import { balanceResidentTerrainCut, fitRange, heightRangeDistance, levelRange, nodeKey, orthographicGroundEye, parentOf, retainsTerrainCut, sameTerrainZoomCells, TERRAIN_CORNER_ENCODING, TERRAIN_EDGE_ENCODING, TERRAIN_LEVEL_ENCODING, terrainDisplacementData, terrainLevelCount, terrainMorphEdges, terrainZoomBounds, type TerrainZoomBounds, type QuadtreeParams, type TerrainLodEye, type TerrainMotion, type TerrainNode } from './quadtree';
import { orthographicLodDistance, perspectiveLodRangeScale } from '../render/lodDistance';
import { PAGE_SHARE } from './pageFit';
import { discardUnwantedPageReplies, uploadPageReplies, pageRequestReserve, fieldPageSlopeRadius, makePage, makePageJob, orderPageRequests, pageContentVersion, pageHeightRange, pageRangesFit, pageSampleStep, PageRangeRow, PageTable, resolvePageCut,
    PAGE_SIDE, PAGE_TEXELS, PATCH_CELLS, type PageCutCache, type PageImage, type Repaint } from './pages';
import { noiseProvider, ProviderSource, terrainProvider, terrainProvidersRevision, TerrainUnavailable, type TerrainProvider } from './provider';
import { buildPatchMesh } from './patch';
import { TerrainSurface, TILE_CELLS, type SurfaceTile } from './surface';
import { TiledTerrainSurface } from './tiledSurface';
import { registerSurfaceResolver } from '../surface/surface';
import { firstSend, forgetSent, planPool } from '../runtime/planPool';
import { groundHeightAt, groundNormalAt, groundPaintAt, groundPaintInTerrain, groundSampleAt, type GroundData, type GroundSample } from './groundQuery';
import { CollisionGeometryRes, collisionGeometryOf } from '../runtime/collisionGeometry';
import { chunksOf, ProceduralChunksRes } from '../residency/chunks';
import { movers } from './movers';
import {
    ImageRevisions, imagePixelsAt, refreshGroundLayers, releaseLayerArrays, type GroundLayerState, type LayerSourceWatch,
} from './layerArrays';
import { bindGroundHexPhases, bindLayerBlendPhases, bindLayerMacroPhases, bindLayerRepeatPhases, bindStrataWarpPhase } from './groundPhases';
import {
    DEFAULT_LAYER_FAR_SCALE, DEFAULT_LAYER_SHADER_TILE, DEFAULT_STRATA_SPAN, LAYER_HEX_BLEND_END, LAYER_WIDE_BLEND_START,
    LEGACY_TERRAIN_TILES, SURFACE_VIEW_DISTANCE_FRACTION,
} from './layerSurfaceShader';
import { SurfaceCache, surfaceAtlasLayout, type SurfaceBakeBasis, type SurfaceRequest } from './surfaceCache';
import { NodePlacementTracker, syncPageMesh, type NodePlacement } from './nodePlacement';
import { isMiniGame } from '../platform';
import { Quality, qualityProfileOf } from '../render/qualityRuntime';
import { defaultQualityProfile, type QualityProfile } from '../render/quality';
import { RuntimeConfig } from '../defaults';
import { createPageAtlases, releasePageAtlases, type PageAtlases } from './atlases';
import { currentPageDrawFailure, pageDrawFailure, pagesOutlivedDevice, type PageDrawFailure } from './pageDevice';
import { PageBaker, PageDrawPace, pageBakeFits, pageOverride, PAGE_BAKE_FIELD_LIMIT, type PageAsk, type PageDraws } from './pageBake';
import { parseTerrainTiles, readTileOverview, TiledSource } from './tiles';
import { coversTerrainTiles, terrainTileDocumentKey, terrainTileImageRefs, type TerrainTilesDocument } from './tileDocument';
import { TiledGroundEdit } from './tiledGroundEdit';
import type { Brush, BrushMask } from './sculpt';
import type { TerrainPaintSettings } from './weightBrush';
import { brushShapeId, brushCurveId } from './brushPreview';

/**
 * Terrain Layers blends mask heights in [0, 1] around 0.5 and scales each by its tile size.
 * Ground position in the vertex shader is independent of the node's model height box.
 */
function layerDisplacementPadding(material: number): number {
    const amount = Material.getUniform(material, 'u_layerDisplace');
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return 0;
    const layers = Material.getUniform(material, 'u_layerCount');
    const count = typeof layers === 'number' ? Math.min(8, Math.round(layers)) : 0;
    let largest = 0;
    for (let first = 0; first < count; first += 4) {
        const value = Material.getUniform(material, first === 0 ? 'u_tiles0' : 'u_tiles1');
        const tiles = value !== undefined && !isTextureRef(value) ? packUniformFloats(value) : undefined;
        for (let i = 0; i < 4 && first + i < count; i++) {
            largest = Math.max(largest, Math.abs(tiles?.[i + 1] ?? DEFAULT_LAYER_SHADER_TILE));
        }
    }
    return amount * largest * 0.5;
}

/** The engine's own provider of ground without end: seeded noise of the world's position. */
export const NOISE_PROVIDER = 'estella:noise';

/** How far the ground goes: an area of its own size, or for ever. */
export const TerrainExtent = { Area: 0, Infinite: 1 } as const;

function terrainAreaIntersects(data: TerrainData, origin: { x: number; z: number },
    [minX, minZ, maxX, maxZ]: readonly [number, number, number, number]): boolean {
    return data.extent !== TerrainExtent.Area ||
        (minX <= origin.x + data.sizeX / 2 && maxX >= origin.x - data.sizeX / 2 &&
         minZ <= origin.z + data.sizeZ / 2 && maxZ >= origin.z - data.sizeZ / 2);
}

/** The fields of the `Terrain` component. @experimental */
export interface TerrainData {
    /** Editable road and path network in terrain-local coordinates. */
    landscapeSpline?: LandscapeSpline;
    /** Stable weightmap slots and reusable layer information for painted terrain. */
    paintLayers?: TerrainPaintBinding[];
    /** {@link TerrainExtent}: an area `sizeX` by `sizeZ`, or ground that goes on for ever (from a provider, read anywhere). */
    extent: number;
    /**
     * Ground read from a provider (without end, or an area with no heightmap, a window on it where the area stands): the provider
     * (`estella:noise`, the engine's noise, or one a game registers with registerTerrainProvider), the world it belongs to as the game
     * names it, and the generator version that world was made with.
     */
    provider: string;
    world: string;
    generatorVersion: number;
    heightmap: string;
    /** A `.esterrain` (project path): the area's ground as tiles read where they are looked at, and an overview for the rest. Takes the heightmap's place. */
    tiles: string;
    /** How the heightmap holds its heights: a {@link HeightmapFormat}. */
    heightmapFormat: number;
    splatmap: string;
    splatmap2: string;
    /** A picture laid over the whole of an area and mixed into the ground's colour by its alpha: a meadow's flowers, a map's regions, scorched ground. */
    colorMap: number;
    /** How much of the colour map is mixed in where its alpha is whole. */
    colorMapStrength: number;
    /** An image over the whole of an area whose red says how much of the sky reaches the ground there: a baked occlusion, for the folds no screen-space pass can see across. */
    occlusionMap: number;
    /** How much of the occlusion map is applied. */
    occlusionStrength: number;
    /**
     * 0 to 1: how much the ground's horizon hides the sun: wherever it stands lower than the ground toward it, so a range throws its
     * shadow across a valley however far off it stands. Read from the occlusion map and the horizon map together, as a land bakes
     * them; 0 for a map that is only grey.
     */
    horizonShadow: number;
    /**
     * The rest of the horizon a land bakes beside its occlusion map: red, green, blue and alpha how high the ground stands toward
     * south-west, west, north-west and north (the occlusion map's green, blue and alpha hold east, south-east and south).
     */
    horizonMap: number;
    /**
     * The terrain layers (`.esterrainlayer` files, up to eight) the ground is drawn with, in the order the paint weighs them. With any,
     * the ground is drawn on the Terrain Layers shader (its material, if one is named, must be on it); with none, by the four colours.
     */
    layers: string[];
    /** A material on the Terrain shader. Empty draws the layer colours onto the ground. */
    material: number;
    /** An area's size along x and z, centred on its entity; for ground without end, the span `frequency` hills are spread over. */
    sizeX: number;
    sizeZ: number;
    /** World height of the highest ground. */
    height: number;
    /** The finest cell of the ground's mesh, in world units: what it is drawn at near the eye. */
    cellSize: number;
    /** Above 1 the finest cells reach further out before the ground coarsens. */
    detail: number;
    /** How far ground without end is drawn. */
    drawDistance: number;
    /**
     * Whether the ground's surface is baked into pages (a runtime virtual texture): from level {@link virtualTextureFrom} out, each node
     * of ground is drawn from its page of colour, roughness, normal and occlusion, made once, instead of reading every layer at every
     * pixel. Ground with layers only; steep ground and ground whose page is not made yet are drawn from the layers.
     */
    virtualTexture: boolean;
    /** The first level of the quadtree drawn from its baked surface: 0 the nearest ground too, 1 (the default) all but it. */
    virtualTextureFrom: number;
    /**
     * Whether the ground between a heightmap's samples is curved (through sixteen samples, never above or below those about it)
     * where it is otherwise four samples joined flat. With it a `cellSize` finer than the heightmap draws round ground close to,
     * where without it the finer cells only cut the same facets smaller. A heightmap or tiles over an area; a provider's ground is as it was.
     */
    smooth: boolean;
    /** Whether bodies collide with the ground; how far round each thing that moves on it the ground is built for collision; its layer and friction. */
    collision: boolean;
    collisionDistance: number;
    collisionLayer: number;
    friction: number;
    /** Noise ground: the seed, how many hills across, how many octaves, how rough, how ridged, and (an area's) how many samples. */
    seed: number;
    frequency: number;
    octaves: number;
    persistence: number;
    ridged: number;
    resolution: number;
    /** How far the noise is bent by noise of its own, 0 to 1: winding valleys and bent ridges instead of round hills. */
    warp: number;
    /** How much rain wears the ground, 0 to 4: an area is worn drop by drop (dirt where the water ran), ground without end by its noise. */
    erosion: number;
    /** Painting: how steep ground must be to turn to rock (0 flat, 1 sheer), and the heights, 0 to 1, where dirt and snow start. */
    rockSlope: number;
    dirtHeight: number;
    snowHeight: number;
    /** The four layers: grass, dirt, snow, rock. With no material these are the colours the ground is drawn in; a material has its own layers and tints. */
    layerColor0: Color;
    layerColor1: Color;
    layerColor2: Color;
    layerColor3: Color;
}

const rgb = (r: number, g: number, b: number): Color => ({ r, g, b, a: 1 });

/**
 * The ground. Presence is the opt-in; its children are the quadtree's nodes, drawn as instances of one patch.
 *
 * @experimental
 */
export const Terrain: ComponentDef<TerrainData> = /* @__PURE__ */ defineComponent<TerrainData>('Terrain', {
    extent: TerrainExtent.Area, provider: NOISE_PROVIDER, world: '', generatorVersion: 1, heightmap: '', tiles: '', heightmapFormat: HeightmapFormat.Grey, splatmap: '', splatmap2: '', horizonShadow: 0, horizonMap: 0, colorMap: 0, colorMapStrength: 1, occlusionMap: 0, occlusionStrength: 1, layers: [] as string[], material: 0,
    landscapeSpline: { points: [], segments: [] }, paintLayers: [] as TerrainPaintBinding[],
    // Lengths at the engine's reference of 100 units a metre (ecs/worldUnits.ts): a kilometre of ground 150 m high on 2 m cells in any project.
    sizeX: 100000, sizeZ: 100000, height: 15000, cellSize: 200, detail: 1, drawDistance: 400000, virtualTexture: false, virtualTextureFrom: 1, smooth: false,
    collision: true, collisionDistance: 6400, collisionLayer: 0, friction: 0.6,
    seed: 1, frequency: 3, octaves: 5, persistence: 0.5, ridged: 0.35, resolution: 257, warp: 0, erosion: 0,
    rockSlope: 0.35, dirtHeight: 0.62, snowHeight: 0.88,
    layerColor0: /* @__PURE__ */ rgb(0.28, 0.46, 0.2), layerColor1: /* @__PURE__ */ rgb(0.45, 0.36, 0.24),
    layerColor2: /* @__PURE__ */ rgb(0.93, 0.95, 0.98), layerColor3: /* @__PURE__ */ rgb(0.4, 0.38, 0.36),
}, {
    assetFields: [
        { field: 'heightmap', type: 'image' }, { field: 'tiles', type: 'terrain-tiles' },
        { field: 'splatmap', type: 'image' }, { field: 'splatmap2', type: 'image' },
        { field: 'colorMap', type: 'texture' }, { field: 'occlusionMap', type: 'texture' }, { field: 'horizonMap', type: 'texture' },
        { field: 'material', type: 'material' },
    ],
    discoverAssets: (data) => {
        const refs = Terrain.assetFields.flatMap(({ field, type }) => {
            const path = data[field];
            return typeof path === 'string' && path ? [{ type, path }] : [];
        });
        for (const path of (data.layers ?? []) as string[]) if (path) refs.push({ type: 'terrain-layer', path });
        for (const b of (data.paintLayers ?? []) as TerrainPaintBinding[]) {
            if (b.info && !b.info.startsWith('builtin:')) refs.push({ type: 'terrain-layer-info', path: b.info });
            if (b.physicalMaterial) refs.push({ type: 'physical-material', path: b.physicalMaterial });
        }
        const graph = data.landscapeSpline as LandscapeSpline | undefined;
        for (const entry of [...(graph?.points ?? []), ...(graph?.segments ?? []).flatMap(s => s.meshes)]) {
            if (entry.mesh) refs.push({ type: 'mesh', path: entry.mesh });
            if (entry.material) refs.push({ type: 'material', path: entry.material });
        }
        return refs;
    },
    worldUnitFields: ['sizeX', 'sizeZ', 'height', 'cellSize', 'drawDistance', 'collisionDistance'],
    fields: {
        extent: { enum: [{ label: 'Area', value: TerrainExtent.Area }, { label: 'Infinite', value: TerrainExtent.Infinite }], category: 'Shape', tooltip: 'An area of its own size, from a heightmap or noise; or ground that goes on for ever, from noise read anywhere (the same seed is the same ground).' },
        provider: { category: 'Shape', tooltip: 'The generator the ground is made by, without end or (with no heightmap) in an area: estella:noise, or one the game registers. The same provider, world, seed and version are the same ground on every machine, and two areas side by side join.' },
        world: { category: 'Shape', tooltip: 'The world (a planet, a level) the ground belongs to, as the game names it; handed to the provider.' },
        generatorVersion: { min: 1, step: 1, category: 'Shape', tooltip: 'The generator version the world was made with. A version the provider no longer has fails the terrain rather than growing other ground under what was built.' },
        heightmap: { tooltip: 'A heightmap image, read as data (shipped as the PNG it is). Empty makes the ground from noise; a heightmap that cannot be read fails the terrain instead.', category: 'Shape', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        tiles: { category: 'Shape', tooltip: 'A .esterrain: the ground as tiles, read near where it is looked at and let go far from it, with a coarse overview for the rest. Takes the heightmap\'s place.', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        heightmapFormat: { enum: [{ label: 'Grey (8 or 16 bit)', value: HeightmapFormat.Grey }, { label: 'Red + green (16 bit)', value: HeightmapFormat.RedGreen16 }], category: 'Shape', tooltip: 'How the heightmap holds its heights: grey (or red) at the depth of the file, 16 bits from a 16-bit PNG; or sixteen bits across red (high byte) and green (low byte) of an 8-bit image.', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        splatmap: { tooltip: 'An image whose red, green, blue and alpha are the weights of grass, dirt, snow and rock.', category: 'Layers', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        splatmap2: { tooltip: 'An image whose red, green, blue and alpha are the weights of layers 5 to 8.', category: 'Layers', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        colorMap: { tooltip: 'A picture laid over the whole area and mixed into the ground\'s colour by its alpha. Its Use is Colour.', category: 'Layers', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        colorMapStrength: { min: 0, max: 1, step: 0.01, slider: true, category: 'Layers', tooltip: 'How much of the colour map is mixed in where its alpha is whole.', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        occlusionMap: { tooltip: 'An image over the whole area whose red says how much of the sky reaches the ground: white all of it, black none. It dims the light from all round, not the sun\'s. Its Use is Data.', category: 'Layers', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        occlusionStrength: { min: 0, max: 1, step: 0.01, slider: true, category: 'Layers', tooltip: 'How much of the occlusion map is applied.', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        horizonShadow: { min: 0, max: 1, step: 0.01, slider: true, category: 'Layers', tooltip: 'How much the ground\'s horizon hides the sun: the shadow a range throws across a valley, further than a shadow map reaches. Wants the occlusion map and the horizon map a land baked together; leave 0 for a grey occlusion map.', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        horizonMap: { tooltip: 'The rest of the horizon a land bakes beside its occlusion map: how high the ground stands toward south-west, west, north-west and north. Its Use is Data.', category: 'Layers', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        layers: { tooltip: 'The terrain layers (.esterrainlayer, up to eight) the ground is drawn with, in the order the paint weighs them. Empty draws the four layer colours.', category: 'Layers' },
        material: { tooltip: 'A material on the Terrain shader (on Terrain Layers when the ground has layers). Empty uses the stock one.', category: 'Layers' },
        sizeX: { min: 1, category: 'Shape', tooltip: 'An area\'s size along x; for ground without end, the span its hills are spread over.' },
        sizeZ: { min: 1, category: 'Shape', tooltip: 'An area\'s size along z.', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        height: { min: 0, category: 'Shape', tooltip: 'World height of the highest ground.' },
        cellSize: { min: 0.01, category: 'Detail', tooltip: 'The finest cell of the ground\'s mesh, in world units: what it is drawn at near the eye. Further off the cells double, level by level.' },
        detail: { min: 0.25, max: 8, step: 0.05, category: 'Detail', tooltip: 'Above 1 the finest cells reach further out before the ground coarsens.' },
        drawDistance: { min: 1, category: 'Detail', tooltip: 'How far ground without end is drawn.', shownWhen: { field: 'extent', values: [TerrainExtent.Infinite] } },
        virtualTexture: { label: 'Virtual Texture', category: 'Detail', tooltip: "Bake the ground's surface into pages (a runtime virtual texture): from Virtual Texture From out, each node is drawn from its page (two texture reads) instead of every layer at every pixel. Ground with layers only; steep ground, and a node whose page is still being made, is drawn from the layers." },
        virtualTextureFrom: { min: 0, max: 15, step: 1, category: 'Detail', tooltip: "The first level of the ground drawn from its baked surface: 0 the nearest ground too, 1 all but it. The nearest is where the layers' own detail shows most." },
        smooth: { label: 'Smooth', category: 'Detail', tooltip: 'Curve the ground between the heightmap\'s samples and do not join them flat: with a Cell Size finer than the heightmap the ground close to is round, not facets cut smaller. Never above or below the samples about a place, so ledges keep their edges. Heightmaps and tiles over an area.', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        collision: { category: 'Collision', tooltip: 'Whether 3D bodies and characters collide with the ground: the finest level\'s triangles, wherever the camera is.' },
        collisionDistance: { min: 1, category: 'Collision', tooltip: 'How far round each moving body and character the ground is built for collision, in world units.' },
        collisionLayer: { min: 0, max: 15, step: 1, category: 'Collision', advanced: true, tooltip: 'The collision layer the ground is in (0 to 15).' },
        friction: { min: 0, category: 'Collision', advanced: true, tooltip: 'How much the ground holds what slides on it.' },
        seed: { step: 1, category: 'Noise', tooltip: 'Another seed is another ground.' },
        frequency: { min: 0.1, max: 32, step: 0.1, category: 'Noise', tooltip: 'How many hills across the terrain (or across sizeX, for ground without end).' },
        octaves: { min: 1, max: 8, step: 1, category: 'Noise', tooltip: 'Layers of detail in the noise.' },
        persistence: { min: 0, max: 1, step: 0.01, category: 'Noise', tooltip: 'How much of its height each finer layer keeps. Lower is smoother.' },
        ridged: { min: 0, max: 1, step: 0.01, category: 'Noise', tooltip: '0 is rolling hills; 1 is sharp ridges.' },
        resolution: { min: 17, max: 2049, step: 1, category: 'Noise', tooltip: 'Samples along each side of an area\'s noise ground.', shownWhen: { field: 'extent', values: [TerrainExtent.Area] } },
        warp: { min: 0, max: 1, step: 0.01, category: 'Noise', tooltip: 'How far the noise is bent by noise of its own: winding valleys and bent ridges instead of round hills.' },
        erosion: { min: 0, max: 4, step: 0.05, category: 'Shape', tooltip: 'How much rain wears the ground: an area (a heightmap\'s too) drop by drop, with dirt where the water ran; ground without end by its noise. 0 leaves it as made.' },
        rockSlope: { min: 0, max: 1, step: 0.01, category: 'Layers', tooltip: 'How steep ground must be to turn to rock. 0 is flat, 1 is sheer.' },
        dirtHeight: { min: 0, max: 1, step: 0.01, category: 'Layers', tooltip: 'The height, as a share of the terrain, where grass gives way to dirt.' },
        snowHeight: { min: 0, max: 1, step: 0.01, category: 'Layers', tooltip: 'The height, as a share of the terrain, where snow begins.' },
        layerColor0: { label: 'Grass', category: 'Layers' },
        layerColor1: { label: 'Dirt', category: 'Layers' },
        layerColor2: { label: 'Snow', category: 'Layers' },
        layerColor3: { label: 'Rock', category: 'Layers' },
    },
});

/** The share of the atlas the nodes drawn may fill: the rest is for the coarser pages that stand in while a finer one is made. */
/** The most layers a terrain draws: two paint atlases of four weights. */
const MAX_LAYERS = 8;
/** The chunk layer a terrain's collision is, and the key of one tile's piece of collision geometry. */
const collisionLayerOf = (entity: Entity): string => `terrain-collision:${entity}`;
const tileKey = (entity: Entity, tx: number, tz: number): string => `terrain:${entity}:${tx}:${tz}`;

/**
 * Makes the page of the square (x0, z0) to (x0 + size, z0 + size) of a terrain's own space somewhere else, painted as the terrain would
 * paint it; null when it cannot make this one.
 */
export type TerrainPager = (x0: number, z0: number, size: number) => Promise<PageImage> | null;

const NO_SURFACES: ReadonlyMap<string, number> = new Map();

interface TerrainDrawQuality {
    detailScale: number;
    surfaceTexels: number;
}

interface SurfaceAtlasReplacement {
    cache: SurfaceCache;
    /** The device the replacement is being drawn on. */
    on: Stamp;
    started: number;
    refused?: boolean;
}

function pendingSurfacePages(cache: Pick<SurfaceCache, 'perRow' | 'rows'>, requests: readonly SurfaceRequest[],
                             slots: ReadonlyMap<string, number>): boolean {
    return requests.some((request, i) => i < cache.perRow * cache.rows && !slots.has(request.key));
}

function surfaceTexelsOf(app: App): number {
    const quality = app.hasResource(Quality) ? app.getResource(Quality) : null;
    return (quality?.enabled ? quality.profile : defaultQualityProfile(isMiniGame() ? 'low' : 'high')).terrainSurfaceTexels;
}

/** What the plugin knows about one terrain it has built. */
interface TerrainViewEye extends Omit<Viewpoint, 'position'> {
    position: [number, number, number];
}

interface TerrainDrawEye {
    camera?: Entity;
    perspective: boolean;
    eye: TerrainLodEye;
    viewEye: TerrainLodEye;
}

interface Built extends GroundLayerState {
    signature: string;
    fieldImages?: LayerSourceWatch;
    fieldRead?: LayerSourceWatch;
    paintInputs?: { key: string; refs: Set<string> };
    paintTargets?: TerrainPaintTarget[];
    physical?: Map<string, TerrainPhysicalMaterial>;
    paintCollisionRevision?: number;
    /** The height range its pages were last made against (see `remake_`). */
    range?: string;
    data: TerrainData;
    source: TerrainSource | null;
    /** Images needed to prepare the tiled source, recorded before its first pixel read. */
    tileOverviewRefs?: readonly string[];
    tileRefresh?: { inputs?: ReadonlySet<string> };
    /** The triangles of the finest level, which queries and collision read. */
    surface: TerrainSurface | null;
    /** Bumped on every rebuild so an answer that arrives for an older one is thrown away. */
    epoch: number;
    loading: boolean;
    /** The erosion in hand, to stop if the terrain is rebuilt. */
    cancel: (() => void) | null;
    /** Profile size before applying any device limit to the atlas layout. */
    requestedAtlasSize: number;
    table: PageTable;
    heights: number;
    paint: number;
    mesh: number;
    instance: number;
    drawRoot?: Entity;
    /** The visible draw while replacing GPU resources. It shares this build's root. */
    previousDraw?: Built;
    /** Frame when the replacement started warming its baked surface. */
    surfaceHandoffStarted?: number;
    /** Keep the displayed build's quality until its replacement is ready. */
    drawQuality?: TerrainDrawQuality;
    active: boolean;
    /** The nodes drawn now, by key, and spare ones to place again. */
    nodes: Map<string, Entity>;
    placement?: NodePlacement;
    placedPatches?: Map<string, {
        entity: Entity; x: number; y: number; z: number; size: number; height: number;
        r: number; g: number; b: number; a: number;
    }>;
    nodeAnchor?: { entity: Entity; x: number; z: number };
    patchFrame?: TerrainPatchFrame;
    spare: Entity[];
    /** Pages wanted and not made yet, by key. */
    wanted: Map<string, TerrainNode>;
    /** The share of its detail's range the ground is drawn at, so its nodes fit the pages there are (see fitRange). */
    fit: number;
    fitSaid?: boolean;
    lastZoom?: TerrainZoomBounds;
    zoomStillFrames?: number;
    cut?: { input: readonly number[]; held: number; motion?: TerrainMotion; share: number; nodes: TerrainNode[]; tree: QuadtreeParams };
    /** Morph state of the cut that reached placement. */
    drawLod?: TerrainDrawEye & {
        tree: QuadtreeParams;
        others?: readonly TerrainDrawEye[];
    };
    pageCut?: PageCutCache<TerrainNode>;
    /** Pages owned by the current asynchronous requests, by key. */
    asked: Set<string>;
    /** Includes obsolete requests until their promises settle, to bound requests sent to providers. */
    pageRequestsInFlight: number;
    pageReplies?: Map<string, PageImage>;
    /** The workers failed one of this terrain's pages: it makes its own. */
    pagerFailed?: boolean;
    /** The terrain's own way to the workers, for the ground it is now (`key`), and how long that ground has gone unedited. */
    ownPager?: { id: number; key: string; pager: TerrainPager | null; edits: number; quiet: number };
    /** A synchronous source's page paused inside sampling/painting, rather than blocking a whole frame. */
    pageWork?: { key: string; epoch: number; edits: number; job: Generator<number, PageImage, void>; image?: PageImage };
    pending: boolean;
    /** Why the ground could not be made, once it could not: nothing is drawn or answered for it. */
    failure: string | null;
    drawFailure?: PageDrawFailure;
    /** Bumped whenever modifiers change the ground under it: a page asked for before is thrown away when it lands. */
    edits: number;
    /** The atlas of layers 5 to 8's paint, with layers. */
    paint2: number;
    pairedPaint: boolean;
    pageRanges?: PageRangeRow;
    /** The height encoding of this atlas when the material has no per-page ranges. */
    sharedHeightRange?: readonly [min: number, span: number];
    pageJoins?: PageJoins;
    pageJoinsPending?: boolean;
    /** The atlases' render targets (heights, paint, then paint2), where pages can be drawn into them, and the device they were last whole on. */
    targets: RenderTargetHandle[];
    atlasMadeOn?: Stamp;
    /** Whether its pages were made on a whole device (pagesOutlivedDevice). */
    atlasWhole?: boolean;
    /** Who makes the pages now: the shader (pageBake.ts) or the CPU. A ground is made by one of them at a time. */
    pageMaker?: 'gpu' | 'cpu';
    pageBaker?: PageBaker;
    /** The pages being drawn on the GPU, by key, and the frames this ground has asked for pages. */
    pageDraws?: Map<string, PageDraw>;
    pageDrawFrame: number;
    /** How many pages a frame asks the GPU for, when the last frame was, and how many it asked for. */
    pageDrawPace?: { pace: PageDrawPace; at: number; frame: number; asked: number };
    /** The renderer could not draw a page: this ground's are made on the CPU. */
    pageBakeFailed?: boolean;
    /** The draws that say the page programs are compiled, and the frame they were asked in; and that they have answered. */
    pageBakeProbe?: { tickets: number[]; done: boolean[]; asked: number };
    pageBakeReady?: boolean;
    layerTiles?: readonly number[];
    layerRepeats?: {
        origin: Vec3; tiles: readonly number[]; farScale: number; strataSpan: number;
        frame?: TerrainPatchFrame; bakeBasis?: SurfaceBakeBasis;
    };
    /** Whether the colour map is on the material: so taking it off is written once, and ground without one is written nothing. */
    washed: boolean;
    /** The same of the occlusion map. */
    mappedOcclusion: boolean;
    /** The material can place component maps separately from inherited maps. */
    separateAreaMaps: boolean;
    /** The baked surface (virtualTexture) and whether the material reads it. Heights and paint versions live in the page table. */
    baked: SurfaceCache | null;
    surfaceOn: boolean;
    surfacePreparing?: boolean;
    surfacePerspective?: boolean;
    surfacePageProjection?: boolean;
    surfaceReplacement?: SurfaceAtlasReplacement;
    surfacePlan?: {
        table: PageTable;
        revision: number;
        from: number;
        source: string;
        eyeX: number;
        eyeZ: number;
        otherEyes: string;
        drawn: ReadonlyMap<string, TerrainNode>;
        requests: SurfaceRequest[];
    };
    /** Changes when the surface layers are packed again. */
    surfaceGen: number;
}

/** A pending GPU page and the height range its row was encoded with. */
interface PageDraw { row?: PageDraws; range: readonly [number, number]; min: number; max: number; epoch: number; edits: number; asked: number; staged: number }

/**
 * Frames a ground waits for its page programs before the CPU makes its pages in the meantime: long enough for programs that are
 * compiled already to say so, and no longer, as a frame may be drawn in far less time than a program is compiled in.
 */
const PAGE_BAKE_GRACE = 4;

/** Frames a page's draws may wait (for the shader's program, mostly) before the page is asked for again. */
const PAGE_DRAW_PATIENCE = 240;

/** The frames a ground goes unedited before it is sent to a worker: a brush stroke changes it every frame, and each send is the whole field. */
const PAGER_QUIET_FRAMES = 30;

/** Keep the moving camera's page reserve until a zoomed view has stopped changing. */
const ZOOM_REST_FRAMES = 12;

/**
 * The most samples of a field the workers hold between them, each with a copy of its own: a land of 2049 a side on one worker, one of
 * 1025 on four. A larger one is tiles.
 */
const PAGER_FIELD_SAMPLES = 2049 * 2049;
let pagerIds = 0;

/** Retires a terrain's queued atlas writes before its slots can be reused. */
function dropPageDraws(built: Built): void {
    for (const target of built.targets) cancelMaterialBakesFor(target);
    const rows = new Set<PageDraws>();
    for (const [key, draw] of built.pageDraws ?? []) {
        if (draw.row) rows.add(draw.row);
        built.pageBaker?.unstage(draw.staged);
        built.table.release(key);
    }
    for (const row of rows) for (const ticket of row.tickets) Renderer.bakeState(ticket);
    for (const ticket of built.pageBakeProbe?.tickets ?? []) Renderer.bakeState(ticket);
    built.pageBakeProbe = undefined;
    built.pageDraws?.clear();
}

/** The atlases came back blank (the device was lost): every page is made again. */
function forgetPages(built: Built): void {
    if (built.pageDraws?.size || built.pageBakeProbe) dropPageDraws(built);
    built.pageBakeReady = undefined;
    built.table.clear();
    built.placement = undefined;
    built.pageRanges?.clear();
    built.pageJoins?.clear();
    built.surfacePlan = undefined;
}

function invalidatePageWork(built: Built): void {
    built.edits++;
    if (built.asked.size > 0) built.asked = new Set();
    built.pageWork = undefined;
    built.pageReplies?.clear();
}

type GroundBounds = readonly [number, number, number, number];

interface TerrainPatchFrame {
    readonly x: number;
    readonly z: number;
    readonly bounds: GroundBounds | null;
}

function relativePatchBounds(bounds: GroundBounds, frame?: TerrainPatchFrame): Vec4 {
    const x = frame?.x ?? 0, z = frame?.z ?? 0;
    return { x: bounds[0] - x, y: bounds[1] - z, z: bounds[2] - x, w: bounds[3] - z };
}

function sharedHeightRangeChanged(built: Built, source: TerrainSource): boolean {
    const range = built.sharedHeightRange;
    if (!range) return false;
    const [min, span] = pageHeightRange(source);
    return range[0] !== min || range[1] !== span;
}

/** Refreshes the pages sampled from the changed world regions. Null means the whole ground. */
function remakeGroundPages(built: Built, source: ModifiedSource, regions: readonly GroundBounds[] | null): void {
    const range = `${source.minHeight}:${source.maxHeight}`;
    // Authored shaders with a shared height range need every page rebuilt when it changes.
    if (regions === null || (!built.pageRanges && built.range !== undefined && built.range !== range)) {
        built.table.markStale(() => true);
    } else {
        const leaf = PATCH_CELLS * Math.max(built.data.cellSize, 1e-3);
        const [rx, rz] = fieldPageSlopeRadius(source);
        const origin = source.origin;
        built.table.markStale(key => {
            const [level, ix, iz] = key.split(':').map(Number) as [number, number, number];
            const size = leaf * 2 ** level, x0 = ix * size + origin.x, z0 = iz * size + origin.z;
            // Edge normals depend on the sample just outside the patch.
            const border = pageSampleStep(size);
            return regions.some(b => x0 - border - rx <= b[2] && x0 + size + border + rx >= b[0]
                && z0 - border - rz <= b[3] && z0 + size + border + rz >= b[1]);
        });
    }
    built.range = range;
    // What the shader reads of the ground (pageBake.ts) is sent again where it changed.
    if (regions === null) built.pageBaker?.edited(null);
    else for (const region of regions) built.pageBaker?.edited(region);
    invalidatePageWork(built);
}

/** Where a terrain's ground stands: still being made, ready, or failed (with why). */
export interface TerrainStatus { state: 'loading' | 'ready' | 'failed'; reason?: string }

export interface TerrainLoad { loading: number; cpuBytes: number; tiles: number; unsaved: number }
type TerrainMaterial = { ref: string; material: TerrainPhysicalMaterial; entity: Entity };

/** Run-time access to the ground: how high it is anywhere, for putting things on it. */
export class Terrains {
    /** @internal */ readonly built_ = new Map<Entity, Built>();
    /** @internal */ app_: App | null = null;

    /** @internal Whether there is a live ground source, including one still loading. */
    get hasActiveTerrain(): boolean {
        const world = this.app_?.world;
        if (!world) return false;
        for (const entity of this.built_.keys()) if (world.isEntityActive(entity)) return true;
        return false;
    }

    private previewMaterial_ = 0;
    private previewShader_ = 0;
    private canPreview_ = false;
    private canPreviewTypes_ = false;
    private canPreviewFrame_ = false;
    private canPreviewRegion_ = false;
    private previewCenter_: { x: number; z: number } | null = null;
    private previewRegion_: TerrainPaintSettings['region'];
    private previewImage_: BrushMask['image'] | null = null;
    private previewTexture_ = 0;
    private boundMask_ = 0;

    /** @internal Releases the retained, linear-data brush texture when the terrain plugin stops. */
    releasePreview_(): void {
        this.previewBrush(null, null);
        if (this.previewTexture_) getResourceManager()?.releaseTexture(this.previewTexture_);
        this.previewTexture_ = 0;
        this.previewImage_ = null;
    }

    /** @internal Refresh the active brush when the camera moves the render origin. */
    updatePreviewOrigin_(): void {
        const center = this.previewCenter_, region = this.previewRegion_;
        if ((!center && !region) || Material.getShader(this.previewMaterial_) !== this.previewShader_) return;
        const origin = renderOrigin();
        if (center) Material.setUniform(this.previewMaterial_, 'u_sculptFrame', {
            x: center.x - origin.x, y: center.z - origin.z, z: 1, w: 0,
        });
        if (region) Material.setUniform(this.previewMaterial_, 'u_sculptRegion', {
            x: region[0] - origin.x, y: region[1] - origin.z, z: region[2] - origin.x, w: region[3] - origin.z,
        });
    }

    /** Project a brush on one terrain for the current view. Passing null clears the last
     * footprint. Returns false for a material without brush support so a tool can draw its outline. */
    previewBrush(entity: Entity | null, brush: Brush | null, paint?: Pick<TerrainPaintSettings, 'region' | 'inverse'>): boolean {
        const built = entity !== null && brush ? this.built_.get(entity) : undefined;
        const material = (built?.previousDraw ?? built)?.instance ?? 0;
        const shader = Material.getShader(material);
        if (material !== this.previewMaterial_ || shader !== this.previewShader_) {
            // A material instance can inherit a new program while the cursor stays on the same terrain.
            const previous = this.previewMaterial_;
            const previousShader = material === previous ? shader : Material.getShader(previous);
            if (this.canPreview_) {
                if (shaderDeclaresUniform(previousShader, 'u_sculptBrush')) {
                    Material.setUniform(previous, 'u_sculptBrush', { x: 0, y: 0, z: 0, w: 0 });
                } else clearMaterialUniforms(previous, ['u_sculptBrush']);
            }
            if (this.boundMask_) {
                if (shaderDeclaresUniform(previousShader, 'u_sculptMask')) {
                    Material.setUniform(previous, 'u_sculptMask', Material.tex(0));
                } else clearMaterialUniforms(previous, ['u_sculptMask']);
            }
            this.boundMask_ = 0;
            this.previewCenter_ = null;
            this.previewRegion_ = undefined;
            this.previewMaterial_ = material;
            this.previewShader_ = shader;
            this.canPreview_ = shaderDeclaresUniform(shader, 'u_sculptBrush');
            this.canPreviewTypes_ = this.canPreview_ && shaderDeclaresUniform(shader, 'u_sculptDetail');
            this.canPreviewFrame_ = this.canPreview_ && shaderDeclaresUniform(shader, 'u_sculptFrame');
            this.canPreviewRegion_ = this.canPreview_ && shaderDeclaresUniform(shader, 'u_sculptRegionMode');
        }
        if (!this.canPreview_ || !brush) return false;
        const { mask, component } = brush;
        if (((mask || component) && !this.canPreviewTypes_) || (paint?.region && !this.canPreviewRegion_)) {
            this.previewCenter_ = null;
            this.previewRegion_ = undefined;
            Material.setUniform(material, 'u_sculptBrush', { x: 0, y: 0, z: 0, w: 0 });
            return false;
        }
        if (mask && !this.app_) return false;
        if (mask && this.previewImage_ !== mask.image) {
            const next = createTextureFromPixels(this.app_!.wasmModule, mask.image, TextureContent.Retained, false,
                { srgb: false, filterMode: 'linear', wrapMode: 'repeat' });
            if (!next) { this.previewBrush(null, null); return false; }
            if (this.previewTexture_) getResourceManager()?.releaseTexture(this.previewTexture_);
            this.previewTexture_ = next;
            this.previewImage_ = mask.image;
        }
        const handle = mask ? this.previewTexture_ : 0;
        if (handle !== this.boundMask_) {
            Material.setUniform(material, 'u_sculptMask', Material.tex(handle));
            this.boundMask_ = handle;
        }
        if (mask) {
            Material.setUniform(material, 'u_sculptMapping', { x: mask.axisU.x, y: mask.axisU.z, z: mask.axisV.x, w: mask.axisV.z });
            Material.setUniform(material, 'u_sculptUV', { x: mask.u, y: mask.v });
        }
        if (this.canPreviewTypes_) Material.setUniform(material, 'u_sculptDetail', {
            x: component ? 3 : mask ? (mask.repeat ? 2 : 1) : 0, y: mask?.channel ?? 0,
            z: component?.halfX ?? (mask ? 0.5 / mask.image.width : 0), w: component?.halfZ ?? (mask ? 0.5 / mask.image.height : 0),
        });
        const falloff = component || (mask && !mask.repeat) ? 0 : Math.max(0, Math.min(1, brush.falloff));
        if (this.canPreviewFrame_) {
            // Subtract in JavaScript before the GPU narrows the coordinates to floats.
            this.previewCenter_ = { x: brush.x, z: brush.z };
        }
        this.previewRegion_ = paint?.region;
        if (this.canPreviewRegion_) Material.setUniform(material, 'u_sculptRegionMode', paint?.region ? (paint.inverse ? 2 : 1) : 0);
        this.updatePreviewOrigin_();
        Material.setUniform(material, 'u_sculptBrush', { x: brush.x, y: brush.z, z: brush.radius, w: falloff });
        Material.setUniform(material, 'u_sculptProfile', { x: brushShapeId[brush.shape ?? 'circle'], y: brushCurveId[brush.curve ?? 'smooth'] });
        return true;
    }

    /**
     * The world height of the ground at (x, z), or null where no terrain is. The terrain's own position is taken into account; its
     * rotation and scale are not (a terrain is laid flat at its own size). Pass an entity to sample just that terrain.
     */
    heightAt(x: number, z: number, only?: Entity): number | null {
        const world = this.app_?.world;
        if (!world) return null;
        for (const [entity, built] of this.built_) {
            if ((only !== undefined && only !== entity) || !built.surface || !world.isEntityActive(entity)) continue;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            const h = groundHeightAt(built.surface, at, x, z);
            if (h !== null) return h;
        }
        return null;
    }

    /** @internal Reads the height and normal of the first available terrain triangle at a world position. */
    sampleAt(x: number, z: number): GroundSample | null {
        const world = this.app_?.world;
        if (!world) return null;
        for (const [entity, built] of this.built_) {
            if (!built.surface || !world.isEntityActive(entity)) continue;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            const sample = groundSampleAt(built.surface, at, x, z);
            if (sample) return sample;
        }
        return null;
    }

    /**
     * {@link TerrainsRes.heightAt} for many points: which terrains there are and where they stand are read once, not at every point
     * (a Transform read through the engine is an object made per call). For one pass over a grid; it does not follow the terrains after.
     */
    heightSampler(only?: Entity): (x: number, z: number) => number | null {
        const world = this.app_?.world;
        const grounds: Array<{ surface: TerrainSurface; at: { x: number; y: number; z: number } }> = [];
        for (const [entity, built] of world ? this.built_ : []) {
            if ((only !== undefined && only !== entity) || !built.surface || !world!.isEntityActive(entity)) continue;
            const at = terrainOrigin(world!, entity);
            if (at) grounds.push({ surface: built.surface, at: { ...at } });
        }
        if (grounds.length === 1) {
            const { surface, at } = grounds[0]!;
            return (x, z) => groundHeightAt(surface, at, x, z);
        }
        return (x, z) => {
            for (const { surface, at } of grounds) {
                const h = groundHeightAt(surface, at, x, z);
                if (h !== null) return h;
            }
            return null;
        };
    }

    /**
     * The weights of the terrain's layers at (x, z), as the ground is painted there (four, or as many as it has layers), or null where no terrain is:
     * what a world's rules read as the fields `paint.<layer>`.
     */
    paintAt(x: number, z: number): readonly number[] | null {
        const world = this.app_?.world;
        if (!world) return null;
        for (const [entity, built] of this.built_) {
            const source = built.source, surface = built.surface;
            if (!source || !surface || !world.isEntityActive(entity)) continue;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            const w = groundPaintAt(source, surface, at, x, z);
            if (w) return w;
        }
        return null;
    }

    /**
     * The physical material of the ground at (x, z): the one the layer painted strongest there names, with its reference, or null where no terrain
     * is, where the layer names none, or while the material is still loading (asked again later it answers). What a footstep or a ray reads.
     */
    materialAt(x: number, z: number): { ref: string; material: TerrainPhysicalMaterial; entity: Entity } | null {
        return this.findMaterial(x, z, null);
    }

    /** @internal A contact names its terrain when known; a point alone uses the closest surface in height. */
    contactMaterialAt(x: number, y: number, z: number, hit: Entity | null): TerrainMaterial | null {
        return this.findMaterial(x, z, hit, y);
    }

    private findMaterial(x: number, z: number, hit: Entity | null, y?: number): TerrainMaterial | null {
        const world = this.app_?.world;
        if (!world || (hit !== null && !this.built_.has(hit))) return null;
        const byHeight = hit === null && y !== undefined && Number.isFinite(y);
        let best: { entity: Entity; built: Built; source: TerrainSource; surface: TerrainSurface; x: number; z: number; sample: GroundSample } | undefined;
        let distance = Infinity;
        for (const [entity, built] of this.built_) {
            if (hit !== null && entity !== hit) continue;
            const source = built.source, surface = built.surface;
            if (!source || !surface || (!byHeight && !built.paintTargets) || !world.isEntityActive(entity)) continue;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            const lx = x - at.x, lz = z - at.z;
            const sample = surface.sample(lx, lz);
            if (!sample) continue;
            const difference = byHeight ? Math.abs((y - at.y) - sample.height) : 0;
            if (difference >= distance) continue;
            best = { entity, built, source, surface, x: lx, z: lz, sample };
            distance = difference;
            if (distance === 0) break;
        }
        // Choose the terrain before reading its paint. A surface without a material must not borrow the one beneath it.
        const targets = best?.built.paintTargets;
        if (!best || !targets) return null;
        const { entity, built, source, surface, x: lx, z: lz, sample } = best;
        const slot = dominantTerrainLayer(groundPaintInTerrain(source, surface, lx, lz, sample));
        const ref = slot < 0 ? undefined : targets.find(row => row.materialIndex === slot)?.physicalMaterial;
        const material = ref ? built.physical?.get(ref) : null;
        return ref && material ? { ref, material, entity } : null;
    }

    /**
     * The world rectangle the terrains cover, `[minX, minZ, maxX, maxZ]`, or null where it has no end (a terrain of infinite extent) or there is none:
     * what a layer of chunks laid over the ground is held to, so it does not count a radius of empty world.
     */
    areaBounds(): [number, number, number, number] | null {
        const world = this.app_?.world;
        if (!world) return null;
        let out: [number, number, number, number] | null = null;
        for (const [entity, built] of this.built_) {
            if (!world.isEntityActive(entity)) continue;
            if (built.data.extent !== TerrainExtent.Area) return null;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            const r: [number, number, number, number] = [
                at.x - built.data.sizeX / 2, at.z - built.data.sizeZ / 2,
                at.x + built.data.sizeX / 2, at.z + built.data.sizeZ / 2,
            ];
            out = out ? [Math.min(out[0], r[0]), Math.min(out[1], r[1]), Math.max(out[2], r[2]), Math.max(out[3], r[3])] : r;
        }
        return out;
    }

    /**
     * The ground as data a worker can rebuild it from, when it can be: one terrain, made, of a field or of noise (the engine's own noise provider
     * included, whose ground is its parameters), with nothing laid over it. Null otherwise (a game's provider, a modified ground, several terrains,
     * one still being made), when what is laid out over it must ask here.
     */
    groundData(): GroundData | null {
        const world = this.app_?.world;
        if (!world || this.modifiers_.size > 0) return null;
        let active: [Entity, Built] | undefined;
        for (const entry of this.built_) {
            if (!world.isEntityActive(entry[0])) continue;
            if (active) return null;
            active = entry;
        }
        if (!active) return null;
        const [entity, built] = active;
        if (built.failure || built.loading || !built.surface || !built.source) return null;
        const at = terrainOrigin(world, entity);
        if (!at) return null;
        const base = built.source instanceof ModifiedSource ? built.source.base : built.source;
        const ground = workerGround(base, built.data, at);
        return ground && { origin: { ...at }, cell: built.surface.cell, ...ground };
    }

    /** The names of the terrain's layers, in the order `paintAt` weighs them: the layer files' names, or grass, dirt, snow and rock without any. */
    layerNames(): string[] {
        const world = this.app_?.world;
        for (const [entity, built] of this.built_) {
            if (!world?.isEntityActive(entity)) continue;
            const layers = built.data.layers ?? [];
            if (layers.length > 0) return layers.map((ref, i) => (ref.split('/').pop() ?? '').replace(/\.[^.]*$/, '') || `layer${i}`);
        }
        return ['grass', 'dirt', 'snow', 'rock'];
    }

    /** The bound layer information for the strongest material at this world position. */
    layerInfoAt(x: number, z: number): TerrainPaintTarget | null {
        const world = this.app_?.world;
        for (const [entity, built] of this.built_) {
            if (!(built.source instanceof ModifiedSource) || !built.surface || !built.paintTargets || !world?.isEntityActive(entity)) continue;
            const w = groundPaintAt(built.source, built.surface, built.source.origin, x, z);
            if (!w) continue;
            const index = dominantTerrainLayer(w);
            return index < 0 ? null : built.paintTargets.find(t => t.materialIndex === index) ?? null;
        }
        return null;
    }

    /** The world height on the unmodified surface triangle at (x, z): what a plot is levelled from. */
    heightBeneathAt(x: number, z: number): number | null {
        const world = this.app_?.world;
        if (!world) return null;
        for (const [entity, built] of this.built_) {
            const surface = built.surface;
            if (!surface || !world.isEntityActive(entity)) continue;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            const baseSurface = surface.source instanceof ModifiedSource
                ? terrainSurfaceOf(surface.source.base, surface.cell)
                : surface;
            const height = groundHeightAt(baseSurface, at, x, z);
            if (height !== null) return height;
        }
        return null;
    }

    /** Where the ground faces at (x, z) (a unit normal), or null where no terrain is. */
    normalAt(x: number, z: number): [number, number, number] | null {
        const world = this.app_?.world;
        if (!world) return null;
        for (const [entity, built] of this.built_) {
            const surface = built.surface;
            if (!surface || !world.isEntityActive(entity)) continue;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            const n = groundNormalAt(surface, at, x, z);
            if (n) return n;
        }
        return null;
    }

    /**
     * Whether the ground at (x, z) is known: false while a terrain that covers it is still being made, or its provider has not answered
     * there yet; true where it is known, and where no terrain is (there is no ground to wait for).
     */
    groundKnownAt(x: number, z: number): boolean {
        const world = this.app_?.world;
        if (!world) return true;
        for (const [entity, built] of this.built_) {
            if (built.failure || !world.isEntityActive(entity)) continue;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            if (built.loading || !built.surface) {
                if (terrainAreaIntersects(built.data, at, [x, z, x, z])) return false;
                continue;
            }
            const lx = x - at.x, lz = z - at.z;
            if (built.surface.hasGroundCell(lx, lz)) return built.surface.height(lx, lz) !== null;
        }
        return true;
    }

    /**
     * Where a ray meets the ground, anywhere and whether or not anything collides there: exact against the same triangles collision and
     * `heightAt` use. `maxDistance` is along the direction. Null where it meets no terrain within it.
     */
    raycast(origin: { x: number; y: number; z: number }, direction: { x: number; y: number; z: number }, maxDistance: number):
        { distance: number; point: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number }; entity: Entity } | null {
        const world = this.app_?.world;
        if (!world) return null;
        let best: { distance: number; point: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number }; entity: Entity } | null = null;
        for (const [entity, built] of this.built_) {
            if (!built.surface || !world.isEntityActive(entity)) continue;
            const at = terrainOrigin(world, entity);
            if (!at) continue;
            const hit = built.surface.raycast(origin.x - at.x, origin.y - at.y, origin.z - at.z, direction.x, direction.y, direction.z,
                best ? best.distance : maxDistance);
            if (!hit) continue;
            best = {
                distance: hit.distance, entity,
                point: { x: hit.point[0] + at.x, y: hit.point[1] + at.y, z: hit.point[2] + at.z },
                normal: { x: hit.normal[0], y: hit.normal[1], z: hit.normal[2] },
            };
        }
        return best;
    }

    /**
     * A way across the ground from one place to another that a walker held to `maxSlope` can take, or why there is none: what a game
     * checks a spawn, a quest's goal or a village against. The ground is read where the search goes, modifiers and all, so nothing is
     * baked first; ground still being made is no ground yet (see `groundKnownAt`).
     */
    findPath(from: { x: number; z: number }, to: { x: number; z: number }, options?: ReachOptions): ReachResult {
        return findGroundPath(this, from.x, from.z, to.x, to.z, options);
    }

    /** Whether the ground under (x, z) is built for collision: what a game waits on before it drops something there. */
    collisionReadyAt(x: number, z: number): boolean {
        const app = this.app_;
        if (!app?.hasResource(ProceduralChunksRes)) return false;
        const chunks = app.getResource(ProceduralChunksRes);
        for (const [entity, built] of this.built_) {
            const at = app.world.isEntityActive(entity) ? terrainOrigin(app.world, entity) : null;
            if (!at || !built.surface?.hasGroundCell(x - at.x, z - at.z)) continue;
            const state = chunks.stateAt(collisionLayerOf(entity), x, z);
            return state === 'ready' || state === 'stale';
        }
        return false;
    }

    /** Where a terrain stands, including errors preparing its draw. */
    status(entity: Entity): TerrainStatus | null {
        const built = this.built_.get(entity);
        if (!built) return null;
        const failure = terrainDrawFailure(built);
        if (failure) return { state: 'failed', reason: failure };
        return { state: built.loading || !built.source ? 'loading' : 'ready' };
    }

    load(): TerrainLoad {
        let loading = 0, cpuBytes = 0, tiles = 0, unsaved = 0;
        for (const built of this.built_.values()) {
            if (built.loading) loading++;
            const source = built.source instanceof ModifiedSource ? built.source.base : built.source;
            if (source instanceof TiledSource) {
                const s = source.stats();
                loading += s.reading;
                cpuBytes += s.bytes + source.overviewBytes;
                tiles += s.resident;
                unsaved += source.dirtyTiles().length;
                continue;
            }
            if (!(source instanceof FieldSource)) continue;
            const { a, b } = source.splats();
            cpuBytes += source.field.data.byteLength + (a?.pixels.byteLength ?? 0) + (b?.pixels.byteLength ?? 0);
        }
        return { loading, cpuBytes, tiles, unsaved };
    }

    /** @internal The modifiers laid over every terrain's ground, by id, in the order they were set. */
    readonly modifiers_ = new Map<string, TerrainModifier>();

    /**
     * Lays `modifier` over the ground (or replaces the one with its id): the drawn ground, its queries and its collision all follow it,
     * and only what it reaches is made again.
     */
    setModifier(modifier: TerrainModifier): void {
        const had = this.modifiers_.get(modifier.id);
        this.modifiers_.set(modifier.id, modifier);
        if (had) this.remake_(had.bounds);
        this.remake_(modifier.bounds);
    }

    /** Takes a modifier off the ground. */
    deleteModifier(id: string): void {
        const had = this.modifiers_.get(id);
        if (!had) return;
        this.modifiers_.delete(id);
        this.remake_(had.bounds);
    }

    /**
     * A handle to change the ground of the area terrain on `entity` with brushes (sculpt.ts), or null while it is being made, when it
     * is not an area of its own heights (infinite ground, a provider's) or when it is not a terrain.
     */
    groundEdit(entity: Entity): GroundEdit | TiledGroundEdit | null {
        const built = this.built_.get(entity), source = built?.source;
        if (built && source instanceof ModifiedSource && source.base instanceof TiledSource) {
            return new TiledGroundEdit({ remake: (b) => this.remake_(b) }, source.base, source, built.data.sizeX, built.data.sizeZ);
        }
        if (!built || !(source instanceof ModifiedSource) || !(source.base instanceof FieldSource)) return null;
        return new GroundEdit({ remake: (b) => this.remake_(b) }, source.base, source, built.data.sizeX, built.data.sizeZ);
    }

    /** @internal Makes again what the world square `b` reaches: its pages and its collision, and what stands on the ground. */
    remake_(b: GroundBounds, only?: Entity): void {
        const app = this.app_;
        const chunks = app?.hasResource(ProceduralChunksRes) ? app.getResource(ProceduralChunksRes) : undefined;
        for (const [entity, built] of this.built_) {
            if (only !== undefined && entity !== only) continue;
            const source = built.source;
            if (!(source instanceof ModifiedSource)) continue;
            const cell = Math.max(built.data.cellSize, 1e-3);
            remakeGroundPages(built, source, [b]);
            // A changed vertex can also move the triangles of the neighboring chunk that shares it.
            chunks?.invalidate(collisionLayerOf(entity), b[0] - cell, b[1] - cell, b[2] + cell, b[3] + cell);
        }
        this.revision_++;
    }

    /** @internal Moves a resident source. Collision tiles are replaced by their new origin's generation. */
    moveSource_(built: Built, source: ModifiedSource, at: Vec3): void {
        const origin = source.origin;
        if (at.x === origin.x && at.y === origin.y && at.z === origin.z) return;
        const dx = at.x - origin.x, dz = at.z - origin.z;
        source.origin = { x: at.x, y: at.y, z: at.z };
        // Baked wetness, layer projection and material noise use world coordinates.
        built.surfaceGen++;
        this.revision_++;
        if (this.paint_) {
            remakeGroundPages(built, source, null);
        } else if (this.modifiers_.size > 0) {
            const changed: GroundBounds[] = [];
            for (const { bounds: b } of this.modifiers_.values()) {
                changed.push(b);
                // The page key is terrain-local. Map its former world footprint to the new origin.
                if (dx !== 0 || dz !== 0) changed.push([b[0] + dx, b[1] + dz, b[2] + dx, b[3] + dz]);
            }
            remakeGroundPages(built, source, changed);
        }
    }

    /** @internal What has the last word on the ground's paint, in world space (a world's biomes), if anything does. */
    paint_: Repaint | null = null;

    /**
     * Gives the ground's paint to `paint` (or back to the terrains, with null): at each sample, in world space, it is handed the paint
     * the terrain made and returns the paint to draw. The pages already made are made again.
     */
    setPaint(paint: Repaint | null): void {
        if (paint === this.paint_) return;
        this.paint_ = paint;
        this.repaint();
    }

    /** @internal Who makes the ground's pages off the main thread, if anyone does. */
    pager_: TerrainPager | null = null;

    /**
     * Hands the making of pages to `pager` (or back to the terrain, with null). A world that paints the ground has the plan the paint is
     * read from on its workers already, and a page painted there costs the frame nothing; painted here it is tens of milliseconds a page.
     * The pager answers null for a page it cannot make (its plan is no longer the ground's), and the terrain makes that one itself.
     */
    setPager(pager: TerrainPager | null): void {
        if (this.pager_ === pager) return;
        this.pager_ = pager;
        for (const built of this.built_.values()) {
            if (built.asked.size > 0) built.asked = new Set();
            built.pageReplies?.clear();
            built.pagerFailed = false;
        }
    }

    /** Makes every page again, for a paint that changed what it answers. */
    repaint(): void {
        for (const built of this.built_.values()) {
            invalidatePageWork(built);
            built.table.markStale(() => true);
        }
    }

    /** @internal Bumped whenever a terrain's ground changes, so what stands on it knows to stand again. */
    revision_ = 0;

    /** Whether any terrain is still reading its images or wearing its ground: its heights are not known yet. */
    get loading(): boolean {
        const world = this.app_?.world;
        for (const [entity, built] of this.built_) if (built.loading && world?.isEntityActive(entity)) return true;
        return false;
    }

    /** A ground is not drawn yet, or its layers are still being packed: what it draws with has not all been asked for. */
    get preparing(): boolean { return this.toPrepare > 0; }

    /** How much work is left to draw terrain in the first scene, including the surfaces requested during warm-up. */
    get toPrepare(): number {
        let n = 0;
        const world = this.app_?.world;
        for (const [entity, b] of this.built_) {
            if (terrainDrawFailure(b) || !world?.isEntityActive(entity)) continue;
            n += b.wanted.size + (b.loading || !b.instance || b.packing ? 1 : 0)
                + Number(b.surfacePreparing ?? false) + Number(b.pageJoinsPending ?? false);
        }
        return n;
    }

    /** How many pages every terrain still wants made for what is in view. */
    get pending(): number {
        let n = 0;
        const world = this.app_?.world;
        for (const [entity, b] of this.built_) if (world?.isEntityActive(entity)) n += b.wanted.size + (b.loading ? 1 : 0);
        return n;
    }
}

/** The resource the plugin installs. @experimental */
export const TerrainsRes = /* @__PURE__ */ defineResource<Terrains>(/* @__PURE__ */ new Terrains(), 'Terrains');

function terrainDrawFailure(built: Built): string | undefined {
    return built.failure ?? (built.drawFailure && currentPageDrawFailure(built.drawFailure, built.requestedAtlasSize));
}

function terrainOrigin(world: World, entity: Entity): Vec3 | null {
    const transform = world.tryGet(entity, Transform);
    return transform ? renderWorldPosition(world, entity, transform) : null;
}

/** @internal Whether a rectangle overlaps terrain whose surface is still being prepared. */
export function isGroundLoadingIn(app: App, area: readonly [number, number, number, number]): boolean {
    if (!app.hasResource(TerrainsRes)) return false;
    const { world } = app;
    for (const [entity, built] of app.getResource(TerrainsRes).built_) {
        if (built.failure || (!built.loading && built.surface) || !world.isEntityActive(entity)) continue;
        const at = terrainOrigin(world, entity);
        if (at && terrainAreaIntersects(built.data, at, area)) return true;
    }
    return false;
}

/** What changes the ground source, independently of its render material and page atlas. */
function signatureOf(data: TerrainData, at: { x: number; z: number }): string {
    const { paintLayers: _paint, landscapeSpline: _splines, layerColor0: _a, layerColor1: _b, layerColor2: _c, layerColor3: _d, detail: _e, drawDistance: _f, virtualTexture: _vt, virtualTextureFrom: _vtf,
        collision: _g, collisionDistance: _h, collisionLayer: _i, friction: _j, colorMap: _k, colorMapStrength: _l, occlusionMap: _m, occlusionStrength: _n, horizonShadow: _hs, horizonMap: _hm, material: _material, layers, ...rest } = data;
    // Which layers are only what the arrays are packed from; whether there are any is which shader the ground is drawn with.
    const shape = rest;
    // Ground read from a provider is the world's where the terrain stands: moved, it is read again; and a game's own provider is read
    // again when one is registered under its name.
    const fromProvider = data.extent === TerrainExtent.Infinite || (!data.heightmap && !data.tiles);
    const where = fromProvider ? `@${at.x},${at.z}` : '';
    const late = fromProvider && data.provider !== NOISE_PROVIDER ? `#${terrainProvidersRevision()}` : '';
    return `${JSON.stringify(shape)}${where}${late}`;
}

function configuredPaint(app: App, data: TerrainData): TerrainPaintTarget[] {
    const assets = app.hasResource(Assets) ? app.getResource(Assets) : null;
    const paths = (data.layers ?? []).map(ref => assets?.resolveSourceAddress(ref) ?? ref);
    return terrainPaintTargets(paths, data.paintLayers);
}

async function resolvePaintInfo(app: App, targets: TerrainPaintTarget[]): Promise<TerrainPaintTarget[]> {
    if (!app.hasResource(Assets)) return targets;
    const assets = app.getResource(Assets);
    return Promise.all(targets.map(async row => {
        if (!row.info || row.info.startsWith('builtin:')) return row;
        try {
            const info = parseTerrainLayerInfo(JSON.parse(await assets.fetchText(row.info)));
            if (info.name === row.name) return { ...row, ...info };
        } catch { /* Unavailable information leaves the stored weights intact. */ }
        return { ...row, info: '' };
    }));
}

async function readTileDocument(app: App, ref: string): Promise<TerrainTilesDocument> {
    const assets = app.getResource(Assets);
    return parseTerrainTiles(JSON.parse(await assets.fetchText(ref)), ref);
}

async function tiledSourceOf(app: App, data: TerrainData, doc: TerrainTilesDocument): Promise<TiledSource> {
    const read = (path: string) => imagePixelsAt(app, path);
    const overview = await readTileOverview(doc, read);
    if (!overview) throw new TerrainUnavailable(`the overview of ${data.tiles} (${doc.overview}) could not be read`);
    return new TiledSource(doc, data, overview.field, overview.splat, overview.splat2, read);
}

function terrainSurfaceOf(source: TerrainSource, cell: number): TerrainSurface {
    const base = source instanceof ModifiedSource ? source.base : source;
    return base instanceof TiledSource && base.doc.tiles.length < base.doc.tilesX * base.doc.tilesZ
        ? new TiledTerrainSurface(source, cell, base) : new TerrainSurface(source, cell);
}

/** Planning queries and terrain pages must sample each provider at the same world coordinates. */
function workerGround(base: TerrainSource, data: TerrainData, at: { x: number; z: number }): Pick<GroundData, 'source' | 'shift'> | null {
    if (base instanceof FieldSource) return { source: { kind: 'field', data: base.toData() } };
    if (base instanceof NoiseSource) return { source: { kind: 'noise', data: base.toData() } };
    if (!(base instanceof ProviderSource) || base.provider.id !== NOISE_PROVIDER) return null;
    const { seed, frequency, octaves, persistence, ridged, warp, erosion, sizeX, height, rockSlope, dirtHeight, snowHeight } = data;
    const params: NoiseParams = { seed, frequency, octaves, persistence, ridged, warp, erosion, sizeX, height, rockSlope, dirtHeight, snowHeight };
    return { source: { kind: 'noise', data: params }, shift: { x: at.x, z: at.z } };
}

/** The provider a terrain names, or why it cannot have it. */
function providerOf(data: TerrainData): TerrainProvider {
    const provider = data.provider === NOISE_PROVIDER ? noiseProvider(() => data) : terrainProvider(data.provider);
    if (!provider) throw new TerrainUnavailable(`no terrain provider ${data.provider} is registered`);
    return provider;
}

/** The ground's paint by height (over the provider's range) and slope, for a provider that does not paint. */
function paintBy(provider: TerrainProvider, data: TerrainData): (h: number, ny: number) => [number, number, number, number] {
    const [lo, hi] = provider.range(data.seed, data.generatorVersion);
    return (h, ny) => paintWeights((h - lo) / Math.max(hi - lo, 1e-6), ny, data);
}

/** An area's window on its provider's ground: `resolution` samples along its longer side, over the provider's range. */
async function windowOf(provider: TerrainProvider, data: TerrainData, cx: number, cz: number, range: [number, number]): Promise<Heightfield> {
    const res = Math.min(2049, Math.max(17, Math.floor(data.resolution)));
    const spacing = Math.max(data.sizeX, data.sizeZ) / (res - 1);
    const nx = Math.max(2, Math.round(data.sizeX / spacing) + 1), nz = Math.max(2, Math.round(data.sizeZ / spacing) + 1);
    const count = Math.max(nx, nz);
    const got = await provider.sample({
        world: data.world, seed: data.seed, version: data.generatorVersion, x0: cx - data.sizeX / 2, z0: cz - data.sizeZ / 2, spacing, count,
    });
    const span = Math.max(range[1] - range[0], 1e-6);
    const out = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = (got.heights[j * count + i]! - range[0]) / span;
    return { width: nx, height: nz, data: out };
}

export class TerrainPlugin implements Plugin {
    private readonly ownerWatches_ = new WeakMap<App, () => void>();
    /** The largest texture side the device takes, asked once per device. */
    private readonly surfaceTextureLimit_ = new Derived<number, App>((app) => {
        readSource(DeviceSource);
        const gl = app.wasmModule?.GL?.currentContext?.GLctx;
        return gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : Infinity;
    });
    private readonly splineMeshes = new LandscapeRenderer();
    private readonly placementTracker_ = new NodePlacementTracker();
    name = 'terrain';
    /** No terrain, no work; the frame after the last one goes still runs its sweep. */
    readonly activeWhen = [Terrain];

    /** The stock materials a terrain with none of its own is an instance of: without layers, and with. */
    private stock_ = 0;
    private stockLayers_ = 0;
    /** The Terrain Surface Bake shader (a virtual texture's pages are drawn through it), compiled once, and whether it is being loaded. */
    private bakeShader_: number | 'unasked' | 'loading' = 'unasked';
    /** The Terrain Page Bake shader (a heightfield's pages are drawn through it), read once for every ground. */
    private pageBakeShader_: MaterialShaderSource | null = null;
    private pageBakeShaderAsked_ = false;
    private pageBakeShaderFailed_ = false;
    private fieldTextureLimit_ = 0;
    private watchingTiles_: (() => void) | null = null;
    private watchingPaint_: (() => void) | null = null;
    private images_ = new ImageRevisions();
    private quality_: Readonly<QualityProfile> = defaultQualityProfile('high');

    build(app: App): void {
        const terrains = new Terrains();
        terrains.app_ = app;
        app.insertResource(TerrainsRes, terrains);
        const stopDespawn = app.world.onDespawn(entity => this.dropTerrain(app, terrains, entity));
        const stopRebase = onRenderOriginPushed(app.world, () => {
            terrains.updatePreviewOrigin_();
            for (const [entity, built] of terrains.built_) {
                const at = terrainOrigin(app.world, entity);
                if (!at) continue;
                if (built.instance) this.setFrameOrigin(built, at);
                if (built.previousDraw?.instance) this.setFrameOrigin(built.previousDraw, at);
            }
        });
        const stopPreparation = holdShaderWarmup(app, () => (app.hasResource(Assets) ? terrains.toPrepare : 0));
        const stopView = onPrepareRenderView(app, view => {
            if (view.camera === undefined) return;
            for (const [entity, built] of terrains.built_) {
                const active = built.previousDraw ?? built;
                const lod = active.drawLod;
                if (!lod?.others?.length || !active.instance || !app.world.isEntityActive(entity)) continue;
                const at = terrainOrigin(app.world, entity);
                if (!at) continue;
                const eye = lod.others.find(other => other.camera === view.camera) ?? lod;
                this.bindDrawEye(active, at, lod.tree, eye);
            }
        });
        this.ownerWatches_.set(app, () => { stopDespawn(); stopRebase(); stopPreparation(); stopView(); });
        // What a footstep or a ray reads on the ground is the layer painted under it: the surface module asks the terrain, not the other way.
        // Only for a point nobody touched an entity at, or for the terrain itself: a crate standing on the ground is made of what the crate is.
        registerSurfaceResolver(app, (x, y, z, hit) => terrains.contactMaterialAt(x, y, z, hit));

        app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
            // What the ground IS needs no renderer: a server or a test without one still makes the source and answers from it.
            const rendering = app.hasResource(Assets);
            this.quality_ = qualityProfileOf(app);
            const drawQuality = { detailScale: this.quality_.detailScale, surfaceTexels: surfaceTexelsOf(app) };
            this.sweep(app, terrains);
            this.syncActivity(app, terrains);
            const entities = app.world.getEntitiesWithComponents([Terrain, Transform]);
            if (entities.length > 0) app.world.ensureTransformsComposed();
            for (const entity of entities) {
                const data = app.world.get(entity, Terrain) as TerrainData;
                const at = renderWorldPosition(app.world, entity, app.world.get(entity, Transform));
                const signature = signatureOf(data, at);
                const requestedAtlasSize = this.quality_.terrainAtlasSize;
                let built = terrains.built_.get(entity);
                const hasFieldImages = rendering && data.extent !== TerrainExtent.Infinite && !data.tiles
                    && Boolean(data.heightmap || data.splatmap || data.splatmap2);
                const imagesChanged = Boolean(built?.fieldImages) !== hasFieldImages
                    || (built?.fieldRead ?? built?.fieldImages)?.current() === false;
                const shaderChanged = !!built?.data.layers?.length !== !!data.layers?.length;
                const atlasChanged = rendering && built?.source && !built.loading && built.requestedAtlasSize !== requestedAtlasSize;
                const materialChanged = rendering && built?.source && (built.data.material || 0) !== (data.material || 0);
                const heightEncodingChanged = rendering && built?.source && sharedHeightRangeChanged(built, built.source);
                const reloadField = hasFieldImages && built?.signature === signature && built.source instanceof ModifiedSource
                    && built.source.base instanceof FieldSource;
                if (!built || built.signature !== signature || (imagesChanged && !reloadField) || shaderChanged || atlasChanged || materialChanged || heightEncodingChanged) {
                    // A new atlas or material still draws the same editable ground.
                    const keepSource = built?.signature === signature && (!imagesChanged || reloadField) && !built.loading ? built.source : null;
                    const keepSurface = keepSource ? built!.surface : null;
                    const paintTargets = keepSource ? built!.paintTargets : undefined;
                    const fieldImages = keepSource ? built!.fieldImages : hasFieldImages ? this.images_.watch(app) : undefined;
                    let previousDraw: Built | undefined;
                    let drawRoot: Entity | undefined;
                    const active = built?.active ?? true;
                    if (built && keepSource) {
                        drawRoot = built.drawRoot;
                        built.drawRoot = undefined;
                        previousDraw = built.previousDraw ?? (built.nodes.size > 0 ? built : undefined);
                        built.previousDraw = undefined;
                        if (heightEncodingChanged && previousDraw === built) {
                            invalidatePageWork(built);
                            if (built.pageDraws?.size || built.pageBakeProbe) dropPageDraws(built);
                        }
                        // The old renderer cannot publish a pending reload into the shared source.
                        built.paintInputs = undefined;
                        built.tileRefresh = undefined;
                        if (built.fieldRead) {
                            built.fieldRead = undefined;
                            built.cancel?.();
                            built.cancel = null;
                        }
                        if (built !== previousDraw) this.destroy(app, built);
                    } else if (built) {
                        this.splineMeshes.drop(app, entity);
                        this.destroy(app, built);
                    }
                    built = {
                        signature, fieldImages, data: { ...data }, source: null, surface: null, epoch: (built?.epoch ?? 0) + 1, loading: true, cancel: null,
                        requestedAtlasSize, table: new PageTable(requestedAtlasSize), heights: 0, paint: 0, mesh: 0, instance: 0,
                        active: drawRoot === undefined || active, drawRoot, previousDraw, drawQuality, paintTargets,
                        nodes: new Map(), spare: [], wanted: new Map(), fit: 1, asked: new Set(), pageRequestsInFlight: 0, pending: false, failure: null, edits: 0,
                        paint2: 0, pairedPaint: false, arrays: [], packed: '', packing: false, washed: false, mappedOcclusion: false, separateAreaMaps: false,
                        baked: null, surfaceOn: false, surfaceGen: 0, targets: [], pageDrawFrame: 0,
                    };
                    terrains.built_.set(entity, built);
                    if (keepSource) {
                        built.source = keepSource; built.surface = keepSurface; built.loading = false;
                        built.range = `${keepSource.minHeight}:${keepSource.maxHeight}`;
                        this.updatePaintLayers(app, built);
                    } else void this.load(app, entity, built, at);
                    continue;
                }
                built.data = { ...data };
                built.drawQuality = drawQuality;
                if (imagesChanged && reloadField) {
                    built.fieldRead = this.images_.watch(app);
                    built.cancel?.();
                    built.cancel = null;
                    void this.load(app, entity, built, at, built.fieldRead);
                }
                const tiled = built.source instanceof ModifiedSource ? built.source.base : built.source;
                if (tiled instanceof TiledSource) tiled.budget = this.quality_.terrainTileBudgetMB * 1024 * 1024;
                if (built.source instanceof ModifiedSource) {
                    terrains.moveSource_(built, built.source, at);
                    if (tiled instanceof TiledSource) {
                        const changed = tiled.takeChangedBounds();
                        const { x, z } = built.source.origin;
                        if (changed) {
                            for (const [x0, z0, x1, z1] of changed) {
                                terrains.remake_([x0 + x, z0 + z, x1 + x, z1 + z], entity);
                            }
                        }
                    }
                }
                this.updatePaintLayers(app, built);
                this.collide(app, entity, built, at);
                const drawFailure = terrainDrawFailure(built);
                if (built.loading || !built.source || !rendering || (drawFailure && !built.previousDraw)) continue;
                const drawRoot = placeWorldTranslation(app.world, built.drawRoot, 'TerrainDrawRoot', at);
                built.drawRoot = drawRoot;
                this.splineMeshes.update(app, entity, drawRoot, data.landscapeSpline,
                    data.landscapeSpline?.segments.length ? this.eye(app, at) : null,
                    tiled instanceof TiledSource ? tiled : null,
                    at, data.collisionLayer, data.friction);
                if (!built.instance || drawFailure) {
                    if (built.previousDraw) this.draw(app, drawRoot, at, built.previousDraw);
                    if (!built.pending && !drawFailure) void this.prepare(app, built);
                    continue;
                }
                this.pack(app, built);
                this.draw(app, drawRoot, at, built);
            }
        }, { name: 'TerrainSystem' }));
        app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([], () => this.syncActivity(app, terrains),
            { name: 'TerrainActivity', runWhenPaused: true }));
    }

    cleanup(app?: App): void {
        if (!app?.hasResource(TerrainsRes)) return;
        this.placementTracker_.dispose(app);
        this.ownerWatches_.get(app)?.();
        this.ownerWatches_.delete(app);
        const terrains = app.getResource(TerrainsRes);
        terrains.releasePreview_();
        this.splineMeshes.cleanup(app);
        for (const [entity, built] of terrains.built_) {
            this.dropCollision(app, entity);
            this.destroy(app, built);
        }
        terrains.built_.clear();
        if (this.stock_) Material.release(this.stock_);
        this.stock_ = 0;
        if (this.stockLayers_) Material.release(this.stockLayers_);
        this.stockLayers_ = 0;
        this.watchingTiles_?.();
        this.watchingTiles_ = null;
        this.watchingPaint_?.();
        this.watchingPaint_ = null;
        this.images_.stop();
    }

    /** Reads the images the terrain names (or makes its noise, and wears it), and makes its source. */
    private async load(app: App, entity: Entity, built: Built, at: Vec3, refresh?: LayerSourceWatch): Promise<void> {
        const epoch = built.epoch;
        const data = built.data;
        const images = refresh ?? built.fieldImages;
        const terrains = app.getResource(TerrainsRes);
        const current = () => built.epoch === epoch && app.world.valid(entity) && terrains.built_.get(entity) === built
            && (!refresh || built.fieldRead === refresh) && images?.current() !== false;
        try {
            let source: TerrainSource;
            if (data.extent === TerrainExtent.Infinite) {
                const provider = providerOf(data);
                source = new ProviderSource(provider, data.world, data.seed, data.generatorVersion, at.x, at.z,
                    Math.max(data.cellSize, 1e-3), paintBy(provider, data));
            } else if (data.tiles) {
                this.watchTileImages(app);
                const doc = await readTileDocument(app, data.tiles);
                if (!current()) return;
                built.tileOverviewRefs = [doc.overview, doc.overviewSplat, doc.overviewSplat2].filter(ref => ref !== undefined);
                source = await tiledSourceOf(app, data, doc);
                if (!current()) return;
            } else {
                // A heightmap named and not read is a failure: a world built on that ground must not quietly get other ground.
                const read = (path: string) => path ? imagePixelsAt(app, path, images?.record) : null;
                if (images) for (const path of [data.heightmap, data.splatmap, data.splatmap2]) {
                    if (path) images.record(path);
                }
                const height = await read(data.heightmap);
                if (!current()) return;
                if (data.heightmap && !height) throw new TerrainUnavailable(`the heightmap ${data.heightmap} could not be read: it is read as data, so it must ship as the PNG it is (not compressed)`);
                const splat = await read(data.splatmap);
                if (!current()) return;
                const splat2 = await read(data.splatmap2);
                if (!current()) return;
                if (refresh && ((data.splatmap && !splat) || (data.splatmap2 && !splat2))) {
                    throw new TerrainUnavailable(`the paint map ${data.splatmap && !splat ? data.splatmap : data.splatmap2} could not be read`);
                }
                // Without a heightmap an area is a window on its provider's ground, read where it stands in the world: two areas side by
                // side are one ground, and the area is the same ground the provider gives without end.
                let range: [number, number] = [0, data.height];
                let made: Heightfield;
                if (height) {
                    made = heightfieldWithCells(heightfieldFromPixels(height.width, height.height, height.pixels, data.heightmapFormat, height.wide));
                } else {
                    const provider = providerOf({ ...data, erosion: 0 });
                    const checked = new ProviderSource(provider, data.world, data.seed, data.generatorVersion, 0, 0, 1, paintBy(provider, data));
                    range = [checked.minHeight, checked.maxHeight];
                    made = await windowOf(provider, data, at.x, at.z, range);
                    if (!current()) return;
                }
                let field = made, flow: Float32Array | null = null;
                if (data.erosion > 0) {
                    // Rain over a big field is seconds of work: it is spread over frames, and shown while it runs.
                    let hardness: Float32Array | undefined;
                    if (data.paintLayers?.length) {
                        const rows = await resolvePaintInfo(app, configuredPaint(app, data));
                        if (!current()) return;
                        const base = new FieldSource(made, data, splat, null, range, splat2, rows);
                        hardness = new Float32Array(made.width * made.height);
                        const dw = range[1] - range[0];
                        for (let j = 0; j < made.height; j++) for (let i = 0; i < made.width; i++) {
                            const x = (i / (made.width - 1) - 0.5) * data.sizeX, z = (j / (made.height - 1) - 0.5) * data.sizeZ;
                            const k = j * made.width + i, w = base.paint(x, z, range[0] + made.data[k]! * dw, base.normal(x, z)?.[1] ?? 1);
                            hardness[k] = rows.reduce((sum, row) => sum + (row.info ? (w[row.materialIndex] ?? 0) * row.hardness : 0), 0);
                        }
                    }
                    const job = bakesOf(app).run('Eroding the terrain',
                        erosionJob(made, { hardness, amount: data.erosion, seed: data.seed, sizeX: data.sizeX, sizeZ: data.sizeZ, height: range[1] - range[0] }));
                    built.cancel = job.cancel;
                    const worn = await job.done.finally(() => {
                        if (built.cancel === job.cancel) built.cancel = null;
                    });
                    if (!current()) return;
                    field = worn.field;
                    flow = worn.flow;
                }
                source = new FieldSource(field, data, splat, flow, range, splat2,
                    refresh ? built.paintTargets : undefined);
            }
            // The modifiers set on the ground (a plot levelled, a bed cut) are laid over it, for the pages, the queries and collision alike.
            const origin = refresh && built.source instanceof ModifiedSource ? built.source.origin : at;
            const cell = Math.max(data.cellSize, 1e-3);
            const next = new ModifiedSource(source, () => terrains.modifiers_.values(), origin, cell);
            const surface = terrainSurfaceOf(next, cell);
            built.source = next;
            built.surface = surface;
            this.updatePaintLayers(app, built);
            if (refresh && next.bounds) {
                const [x0, z0, x1, z1] = next.bounds;
                built.surfaceGen++;
                terrains.remake_([x0 + origin.x, z0 + origin.z, x1 + origin.x, z1 + origin.z], entity);
            } else {
                built.range = `${next.minHeight}:${next.maxHeight}`;
                terrains.revision_++;
            }
        } catch (e) {
            if (current()) {
                if (refresh) log.warn('terrain', 'refreshing the terrain failed', e);
                else {
                    built.failure = e instanceof Error ? e.message : String(e);
                    log.error('terrain', 'building the terrain failed', e);
                }
            }
        } finally {
            if (refresh && built.fieldRead === refresh) {
                if (current()) built.fieldImages = refresh;
                built.fieldRead = undefined;
            } else if (!refresh && built.epoch === epoch) built.loading = false;
        }
    }

    private updatePaintLayers(app: App, built: Built): void {
        const base = built.source instanceof ModifiedSource ? built.source.base : null;
        if (!(base instanceof FieldSource || base instanceof TiledSource)) return;
        const bindings = built.data.paintLayers ?? [];
        if (!bindings.length && !built.paintTargets) return;
        const key = JSON.stringify([built.data.layers, bindings]);
        if (built.paintInputs?.key === key) return;
        const inputs = { key, refs: new Set(built.data.layers ?? []) };
        built.paintInputs = inputs;
        const targets = configuredPaint(app, built.data);
        const apply = (rows: TerrainPaintTarget[] | undefined) => {
            const live = built.source instanceof ModifiedSource ? built.source.base : null;
            if (!(live instanceof FieldSource || live instanceof TiledSource)) return;
            live.paintLayout = rows;
            built.paintTargets = rows;
            invalidatePageWork(built);
            built.surfaceGen++;
            built.table.markStale(() => true);
            app.getResource(TerrainsRes).revision_++;
        };
        const publishPhysical = (physical?: Map<string, TerrainPhysicalMaterial>) => {
            if (!physical?.size && !built.physical?.size) return;
            built.physical = physical?.size ? physical : undefined;
            built.paintCollisionRevision = (built.paintCollisionRevision ?? 0) + 1;
        };
        apply(bindings.length ? targets : undefined);
        for (const row of targets) {
            if (row.info && !row.info.startsWith('builtin:')) inputs.refs.add(row.info);
            if (row.materialIndex >= 0 && row.physicalMaterial) inputs.refs.add(row.physicalMaterial);
        }
        if (!app.hasResource(Assets) || inputs.refs.size === 0) {
            publishPhysical();
            return;
        }
        const assets = app.getResource(Assets), epoch = built.epoch;
        const terrains = app.getResource(TerrainsRes);
        // These documents are fetched as source text and may never have a cached asset generation.
        this.watchingPaint_ ??= assets.onSourceChanged(path => {
            for (const terrain of terrains.built_.values()) {
                const refs = terrain.paintInputs?.refs;
                if (!refs) continue;
                for (const ref of refs) {
                    if (assets.sourceIdentity(ref) !== path) continue;
                    terrain.paintInputs = undefined;
                    break;
                }
            }
        });
        const current = () => built.epoch === epoch && built.paintInputs === inputs;
        void resolvePaintInfo(app, targets).then(async rows => {
            if (!current()) return;
            if (JSON.stringify(rows) !== JSON.stringify(targets)) apply(rows);
            const refs = new Set(rows.filter(r => r.materialIndex >= 0 && r.physicalMaterial).map(r => r.physicalMaterial));
            const physical = new Map<string, TerrainPhysicalMaterial>();
            await Promise.all([...refs].map(async ref => {
                inputs.refs.add(ref);
                try { physical.set(ref, parseTerrainPhysicalMaterial(JSON.parse(await assets.fetchText(ref)))); }
                catch { /* An unavailable physical material uses the terrain's friction. */ }
            }));
            // Keep the last collision material until the replacement (or fallback) is resolved.
            if (current()) publishPhysical(physical);
        });
    }

    /** The stock material: the Terrain shader, compiled once. */
    private async stock(app: App): Promise<number> {
        if (this.stock_) return this.stock_;
        const source = await app.getResource(Assets).load<MaterialShaderSource>('material-shader', 'builtin:terrain');
        if (getDeviceStatus() !== DeviceStatus.Live) return 0;
        // Only this private material has four fixed white defaults. Authored materials
        // using builtin:terrain can bind textures even after their first draw.
        const shader = source.compile(['ES_TERRAIN_WHITE_LAYERS']);
        if (this.stock_) return this.stock_;
        this.stock_ = Material.createFromAsset({
            version: MATERIAL_FORMAT_VERSION, type: 'material', shader: 'builtin:terrain', blendMode: BlendMode.None,
            depthTest: true, depthWrite: true, cull: 0, properties: {},
        }, shader);
        return this.stock_;
    }

    /** The stock material for ground with layers: the Terrain Layers shader, compiled once. */
    private async stockLayers(app: App): Promise<number> {
        if (this.stockLayers_) return this.stockLayers_;
        const source = await app.getResource(Assets).load<MaterialShaderSource>('material-shader', 'builtin:terrain-layers');
        if (getDeviceStatus() !== DeviceStatus.Live) return 0;
        const shader = source.compile([]);
        if (this.stockLayers_) return this.stockLayers_;
        this.stockLayers_ = Material.createFromAsset({
            version: MATERIAL_FORMAT_VERSION, type: 'material', shader: 'builtin:terrain-layers', blendMode: BlendMode.None,
            depthTest: true, depthWrite: true, cull: 0, properties: {},
        }, shader);
        return this.stockLayers_;
    }

    /**
     * Packs the terrain's layers into the arrays its material reads, when what they name changed (or a layer file was saved): the
     * ground keeps the arrays it has until the new ones are made.
     */
    private pack(app: App, built: Built): void {
        void refreshGroundLayers(app, built, this.images_, MAX_LAYERS, 'terrain', TerrainPlugin.layersBound, Boolean(built.previousDraw));
    }

    private static layersBound(built: Built, tiles: readonly number[]): void {
        built.layerTiles = tiles;
        if (materialDeclaresUniform(built.instance, 'u_surfaceTileSpan')) {
            const span = tiles.length ? { x: Math.min(...tiles), y: Math.max(...tiles) } : { x: 0, y: 0 };
            Material.setUniform(built.instance, 'u_surfaceTileSpan', span);
        }
        built.surfaceGen++;
    }

    /** Makes what the ground is drawn with: the patch, the atlases and an instance of its material. */
    private async prepare(app: App, built: Built): Promise<void> {
        if (built.pending || getDeviceStatus() !== DeviceStatus.Live || terrainDrawFailure(built)) return;
        built.pending = true;
        const epoch = built.epoch, started = deviceStamp();
        let assets: AssetsData | undefined;
        let mesh = 0, instance = 0;
        let atlases: PageAtlases | undefined;
        const arrays: number[] = [];
        try {
            const layered = (built.data.layers?.length ?? 0) > 0;
            const material = built.data.material || (layered ? await this.stockLayers(app) : await this.stock(app));
            if (built.epoch !== epoch || !started.current() || getDeviceStatus() !== DeviceStatus.Live) return;
            if (!material) throw new Error('the engine refused the terrain material');
            assets = app.getResource(Assets);
            mesh = assets.createMesh(buildPatchMesh(PATCH_CELLS));
            if (!mesh) throw new Error('the engine refused the terrain mesh');
            instance = Material.createInstance(material);
            if (!instance) throw new Error('the engine refused the terrain material instance');
            const pairedPaint = layered && materialDeclaresUniform(instance, 'u_pairedPaint');
            let table = built.table;
            // A paired map is twice as tall. WebGL2 also runs on devices with a 2048 texture limit.
            if (pairedPaint && table.atlasSize > 1024) {
                const gl = app.wasmModule?.GL?.currentContext?.GLctx;
                if (gl && gl.getParameter(gl.MAX_TEXTURE_SIZE) < table.atlasSize * 2) table = new PageTable(1024);
            }
            const count = layered && !pairedPaint ? 3 : 2;
            atlases = createPageAtlases(app, count, table.atlasSize, () => forgetPages(built), pairedPaint,
                RuntimeConfig.terrainPagesOnGpu && canCancelMaterialBakes());
            if (atlases.textures.length !== count) throw new Error('the engine refused the terrain atlases');
            const [heights = 0, paint = 0, paint2 = 0] = atlases.textures;
            const set = (name: string, value: Parameters<typeof Material.setUniform>[2]): void => { Material.setUniform(instance, name, value); };
            set('u_heightPages', Material.tex(heights));
            const pageRanges = pageRangesFit(table) && materialDeclaresUniform(instance, 'u_terrainPageRanges')
                ? new PageRangeRow(table.capacity) : undefined;
            if (pageRanges) set('u_terrainPageRanges', 1);
            const base = built.source instanceof ModifiedSource ? built.source.base : built.source;
            const shadeJoins = !built.data.material
                && (base instanceof NoiseSource || (base instanceof ProviderSource && base.provider.id === NOISE_PROVIDER));
            const pageJoins = (base instanceof TiledSource || shadeJoins) && pageJoinRows(table)
                && materialDeclaresUniform(instance, 'u_terrainPageJoins') ? new PageJoins(table, shadeJoins) : undefined;
            if (pageJoins) set('u_terrainPageJoins', pageJoins.firstRow);
            set('u_paintPages', Material.tex(paint));
            if (layered) {
                if (pairedPaint) set('u_pairedPaint', 1);
                else set('u_paintPages2', Material.tex(paint2));
                // Until the layers are packed the ground is one plain layer: an array left unset reads black on some devices.
                for (const [name, rgba, srgb] of [
                    ['u_albedoLayers', [150, 150, 140, 255], true],
                    ['u_normalLayers', [128, 128, 255, 255], false],
                    ['u_maskLayers', [255, 230, 128, 255], false],
                ] as const) {
                    const handle = createTextureArrayFromPixels(app.wasmModule,
                        { width: 1, height: 1, layers: [new Uint8Array(rgba)] }, TextureContent.Retained, { filterMode: 'linear', wrapMode: 'repeat', srgb });
                    if (!handle) throw new Error(`the engine refused the terrain fallback texture ${name}`);
                    arrays.push(handle);
                    set(name, Material.tex(handle));
                }
                set('u_layerCount', 1);
            }
            set('u_terrainPages', 1);
            set('u_atlasTexels', table.atlasSize);
            set('u_pageTexels', PAGE_TEXELS);
            set('u_patchCells', PATCH_CELLS);
            const sharedHeightRange = pageRanges ? undefined : pageHeightRange(built.source!);
            Object.assign(built, { mesh, instance, table, heights, paint, paint2, pageRanges, sharedHeightRange, pageJoins, pairedPaint,
                arrays, targets: atlases.targets, atlasMadeOn: started, atlasWhole: true, drawFailure: undefined });
        } catch (e) {
            if (built.epoch === epoch) {
                built.drawFailure = pageDrawFailure(built.requestedAtlasSize, e);
                log.warn('terrain', 'preparing the terrain draw failed', e);
            }
        } finally {
            built.pending = false;
            if (!built.instance) {
                if (instance) Material.release(instance);
                if (atlases) releasePageAtlases(atlases.textures, atlases.targets);
                releaseLayerArrays(arrays);
                if (mesh) assets?.releaseBuiltMesh(mesh);
            }
        }
        if (built.instance) app.pipeline?.demand.request();
    }

    /**
     * The terrain's collision as a layer of procedural chunks: a tile within `collisionDistance` of every moving 3D body and character,
     * made when one comes near, let go when none is, and made again (the old tile kept till then) when the ground changes.
     */
    private collide(app: App, entity: Entity, built: Built, at: Vec3): void {
        const d = built.data;
        if (!d.collision || built.failure) {
            this.dropCollision(app, entity);
            return;
        }
        const id = collisionLayerOf(entity);
        const chunks = chunksOf(app);
        const cell = Math.max(d.cellSize, 1e-3), span = TILE_CELLS * cell;
        const bounds = built.source?.bounds ?? (d.extent === TerrainExtent.Area ? [-d.sizeX / 2, -d.sizeZ / 2, d.sizeX / 2, d.sizeZ / 2] : null);
        const geometry = collisionGeometryOf(app);
        // Until a tile is published the ground under it is owed: from the first frame, while the heights are still being read,
        // so what stands on a terrain at the start of a game is held and does not fall through ground that is about to exist.
        // A tile that failed is owed no longer: nothing more is coming, and holding a body for ever would hide that.
        geometry.owe(id, (x, _y, z) => {
            if (!app.world.isEntityActive(entity)) return false;
            const lx = x - at.x, lz = z - at.z;
            if (bounds && (lx < bounds[0] || lz < bounds[1] || lx >= bounds[2] || lz >= bounds[3])) return false;
            const state = chunks.stateAt(id, x, z);
            if (state === 'ready' || state === 'stale' || state === 'failed') return false;
            return built.surface?.hasGroundCell(lx, lz) ?? true;
        });
        chunks.set<{ key: string; tile: SurfaceTile; pieces: string[] }>(id, {
            label: 'Building the ground\'s collision',
            originX: at.x, originZ: at.z, sizeX: span, sizeZ: span,
            extent: bounds && [Math.floor(bounds[0] / span), Math.floor(bounds[1] / span), Math.ceil(bounds[2] / span), Math.ceil(bounds[3] / span)],
            loadRadius: Math.max(d.collisionDistance, 0),
            unloadRadius: Math.max(d.collisionDistance, 0) + span,
            // The ground (rebuilt under a new epoch), where it stands, and the layer and friction its tiles were made with.
            generation: `${built.epoch}:${at.x}:${at.y}:${at.z}:${d.collisionLayer}:${d.friction}:${built.paintCollisionRevision ?? 0}`,
            sources: () => movers(app),
            make: (tx, tz) => {
                // The ground is not known yet (still loading, or a provider still answering): asked again next frame.
                const tile = built.surface?.tile(tx, tz);
                return tile ? { key: tileKey(entity, tx, tz), tile, pieces: [] } : null;
            },
            publish: (_tx, _tz, { key, tile, pieces }) => {
                const publish = (id: string, indices: Uint32Array, material?: TerrainPhysicalMaterial) => {
                    geometry.set(id, { owner: entity, origin: [at.x + tile.x0, at.y, at.z + tile.z0], positions: tile.positions, indices,
                        friction: material?.friction ?? d.friction, restitution: material?.restitution ?? 0, layer: d.collisionLayer });
                    pieces.push(id);
                };
                if (!built.physical?.size || !built.source || !built.surface) { publish(key, tile.indices); return; }
                const groups = collisionMaterialGroups(tile, built.source, built.surface, at, built.paintTargets);
                for (const [ref, indices] of groups) publish(key + '/' + ref, Uint32Array.from(indices), built.physical.get(ref));
            },
            release: (_tx, _tz, { pieces }) => { for (const key of pieces) geometry.delete(key); },
        });
    }

    private eye(app: App, at: Vec3, eye: Viewpoint | null = renderViewpoint(app)): TerrainViewEye | null {
        if (!eye) return null;
        const { x, y, z } = eye.position;
        return { ...eye, position: [x - at.x, y - at.y, z - at.z] };
    }

    private lodForView(source: TerrainSource, view: TerrainViewEye | null): TerrainDrawEye {
        const viewEye: TerrainLodEye = view?.position ?? [0, source.maxHeight, 0];
        const distance = orthographicLodDistance(view?.orthoHalfHeight);
        const eye = view && !view.perspective && distance !== undefined
            ? orthographicGroundEye(viewEye, view.forward, source.minHeight, source.maxHeight, distance, source.bounds, view.orthoHalfDepth)
            : viewEye;
        return { camera: view?.camera, perspective: view?.perspective ?? true, eye, viewEye };
    }

    /** Select and retain the quadtree cut. */
    private cutOf(built: Built, source: TerrainSource, eye: TerrainLodEye, otherEyes?: readonly TerrainLodEye[],
                  fov?: number, zoomBounds?: TerrainZoomBounds) {
        const d = built.data;
        const leafSize = PATCH_CELLS * Math.max(d.cellSize, 1e-3);
        const baseRange = leafSize * 2.5 * Math.max(d.detail, 0.25) * (built.drawQuality?.detailScale ?? this.quality_.detailScale);
        const range = baseRange * perspectiveLodRangeScale(fov);
        const { bounds, minHeight, maxHeight } = source;
        const reach = bounds ? Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) : Math.max(d.drawDistance, leafSize);
        const budget = Math.floor(built.table.capacity * PAGE_SHARE);
        // Keep the input share in the key. A fit can regain more range over subsequent frames at the same eye.
        const input = [...eye, leafSize, range, reach, budget, minHeight, maxHeight, ...(bounds ?? [])];
        if (zoomBounds) input.push(baseRange);
        if (otherEyes) for (const other of otherEyes) input.push(...other);
        const previous = built.cut;
        // Only the primary eye (first three entries) may move inside the recorded radius.
        const sameInputs = previous && previous.input.length === input.length
            && input.every((value, i) => i < 3 || Object.is(value, previous.input[i]))
            && sameTerrainZoomCells(previous.tree.zoom?.bounds, zoomBounds, leafSize);
        const sameEye = sameInputs && eye.every((value, i) => Object.is(value, previous.input[i]));
        // A slow pan can stay in the same split cells. Compare the exact footprint
        // before spending the reserve, and retry only once per stationary view.
        const lastZoom = built.lastZoom;
        built.lastZoom = zoomBounds;
        let restore = false;
        if (zoomBounds) {
            if (built.fit === 1) {
                // A full-range search already tested every larger share.
                built.zoomStillFrames = ZOOM_REST_FRAMES;
            } else if (!sameEye || !lastZoom || !zoomBounds.every((value, i) => value === lastZoom[i])) {
                built.zoomStillFrames = 0;
            } else if ((built.zoomStillFrames ?? 0) < ZOOM_REST_FRAMES) {
                built.zoomStillFrames = (built.zoomStillFrames ?? 0) + 1;
                restore = built.zoomStillFrames === ZOOM_REST_FRAMES;
            }
        }
        const reusable = sameInputs && previous.held === built.fit;
        if (reusable && !restore) {
            if (sameEye) return previous;
            if (previous.motion && retainsTerrainCut(previous.tree, previous.motion, eye)) {
                built.cut = { ...previous, input };
                return built.cut;
            }
        }
        // Detail pressure can shorten the split distances without changing the
        // coverage or the root grid of an unbounded terrain.
        const levels = terrainLevelCount(leafSize, reach);
        const tree = (share: number): QuadtreeParams => ({
            leafSize, levels, range0: range * share, bounds, reach: bounds ? undefined : reach, minHeight, maxHeight, otherEyes,
            zoom: zoomBounds ? { bounds: zoomBounds, baseRange: baseRange * share } : undefined,
        });
        const fit = fitRange(tree, eye[0], eye[1], eye[2], budget, restore ? 1 : built.fit);
        if (restore && reusable && fit.share <= previous.share) return previous;
        // Camera motion always updates LOD uniforms. A cut with the same patches can
        // keep its resident pages and mesh placement until their own inputs change.
        const sameNodes = previous?.tree.leafSize === leafSize && previous.nodes.length === fit.nodes.length
            && previous.nodes.every((node, i) => {
                const next = fit.nodes[i]!;
                return node.level === next.level && node.ix === next.ix && node.iz === next.iz;
            });
        const cut = { input, held: built.fit, motion: fit.motion, share: fit.share, nodes: sameNodes ? previous!.nodes : fit.nodes, tree: tree(fit.share) };
        built.cut = cut;
        return cut;
    }

    /** Resolve pages for the cut and request any missing or stale pages. */
    private visiblePages(built: Built, chosen: readonly TerrainNode[], tree: QuadtreeParams): ReadonlyMap<string, TerrainNode> {
        return resolvePageCut(built.table, built.wanted, chosen, tree.levels,
            node => nodeKey(node.level, node.ix, node.iz), node => parentOf(node, tree.leafSize), built.pageCut ??= {},
            (drawn, highest) => balanceResidentTerrainCut(drawn, built.wanted, tree.leafSize, highest, key => !!built.table.get(key)));
    }

    private setFrameOrigin(built: Built, centre: Vec3, eye = built.drawLod?.eye): void {
        // Subtract before the material uniform is narrowed to float.
        const origin = renderOrigin();
        const material = built.instance;
        const x = centre.x - origin.x, z = centre.z - origin.z;
        Material.setUniform(material, 'u_terrainFrameOrigin', {
            x, y: centre.y - origin.y, z, w: 0,
        });
        if (eye && materialDeclaresUniform(material, 'u_terrainFrameEye')) {
            Material.setUniform(material, 'u_terrainFrameEye', { x: x + eye[0], y: z + eye[2] });
        }
        if (materialDeclaresUniform(material, 'u_terrainLayerFrame')) {
            const frame = built.patchFrame;
            Material.setUniform(material, 'u_terrainLayerFrame', { x: x + (frame?.x ?? 0), y: z + (frame?.z ?? 0) });
        }
    }

    private bindDrawEye(built: Built, at: Vec3, tree: QuadtreeParams, { eye, viewEye }: TerrainDrawEye): void {
        const material = built.instance;
        Material.setUniform(material, 'u_terrainLodHeight', heightRangeDistance(tree.minHeight, tree.maxHeight, eye[1]));
        this.setFrameOrigin(built, at, eye);
        if (materialDeclaresUniform(material, 'u_terrainLocalEye')) {
            Material.setUniform(material, 'u_terrainLocalEye', { x: eye[0], y: eye[2] });
        }
        // Keep the absolute eye available to existing custom terrain materials.
        Material.setUniform(material, 'u_terrainEye', { x: viewEye[0] + at.x, y: viewEye[1] + at.y, z: viewEye[2] + at.z, w: 1 });
    }

    private setLayerRepeats(built: Built, centre: Vec3, frame?: TerrainPatchFrame): void {
        if (!materialDeclaresUniform(built.instance, 'u_groundNearX0')) return;
        let tiles = built.layerTiles;
        if (!tiles?.length && materialDeclaresUniform(built.instance, 'u_tile0')) {
            tiles = LEGACY_TERRAIN_TILES.map((fallback, i) => {
                const tile = Material.getUniform(built.instance, `u_tile${i}`);
                return typeof tile === 'number' ? tile : fallback;
            });
        }
        if (!tiles?.length) return;
        const authored = Material.getUniform(built.instance, 'u_farScale');
        const farScale = typeof authored === 'number' ? authored : DEFAULT_LAYER_FAR_SCALE;
        const authoredSpan = Material.getUniform(built.instance, 'u_strataSpan');
        const strataSpan = Math.fround(typeof authoredSpan === 'number' ? authoredSpan : DEFAULT_STRATA_SPAN);
        const origin = frame ? { x: centre.x + frame.x, y: centre.y, z: centre.z + frame.z } : centre;
        const previous = built.layerRepeats;
        const sameSettings = previous && previous.farScale === farScale && previous.strataSpan === strataSpan
            && (previous.tiles === tiles || (previous.tiles.length === tiles.length && tiles.every((tile, i) => tile === previous.tiles[i])));
        if (sameSettings && previous.origin.x === origin.x && previous.origin.y === origin.y && previous.origin.z === origin.z
            && previous.frame === frame) return;
        const layerTiles = tiles;
        const bind = (material: number): void => {
            bindLayerRepeatPhases(material, origin, layerTiles, farScale);
            if (materialDeclaresUniform(material, 'u_groundHexBlockX0')) bindGroundHexPhases(material, origin, layerTiles);
            if (materialDeclaresUniform(material, 'u_groundBlend0X0')) {
                bindLayerBlendPhases(material, origin, layerTiles, !materialDeclaresUniform(material, 'u_groundBlend1X0'));
            }
            if (materialDeclaresUniform(material, 'u_groundMacro0X0')) bindLayerMacroPhases(material, origin, layerTiles);
            if (strataSpan > 0 && Number.isFinite(strataSpan) && materialDeclaresUniform(material, 'u_strataPhase')) {
                bindStrataWarpPhase(material, origin, strataSpan);
            }
        };
        bind(built.instance);
        const bakeBasis = frame ? { x: frame.x, z: frame.z, bind(material: number) {
            bind(material);
            if (frame.bounds && materialDeclaresUniform(material, 'u_terrainPatchBounds')) {
                Material.setUniform(material, 'u_terrainPatchBounds', relativePatchBounds(frame.bounds, frame));
            }
        } } : undefined;
        built.layerRepeats = { origin, tiles, farScale, strataSpan, frame, bakeBasis };
        // Moving the numerical reference leaves the authored pattern unchanged.
        if (!sameSettings || !frame) built.surfaceGen++;
    }

    /** A candidate that never reached placement must not become draw history. */
    private retainDraw(app: App, drawRoot: Entity, at: Vec3, built: Built, previousCut: PageCutCache<TerrainNode>['lastDrawn']): void {
        const cut = built.pageCut;
        if (cut && cut.lastDrawn !== previousCut) {
            cut.lastDrawn = previousCut;
            cut.resident = undefined;
        }
        if (built.previousDraw) this.draw(app, drawRoot, at, built.previousDraw);
    }

    private draw(app: App, drawRoot: Entity, at: Vec3, built: Built): void {
        const source = built.source!;
        // A retained atlas must keep the decoder that matches its pages. Its
        // replacement builds a complete cut before it takes over the draw.
        if (sharedHeightRangeChanged(built, source)) return;
        const eye = this.eye(app, at);
        const primary = this.lodForView(source, eye);
        const lodEye = primary.eye;
        const otherViews = eye?.camera === undefined ? undefined : app.getResource(RenderViewpoint)?.otherViews;
        const others = otherViews?.map(view => this.lodForView(source, this.eye(app, at, view)));
        const table = built.table;
        // The shared cut and vertex morph need the most detailed projection. Orthographic
        // zoom is already encoded in the virtual eye distance.
        let fov = eye?.fov;
        if (otherViews) {
            for (const view of otherViews) {
                if (perspectiveLodRangeScale(view.fov) > perspectiveLodRangeScale(fov)) fov = view.fov;
            }
        }
        // Only clip extra detail when this footprint covers every view of the cut.
        const zoomBounds = !others?.length && eye?.aspect && eye.far && fov && perspectiveLodRangeScale(fov) > 1
            ? terrainZoomBounds(lodEye, eye.forward, fov, eye.aspect, eye.far, source.minHeight, source.maxHeight, eye.right)
            : undefined;
        const fitted = this.cutOf(built, source, lodEye, others?.map(view => view.eye), fov, zoomBounds);
        if (fitted.share < 1 && !built.fitSaid) {
            built.fitSaid = true;
            log.warn('terrain', `detail ${built.data.detail} asks for more pages than the ${table.capacity} there are; the ground is drawn at ${(built.data.detail * perspectiveLodRangeScale(fov) * fitted.share).toFixed(2)}`);
        }
        built.fit = fitted.share;
        const tree = fitted.tree;
        // A lost device hands a render target back blank, and tells no one; and the pages made before it is whole are made from
        // sources not yet back.
        if (built.targets.length > 0 && pagesOutlivedDevice(built, getDeviceStatus() === DeviceStatus.Live)) forgetPages(built);
        table.tick();
        const previousCut = built.pageCut?.lastDrawn;
        let drawn = this.visiblePages(built, fitted.nodes, tree);
        const cut = built.pageCut;
        // A coarse cut of a new encoding covers the ground, but can flatten
        // its existing relief while the selected pages are still streaming.
        const waitingForEncodingCut = built.previousDraw && built.wanted.size > 0
            && sharedHeightRangeChanged(built.previousDraw, source);
        // What is drawn this frame is in use before any page is made: a page made now takes the slot of the least recently drawn,
        // and a page chosen above and not yet marked was that one, gone by the time its node was placed.
        for (const key of drawn.keys()) table.touch(key);
        const revision = table.revision;
        this.makePages(app, built, source, lodEye, at, tree.otherEyes);
        // A partial draw can leave the background visible even though its neighbours just arrived.
        // Resolve against the last placed cut, since this frame's first selection never reached the screen.
        if (!built.previousDraw && cut?.hasUncovered && table.revision !== revision) {
            const initial = cut.lastDrawn;
            cut.lastDrawn = previousCut;
            const ready = this.visiblePages(built, fitted.nodes, tree);
            if (!drawn.size && cut.hasUncovered) {
                // Keep an empty first frame from flashing a single isolated page.
                cut.lastDrawn = initial;
            } else {
                drawn = ready;
                for (const key of drawn.keys()) table.touch(key);
            }
        }
        if (built.previousDraw) {
            const layers = built.data.layers ?? [];
            const packing = layers.length > 0 && (built.packed !== JSON.stringify(layers) || !built.layerSources?.current());
            if (waitingForEncodingCut || cut?.hasUncovered || cut?.lastDrawn?.stitchable === false || packing) {
                this.retainDraw(app, drawRoot, at, built, previousCut);
                return;
            }
        }

        const tiled = source instanceof ModifiedSource ? source.base : source;
        // The new cut needs its edge addresses and clipping records before the old draw can be retired.
        if (built.pageJoins) {
            try {
                built.pageJoins.sync(drawn, tiled instanceof TiledSource ? tiled.overviewPageSpacing : 0, (y, height, bytes) =>
                    updateTextureSubregion(app.wasmModule, built.heights, 0, y, table.atlasSize, height, bytes), source.bounds);
                built.pageJoinsPending = false;
            } catch (error) {
                if (!built.pageJoinsPending) log.warn('terrain', 'updating the terrain atlas edge joins failed', error);
                built.pageJoinsPending = true;
                app.pipeline?.demand.request();
                this.retainDraw(app, drawRoot, at, built, previousCut);
                return;
            }
        }

        // A held cut keeps the range and eye that shaped its vertices. Moving
        // the morph while its new neighbours are still streaming pops the old mesh.
        const drawLod = cut?.retainedPrevious && built.drawLod
            ? built.drawLod : { ...primary, tree, others };
        const { tree: drawTree, eye: drawEye } = drawLod;
        const set = (name: string, value: Parameters<typeof Material.setUniform>[2]): void => { Material.setUniform(built.instance, name, value); };
        const [heightMin, heightSpan] = built.sharedHeightRange ?? pageHeightRange(source);
        set('u_heightRange', { x: heightMin, y: heightSpan });
        set('u_lodRange0', drawTree.range0);
        set('u_terrainLevels', drawTree.levels);
        set('u_terrainOrigin', { x: at.x, y: at.y, z: at.z, w: 0 });
        // Anchor nearby patches, their clipping bounds and material to the
        // same local coordinates. Clamp the eye to the area before snapping
        // the reference so a distant view keeps it near the selected ground.
        const bounds = source.bounds;
        const grid = 256;
        let frame: TerrainPatchFrame | undefined;
        if (!bounds || bounds.some(value => Math.abs(value) >= grid / 2)) {
            const x = bounds ? Math.min(bounds[2], Math.max(bounds[0], drawEye[0])) : drawEye[0];
            const z = bounds ? Math.min(bounds[3], Math.max(bounds[1], drawEye[2])) : drawEye[2];
            const frameX = Math.fround(Math.round(x / grid) * grid), frameZ = Math.fround(Math.round(z / grid) * grid);
            const old = built.patchFrame;
            frame = old?.x === frameX && old.z === frameZ && old.bounds === bounds ? old : { x: frameX, z: frameZ, bounds };
        }
        built.patchFrame = frame;
        this.setLayerRepeats(built, at, materialDeclaresUniform(built.instance, 'u_terrainLayerFrame') ? frame : undefined);
        this.bindDrawEye(built, at, drawTree, drawLod);
        const b = source.bounds;
        set('u_terrainBounds', b ? { x: b[0], y: b[1], z: b[2], w: b[3] } : { x: -1e9, y: -1e9, z: 1e9, w: 1e9 });
        if (b && materialDeclaresUniform(built.instance, 'u_terrainPatchBounds')) {
            set('u_terrainPatchBounds', relativePatchBounds(b, frame));
        }
        set('u_terrainUnbounded', Number(b === null));
        const wash = b && built.data.colorMap ? built.data.colorMapStrength : 0;
        const shade = b && built.data.occlusionMap ? built.data.occlusionStrength : 0;
        const supportsHorizon = materialDeclaresUniform(built.instance, 'u_horizonMap');
        // The first texture carries directional horizon data as well as ambient occlusion.
        const horizon = supportsHorizon && b && built.data.occlusionMap && built.data.horizonMap
            ? Math.min(Math.max(built.data.horizonShadow ?? 0, 0), 1) : 0;
        const hasWash = wash > 0, hasOcclusionMap = shade > 0 || horizon > 0;
        const anyComponentMap = hasWash || hasOcclusionMap;
        const separateAreaMaps = anyComponentMap && materialDeclaresUniform(built.instance, 'u_componentAreaMaps');
        if (hasWash !== built.washed || hasOcclusionMap !== built.mappedOcclusion || separateAreaMaps !== built.separateAreaMaps) {
            const restore: string[] = [];
            if (!hasWash && built.washed) restore.push('u_colorMap', 'u_colorMapStrength');
            if (!hasOcclusionMap && built.mappedOcclusion) restore.push('u_occlusionMap', 'u_occlusionStrength');
            if (built.separateAreaMaps && !separateAreaMaps) restore.push('u_componentAreaMaps');
            if (!built.separateAreaMaps && (!anyComponentMap || separateAreaMaps)) restore.push('u_colorMapArea');
            if (restore.length) clearMaterialUniforms(built.instance, restore);
            if (separateAreaMaps) set('u_componentAreaMaps', { x: Number(hasWash), y: Number(hasOcclusionMap) });
        }
        // Older custom shaders accept only a single area for the two maps.
        if (anyComponentMap && !separateAreaMaps && b) set('u_colorMapArea', { x: b[0], y: b[1], z: b[2] - b[0], w: b[3] - b[1] });
        if (materialDeclaresUniform(built.instance, 'u_colorMapPatchCorner')) {
            // Read after restoring inherited maps and subtract before packing
            // the authored corner so metres inside a huge area stay distinct.
            const area = Material.getUniform(built.instance, 'u_colorMapArea');
            const bounds = area !== undefined && !isTextureRef(area) ? packUniformFloats(area) : undefined;
            set('u_colorMapPatchCorner', { x: (bounds?.[1] ?? 0) - (frame?.x ?? 0), y: (bounds?.[2] ?? 0) - (frame?.z ?? 0) });
        }
        if (hasWash) {
            set('u_colorMap', Material.tex(built.data.colorMap));
            set('u_colorMapStrength', wash);
        }
        if (hasOcclusionMap) {
            set('u_occlusionMap', Material.tex(built.data.occlusionMap));
            set('u_occlusionStrength', shade > 0 ? shade : 0);
        }
        if (supportsHorizon) {
            if (horizon > 0) set('u_horizonMap', Material.tex(built.data.horizonMap));
            set('u_horizonShadow', horizon);
        }
        built.washed = hasWash;
        built.mappedOcclusion = hasOcclusionMap;
        built.separateAreaMaps = separateAreaMaps;
        // The four layer colours are the Terrain shader's; ground with layers is drawn by another, which has no such params.
        if (!built.data.material && (built.data.layers?.length ?? 0) === 0) {
            const d = built.data;
            for (const [i, c] of [d.layerColor0, d.layerColor1, d.layerColor2, d.layerColor3].entries()) set(`u_tint${i}`, { x: c.r, y: c.g, z: c.b, w: c.a });
        }
        const surfaces = this.surfaces(app, built, drawn, drawLod);
        if (built.previousDraw) {
            const cache = built.baked;
            // A replacement with an active atlas can finish its admitted pages behind the displayed draw.
            // The live material is the fallback if the device cannot bake or allocate the new atlas.
            if (built.previousDraw.surfaceOn && built.surfaceOn && cache && !cache.failed
                && built.surfacePlan && pendingSurfacePages(cache, built.surfacePlan.requests, surfaces)) {
                built.surfaceHandoffStarted ??= built.pageDrawFrame;
                if (built.pageDrawFrame - built.surfaceHandoffStarted < PAGE_DRAW_PATIENCE) {
                    this.retainDraw(app, drawRoot, at, built, previousCut);
                    return;
                }
            }
        }
        this.place(app, drawRoot, built, drawn, surfaces, frame);
        built.drawLod = drawLod;
        if (built.pageJoins) table.publishDrawn(drawn);
        if (built.previousDraw) this.releasePreviousDraw(app, built);
    }

    /** The Terrain Surface Bake shader's handle, once it is compiled; 0 until then. */
    private bakeShader(app: App): number {
        if (typeof this.bakeShader_ === 'number') return this.bakeShader_;
        if (this.bakeShader_ === 'unasked') {
            this.bakeShader_ = 'loading';
            void app.getResource(Assets).load<MaterialShaderSource>('material-shader', 'builtin:terrain-surface-bake')
                .then((source) => { this.bakeShader_ = source.compile([]); })
                .catch((e) => {
                    this.bakeShader_ = 0;
                    log.warn('terrain', 'the Terrain Surface Bake shader could not be loaded; virtual textures are drawn from their layers', e);
                });
        }
        return 0;
    }

    /**
     * The baked surface (virtualTexture): asks for the pages of the nodes drawn from its first level out, nearest first, and hands back
     * the slot of each whose page is ready. Ground without layers, or with the setting off, reads none.
     */
    private surfaces(app: App, built: Built, drawn: ReadonlyMap<string, TerrainNode>,
                     { tree, eye, perspective, others }: NonNullable<Built['drawLod']>): ReadonlyMap<string, number> {
        const d = built.data;
        const on = d.virtualTexture && (d.layers?.length ?? 0) > 0 && built.packed !== '';
        const texels = on ? (built.drawQuality?.surfaceTexels ?? surfaceTexelsOf(app)) : 0;
        const from = Math.max(0, Math.floor(d.virtualTextureFrom));
        const layout = on ? surfaceAtlasLayout(texels, tree, from, this.surfaceTextureLimit(app)) : null;
        const shader = layout ? this.bakeShader(app) : 0;
        const preparing = !!layout && drawn.size > 0 && this.quality_.terrainSurfacesPerFrame > 0 && isShaderWarming(app);
        built.surfacePreparing = false;
        if (preparing && this.bakeShader_ === 'loading') {
            for (const node of drawn.values()) {
                if (node.level < from) continue;
                built.surfacePreparing = true;
                break;
            }
        }
        if (!layout || !shader) {
            if (!layout) {
                this.clearSurfaceReplacement(app, built);
                if (built.baked) { bakesOf(app).clear(built.baked); built.baked.release(); built.baked = null; }
                built.surfacePlan = undefined;
            }
            this.disableSurfaceAtlas(built);
            return NO_SURFACES;
        }
        if (!drawn.size) return NO_SURFACES;
        // The bake uses the terrain's position and representative distance. Area maps are sampled when drawing, so edits to
        // their component bindings or texture pixels do not change the cached surface.
        const materialSource = `${built.surfaceGen}:${materialRevision(d.material)}`;
        const pageProjection = !!others?.some(view => view.perspective !== perspective)
            && materialDeclaresUniform(built.instance, 'u_surfacePageProjection');
        const requests = this.surfaceRequests(built, drawn, eye[0], eye[2], materialSource, perspective ? tree : null,
            others, pageProjection ? tree : undefined);
        const prior = built.baked;
        const oldTexture = prior?.allocatedTexture;
        const ready = this.updateSurfaceAtlas(app, built, texels, layout, requests, shader);
        const cache = built.baked!;
        const texture = cache.allocatedTexture;
        built.surfacePreparing = preparing && !!texture && !cache.failed && pendingSurfacePages(cache, requests, ready);
        if (!texture) this.disableSurfaceAtlas(built);
        else if (!built.surfaceOn || oldTexture !== texture || prior !== cache
            || built.surfacePerspective !== perspective || built.surfacePageProjection !== pageProjection) {
            const set = (name: string, value: Parameters<typeof Material.setUniform>[2]): void => { Material.setUniform(built.instance, name, value); };
            set('u_surfacePages', Material.tex(texture));
            set('u_surfaceTexels', cache.texels);
            set('u_surfacePerRow', cache.perRow);
            set('u_surfaceAtlas', { x: cache.width, y: cache.height, z: (cache.texels + 2) / cache.width, w: perspective ? 1 : 0 });
            if (pageProjection || built.surfacePageProjection) set('u_surfacePageProjection', Number(pageProjection));
            set('u_surfaceOn', 1);
            built.surfacePerspective = perspective;
            built.surfacePageProjection = pageProjection;
            built.surfaceOn = true;
        }
        return ready;
    }

    private disableSurfaceAtlas(built: Built): void {
        if (!built.surfaceOn) return;
        Material.setUniform(built.instance, 'u_surfaceOn', 0);
        clearMaterialUniforms(built.instance, ['u_surfacePages']);
        built.surfaceOn = false;
    }

    private updateSurfaceAtlas(app: App, built: Built, texels: number, layout: { perRow: number; rows: number },
                               requests: readonly SurfaceRequest[], shader: number): ReadonlyMap<string, number> {
        const { perRow, rows } = layout;
        const matches = (cache: SurfaceCache): boolean => cache.texels === texels && cache.perRow === perRow && cache.rows === rows;
        const active = built.baked ??= new SurfaceCache(texels, perRow, rows);
        // A replacement can already show the previous baked surface while it waits.
        // Hidden warm-up frames can bind a finished page immediately.
        const delta = built.previousDraw || isShaderWarming(app) ? undefined : app.getResource(Time)?.unscaledDelta;
        if (matches(active)) {
            this.clearSurfaceReplacement(app, built);
            return this.bakeSurfacePages(app, built, active, requests, shader, delta);
        }

        let replacement = built.surfaceReplacement;
        if (!replacement || !replacement.on.current() || !matches(replacement.cache)) {
            this.clearSurfaceReplacement(app, built);
            replacement = { cache: new SurfaceCache(texels, perRow, rows), on: deviceStamp(), started: built.pageDrawFrame };
            built.surfaceReplacement = replacement;
        }
        if (!replacement.refused) {
            const incoming = replacement.cache;
            if (incoming.texture()) {
                const ready = this.bakeSurfacePages(app, built, incoming, requests, shader);
                if (!incoming.failed) {
                    if (built.surfaceOn && !active.failed && pendingSurfacePages(incoming, requests, ready)
                        && built.pageDrawFrame - replacement.started < PAGE_DRAW_PATIENCE) {
                        // Only the replacement gets the bake budget. Old slots are usable only for unchanged requests.
                        const shown = active.update(requests, built.instance, shader, 0, undefined, delta);
                        if (active.fading) app.pipeline?.demand.request();
                        return shown;
                    }
                    bakesOf(app).clear(active);
                    active.release();
                    built.baked = incoming;
                    built.surfaceReplacement = undefined;
                    return ready;
                }
            }
            if (incoming.failed) {
                bakesOf(app).clear(incoming);
                incoming.release();
                replacement.refused = true;
            }
        }
        return this.bakeSurfacePages(app, built, active, requests, shader, delta);
    }

    private bakeSurfacePages(app: App, built: Built, cache: SurfaceCache, requests: readonly SurfaceRequest[],
                             shader: number, delta?: number): ReadonlyMap<string, number> {
        const ready = cache.update(requests, built.instance, shader, this.quality_.terrainSurfacesPerFrame, built.layerRepeats?.bakeBasis, delta);
        if (cache.fading) app.pipeline?.demand.request();
        // Shown with the rest of the ground's making while pages are being baked: of the nodes there are pages for, how many are drawn
        // from theirs.
        const wanted = Math.min(requests.length, cache.perRow * cache.rows);
        bakesOf(app).mark(cache, "Baking the ground's surface", wanted > 0 && cache.allocatedTexture && !cache.failed ? ready.size / wanted : 1);
        return ready;
    }

    private clearSurfaceReplacement(app: App, built: Built): void {
        const replacement = built.surfaceReplacement;
        if (!replacement) return;
        if (!replacement.refused) {
            bakesOf(app).clear(replacement.cache);
            replacement.cache.release();
        }
        built.surfaceReplacement = undefined;
    }

    private surfaceTextureLimit(app: App): number {
        return this.surfaceTextureLimit_.get(app);
    }

    private surfaceRequests(built: Built, drawn: ReadonlyMap<string, TerrainNode>, eyeX: number, eyeZ: number, materialSource: string,
                            perspective: Pick<QuadtreeParams, 'range0'> | null, others?: readonly TerrainDrawEye[],
                            mixedTree?: Pick<QuadtreeParams, 'range0'>): readonly SurfaceRequest[] {
        const source = `${materialSource}:${perspective?.range0 ?? 'ortho'}:${mixedTree?.range0 ?? ''}`;
        const views = others?.filter(view => mixedTree || view.perspective === (perspective !== null));
        const otherEyes = views?.map(view => `${view.eye[0]},${view.eye[2]},${Number(view.perspective)}`).join(';') ?? '';
        const table = built.table;
        const from = Math.max(0, Math.floor(built.data.virtualTextureFrom));
        const previous = built.surfacePlan;
        if (previous && previous.table === table && previous.revision === table.revision && previous.from === from
            && previous.source === source && previous.eyeX === eyeX && previous.eyeZ === eyeZ
            && previous.otherEyes === otherEyes && previous.drawn.size === drawn.size) {
            // Preserve the draw order for ties in bake priority. Polling and scheduling still run each frame.
            const oldNodes = previous.drawn.values();
            let same = true;
            for (const node of drawn.values()) {
                const old = oldNodes.next().value;
                if (old !== node && (!old || old.level !== node.level || old.ix !== node.ix || old.iz !== node.iz
                    || old.x0 !== node.x0 || old.z0 !== node.z0 || old.size !== node.size)) { same = false; break; }
            }
            if (same) return previous.requests;
        }
        const requests: (SurfaceRequest & { distance: number })[] = [];
        const tiles = built.layerTiles ?? [];
        const nearEnd = tiles.length ? Math.min(...tiles) * LAYER_WIDE_BLEND_START : -Infinity;
        const farStart = tiles.length ? Math.max(...tiles) * LAYER_HEX_BLEND_END : Infinity;
        for (const [key, n] of drawn) {
            if (n.level < from) continue;
            const page = table.get(key);
            if (!page) continue;
            const [pageX, pageY] = table.origin(page.slot);
            const x = n.x0 + n.size / 2, z = n.z0 + n.size / 2;
            let distance = Math.hypot(x - eyeX, z - eyeZ);
            let projection = perspective;
            if (views) for (const view of views) {
                const d = Math.hypot(x - view.eye[0], z - view.eye[2]);
                if (d >= distance) continue;
                distance = d;
                projection = view.perspective ? mixedTree ?? perspective : null;
            }
            const viewDistance = projection ? levelRange(projection, n.level) * SURFACE_VIEW_DISTANCE_FRACTION : 0;
            // The bake has no parallax. Outside the tiling transitions for every layer, a different LOD range
            // still produces the same surface. Keep the precise distance while any tiling weight can change.
            const tiling = !projection ? 'ortho' : viewDistance <= nearEnd ? 'near' : viewDistance >= farStart ? 'far' : projection.range0;
            requests.push({ key, source: `${materialSource}:${tiling}:${pageContentVersion(page)}`, x0: n.x0, z0: n.z0, size: n.size,
                viewDistance, pageX, pageY, distance, ...(mixedTree ? { perspective: projection !== null } : {}) });
        }
        requests.sort((a, b) => a.distance - b.distance);
        built.surfacePlan = { table, revision: table.revision, from, source, eyeX, eyeZ, otherEyes, drawn, requests };
        return requests;
    }

    /** Makes the wanted pages, coarse and near first: asked of the workers where a pager can make them, else made here for as long as the frame can spare. */
    private makePages(app: App, built: Built, source: TerrainSource, eye: TerrainLodEye,
                      at: { x: number; y: number; z: number }, otherEyes?: readonly TerrainLodEye[]): void {
        const terrains = app.getResource(TerrainsRes);
        const paint = terrains.paint_;
        const repaint: Repaint | undefined = paint ? (x, z, h, ny, w) => paint(x + at.x, z + at.z, h + at.y, ny, w) : undefined;
        const bakes = bakesOf(app);
        const baker = this.pageBakerOf(app, built, source, terrains, !!repaint, at);
        const maker = baker ? 'gpu' : 'cpu';
        if (!baker && (built.pageDraws?.size || (!RuntimeConfig.terrainPagesOnGpu && built.pageBakeProbe))) dropPageDraws(built);
        if (built.pageMaker !== maker) {
            // A page the shader drew and one made here can differ by a step of height where they meet, and the ground has no skirt
            // to hide it: the pages there are stay drawn, and each is made again by the maker the ground has now.
            if (built.pageMaker) {
                built.table.markStale(() => true);
                invalidatePageWork(built);
            }
            built.pageMaker = maker;
        }
        built.pageDrawFrame++;
        const pageDrawLimit = baker ? this.pacePageDraws(built) : 0;
        this.settlePageDraws(app, built);
        const replies = built.pageReplies;
        const asked = built.asked;
        discardUnwantedPageReplies(replies, asked, built.wanted);
        if (built.wanted.size === 0) { built.pageWork = undefined; bakes.mark(built, 'Building the terrain', 1); bakes.urge(built, false); return; }
        // How far along: the pages there are, of those and the ones still wanted. (It was the pages made THIS frame, which read 0% for half a minute.)
        const progress = (): number => built.table.size / (built.table.size + built.wanted.size);
        // The page under the eye is the ground the player is standing on drawn too coarse: the frame gives more until it is made.
        let urgent = false;
        const underEye = (n: TerrainNode, view: TerrainLodEye): boolean =>
            view[0] >= n.x0 && view[0] < n.x0 + n.size && view[2] >= n.z0 && view[2] < n.z0 + n.size;
        for (const n of built.wanted.values()) {
            if (n.level === 0 && (underEye(n, eye) || otherEyes?.some(view => underEye(n, view)))) {
                urgent = true;
                break;
            }
        }
        bakes.urge(built, urgent);
        const store = (key: string, image: PageImage): boolean => {
            try {
                return built.table.upload(key, image.min, image.max, slot => this.uploadPage(app, built, slot, image)) !== null;
            } catch (error) {
                log.warn('terrain', `uploading a page (${key}) failed`, error);
                return false;
            }
        };
        if (replies?.size) {
            if (getDeviceStatus() !== DeviceStatus.Live) return;
            if (!uploadPageReplies(replies, asked, built.wanted, store, () => bakes.hasTime(built))) {
                bakes.mark(built, 'Building the terrain', progress());
                return;
            }
        }
        const epoch = built.epoch, edits = built.edits;
        const orderedPages = orderPageRequests(built.wanted, asked, node => {
            const x = node.x0 + node.size / 2, z = node.z0 + node.size / 2;
            let distance = Math.hypot(x - eye[0], z - eye[2]);
            if (otherEyes) for (const view of otherEyes) distance = Math.min(distance, Math.hypot(x - view[0], z - view[2]));
            return distance;
        });
        const request = (key: string, image: Promise<PageImage>, worker: boolean): void => {
            asked.add(key);
            built.pageRequestsInFlight++;
            const settle = (): boolean => {
                built.pageRequestsInFlight--;
                return built.asked === asked && built.epoch === epoch && built.edits === edits && !!built.heights;
            };
            void image.then((page) => {
                // Keep a finished reply in the queue until the frame can upload it.
                if (settle() && built.wanted.has(key)) (built.pageReplies ??= new Map()).set(key, page);
                else asked.delete(key);
            }, (error: unknown) => {
                asked.delete(key);
                if (!settle()) return;
                if (worker) {
                    if (!built.pagerFailed) log.warn('terrain', 'the workers failed a page; the terrain makes its pages on the main thread from here', error);
                    built.pagerFailed = true;
                } else {
                    log.warn('terrain', `the provider failed a page (${key})`, error);
                }
            });
        };
        const limit = RuntimeConfig.terrainPagesInFlight;
        const pending = () => built.pageRequestsInFlight + (replies?.size ?? 0);
        if (baker) {
            if (baker !== 'waiting' && !built.pageBakeFailed) this.drawPages(built, baker, source, orderedPages, at, pageDrawLimit, () => bakes.hasTime(built));
            built.pageWork = undefined;
            bakes.mark(built, 'Building the terrain', progress());
            return;
        }
        const pager = built.pagerFailed ? null : terrains.pager_ ?? (repaint || terrains.modifiers_.size > 0 || !RuntimeConfig.terrainPagesOnWorkers ? null : this.ownPager(built, source, at));
        const reserve = pageRequestReserve(pending(), limit, asked, built.wanted);
        let refused: { key: string; node: TerrainNode } | undefined;
        // A full worker queue can serve an older cut. Let the current cut start work locally.
        if (pager && reserve === 0) {
            while (pending() < limit) {
                const { value: next, done } = orderedPages.next();
                if (done) break;
                const { key, node } = next;
                if (asked.has(key)) continue;
                const image = pager(node.x0, node.z0, node.size);
                if (!image) { refused = next; break; }
                request(key, image, true);
            }
            if (!refused) {
                built.pageWork = undefined;
                bakes.mark(built, 'Building the terrain', progress());
                return;
            }
        }
        // If the worker refused a page, consider it first on the main thread.
        const remainingPages = function* () {
            if (refused) yield refused;
            yield* orderedPages;
        };
        if (built.pageWork && (built.pageWork.epoch !== built.epoch || built.pageWork.edits !== built.edits
            || !built.wanted.has(built.pageWork.key) || built.asked.has(built.pageWork.key))) built.pageWork = undefined;
        const base = source instanceof ModifiedSource ? source.base : source;
        // The built-in noise provider has ready point samples identical to its region samples. External region providers may not.
        const incremental = !source.region || (base instanceof ProviderSource && base.provider.id === NOISE_PROVIDER);
        if (incremental) {
            const pages = remainingPages();
            do {
                if (!built.pageWork) {
                    for (let next = pages.next(); !next.done; next = pages.next()) {
                        const { key, node } = next.value;
                        if (!built.wanted.has(key) || built.asked.has(key)) continue;
                        built.pageWork = { key, epoch, edits, job: makePageJob(source, node.x0, node.z0, node.size, repaint) };
                        break;
                    }
                    if (!built.pageWork) break;
                }
                const work = built.pageWork;
                if (!work.image) {
                    const next = work.job.next();
                    if (next.done) work.image = next.value;
                }
                if (work.image) {
                    if (!store(work.key, work.image)) break;
                    built.wanted.delete(work.key); built.pageWork = undefined;
                }
            } while (bakes.hasTime(built));
            bakes.mark(built, 'Building the terrain', progress());
            return;
        }
        // Old reads may still be in flight. Reserve at most one more batch and keep the usual limit for the current cut.
        const regionLimit = limit + reserve;
        if (pending() < regionLimit) for (const { key, node } of remainingPages()) {
            if (asked.has(key)) continue;
            if (pending() >= regionLimit) break;
            const image = makePage(source, node.x0, node.z0, node.size, repaint);
            if (image instanceof Promise) {
                request(key, image, false);
                continue;
            }
            if (!store(key, image)) break;
            built.wanted.delete(key);
            // The frame's one budget, shared with the bakes and the chunks of the world; at least one page a frame.
            if (!bakes.hasTime(built)) break;
        }
        bakes.mark(built, 'Building the terrain', progress());
    }

    /**
     * Who draws this ground's pages on the GPU: a heightfield no world paints, on a renderer whose atlases can be drawn into. What is
     * laid over it is worked out here for the samples it reaches, and the shader draws the rest. 'waiting' while the shader is on its way; null for a ground the CPU makes.
     */
    private pageBakerOf(app: App, built: Built, source: TerrainSource, terrains: Terrains, repainted: boolean,
                        at: { x: number; z: number }): PageBaker | 'waiting' | null {
        if (!RuntimeConfig.terrainPagesOnGpu || !built.targets?.length || built.pageBakeFailed || this.pageBakeShaderFailed_
            || !canCancelMaterialBakes()) return null;
        if (repainted || terrains.pager_) return null;
        const base = source instanceof ModifiedSource ? source.base : source;
        if (!(base instanceof FieldSource) || !pageBakeFits(base.field, this.fieldTextureLimit(app))) return null;
        const shader = this.pageBakeShader(app);
        if (!shader) return this.pageBakeShaderFailed_ ? null : 'waiting';
        const baker = built.pageBaker ??= new PageBaker(app, (features) => {
            try { return shader.compile(features); } catch { return 0; }
        });
        if (built.pageBakeReady) return baker;
        // A draw waits for its program; nothing else in a frame has to. Until the programs answer, pages are made on the CPU.
        if (!baker.sync(base, at)) { built.pageBakeFailed = true; return null; }
        const table = built.table;
        const probe = built.pageBakeProbe ??= {
            tickets: baker.probe({ heights: built.targets[0]!, paint: built.targets[1]!, paint2: 0, pairedOffset: 0 }, table.atlasSize - 1, 0),
            done: [false, false], asked: built.pageDrawFrame,
        };
        for (let i = 0; i < probe.tickets.length; i++) {
            if (probe.done[i]) continue;
            const state = Renderer.bakeState(probe.tickets[i]!);
            if (state === 1) probe.done[i] = true;
            else if (state < 0) { built.pageBakeFailed = true; dropPageDraws(built); return null; }
        }
        if (probe.done.every(Boolean)) {
            built.pageBakeReady = true;
            built.pageBakeProbe = undefined;
            return baker;
        }
        return built.pageDrawFrame - probe.asked < PAGE_BAKE_GRACE ? 'waiting' : null;
    }

    /** The Terrain Page Bake shader, once it is read; null until then. Its programs are compiled as a ground asks for them. */
    private pageBakeShader(app: App): MaterialShaderSource | null {
        if (this.pageBakeShader_ || this.pageBakeShaderAsked_) return this.pageBakeShader_;
        this.pageBakeShaderAsked_ = true;
        void app.getResource(Assets).load<MaterialShaderSource>('material-shader', 'builtin:terrain-page-bake')
            .then((source) => { this.pageBakeShader_ = source; })
            .catch((e) => {
                this.pageBakeShaderFailed_ = true;
                log.warn('terrain', 'the Terrain Page Bake shader could not be loaded; pages are made on the CPU', e);
            });
        return null;
    }

    /** The widest texture a field may be sent as. */
    private fieldTextureLimit(app: App): number {
        if (this.fieldTextureLimit_) return this.fieldTextureLimit_;
        const gl = app.wasmModule?.GL?.currentContext?.GLctx;
        return this.fieldTextureLimit_ = Math.min(gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) as number : PAGE_BAKE_FIELD_LIMIT, PAGE_BAKE_FIELD_LIMIT);
    }

    /** Asks the GPU for the wanted pages, coarse and near first, as many as the frame has shown it can draw: each lands in its slot a frame later. */
    private drawPages(built: Built, baker: PageBaker, source: TerrainSource, pages: Iterable<{ key: string; node: TerrainNode }>,
                      at: { x: number; z: number }, limit: number, hasTime: () => boolean): void {
        const base = (source instanceof ModifiedSource ? source.base : source) as FieldSource;
        const draws = built.pageDraws ??= new Map<string, PageDraw>();
        // A pending row still reads the field and parameters from its own batch.
        if (draws.size > 0) return;
        if (!baker.sync(base, at)) { built.pageBakeFailed = true; return; }
        const table = built.table, range = pageHeightRange(source);
        const paced = built.pageDrawPace!;
        const modified = source instanceof ModifiedSource ? source : null;
        const targets = { heights: built.targets[0]!, paint: built.targets[1]!, paint2: built.targets[2] ?? 0, pairedOffset: built.pairedPaint ? table.atlasSize : 0 };
        const asks: PageAsk[] = [], asked: { key: string; draw: PageDraw }[] = [];
        const [rx, rz] = base.pageSlopeRadius;
        for (const { key, node } of pages) {
            if (paced.asked >= limit) break;
            // The samples a modifier can reach are worked out here; the rest of the page, its slopes and its paint are the shader's.
            const step = pageSampleStep(node.size);
            const laid = modified?.touched(node.x0 - step - rx, node.z0 - step - rz, node.x0 + node.size + step + rx, node.z0 + node.size + step + rz)
                ? pageOverride(modified, node.x0, node.z0, node.size, range) : null;
            const staged = laid ? baker.stage(laid.texels) : 0;
            // Every staging slot is a page on its way: this one is asked for when one lands.
            if (laid && !staged) break;
            const slot = table.holdReplacement(key);
            if (slot === null) { baker.unstage(staged); break; }
            asks.push({ slot, x0: node.x0, z0: node.z0, size: node.size, level: node.level, staged });
            let [min, max] = baker.box(node.x0, node.z0, node.size, range);
            if (laid && laid.min <= laid.max) {
                // The box holds what was laid over the ground too, as wide of it as it is of the field's own heights.
                const wide = 2 * range[1] / 65535;
                min = Math.min(min, Math.max(laid.min - wide, range[0]));
                max = Math.max(max, Math.min(laid.max + wide, range[0] + range[1]));
            }
            asked.push({ key, draw: { range, min, max, epoch: built.epoch, edits: built.edits, asked: built.pageDrawFrame, staged } });
            paced.asked++;
            // Working a modifier out is the frame's time, as a page made here is.
            if (laid && !hasTime()) break;
        }
        if (asks.length === 0) return;
        // A row of the atlas is one draw a target, whatever number of its slots are asked for.
        let rows: PageDraws[] | null = null;
        try {
            rows = baker.bakePages(targets, table.perRow, asks, range);
        } catch (error) {
            log.warn('terrain', 'queuing ground page draws failed', error);
        }
        for (const [i, { key, draw }] of asked.entries()) {
            draw.row = rows?.[i];
            draws.set(key, draw);
        }
        if (!rows || rows.some(row => row.tickets.includes(0))) {
            dropPageDraws(built);
            built.pageBakeFailed = true;
        }
    }

    /** How many pages this frame may ask the GPU for: the pace is told how long the frame before took, and what it asked for. */
    private pacePageDraws(built: Built): number {
        const paced = built.pageDrawPace ??= { pace: new PageDrawPace(), at: 0, frame: -1, asked: 0 };
        const now = performance.now();
        // Only a frame straight after the last one says what that one cost.
        const limit = paced.pace.frame(paced.frame === built.pageDrawFrame - 1 ? now - paced.at : 0, paced.asked);
        paced.at = now;
        paced.frame = built.pageDrawFrame;
        paced.asked = 0;
        return limit;
    }

    /** Makes resident the pages whose draws have landed, and asks again for one that never drew. */
    private settlePageDraws(app: App, built: Built): void {
        const draws = built.pageDraws;
        if (!draws?.size) return;
        const frame = built.pageDrawFrame, table = built.table;
        for (const [key, draw] of draws) {
            let waiting = false;
            // A ticket is asked after once, by the first page that holds it: the pages of a row hold the same ones.
            const row = draw.row!;
            for (let i = 0; i < row.tickets.length; i++) {
                if (row.done[i]) continue;
                const state = Renderer.bakeState(row.tickets[i]!);
                if (state === 1) row.done[i] = true;
                else if (state === 0) waiting = true;
                else {
                    log.warn('terrain', 'the renderer could not draw a page of the ground; its pages are made on the CPU from here');
                    built.pageBakeFailed = true;
                    dropPageDraws(built);
                    return;
                }
            }
            if (waiting) {
                if (frame - draw.asked > PAGE_DRAW_PATIENCE) {
                    // Retire the queued writes before asking again so none can follow slot reuse.
                    dropPageDraws(built);
                    return;
                }
                continue;
            }
            const slot = table.heldSlot(key);
            if (draw.epoch === built.epoch && slot !== undefined) {
                try {
                    this.writePageRange(app, built, slot, draw.range);
                } catch (error) {
                    log.warn('terrain', `uploading a baked page's height range (${key}) failed`, error);
                    continue;
                }
            }
            draws.delete(key);
            built.pageBaker?.unstage(draw.staged);
            if (draw.epoch !== built.epoch || slot === undefined) { table.release(key); continue; }
            table.claim(key, draw.min, draw.max);
            // The ground changed while the page was on its way: it is drawn, and made again.
            if (draw.edits !== built.edits) table.markStale(k => k === key);
            else built.wanted.delete(key);
        }
    }

    /**
     * The terrain's own pager: its pages made on a planning worker from the ground as data, where no world paints the ground (a world has
     * a pager of its own). For a heightmap or the engine's noise with nothing laid over it; null for any other ground, on a host with
     * no workers, where the project turned it off (`terrainPagesOnWorkers`), and while the ground is being edited, when the pages are
     * made here a piece a frame as before.
     */
    private ownPager(built: Built, modified: TerrainSource, at: { x: number; z: number }): TerrainPager | null {
        // Asked only while nothing is laid over the ground: what the terrain reads is then its base alone.
        const source = modified instanceof ModifiedSource ? modified.base : modified;
        // Cover the view with coarse ground locally before waiting on a cold worker for finer pages.
        if (source instanceof ProviderSource && !built.ownPager && built.pageCut?.hasUncovered) return null;
        const own = built.ownPager ??= { id: ++pagerIds, key: '', pager: null, edits: built.edits, quiet: PAGER_QUIET_FRAMES };
        if (own.edits !== built.edits) { own.edits = built.edits; own.quiet = 0; }
        if (own.quiet < PAGER_QUIET_FRAMES) { own.quiet++; return null; }
        const key = `terrain:${own.id}:${built.epoch}:${built.edits}`;
        if (own.key === key) return own.pager;
        own.key = key;
        own.pager = null;
        const samples = source instanceof FieldSource ? source.field.width * source.field.height : 0;
        if (samples > PAGER_FIELD_SAMPLES) return null;
        const ground = workerGround(source, built.data, at);
        if (!ground) return null;
        const pool = planPool();
        if (!pool) return null;
        // As many workers as may each hold the field; neighbouring pages go to one of them by where they lie.
        const share = Math.max(1, Math.min(pool.size, samples > 0 ? Math.floor(PAGER_FIELD_SAMPLES / samples) : pool.size));
        own.pager = (x0, z0, size) => {
            if (own.key !== key) return null;
            const worker = (own.id + Math.abs((Math.floor(x0 / (size * 4)) * 73856093) ^ (Math.floor(z0 / (size * 4)) * 19349663))) % share;
            // A few noise parameters travel with every page so procedural terrains never compete for cached fields.
            const send = ground.source.kind === 'noise' || firstSend(worker, key);
            const request = { type: 'terrainPage', key, x0, z0, size, ...(send ? { ground: ground.source, shift: ground.shift } : {}) };
            return pool.run<PageImage>(worker, request, [], true).catch((e: unknown) => {
                forgetSent(worker, key);
                throw e;
            });
        };
        return own.pager;
    }

    private uploadPage(app: App, built: Built, slot: number, image: PageImage): void {
        const [x, y] = built.table.origin(slot);
        const put = (handle: number, row: number, bytes: Uint8Array) =>
            updateTextureSubregion(app.wasmModule, handle, x, row, PAGE_SIDE, PAGE_SIDE, bytes);
        put(built.heights, y, image.heights);
        if (built.pageRanges) {
            this.writePageRange(app, built, slot, image.heightRange ?? pageHeightRange(built.source!));
        }
        put(built.paint, y, image.paint);
        if (built.pairedPaint) put(built.paint, y + built.table.atlasSize, image.paint2);
        else if (built.paint2) put(built.paint2, y, image.paint2);
        // A CPU upload can finish before the camera sees that any pages were pending.
        app.pipeline?.demand.request();
    }

    private writePageRange(app: App, built: Built, slot: number, range: readonly [number, number]): void {
        built.pageRanges?.write(slot, range, (x, width, bytes) =>
            updateTextureSubregion(app.wasmModule, built.heights, x, built.table.atlasSize - 1, width, 1, bytes));
    }

    /** Puts a node entity on each node drawn (reusing the ones it had), and takes the rest away. */
    private place(app: App, drawRoot: Entity, built: Built, drawn: ReadonlyMap<string, TerrainNode>,
                  surfaces: ReadonlyMap<string, number>, offset?: { x: number; z: number }): void {
        const world = app.world;
        const table = built.table;
        let changed = false;
        const anchorX = offset?.x ?? 0, anchorZ = offset?.z ?? 0;
        let parent = drawRoot;
        let anchor = built.nodeAnchor;
        if (anchorX !== 0 || anchorZ !== 0 || anchor) {
            // Put the large translation on a common parent. Each patch keeps
            // its small local offset until the renderer rebases the hierarchy.
            if (!anchor || !world.valid(anchor.entity)) {
                const entity = world.spawn('TerrainNodeAnchor');
                world.insert(entity, RuntimeOnly);
                world.insert(entity, Transform, { position: { x: anchorX, y: 0, z: anchorZ } });
                world.setParent(entity, drawRoot);
                for (const node of [...built.nodes.values(), ...built.spare]) {
                    if (world.valid(node)) world.setParent(node, entity);
                }
                anchor = built.nodeAnchor = { entity, x: anchorX, z: anchorZ };
            } else if (anchor.x !== anchorX || anchor.z !== anchorZ) {
                world.update(anchor.entity, Transform, transform => { transform.position = { x: anchorX, y: 0, z: anchorZ }; });
                anchor.x = anchorX;
                anchor.z = anchorZ;
                built.placement = undefined;
                changed = true;
            }
            parent = anchor.entity;
        }
        const padding = drawn.size ? layerDisplacementPadding(built.instance) : 0;
        const placement = this.placementTracker_.capture(app, drawn, table, parent, built.mesh, built.instance, padding, surfaces);
        const updates = this.placementTracker_.updates(app, built.nodes, drawn, built.placement, placement);
        if (!updates) {
            built.placement = placement;
            return;
        }

        // A new cut can keep most of its patches. Trust the last encoded values only
        // when the mutation journal also rules out external edits to that entity.
        const previous = built.placement;
        const retained = updates === drawn && previous && placement && previous.mesh === placement.mesh
            && previous.material === placement.material && previous.drawRoot === placement.drawRoot
            ? this.placementTracker_.changedEntities(app, previous, placement) : null;
        const placed = placement ? (built.placedPatches ??= new Map()) : undefined;
        // A failed placement can leave a mixture of old and new nodes. Retry the full cut.
        built.placement = undefined;
        if (updates === drawn) for (const [key, e] of built.nodes) {
            if (drawn.has(key)) continue;
            built.nodes.delete(key);
            built.placedPatches?.delete(key);
            if (!world.valid(e)) continue;
            const mr = world.tryGet(e, MeshRenderer);
            if (mr?.enabled) {
                world.insert(e, MeshRenderer, { ...mr, enabled: false });
                changed = true;
            }
            built.spare.push(e);
        }
        // Native can copy a row into a reusable buffer without building a new Transform.
        // On Wasm the ordinary read already uses the heap, and a second read on writes costs more.
        const pose: Partial<TransformData> | undefined = app.wasmModule ? undefined : {};
        const morphEdges = built.pageJoins?.edgesFor(drawn);
        const displacement = padding > 0 ? terrainDisplacementData(drawn, morphEdges) : undefined;
        for (const [key, n] of updates) {
            // Draw already marked this page in use before it made any pages.
            const page = table.get(key)!;
            let e = built.nodes.get(key);
            if (e === undefined || !world.valid(e)) {
                e = built.spare.pop();
                if (e === undefined || !world.valid(e)) {
                    e = world.spawn('TerrainNode');
                    world.insert(e, RuntimeOnly);
                    world.insert(e, Transform, {});
                    world.setParent(e, parent);
                }
                built.nodes.set(key, e);
            }
            const [ox, oy] = table.origin(page.slot);
            // The tint names the page and the level (see the Terrain shader's hook), and the baked surface's page (2 + its slot; 1 none): every
            // channel above zero, as the hook divides by it.
            const surface = surfaces.get(key) ?? -1;
            const slot = Math.floor(surface);
            const r = (ox + 0.5) / table.atlasSize;
            const g = (oy + 0.5) / table.atlasSize;
            // Preserve the rounded level and edge codes. The remaining fraction holds the surface fade.
            const joins = displacement?.get(key);
            const edges = joins?.edges ?? morphEdges?.get(key) ?? terrainMorphEdges(n, drawn);
            const b = (n.level + 1 + (edges + surface - slot) / TERRAIN_EDGE_ENCODING) / TERRAIN_LEVEL_ENCODING;
            // The rounded surface slot is unchanged. Its fraction holds four two-bit displacement corner levels.
            const a = (2 + slot) + (joins?.corners ?? 0) / TERRAIN_CORNER_ENCODING;
            // Compare in the registry's float32 precision, including fractional heights and cell sizes.
            const joined = built.pageJoins?.bounds.get(key);
            const min = joined?.[0] ?? page.min, max = joined?.[1] ?? page.max;
            const x = Math.fround(n.x0 - anchorX), y = Math.fround(min - padding), z = Math.fround(n.z0 - anchorZ);
            const size = Math.fround(n.size), height = Math.fround(Math.max(max - min + padding * 2, 1e-3));
            const last = retained && placed?.get(key);
            if (last && last.entity === e && last.x === x && last.y === y && last.z === z
                && last.size === size && last.height === height && last.r === r && last.g === g
                && last.b === b && last.a === a && !retained.has(e)) continue;
            if (pose) readProjection(world, e, Transform, pose);
            const t = pose ? pose as TransformData : world.get(e, Transform);
            if (t.position.x !== x || t.position.y !== y || t.position.z !== z
                || t.scale.x !== size || t.scale.y !== height || t.scale.z !== size) {
                world.insert(e, Transform, {
                    ...(pose ? world.get(e, Transform) : t),
                    position: { x, y, z },
                    scale: { x: size, y: height, z: size },
                });
                changed = true;
            }
            if (syncPageMesh(world, e, built.mesh, built.instance, r, g, b, a)) changed = true;
            placed?.set(key, { entity: e, x, y, z, size, height, r, g, b, a });
        }
        built.placement = placement;
        // Reusing a node changes its drawn contents without adding an entity or component.
        if (changed) app.pipeline?.demand.request();
    }

    private releasePreviousDraw(app: App, built: Built): void {
        const previous = built.previousDraw;
        built.previousDraw = undefined;
        built.surfaceHandoffStarted = undefined;
        if (previous) this.destroy(app, previous);
    }

    private destroy(app: App, built: Built): void {
        this.releasePreviousDraw(app, built);
        built.epoch++;
        built.cancel?.();
        built.cancel = null;
        bakesOf(app).clear(built);
        if (built.drawRoot !== undefined && app.world.valid(built.drawRoot)) dropWorldTranslation(app.world, built.drawRoot);
        else {
            // The replacement owns the shared root and its spline meshes.
            if (built.nodeAnchor && app.world.valid(built.nodeAnchor.entity)) app.world.despawn(built.nodeAnchor.entity);
            else for (const node of [...built.nodes.values(), ...built.spare]) if (app.world.valid(node)) app.world.despawn(node);
        }
        built.drawRoot = undefined;
        built.nodeAnchor = undefined;
        built.placement = undefined;
        built.placedPatches = undefined;
        built.nodes.clear();
        built.spare.length = 0;
        built.wanted.clear();
        built.pageWork = undefined;
        built.pageReplies?.clear();
        if (built.pageDraws?.size || built.pageBakeProbe) dropPageDraws(built);
        releasePageAtlases([built.heights, built.paint, built.paint2], built.targets);
        built.heights = built.paint = built.paint2 = 0;
        built.targets = [];
        built.pageBaker?.release();
        built.pageBaker = undefined;
        built.pageBakeProbe = undefined;
        built.pageBakeReady = undefined;
        built.pageDraws = undefined;
        built.pageMaker = undefined;
        built.pageRanges = undefined;
        built.sharedHeightRange = undefined;
        built.pageJoins = undefined;
        releaseLayerArrays(built.arrays);
        built.layerTiles = undefined;
        built.layerRepeats = undefined;
        built.arrays = [];
        built.packed = '';
        built.layerSources = undefined;
        if (built.baked) bakesOf(app).clear(built.baked);
        this.clearSurfaceReplacement(app, built);
        built.baked?.release();
        built.baked = null;
        built.surfacePlan = undefined;
        built.surfaceOn = false;
        built.washed = built.mappedOcclusion = built.separateAreaMaps = false;
        if (built.instance) Material.release(built.instance);
        built.instance = 0;
        if (built.mesh && app.hasResource(Assets)) app.getResource(Assets).releaseBuiltMesh(built.mesh);
        built.mesh = 0;
        built.source = null;
    }

    private watchTileImages(app: App): void {
        if (this.watchingTiles_) return;
        const assets = app.getResource(Assets), terrains = app.getResource(TerrainsRes);
        this.watchingTiles_ = assets.onSourceChanged(path => {
            const matches = (ref: string) => assets.sourceIdentity(ref) === path;
            for (const [entity, built] of terrains.built_) {
                const { source, data } = built;
                if (source instanceof ModifiedSource && source.base instanceof TiledSource) {
                    source.base.refreshTileImages(matches);
                    if (matches(data.tiles) || built.tileRefresh?.inputs?.has(path)) {
                        void this.refreshTileDocument(app, entity, built, source, source.base);
                    }
                } else if (data.extent === TerrainExtent.Area && data.tiles &&
                    (matches(data.tiles) || built.tileOverviewRefs?.some(matches))) {
                    // The next terrain update restarts this build. An older read may still complete before then.
                    built.epoch++;
                    built.signature = '';
                }
            }
        });
    }

    private async refreshTileDocument(app: App, entity: Entity, built: Built, source: ModifiedSource, previous: TiledSource): Promise<void> {
        const terrains = app.getResource(TerrainsRes);
        const assets = app.getResource(Assets);
        const pending: NonNullable<Built['tileRefresh']> = {};
        built.tileRefresh = pending;
        const current = () => built.tileRefresh === pending && built.source === source && app.world.valid(entity) && !previous.hasLocalEdits;
        try {
            if (!current()) return;
            const doc = await readTileDocument(app, built.data.tiles);
            if (!current() || terrainTileDocumentKey(doc) === terrainTileDocumentKey(previous.doc)) return;
            pending.inputs = new Set([...terrainTileImageRefs(doc)].map(ref => assets.sourceIdentity(ref)));
            const next = await tiledSourceOf(app, built.data, doc);
            next.budget = previous.budget;
            await next.warmResidentTiles(previous, current);
            if (!current()) return;

            next.paintLayout = previous.paintLayout;
            const cell = Math.max(built.data.cellSize, 1e-3);
            const modified = new ModifiedSource(next, () => terrains.modifiers_.values(), source.origin, cell);
            // Retain published collision until its replacement is ready, unless the new layout removes ground.
            if (!coversTerrainTiles(previous.doc, doc)) {
                chunksOf(app).remove(collisionLayerOf(entity));
            }
            built.source = modified;
            built.surface = terrainSurfaceOf(modified, cell);
            const [x0, z0, x1, z1] = next.bounds, { x, z } = modified.origin;
            terrains.remake_([x0 + x, z0 + z, x1 + x, z1 + z], entity);
        } catch (error) {
            if (current()) log.warn('terrain', `Could not refresh ${built.data.tiles}`, error);
        } finally {
            if (built.tileRefresh === pending) built.tileRefresh = undefined;
        }
    }

    /** Pause the published ground while retaining resident pages and editable source data. */
    private syncActivity(app: App, terrains: Terrains): void {
        const world = app.world;
        for (const [entity, built] of terrains.built_) {
            const active = world.isEntityActive(entity);
            if (active === built.active) continue;
            built.active = active;
            terrains.revision_++;
            if (built.drawRoot !== undefined) world.setEntitySelfActive(built.drawRoot, active);
            if (active) continue;
            this.dropCollision(app, entity);
            this.splineMeshes.dropCollision(app, entity);
            const bakes = bakesOf(app);
            bakes.clear(built);
            if (built.baked) bakes.clear(built.baked);
            if (built.surfaceReplacement) bakes.clear(built.surfaceReplacement.cache);
            if (built.previousDraw) {
                bakes.clear(built.previousDraw);
                if (built.previousDraw.baked) bakes.clear(built.previousDraw.baked);
                if (built.previousDraw.surfaceReplacement) bakes.clear(built.previousDraw.surfaceReplacement.cache);
            }
        }
    }

    private dropCollision(app: App, entity: Entity): void {
        const id = collisionLayerOf(entity);
        if (app.hasResource(ProceduralChunksRes)) app.getResource(ProceduralChunksRes).remove(id);
        if (app.hasResource(CollisionGeometryRes)) app.getResource(CollisionGeometryRes).settle(id);
    }

    /** Releases the nodes of a terrain whose entity is gone. */
    private sweep(app: App, terrains: Terrains): void {
        for (const entity of terrains.built_.keys()) {
            if (app.world.valid(entity) && app.world.has(entity, Terrain) && app.world.has(entity, Transform)) continue;
            this.dropTerrain(app, terrains, entity);
        }
    }

    private dropTerrain(app: App, terrains: Terrains, entity: Entity): void {
        const built = terrains.built_.get(entity);
        if (!built) return;
        terrains.built_.delete(entity);
        this.dropCollision(app, entity);
        this.splineMeshes.drop(app, entity);
        this.destroy(app, built);
        terrains.revision_++;
    }
}

export const terrainPlugin: Plugin = /* @__PURE__ */ new TerrainPlugin();
