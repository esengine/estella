// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    World.hpp
 * @brief   The context every System::update receives: registry, services, frame time.
 */
#pragma once

#include "Types.hpp"
#include "ServiceRegistry.hpp"

namespace esengine {

namespace ecs {
class Registry;
}

struct World {
    ecs::Registry& registry;
    ServiceRegistry& services;
    f32 deltaTime;                 ///< Seconds since last frame

    template<typename T>
    T& require() { return services.require<T>(); }
};

}  // namespace esengine
