// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
export {
    Terrain, TerrainExtent, Terrains, TerrainsRes, TerrainPlugin, terrainPlugin, NOISE_PROVIDER, type TerrainData, type TerrainStatus, type TerrainLoad,
} from './terrainPlugin';
export {
    erodeHeightfield, erosionJob, heightfieldFromPixels, HeightmapFormat, proceduralHeightfield, sampleHeight, terrainNormal,
    type Eroded, type ErosionParams, type Heightfield, type ProceduralParams,
} from './heightfield';
export { FieldSource, NoiseSource, ModifiedSource, flattenModifier, noised, type LayerWeights, type NoiseParams, type Splat, type TerrainRegionOptions, type TerrainRegionSamples, type TerrainSource, type TerrainModifier } from './source';
export { boxDistance, levelRange, nodeKey, parentOf, selectNodes, type QuadtreeParams, type TerrainNode } from './quadtree';
export { makePage, PageTable, PAGE_SIDE, PAGE_TEXELS, PATCH_CELLS, type Page, type PageImage } from './pages';
export { buildPatchMesh } from './patch';
export { packLayers, parseTerrainLayer, TerrainLayerAssetLoader, type LayerImage, type LayerSource, type PackedLayers, type TerrainLayerDef } from './layers';
export { findGroundPath, type ReachGround, type ReachOptions, type ReachResult } from './reach';
export {
    noiseProvider, ProviderSource, registerTerrainProvider, terrainProvider, TerrainUnavailable,
    type TerrainProvider, type TerrainRegion, type TerrainSamples,
} from './provider';

// Importing this subpath INSTALLS terrain — see tilemap/index.ts.
import { registerTerrainSupport } from './terrainSupport';

registerTerrainSupport();
export { paintWeights } from './paint';
export { terrainPaintTargets, terrainLayerName, defaultTerrainLayers, materialPaintWeights, parseTerrainLayerInfo, parseTerrainPhysicalMaterial, type TerrainPhysicalMaterial, type TerrainLayerInfo, type TerrainPaintBinding, type TerrainPaintTarget } from './paintLayers';
export type { PaintTool, PaintDirection, TerrainPaintSettings } from './weightBrush';
export { GroundSkirt, buildGroundSkirt, type GroundSkirtData, type SkirtGround } from './groundSkirt';
export { PlanetRegistry, PlanetRegistryRes, type PlanetFacts } from './planetQuery';
export { Planet, Planets, PlanetPlugin, planetPlugin, type PlanetData, type PlanetStatus } from './planetPlugin';
export { registerPlanetProvider, planetProvider, type PlanetProvider, type PlanetRegion, type PlanetSamples, type PlanetLake } from './planetProvider';
export { levelPlanetHeights, levelledPlanetProvider, planetLevelOfZone, type PlanetLevel } from './planetLevels';
export { samplePlanetRecipe, planetRecipeRange, planetRecipeLakes, planetRecipeProvider, checkPlanetRecipe, type PlanetRecipe, type PlanetRecipeStep, type PlanetRecipePaint, type PlanetRecipeWhere } from './planetRecipe';
export { makePlanetPage, tangentFrame, type PlanetPageSource } from './planetPages';
export {
    FACES, direction, faceOf, levelsFor, nodeAt, nodeBound, nodeDistance, nodePoint, nodeRect, nodeSpan, selectSphereNodes, sphereNodeKey, sphereRange,
    type SphereNode, type SphereTreeParams,
} from './sphere';
export { GroundEdit, type GroundPatch } from './groundEdit';
export { emptyLandscapeSpline, landscapeMesh, landscapePoint, landscapeDirection, landscapeRotation, nextLandscapeId, connectLandscape,
    orientLandscapePoints, landscapeSpans, LandscapeSpan, splitLandscape, connectedLandscape,
    type LandscapeSpline, type LandscapePoint, type LandscapeSegment, type LandscapeEnd, type LandscapeGrade, type LandscapeMesh, type LandscapeAxis } from './landscapeSpline';
export { gradeLandscapeGround, landscapeGradeBrushes } from './landscapeGrade';
export { TiledGroundEdit, type TiledGroundPatch, type TiledGroundImage } from './tiledGroundEdit';
export { imagePixelsAt as readTerrainImage } from './layerArrays';
export { SculptMode, brushDistance, brushWeight, encodeHeightmap, paintSplat, sculptField, unionDirty, type Brush, type BrushMask, type BrushShape, type BrushCurve, type BrushProfile, type Dirty, type PaintDab, type SculptDab } from './sculpt';
