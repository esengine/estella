// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    waterPlugin.ts
 * @brief   Bodies of water, the zone they are baked into, the one surface drawn from it, and the surface they answer questions about.
 *
 * @details A `WaterBody` says what water is where: an ocean, a lake inside an outline, a river along a Spline, each with the height its waves
 *          stand to and how far in from its shore they calm. It is not drawn on its own: the bodies are inputs to a zone (zone.ts), which bakes
 *          them over its region into one field (the surface's height, the shore, the waves' height, the current) where rivers run into lakes and
 *          lakes into the sea with no seam. One mesh of rings following the camera reads the field and is every body's surface; the zone's
 *          `WaterZone` component (or, without one, a zone over every lake and river with its defaults) says where, how fine, the waves every
 *          body shares and the material.
 *
 *          The waves are the ones the Water shader draws: `waves.ts` is the same formula, and {@link Waters.sample} answers from the same field, so
 *          a floating object, a camera under the surface and a splash all read the surface that is on the screen.
 */
import { EditorView } from '../camera/EditorView';
import { renderViewpoint } from '../camera/RenderViewpoint';
import { oceanDetailCentre } from './oceanDetailCentre';
import type { WaterQueryData } from './waterQuery';
import { riverBedModifiers } from './riverBed';
import { BLEND_ADDITIVE, BLEND_ALPHA, BLEND_MAX, BLEND_MIN, ChannelFalloff, FALLOFF_ANGLE, FALLOFF_WIDTH, islandModifier, lakeChannelModifier, lakeFloorModifier, type ChannelSettings, type OutlineSpace } from './landShape';
import { InterpType, sampleKeyframes, type Curve } from '../math/keyframes';
import { Footprint } from './footprint';
import type { TerrainModifier } from '../terrain/source';
import type { App, Plugin } from '../app/app';
import { defineSystem, Schedule } from '../ecs/system';
import { defineResource, Time } from '../ecs/resource';
import type { World } from '../ecs/world';
import {
    defineComponent, Camera, MeshRenderer, RuntimeOnly, Transform,
    type ComponentDef, type MeshRendererData, type TransformData,
} from '../ecs/component';
import { Assets } from '../asset/AssetPlugin';
import type { Assets as AssetStore } from '../asset/Assets';
import type { MaterialShaderSource } from '../asset/loaders/MaterialShaderAssetLoader';
import { Material, clearMaterialUniforms, materialDeclaresUniform, MATERIAL_FORMAT_VERSION } from '../render/material';
import { holdShaderWarmup, pendingShaders } from '../render/shaderWarmup';
import { RenderTexture } from '../render/renderTexture';
import { renderOrigin } from '../render/renderOrigin';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { deviceGeneration, Renderer } from '../render/renderer';
import { createTextureFromPixels } from '../runtime/runtimeAssets';
import { getResourceManager, provideTextureContent, withdrawTextureContent } from '../wasm/resourceManager';
import { TextureContent } from '../wasm';
import { isGroundLoadingIn, TerrainsRes } from '../terrain/terrainPlugin';
import { PlanetRegistryRes } from '../terrain/planetQuery';
import { setWaterQuery } from '../physics3d/waterAt';
import { BlendMode } from '../render/blend';
import { log } from '../util/logger';
import { bakesOf, elsewhere, finish, type WorkJob } from '../runtime/bakes';
import { createJobPool, type JobPool } from '../runtime/jobs';
import { placedSpace, placementOf, type Placement } from './zonePlacement';
import { waterBodyBounds } from './zoneField';
import { zoneBakeJob, zoneBakeTransfer } from './zoneBake';
import { ZONE_BAKE_WORKER_SOURCE } from './zoneBakeWorkerBundle.generated';
import type { Entity } from '../types';
import { breakingCrest, chopSlope, surfHeight, surfPhase, waveChopAt, waveHeight, waveRestOf, waveSlope, waterGravity, WAVE_SET_SIZE, type WaveParams } from './waves';
import { oceanReach } from './waterMesh';
import { WAVE_FIELD_COLUMNS, WaveField, waveFieldExtent, waveFieldPlan, type WaveletInput } from './waveField';
import { FoamGrid, FOAM_HALF_LIFE } from './foamGrid';
import { WaveletGrid, waveletPlan, waveletSettleSteps, waveletSurface, waveletZonePlan, type WaveletInputState, type WaveletPacked, type WaveletReadback } from './waveletGrid';

/** Steps a frame the zone's wavelet grid takes while it settles (waveletSettleSteps: about 1500 for the default waves, four seconds). */
const SETTLE_STEPS_A_FRAME = 6;
/** Once the live wavelet grid has settled, it is stepped one frame in this many (it holds an envelope that changes only as the eye moves). */
const LIVE_IDLE_EVERY = 4;
import { waterTileLayout, waterCoverage, waterViewPlanes, selectWaterTiles, buildWaterTiles, buildWaterApron, waterMaterialMeshes, waterTileIsDistant, type TileLayout, type WaterRect } from './waterTiles';
import { worldUnitScale, worldUnitsPerMeter } from '../ecs/worldUnits';
import { engineApi, type EngineApi } from '../ecs/bridge/engineApi';
import { UICameraInfo } from '../ui/core/ui-camera-info';
import { installWaterfalls, Waterfall } from './waterfall';
import { type Point2 } from './shore';
import { Spline, type SplineData } from '../spline/splinePlugin';
import { SplineCurve } from '../spline/curve';
import { GpuRipples, MAX_RIPPLE_DROPS, RippleAtlas, type AtlasGrid, type RippleCurrent } from './rippleGpu';
import {
    DEFAULT_WAVE_CHOP, WaterField, WaterZone, currentShare, inExclusion, insideBody,
    type FieldSample, type WaterFieldParts, type RiverStation, type ZoneBodyCommon, type ZoneExclusion, type WaterZoneData, type ZoneBody, type ZoneGrid, type ZoneGround,
    type ZonePixels, type ZoneRanges,
} from './zone';
import { Quality } from '../render/qualityRuntime';
import { invertMatrix4 } from '../math/mat4';
import { DEFAULT_PRECIPITATION_RING, PRECIPITATION_CELL_METRES, PRECIPITATION_LAYERS, currentPrecipitation, precipitationDensity } from '../render/precipitation';
import { MOST_WATER_CAUSTIC_LAYERS, MOST_WATER_REFLECTION_STEPS } from '../render/qualitySettings/water';
import { splitOpticalRect, WaterOpticalField, type OpticalField, type CausticBodies } from './opticalField';
import { causticPatternFrame, DEFAULT_CAUSTIC_STRENGTH, MAX_CAUSTIC_STRENGTH, WATER_CAUSTICS } from '../render/waterCaustics';
import { waterReflectionGrowth } from './waterShader';
import { setWaterTextureProjection } from '../render/waterTiling';
import { buildSprayDrops, SPRAY_DROP_METRES, SPRAY_LIFE, SPRAY_MIST_METRES, SPRAY_PER_PLACE, SPRAY_SHUTTER, SPRAY_SIDE, SPRAY_STEP_METRES, WATER_SPRAY_SHADER } from './spray';
import { currentWeather, currentWeatherDrive, WeatherDrive } from '../postprocess/weather';
import { defaultQualityProfile, type QualityProfile } from '../render/quality';
import { isMiniGame } from '../platform';

/**
 * What a body of water is. A river follows the `Spline` on its own entity; an island is land, raised out of the water inside its outline; an
 * exclusion is a box kept out of the water, as dry inside as above it; a custom body is the shape of a mesh seen from above, its water at the
 * mesh's top.
 */
// Each kind's value as a plain constant, which the WaterBody definition names: a bundler drops a definition no one uses only when nothing in
// it could have an effect, and reading an object's property could (a getter), so one `WaterForm.Lake` in it kept the whole definition, all
// its tooltips, in every package with no water (check-lean-bundle).
const OCEAN = 0, LAKE = 1, RIVER = 2, ISLAND = 3, EXCLUSION = 4, CUSTOM = 5;
export const WaterForm = { Ocean: OCEAN, Lake: LAKE, River: RIVER, Island: ISLAND, Exclusion: EXCLUSION, Custom: CUSTOM } as const;

/**
 * How strongly the floor past the measured caustic window takes the procedural threads, from the waves' steepness (height over length): measured
 * against the baked field, whose contrast (the standard deviation of its flux) is 0.068 under ripples alone and 0.134 at a steepness of 0.033.
 */
export function farCausticContrast(steepness: number): number {
    return Math.min(4, 1.24 + 36 * Math.max(steepness, 0));
}

/** The fields of the `WaterBody` component. @experimental */
export interface WaterBodyData {
    /** {@link WaterForm}. */
    form: number;
    /** What the game calls the body, the same in every session (an entity's number is not): what a query names the water by. */
    bodyId: string;
    /** A lake's extent along x and z, centred on its entity, when it has no outline of its own. An ocean has none: it goes on past the zone. */
    sizeX: number;
    sizeZ: number;
    /** An exclusion's height, centred on its entity: water whose surface lies within it is kept out of its outline. */
    sizeY: number;
    /** A custom body's shape: the mesh whose triangles, seen from above, are its water, which stands at the mesh's top. Only a shape: nothing draws it. */
    shapeMesh: number;
    /** A lake's outline: three points or more round it on its own xz plane (x, y is x, z). Empty is the rectangle of `sizeX` by `sizeZ`. */
    boundary: Point2[];
    /** How far in from the shore, and how deep, the waves take to come to full height; 0 leaves them whole to the edge. */
    shoreWidth: number;
    /** A river's current, in world units a second where the river is as wide as its widest; a narrower reach runs faster. */
    flowSpeed: number;
    /** The height of the tallest wave, in world units. Their length, speed and heading are the zone's, which every body shares. */
    waveHeight: number;
    /** How deep a river cuts its bed into the terrain under its surface at its middle, or a lake its floor under its outline; 0 leaves the ground as it is. */
    bedDepth: number;
    /** Surface material and optional river junction instances on the shared tile geometry. */
    waterMaterial: number;
    riverToLakeMaterial: number;
    riverToOceanMaterial: number;
    /** Post-process material for the submerged portion of the lens. */
    underwaterMaterial: number;
    /** {@link SurfaceLook}: whether the body's water is the zone material's colour or its own `waterColor`, blended into its neighbours where they meet. */
    surfaceLook: number;
    waterColor: { r: number; g: number; b: number; a: number };
    /** {@link UnderwaterLook}: whether seeing from under this body takes the zone material's look or its own, below. */
    underwaterLook: number;
    /** Its own look from under it: the colour the water gives back, what it takes out of the light colour by colour, how thick it is, and the web of sunlight on what is under it. */
    underwaterColor: { r: number; g: number; b: number; a: number };
    underwaterAbsorption: { r: number; g: number; b: number; a: number };
    underwaterDensity: number;
    underwaterCaustics: number;
    /** Whether the body changes the terrain at all: a lake's floor, a river's bed, an island. */
    affectsTerrain: boolean;
    /** {@link ChannelShape}: the built-in cut, or the Curve Channel below (an elevation curve over a ramp, laid as its blend says). */
    channelShape: number;
    elevationCurve: Curve;
    channelEdgeOffset: number;
    curveRampWidth: number;
    terrainBlend: number;
    falloffWidth: number;
    terrainZOffset: number;
    terraceAlpha: number;
    terraceSpacing: number;
    terraceSmoothness: number;
    /** {@link ChannelFalloff}: the bank given back over Falloff Width, or run out at Falloff Angle until it meets the ground. */
    falloffMode: number;
    falloffAngle: number;
    falloffEdgeOffset: number;
    blurRadius: number;
    curlAmount1: number;
    curlTiling1: number;
    curlAmount2: number;
    curlTiling2: number;
    innerSmoothDistance: number;
    outerSmoothDistance: number;
    terraceMaskLength: number;
    terraceMaskStartOffset: number;
    /** The depth under which the waves calm, shallower water calming them more; 0 calms them by no depth at all. */
    waveAttenuationDepth: number;
    /** Where this body's water overlaps another's, the higher priority gives the colour; equal ones blend. */
    overlapPriority: number;
    /** How far the water reaches past the outline, in world units. */
    shapeDilation: number;
    /** Whether the camera under this body's water sees the underwater look, its priority over another body's it is also under, how far round the body it blends in, and how much of it there is. */
    underwaterEnabled: boolean;
    underwaterPriority: number;
    underwaterBlendRadius: number;
    underwaterBlendWeight: number;
    /** An exclusion volume: whether it keeps out every body whose water overlaps it, or only those in `excludeBodies`. */
    excludeAllOverlapping: boolean;
    excludeBodies: number[];
}

/** How a lake or a river cuts the terrain: its built-in profile, or the Curve Channel its Terrain settings describe. */
const SHAPE_BUILT_IN = 0, SHAPE_CURVE = 1;
export const ChannelShape = { BuiltIn: SHAPE_BUILT_IN, Curve: SHAPE_CURVE } as const;

/** The elevation curve a Curve Channel starts with: an S from the curve's start (0) to the full depth (1). */
// The interpolation is written out, not read off InterpType: a read of another chunk's object is a statement a bundler must keep, and it
// would keep this component's whole definition in a package that has no water (check-lean-bundle).
const EASE_IN_OUT: InterpType = 'easeInOut';
const S_CURVE: Curve = { keys: [
    { time: 0, value: 0, inTangent: 0, outTangent: 0, interpolation: EASE_IN_OUT },
    { time: 1, value: 1, inTangent: 0, outTangent: 0, interpolation: EASE_IN_OUT },
] };

/** Where a body's surface colour comes from: the zone's water material, or the body's own Water Color. */
const SURFACE_ZONE = 0, SURFACE_OWN = 1;
export const SurfaceLook = { Zone: SURFACE_ZONE, Own: SURFACE_OWN } as const;

/** Where a body's underwater look comes from: the zone's water material, as the surface is drawn, or the body's own settings. */
const UNDER_ZONE = 0, UNDER_OWN = 1;
export const UnderwaterLook = { Zone: UNDER_ZONE, Own: UNDER_OWN } as const;

/**
 * A body of water. Presence is the opt-in; it is drawn as part of its zone's surface.
 *
 * @experimental
 */
