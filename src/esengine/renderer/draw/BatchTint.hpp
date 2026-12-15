// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../rhi/ByteMipFilter.hpp"

namespace esengine {

// The batch stream carries sRGB bytes. Match the instanced shader's linear
// product, then encode once for transport. Callers keep their coverage rules.
inline u32 linearTintRgb(u32 color, u32 tint, const mip::MipSrgbTables& srgb) {
    const auto channel = [&](u32 shift) -> u32 {
        const u32 a = (color >> shift) & 255u;
        const u32 b = (tint >> shift) & 255u;
        return srgb.encode(srgb.linear[a] * srgb.linear[b]);
    };
    return channel(0) | (channel(8) << 8) | (channel(16) << 16);
}

}  // namespace esengine
