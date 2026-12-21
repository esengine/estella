// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MeshUvDensity.hpp
 * @brief   How much texture a mesh's surface holds: UV units per world unit of its own surface.
 *
 * @details sqrt(UV area / surface area) over all triangles, so a texture `side` texels across puts `side * density`
 *          texels on a world unit; a view compares that with the pixels a world unit covers to choose a texture size. It is
 *          a mean over the whole mesh. 0 for a mesh without float positions and a float first UV set.
 *          Beside it, how long the mesh's triangles get, which the same walk of the same bytes answers.
 */
#pragma once

#include "../core/Types.hpp"
#include "../renderer/rhi/GfxEnums.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace esengine::resource {

inline f32 meshUvDensity(const u8* vertexBytes, usize vertexByteCount, u32 vertexStride,
                         u32 positionOffset, u32 uvOffset, const u32* indices, usize indexCount) {
    if (!vertexBytes || vertexStride == 0 || indexCount < 3) return 0.0f;
    const usize vertexCount = vertexByteCount / vertexStride;
    const auto read = [&](u32 vertex, u32 offset, u32 k) {
        f32 value = 0.0f;
        std::memcpy(&value, vertexBytes + static_cast<usize>(vertex) * vertexStride + offset + k * 4u, sizeof(f32));
        return value;
    };
    f64 world = 0.0, tex = 0.0;
    for (usize i = 0; i + 2 < indexCount; i += 3) {
        const u32 a = indices[i], b = indices[i + 1], c = indices[i + 2];
        if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue;
        const f32 ux = read(b, positionOffset, 0) - read(a, positionOffset, 0);
        const f32 uy = read(b, positionOffset, 1) - read(a, positionOffset, 1);
        const f32 uz = read(b, positionOffset, 2) - read(a, positionOffset, 2);
        const f32 vx = read(c, positionOffset, 0) - read(a, positionOffset, 0);
        const f32 vy = read(c, positionOffset, 1) - read(a, positionOffset, 1);
        const f32 vz = read(c, positionOffset, 2) - read(a, positionOffset, 2);
        const f64 cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
        world += std::sqrt(cx * cx + cy * cy + cz * cz) * 0.5;
        const f32 su = read(b, uvOffset, 0) - read(a, uvOffset, 0), sv = read(b, uvOffset, 1) - read(a, uvOffset, 1);
        const f32 tu = read(c, uvOffset, 0) - read(a, uvOffset, 0), tv = read(c, uvOffset, 1) - read(a, uvOffset, 1);
        tex += std::abs(static_cast<f64>(su) * tv - static_cast<f64>(sv) * tu) * 0.5;
    }
    return world > 0.0 ? static_cast<f32>(std::sqrt(tex / world)) : 0.0f;
}

/// The longest edge any triangle has, in the mesh's own units (Mesh::longestEdge).
inline f32 meshLongestEdge(const u8* vertexBytes, usize vertexByteCount, u32 vertexStride, u32 positionOffset,
                           const u32* indices, usize indexCount) {
    if (!vertexBytes || vertexStride == 0) return 0.0f;
    const usize vertexCount = vertexByteCount / vertexStride;
    f32 longest = 0.0f;
    for (usize i = 0; i + 2 < indexCount; i += 3) {
        f32 p[3][3];
        bool whole = true;
        for (usize k = 0; k < 3 && whole; ++k) {
            whole = indices[i + k] < vertexCount;
            if (whole) std::memcpy(p[k], vertexBytes + static_cast<usize>(indices[i + k]) * vertexStride + positionOffset, sizeof(p[k]));
        }
        if (!whole) continue;
        for (usize k = 0; k < 3; ++k) {
            const f32* a = p[k];
            const f32* b = p[(k + 1) % 3];
            const f32 x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
            longest = std::max(longest, x * x + y * y + z * z);
        }
    }
    return std::sqrt(longest);
}

}  // namespace esengine::resource
