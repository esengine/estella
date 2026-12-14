// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ShadowCaster2D.hpp
 * @brief   A 2D shadow occluder: its outline or box, drawn per light into a screen mask that Lit reads.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"
#include "../../math/Math.hpp"

#include <vector>

namespace esengine::ecs {

/**
 * @brief A 2D shadow occluder. The box is centred on the entity's world position and
 *        turns with it; its size is its own, which is how a collider is placed too.
 */
ES_COMPONENT(renderable=enabled)
struct ShadowCaster2D {
    /** @brief Occluder box size in world units (full width/height; centered on the Transform).
     *         Ignored by a caster that carries a @ref path. */
    ES_PROPERTY(animatable, min=0, tooltip="Occluder box size in world units (centred on the entity, turning with it). Unused when the caster has an outline.")
    glm::vec2 size{32.0f, 32.0f};

    /** @brief Outline points (3+) in local units, or empty for the box. */
    ES_PROPERTY()
    std::vector<glm::vec2> path;

    /**
     * @brief Whether its own shape lies in its shadow. Off (the default), the shadow starts at the edges facing away from
     *        each light, so a wall sprite on the entity stays lit on the side the light falls on.
     */
    ES_PROPERTY(optional, tooltip="Its own shape lies in its shadow. Off: the shadow starts behind the shape, so the sprite it outlines stays lit.")
    bool selfShadow{false};

    /** @brief Disabled casters are skipped during collection. */
    ES_PROPERTY()
    bool enabled{true};

    /// Compared member by member: what the change audit checks a write of this component against (Registry::auditChanges).
    bool operator==(const ShadowCaster2D&) const = default;
};

}  // namespace esengine::ecs
