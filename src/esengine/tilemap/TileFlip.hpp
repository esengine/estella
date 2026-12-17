// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TileFlip.hpp
 * @brief   Tiled tile-flip → UV transform (single source, dependency-free).
 */
#pragma once

namespace esengine {
namespace tilemap {

/**
 * Maps a corner's (s,t) in [0,1]² to the texture (s,t) to sample. Diagonal first,
 * then H, then V, as Tiled encodes them, so its rotations come out as rotations:
 * 90° CW = H|D, 180° = H|V, 270° CW = V|D.
 */
inline void applyTileFlip(float& s, float& t, bool flipH, bool flipV, bool flipD) {
    if (flipD) { float tmp = s; s = t; t = tmp; }
    if (flipH) s = 1.0f - s;
    if (flipV) t = 1.0f - t;
}

}  // namespace tilemap
}  // namespace esengine
