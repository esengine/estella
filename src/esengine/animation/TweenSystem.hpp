// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../core/Types.hpp"
#include "../ecs/RegistrySystems.hpp"
#include "TweenData.hpp"

#include <vector>

namespace esengine::animation {

class TweenSystem {
public:
    void update(ecs::Registry& registry, f32 deltaTime);

    Entity createTween(ecs::Registry& registry, Entity targetEntity,
                       TweenTarget property, f32 from, f32 to,
                       f32 duration, EasingType easing = EasingType::Linear);

    void cancelTween(ecs::Registry& registry, Entity tweenEntity);
    void cancelAllTweens(ecs::Registry& registry, Entity targetEntity);
    void pauseTween(ecs::Registry& registry, Entity tweenEntity);
    void resumeTween(ecs::Registry& registry, Entity tweenEntity);

private:
    static void applyValue(ecs::Registry& registry, const TweenData& tween, f32 value,
                           std::vector<Entity>& uiFlagged);
    f32 evaluateEasing(const TweenData& tween, f32 t);

    struct WorldState : ecs::RegistrySystem {
        std::vector<Entity> pendingRemove;
        // Clear these on this world's next update so layout can reclaim released axes.
        std::vector<Entity> uiFlagged;

        void onEntityDestroyed(Entity) override {}  // Lookups ignore destroyed entity handles.
        void onRegistryCleared() override { uiFlagged.clear(); }
    };
    ecs::RegistrySystems<WorldState> worlds_;
};

}  // namespace esengine::animation
