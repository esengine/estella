// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    LightConstants.hpp
 * @brief   Per-frame 2D lighting UBO for Lit shaders; the std140 layout must match the injected GLSL exactly.
 */
#pragma once

#include "../../core/Types.hpp"
#include "./EngineTextureUnits.hpp"
#include "./TiledLights.hpp"

#include <algorithm>
#include <cmath>
#include <glm/glm.hpp>

namespace esengine {

/** @brief Indexed UBO binding point for the per-frame LightConstants block. */
inline constexpr u32 LIGHT_CONSTANTS_BINDING = 2;

/** @brief GLSL block name; must match ShaderParser's injected block + Shader::compile lookup. */
inline constexpr const char* LIGHT_CONSTANTS_BLOCK = "LightConstants";

/**
 * @brief Max simultaneous 2D lights packed into the UBO. The injected fragment loop is a fixed
 *        bound; inactive slots are zeroed (intensity 0) so they contribute nothing. Must match
 *        the `u_lights[..]` array size in ShaderParser's injected GLSL.
 */
inline constexpr u32 MAX_LIGHTS = 16;

/** @brief Lights whose SHAPE one frame can carry — the shape mask's four channels. */
inline constexpr u32 MAX_SHAPE_2D_LIGHTS = 4;

/// Channels one 2D shadow mask carries: an RGBA8 target has four.
inline constexpr u32 SHADOW_2D_MASK_CHANNELS = 4;

/** @brief Channels of the 2D shadow mask; a light past them lights without shadowing. */
inline constexpr u32 MAX_SHADOW_2D_LIGHTS = 8;

/**
 * @brief Slices one directional shadow map is split into, each covering a stretch
 *        of the view — so the near one spends its texels on what is near instead
 *        of on the whole scene. Where they LAND is the atlas's answer, not this
 *        number's: a cascade claims a tile like anything else that casts.
 */
inline constexpr u32 MAX_SHADOW_CASCADES = 4;

/**
 * @brief Faces a point light's map is rendered as. Six cones at right angles cover
 *        every direction from a point, and each is a tile like any other — which is
 *        what spares the pass a projection nothing else in it understands.
 */
inline constexpr u32 SHADOW_CUBE_FACES = 6;

/** @brief Shadow tiles per atlas, shared by cascades, spots and point-light cube faces. */
inline constexpr u32 MAX_SHADOW_TILES = 16;

inline f32 packShadowBias(f32 texels, f32 slopeFloor) {
    return std::floor(std::clamp(texels, 0.0f, 16.0f) * 64.0f + 0.5f) + std::clamp(slopeFloor, 0.01f, 0.999f);
}

/**
 * @brief Columns of the reflection atlas one frame can address — column 0 the
 *        environment's, so fifteen probes and a sky.
 * @details Here rather than with the store that fills them: what bounds it is the
 *          array in the block below, a box per column.
 */
inline constexpr u32 MAX_REFLECTION_PROBES = 15;

/**
 * @brief The sprite layers a light reaches ride in `GpuLight::shadowMap.y` above the atlas tile count: `tiles + 8 * range`.
 * @details The block has no spare lane (it sits at the 16 KB every device guarantees). The range is two bytes, the lowest layer biased up by 128
 *          and the highest counted down from 127, so that ZERO IS EVERY LAYER and a light nobody gave a range is unchanged.
 */
inline constexpr f32 LIGHT_TILE_BITS = 8.0f;

/** @brief The range of sprite layers a light reaches, as the number that rides in `shadowMap.y` above the tile count. 0 is every layer. */
inline f32 packLightLayerRange(i32 layerMin, i32 layerMax) {
    const i32 lo = std::clamp(layerMin, -128, 127) + 128;
    const i32 hi = 127 - std::clamp(layerMax, -128, 127);
    return static_cast<f32>(lo + 256 * hi);
}

/** @brief What a sprite's layer is written as in the vertex lane the lit fragment reads: the layer plus 129, so 0 is "no layer to test". */
inline constexpr f32 SPRITE_LAYER_BIAS = 129.0f;

/**
 * @brief One 2D light, std140-packed (six vec4s, 96 bytes, 16-aligned).
 * @details Every lane is spoken for; each field says which. An Ambient light occupies no
 *          slot at all — it folds into LightConstants::ambient.
 */
struct GpuLight {
    /// xy = world position (point/spot) or aim direction (directional); z = the type
    /// (0 point, 1 directional, 2 spot); w = the falloff radius, or a directional aim's
    /// third component — never both, which is what lets a sun aim out of the plane.
    glm::vec4 posDir{0.0f};
    /// rgb = colour, a = intensity.
    glm::vec4 color{0.0f};
    /// Spot: xy = the cone axis in the plane, z = cos(inner half angle), w = cos(outer half angle).
    /// Directional: x = the atlas tile its cloud shadow is read from, plus one (0 = none; see
    /// RenderFrame's cloud shadow tile); the rest zero. Zero for a point light.
    glm::vec4 spot{0.0f};
    /// x = penumbra softness (the source's half-extent in world units; 0 = hard); y = a
    /// directional light's shadow march distance (0 = it casts none); z = a positional
    /// light's world height, measured against only by real geometry; w = a spot axis' z.
    glm::vec4 shadow{0.0f};
    /// x = first atlas tile, y = tiles owned (0 = no map) in its low bits and the sprite-layer range above (packLightLayerRange);
    /// z = the tangent of the angle its source subtends (0 for a light that stands somewhere); w = its 2D mask channel, -1 for none.
    glm::vec4 shadowMap{0.0f, 0.0f, 0.0f, -1.0f};
    /// How the light ENDS, as opposed to where: x = the radius it holds full strength
    /// out to, y = the power its ramp is raised to (1 = linear), z = how much a shadow
    /// removes (1 = all), w = its shape-mask channel (-1 = unshaped). Defaults = linear.
    glm::vec4 falloff{0.0f, 1.0f, 1.0f, -1.0f};
};

inline bool isDirectional(const GpuLight& light) { return light.posDir.z >= 0.5f && light.posDir.z < 1.5f; }

inline glm::vec3 lightPosition(const GpuLight& light) { return {light.posDir.x, light.posDir.y, light.shadow.z}; }

/**
 * @brief What a point or a spot can reach in space. A spot is measured by its cone, a fraction of its sphere where it is a street lamp.
 * @details For 3D surfaces: a flat one turns the cone into its own plane, and only the whole sphere holds that.
 */
inline LightSphere lightSphere(const GpuLight& light) {
    const glm::vec3 position = lightPosition(light);
    const f32 reach = widenedReach(light.posDir.w);
    if (light.posDir.z < 1.5f) return {position, reach};
    const glm::vec3 aim(light.spot.x, light.spot.y, light.shadow.w);
    const f32 length = glm::length(aim);
    // A cosine a hair under the cone's: its edge is where the light is nothing, and that is worked out per fragment.
    return length > 1e-6f ? coneSphere(position, aim / length, reach, light.spot.w - 0.002f) : LightSphere{position, reach};
}

/**
 * @brief CPU mirror of the GLSL LightConstants block (std140).
 * @details ambient: rgb = summed ambient color, a = active light count (informational).
 *          std140 array-of-struct stride is 96 (each GpuLight is six 16-aligned vec4s), so
 *          lights start at offset 16 and the lights array spans 96*MAX_LIGHTS bytes.
 */
struct LightConstants {
    glm::vec4 ambient{0.0f};
    GpuLight lights[MAX_LIGHTS];
    /// Where the CAMERA NOW DRAWING lands in a screen-space light mask: xy = its low
    /// corner, zw = its size, as fractions of one; zero width = no mask this frame. One
    /// rect for BOTH masks — same size, same viewport, so two would be two answers.
    glm::vec4 mask2DRect{0.0f};
    /// World -> tile i's clip space. Identity where a tile is unclaimed; which tiles
    /// a light may read are the ones its own `shadowMap` names.
    glm::mat4 shadowMatrix[MAX_SHADOW_TILES];
    /// Where tile i sits: xy = its low corner as a fraction of the atlas, z = its side,
    /// and w is the packed receiver bias.
    glm::vec4 shadowTile[MAX_SHADOW_TILES];
    /// x = 1 when the atlas holds a map this frame — the master switch, so a zeroed
    /// tile record cannot darken anything before one exists; y = one texel of the atlas;
    /// z = first shining directional light's slot plus one (0 = no sun).
    glm::vec4 shadowParams{0.0f};
    /// The frame environment's nine irradiance coefficients, rgb in xyz. Zero when
    /// no light carries one, which makes the flat `ambient` term the order-zero case
    /// of one expression rather than a second path. vec4: std140 pads vec3 anyway.
    glm::vec4 envIrradiance[9]{};
    /// x = 1 when a prefiltered reflection is bound; y = its RGBM decode range;
    /// z = the highest mip index; w = mip 0's octahedral face size, in texels.
    glm::vec4 envParams{0.0f};
    /// rgb = the ambient light's colour times its intensity, which scales BOTH halves
    /// of the environment. Kept out of the coefficients so the reflection — sampled
    /// from a texture the light does not own — is tinted by the same number.
    glm::vec4 envTint{0.0f};
    /// x atlas columns including the environment, y baked brightness, z baked colour, w the 2D GI multiplier (0 none).
    glm::vec4 reflParams{1.0f, 1.0f, 1.0f, 0.0f};
    /// The world box column i answers inside: [2i] = min, [2i+1] = max. Column 0
    /// is the environment and has none — a sky is not somewhere. The shader
    /// PROJECTS onto a box, which is what slides a reflection across a wall.
    glm::vec4 reflBox[2 * MAX_REFLECTION_PROBES]{};
    /// rgb = what the BAKED indirect light (a lightmap, a probe volume) is multiplied by: a bake holds one
    /// moment's light, so a scene that passes through a day or a weather scales and tints it here (1 = as baked).
    glm::vec4 bakedTint{1.0f};
    /// The lights past the loop's sixteen (point and spot, no shadow map), read through the tile masks below; see TiledLights.hpp.
    /// Empty where a compute kernel sorts them (LightGrid.hpp): they are in a buffer of their own then.
    GpuLight tiledLights[MAX_TILED_LIGHTS];
    /// Per screen tile, which of those lights can reach it: bit i of word i / 32. The fourth word is the loop's sixteen
    /// (LightStore::markLights): bits 0-15 for a flat lit surface, measured in the plane; bits 16-31 for a 3D one, measured
    /// in space through tileView.
    glm::uvec4 tileMask[TILE_COLUMNS * TILE_ROWS]{};
    /// The same words per slice of the view's depth (LightSlicing): a light can reach a point where both the tile and the slice have its bit.
    glm::uvec4 tileSlice[TILE_SLICES]{};
    /// x = how many lights there are past the loop's (0 = none are looked for), y and z = LightSlicing's scale and bias.
    /// w = flags: 1 the fourth word can exclude a light from a flat surface, 2 from a 3D one, 4 depth is the picture's (a parallel view).
    glm::vec4 tileInfo{0.0f};
    /// rgb ground minus sky ambient (hemisphere light), w GI reach past the view. Last so blocks may omit it.
    glm::vec4 ambientGround{0.0f};
    /// The view the masks were marked through, which a surface finds its tile and slice in.
    glm::mat4 tileView{1.0f};
    // Render-relative optical window and depth decoder. A zero span disables it.
    glm::vec4 waterRect{};
    glm::vec4 waterDepth{}; // surface datum, top margin, full depth span, slice spacing
    glm::vec4 waterSun{};   // mean refracted X/Z slopes, selected light slot, caustic strength x far contrast (for receivers past the window)
    /// Per-tile projection terms shared by all shadow receivers (cloud tiles carry their own coverage encoding). x is the
    /// clip x scale times tile width in texels, y the depth row length, z 1 for perspective, 0 for fixed orthographic or
    /// -(1 + x12 + 4096*y12) for a snapped cascade's fractional texel offsets, w the cascade fade width in tile texels.
    glm::vec4 shadowProjection[MAX_SHADOW_TILES]{};
    // The render origin reduced modulo the far caustic noise period, in each of its two scales.
    glm::vec4 waterPatternPhase{};
    /// Which lights a lightmap already holds the direct light of (Light::bakedDirect): x bit i = loop slot i; y, z, w = tiled
    /// lights 0-31, 32-63, 64-95. A surface that draws a lightmap leaves these out; every other surface lights with them.
    glm::uvec4 bakedLights{0u};
};

/**
 * @brief Lights reaching a lit quad ride its layer lane: -(layer + 129 + 512 * reach); non-negative means all
 * lights. 9 + 15 bits fit a float.
 */
inline constexpr f32 SPRITE_LIGHT_REACH_STEP = 512.0f;
inline constexpr u32 SPRITE_LIGHT_REACH_BITS = 15;

/**
 * @brief Bit i set when loop light i can put any light on the box @p lo .. @p hi (the plane's XY, the space the vertices are in).
 * @details A light's ramp is zero from its radius outward whichever way it falls off (distanceFalloff), so a box wholly past the
 *          radius gets exactly nothing from it. A directional light reaches everything; a light of no intensity reaches nothing.
 *          The radius is taken a hair wide: the fragment measures from an interpolated position, not from the corners.
 */
inline u32 lightReachMask2D(const GpuLight* lights, u32 count, const glm::vec2& lo, const glm::vec2& hi) {
    u32 mask = 0;
    const u32 n = std::min(count, SPRITE_LIGHT_REACH_BITS);
    for (u32 i = 0; i < n; ++i) {
        const GpuLight& light = lights[i];
        if (light.color.a == 0.0f) continue;
        const bool directional = light.posDir.z >= 0.5f && light.posDir.z < 1.5f;
        if (!directional) {
            const f32 dx = std::max(std::max(lo.x - light.posDir.x, light.posDir.x - hi.x), 0.0f);
            const f32 dy = std::max(std::max(lo.y - light.posDir.y, light.posDir.y - hi.y), 0.0f);
            const f32 reach = std::max(light.posDir.w, 0.0001f) * 1.001f + 0.001f;
            if (dx * dx + dy * dy >= reach * reach) continue;
        }
        mask |= 1u << i;
    }
    return mask;
}

/** @brief The lane a lit quad carries: its layer and the lights that reach it (lightReachMask2D). */
inline f32 packSpriteLightLane(i32 layer, u32 reachMask) {
    const f32 layerLane = static_cast<f32>(std::clamp(layer, -128, 127)) + SPRITE_LAYER_BIAS;
    const u32 reach = reachMask & ((1u << SPRITE_LIGHT_REACH_BITS) - 1u);
    return -(layerLane + SPRITE_LIGHT_REACH_STEP * static_cast<f32>(reach));
}

static_assert(sizeof(GpuLight) == 96, "GpuLight must be std140-tight (six vec4s)");
static_assert(sizeof(LightConstants) <= 16384, "the block has to fit the 16 KB every device guarantees a uniform block");
static_assert(sizeof(LightConstants) == 16 + 96 * MAX_LIGHTS + 16
                                        + 64 * MAX_SHADOW_TILES + 16 * MAX_SHADOW_TILES
                                        + 16 + 16 * 9 + 16 + 16
                                        + 16 + 32 * MAX_REFLECTION_PROBES + 16
                                        + 96 * MAX_TILED_LIGHTS + 16 * TILE_COLUMNS * TILE_ROWS + 16 * TILE_SLICES
                                        + 16 + 16 + 64 + 48
                                        + 16 * MAX_SHADOW_TILES + 16 + 16,
              "LightConstants must match the std140 GLSL block layout");

}  // namespace esengine