export const WaterBody: ComponentDef<WaterBodyData> = /* @__PURE__ */ defineComponent<WaterBodyData>('WaterBody', {
    // Lengths at the engine's reference of 100 units a metre (ecs/worldUnits.ts): a 100 m lake with 30 cm waves in any project.
    // In the order the Details panel shows them: what the body is, its waves, its colour, what it is drawn with, how it looks from
    // under it, and what it does to the terrain. A group's place is its first field's, so this order is the panel's.
    form: LAKE, bodyId: '', sizeX: 10000, sizeZ: 10000, sizeY: 10000, shapeMesh: 0, boundary: [] as Point2[], shoreWidth: 300, bedDepth: 0, shapeDilation: 0,
    excludeAllOverlapping: true, excludeBodies: [] as number[],
    waveHeight: 30, waveAttenuationDepth: 300, flowSpeed: 200,
    surfaceLook: SURFACE_ZONE, waterColor: { r: 0.10, g: 0.42, b: 0.46, a: 1 }, overlapPriority: 0,
    waterMaterial: 0, underwaterMaterial: 0, riverToLakeMaterial: 0, riverToOceanMaterial: 0,
    underwaterEnabled: true, underwaterLook: UNDER_ZONE, underwaterColor: { r: 0.03, g: 0.2, b: 0.28, a: 1 }, underwaterAbsorption: { r: 0.45, g: 0.09, b: 0.05, a: 1 },
    underwaterDensity: 0.6, underwaterCaustics: DEFAULT_CAUSTIC_STRENGTH, underwaterPriority: 0, underwaterBlendRadius: 0, underwaterBlendWeight: 1,
    affectsTerrain: true, channelShape: SHAPE_BUILT_IN, elevationCurve: S_CURVE, channelEdgeOffset: 0, curveRampWidth: 1500,
    terrainBlend: BLEND_ALPHA, falloffWidth: 300, terrainZOffset: 0, terraceAlpha: 0, terraceSpacing: 100, terraceSmoothness: 0,
    falloffMode: FALLOFF_WIDTH, falloffAngle: 45, falloffEdgeOffset: 0, blurRadius: 0, curlAmount1: 0, curlTiling1: 2000, curlAmount2: 0,
    curlTiling2: 500, innerSmoothDistance: 0, outerSmoothDistance: 0, terraceMaskLength: 0, terraceMaskStartOffset: 0,
}, {
    worldUnitFields: ['sizeX', 'sizeZ', 'sizeY', 'shoreWidth', 'flowSpeed', 'waveHeight', 'bedDepth', 'channelEdgeOffset', 'curveRampWidth', 'falloffWidth', 'terrainZOffset', 'terraceSpacing', 'falloffEdgeOffset', 'blurRadius', 'curlAmount1', 'curlTiling1', 'curlAmount2', 'curlTiling2', 'innerSmoothDistance', 'outerSmoothDistance', 'terraceMaskLength', 'terraceMaskStartOffset', 'waveAttenuationDepth', 'shapeDilation', 'underwaterBlendRadius'],
    assetFields: [{ field: 'waterMaterial', type: 'material' }, { field: 'underwaterMaterial', type: 'material' },
        { field: 'riverToLakeMaterial', type: 'material' }, { field: 'riverToOceanMaterial', type: 'material' }, { field: 'shapeMesh', type: 'mesh' }],
    entityFields: ['excludeBodies'],
    fields: {
        form: { enum: [{ label: 'Ocean', value: OCEAN }, { label: 'Lake', value: LAKE }, { label: 'River', value: RIVER }, { label: 'Island', value: ISLAND }, { label: 'Exclusion Volume', value: EXCLUSION }, { label: 'Custom', value: CUSTOM }], category: 'Shape', tooltip: 'An ocean is without edge: everywhere at its height where the ground is lower; a lake is a rectangle or an outline of its own; a river follows the Spline on the same entity; an island raises the terrain inside its rectangle or outline to its own height, out of the water round it; an exclusion volume keeps the water out of a box (a dry room under the sea, the hold of a boat): the surface is not drawn over it, and inside it nothing is under water; a custom body is the shape of its Shape Mesh seen from above (a fountain bowl, a pool of any outline), its water at the mesh’s top.' },
        bodyId: { category: 'Shape', tooltip: 'What the game calls this body, the same in every session: what a query names the water by. Empty is named by its entity.' },
        sizeX: { min: 1, category: 'Shape', tooltip: 'The size of a lake or an island along x.', shownWhen: { field: 'form', values: [LAKE, ISLAND, EXCLUSION] } },
        sizeZ: { min: 1, category: 'Shape', tooltip: 'The size of a lake or an island along z.', shownWhen: { field: 'form', values: [LAKE, ISLAND, EXCLUSION] } },
        shapeMesh: { category: 'Shape', tooltip: 'The mesh a custom body is the shape of: its triangles seen from above are the water, and the water stands at its top. Only a shape; nothing draws it.', shownWhen: { field: 'form', values: [CUSTOM] } },
        sizeY: { min: 0.01, category: 'Shape', tooltip: 'The height of the exclusion volume, centred on its entity. Water whose surface lies within it is kept out of its outline; a point inside it is not in water.', shownWhen: { field: 'form', values: [EXCLUSION] } },
        excludeAllOverlapping: { label: 'Exclude All Overlapping Water Bodies', category: 'Water', tooltip: 'Keeps every body whose water overlaps this volume out of it: none drawn inside it, and a point inside it is in no water, so a base or a tunnel under the sea is dry. Off, it keeps out only the bodies listed below.', shownWhen: { field: 'form', values: [EXCLUSION] } },
        excludeBodies: { label: 'Water Bodies to Exclude', category: 'Water', tooltip: 'The bodies this volume keeps out when it does not keep out all of them: inside it their water is not drawn and a point is in none of it, while any other body runs on through.', shownWhen: { field: 'excludeAllOverlapping', values: [0] } },
        boundary: { category: 'Shape', tooltip: 'The outline of a lake or an island: points round it on its own xz plane. Empty is the rectangle of its size.', shownWhen: { field: 'form', values: [LAKE, ISLAND, EXCLUSION] } },
        shoreWidth: { min: 0, category: 'Shape', shownWhen: { field: 'form', values: [OCEAN, LAKE, RIVER, ISLAND, CUSTOM] }, tooltip: 'How far in from the shore, and how deep, the waves take to come to full height. 0 leaves them whole to the edge. On an island, how far out past its outline its slope runs down to the ground.' },
        flowSpeed: { min: 0, max: 5000, category: 'Waves', tooltip: 'A river\'s current, in world units a second where it is as wide as its widest. A narrower reach runs faster.', shownWhen: { field: 'form', values: [RIVER] } },
        bedDepth: { min: 0, category: 'Shape', tooltip: 'How deep the water cuts into the terrain under its surface: a river its bed at its middle, its banks blending back into the ground; a lake its floor under its outline, sloping down from the shore. Only cuts; 0 leaves the ground as it is.', shownWhen: { field: 'form', values: [RIVER, LAKE] } },
        waterMaterial: { category: 'Rendering', tooltip: 'Material instance on the shared water surface. Empty inherits the zone water.', shownWhen: { field: 'form', values: [OCEAN, LAKE, RIVER, CUSTOM] } },
        underwaterMaterial: { label: 'Underwater Post Process Material', category: 'Rendering', tooltip: 'Post-process material for the submerged part of the lens. Empty uses the built-in underwater shader.', shownWhen: { field: 'form', values: [OCEAN, LAKE, RIVER, CUSTOM] } },
        riverToLakeMaterial: { label: 'River to Lake Material', category: 'Rendering', tooltip: 'Water material on the shared surface where this river meets a lake.', shownWhen: { field: 'form', values: [RIVER] } },
        riverToOceanMaterial: { label: 'River to Ocean Material', category: 'Rendering', tooltip: 'Water material on the shared surface where this river meets the open sea.', shownWhen: { field: 'form', values: [RIVER] } },
        surfaceLook: { enum: [{ label: 'Zone Material', value: SURFACE_ZONE }, { label: 'Own', value: SURFACE_OWN }], category: 'Look', tooltip: 'The colour of this body\u2019s water: the zone water material\u2019s, or its own Water Color. Where a body with its own colour meets another (a river running into a lake), the two colours run into each other across the junction.', shownWhen: { field: 'form', values: [OCEAN, LAKE, RIVER, CUSTOM] } },
        waterColor: { category: 'Look', tooltip: 'The colour of this body\u2019s shallow water. Deep water darkens it the way the zone material\u2019s deep colour darkens its shallow one.', shownWhen: { field: 'surfaceLook', values: [SURFACE_OWN] } },
        underwaterLook: { enum: [{ label: 'Zone Material', value: UNDER_ZONE }, { label: 'Own', value: UNDER_OWN }], category: 'Underwater', tooltip: 'What the world looks like from under this body: the look of the zone water material, as its surface is drawn, or the settings below, so a murky pond and a clear sea in one zone each look their own from inside.', shownWhen: { field: 'form', values: [OCEAN, LAKE, RIVER, CUSTOM] } },
        underwaterColor: { category: 'Underwater', tooltip: 'The colour the water gives back from under it, deepening with the depth of the camera.', shownWhen: { field: 'underwaterLook', values: [UNDER_OWN] } },
        underwaterAbsorption: { category: 'Underwater', tooltip: 'What the water takes out of the light, colour by colour, as it crosses it: red first in clear sea water.', shownWhen: { field: 'underwaterLook', values: [UNDER_OWN] } },
        underwaterDensity: { min: 0, max: 4, step: 0.01, unit: '/m', category: 'Underwater', tooltip: 'How thick the water is, per metre: how soon what is seen through it fades into its colour. 0.6 is clear coastal sea water: with the default absorption, ten metres of it keep about 7% of red, 58% of green and 74% of blue.', shownWhen: { field: 'underwaterLook', values: [UNDER_OWN] } },
        affectsTerrain: { category: 'Terrain', tooltip: 'Whether this body changes the terrain under and round it: a lake cutting its floor, a river its bed, an island raising its ground. Off, the terrain is left as it is and the water lies over it.', shownWhen: { field: 'form', values: [LAKE, RIVER, ISLAND] } },
        channelShape: { enum: [{ label: 'Built In', value: SHAPE_BUILT_IN }, { label: 'Curve Channel', value: SHAPE_CURVE }], category: 'Terrain', tooltip: 'How the bed is cut: the built-in profile (a lake\u2019s floor sloping in from its shore, a river\u2019s rounded trough), or the Curve Channel below: an elevation curve across a ramp from the shore, laid over the ground as its blend mode says, with terraces if asked.', shownWhen: { field: 'form', values: [LAKE, RIVER] } },
        elevationCurve: { curve: true, category: 'Terrain', tooltip: 'The bed\u2019s profile across the ramp: from the curve\u2019s start (0, at the shore plus the edge offset) to the end of the ramp (1), how much of the full depth it is cut to. Keep its end at 1 so the depth set on the body (or on a river\u2019s points) is the depth reached.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        channelEdgeOffset: { category: 'Terrain', tooltip: 'How far in from the shore the curve starts, in world units. Negative starts it out on the bank, which widens the cut past the water.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        curveRampWidth: { min: 0.01, category: 'Terrain', tooltip: 'How wide the curve ramps from its start to the full depth, in world units.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        terrainBlend: { enum: [{ label: 'Min', value: BLEND_MIN }, { label: 'Max', value: BLEND_MAX }, { label: 'Alpha Blend', value: BLEND_ALPHA }, { label: 'Additive', value: BLEND_ADDITIVE }], category: 'Terrain', tooltip: 'How the channel is laid over the terrain. Alpha Blend lays the profile either way, cutting ground that is higher and raising ground that is lower, so the water always has ground at its level: what most bodies want. Min only cuts (ground already lower stays): for a river running into a lake, so it does not raise the lake’s floor. Max only raises. Additive adds onto the ground the cut a flat ground at the water’s level would get, keeping the ground’s own detail and slope, but not placing the bed at exact heights.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        falloffWidth: { min: 0, category: 'Terrain', tooltip: 'Width falloff: past the flat edge, how far out the bank runs back into the terrain, in world units. Angle falloff: the farthest the bank runs out looking for the ground.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        falloffMode: { enum: [{ label: 'Width', value: FALLOFF_WIDTH }, { label: 'Angle', value: FALLOFF_ANGLE }], category: 'Terrain', tooltip: 'How the bank meets the ground round the water. Width gives it back over Falloff Width whether or not it met the ground. Angle runs it out at Falloff Angle until it meets the ground, cutting into a hill or building up from a hollow, Falloff Width the farthest it goes.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        falloffAngle: { min: 1, max: 89, unit: '°', category: 'Terrain', tooltip: 'Angle falloff: the slope of the bank, in degrees from level.', shownWhen: { field: 'falloffMode', values: [FALLOFF_ANGLE] } },
        falloffEdgeOffset: { min: 0, category: 'Terrain', tooltip: 'A flat edge round the water at its level before the falloff starts, in world units: a level bank along a river even where it cuts through a hill.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        terrainZOffset: { category: 'Terrain', tooltip: 'Raises (or, negative, lowers) the whole cut against the water\u2019s surface, in world units.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        terraceAlpha: { min: 0, max: 1, category: 'Terrain', tooltip: 'Terraces laid over the cut: 0 none, 1 fully stepped.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        terraceSpacing: { min: 0.01, category: 'Terrain', tooltip: 'The rise of each terrace, in world units.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        terraceSmoothness: { min: 0, max: 1, category: 'Terrain', tooltip: 'How round the terraces\u2019 edges are: 0 sheer steps, 0.5 rounded, 1 no steps at all.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        terraceMaskLength: { min: 0, category: 'Terrain', tooltip: 'Terraces only within this span of distance out from the water’s edge, in world units; 0 for terraces everywhere the body reaches.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        terraceMaskStartOffset: { min: 0, category: 'Terrain', tooltip: 'How far out from the water’s edge the terraces’ span starts, in world units.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        blurRadius: { min: 0, category: 'Terrain', tooltip: 'Averages the cut over this radius, in world units, softening its edges and corners all round. 0 for none: the outline’s distance is exact, so it needs no blur to hide steps.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        curlAmount1: { min: 0, category: 'Terrain', tooltip: 'Curl noise bending the cut’s outline, first octave: how far it moves the edge, in world units. 0 for none.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        curlTiling1: { min: 0.01, category: 'Terrain', tooltip: 'The size of the first octave’s swirls, in world units.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        curlAmount2: { min: 0, category: 'Terrain', tooltip: 'Curl noise, second octave: how far it moves the edge, in world units. 0 for none.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        curlTiling2: { min: 0.01, category: 'Terrain', tooltip: 'The size of the second octave’s swirls, in world units.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        innerSmoothDistance: { min: 0, category: 'Terrain', tooltip: 'Rounds the inner edge, where the bed leaves the bank, over this width in world units: an easier way in and out of the water.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        outerSmoothDistance: { min: 0, category: 'Terrain', tooltip: 'Rounds the outer edge, where the bank meets the ground, over this height in world units.', shownWhen: { field: 'channelShape', values: [SHAPE_CURVE] } },
        underwaterEnabled: { category: 'Underwater', tooltip: 'Whether the camera under this body\u2019s water sees it as under water at all. Off for water a game never goes under: no underwater look is worked out for it.', shownWhen: { field: 'form', values: [OCEAN, LAKE, RIVER, CUSTOM] } },
        underwaterPriority: { min: -8192, max: 8191, step: 1, category: 'Underwater', tooltip: 'Where the camera is under two bodies at once (a lake in a sea, a river running into it), the higher priority\u2019s underwater look is laid over the lower one\u2019s, by its Blend Weight. Equal ones are laid in no set order.', shownWhen: { field: 'underwaterEnabled', values: [1] } },
        underwaterBlendRadius: { min: 0, category: 'Underwater', tooltip: 'How far out past the body\u2019s outline its underwater look fades in, in world units: swimming from one body into another blends their looks across this.', shownWhen: { field: 'underwaterEnabled', values: [1] } },
        underwaterBlendWeight: { min: 0, max: 1, category: 'Underwater', tooltip: 'How much of this body\u2019s underwater look there is: 1 all of it, 0 none.', shownWhen: { field: 'underwaterEnabled', values: [1] } },
        underwaterCaustics: { min: 0, max: MAX_CAUSTIC_STRENGTH, category: 'Underwater', tooltip: 'How bright the web of sunlight through the waves is on what is under the water. 0 draws none.', shownWhen: { field: 'underwaterLook', values: [UNDER_OWN] } },
        waveAttenuationDepth: { min: 0, category: 'Waves', tooltip: 'How shallow the water must be for its waves to start calming, in world units: the shallower it is, the more they calm, flat at the water\u2019s edge. 0 calms them by no depth (the Shore Width still calms them toward the shore).', shownWhen: { field: 'form', values: [OCEAN, LAKE, RIVER, CUSTOM] } },
        overlapPriority: { min: -8192, max: 8191, step: 1, category: 'Look', tooltip: 'Where this body\u2019s water overlaps another\u2019s, the higher priority gives the water its colour, blending only across its own edge. Equal priorities blend their colours by how far inside each the water is, the way a river runs into its lake.', shownWhen: { field: 'form', values: [OCEAN, LAKE, RIVER, CUSTOM] } },
        shapeDilation: { min: 0, category: 'Shape', tooltip: 'How far the water reaches past its outline, in world units. The zone draws water from a field of texels: a body narrower than a few of them (a stream, a small pond) can come out thin or broken, and growing it holds it.', shownWhen: { field: 'form', values: [LAKE, RIVER, CUSTOM] } },
        waveHeight: { min: 0, max: 800, category: 'Waves', tooltip: 'The height of the tallest wave, in world units. Their length, speed and heading are the zone\'s.', shownWhen: { field: 'form', values: [OCEAN, LAKE, CUSTOM] } },
    },
});

/** What {@link Waters.sample} answers. */
export interface WaterSample {
    /** The entity of the body that holds the most of the water there, and what the game calls it (its `bodyId`). */
    entity: Entity;
    bodyId: string;
    /** How far the point is above the surface (negative under it), in world units. */
    depth: number;
    /** The surface's normal at the point, in world space. */
    normal: [number, number, number];
    /** How the water moves there, in world units a second (a river's current; still water is zero). */
    flow: [number, number, number];
    /** The world position of the surface above or below the point. */
    surface: [number, number, number];
    /** How loud the water sounds there, for what plays its sound: a river's audio intensity along its spline (its points' Audio Intensity), 1 for still water. */
    audioIntensity: number;
    /**
     * How deep the water is there: from its surface at rest down to the ground under it (a river's bed, a lake's floor), in world units. What wading, swimming
     * and a boat running aground are decided by. Open sea with no ground known under it, and sea past the zone, answer 1e6.
     */
    waterDepth: number;
    /** Whether the point is over water: always, for an answer that is not null. */
    inside: boolean;
}

/** A point on a shore break at the current simulation time, in project world units. @experimental */
export interface WaterBreakerSample {
    surface: [number, number, number];
    shoreward: [number, number];
    /** Signed distance to the rest shoreline, positive in water. */
    shore: number;
    /** Distance field that bends each crest around the shore, and its current phase (zero at the lip). */
    phaseDistance: number;
    phase: number;
    wavelength: number;
    celerity: number;
    /** Height from the incoming surf alone, excluding the rest level, wind waves and local ripples. */
    rise: number;
    /** Potential to throw a jet at this point, from zero to one. */
    strength: number;
}

/** What the quality level lets water spend: waves, ripple grid size, surface displacement, screen reflections and caustics. */
export interface WaterQuality {
    waves: number;
    rippleCells: number;
    displacement: boolean;
    mirror: boolean;
    caustics: boolean;
    reflectionSteps: number;
    causticLayers: number;
    causticFieldSize?: number;
    /** Metres from the eye past which whole tiles are drawn by the distant program (0: none are). */
    nearDistance: number;
    /** Reflection steps there, at most `reflectionSteps`. */
    farReflectionSteps: number;
    /** Whether the waves near the eye meet what stands in the water (waveletGrid.ts). */
    wavelets: boolean;
}

/** Everything on: a project with no quality policy, off a minigame. */
export const FULL_WATER: WaterQuality = {
    waves: WAVE_SET_SIZE, rippleCells: 256, displacement: true, mirror: true, caustics: true,
    reflectionSteps: MOST_WATER_REFLECTION_STEPS, causticLayers: MOST_WATER_CAUSTIC_LAYERS, causticFieldSize: 256,
    // The distant program leaves out only what is never drawn there, and every step is kept: the same water, for less.
    nearDistance: 128, farReflectionSteps: MOST_WATER_REFLECTION_STEPS, wavelets: true,
};

/**
 * What water is allowed: the active quality profile when the project has a quality policy running; else the low profile on a minigame, which has the least to spend and
 * gets the lite water (flat geometry, without tracing screen reflections or drawing caustics); else everything.
 */
export function waterQualityOf(profile: Readonly<QualityProfile> | null, miniGame: boolean): WaterQuality {
    const p = profile ?? (miniGame ? defaultQualityProfile('low') : null);
    if (!p) return FULL_WATER;
    return {
        waves: p.waterWaves, rippleCells: p.waterRippleCells, displacement: p.waterDisplacement, mirror: p.waterMirror, caustics: p.waterCaustics,
        reflectionSteps: p.waterReflectionSteps, causticLayers: p.waterCausticLayers, causticFieldSize: p.waterCausticFieldSize,
        nearDistance: p.waterNearDistance, farReflectionSteps: p.waterFarReflectionSteps, wavelets: p.waterWavelets,
    };
}

/** The zone a scene without a `WaterZone` is given: the component's defaults, over every lake and river. */
/** The zone's defaults in the project's units: asked each time, since a project says what a unit is before its scene loads. */
const zoneDefaults = (): WaterZoneData => ({ ...WaterZone._default });

/** Run-time access to the water: where its surface is at a point, for what floats on it or swims in it. */
export class Waters {
    /** @internal */ app_: App | null = null;
    /** What the quality level allows now; the plugin refreshes it each frame, and what is drawn and what is answered both follow it. */
    quality: WaterQuality = FULL_WATER;
    /** The baked water, and the zone it was baked by. @internal */
    field_: WaterField | null = null;
    /** @internal */ zone_: WaterZoneData = zoneDefaults();
    /** The places kept out of the water, as the scene says now. @internal */
    exclusions_: readonly ZoneExclusion[] = [];
    /** The zone entity's world height, for the far distance mesh of a zone with no ocean. @internal */
    zoneLevel_ = 0;
    /** @internal */ influences_ = new Map<number, { islands: number[]; exclusions: number[] }>();
    /** @internal The bodies the zone was last baked from, as it took them. */ bodies_: readonly ZoneBody[] = [];

    /**
     * The bodies whose outline a world point (x, z) is inside or within `reach` of, with how far inside it is (negative outside) and the
     * height of their surface there: an ocean has every point.
     */
    bodiesAt(x: number, z: number, reach: (entity: Entity) => number = () => 0): Array<{ entity: Entity; inside: number; level: number }> {
        const out: Array<{ entity: Entity; inside: number; level: number }> = [];
        for (const body of this.bodies_) {
            const at = insideBody(body, x, z);
            if (at && at.inside >= -Math.max(reach(body.key as Entity), 0)) out.push({ entity: body.key as Entity, ...at });
        }
        return out;
    }

    /** @internal Whether this body is kept out of the given world point. */
    isExcludedAt(x: number, y: number, z: number, body: number): boolean {
        return this.exclusions_.some(e => inExclusion(e, x, y, z, body));
    }
    /** @internal */ zoneEntity_: number | null = null;

    /**
     * The islands and exclusion volumes that act on a body of water (those whose ground overlaps it; an ocean, which goes on without edge,
     * has every one in its zone), and the zone it belongs to: the WaterZone entity, or null where it is drawn by the zone made for a scene
     * without one.
     */
    influencesOf(entity: Entity): { islands: Entity[]; exclusions: Entity[]; zone: Entity | null } {
        const got = this.influences_.get(entity as number);
        return { islands: (got?.islands ?? []) as Entity[], exclusions: (got?.exclusions ?? []) as Entity[], zone: this.zoneEntity_ as Entity | null };
    }
    /** The ripples the zone keeps, where it asks for them. @internal */
    ripples_: GpuRipples | null = null;
    /** The rain's rings round the eye, on a grid of their own fine enough to hold them, while it rains. @internal */
    rainRipples_: GpuRipples | null = null;
    /** The material instance the surface is drawn with, for what draws the same water (the underwater effect). @internal */
    instance_ = 0;
    /** @internal What a check turns on or off over the quality level's water (tools/render-host: a setting off at every level, tried). */
    qualityOverrides_: Partial<WaterQuality> = {};
    /** @internal The zone's settled wavelet grid as last read back: what stands in the water makes of the waves sample() reads. */
    waveletRead_: WaveletReadback | null = null;
    /** Water inspection: shaded, displaced wire, or rest-height wire. @experimental */
    meshView: 0 | 1 | 2 = 0;
    /** Tiles and triangles submitted for this water view. @experimental */
    meshStats = { tiles: 0, triangles: 0 };
    /** The finished wave field both views read. @internal */
    opticalField_: OpticalField | null = null;
    /** An optical bake is in flight, with no field to show yet. @internal */
    opticalFieldPending_ = false;
    /** Per-body optical overrides at receiver positions. @internal */
    causticBodies_: CausticBodies | null = null;
    /** Bumped when the published water changes, including when the last body goes away. @internal */
    revision_ = 0;
    /** Whether a bake is in hand: what is placed by the water waits for it. */
    baking = false;

    /** Publish a new water field to the systems that place things by the water. @internal */
    setField_(field: WaterField | null): void {
        if (this.field_ === field) return;
        this.field_ = field;
        this.revision_++;
    }

    /** The baked water as data a worker can answer `depthAt` and `shoreAt` from, or null where none is baked. */
    queryData(): WaterQueryData | null {
        return this.field_?.query().data ?? null;
    }

    /**
     * Whether there is no water to ask about: nothing is baked, so `depthAt` answers null everywhere. A world laid out with no water at
     * all is laid out the same here and on a worker, which "no data to hand over" alone does not say.
     */
    get empty(): boolean {
        return this.field_ === null;
    }

    /** How deep the water stands at rest over the world height `y` at (x, z): above zero under water, null where there is none. */
    depthAt(x: number, z: number, y: number): number | null {
        return this.field_?.query().depthAt(x, z, y) ?? null;
    }

    /**
     * The surface over or under `(x, y, z)`: how far above it the point is (negative under), the surface's normal, the current, and the point
     * on it straight above or below. Null where there is no water. The waves are read at the instant of the frame. Past the water bodies, a planet's
     * sea answers: its surface is the sphere at its sea level, its normal out of the planet.
     */
    sample(x: number, y: number, z: number): WaterSample | null {
        return this.sampleBodies(x, y, z) ?? this.samplePlanetSea(x, y, z);
    }

    /** The sea of the nearest planet at `(x, y, z)`, as a sample: still water on the sphere at its sea level, over the ground under it. */
    private samplePlanetSea(x: number, y: number, z: number): WaterSample | null {
        const app = this.app_;
        if (!app?.hasResource(PlanetRegistryRes)) return null;
        const sea = app.getResource(PlanetRegistryRes).seaAt(x, y, z);
        if (!sea) return null;
        return {
            entity: sea.entity, bodyId: '', depth: sea.depth, normal: sea.normal, flow: [0, 0, 0], surface: sea.surface,
            waterDepth: Number.isFinite(sea.waterDepth) ? sea.waterDepth : 1e6, audioIntensity: 1, inside: true,
        };
    }

    private sampleBodies(x: number, y: number, z: number): WaterSample | null {
        const field = this.field_;
        if (!field || !this.app_) return null;
        // Inside a place kept out of the water nothing is under it, though the sea's surface stands above.
        const s = field.sample(x, z);
        if (!s) return null;
        if (this.isExcludedAt(x, y, z, s.key)) return null;
        const time = this.app_.getResource(Time).elapsed;
        const params = this.waves(s.amp, s.exposure);
        const zone = this.zone_;
        // Surf is swell come in from open water: sheltered water has as little of it as it is sheltered.
        const surf = this.surfAt(s, time);
        // The lite water is flat: its waves are in the shading, so the height code reads is the rest plane's.
        // No ripples: they follow the camera, so differ by machine and a server has none. A look reads rippleAt instead.
        // The waves the surface is drawn with: one shorter than its finest mesh can hold is in the shading only, and holds nothing up.
        const cell = this.finestCell();
        // The chop moves the water sideways (waveChopAt): what is at (x, z) now rested a little way off, and its waves are read there.
        const [rx, rz] = this.quality.displacement ? waveRestOf(params, x, z, time, cell) : [x, z];
        let h = s.height + (this.quality.displacement ? waveHeight(params, rx, rz, time, cell) + surf : 0);
        let [sx, sz] = this.quality.displacement ? waveSlope(params, rx, rz, time, cell) : [0, 0];
        // What stands in the water makes of the waves, from the zone's settled grid (the water is drawn with it): a breakwater's shadow
        // holds a body still, a cliff lifts it. The same on every machine once the zone has settled; before, the summed waves alone.
        if (this.quality.displacement && this.quality.wavelets && this.waveletRead_) {
            const [more, mx, mz] = waveletSurface(this.waveletRead_, params, rx, rz, time, cell);
            h += more;
            sx += mx;
            sz += mz;
        }
        if (this.quality.displacement && (params.chop ?? 0) > 0) [sx, sz] = chopSlope([sx, sz], waveChopAt(params, rx, rz, time, cell));
        if (surf > 0 && this.quality.displacement) {
            const step = Math.max(zone.surfLength / 128, 1e-5);
            const localSurf = (px: number, pz: number): number => {
                const at = field.at(px, pz);
                return at ? this.surfAt(at, time) : surf;
            };
            sx += (localSurf(x + step, z) - localSurf(x - step, z)) / (2 * step);
            sz += (localSurf(x, z + step) - localSurf(x, z - step)) / (2 * step);
        }
        const len = Math.hypot(sx, 1, sz);
        return {
            entity: s.key as Entity, bodyId: this.bodyIdOf(s.key as Entity), depth: y - h, normal: [-sx / len, 1 / len, -sz / len], flow: [s.flowX, 0, s.flowZ], surface: [x, h, z],
            waterDepth: s.depth, audioIntensity: s.audio, inside: true,
        };
    }

    private surfAt(s: FieldSample, time: number): number {
        const z = this.zone_;
        return surfHeight(s.shore, z.surf * grown(s.exposure) * s.swell * s.exposure * s.still,
            z.surfLength, z.waveSpeed, time, s.surf, this.sounded(s.depth));
    }

    /** A depth as the Water shader reads it: the top of the zone's range is water with no ground under it, or deeper than the range. */
    private sounded(depth: number): number {
        const most = this.field_ ? this.field_.ranges().depth : 0;
        return depth < most * 0.99 ? depth : Infinity;
    }

    /** The animated shore break at (x,z), for water-driven spray and rolled foam. Null outside its wet surf band. @experimental */
    sampleBreaker(x: number, z: number): WaterBreakerSample | null {
        const field = this.field_, zone = this.zone_;
        if (!this.app_ || !field || !this.quality.displacement || zone.surf <= 0 || zone.surfLength <= 0) return null;
        const s = field.at(x, z);
        if (!s || s.shore <= 0 || s.shore >= 4 * zone.surfLength || s.still <= 0) return null;
        const height = zone.surf * grown(s.exposure) * s.swell * s.exposure * s.still;
        if (height <= 0) return null;
        const time = this.app_.getResource(Time).elapsed;
        const rise = this.surfAt(s, time);
        const params = this.waves(s.amp, s.exposure), cell = this.finestCell();
        const [rx, rz] = waveRestOf(params, x, z, time, cell);
        const y = s.height + waveHeight(params, rx, rz, time, cell) + rise;
        if (this.isExcludedAt(x, y, z, s.key)) return null;
        const step = Math.max(field.grid.sizeX / (field.grid.nx - 1), field.grid.sizeZ / (field.grid.nz - 1));
        const dx = ((field.at(x - step, z)?.surf ?? s.surf) - (field.at(x + step, z)?.surf ?? s.surf)) / (2 * step);
        const dz = ((field.at(x, z - step)?.surf ?? s.surf) - (field.at(x, z + step)?.surf ?? s.surf)) / (2 * step);
        const gradient = Math.hypot(dx, dz);
        if (gradient < 0.1) return null;
        const wavelength = zone.surfLength, phase = surfPhase(s.surf, wavelength, zone.waveSpeed, time);
        return { surface: [x, y, z], shoreward: [dx / gradient, dz / gradient], shore: s.shore, phaseDistance: s.surf, phase,
            wavelength, celerity: Math.sqrt(waterGravity() * wavelength / (2 * Math.PI)) * zone.waveSpeed, rise,
            strength: breakingCrest(s.shore, height, wavelength, phase) };
    }

    /**
     * Disturbs the water at the world point (x, y, z): a bump of `strength` world units (negative is a dip) over `radius`, which spreads as a ring and leaves foam.
     * Does nothing where there is no water or where the zone keeps no ripples.
     */
    disturb(x: number, y: number, z: number, radius: number, strength: number): boolean {
        void y;
        if (!this.ripples_ || !this.field_?.sample(x, z)) return false;
        this.ripples_.disturb(x, z, radius, strength);
        return true;
    }

    /**
     * The height the ripples add to the surface at the world point, where the zone keeps them; 0 elsewhere. It is read back from the GPU,
     * which steps them, and is a frame or two old: for what looks at them, not for physics (see {@link Waters.sample}).
     */
    rippleAt(x: number, _y: number, z: number): number {
        return this.ripples_?.heightAt(x, z) ?? 0;
    }

    /**
     * The body of water at (x, z) and its surface at rest, or null where there is none: which water a place belongs to, for what a game
     * keeps per body (a fishing spot, a level it raises) and a placement that keeps by the shore.
     */
    bodyAt(x: number, z: number): { entity: Entity; bodyId: string; form: number; level: number } | null {
        const s = this.field_?.sample(x, z);
        const world = this.app_?.world;
        if (!s || !world || s.key < 0) return null;
        const entity = s.key as Entity;
        const body = world.valid(entity) && world.has(entity, WaterBody) ? world.get(entity, WaterBody) as WaterBodyData : null;
        return { entity, bodyId: body?.bodyId || `entity:${entity}`, form: body?.form ?? WaterForm.Ocean, level: s.height };
    }

    /**
     * How far (x, z) is from the water's edge, across the ground: above zero on dry land (how far to the nearest water), below it on the
     * water (how far in from its shore). Past the zone's region it is the open sea's, deep in; null where no water is baked at all.
     */
    shoreAt(x: number, z: number): number | null {
        return this.field_?.query().shoreAt(x, z) ?? null;
    }

    private bodyIdOf(entity: Entity): string {
        const world = this.app_?.world;
        const body = world?.valid(entity) && world.has(entity, WaterBody) ? world.get(entity, WaterBody) as WaterBodyData : null;
        return body?.bodyId || `entity:${entity}`;
    }

    /** The world height of the surface above or below (x, z), or null where there is none. */
    heightAt(x: number, z: number): number | null {
        return this.sample(x, 0, z)?.surface[1] ?? null;
    }

    /** The waves as they stand where the zone says they are `amp` high: the zone's, at that height, raised by the weather as far as the water is open to it. */
    /**
     * The cell of the surface mesh's finest ring, where the waves are drawn as geometry in full (the shader's waveFade per vertex): the
     * same on every machine, whatever the camera, so what floats floats alike everywhere.
     */
    private finestCell(): number {
        // waterTileLayout's tile over its divisions, without the rest of the layout.
        const z = this.zone_;
        return z.tileSize > 0 ? z.tileSize / 2 ** Math.max(1, Math.min(6, Math.round(z.tessellationFactor ?? 3))) : Math.max(z.cellSize, 1e-4);
    }

    private waves(amp: number, exposure = 1): WaveParams {
        return { ...waveParamsOf(this.zone_), height: amp * grown(exposure), count: this.quality.waves };
    }
}

/** The resource the plugin installs. @experimental */
export const WatersRes = /* @__PURE__ */ defineResource<Waters>(/* @__PURE__ */ new Waters(), 'Waters');

/** The outline of a lake: its own boundary when it has three points or more, else the rectangle of its size. */
function outlineOf(d: WaterBodyData): Point2[] {
    if (d.boundary.length >= 3) return d.boundary.map((p) => ({ x: p.x, y: p.y }));
    const hx = d.sizeX / 2, hz = d.sizeZ / 2;
    return [{ x: -hx, y: -hz }, { x: hx, y: -hz }, { x: hx, y: hz }, { x: -hx, y: hz }];
}

/** × the waves' height the weather asks for now: 1 with no weather, or one that does not drive the wind. */
function weatherWaves(): number {
    const w = currentWeather();
    return w && (currentWeatherDrive() & WeatherDrive.Wind) ? w.waves : 1;
}

/** How far the weather raises the waves of water `exposure` open to the wind: all the way on open sea, little on a sheltered pond. */
/** @internal */
export function grown(exposure: number): number {
    return 1 + (weatherWaves() - 1) * Math.min(Math.max(exposure, 0), 1);
}

/**
 * How open a body is to the wind, 0 to 1: wind waves grow with the water they blow over (their fetch), so the weather raises them fully
 * on the sea and the more on a lake the wider it is, against eight of the zone's wave lengths; a river's fetch is its width.
 */
/** @internal */
export function exposureOf(body: ZoneBody, waveLength: number): number {
    if (body.kind === 'ocean') return 1;
    let fetch: number;
    if (body.kind === 'lake') {
        let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
        for (const p of body.outline) {
            const [x, z] = body.toWorld(p.x, p.y);
            minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
        }
        fetch = Math.min(maxX - minX, maxZ - minZ);
    } else {
        fetch = body.stations.reduce((n, s) => n + s.half * 2, 0) / Math.max(body.stations.length, 1);
    }
    return Math.min(Math.max(fetch / Math.max(waveLength * 8, 1e-6), 0.1), 1);
}

/** How hard it rains on the water now (the weather's rain level), 0 with none or one that does not drive the rain. */
function weatherRain(): number {
    const w = currentWeather();
    return w && (currentWeatherDrive() & WeatherDrive.Rain) ? w.rain : 0;
}

/** The zone's waves at unit height, scaled by the weather: what is drawn and what the surface answers both read this, times each place's height. */
export function waveParamsOf(zone: Pick<WaterZoneData, 'waveLength' | 'waveSpeed' | 'waveDirection' | 'waveChop'>): WaveParams {
    return { height: weatherWaves(), length: zone.waveLength, speed: zone.waveSpeed, direction: zone.waveDirection, chop: zone.waveChop ?? DEFAULT_WAVE_CHOP };
}

/**
 * How hard it rains on the water: the weather's rain. Near the eye its drops land in a ripple grid of their own and spread as rings by
 * the wave equation; past it the Water shader only roughens the surface by it (`u_rain`). It puts nothing in the ripples a zone keeps,
 * and no foam.
 */
export function rainOnWater(): number {
    return weatherRain();
}

/**
 * The rain's ripple grid: a cell of 1.6 cm, so a drop's ring (a centimetre-wide crest running a quarter metre a second) is held by a
 * few cells; four times the cells of the quality level's ripple grid, at most 512 (8 m at high, 4 m at medium, 2 m at low). Past it a
 * ring is finer than a pixel and the shader roughens the water instead.
 */
const RAIN_RIPPLE_CELL_METRES = 0.016, RAIN_RIPPLE_CELLS_PER_RIPPLE_CELL = 4, RAIN_RIPPLE_MOST_CELLS = 512;
/**
 * A drop's dent where it lands, and the most a cell holds (five dents). A grid cell is wider than a raindrop's crater, so the dent is
 * wider and deeper than one: 3 cm across, 20 cm deep, which opens rings as steep as a drop's on real water (a slope of about a quarter
 * at their first crest). Times the ring's strength (the rain effect's u_ringStrength).
 */
const RAIN_DROP_RADIUS_METRES = 0.015, RAIN_DROP_DEPTH_METRES = 0.2, RAIN_RIPPLE_LIMIT = 5;
/** The falls a lattice cell lets through a second, on average (precipRate in render/precipitation.ts: 0.8 to 1.3). */
const RAIN_FALLS_PER_CELL = 1.05;

type Quat = { x: number; y: number; z: number; w: number };

/** `v` turned by `q`. */
function rotate(q: Quat, vx: number, vy: number, vz: number): [number, number, number] {
    const tx = 2 * (q.y * vz - q.z * vy), ty = 2 * (q.z * vx - q.x * vz), tz = 2 * (q.x * vy - q.y * vx);
    return [vx + q.w * tx + (q.y * tz - q.z * ty), vy + q.w * ty + (q.z * tx - q.x * tz), vz + q.w * tz + (q.x * ty - q.y * tx)];
}

/** What every body tells the zone beside its shape: its waves' calming depth, how far its water is grown out, and its colour's priority. */
function commonOf(d: WaterBodyData, scale: number): ZoneBodyCommon {
    const caustics = d.underwaterLook === UnderwaterLook.Own && d.underwaterEnabled !== false
        ? { strength: Math.max(0, d.underwaterCaustics ?? DEFAULT_CAUSTIC_STRENGTH),
            weight: Math.min(Math.max(d.underwaterBlendWeight ?? 1, 0), 1), priority: d.underwaterPriority ?? 0 } : undefined;
    return { material: d.waterMaterial, riverToLake: d.riverToLakeMaterial, riverToOcean: d.riverToOceanMaterial, caustics, attenuationDepth: (d.waveAttenuationDepth ?? d.shoreWidth) * scale, dilation: (d.shapeDilation ?? 0) * scale, priority: d.overlapPriority ?? 0 };
}

/** What the zone is baked from of {@link commonOf}, for knowing when to bake it again. */
function commonKey(d: WaterBodyData): unknown[] {
    return [d.waterMaterial, d.riverToLakeMaterial, d.riverToOceanMaterial, d.waveAttenuationDepth, d.shapeDilation, d.overlapPriority, d.underwaterLook, d.underwaterCaustics, d.underwaterEnabled, d.underwaterBlendWeight, d.underwaterPriority];
}

/** A lake's or a river's Curve Channel, in world units, or null where it keeps the built-in cut. */
function channelOf(d: WaterBodyData, scale: number): ChannelSettings | null {
    if (d.channelShape !== ChannelShape.Curve) return null;
    const keys = d.elevationCurve?.keys ?? [];
    return {
        curve: keys.length > 0 ? (u) => sampleKeyframes(keys, u) : (u) => u * u * (3 - 2 * u),
        edgeOffset: d.channelEdgeOffset * scale, ramp: d.curveRampWidth * scale, blend: d.terrainBlend, falloff: d.falloffWidth * scale,
        zOffset: d.terrainZOffset * scale, terraceAlpha: d.terraceAlpha, terraceSpacing: d.terraceSpacing * scale, terraceSmoothness: d.terraceSmoothness,
        falloffMode: d.falloffMode, falloffAngle: d.falloffAngle, bankEdge: d.falloffEdgeOffset * scale, blurRadius: d.blurRadius * scale,
        curlAmount1: d.curlAmount1 * scale, curlTiling1: d.curlTiling1 * scale, curlAmount2: d.curlAmount2 * scale, curlTiling2: d.curlTiling2 * scale,
        innerSmooth: d.innerSmoothDistance * scale, outerSmooth: d.outerSmoothDistance * scale,
        terraceMaskLength: d.terraceMaskLength * scale, terraceMaskStart: d.terraceMaskStartOffset * scale,
    };
}

/** What a Curve Channel is cut from, for knowing when to cut it again. */
function channelKey(d: WaterBodyData): unknown[] {
    return [d.elevationCurve, d.channelEdgeOffset, d.curveRampWidth, d.terrainBlend, d.falloffWidth, d.terrainZOffset, d.terraceAlpha, d.terraceSpacing, d.terraceSmoothness,
        d.falloffMode, d.falloffAngle, d.falloffEdgeOffset, d.blurRadius, d.curlAmount1, d.curlTiling1, d.curlAmount2, d.curlTiling2, d.innerSmoothDistance,
        d.outerSmoothDistance, d.terraceMaskLength, d.terraceMaskStartOffset];
}

/** A body's outline with the way into and out of its plane, for what it does to the ground. */
/** The worker a zone is baked on; null where this host has none, and the bake runs in place. One is enough: a scene has one zone. */
let bakePool: JobPool | null | undefined;

/**
 * A zone's bake: the ground's heights read here, where the scene is, and the rest on the worker, so it takes the time its work takes
 * rather than as many frames as fit its slices (seconds more in an editor drawing a few frames a second). While one bake is out a newer
 * one waits for it rather than queueing behind it: a lake dragged across the editor asks for many, and only the last is wanted.
 * Where it cannot go (no worker, a body without its placement) it runs in place, sliced as before.
 */
function* bakeField(grid: ZoneGrid, bodies: readonly ZoneBody[], ground: ZoneGround | undefined, surfLength = 0,
    exclusions: readonly ZoneExclusion[] = [], surfSpread = 0): WorkJob<WaterField> {
    const grounds = yield* WaterField.groundsUnder(grid, ground);
    if (bakePool === undefined) bakePool = createJobPool(ZONE_BAKE_WORKER_SOURCE, 1, { name: 'water-zone' });
    const pool = bakePool;
    const job = pool ? zoneBakeJob(grid, bodies, exclusions, grounds, surfLength, surfSpread) : null;
    if (!pool || !job) return yield* WaterField.bakingOver(grid, bodies, grounds, surfLength, exclusions, surfSpread);
    while (pool.inFlight > 0) yield elsewhere(0.3);
    const reply: { parts?: WaterFieldParts; error?: unknown; settled?: boolean } = {};
    pool.run<WaterFieldParts>(0, { ...job }, zoneBakeTransfer(job))
        .then((parts) => { reply.parts = parts; }, (error) => { reply.error = error; })
        .finally(() => { reply.settled = true; });
    while (!reply.settled) yield elsewhere(0.3);
    if (reply.parts) return WaterField.fromParts(reply.parts);
    // The worker is gone (or refused the job): the grounds went with it, so they are read again and the bake is done here.
    log.warn('water', 'the water could not be baked on a worker, so it is baked here', reply.error);
    if (bakePool === pool) bakePool = null;
    return yield* WaterField.baking(grid, bodies, ground, surfLength, exclusions, surfSpread);
}

type WaterBodyTransform = Pick<TransformData, 'worldPosition' | 'worldRotation' | 'worldScale'>;

function waterBodyTransform(world: World, entity: Entity): WaterBodyTransform {
    const t = world.get(entity, Transform);
    return { worldPosition: renderWorldPosition(world, entity, t), worldRotation: t.worldRotation, worldScale: t.worldScale };
}

function outlineSpace(t: WaterBodyTransform, outline: readonly Point2[], scale: number): OutlineSpace & { placement: Placement } {
    return { outline, scale, ...placedSpace(placementOf(t, scale, t.worldPosition.y)) };
}

function fromLocal(t: WaterBodyTransform, x: number, y: number, z: number, scale: number): [number, number, number] {
    const r = rotate(t.worldRotation, x * scale, y * scale, z * scale);
    return [r[0] + t.worldPosition.x, r[1] + t.worldPosition.y, r[2] + t.worldPosition.z];
}

/** A river's stations in the world: a few to its narrowest width along its curve, each with its height, half its width, its heading and its current. */
export function riverStations(curve: SplineCurve, flowSpeed: number, toWorld: (x: number, y: number, z: number) => [number, number, number],
    turn: (x: number, y: number, z: number) => [number, number, number], scale: number): RiverStation[] {
    let widest = 0, narrowest = Infinity;
    for (let i = 0; i <= 64; i++) {
        const w = curve.width((i / 64) * curve.length);
        widest = Math.max(widest, w);
        narrowest = Math.min(narrowest, w);
    }
    const step = Math.max(narrowest / 3, curve.length / 1024, 1e-3);
    const count = Math.max(2, Math.ceil(curve.length / step) + 1);
    const stations: RiverStation[] = [];
    for (let i = 0; i < count; i++) {
        const s = (i / (count - 1)) * curve.length;
        const [px, py, pz] = curve.position(s);
        const [x, y, z] = toWorld(px, py, pz);
        const tangent = curve.tangent(s);
        const [tx, , tz] = turn(tangent[0], 0, tangent[2]);
        const run = Math.hypot(tx, tz) || 1;
        const width = curve.width(s);
        // A velocity the spline's points carry is the current there, and runs back toward the start where it is negative; without one, the
        // river's flowSpeed, quicker where it narrows.
        const velocity = curve.value('velocity', s), depth = curve.value('depth', s), audio = curve.value('audioIntensity', s);
        stations.push({
            x, y, z, half: (width / 2) * scale, dx: tx / run, dz: tz / run,
            speed: velocity !== null ? velocity * scale : flowSpeed * currentShare(width, widest) * 2 * scale,
            ...(depth !== null ? { depth: depth * scale } : {}), ...(audio !== null ? { audio } : {}),
        });
    }
    return stations;
}

/** A river whose bed is cut into the terrain. */
/** What one body does to the ground under it: a river's bed, a lake's floor, an island; laid again only when its signature changes. */
interface Bed { key: number; signature: string; make(prefix: string): TerrainModifier[] }

/** Everything the zone is baked from, as the scene says it now. */
interface Inputs {
    beds: Bed[];
    exclusions: ZoneExclusion[];
    /** The world height of the zone's entity (0 without one): where the far distance mesh lies when the zone has no ocean to lay it at. */
    zoneLevel: number;
    /** Each body's islands and exclusion volumes (those whose ground overlaps it), and the zone entity it belongs to (null for the implicit zone). */
    influences: Map<number, { islands: number[]; exclusions: number[] }>;
    zoneEntity: number | null;
    bodies: ZoneBody[];
    grid: ZoneGrid;
    zone: WaterZoneData;
    /** Authored inputs to the bake key, before the ground revision is known. */
    keyParts: unknown[];
}

/** The surface the plugin draws: its mesh, its material instance and the textures it reads the field and the ripples from. */
interface Surface {
    anchor: Entity;
    entity: Entity;
    mesh: number;
    meshKey: string;
    layout: TileLayout;
    groups: Map<number, { entity: Entity; instance: number; mesh: number }>;
    /**
     * The distant tiles of the surface (0) and of each group, by its source: an instance of the near one's instance, compiled with WATER_FAR,
     * so the tiles past the near distance run a program without what is only ever drawn near (see {@link waterTileIsDistant}). It inherits
     * every value the near instance is given and overrides only its reflection steps.
     */
    distant: Map<number, { entity: Entity; instance: number; mesh: number }>;
    /** Where the mesh was last placed (u_origin): a vertex of its lattice, which the wave field is baked on. */
    originX: number;
    originZ: number;
    /**
     * What the mesh was last built from: its origin and view (`builtHead`) and its tiles, each keyed with its level, place, distance and
     * seam (`builtTiles`). Built from a selection wider than the view, it is kept while every tile the view needs is among them.
     */
    builtHead?: string;
    builtTiles?: Set<number>;
    coverage?: ReturnType<typeof waterCoverage>;
    instance: number;
    /**
     * What draws the spray its breakers throw (spray.ts): a material and a mesh, and the entity that draws them while the zone throws
     * spray. The material is made with the surface, so the zone's bake reaches it with the water's own.
     */
    spray: { drops: number; mist: number; mesh: number; entities: Entity[] } | null;
    /** The far distance mesh past the rings, and the instance of its own material when the zone names one (0: it is drawn with `instance`). */
    farEntity: Entity;
    farMesh: number;
    farInstance: number;
    material: number;
    heights: number;
    field: number;
    exposure: number;
    /** The bodies' own colours, blended where they meet (see WaterField.look). */
    look: number;
    surfaceData: number;
    /** Which bake the textures hold. */
    baked: WaterField | null;
    /** The ripple state texture the Water shader was last pointed at. */
    ripple: number;
    /** The zone's current as the shaders read it, for the ripples to be carried by; null where nothing flows. */
    current: RippleCurrent | null;
    epoch: number;
    pending: boolean;
    /** Why the surface could not be made, once it could not: it is asked for again only when its mesh or material changes. */
    failure: string | null;
}

interface PreparedWaterTextures {
    field: WaterField;
    ranges: ZoneRanges;
    pixels: ZonePixels;
    surfaceData: Uint8Array;
}

function* prepareWaterTextures(field: WaterField, ranges: ZoneRanges): WorkJob<PreparedWaterTextures> {
    yield 0.9;
    const encoding = field.encoding(ranges);
    let progress = encoding.next();
    while (!progress.done) {
        yield 0.9 + progress.value * 0.08;
        progress = encoding.next();
    }
    const pixels = progress.value;
    const { nx, nz } = field.grid;
    const layer = (nx < 2 || nz < 2 ? 4 : nx * nz) * 4;
    const surfaceData = new Uint8Array(layer * 3);
    surfaceData.set(pixels.field, 0);
    surfaceData.set(pixels.look, layer);
    const count = field.causticLook.length / 2;
    const start = layer * 2;
    for (let k = 0; k < count; k++) {
        if (k % 8192 === 0) yield 0.98 + 0.02 * k / count;
        const i = start + k * 4;
        surfaceData[i] = Math.round(field.causticLook[k * 2]! / field.causticRange * 255);
        surfaceData[i + 1] = Math.round(field.causticLook[k * 2 + 1]! * 255);
        surfaceData[i + 2] = field.swashGround[k] === 2 ? 255 : 0;
        surfaceData[i + 3] = field.swashGround[k] ? 255 : 0;
    }
    return { field, ranges, pixels, surfaceData };
}

function createWaterSurfaceData(app: App, prepared: PreparedWaterTextures, width: number, height: number): number {
    const make = (pixels: Uint8Array, content: TextureContent): number => createTextureFromPixels(
        app.wasmModule, { width, height, pixels }, content, false, { filterMode: 'linear', wrapMode: 'clamp', srgb: false });
    const { field, ranges } = prepared;
    const handle = make(prepared.surfaceData, TextureContent.Composed);
    if (handle) provideTextureContent(handle, () => {
        // The baked field still owns the data. Re-encode it with the same ranges
        // and replace the storage under the handle used by water and caustics.
        const rm = getResourceManager();
        if (!rm?.adoptTextureContent) return false;
        const fresh = make(finish(prepareWaterTextures(field, ranges)).surfaceData, TextureContent.Transient);
        if (!fresh) return false;
        try {
            return rm.adoptTextureContent(handle, fresh);
        } finally {
            rm.releaseTexture(fresh);
        }
    });
    return handle;
}

/** @internal Whether the current viewport can cull the mesh shared by all water views. */
export function waterHasSingleView(app: App): boolean {
    const cameras = app.world.getEntitiesWithComponents([Camera]);
    // The editor eye is a resource. Any authored camera can be inspected from a second viewport.
    if (app.hasResource(EditorView) && app.getResource(EditorView).active) return cameras.length === 0;
    return cameras.filter(entity => app.world.get(entity, Camera).isActive).length <= 1;
}

interface FootprintValue {
    shape: Footprint | null;
    revision: number;
}

interface FootprintRead extends FootprintValue {
    state: 'reading' | 'ready' | 'dirty';
}

interface FootprintSourceState {
    reads: Map<number, FootprintRead>;
    last?: FootprintValue;
}

/**
 * How far past the view's edge the water's mesh reaches, as the sine of the angle from the eye (about 24 degrees): turning the view inside
 * it draws with the mesh already built, where building one costs a frame its budget on a large zone.
 */
const WATER_TURN_SLACK = 0.4;

/**
 * How much farther than the near distance, and how much wider than a ripple window, the mesh keeps its tiles near (a quarter): an eye
 * that moves a little does not push a tile across the line and the mesh to be built again for it.
 */
const WATER_NEAR_SLACK = 1.25;

export class WaterPlugin implements Plugin {
    name = 'water';
    /**
     * Nothing to bake, carve or draw without a body, a zone or a fall; the frame after the last one goes still runs, and lets go. A
     * Waterfall is drawn by a system this plugin installs, so a scene with only a fall keeps it running too.
     */
    readonly activeWhen = [WaterBody, WaterZone, Waterfall];

    /** The stock material the surface is an instance of when the zone names none, made once from the Water shader. */
    private stock_ = 0;
    /** The resource this plugin installed. */
    private waters_: Waters = new Waters();
    private key_ = '';
    private surface_: Surface | null = null;
    private releaseWarmup_?: () => void;
    private epoch_ = 0;
    /** The bake in hand, for the inputs `key` names; the field drawn until it lands is the last one baked. */
    private baking_: { key: string; cancel: () => void } | null = null;
    /** A bake overtaken before any water was shown, let run so its water is shown until the newer one's is ready. */
    private interim_: { key: string; cancel: () => void } | null = null;
    /** Encoded during the bake, kept until the renderer picks up this field. */
    private prepared_: PreparedWaterTextures | null = null;
    /** The beds cut into the terrain, by river: what they were cut from, and the ids of their modifiers. */
    private beds_ = new Map<number, { signature: string; ids: string[] }>();
    /** A mesh's last usable outline is kept while its source is read again. */
    private footprints_ = new Map<string | number, FootprintSourceState>();
    private footprintKeys_ = new Map<number, string | number>();
    private footprintRevision_ = 0;
    private footprintAssets_: AssetStore | null = null;
    private stopFootprints_?: () => void;

    build(app: App): void {
        const waters = new Waters();
        this.waters_ = waters;
        waters.app_ = app;
        app.insertResource(WatersRes, waters);
        setWaterQuery(app.world, (x, y, z) => waters.sample(x, y, z));
        this.releaseWarmup_ = holdShaderWarmup(app, () => waters.baking || Boolean(this.surface_?.pending)
            || [...this.footprints_.values()].some(source => [...source.reads.values()].some(read => !read.shape && read.state !== 'ready')));
        installWaterfalls(app);

        app.addSystemToSchedule(Schedule.Update, defineSystem([], () => {
            const policy = app.hasResource(Quality) ? app.getResource(Quality) : null;
            waters.quality = { ...waterQualityOf(policy && policy.enabled ? policy.profile : null, isMiniGame()), ...waters.qualityOverrides_ };
            // What the water IS (the baked field) needs no renderer: it is baked here whether or not anything is drawn, so a server or a test
            // that never draws can still ask the surface where it is. What is DRAWN waits for the asset layer.
            const inputs = app.measureFrameScope('water.gather', () => this.gather(app));
            this.carve(app, inputs.beds);
            waters.zone_ = inputs.zone;
            waters.exclusions_ = inputs.exclusions;
            waters.zoneLevel_ = inputs.zoneLevel;
            waters.influences_ = inputs.influences;
            waters.bodies_ = inputs.bodies;
            waters.zoneEntity_ = inputs.zoneEntity;
            if (inputs.bodies.length === 0) {
                this.cancelBakes(waters);
                waters.setField_(null);
                this.prepared_ = null;
                this.key_ = '';
                this.dropRipples();
                this.dropRainRipples();
                this.dropSurface(app);
                return;
            }
            const { keyParts, grid, zone } = inputs;
            // An initial bake needs the shore heights inside its grid. Keep a previously published field during edits.
            if (!waters.field_ && isGroundLoadingIn(app, [grid.minX, grid.minZ, grid.minX + grid.sizeX, grid.minZ + grid.sizeZ])) {
                this.cancelBakes(waters);
                waters.baking = true;
                return;
            }
            // The ground sampler below reads the terrain after the beds are applied. Stamp that same revision.
            const terrain = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
            const groundRevision = terrain && terrain.built_.size > 0 ? terrain.revision_ : -1;
            const key = JSON.stringify([keyParts, grid, groundRevision, zone.surfLength, zone.surfSpread, zone.waveLength]);
            if (key === this.key_) {
                if (this.baking_) this.cancelBakes(waters);
            } else if (this.baking_?.key !== key) {
                // Keep one in-flight bake to fill an empty surface if the inputs change before its replacement is ready.
                if (this.baking_ && !waters.field_ && !this.interim_) this.interim_ = this.baking_;
                else this.baking_?.cancel();
                const job = bakesOf(app).run('Baking the water', this.bake(app, inputs, this.ground(app)));
                const request = this.baking_ = { key, cancel: job.cancel };
                waters.baking = true;
                void job.done.then(({ field, prepared }) => {
                    if (this.baking_ === request) this.cancelBakes(waters);
                    else if (this.interim_ === request) {
                        this.interim_ = null;
                        if (waters.field_) return;
                    } else return;
                    this.key_ = key;
                    waters.setField_(field);
                    this.prepared_ = prepared;
                }, (e) => {
                    if (this.baking_ === request) waters.baking = false;
                    else if (this.interim_ === request) this.interim_ = null;
                    else return;
                    log.error('water', 'baking the water failed', e);
                });
            }
            if (!waters.field_) return;
            const view = renderViewpoint(app);
            const eye: [number, number, number] | null = view ? [view.position.x, view.position.y, view.position.z] : null;
            const origin = eye ?? this.middle(inputs.grid);
            // Keep the real eye for tile LOD, optical depths and submersion. A lake or river has no
            // unbounded rest plane to aim at, and two views cannot agree on a single centre ray.
            const single = waterHasSingleView(app);
            const ocean = waters.field_.ocean;
            const detail = view && ocean && single
                ? oceanDetailCentre(origin, view.forward, ocean.level) : [origin[0], origin[2]] as const;
            app.measureFrameScope('water.ripples', () => {
                const zoneRipples = this.ripple(app, inputs.zone, eye, app.getResource(Time).delta);
                const rainRipples = this.rainRipple(app, eye, app.getResource(Time).delta);
                this.shareSurface(app, zoneRipples, rainRipples, inputs.zone, origin, detail, app.getResource(Time).delta);
            });
            if (!app.hasResource(Assets)) return;
            const surface = this.surface(app, inputs.zone, inputs.bodies.some((b) => b.kind === 'ocean'));
            if (surface.failure) this.prepared_ = null;
            if (surface.instance && surface.entity) this.update(app, surface, inputs.zone, origin, detail, single);
        }, { name: 'WaterSystem' }));
    }

    private cancelBakes(waters: Waters): void {
        this.baking_?.cancel();
        this.baking_ = null;
        this.interim_?.cancel();
        this.interim_ = null;
        waters.baking = false;
    }

    private *bake(app: App, inputs: Inputs, ground: ZoneGround | undefined): WorkJob<{ field: WaterField; prepared: PreparedWaterTextures | null }> {
        const { grid, bodies, zone, exclusions } = inputs;
        const job = bakeField(grid, bodies, ground, zone.surfLength, exclusions, zone.surfSpread);
        let step = job.next();
        while (!step.done) {
            // Keep the worker-pending protocol, including its negative progress marker.
            yield step.value < 0 ? elsewhere((-1 - step.value) * 0.9) : step.value * 0.9;
            step = job.next();
        }
        const field = step.value;
        const prepared = app.hasResource(Assets) ? yield* prepareWaterTextures(field, field.ranges(zone.surfLength * 4)) : null;
        return { field, prepared };
    }

    cleanup(app?: App): void {
        this.releaseWarmup_?.();
        this.releaseWarmup_ = undefined;
        if (app) setWaterQuery(app.world, null);
        this.clearFootprints();
        if (app) this.carve(app, []);
        if (!app?.hasResource(WatersRes)) return;
        const waters = app.getResource(WatersRes);
        this.cancelBakes(waters);
        this.dropRipples();
        this.dropRainRipples();
        this.dropSurface(app);
        waters.setField_(null);
        this.prepared_ = null;
        this.key_ = '';
        if (this.stock_) Material.release(this.stock_);
        this.stock_ = 0;
    }

    /** The middle of the zone's region: where the surface and the ripples stay without a camera to follow. */
    private middle(grid: ZoneGrid): [number, number, number] {
        return [grid.minX + grid.sizeX / 2, 0, grid.minZ + grid.sizeZ / 2];
    }

    /**
     * The bodies as the zone takes them, in the world, the zone's settings, and the region they are baked over: the `WaterZone`'s, or without
     * one a region round every lake and river with a margin for their shores.
     */
    private gather(app: App): Inputs {
        const bodies: ZoneBody[] = [];
        const beds: Bed[] = [];
        const exclusions: ZoneExclusion[] = [];
        const keyParts: unknown[] = [];
        const usedShapes = new Map<number, string | number>();
        for (const entity of app.world.getEntitiesWithComponents([WaterBody, Transform])) {
            const d = app.world.get(entity, WaterBody) as WaterBodyData;
            const t = waterBodyTransform(app.world, entity);
            const scale = t.worldScale.y || 1;
            const key = entity as number;
            if (d.form === WaterForm.Ocean) {
                bodies.push({ kind: 'ocean', key, level: t.worldPosition.y, waveHeight: d.waveHeight, shoreWidth: d.shoreWidth, ...commonOf(d, 1), ...(d.surfaceLook === SurfaceLook.Own ? { color: [d.waterColor.r, d.waterColor.g, d.waterColor.b] as const } : {}) });
                keyParts.push([key, d.form, t.worldPosition.y, d.waveHeight, d.shoreWidth, d.surfaceLook, d.waterColor, commonKey(d)]);
            } else if (d.form === WaterForm.Lake) {
                const outline = outlineOf(d);
                bodies.push({
                    kind: 'lake', key, level: t.worldPosition.y, waveHeight: d.waveHeight, shoreWidth: d.shoreWidth * scale, outline, ...commonOf(d, scale), ...(d.surfaceLook === SurfaceLook.Own ? { color: [d.waterColor.r, d.waterColor.g, d.waterColor.b] as const } : {}),
                    ...placedSpace(placementOf(t, scale, t.worldPosition.y)),
                });
                keyParts.push([key, d.form, outline, d.waveHeight, d.shoreWidth, t.worldPosition, t.worldRotation, scale, d.surfaceLook, d.waterColor, commonKey(d)]);
                if (d.affectsTerrain !== false && d.bedDepth > 0) {
                    const level = t.worldPosition.y, depth = d.bedDepth * scale, ramp = Math.max(d.shoreWidth * scale, depth * 3);
                    const space = outlineSpace(t, outline, scale), channel = channelOf(d, scale);
                    beds.push({ key, signature: JSON.stringify(['lake', outline, level, depth, ramp, t.worldPosition, t.worldRotation, scale, channel ? channelKey(d) : null]),
                        make: (prefix) => [channel ? lakeChannelModifier(`${prefix}floor`, space, level, depth, channel) : lakeFloorModifier(`${prefix}floor`, space, level, depth, ramp)] });
                }
            } else if (d.form === WaterForm.Island) {
                if (d.affectsTerrain === false) continue;
                const outline = outlineOf(d), top = t.worldPosition.y, falloff = d.shoreWidth * scale;
                const space = outlineSpace(t, outline, scale);
                beds.push({ key, signature: JSON.stringify(['island', outline, top, falloff, t.worldPosition, t.worldRotation, scale]),
                    make: (prefix) => [islandModifier(`${prefix}island`, space, top, falloff)] });
            } else if (d.form === WaterForm.Custom) {
                const read = this.footprintOf(app, d.shapeMesh, usedShapes);
                const shape = read?.shape;
                if (!shape) { keyParts.push([key, d.form, d.shapeMesh, read?.revision ?? 0]); continue; }
                const level = fromLocal(t, 0, shape.top, 0, scale)[1];
                bodies.push({
                    kind: 'lake', key, level, waveHeight: d.waveHeight, shoreWidth: d.shoreWidth * scale, outline: shape.hull, ...commonOf(d, scale), ...(d.surfaceLook === SurfaceLook.Own ? { color: [d.waterColor.r, d.waterColor.g, d.waterColor.b] as const } : {}),
                    ...placedSpace(placementOf(t, scale, level)),
                    inside: (x, z) => shape.sdf(x, z),
                    footprint: shape.source,
                });
                keyParts.push([key, d.form, read.revision, d.waveHeight, d.shoreWidth, t.worldPosition, t.worldRotation, scale, d.surfaceLook, d.waterColor, commonKey(d)]);
            } else if (d.form === WaterForm.Exclusion) {
                const outline = outlineOf(d), half = (d.sizeY * scale) / 2, y = t.worldPosition.y;
                const only = d.excludeAllOverlapping === false ? new Set((d.excludeBodies ?? []).map(Number)) : undefined;
                exclusions.push({ key, bottom: y - half, top: y + half, ...outlineSpace(t, outline, scale), ...(only ? { only } : {}) });
                keyParts.push([key, d.form, outline, d.sizeY, t.worldPosition, t.worldRotation, scale, only ? [...only] : 'all']);
            } else if (d.form === WaterForm.River) {
                const spline = app.world.tryGet(entity, Spline) as SplineData | null;
                if (!spline || spline.points.length < 2) continue;
                const curve = new SplineCurve(spline.points, spline.closed);
                const stations = riverStations(curve, d.flowSpeed, (x, y, z) => fromLocal(t, x, y, z, scale), (x, y, z) => rotate(t.worldRotation, x, y, z), scale);
                bodies.push({ kind: 'river', key, waveHeight: d.waveHeight, shoreWidth: d.shoreWidth * scale, stations, ...commonOf(d, scale), ...(d.surfaceLook === SurfaceLook.Own ? { color: [d.waterColor.r, d.waterColor.g, d.waterColor.b] as const } : {}) });
                if (d.affectsTerrain !== false && (d.bedDepth > 0 || stations.some((s) => (s.depth ?? 0) > 0))) {
                    const depth = d.bedDepth * scale, channel = channelOf(d, scale);
                    beds.push({ key, signature: JSON.stringify(['river', depth, stations, channel ? channelKey(d) : null]), make: (prefix) => riverBedModifiers(prefix, stations, depth, channel ?? undefined) });
                }
                keyParts.push([key, d.form, spline.points, spline.closed, d.flowSpeed, d.waveHeight, d.shoreWidth, t.worldPosition, t.worldRotation, scale, d.surfaceLook, d.waterColor, commonKey(d)]);
            }
        }
        this.footprintKeys_ = usedShapes;
        const usedKeys = new Set(usedShapes.values());
        for (const [key, source] of this.footprints_) {
            if (!usedKeys.has(key)) this.footprints_.delete(key);
            else for (const mesh of source.reads.keys()) if (usedShapes.get(mesh) !== key) source.reads.delete(mesh);
        }
        // Which islands and exclusion volumes act on which body: those whose ground (their outline, grown by an island's slope) overlaps it.
        const boxOf = (pts: ReadonlyArray<[number, number]>, grow = 0): [number, number, number, number] => {
            let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
            for (const [x, z] of pts) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
            return [x0 - grow, z0 - grow, x1 + grow, z1 + grow];
        };
        const bodyBoxes = bodies.map((b) => ({ key: b.key, box: b.kind === 'ocean' ? null : waterBodyBounds(b) }));
        const actors: Array<{ entity: number; kind: 'islands' | 'exclusions'; box: [number, number, number, number]; only?: ReadonlySet<number> }> = [];
        for (const entity of app.world.getEntitiesWithComponents([WaterBody, Transform])) {
            const d = app.world.get(entity, WaterBody) as WaterBodyData;
            if (d.form !== WaterForm.Island && d.form !== WaterForm.Exclusion) continue;
            const t = waterBodyTransform(app.world, entity);
            const scale = t.worldScale.y || 1;
            const pts = outlineOf(d).map((p) => { const w = fromLocal(t, p.x, 0, p.y, scale); return [w[0], w[2]] as [number, number]; });
            const only = d.form === WaterForm.Exclusion && d.excludeAllOverlapping === false ? new Set((d.excludeBodies ?? []).map(Number)) : undefined;
            actors.push({ entity: entity as number, kind: d.form === WaterForm.Island ? 'islands' : 'exclusions', box: boxOf(pts, d.form === WaterForm.Island ? d.shoreWidth * scale : 0), only });
        }
        const influences = new Map<number, { islands: number[]; exclusions: number[] }>();
        for (const { key: bodyKey, box } of bodyBoxes) {
            const got = { islands: [] as number[], exclusions: [] as number[] };
            for (const a of actors) {
                if (box && (a.box[0] > box[2] || a.box[2] < box[0] || a.box[1] > box[3] || a.box[3] < box[1])) continue;
                if (a.only && !a.only.has(bodyKey)) continue;
                got[a.kind].push(a.entity);
            }
            influences.set(bodyKey, got);
        }
        let zoneEntity: number | null = null;
        let zone = zoneDefaults();
        let grid: ZoneGrid | null = null;
        let zoneLevel = 0;
        for (const entity of app.world.getEntitiesWithComponents([WaterZone, Transform])) {
            zone = app.world.get(entity, WaterZone) as WaterZoneData;
            const at = renderWorldPosition(app.world, entity, app.world.get(entity, Transform));
            grid = gridOver(at.x - zone.sizeX / 2, at.z - zone.sizeZ / 2, zone.sizeX, zone.sizeZ, zone.resolution);
            zoneLevel = at.y;
            zoneEntity = entity as number;
            break;
        }
        if (!grid) {
            grid = implicitGrid(bodies, zone);
            // The surface without a zone of its own reaches over the whole region from wherever the camera is in it: its cells grow with the region.
            const reach = oceanReach(zone.cells, zone.rings, zone.cellSize), need = Math.max(grid.sizeX, grid.sizeZ);
            if (reach < need) zone = { ...zone, cellSize: zone.cellSize * (need / reach) };
        }
        for (const b of bodies) b.exposure = exposureOf(b, zone.waveLength);
        return { bodies, beds, exclusions, zoneLevel, influences, zoneEntity, grid, zone, keyParts };
    }

    /**
     * Cuts each river's bed into the terrain, and gives the ground back where a river stops cutting or is gone. A bed is laid again only
     * when the river it is cut from changes: the water baked over the cut ground does not cut it again.
     */
    private carve(app: App, beds: readonly Bed[]): void {
        if (beds.length === 0 && this.beds_.size === 0) return;
        const terrains = app.hasResource(TerrainsRes) ? app.getResource(TerrainsRes) : null;
        const seen = new Set<number>();
        for (const bed of beds) {
            seen.add(bed.key);
            const signature = bed.signature;
            const had = this.beds_.get(bed.key);
            if (had?.signature === signature || !terrains) continue;
            for (const id of had?.ids ?? []) terrains.deleteModifier(id);
            const modifiers = bed.make(`water-ground:${bed.key}:`);
            for (const m of modifiers) terrains.setModifier(m);
            this.beds_.set(bed.key, { signature, ids: modifiers.map((m) => m.id) });
        }
        for (const [key, had] of this.beds_) {
            if (seen.has(key)) continue;
            if (terrains) for (const id of had.ids) terrains.deleteModifier(id);
            this.beds_.delete(key);
        }
    }

    private clearFootprints(): void {
        this.stopFootprints_?.();
        this.stopFootprints_ = undefined;
        this.footprintAssets_ = null;
        this.footprints_.clear();
        this.footprintKeys_.clear();
    }

    /** A new mesh handle can use the source's last outline while reading its own geometry. */
    private footprintOf(app: App, mesh: number, used: Map<number, string | number>): FootprintValue | null {
        if (!mesh || !app.hasResource(Assets)) return null;
        const assets = app.getResource(Assets);
        if (this.footprintAssets_ !== assets) {
            this.clearFootprints();
            this.footprintAssets_ = assets;
            this.stopFootprints_ = assets.onSourceChanged(path => {
                const source = this.footprints_.get(path);
                if (source) for (const [handle, read] of source.reads) source.reads.set(handle, { ...read, state: 'dirty' });
            });
        }
        const path = assets.pathForHandle('mesh', mesh);
        const key = path ? assets.sourceIdentity(path) : this.footprintKeys_.get(mesh) ?? mesh;
        used.set(mesh, key);
        let source = this.footprints_.get(key);
        if (!source) this.footprints_.set(key, source = { reads: new Map() });
        const { reads } = source;
        const had = reads.get(mesh);
        // Live rebind can retire the old handle before writing the replacement to the component.
        if (!path && typeof key === 'string') return had ?? source.last ?? null;
        if (had && had.state !== 'dirty') return had;
        const held = had?.shape ? had : source.last;
        const revision = ++this.footprintRevision_;
        const read: FootprintRead = { shape: held?.shape ?? null, revision: held?.revision ?? 0, state: 'reading' };
        reads.set(mesh, read);
        const finish = (shape: Footprint | null): void => {
            // An invalidation, removal or replacement can overtake this asynchronous read.
            const current = this.footprints_.get(key);
            if (current !== source || reads.get(mesh) !== read) return;
            if (!shape) {
                reads.set(mesh, { ...read, state: 'ready' });
                return;
            }
            const ready: FootprintRead = { shape, revision, state: 'ready' };
            reads.set(mesh, ready);
            if (!current.last || revision > current.last.revision) current.last = ready;
            app.pipeline?.demand.request();
        };
        void assets.readMeshData(mesh)
            .then(data => finish(data ? Footprint.ofMesh(data) : null))
            .catch(() => finish(null));
        return read;
    }

    /** The world height of the ground, where a terrain is built. */
    private ground(app: App): ZoneGround | undefined {
        if (!app.hasResource(TerrainsRes)) return undefined;
        const terrains = app.getResource(TerrainsRes);
        if (!terrains.hasActiveTerrain) return undefined;
        return terrains.heightSampler();
    }

    /** The material the surface is an instance of when the zone names none: the Water shader, compiled once. */
    private async stock(app: App): Promise<number> {
        if (this.stock_) return this.stock_;
        const assets = app.getResource(Assets);
        const source = await assets.load<MaterialShaderSource>('material-shader', 'builtin:water');
        const shader = source.compile([]);
        if (this.stock_) return this.stock_;
        this.stock_ = Material.createFromAsset({
            version: MATERIAL_FORMAT_VERSION, type: 'material', shader: 'builtin:water', blendMode: BlendMode.Normal,
            depthTest: true, depthWrite: true, cull: 0, properties: {},
        }, shader);
        return this.stock_;
    }

    /** The surface, made (or remade, where its mesh or its material changed) as the zone asks. */
    private surface(app: App, zone: WaterZoneData, ocean: boolean): Surface {
        const far = farOf(zone, ocean);
        const layout = waterTileLayout(zone);
        const meshKey = JSON.stringify([layout, far]);
        let s = this.surface_;
        // Reopening the same scene despawns generated entities while the plugin
        // and its GPU handles survive. An identical layout still needs a new draw entity.
        if (s && (s.meshKey !== meshKey || s.material !== zone.material || (s.entity && !app.world.valid(s.entity)))) {
            this.dropSurface(app);
            s = null;
        }
        if (!s) {
            s = { anchor: 0 as Entity, entity: 0 as Entity, mesh: 0, meshKey, layout, groups: new Map(), distant: new Map(), originX: 0, originZ: 0, instance: 0, spray: null, farEntity: 0 as Entity, farMesh: 0, farInstance: 0, material: zone.material, heights: 0, field: 0, exposure: 0, look: 0, surfaceData: 0, baked: null, ripple: 0, current: null, epoch: ++this.epoch_, pending: false, failure: null };
            this.surface_ = s;
        }
        if (!s.entity && !s.pending && !s.failure) void this.build_(app, s, zone, far);
        return s;
    }

    private async build_(app: App, s: Surface, zone: WaterZoneData, far: FarMesh | null): Promise<void> {
        s.pending = true;
        const epoch = s.epoch;
        try {
            const source = zone.material || await this.stock(app);
            if (s.epoch !== epoch || this.surface_ !== s) return;
            const assets = app.getResource(Assets);
            // update selects the first geometry with the resolved view and the baked shoreline.
            const instance = this.wavesOf(Material.createInstance(source));
            if (!instance) { s.failure = 'the water material could not be instanced'; log.warn('water', s.failure); return; }
            s.instance = instance;
            s.spray = sprayMaterials();
            this.waters_.instance_ = instance;
            const anchor = app.world.spawn('Water surface anchor');
            app.world.insert(anchor, RuntimeOnly);
            app.world.insert(anchor, Transform);
            s.anchor = anchor;
            const entity = app.world.spawn('Water');
            app.world.insert(entity, RuntimeOnly);
            app.world.insert(entity, Transform, { position: { x: 0, y: 0, z: 0 } });
            app.world.insert(entity, MeshRenderer, {
                // Light goes through water: the sun lights what is under it, through the caustics, and no shadow of the surface.
                mesh: 0, material: instance, lit: true, opaque: false, cullBackfaces: false, castShadows: false, color: { r: 1, g: 1, b: 1, a: 1 },
            } as Partial<MeshRendererData>);
            s.entity = entity;
            app.world.setParent(entity, anchor);
            const farData = far ? buildWaterApron(s.layout, far.extent, Math.min(s.layout.tile * .002, worldUnitScale() * 2), true) : null;
            if (far && farData) {
                const farMesh = assets.createMesh(farData);
                // An instance of its own, of its own material or the rings': one instance drawn by two meshes drew neither with the Water shader.
                const farInstance = Material.createInstance(far.material || source);
                if (farMesh !== 0) {
                    s.farMesh = farMesh;
                    s.farInstance = farInstance;
                    if (!far.material && farInstance && materialDeclaresUniform(farInstance, 'u_farSurface'))
                        Material.setUniform(farInstance, 'u_farSurface', 1);
                    const farEntity = app.world.spawn('Water Far');
                    app.world.insert(farEntity, RuntimeOnly);
                    app.world.insert(farEntity, Transform, { position: { x: 0, y: 0, z: 0 } });
                    app.world.insert(farEntity, MeshRenderer, {
                        mesh: farMesh, material: farInstance || instance, lit: true, opaque: false, cullBackfaces: false, castShadows: false, color: { r: 1, g: 1, b: 1, a: 1 },
                    } as Partial<MeshRendererData>);
                    s.farEntity = farEntity;
                    app.world.setParent(farEntity, entity);
                } else if (farInstance) {
                    Material.release(farInstance);
                }
            }
        } catch (e) {
            if (s.epoch === epoch) s.failure = e instanceof Error ? e.message : String(e);
            log.error('water', 'building the water failed', e);
        } finally {
            s.pending = false;
        }
    }

    /** Puts the baked field where the shader reads it: the heights texel by texel, the rest filtered. */
    private upload(app: App, s: Surface, field: WaterField): void {
        this.dropFieldTextures(s);
        const prepared = this.prepared_?.field === field ? this.prepared_
            : finish(prepareWaterTextures(field, field.ranges(this.waters_.zone_.surfLength * 4)));
        this.prepared_ = null;
        const { ranges, pixels: { heights, field: rest, exposure, look } } = prepared;
        const { nx, nz, minX, minZ, sizeX, sizeZ } = field.grid;
        const empty = nx < 2 || nz < 2;
        const w = empty ? 2 : nx, h = empty ? 2 : nz;
        s.heights = createTextureFromPixels(app.wasmModule, { width: w, height: h, pixels: empty ? new Uint8Array(16) : heights }, TextureContent.Retained, false,
            { filterMode: 'nearest', wrapMode: 'clamp', srgb: false });
        for (const [source, group] of s.groups) {
            if (field.materials.has(source)) continue;
            releaseDrawn(app, group);
            s.groups.delete(source);
            const distant = s.distant.get(source);
            if (distant) releaseDrawn(app, distant);
            s.distant.delete(source);
        }
        for (const source of field.materials) {
            if (source === s.material || s.groups.has(source)) continue;
            const instance = this.wavesOf(Material.createInstance(source));
            if (!instance) continue;
            const entity = app.world.spawn('Water surface material');
            app.world.insert(entity, RuntimeOnly);
            app.world.insert(entity, Transform, { position: { x: 0, y: 0, z: 0 } });
            app.world.insert(entity, MeshRenderer, { ...app.world.get(s.entity, MeshRenderer), mesh: 0, material: instance, enabled: false });
            app.world.setParent(entity, s.entity);
            s.groups.set(source, { entity, instance, mesh: 0 });
        }
        const uses = (name: string): boolean => drawnWith(s).some(i => materialDeclaresUniform(i, name));
        // Older custom water shaders still receive their independent field and colour maps.
        if (uses('u_zoneField')) s.field = createTextureFromPixels(app.wasmModule, { width: w, height: h, pixels: empty ? new Uint8Array(16) : rest }, TextureContent.Retained, false,
            { filterMode: 'linear', wrapMode: 'clamp', srgb: false });
        s.exposure = createTextureFromPixels(app.wasmModule, { width: w, height: h, pixels: empty ? new Uint8Array(16).fill(255) : exposure }, TextureContent.Retained, false,
            { filterMode: 'linear', wrapMode: 'clamp', srgb: false });
        if (uses('u_zoneLook')) s.look = createTextureFromPixels(app.wasmModule, { width: w, height: h, pixels: empty ? new Uint8Array(16).map((_, i) => (i % 4 === 3 ? 255 : 0)) : look }, TextureContent.Retained, false,
            { filterMode: 'linear', wrapMode: 'clamp', srgb: false });
        s.baked = field;
        s.coverage = waterCoverage(field, Math.max(this.waters_.zone_.surf * field.ranges().amp * 2, 0));
        s.builtTiles = undefined;
        const set = (name: string, value: Parameters<typeof Material.setUniform>[2]): void => { for (const i of drawnWith(s)) Material.setUniform(i, name, value); toSpray(s, name, value); };
        s.surfaceData = createWaterSurfaceData(app, prepared, w, h * 3);
        const local = field.ocean?.caustics;
        // A region of nothing is put where no point is: everything is past it, which is the ocean.
        const { rect: opticalRect, rectLow } = splitOpticalRect(empty ? 1e9 : minX, empty ? 1e9 : minZ,
            empty ? 1e-4 : sizeX, empty ? 1e-4 : sizeZ);
        const opticalOcean = { x: (local?.strength ?? 0) * (local?.weight ?? 0), y: local?.weight ?? 0, z: field.causticRange, w: field.hasCausticLook ? 1 : 0 };
        this.waters_.causticBodies_ = field.hasCausticLook ? { texture: s.surfaceData, rect: opticalRect, rectLow, ocean: opticalOcean } : null;
        for (const i of drawnWith(s)) {
            if (materialDeclaresUniform(i, 'u_zoneSurfaceData')) {
                Material.setUniform(i, 'u_zoneSurfaceData', Material.tex(s.surfaceData));
                Material.setUniform(i, 'u_causticBodyRect', opticalRect);
                Material.setUniform(i, 'u_causticBodyRectLow', rectLow);
                Material.setUniform(i, 'u_causticBodyOcean', opticalOcean);
            }
            if (s.look && materialDeclaresUniform(i, 'u_zoneLook')) Material.setUniform(i, 'u_zoneLook', Material.tex(s.look));
            if (s.field && materialDeclaresUniform(i, 'u_zoneField')) Material.setUniform(i, 'u_zoneField', Material.tex(s.field));
        }
        toSpray(s, 'u_zoneSurfaceData', Material.tex(s.surfaceData));
        set('u_zoneHeights', Material.tex(s.heights));
        set('u_zoneExposure', Material.tex(s.exposure));
        set('u_zoneOrigin', { x: opticalRect.x, y: opticalRect.y });
        set('u_zoneOriginLow', rectLow);
        set('u_zoneSize', { x: opticalRect.z, y: opticalRect.w });
        const heightMin = Math.fround(ranges.heightMin);
        set('u_zoneHeight', { x: heightMin, y: ranges.heightSpan });
        set('u_zoneHeightLow', ranges.heightMin - heightMin);
        set('u_zoneRange', { x: ranges.shore, y: ranges.amp, z: ranges.flow, w: ranges.depth });
        set('u_zoneOn', 1);
        s.current = empty || !(ranges.flow > 0) ? null
            : { texture: s.surfaceData, origin: { x: minX, y: minZ }, size: { x: sizeX, y: sizeZ }, flowRange: ranges.flow };
    }

    private readonly opticalField = new WaterOpticalField();

    /**
     * The distant piece of the surface (source 0) or of a group: made the first time some tile of it is distant. Its instance is one of the
     * near piece's own, so every value the plugin writes there reaches it, and it is compiled with WATER_FAR; where the shader has no such
     * switch (a project's own water shader) it keeps the near program and still draws its tiles, with only the fewer reflection steps.
     */
    private distantOf(app: App, s: Surface, source: number, near: { entity: Entity; instance: number }): { entity: Entity; instance: number; mesh: number } | null {
        const held = s.distant.get(source);
        if (held) return held;
        const instance = near.instance ? Material.createInstance(near.instance) : 0;
        if (!instance) return null;
        Material.recompile(instance, { WATER_FAR: true, ...(this.analyticWaves_ ? { WATER_ANALYTIC_WAVES: true } : {}) });
        const entity = app.world.spawn('Water distant tiles');
        app.world.insert(entity, RuntimeOnly);
        app.world.insert(entity, Transform, { position: { x: 0, y: 0, z: 0 } });
        app.world.insert(entity, MeshRenderer, { ...app.world.get(near.entity, MeshRenderer), mesh: 0, material: instance, enabled: false });
        app.world.setParent(entity, s.entity);
        const twin = { entity, instance, mesh: 0 };
        s.distant.set(source, twin);
        return twin;
    }

    private update(app: App, s: Surface, zone: WaterZoneData, eye: [number, number, number], detail: readonly [number, number], single: boolean): void {
        const field = this.waters_.field_!;
        if (s.baked !== field) this.upload(app, s, field);
        const { layout } = s;
        // Explicit extents are fixed to the zone. Legacy unbounded seas can still follow a travelling ship.
        const cx = field.grid.minX + field.grid.sizeX / 2, cz = field.grid.minZ + field.grid.sizeZ / 2;
        const follow = !!field.ocean && !(zone.tileSize > 0) && !zone.extentInTiles?.x && !zone.extentInTiles?.y;
        const ox = (follow ? Math.round(eye[0] / layout.tile) * layout.tile : cx) - layout.halfX * layout.tile;
        const oz = (follow ? Math.round(eye[2] / layout.tile) * layout.tile : cz) - layout.halfZ * layout.tile;
        const range = field.ranges();
        const materials = drawnWith(s);
        // Custom vertex shaders without the height-origin uniform still displace from world Y zero.
        const heightOrigin = materials.every(i => materialDeclaresUniform(i, 'u_waterHeightOrigin'))
            ? Math.fround(Math.trunc((field.ocean?.level ?? range.heightMin) / 1024) * 1024) : 0;
        const waves = waveParamsOf(zone);
        const rise = (2 + Math.max(zone.surf, 0)) * Math.max(range.amp, field.ocean?.waveHeight ?? 0) * Math.max(1, waves.height);
        const lowY = Math.min(range.heightMin, field.ocean?.level ?? range.heightMin) - rise;
        const highY = Math.max(range.heightMin + range.heightSpan, field.ocean?.level ?? lowY) + rise;
        const camera = app.hasResource(UICameraInfo) ? app.getResource(UICameraInfo) : null;
        const projection = camera?.rebasedProjection?.viewProjection ?? camera?.viewProjection;
        const planes = single && camera?.valid && projection
            ? waterViewPlanes(projection, camera.rebasedProjection?.origin) : [];
        const tiles = selectWaterTiles(layout, ox, oz, eye, lowY, highY, s.coverage!, planes);
        // Whole tiles past the near distance are drawn by the distant program, never one a ripple window lies over (the windows are placed
        // before this, each frame). A wireframe view draws every tile alike.
        const quality = this.waters_.quality;
        const near = this.waters_.meshView > 0 ? 0 : quality.nearDistance * worldUnitsPerMeter();
        const nearOnly = [this.waters_.ripples_, this.waters_.rainRipples_].filter((r) => !!r)
            .map((r): WaterRect => [r!.originX, r!.originZ, r!.originX + r!.size, r!.originZ + r!.size]);
        const distant = tiles.map((t) => waterTileIsDistant(layout, t, ox, oz, eye, lowY, highY, near, nearOnly));
        const tileKey = (t: (typeof tiles)[number], far: boolean): number => (((t.level * 1024 + t.z) * 1024 + t.x) * 4) + Number(far) + 2 * Number(!!t.morphLocked);
        const head = [ox, oz, lowY, highY, heightOrigin, Number(this.waters_.meshView > 0)].join(',');
        // A moving view keeps the mesh it has while every tile it now needs is in it: the mesh is built from a selection wider than the view
        // (WATER_TURN_SLACK) and with more of it near (WATER_NEAR_SLACK), so it is built again when the view turns past the one, the eye
        // or a ripple window moves past the other, or the eye's move splits or joins a tile it sees. A tile the mesh holds as near where
        // it may now be distant is still drawn right: the near program is the distant one and more.
        const holds = head === s.builtHead && !!s.builtTiles
            && tiles.every((t, i) => s.builtTiles!.has(tileKey(t, distant[i]!)) || s.builtTiles!.has(tileKey(t, false)));
        if (!holds) app.measureFrameScope('water.tiles', () => {
            const wide = app.measureFrameScope('water.tiles.select', () => planes.length ? selectWaterTiles(layout, ox, oz, eye, lowY, highY, s.coverage!, planes, WATER_TURN_SLACK) : tiles);
            const nearer = nearOnly.map(([x0, z0, x1, z1]): WaterRect => {
                const grow = Math.max(x1 - x0, z1 - z0) * (WATER_NEAR_SLACK - 1);
                return [x0 - grow, z0 - grow, x1 + grow, z1 + grow];
            });
            const wideDistant = wide.map((t) => waterTileIsDistant(layout, t, ox, oz, eye, lowY, highY, near * WATER_NEAR_SLACK, nearer));
            const assets = app.getResource(Assets);
            const data = app.measureFrameScope('water.tiles.build', () => wide.length ? buildWaterTiles(layout, wide, this.waters_.meshView > 0, !!s.farMesh) : null);
            if (data) { data.aabbMin[1] = lowY - heightOrigin; data.aabbMax[1] = highY - heightOrigin; }
            const materialAt = s.groups.size ? (x: number, z: number) => {
                const source = field.materialAt(x + ox, z + oz);
                return s.groups.has(source) ? source : 0;
            } : undefined;
            const meshes = app.measureFrameScope('water.tiles.split', () => data && (materialAt || wideDistant.some(Boolean)) ? waterMaterialMeshes(data, wideDistant, materialAt)
                : new Map(data ? [[0, data]] : []));
            const pending = new Map<number,number>();
            app.measureFrameScope('water.tiles.upload', () => {
                for (const [id,piece] of meshes) {
                    const handle = assets.createMesh(piece);
                    if (!handle) break;
                    pending.set(id, handle);
                }
            });
            if (pending.size === meshes.size) {
                for (const [source,group] of [[0, s] as const, ...s.groups]) {
                    const mesh = pending.get(source * 2) ?? 0;
                    app.world.insert(group.entity, MeshRenderer, { ...app.world.get(group.entity, MeshRenderer), mesh, enabled: !!mesh });
                    if (group.mesh) assets.releaseBuiltMesh(group.mesh);
                    group.mesh = mesh;
                    const farPiece = pending.get(source * 2 + 1) ?? 0;
                    const twin = farPiece ? this.distantOf(app, s, source, group) : s.distant.get(source);
                    if (!twin) { if (farPiece) assets.releaseBuiltMesh(farPiece); continue; }
                    app.world.insert(twin.entity, MeshRenderer, { ...app.world.get(twin.entity, MeshRenderer), mesh: farPiece, enabled: !!farPiece });
                    if (twin.mesh) assets.releaseBuiltMesh(twin.mesh);
                    twin.mesh = farPiece;
                }
                s.builtHead = head;
                s.builtTiles = new Set(wide.map((t, i) => tileKey(t, wideDistant[i]!)));
                this.waters_.meshStats = { tiles: wide.length, triangles: (data?.indices.length ?? 0) / 3 };
            } else for (const handle of pending.values()) assets.releaseBuiltMesh(handle);
        });
        // All draw pieces share the split tile origin. The parent stores the
        // high part and the mesh transform retains the offset lost by f32.
        const world = app.world;
        const anchor = world.get(s.anchor, Transform);
        const highX = Math.fround(ox), highZ = Math.fround(oz);
        if (anchor.position.x !== highX || anchor.position.y !== heightOrigin || anchor.position.z !== highZ)
            world.set(s.anchor, Transform, { ...anchor, position: { x: highX, y: heightOrigin, z: highZ } });
        const local = world.get(s.entity, Transform);
        const lowX = ox - highX, lowZ = oz - highZ;
        if (local.position.x !== lowX || local.position.z !== lowZ)
            world.set(s.entity, Transform, { ...local, position: { x: lowX, y: 0, z: lowZ } });
        const set = (name: string, value: Parameters<typeof Material.setUniform>[2]): void => { for (const i of materials) Material.setUniform(i, name, value); toSpray(s, name, value); };
        const q = this.waters_.quality;
        const ocean = field.ocean;
        set('u_waveCount', q.waves);
        set('u_mirror', q.mirror ? 1 : 0);
        set('u_causticOn', q.caustics ? 1 : 0);
        set('u_reflectSteps', q.reflectionSteps);
        set('u_reflectGrowth', waterReflectionGrowth(q.reflectionSteps));
        // The distant tiles take fewer, longer steps to the same reach; everything else they inherit from their near instance.
        const farSteps = Math.max(1, Math.min(q.farReflectionSteps, q.reflectionSteps));
        for (const twin of s.distant.values()) {
            Material.setUniform(twin.instance, 'u_reflectSteps', farSteps);
            Material.setUniform(twin.instance, 'u_reflectGrowth', waterReflectionGrowth(farSteps));
        }
        set('u_causticLayers', q.causticLayers);
        set('u_waveSpace', 1);
        const tileX = Math.fround(ox), tileZ = Math.fround(oz);
        set('u_origin', { x: tileX, y: tileZ });
        set('u_waterTileOriginLow', { x: ox - tileX, y: oz - tileZ });
        set('u_waterHeightOrigin', heightOrigin);
        const validZone = field.grid.nx >= 2 && field.grid.nz >= 2;
        set('u_tileZoneOffset', { x: ox - (validZone ? field.grid.minX : 1e9),
            y: oz - (validZone ? field.grid.minZ : 1e9), z: 1 });
        s.originX = ox;
        s.originZ = oz;
        set('u_cellSize', layout.tile / layout.divisions);
        set('u_tileEye', { x: eye[0] - ox, y: eye[2] - oz });
        for (const i of materials) {
            Material.setUniform(i, 'u_tileMorph', { x: layout.divisions, y: layout.lodScale, z: Math.max(lowY - eye[1], 0, eye[1] - highY), w: 0 });
            Material.setUniform(i, 'u_waterMeshView', this.waters_.meshView);
        }
        set('u_geoWaves', q.displacement ? 1 : 0);
        set('u_waveHeight', waves.height);
        const precipitation = currentPrecipitation();
        set('u_rain', precipitation?.intensity ?? rainOnWater());
        set('u_waveLength', waves.length);
        set('u_waveSpeed', waves.speed);
        set('u_waveGravity', waterGravity());
        set('u_metre', worldUnitsPerMeter());
        set('u_waveDirection', waves.direction);
        set('u_waveChop', waves.chop ?? 0);
        set('u_oceanOn', ocean ? 1 : 0);
        const oceanLevel = ocean?.level ?? 0;
        const highOceanLevel = Math.fround(oceanLevel);
        set('u_oceanLevel', highOceanLevel);
        set('u_oceanLevelLow', oceanLevel - highOceanLevel);
        set('u_oceanWaves', ocean ? ocean.waveHeight : 0);
        // Past the region the ocean's own colour, where it has one.
        const oceanLook = ocean?.color ? { x: ocean.color[0], y: ocean.color[1], z: ocean.color[2], w: 1 } : { x: 0, y: 0, z: 0, w: 0 };
        for (const i of materials) Material.setUniform(i, 'u_oceanLook', oceanLook);
        // A zone with no ocean that asks for the far distance mesh: that mesh alone takes the open sea past the region, flat, at the zone's
        // own height, while the rings keep to the lakes and rivers baked in it.
        if (!ocean && s.farInstance) {
            Material.setUniform(s.farInstance, 'u_oceanOn', 1);
            const level = this.waters_.zoneLevel_;
            const highLevel = Math.fround(level);
            Material.setUniform(s.farInstance, 'u_oceanLevel', highLevel);
            Material.setUniform(s.farInstance, 'u_oceanLevelLow', level - highLevel);
            Material.setUniform(s.farInstance, 'u_oceanWaves', 0);
        }
        set('u_surfHeight', zone.surf);
        set('u_surfLength', zone.surfLength);
        set('u_surfSpeed', zone.waveSpeed);
        this.throwSpray(app, s, zone, eye, detail, q.displacement);
        // Both wireframe views draw only the submitted triangle edges.
        // A perspective view sees receivers ahead of the lens. Keep the lens inside the same source window
        // while spending more of the fixed texel budget on the visible bed. Orthographic and shared views stay centred.
        const span = Math.max(waves.length * 3, 1e-3);
        const view = single && camera?.valid ? camera.viewProjection : null;
        const opticsX = eye[0] + (view?.[3] ?? 0) * span * 0.22;
        const opticsZ = eye[2] + (view?.[11] ?? 0) * span * 0.22;
        const origin = renderOrigin();
        for (const i of materials) {
            setWaterTextureProjection(i, origin.x, origin.z);
            if (!materialDeclaresUniform(i, 'u_causticPatternAnchor')) continue;
            const scale = Material.getUniform(i, 'u_causticScale');
            const { anchor, phase } = causticPatternFrame(origin.x, origin.z,
                typeof scale === 'number' ? scale : WATER_CAUSTICS.scale.value);
            Material.setUniform(i, 'u_causticPatternAnchor', anchor);
            Material.setUniform(i, 'u_causticPatternPhase', phase);
        }
        const optics = app.measureFrameScope('water.optics', () => this.opticalField.update(s.instance, this.waters_.meshView <= 0 && q.caustics ? q.causticFieldSize ?? 0 : 0, opticsX, opticsZ,
            span, heightOrigin, lowY, Math.max(highY - lowY, 1e-3),
            this.waters_.depthAt(eye[0], eye[2], 0) ?? ocean?.level ?? this.waters_.zoneLevel_, Math.max(waves.length * 0.125, 1e-3), app.getResource(Time).elapsed, this.waters_.causticBodies_,
            farCausticContrast(Math.max(range.amp, ocean?.waveHeight ?? 0) * Math.max(waves.height, 0) / Math.max(waves.length, 1e-3))));
        const previousOptics = this.waters_.opticalField_;
        const pending = !optics && this.opticalField.pending;
        if (previousOptics?.texture !== optics?.texture || this.waters_.opticalFieldPending_ !== pending) app.pipeline?.demand.request();
        this.waters_.opticalField_ = optics;
        this.waters_.opticalFieldPending_ = pending;
        for (const i of materials) {
            if (optics) {
                Material.setUniform(i, 'u_causticField', Material.tex(optics.texture));
                Material.setUniform(i, 'u_causticElevation', optics.elevation);
                Material.setUniform(i, 'u_causticRectLow', optics.rectLow ?? { x: 0, y: 0 });
                Material.setUniform(i, 'u_causticHeightOrigin', optics.heightOrigin ?? 0);
            } else if (previousOptics) {
                clearMaterialUniforms(i, ['u_causticField']);
            }
            Material.setUniform(i, 'u_causticRect', optics?.rect ?? { x: 0, y: 0, z: pending ? -1 : 0, w: 0 });
        }
    }

    /**
     * Keeps the zone's ripples: makes the grid when `ripples` asks for one, moves its window to the camera and queues the GPU passes that
     * step it, then tells the Water shader where its window lies; shareRipples points it at the state they end on. Ripples are drawn, so a
     * host that draws nothing keeps none. True where the grid was stepped this frame.
     */
    private ripple(app: App, zone: WaterZoneData, eye: [number, number, number] | null, dt: number): boolean {
        const waters = this.waters_;
        const s = this.surface_;
        if (zone.ripples <= 0 || waters.quality.rippleCells <= 0 || !s || !s.instance || !app.hasResource(Assets)) { this.dropRipples(); return false; }
        // The level holds the grid to its own side; a zone that asks for more gets the level's.
        const n = Math.max(8, Math.floor(Math.min(zone.ripples, waters.quality.rippleCells))), size = Math.max(zone.rippleSize, 1e-3);
        if (!waters.ripples_ || waters.ripples_.n !== n || waters.ripples_.size !== size) {
            this.dropRipples();
            waters.ripples_ = new GpuRipples(n, size);
            const grid = waters.field_!.grid;
            waters.ripples_.recenter(grid.minX + grid.sizeX / 2, grid.minZ + grid.sizeZ / 2);
        }
        const field = waters.ripples_;
        if (!field.usable) return false;
        if (eye) { const [cx, cz] = this.rippleCentre(app, eye, field.size); field.recenter(cx, cz); }
        // The most height a cell holds either way: twice the tallest waves, or a fiftieth of the window where the water is calm.
        field.limit = Math.max((waters.field_ ? waters.field_.ranges().amp : 0) * weatherWaves() * 2, zone.rippleSize * 0.02);
        const set = (name: string, value: number | { x: number; y: number }): void => { for (const i of drawnWith(s)) Material.setUniform(i, name, value); };
        if (!field.update(app.wasmModule, Math.min(Math.max(dt, 0), 0.1), zone.rippleSpeed, zone.rippleDamping, zone.foamFade, s.current) || !field.texture) {
            set('u_rippleOn', 0);
            return false;
        }
        const x = Math.fround(field.originX), z = Math.fround(field.originZ);
        set('u_rippleOrigin', { x, y: z });
        set('u_rippleOriginLow', { x: field.originX - x, y: field.originZ - z });
        set('u_rippleSize', field.size);
        set('u_rippleTexel', 1 / n);
        return true;
    }

    /**
     * Keeps the rain's rings near the eye: while it rains, a fine grid of its own round where the view meets the water, the drops that
     * land in it this frame put in as small dents (as many as the precipitation lattice lets fall there, at random places), spread by
     * the wave equation at the ring's speed and gone in its life. Rings that meet add and cancel, and run on past each other.
     */
    private rainRipple(app: App, eye: [number, number, number] | null, dt: number): boolean {
        const waters = this.waters_;
        const s = this.surface_;
        const precipitation = currentPrecipitation();
        const intensity = precipitation?.intensity ?? rainOnWater();
        const n = Math.min(waters.quality.rippleCells * RAIN_RIPPLE_CELLS_PER_RIPPLE_CELL, RAIN_RIPPLE_MOST_CELLS);
        if (!(intensity > 0) || n < 8 || !eye || !s || !s.instance) { this.dropRainRipples(); return false; }
        const unit = worldUnitsPerMeter();
        const size = n * RAIN_RIPPLE_CELL_METRES * unit;
        if (!waters.rainRipples_ || waters.rainRipples_.n !== n || waters.rainRipples_.size !== size) {
            this.dropRainRipples();
            waters.rainRipples_ = new GpuRipples(n, size, false);
            this.rainOwed_ = 0;
        }
        const field = waters.rainRipples_;
        if (!field.usable) return false;
        const [cx, cz] = this.rippleCentre(app, eye, field.size);
        field.recenter(cx, cz);
        const [speed, life, , strength] = precipitation?.ring ?? DEFAULT_PRECIPITATION_RING;
        const depth = RAIN_DROP_DEPTH_METRES * unit * Math.max(strength, 0);
        field.limit = Math.max(depth * RAIN_RIPPLE_LIMIT, 1e-6);
        // The lattice's falls over the window this frame: its cells in the window, on each layer, at the share that falls.
        const step = Math.min(Math.max(dt, 0), 0.1);
        const cells = (size / (PRECIPITATION_CELL_METRES * unit)) ** 2 * PRECIPITATION_LAYERS;
        this.rainOwed_ += precipitationDensity(intensity) * RAIN_FALLS_PER_CELL * cells * step;
        const count = Math.min(Math.floor(this.rainOwed_), MAX_RIPPLE_DROPS);
        this.rainOwed_ = Math.min(this.rainOwed_ - count, 1);
        if (depth > 0) {
            const radius = RAIN_DROP_RADIUS_METRES * unit;
            for (let i = 0; i < count; i++) field.disturb(field.originX + Math.random() * size, field.originZ + Math.random() * size, radius, -depth);
        }
        // Gone in the ring's life: down to a twentieth of its height by then.
        const damping = 3 / Math.max(life, 0.05);
        const set = (name: string, value: number | { x: number; y: number }): void => { for (const i of drawnWith(s)) Material.setUniform(i, name, value); };
        if (!field.update(app.wasmModule, step, Math.max(speed, 0.01) * unit, damping, 0) || !field.texture) {
            set('u_rainRippleOn', 0);
            return false;
        }
        const x = Math.fround(field.originX), z = Math.fround(field.originZ);
        set('u_rainRippleOrigin', { x, y: z });
        set('u_rainRippleOriginLow', { x: field.originX - x, y: field.originZ - z });
        set('u_rainRippleSize', field.size);
        set('u_rainRippleTexel', 1 / n);
        return true;
    }

    private rainOwed_ = 0;
    private readonly rippleAtlas_ = new RippleAtlas();
    private readonly waveField_ = new WaveField();
    private readonly wavelets_ = new WaveletGrid();
    /** The foam the swell leaves about the eye, on the live wavelet grid's window. */
    private readonly foam_ = new FoamGrid();
    /** The zone's settled wavelet grid, what it was settled for, and how many of its steps are done. */
    private readonly settled_ = new WaveletGrid('settling');
    private settledKey_ = '';
    private settledSteps_ = 0;
    /** What the settled grid was last read back for (Waters.sample), and whether a read is on its way. */
    private readKey_ = '';
    private reading_ = false;
    private packed_: WaveletPacked | null = null;
    /** Lets a pack go that was queued for a settle no longer wanted. */
    private dropPacked(): void {
        const packed = this.packed_;
        this.packed_ = null;
        if (!packed) return;
        RenderTexture.release(packed.target);
        // Release cancels queued writes; consume a result that had already finished.
        Renderer.bakeState(packed.ticket);
    }
    /** Whether the live grid was last started from the settled one. */
    private liveOnSettled_ = false;
    /** Steps the live grid has taken since it last started, and frames since its last step once it has settled. */
    private liveSteps_ = 0;
    private liveIdle_ = 0;

    /**
     * Settles the zone's wavelet grid toward the sea its shores make, a few steps a frame, from the start again when the zone's field or
     * its waves change; the grid once settled (twice across it), else null.
     */
    private settle(s: Surface, zoneData: WaterZoneData, length: number, api: EngineApi | null): WaveletInputState | null {
        const field = this.waters_.field_;
        if (!field || !s.instance) return null;
        const materialDirection = Material.getUniform(s.instance, 'u_waveDirection');
        const direction = typeof materialDirection === 'number' ? materialDirection : zoneData.waveDirection;
        const { minX, minZ, sizeX, sizeZ } = field.grid;
        const plan = waveletZonePlan(length, this.waters_.quality.waves, minX, minZ, Math.max(sizeX, sizeZ));
        // Settling steps by distance, so playback speed and gravity do not change the finished grid.
        const key = [this.waters_.revision_, length, direction, this.waters_.quality.waves, minX, minZ, sizeX, sizeZ].join(',');
        if (key !== this.settledKey_) {
            this.settled_.restart();
            this.settledKey_ = key;
            this.settledSteps_ = 0;
            this.readKey_ = '';
            this.waters_.waveletRead_ = null;
            this.dropPacked();
        }
        const total = waveletSettleSteps(plan, length);
        if (this.settledSteps_ < total) {
            const count = Math.min(SETTLE_STEPS_A_FRAME, total - this.settledSteps_);
            if (!this.settled_.settle(s.instance, plan, count)) return null;
            this.settledSteps_ += count;
            if (this.settledSteps_ < total) return null;
        }
        // Read the packed grid once the renderer has actually drawn it, for Waters.sample and floating bodies.
        if (this.packed_ && api && !this.reading_) {
            const packed = this.packed_;
            const state = Renderer.bakeState(packed.ticket);
            if (state < 0) {
                this.packed_ = null;
                RenderTexture.release(packed.target);
            } else if (state > 0) {
                const want = this.readKey_;
                this.packed_ = null;
                this.reading_ = true;
                void WaveletGrid.readPacked(api, packed).then((read) => {
                    this.reading_ = false;
                    if (read && this.surface_ === s && want === this.settledKey_) this.waters_.waveletRead_ = read;
                }, () => { this.reading_ = false; });
            }
        } else if (this.readKey_ !== key && !this.reading_) {
            this.readKey_ = key;
            this.packed_ = this.settled_.pack(api);
        }
        return { texture: this.settled_.texture, plan };
    }
    /** The device could not make the surface atlas: the Water shader sums the waves itself (WATER_ANALYTIC_WAVES). */
    private analyticWaves_ = false;

    /**
     * Keeps the surface atlas, the one texture a Water material has room for: the wave field's levels baked about the eye (waveField.ts),
     * then the grids stepped this frame (the zone's ripples, the rain's) side by side, and tells every material where each lies. Every
     * frame: the passes end on either of a grid's targets, and a material made since (a body's own) has not been told.
     */
    private shareSurface(app: App, zone: boolean, rain: boolean, zoneData: WaterZoneData, eye: readonly [number, number, number], detail: readonly [number, number], dt: number): void {
        const s = this.surface_;
        if (!s) return;
        const set = (name: string, value: number | { x: number; y: number; z: number; w: number }): void => { for (const i of drawnWith(s)) Material.setUniform(i, name, value); };
        const materialLength = s.instance ? Material.getUniform(s.instance, 'u_waveLength') : undefined;
        // The bake copies the material's wavelength. Live edits reach that material later in the frame.
        const length = typeof materialLength === 'number' ? materialLength : waveParamsOf(zoneData).length;
        // On the lattice of the mesh as it was last placed (its origin moves by whole tiles, so the lattice does not).
        const plan = this.analyticWaves_ ? null : waveFieldPlan(length, this.waters_.quality.waves,
            s.layout.tile / s.layout.divisions, s.originX, s.originZ, eye[0], eye[2]);
        const [fieldWidth, fieldHeight] = plan ? waveFieldExtent(plan) : [0, 0];
        // The swell meeting what stands in the water, stepped first so the field bakes what it makes this frame, and the foam it leaves after
        // it, so the atlas copies this frame's. The zone's settled grid first (its whole rectangle, baked a few steps a frame), then the live
        // one over the visible water, which reads past its window from it.
        let wavelets: WaveletInput | null = null;
        let foam = false;
        if (plan && s.instance) {
            // Where shaders compile in the background the grids wait for their programs: a step queued before then draws nothing and is
            // counted all the same, and a zone that took its settling steps that way stood still for good (a sea with no swell in it, and
            // Waters.sample reading nothing where the waves were).
            const preparing = this.waters_.quality.wavelets && this.wavelets_.prepare() && this.settled_.prepare();
            // Waiting until the first wavelet frame to request this program
            // serialized its entire compilation after every scene shader.
            if (preparing) this.foam_.prepare();
            const compiling = preparing && pendingShaders(app) > 0;
            if (compiling) {
                // Nothing this frame: the summed waves, as before the zone has settled.
            } else if (this.waters_.quality.wavelets) {
                const settled = this.settle(s, zoneData, length, engineApi(app));
                // The live grid started before the zone settled holds the open sea: start it again from the settled one, which a
                // shadow far up the swell would otherwise take minutes to cross the window from.
                if (!!settled !== this.liveOnSettled_) { this.wavelets_.restart(); this.liveOnSettled_ = !!settled; this.liveSteps_ = 0; }
                const near = waveletPlan(length, this.waters_.quality.waves, detail[0], detail[1]);
                // A window moved far at once (a cut, a teleport) holds mostly water it has not settled: it is stepped every frame again.
                const was = this.wavelets_.plan;
                if (was && Math.max(Math.abs(near.x - was.x), Math.abs(near.z - was.z)) > (near.cells * near.cell) / 8) this.liveSteps_ = 0;
                // The grid holds an envelope, which settles where nothing in the water moves: stepped every frame until it has had the steps
                // it takes to settle, then every LIVE_IDLE_EVERY frames, following the eye. What reads it reads the window it was last
                // stepped on, so between steps it lies where it was, a few frames behind the eye at most.
                const due = this.liveSteps_ < waveletSettleSteps(near, length) || ++this.liveIdle_ >= LIVE_IDLE_EVERY;
                let live: WaveletInputState | null = null;
                if (due) {
                    this.liveIdle_ = 0;
                    if (this.wavelets_.step(s.instance, near, dt, settled)) { this.liveSteps_++; live = { texture: this.wavelets_.texture, plan: near }; }
                } else if (this.wavelets_.plan && this.wavelets_.texture) {
                    live = { texture: this.wavelets_.texture, plan: this.wavelets_.plan };
                }
                if (live || settled) wavelets = { near: live, settled };
                const halfLife = Material.getUniform(s.instance, 'u_foamHalfLife');
                const lifetime = typeof halfLife === 'number' && halfLife > 0 ? halfLife : FOAM_HALF_LIFE;
                foam = !!live && this.foam_.step(s.instance, live, settled, dt, [lifetime, 1, 0.5 * worldUnitsPerMeter(), 1]);
            } else {
                this.wavelets_.release();
                this.settled_.release();
                this.foam_.release();
                this.liveSteps_ = 0;
                this.settledKey_ = '';
                this.readKey_ = '';
                this.waters_.waveletRead_ = null;
                this.dropPacked();
            }
        }
        const grids: AtlasGrid[] = [zone ? this.waters_.ripples_ : null, rain ? this.waters_.rainRipples_ : null, foam ? this.foam_ : null]
            .filter((g): g is GpuRipples | FoamGrid => !!g);
        const rects = this.rippleAtlas_.update(grids, fieldWidth, fieldHeight);
        if (!rects || !this.rippleAtlas_.texture) {
            s.ripple = 0;
            set('u_rippleOn', 0);
            set('u_rainRippleOn', 0);
            set('u_waveFieldOn', 0);
            set('u_foamGridOn', 0);
            // No float target to bake into: the waves are summed in the shader, as they were before there was a field.
            if (plan) this.sumWavesInShader(s);
            return;
        }
        s.ripple = this.rippleAtlas_.texture;
        if (rects.length > 0 || plan) for (const i of drawnWith(s)) Material.setUniform(i, 'u_rippleMap', Material.tex(this.rippleAtlas_.texture));
        if (plan && s.instance) {
            const [width, height] = this.rippleAtlas_.size;
            const reach = wavelets?.settled?.plan ?? wavelets?.near?.plan;
            set('u_waveletRect', reach ? { x: reach.x, y: reach.z, z: reach.cell * reach.cells, w: 1 } : { x: 0, y: 0, z: 1, w: 0 });
            const baked = this.waveField_.bake(s.instance, this.rippleAtlas_.renderTarget, plan, wavelets);
            set('u_waveField', { x: plan.texels / width, y: plan.texels / height, z: plan.levels, w: WAVE_FIELD_COLUMNS });
            set('u_waveFieldAt', { x: plan.x, y: plan.z, z: plan.cell, w: plan.texels });
            set('u_waveFieldPhase', { x: plan.phaseX, y: plan.phaseZ, z: plan.activeLevels, w: 0 });
            set('u_waveFieldOn', baked && this.waveField_.ready ? 1 : 0);
        }
        let at = 0;
        set('u_rippleOn', zone ? 1 : 0);
        if (zone) set('u_rippleRect', rects[at++]!);
        set('u_rainRippleOn', rain ? 1 : 0);
        if (rain) set('u_rainRippleRect', rects[at++]!);
        // The foam the swell leaves, on the live wavelet grid's window.
        const foamPlan = this.foam_.plan;
        set('u_foamGridOn', foam && foamPlan ? 1 : 0);
        if (foam && foamPlan) {
            set('u_foamGridRect', rects[at++]!);
            set('u_foamGridAt', { x: foamPlan.x, y: foamPlan.z, z: foamPlan.cell, w: foamPlan.cells });
        }
    }

    /** Turns every Water instance of the surface, and the caustics' bake, to summing the waves themselves: once, for good, on this device. */
    private sumWavesInShader(s: Surface): void {
        if (this.analyticWaves_) return;
        this.analyticWaves_ = true;
        log.warn('water', 'no float target for the wave field: the Water shader sums its waves itself');
        for (const i of drawnWith(s)) {
            clearMaterialUniforms(i, ['u_causticField']);
            Material.recompile(i, { WATER_ANALYTIC_WAVES: true });
        }
        for (const twin of s.distant.values()) Material.recompile(twin.instance, { WATER_ANALYTIC_WAVES: true });
        this.opticalField.analyticWaves = true;
        // Made again at its next update, with the switch.
        this.dropOpticalField();
    }

    private dropOpticalField(): void {
        this.opticalField.release();
        this.waters_.opticalField_ = null;
        this.waters_.opticalFieldPending_ = false;
    }

    /** A Water instance made after the device was found unable to bake a wave field sums its waves too. */
    /**
     * The spray the zone's breakers throw, drawn around the live foam while the zone asks for some and the surface has its waves in its shape
     * (a level without them has no crest to throw from).
     */
    private throwSpray(app: App, s: Surface, zone: WaterZoneData, eye: [number, number, number], detail: readonly [number, number], shaped: boolean): void {
        const spray = s.spray;
        if (!spray) return;
        // An eye under the water sees the air through the surface, which the spray is not drawn through: left in, every drop and
        // patch of mist over the water showed as a hard white shape on the ceiling.
        const level = s.baked?.sample(eye[0], eye[2])?.height;
        const under = level !== undefined && eye[1] < level;
        const amount = shaped && s.baked && zone.surf > 0 && !under ? Math.max(zone.spray ?? 0, 0) : 0;
        if (amount <= 0) {
            for (const e of spray.entities) if (app.world.valid(e)) app.world.despawn(e);
            spray.entities = [];
            return;
        }
        if (!spray.mesh) spray.mesh = app.getResource(Assets).createMesh(buildSprayDrops(SPRAY_SIDE * SPRAY_SIDE * SPRAY_PER_PLACE));
        if (!spray.mesh) return;
        if (spray.entities.length === 0 || spray.entities.some((e) => !app.world.valid(e))) {
            for (const e of spray.entities) if (app.world.valid(e)) app.world.despawn(e);
            spray.entities = [['Water spray mist', spray.mist] as const, ['Water spray', spray.drops] as const].map(([name, material]) => {
                const entity = app.world.spawn(name);
                app.world.insert(entity, RuntimeOnly);
                app.world.insert(entity, Transform, { position: { x: 0, y: 0, z: 0 } });
                app.world.insert(entity, MeshRenderer, {
                    mesh: spray.mesh, material, lit: true, opaque: false, cullBackfaces: false, castShadows: false, color: { r: 1, g: 1, b: 1, a: 1 },
                } as Partial<MeshRendererData>);
                return entity;
            });
        }
        const unit = worldUnitsPerMeter(), step = SPRAY_STEP_METRES * unit, grid = s.baked!.grid;
        Material.setUniform(spray.drops, 'u_sprayEye', { x: detail[0], y: eye[1], z: detail[1], w: step * SPRAY_SIDE * 0.5 });
        Material.setUniform(spray.drops, 'u_sprayGrid', { x: step, y: SPRAY_SIDE, z: SPRAY_PER_PLACE, w: amount });
        Material.setUniform(spray.drops, 'u_sprayShape', { x: SPRAY_DROP_METRES * unit, y: SPRAY_SHUTTER, z: SPRAY_MIST_METRES * unit, w: SPRAY_LIFE });
        const texels = { z: Math.max(grid.nx, 2), w: Math.max(grid.nz, 2) };
        Material.setUniform(spray.drops, 'u_sprayLook', { x: 0, y: 0.4, ...texels });
        Material.setUniform(spray.mist, 'u_sprayLook', { x: 1, y: 0.42, ...texels });
    }

    private wavesOf(instance: number): number {
        if (instance) Material.recompile(instance, {
            WATER_STATIC_MESH: false,
            ...(this.analyticWaves_ ? { WATER_ANALYTIC_WAVES: true } : {}),
        });
        return instance;
    }

    private dropRainRipples(): void {
        const s = this.surface_;
        if (s) for (const i of drawnWith(s)) Material.setUniform(i, 'u_rainRippleOn', 0);
        this.waters_.rainRipples_?.release();
        this.waters_.rainRipples_ = null;
    }

    /**
     * Where the ripple window is centred: from the point under the eye toward where the view looks onto the water, by at most 0.3 of
     * the window, so what is near stays in it and what the camera looks at is in it too. A camera looking at the horizon from a shore
     * would otherwise keep its ripples behind it.
     */
    private rippleCentre(app: App, eye: [number, number, number], size: number): [number, number] {
        const camera = app.hasResource(UICameraInfo) ? app.getResource(UICameraInfo) : null;
        if (!camera?.valid) return [eye[0], eye[2]];
        const inv = invertMatrix4(camera.viewProjection, this.rippleInverse_);
        const at = (z: number): [number, number, number] => {
            const w = inv[11]! * z + inv[15]!;
            return [(inv[8]! * z + inv[12]!) / w, (inv[9]! * z + inv[13]!) / w, (inv[10]! * z + inv[14]!) / w];
        };
        const near = at(-1), far = at(1);
        const level = this.waters_.field_?.sample(eye[0], eye[2])?.height ?? 0;
        const dy = far[1] - near[1];
        let hx = far[0] - near[0], hz = far[2] - near[2];
        // Where the middle of the view meets the water's rest plane; looking level or up, as far along the view as the window allows.
        if (dy < 0 && near[1] > level) {
            const t = (near[1] - level) / -dy;
            hx = near[0] + hx * t - eye[0];
            hz = near[2] + hz * t - eye[2];
        }
        const reach = Math.hypot(hx, hz), most = size * 0.3;
        if (!(reach > 1e-6)) return [eye[0], eye[2]];
        const k = Math.min(reach, most) / reach;
        return [eye[0] + hx * k, eye[2] + hz * k];
    }

    private readonly rippleInverse_ = new Float32Array(16);

    private dropRipples(): void {
        const s = this.surface_;
        if (s) {
            s.ripple = 0;
            for (const i of drawnWith(s)) Material.setUniform(i, 'u_rippleOn', 0);
        }
        this.waters_.ripples_?.release();
        this.waters_.ripples_ = null;
    }

    private dropFieldTextures(s: Surface): void {
        const rm = getResourceManager();
        if (s.heights) rm?.releaseTexture(s.heights);
        if (s.field) rm?.releaseTexture(s.field);
        if (s.exposure) rm?.releaseTexture(s.exposure);
        if (s.look) rm?.releaseTexture(s.look);
        if (s.surfaceData) {
            withdrawTextureContent(s.surfaceData);
            rm?.releaseTexture(s.surfaceData);
        }
        s.surfaceData = 0;
        s.current = null;
        this.waters_.causticBodies_ = null;
        s.look = 0;
        s.heights = 0;
        s.field = 0;
        s.exposure = 0;
        s.baked = null;
    }

    private dropSurface(app: App): void {
        const s = this.surface_;
        if (!s) return;
        s.epoch = ++this.epoch_;
        this.surface_ = null;
        if (s.entity && app.world.valid(s.entity)) app.world.despawn(s.entity);
        if (s.anchor && app.world.valid(s.anchor)) app.world.despawn(s.anchor);
        if (s.farEntity && app.world.valid(s.farEntity)) app.world.despawn(s.farEntity);
        if (s.farInstance) Material.release(s.farInstance);
        if (s.farMesh && app.hasResource(Assets)) app.getResource(Assets).releaseBuiltMesh(s.farMesh);
        this.waters_.ripples_?.release();
        this.waters_.ripples_ = null;
        this.waters_.rainRipples_?.release();
        this.waters_.rainRipples_ = null;
        this.rippleAtlas_.release();
        this.waveField_.release();
        this.wavelets_.release();
        this.settled_.release();
        this.foam_.release();
        this.settledKey_ = '';
        this.readKey_ = '';
        this.waters_.waveletRead_ = null;
        this.dropPacked();
        this.dropFieldTextures(s);
        for (const group of [...s.groups.values(), ...s.distant.values()]) releaseDrawn(app, group);
        s.distant.clear();
        if (s.instance) Material.release(s.instance);
        if (s.spray) {
            for (const e of s.spray.entities) if (app.world.valid(e)) app.world.despawn(e);
            if (s.spray.mesh && app.hasResource(Assets)) app.getResource(Assets).releaseBuiltMesh(s.spray.mesh);
            Material.release(s.spray.mist);
            Material.release(s.spray.drops);
            s.spray = null;
        }
        if (s.mesh && app.hasResource(Assets)) app.getResource(Assets).releaseBuiltMesh(s.mesh);
        this.dropOpticalField();
        this.waters_.instance_ = 0;
        this.waters_.meshStats = { tiles: 0, triangles: 0 };
    }
}

/** The far distance mesh a zone asks for: how far it reaches and the material it is drawn with (0: the zone's water). */
interface FarMesh { extent: number; material: number }

/** The far distance mesh the zone draws, or null: off, or a zone with no ocean that does not ask for one without. */
function farOf(zone: WaterZoneData, ocean: boolean): FarMesh | null {
    if (!zone.farDistance || !(ocean || zone.farMeshWithoutOcean)) return null;
    return { extent: zone.farDistanceExtent, material: zone.farDistanceMaterial };
}

/** Material instances sharing world-space wave, view and optical parameters across the tiled and far surfaces. */
function drawnWith(s: Surface): number[] {
    // A distant instance is an instance of its near one (Surface.distant): it takes every value written here from it.
    return [s.instance, s.farInstance, ...Array.from(s.groups.values(), g => g.instance)].filter((i) => i !== 0);
}

/** What the spray reads of the water it is thrown from: the zone's bake and its surf, by the names the Water shader has them under. */
const SPRAY_TAKES = new Set(['u_zoneOn', 'u_zoneHeights', 'u_zoneSurfaceData', 'u_zoneExposure', 'u_zoneOrigin', 'u_zoneSize', 'u_zoneHeight', 'u_zoneRange',
    'u_oceanOn', 'u_waveHeight', 'u_waveGravity', 'u_surfHeight', 'u_surfLength', 'u_surfSpeed']);
/** Gives the spray's material a value the water's materials are being given, where it is one the spray reads. */
function toSpray(s: Surface, name: string, value: Parameters<typeof Material.setUniform>[2]): void {
    if (s.spray && SPRAY_TAKES.has(name)) Material.setUniform(s.spray.drops, name, value);
}

let sprayShader = 0, sprayShaderOf = -1;
/** The material the spray is drawn with: null where its shader could not be compiled, and then a zone throws none. */
function sprayMaterials(): Surface['spray'] {
    if (sprayShaderOf !== deviceGeneration()) { sprayShader = Material.compileShader(WATER_SPRAY_SHADER); sprayShaderOf = deviceGeneration(); }
    const drops = sprayShader ? Material.create({ shader: sprayShader, blendMode: BlendMode.Normal, depthTest: true, depthWrite: false, cull: 0 }) : 0;
    // The mist's is an instance of the drops': every value the drops' is given reaches it, and it says only that it is the mist.
    const mist = drops ? Material.createInstance(drops) : 0;
    if (!drops || !mist) { log.warn('water', 'the spray could not be made: breakers throw none'); return null; }
    return { drops, mist, mesh: 0, entities: [] };
}

/** Gives up an entity that draws a piece of the surface: the entity, its built mesh and its material instance. */
function releaseDrawn(app: App, drawn: { entity: Entity; instance: number; mesh: number }): void {
    if (app.world.valid(drawn.entity)) app.world.despawn(drawn.entity);
    if (drawn.mesh && app.hasResource(Assets)) app.getResource(Assets).releaseBuiltMesh(drawn.mesh);
    if (drawn.instance) Material.release(drawn.instance);
}

/** A region from (minX, minZ), `sizeX` by `sizeZ`, with `resolution` texels along its longer side. */
function gridOver(minX: number, minZ: number, sizeX: number, sizeZ: number, resolution: number): ZoneGrid {
    const longer = Math.max(sizeX, sizeZ, 1e-3);
    const res = Math.max(2, Math.round(resolution));
    return { minX, minZ, sizeX, sizeZ, nx: Math.max(2, Math.round((res * sizeX) / longer)), nz: Math.max(2, Math.round((res * sizeZ) / longer)) };
}

/**
 * The region a scene without a `WaterZone` is baked over: round every lake and river, with a margin of their shores and a few texels, at half
 * the surface's finest cell to a texel (no finer than 32 texels along its longer side, no coarser than 1024). None, when there is only an ocean.
 */
function implicitGrid(bodies: readonly ZoneBody[], zone: WaterZoneData): ZoneGrid {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, margin = 0;
    for (const b of bodies) {
        if (b.kind === 'ocean') continue;
        margin = Math.max(margin, b.shoreWidth);
        const [x0, z0, x1, z1] = waterBodyBounds(b);
        minX = Math.min(minX, x0); minZ = Math.min(minZ, z0);
        maxX = Math.max(maxX, x1); maxZ = Math.max(maxZ, z1);
    }
    if (!Number.isFinite(minX)) return { minX: 0, minZ: 0, sizeX: 0, sizeZ: 0, nx: 0, nz: 0 };
    const longer = Math.max(maxX - minX, maxZ - minZ);
    const res = Math.min(1024, Math.max(32, Math.ceil(longer / Math.max(zone.cellSize * 0.5, 1e-3))));
    const pad = margin + (longer / res) * 4;
    return gridOver(minX - pad, minZ - pad, maxX - minX + pad * 2, maxZ - minZ + pad * 2, res);
}

export const waterPlugin: Plugin = /* @__PURE__ */ new WaterPlugin();
