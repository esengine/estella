// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

namespace esengine {

inline constexpr char kMapScreenTexelWGSL[] = R"WGSL(
// The destination texel that contains the same pixel centre in screen space.
fn mapScreenTexel(p : vec2i, sourceSize : vec2i, destinationSize : vec2i) -> vec2i {
    return ((p * 2 + vec2i(1)) * destinationSize) / (sourceSize * 2);
}
)WGSL";

}  // namespace esengine
