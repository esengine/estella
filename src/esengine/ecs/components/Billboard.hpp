// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Billboard.hpp
 * @brief   A mesh that turns to whoever looks at it.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"

namespace esengine::ecs {

/// How a billboard is turned. ViewPlane lies flat in the view, like a particle; Upright turns about world up only, so a tree, a sign or a
/// character drawn on a card stays standing as the camera looks down on it.
ES_ENUM(stability=beta)
enum class BillboardMode : i32 {
    ViewPlane = 0,
    Upright = 1,
};

/**
 * @brief Turns the MeshRenderer to face each view (+Z to the viewer, +Y up).
 *
 * @details Per view, so the Transform is never written; shadow maps turn it to the light.
 */
ES_COMPONENT(stability=beta)
struct Billboard {
    ES_PROPERTY(enum=BillboardMode, tooltip="View plane lies flat in the view, like a particle. Upright turns about world up only, so it stays standing as the camera looks down.")
    i32 mode{static_cast<i32>(BillboardMode::ViewPlane)};

    ES_PROPERTY(tooltip="Off: the mesh keeps the entity's own rotation.")
    bool enabled{true};

    Billboard() = default;
};

}  // namespace esengine::ecs
