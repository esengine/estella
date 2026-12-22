// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    FreeRanges.hpp
 * @brief   The free ranges of a store handed out in runs: a mesh page's vertices, the resident instance records.
 */
#pragma once

#include "Types.hpp"

#include <algorithm>
#include <utility>
#include <vector>

namespace esengine {

/** First-fit free ranges, in elements, kept sorted and merged. */
struct FreeRanges {
    std::vector<std::pair<u32, u32>> ranges;  // at, size

    bool take(u32 n, u32& at) {
        for (usize i = 0; i < ranges.size(); ++i) {
            if (ranges[i].second < n) continue;
            at = ranges[i].first;
            ranges[i].first += n;
            ranges[i].second -= n;
            if (ranges[i].second == 0) ranges.erase(ranges.begin() + static_cast<std::ptrdiff_t>(i));
            return true;
        }
        return false;
    }

    /** Whether take(@p n) would find room. */
    bool fits(u32 n) const {
        return std::any_of(ranges.begin(), ranges.end(), [n](const auto& range) { return range.second >= n; });
    }

    void give(u32 at, u32 n) {
        if (n == 0) return;
        auto it = std::lower_bound(ranges.begin(), ranges.end(), std::make_pair(at, 0u));
        it = ranges.insert(it, {at, n});
        auto next = it + 1;
        if (next != ranges.end() && it->first + it->second == next->first) {
            it->second += next->second;
            ranges.erase(next);
        }
        if (it != ranges.begin()) {
            auto prev = it - 1;
            if (prev->first + prev->second == it->first) {
                prev->second += it->second;
                ranges.erase(it);
            }
        }
    }
};

}  // namespace esengine
