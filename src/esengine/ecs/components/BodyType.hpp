// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    BodyType.hpp
 * @brief   Static, kinematic or dynamic, shared by the 2D and 3D solvers.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"

namespace esengine::ecs {

ES_ENUM()
enum class BodyType : u8 {
    Static,
    Kinematic,
    Dynamic
};

}  // namespace esengine::ecs
