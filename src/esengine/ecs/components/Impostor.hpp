// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Impostor.hpp
 * @brief   Multi-angle pictures of a mesh drawn in its place once small.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"

namespace esengine::ecs {

/**
 * @brief Draws an impostor card once the object covers less than @ref screenSize of the view.
 *
 * @details Atlas of frames x frames views, shared per mesh and material; lighting is baked in, no shadows.
 */
ES_COMPONENT(stability=beta)
struct Impostor {
    /** @brief Fraction of the viewport height below which the card replaces the mesh. */
    ES_PROPERTY(min=0, max=1, tooltip="Screen height fraction below which the card replaces the mesh.")
    f32 screenSize{0.06f};

    /** @brief Directions along each side of the atlas: frames x frames pictures in all. */
    ES_PROPERTY(min=2, max=16, step=1, tooltip="Pictures along each side of the atlas (frames x frames in all). More is smoother as the view goes round, and smaller each.")
    i32 frames{8};

    /** @brief The atlas's side in pixels. */
    ES_PROPERTY(min=128, max=4096, step=128, tooltip="The atlas's side in pixels; each picture is this divided by frames.")
    i32 resolution{1024};

    ES_PROPERTY(tooltip="Off: the mesh is always drawn as itself.")
    bool enabled{true};

    Impostor() = default;
};

}  // namespace esengine::ecs
