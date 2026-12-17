// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

/**
 * @file    RandomSource.hpp
 * @brief   The engine's randomness, and the only place its seed lives.
 *
 * Seeded from the clock so an unconfigured game varies per run; reseeded to
 * reproduce one (a replay, a bug report, a pixel assertion). Each consumer takes
 * a named stream instead of sharing a generator, so adding an emitter does not
 * change what the AI rolls and a seed keeps its meaning as the engine grows.
 */

#include <chrono>
#include <random>
#include <string_view>

#include "Types.hpp"
#include "Hash.hpp"

namespace esengine {

class RandomSource {
public:
    RandomSource()
        : root_(static_cast<u32>(std::chrono::steady_clock::now().time_since_epoch().count())) {}

    explicit RandomSource(u32 root) : root_(root) {}

    /** Make every stream taken from here on reproduce from `root`. */
    void reseed(u32 root) { root_ = root; }

    u32 root() const { return root_; }

    /** An independent generator for `name`, the same one every time for a root. */
    std::mt19937 stream(std::string_view name) const {
        return std::mt19937(hash::fnv1a32(name) ^ root_);
    }

private:
    u32 root_;
};

/**
 * A seed the SDK sets before init, beside the colour space, so shaders and
 * spawns both see the run's configuration. EstellaContext adopts it on creation.
 */
void setPendingRandomSeed(u32 seed);
/** False when the run was never given one. */
bool takePendingRandomSeed(u32& out);

}  // namespace esengine
