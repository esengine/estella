// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    SortingGroup.hpp
 * @brief   A subtree that sorts as one unit: members' `order` is within the group, the group's layer and order
 *          outward.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"

namespace esengine::ecs {

/**
 * @brief One sorting identity for an entity and everything under it.
 */
ES_COMPONENT(stability=beta)
struct SortingGroup {
    /** @brief The sorting layer the whole group presents outward. */
    ES_PROPERTY(step=1, enum_source=sortingLayers,
                tooltip="Sorting layer for the entire group — members no longer state their own.")
    i32 layer{0};

    /** @brief Where the group sits inside that layer; higher draws on top. */
    ES_PROPERTY(step=1, min=-128, max=127,
                tooltip="Draw order of the whole group inside its sorting layer — higher draws on top.")
    i32 order{0};

    /** @brief A disabled group is not a group: members sort on their own again. */
    ES_PROPERTY()
    bool enabled{true};
};

}  // namespace esengine::ecs
