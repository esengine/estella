// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    text/SdfGenerator.hpp
 * @brief   Signed distance field generation from an 8-bit alpha coverage bitmap.
 *
 * The runtime glyph atlas rasterizes glyphs with Canvas2D in TS and converts them here.
 * No GL or emscripten, so it stays unit-testable.
 */
#pragma once

#include "../core/Types.hpp"

namespace esengine::text {

/**
 * @brief Exact Felzenszwalb–Huttenlocher transform with fractional seeds from coverage
 *        (not thresholded), so magnified glyphs keep smooth edges.
 * @param out     128 is the edge, above is inside; `spread` pixels span half the byte
 *                range, as the SDF text shader expects.
 */
void sdfFromAlpha(const u8* alpha, u8* out, u32 width, u32 height, f32 spread);

}  // namespace esengine::text
