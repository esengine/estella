// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    DrawnViews.hpp
 * @brief   Which world's camera each view is, so that what a frame keeps for a view goes when its camera does.
 */
#pragma once

#include "../../ecs/RegistrySystems.hpp"

#include <algorithm>
#include <vector>

namespace esengine {

/**
 * @details A view's id is its camera's entity. Whatever is still filed under the id of a camera that went is out of reach, until a
 *          thousand entities later the id comes round again and finds it. A view of the host's own (the editor's, a preview's) is no
 *          entity and stays.
 */
class DrawnViews {
public:
    /** @p view is drawn from @p registry this frame. */
    void drawn(ecs::Registry& registry, u32 view) {
        if (!registry.valid(Entity::fromRaw(view))) return;
        auto world = worlds_.forRegistry(registry, [this] { return makeShared<World>(gone_); });
        if (std::find(world->views.begin(), world->views.end(), view) == world->views.end()) world->views.push_back(view);
    }

    /** Calls @p forget with every view whose camera, or whose world, went since the last time. */
    template <typename Forget>
    void drain(Forget&& forget) {
        for (const u32 view : *gone_) forget(view);
        gone_->clear();
    }

private:
    using Views = std::vector<u32>;

    struct World : ecs::RegistrySystem {
        explicit World(Shared<Views> out) : gone(std::move(out)) {}
        ~World() override { leaveAll(); }

        void onEntityDestroyed(Entity entity) override {
            const auto it = std::find(views.begin(), views.end(), entity.raw);
            if (it == views.end()) return;
            gone->push_back(*it);
            views.erase(it);
        }
        void onRegistryCleared() override { leaveAll(); }

        void leaveAll() {
            gone->insert(gone->end(), views.begin(), views.end());
            views.clear();
        }

        Views views;
        Shared<Views> gone;
    };

    Shared<Views> gone_ = makeShared<Views>();
    ecs::RegistrySystems<World> worlds_;
};

}  // namespace esengine
