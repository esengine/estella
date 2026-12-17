// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PackedId.hpp
 * @brief   The one index+generation bit-packing, shared by Entity and resource::Handle.
 *
 * The id stays in a u32 so Entity is 4 bytes (dense arrays, cheap FFI), crosses
 * embind as a plain JS number, and fits box2d's 32-bit wasm32 body user-data.
 * Widening it is a deliberate, ABI-versioned change.
 */
#pragma once

#include <cstdint>

namespace esengine {

/** The index takes the low IndexBits, the reuse generation the GenBits above it. */
template <std::uint32_t IndexBits, std::uint32_t GenBits>
struct PackedId {
    static_assert(IndexBits + GenBits <= 32,
                  "PackedId index+generation must fit in a u32 (keeps the id 4 bytes, "
                  "a JS safe integer, and within box2d's 32-bit wasm32 user-data). "
                  "Widen the storage as a deliberate, ABI-versioned change instead.");
    static_assert(IndexBits > 0 && GenBits > 0, "both fields need at least one bit");

    static constexpr std::uint32_t INDEX_BITS = IndexBits;
    static constexpr std::uint32_t GEN_BITS = GenBits;
    static constexpr std::uint32_t INDEX_MASK = (std::uint32_t{1} << IndexBits) - 1;
    static constexpr std::uint32_t GEN_MASK = (std::uint32_t{1} << GenBits) - 1;

    static constexpr std::uint32_t maxIndex() { return INDEX_MASK; }
    static constexpr std::uint32_t maxGeneration() { return GEN_MASK; }

    static constexpr std::uint32_t indexOf(std::uint32_t raw) { return raw & INDEX_MASK; }
    static constexpr std::uint32_t generationOf(std::uint32_t raw) {
        return (raw >> IndexBits) & GEN_MASK;
    }
    /**
     * Out-of-range inputs are masked, not checked: callers that mint ids from
     * runtime values range-check the index first (Registry::activateIndex).
     */
    static constexpr std::uint32_t pack(std::uint32_t index, std::uint32_t generation) {
        return ((generation & GEN_MASK) << IndexBits) | (index & INDEX_MASK);
    }
};

}  // namespace esengine
