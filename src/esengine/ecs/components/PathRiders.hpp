// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PathRiders.hpp
 * @brief   Says a MeshRenderer is drawn once for each item of a set of path traffic.
 */
#pragma once

#include "../../core/TexelMirror.hpp"
#include "../../core/Types.hpp"
#include "../../math/Math.hpp"

#include <vector>

namespace esengine::traffic {

/** The table a world's traffic is written in, and the time its picture is of. */
struct TrafficTable {
    Shared<TexelMirror> texels = makeShared<TexelMirror>();
    f64 clock = 0.0;
};

/** Items drawn together: one mesh, side by side in the table. */
struct RiderSet {
    struct Box { glm::vec3 lo{0.0f}, hi{0.0f}; };

    Shared<const TrafficTable> table;
    u32 first = 0;
    u32 count = 0;
    /// Where its items may be, in the paths' space: a box for each path they have been on, for as long as there is that path, and the
    /// one round all of them. They do not follow the items: what is fitted to them stays put while these come and go.
    std::vector<Box> boxes;
    Box bounds;
};

}  // namespace esengine::traffic

namespace esengine::ecs {

/**
 * @brief The items the entity's mesh is drawn for (PathTraffic writes them; not a component a scene can hold).
 * @details Its Transform places the paths. A MeshInstances beside it gives the levels of detail and how far they are drawn, both
 *          chosen for the set as a whole.
 */
struct PathRiders {
    Shared<const traffic::RiderSet> set;
    /// From the mesh's space to an item's: how it lies on the path.
    glm::mat4 local{1.0f};
};

}  // namespace esengine::ecs
