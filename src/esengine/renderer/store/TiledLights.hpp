// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TiledLights.hpp
 * @brief   Per-screen-tile light bitmasks in NDC (y up), and the slices of depth they are read with.
 */
#pragma once

#include "../../core/Types.hpp"
#include "./LightSpace.hpp"

#include <glm/glm.hpp>

#include <algorithm>
#include <cmath>

namespace esengine {

/// Tiles across and down the picture. 16 x 12 is 192 tiles, each a mask of 128 bits (a vec4 of u32), which with the lights is what
/// fits a uniform block's 16 KB.
inline constexpr u32 TILE_COLUMNS = 16;
inline constexpr u32 TILE_ROWS = 12;

/// Slices of depth the block keeps a mask for beside the tiles': a light is worked out where its bit is in both. What the 16 KB
/// leaves is seven.
inline constexpr u32 TILE_SLICES = 7;

/// Lights a frame can carry through the block's tiles, past the sixteen the loop reads directly: three words of mask.
inline constexpr u32 MAX_TILED_LIGHTS = 96;

/// Lights past the sixteen a frame can carry where a compute kernel sorts them (LightGrid.hpp): the bits of the one word that says
/// which words of a cell hold any.
inline constexpr u32 MAX_GRID_LIGHTS = 1024;

/// Slices of depth of the grid the kernel fills.
inline constexpr u32 LIGHT_GRID_SLICES = 24;

/// Cells of the grid's own layer for flat surfaces, which stand in one plane and have no depth to slice.
inline constexpr u32 LIGHT_PLANE_COLUMNS = 48;
inline constexpr u32 LIGHT_PLANE_ROWS = 27;

/// All cells of the grid, and the words they take where a frame carries every light it can: a word that says which words of the cell
/// hold any, and those.
inline constexpr u32 LIGHT_GRID_CELLS = TILE_COLUMNS * TILE_ROWS * LIGHT_GRID_SLICES + LIGHT_PLANE_COLUMNS * LIGHT_PLANE_ROWS;
inline constexpr u32 LIGHT_GRID_WORDS = LIGHT_GRID_CELLS * (1 + MAX_GRID_LIGHTS / 32);

/**
 * Where a lit fragment stage reads the grid's lights and cells, in the group of the engine's blocks (ShaderHeadersWGSL.cpp).
 * @details Both are declared at their full size, MAX_GRID_LIGHTS and LIGHT_GRID_WORDS. An array of no size has its length worked out
 *          before anything else in every fragment, used or not, by a division; what Tint puts in a division for Metal made a lit
 *          pixel five times dearer on an Apple GPU.
 */
inline constexpr u32 GRID_LIGHTS_BINDING = 10;
inline constexpr u32 GRID_CELLS_BINDING = 11;

/// @brief Set `index` in the tiles the sphere can reach, conservatively: straddling the eye marks all.
inline void markLightTiles(const glm::mat4& viewProjection, const glm::vec3& center, f32 radius, u32 index,
                           u32 (*masks)[4]) {
    const u32 word = index >> 5;
    const u32 bit = 1u << (index & 31u);
    const auto markAll = [&]() {
        for (u32 t = 0; t < TILE_COLUMNS * TILE_ROWS; ++t) masks[t][word] |= bit;
    };
    f32 minX = 1e30f, minY = 1e30f, maxX = -1e30f, maxY = -1e30f;
    for (u32 corner = 0; corner < 8; ++corner) {
        const glm::vec3 p = center + glm::vec3((corner & 1u) ? radius : -radius, (corner & 2u) ? radius : -radius,
                                               (corner & 4u) ? radius : -radius);
        const glm::vec4 clip = viewProjection * glm::vec4(p, 1.0f);
        if (clip.w <= 1e-4f) {
            markAll();
            return;
        }
        // Far from the render origin the projection rounds by more than a tile (at 2^29 a float translation alone is off
        // by half the picture), and the shader reading the mask rounds differently: such a light reaches every tile.
        for (u32 axis = 0; axis < 2; ++axis) {
            const f32 magnitude = std::abs(viewProjection[0][axis] * p.x) + std::abs(viewProjection[1][axis] * p.y)
                + std::abs(viewProjection[2][axis] * p.z) + std::abs(viewProjection[3][axis]);
            const f32 tile = clip.w / static_cast<f32>(axis == 0 ? TILE_COLUMNS : TILE_ROWS);
            if (magnitude * 1e-6f > 0.25f * tile) {
                markAll();
                return;
            }
        }
        const f32 x = clip.x / clip.w;
        const f32 y = clip.y / clip.w;
        minX = std::min(minX, x);
        maxX = std::max(maxX, x);
        minY = std::min(minY, y);
        maxY = std::max(maxY, y);
    }
    if (maxX < -1.0f || minX > 1.0f || maxY < -1.0f || minY > 1.0f) return;
    const auto tileOf = [](f32 ndc, u32 count) {
        const f32 t = std::floor((ndc * 0.5f + 0.5f) * static_cast<f32>(count));
        return static_cast<u32>(std::clamp(t, 0.0f, static_cast<f32>(count - 1)));
    };
    const u32 x0 = tileOf(minX, TILE_COLUMNS), x1 = tileOf(maxX, TILE_COLUMNS);
    const u32 y0 = tileOf(minY, TILE_ROWS), y1 = tileOf(maxY, TILE_ROWS);
    for (u32 y = y0; y <= y1; ++y) {
        for (u32 x = x0; x <= x1; ++x) masks[y * TILE_COLUMNS + x][word] |= bit;
    }
}

}  // namespace esengine
