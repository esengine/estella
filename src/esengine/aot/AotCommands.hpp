// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotCommands.hpp
 * @brief   Applies the command records a compiled system wrote, after the call.
 *
 * Separate from `AotHost.hpp` because applying needs the Registry, and that
 * header stays engine-free so a harness can use it without linking the engine.
 */
#pragma once

#include <cstdint>
#include <span>

#include "esengine/aot/estella_abi.h"
#include "esengine/ecs/Entity.hpp"
#include "esengine/ecs/Registry.hpp"

namespace esengine::aot {

/**
 * Returns how many records it did not know rather than dropping them silently.
 * A nonzero result means this host is older than the module it loaded.
 */
inline std::uint32_t applyCommands(ecs::Registry& registry, std::span<const EsCmd> cmds) {
    std::uint32_t unknown = 0;
    for (const EsCmd& cmd : cmds) {
        switch (cmd.kind) {
        case ES_CMD_DESPAWN:
            // `a` is the raw entity, as every address-free record carries it.
            registry.destroy(Entity::fromRaw(cmd.a));
            break;
        default:
            ++unknown;
            break;
        }
    }
    return unknown;
}

}  // namespace esengine::aot
