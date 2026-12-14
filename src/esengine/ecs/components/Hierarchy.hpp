// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Hierarchy.hpp
 * @brief   Parent and Children components.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"

#include <vector>

namespace esengine::ecs {

// =============================================================================
// Parent Component
// =============================================================================

/** @brief Link to the parent; kept with the parent's Children. */
ES_COMPONENT(stability=public)
struct Parent {
    /** @brief Parent entity ID */
    ES_PROPERTY(entity_ref)
    Entity entity = INVALID_ENTITY;

    Parent() = default;
    explicit Parent(Entity e) : entity(e) {}
};

// =============================================================================
// Children Component
// =============================================================================

/**
 * @brief Children list component
 *
 * @details Stores references to all child entities. Maintained in sync
 *          with Parent components by the hierarchy management system.
 */
ES_COMPONENT(stability=public)
struct Children {
    /** @brief List of child entity IDs */
    ES_PROPERTY(entity_ref)
    std::vector<Entity> entities;

    Children() = default;

    /**
     * @brief Check if entity has any children
     * @return true if has children
     */
    [[nodiscard]] bool empty() const { return entities.empty(); }

    /**
     * @brief Get number of children
     * @return Child count
     */
    [[nodiscard]] usize count() const { return entities.size(); }

    /// Compared member by member: what the change audit checks a write of this component against (Registry::auditChanges).
    bool operator==(const Children&) const = default;
};

}  // namespace esengine::ecs
