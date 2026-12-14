// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../../core/Types.hpp"
#include "./TextVertexFormat.hpp"
#include <glm/glm.hpp>

namespace esengine {

inline constexpr i32 BATCH_SLOT_BITS = 3;
/// texIndex bits: draw every other pixel in a checkerboard, at full colour (ImmediateDraw::setDither), and which half —
/// the two halves together cover every pixel once. Above the glyph modes.
inline constexpr i32 BATCH_DITHER_BIT = 1 << 8;
inline constexpr i32 BATCH_DITHER_PHASE_BIT = 1 << 9;

inline i32 batchGlyphModeBits(TextGlyphMode mode) {
    return static_cast<i32>(mode) << BATCH_SLOT_BITS;
}

inline f32 withTextureSlot(f32 texIndex, i32 slot) {
    return static_cast<f32>(((static_cast<i32>(texIndex) >> BATCH_SLOT_BITS) << BATCH_SLOT_BITS) | slot);
}

/** @brief A batch stream vertex. `position.z` is world z and must agree with `BatchDrawKey::depth` on order. */
struct BatchVertex {
    glm::vec3 position;
    u32 color;
    glm::vec2 texCoord;
    f32 texIndex = 0.0f;
    // SDF edge dilation in atlas units (0.5 = one spread) for outlines; 0 for everything else.
    f32 sdfBias = 0.0f;
};

inline u32 packColor(f32 r, f32 g, f32 b, f32 a) {
    auto clamp = [](f32 v) -> u8 {
        return static_cast<u8>(std::min(std::max(v, 0.0f), 1.0f) * 255.0f + 0.5f);
    };
    return static_cast<u32>(clamp(r)) | (static_cast<u32>(clamp(g)) << 8)
         | (static_cast<u32>(clamp(b)) << 16) | (static_cast<u32>(clamp(a)) << 24);
}

inline u32 packColor(const glm::vec4& c) {
    return packColor(c.r, c.g, c.b, c.a);
}

}  // namespace esengine
