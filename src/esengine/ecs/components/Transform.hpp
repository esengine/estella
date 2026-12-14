// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Transform.hpp
 * @brief   Local transform and system-computed world transform, with quaternions.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"
#include "../../math/Math.hpp"

#include <cstring>
#include <limits>

namespace esengine::ecs {

/** @brief Local position, rotation, scale; TransformSystem computes the world ones each frame. */
ES_COMPONENT(stability=public)
struct Transform {
    ES_PROPERTY(animatable, anim_override, replicated, tooltip="Local position in world units, relative to the parent.")
    glm::vec3 position{0.0f, 0.0f, 0.0f};

    ES_PROPERTY(animatable, anim_override, replicated, tooltip="Local rotation in degrees, applied X then Y then Z. 2D content turns about Z alone.")
    glm::quat rotation{1.0f, 0.0f, 0.0f, 0.0f};

    ES_PROPERTY(animatable, anim_override, replicated, tooltip="Local scale per axis (1 = original size; negative flips).")
    glm::vec3 scale{1.0f, 1.0f, 1.0f};

    ES_PROPERTY(readonly)
    glm::vec3 worldPosition{0.0f, 0.0f, 0.0f};

    ES_PROPERTY(readonly)
    glm::quat worldRotation{1.0f, 0.0f, 0.0f, 0.0f};

    ES_PROPERTY(readonly)
    glm::vec3 worldScale{1.0f, 1.0f, 1.0f};

    // Beside the world fields, ahead of the matrix: composition sets it with every world transform it writes, and here it sits
    // in the cache line it already wrote, not in a line of the matrix that a root never reads.
    bool decomposed_ = true;
    glm::mat4 cachedMatrix_{std::numeric_limits<f32>::quiet_NaN()};
    // Translation left after rounding the composed matrix. Read it only after subtracting the render origin.
    glm::vec3 worldPositionLow_{0.0f};

    void ensureDecomposed() {
        if (!decomposed_) {
            math::decompose(cachedMatrix_, worldPosition, worldRotation, worldScale);
            decomposed_ = true;
        }
    }

    /**
     * @brief What the change audit takes as unchanged since @p kept (Registry::auditChanges).
     * @details The local fields and the world matrix, bit for bit. The world fields too, except where they were filled in since:
     *          ensureDecomposed() reads them out of a matrix that did not change, which is a read made lazily, not a write.
     *          Fields that differ under the same matrix, both already filled, were written.
     */
    bool auditSame(const Transform& kept) const {
        const auto same = [](const auto& a, const auto& b) { return std::memcmp(&a, &b, sizeof(a)) == 0; };
        if (!same(position, kept.position) || !same(rotation, kept.rotation) || !same(scale, kept.scale)
            || !same(cachedMatrix_, kept.cachedMatrix_) || !same(worldPositionLow_, kept.worldPositionLow_)) {
            return false;
        }
        if (!decomposed_ || !kept.decomposed_) return true;
        return same(worldPosition, kept.worldPosition) && same(worldRotation, kept.worldRotation)
            && same(worldScale, kept.worldScale);
    }

    Transform() = default;

    explicit Transform(const glm::vec3& pos) : position(pos) {}

    Transform(const glm::vec3& pos, const glm::quat& rot)
        : position(pos), rotation(rot) {}

    Transform(const glm::vec3& pos, const glm::quat& rot, const glm::vec3& scl)
        : position(pos), rotation(rot), scale(scl) {}
};

struct TransformDirty {};

struct TransformStatic {};

}  // namespace esengine::ecs
