// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../../core/Types.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace esengine::mip {

inline f64 srgbToLinear(f64 value) {
    return value <= 0.04045 ? value / 12.92 : std::pow((value + 0.055) / 1.055, 2.4);
}

struct MipSrgbTables {
    static constexpr u32 bins = 4096;
    std::array<f64, 256> linear{};
    std::array<f64, 255> nextCode{};
    std::array<u8, bins + 1> codes{};

    MipSrgbTables() {
        for (u32 i = 0; i < linear.size(); ++i) linear[i] = srgbToLinear(i / 255.0);
        for (u32 i = 0; i < nextCode.size(); ++i) nextCode[i] = srgbToLinear((i + 0.5) / 255.0);
        u32 code = 0;
        for (u32 i = 0; i <= bins; ++i) {
            const f64 value = i / static_cast<f64>(bins);
            while (code < nextCode.size() && value >= nextCode[code]) ++code;
            codes[i] = static_cast<u8>(code);
        }
    }

    u8 encode(f64 value) const {
        // A bin spans less than one sRGB byte, even at the steepest part of the transfer curve.
        // The exact threshold for the next byte resolves the boundary inside that bin.
        const u32 bin = std::min(bins, static_cast<u32>(value * bins));
        const u8 code = codes[bin];
        return static_cast<u8>(code + (code < 255 && value >= nextCode[code]));
    }
};

inline const MipSrgbTables& mipSrgbTables() {
    static const MipSrgbTables tables;
    return tables;
}

struct MipAxisFootprint {
    u32 first;
    u32 count;
    std::array<u32, 3> weights;
};

inline void mipAxisFootprints(u32 source, std::vector<MipAxisFootprint>& footprints) {
    const u32 dest = std::max(1u, source / 2);
    footprints.resize(dest);
    for (u32 i = 0; i < dest; ++i) {
        const u32 low = i * source, high = low + source;
        const u32 first = low / dest, end = (high + dest - 1) / dest;
        MipAxisFootprint& footprint = footprints[i];
        footprint.first = first;
        footprint.count = end - first;
        for (u32 j = first; j < end; ++j) {
            footprint.weights[j - first] = std::min(high, (j + 1) * dest) - std::max(low, j * dest);
        }
    }
}

template<u32 Channels, bool Srgb, u32 Taps = 0>
void filterByteMipFootprint(const u8* source, u32 width, u32 height, u8* dest,
                            const std::vector<MipAxisFootprint>& columns, const std::vector<MipAxisFootprint>& rows) {
    const MipSrgbTables* srgb = nullptr;
    if constexpr (Srgb) srgb = &mipSrgbTables();
    const f64 area = Taps == 2 ? 4.0 : static_cast<f64>(width) * height;
    for (const auto& y : rows) for (const auto& x : columns) {
        std::array<f64, Channels> sums{};
        for (u32 row = 0; row < (Taps ? Taps : y.count); ++row) {
            const auto* texel = source + (static_cast<usize>(y.first + row) * width + x.first) * Channels;
            for (u32 col = 0; col < (Taps ? Taps : x.count); ++col, texel += Channels) {
                const u32 weight = Taps == 2 ? 1u : x.weights[col] * y.weights[row];
                for (u32 k = 0; k < Channels; ++k) sums[k] += (Srgb && k < 3 ? srgb->linear[texel[k]] : texel[k]) * weight;
            }
        }
        for (u32 k = 0; k < Channels; ++k) {
            const f64 value = sums[k] / area;
            *dest++ = Srgb && k < 3 ? srgb->encode(value) : static_cast<u8>(value + 0.5);
        }
    }
}

template<u32 Channels, bool Srgb>
void filterByteMip(const u8* source, u32 width, u32 height, u8* dest,
                   const std::vector<MipAxisFootprint>& columns, const std::vector<MipAxisFootprint>& rows) {
    // Halving an even extent always covers two samples. An odd extent greater than one
    // always covers three. Specialize the square footprints so the hot loops can unroll.
    if (columns.front().count == 2 && rows.front().count == 2) {
        filterByteMipFootprint<Channels, Srgb, 2>(source, width, height, dest, columns, rows);
    } else if (columns.front().count == 3 && rows.front().count == 3) {
        filterByteMipFootprint<Channels, Srgb, 3>(source, width, height, dest, columns, rows);
    } else {
        filterByteMipFootprint<Channels, Srgb>(source, width, height, dest, columns, rows);
    }
}

} // namespace esengine::mip
