// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    EngineTextureUnits.hpp
 * @brief   The samplers the engine injects into a shader, and the texture unit each is pinned to.
 * @details One table for the three that act on it: Shader::compile pins the samplers, BatchBuilder fills a draw's units with what
 *          they read, and ShaderParser hands a material texture only a unit its shader does not read from here. Dependency free,
 *          so the parser and its native harness take it without the renderer's math.
 *
 * @copyright Copyright (c) 2026 ESEngine Team
 *            Licensed under the Apache License, Version 2.0.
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

/**
 * @brief The baked-light atlas, and the unit a lightmapped mesh samples it from.
 * @details Unit 5 and not 4: the morph deltas hold that one and 6/7 are the
 *          frame's 2D masks, so this is the last a draw's own stream can claim.
 *          A lit fragment ADDS the bake as its indirect term; an unlit one takes
 *          it as the whole of its light.
 */
inline constexpr const char* LIGHTMAP_SAMPLER = "u_lightmap";
inline constexpr u32 LIGHTMAP_TEXTURE_UNIT = 5;

/**
 * @brief The frame's probe atlas, read per pixel, on the bake's unit.
 * @details A draw that reads a bake asks no volume for its light, so the two never meet in one draw; a mesh
 *          variant compiled with the bake's sampler declares no atlas at all and reads its volume per object.
 */
inline constexpr const char* PROBE_GRID_SAMPLER = "u_probeGrid";
inline constexpr u32 PROBE_GRID_TEXTURE_UNIT = LIGHTMAP_TEXTURE_UNIT;

/**
 * @brief The 2D light-shape mask, and the unit below the shadow mask's.
 * @details The same target shape carrying the other half of "how much of this light is
 *          here": what its SHAPE covers, drawn as the light's own cookie. Two planes
 *          rather than one channel, because a fragment needs both numbers to multiply
 *          them — a single channel could only carry their sum.
 */
inline constexpr const char* SHAPE_2D_SAMPLER = "u_lightShape2D";
inline constexpr u32 SHAPE_2D_TEXTURE_UNIT = 6;

/**
 * @brief The 2D shadow mask, and the texture unit every Lit shader samples it from.
 * @details One screen-sized RGBA8 target, a channel per casting light: the shadow pass
 *          draws what each occluder hides and a Lit fragment reads its own channel at
 *          its own pixel. Unit 7 is the top of the batch stream's eight, taken from it
 *          only while a mask exists — so a scene with no 2D shadows pays no merge slot.
 */
inline constexpr const char* SHADOW_2D_SAMPLER = "u_shadow2D";
inline constexpr u32 SHADOW_2D_TEXTURE_UNIT = 7;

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
 * @brief Every sampler the engine injects, the one list the rest is read from.
 * @details Shader::compile pins these units (GLSL ES 300 has no layout(binding)); tools/lib/engineSamplers.mjs reads this table for
 *          the WGSL twin generator and the shader API table, so a sampler added here is known to all three and one added anywhere
 *          else is not. Two names may share a unit when no program declares both (see each). What a fullscreen pass binds of its
 *          own (u_sceneDepth, u_gbuffer) is PostProcessPipeline's and is not here. Each entry costs a unit in every program that
 *          declares it: tools/check-texture-budget.mjs counts what the built-in shaders read against the 16 every device has.
 */
inline constexpr EngineSampler ENGINE_SAMPLERS[] = {
    {SHADOW_MAP_SAMPLER, SHADOW_MAP_TEXTURE_UNIT},
    {ENV_MAP_SAMPLER, ENV_MAP_TEXTURE_UNIT},
    {MORPH_DELTA_SAMPLER, MORPH_DELTA_TEXTURE_UNIT},
    {LIGHTMAP_SAMPLER, LIGHTMAP_TEXTURE_UNIT},
    {PROBE_GRID_SAMPLER, PROBE_GRID_TEXTURE_UNIT},
    {SHAPE_2D_SAMPLER, SHAPE_2D_TEXTURE_UNIT},
    {SHADOW_2D_SAMPLER, SHADOW_2D_TEXTURE_UNIT},
    {INSTANCE_DATA_SAMPLER, INSTANCE_DATA_TEXTURE_UNIT},
    {WATER_SUN_SAMPLER, WATER_SUN_TEXTURE_UNIT},
    {RADIANCE_2D_SAMPLER, RADIANCE_2D_TEXTURE_UNIT},
};

}  // namespace esengine
