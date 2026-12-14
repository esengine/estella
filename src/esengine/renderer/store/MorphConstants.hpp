// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MorphConstants.hpp
 * @brief   Per-draw morph weights; deltas live in the mesh's texture.
 * @details Written to the record texture and texel-fetched: Adreno 6xx cannot link indexed uniform arrays.
 */
#pragma once

#include "../../core/Types.hpp"
#include "./EngineTextureUnits.hpp"
#include "../rhi/GfxEnums.hpp"
#include "../../math/Math.hpp"

namespace esengine {

/** @brief One draw's shapes, laid out as the texels they are written as. */
struct MorphConstants {
    /// x = live shapes below, y = vertices, z = texels one vertex occupies (2
    /// where the targets bend normals), w = the delta texture's width.
    glm::vec4 info{0.0f};
    /// x = which target, y = how far towards it. Only the first `info.x` are written.
    glm::vec4 shape[MESH_MAX_ACTIVE_MORPHS];
};

static_assert(sizeof(MorphConstants) == 16 + MESH_MAX_ACTIVE_MORPHS * 16,
              "MorphConstants must be a tight run of texels");

}  // namespace esengine
