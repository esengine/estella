// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    EngineTextureUnits.hpp
 * @brief   Engine-injected samplers and their pinned units, shared by compile, batching and the parser.
 */
#pragma once

#include "../../core/Types.hpp"

namespace esengine {

/**
 * @brief The injected shadow-map sampler, and the texture unit Shader::compile pins it to.
 * @details Every Lit shader gets the sampler from the injected header, so the unit is a
 *          contract rather than something each compile site repeats. Slot 2 sits after the
 *          draw's own two (base colour, normal map) — see BatchBuilder's slot assembly.
 */
inline constexpr const char* SHADOW_MAP_SAMPLER = "u_shadowMap";
inline constexpr u32 SHADOW_MAP_TEXTURE_UNIT = 2;

/** @brief The injected reflection sampler, one unit past the shadow map's. */
inline constexpr const char* ENV_MAP_SAMPLER = "u_envMap";
inline constexpr u32 ENV_MAP_TEXTURE_UNIT = 3;

/** @brief The sampler a mesh's morph deltas arrive through, and the unit it is pinned to. */
inline constexpr const char* MORPH_DELTA_SAMPLER = "u_morphDeltas";
inline constexpr u32 MORPH_DELTA_TEXTURE_UNIT = 4;

/** @brief The baked-light atlas on unit 5, the last a draw's stream can claim. */
inline constexpr const char* LIGHTMAP_SAMPLER = "u_lightmap";
inline constexpr u32 LIGHTMAP_TEXTURE_UNIT = 5;

/**
 * @brief The frame's probe atlas, read per pixel, on the bake's unit.
 * @details A draw that reads a bake asks no volume for its light, so the two never meet in one draw; a mesh
 *          variant compiled with the bake's sampler declares no atlas at all and reads its volume per object.
 */
inline constexpr const char* PROBE_GRID_SAMPLER = "u_probeGrid";
inline constexpr u32 PROBE_GRID_TEXTURE_UNIT = LIGHTMAP_TEXTURE_UNIT;


// Fragment-only frame texture. Units 0..15 retain the material, batch and vertex-record ABI.
inline constexpr const char* WATER_SUN_SAMPLER = "u_waterSunField";
inline constexpr u32 WATER_SUN_TEXTURE_UNIT = 16;

/**
 * @brief The 2D scene's gathered light (RenderFrame's radiance cascades), on the water sun field's unit.
 * @details A flat (2D) surface reads it and a 3D one reads the water's field, so no program declares both; a frame binds the
 *          one it has (RenderFrame::bindFrameTextures), and a frame with both gives the water the unit and the 2D light none.
 */
inline constexpr const char* RADIANCE_2D_SAMPLER = "u_radiance2D";
inline constexpr u32 RADIANCE_2D_TEXTURE_UNIT = 16;

/** @brief Screen-space layers in one RGBA8 array on one unit: layer 0 2D shadows, layer 1 shapes or more shadows. */
inline constexpr const char* FRAME_SCREEN_SAMPLER = "u_frameScreen";
inline constexpr u32 FRAME_SCREEN_TEXTURE_UNIT = 17;

/**
 * @brief The record texture a resident mesh's vertex stage reads its placement from (InstanceConstants.hpp), on the top of the
 *        units below the frame's: a material's own textures are handed units upward from 8. Equal to MESH_INSTANCE_TEXTURE_UNIT.
 */
inline constexpr const char* INSTANCE_DATA_SAMPLER = "u_instanceData";
inline constexpr u32 INSTANCE_DATA_TEXTURE_UNIT = 15;

/** @brief A sampler the engine's injected headers declare, and the unit it is pinned to. */
struct EngineSampler {
    const char* name;
    u32 unit;
};

/**
 * @brief Every engine sampler, read by compile, the twin generator and the API table.
 * @details Names may share a unit if no program declares both; tools/check-texture-budget.mjs holds the 16-unit
 *          limit.
 */
inline constexpr EngineSampler ENGINE_SAMPLERS[] = {
    {SHADOW_MAP_SAMPLER, SHADOW_MAP_TEXTURE_UNIT},
    {ENV_MAP_SAMPLER, ENV_MAP_TEXTURE_UNIT},
    {MORPH_DELTA_SAMPLER, MORPH_DELTA_TEXTURE_UNIT},
    {LIGHTMAP_SAMPLER, LIGHTMAP_TEXTURE_UNIT},
    {PROBE_GRID_SAMPLER, PROBE_GRID_TEXTURE_UNIT},
    {FRAME_SCREEN_SAMPLER, FRAME_SCREEN_TEXTURE_UNIT},
    {INSTANCE_DATA_SAMPLER, INSTANCE_DATA_TEXTURE_UNIT},
    {WATER_SUN_SAMPLER, WATER_SUN_TEXTURE_UNIT},
    {RADIANCE_2D_SAMPLER, RADIANCE_2D_TEXTURE_UNIT},
};

}  // namespace esengine
