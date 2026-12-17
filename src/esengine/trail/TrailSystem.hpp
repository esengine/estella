// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TrailSystem.hpp
 * @brief   Records each TrailRenderer's world position history for TrailPlugin to draw.
 *
 * The history lives here, not on the component, so scene serialization never sees
 * it. The render plugin only reads it.
 */
#pragma once

#include "../core/Types.hpp"
#include "../math/Math.hpp"
#include "../ecs/RegistrySystems.hpp"
#include "../ecs/components/Transform.hpp"
#include "../ecs/components/TrailRenderer.hpp"

#include <deque>
#include <unordered_map>

namespace esengine::ecs { class TransformSystem; }

namespace esengine::trail {

struct TrailPoint {
    glm::dvec3 position{0.0};
    f32 birth_time = 0.0f;  ///< Value of TrailSystem::now() when recorded.
};

/** @brief Front is the oldest point (the tail). */
struct TrailState {
    std::deque<TrailPoint> points;
};

class TrailSystem : public ecs::RegistrySystem {
public:
    TrailSystem() = default;

    void update(ecs::Registry& registry, f32 dt, ecs::TransformSystem* transforms = nullptr);

    void clear(Entity entity);

    /** Monotonic seconds; every point's age is measured against it. */
    f32 now() const { return time_; }

    const TrailState* getState(Entity entity) const;

private:
    f32 time_ = 0.0f;
    std::unordered_map<Entity, TrailState> states_;
    void onEntityDestroyed(Entity entity) override { clear(entity); }
    void onRegistryCleared() override { states_.clear(); }
};

}  // namespace esengine::trail
