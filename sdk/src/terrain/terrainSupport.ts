// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  terrainSupport.ts — what a build that ships terrain tells the core.
 *
 * A call, not a file's side effect — see tilemap/tilemapSupport.ts.
 */
import { addEntryPlugin } from '../runtime/entryPlugins';
import { addAssetLoader } from '../asset/optionalLoaders';
import { registerBuiltinShaderTemplate } from '../render/builtinShaders';
import { TERRAIN_LAYERS_SHADER_TEMPLATE, TERRAIN_SHADER_TEMPLATE, TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE } from './terrainShader';
import { TERRAIN_PAGE_BAKE_SHADER_TEMPLATE } from './pageBake';
import { TerrainPlugin } from './terrainPlugin';
import { PLANET_SHADER_TEMPLATE } from './planetShader';
import { PlanetPlugin } from './planetPlugin';
import { PLANET_SEA_SHADER_TEMPLATE } from './planetSea';
import { TerrainLayerAssetLoader } from './layers';
import { GroundSkirt, installGroundSkirts } from './groundSkirt';
import { addOriginFollower } from '../render/originFollowers';
import { updateTerrainMeshProjection } from './terrainMeshProjection';

export function registerTerrainSupport(): void {
    registerBuiltinShaderTemplate(TERRAIN_SHADER_TEMPLATE);
    registerBuiltinShaderTemplate(TERRAIN_LAYERS_SHADER_TEMPLATE);
    registerBuiltinShaderTemplate(TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE);
    registerBuiltinShaderTemplate(TERRAIN_PAGE_BAKE_SHADER_TEMPLATE);
    registerBuiltinShaderTemplate(PLANET_SHADER_TEMPLATE);
    registerBuiltinShaderTemplate(PLANET_SEA_SHADER_TEMPLATE);
    addEntryPlugin('terrain', () => new TerrainPlugin());
    addEntryPlugin('planet', () => new PlanetPlugin());
    addEntryPlugin('groundSkirt', () => ({ name: 'groundSkirt', activeWhen: [GroundSkirt], build: installGroundSkirts }));
    addAssetLoader('terrain', () => new TerrainLayerAssetLoader());
    addOriginFollower(updateTerrainMeshProjection);
}
