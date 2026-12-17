// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../core/Types.hpp"

namespace esengine {

struct Padding {
    f32 left{0.0f};
    f32 top{0.0f};
    f32 right{0.0f};
    f32 bottom{0.0f};
};

/**
 * @brief A CSS-style length: `value` interpreted per `unit`, so one field can be
 *        pixels, a percentage of the parent, or content-driven. Kept a flat POD
 *        so EHT codegen serializes it as a registered custom struct. `unit`
 *        mirrors the TS `DimensionUnit` enum.
 */
struct Dimension {
    f32 value{0.0f};
    u8 unit{0};  // 0=Px, 1=Percent, 2=Auto
};

}  // namespace esengine
