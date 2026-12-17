// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Types.hpp
 * @brief   Integer aliases, smart-pointer helpers, Entity and per-domain TypeIds.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include <atomic>
#include <cstdint>
#include <ostream>
#include <limits>
#include <memory>
#include <span>
#include <string>
#include <vector>

#include "PackedId.hpp"

namespace esengine {

// =============================================================================
// Integer Types
// =============================================================================

using u8 = std::uint8_t;
using u16 = std::uint16_t;
using u32 = std::uint32_t;
using u64 = std::uint64_t;

using i8 = std::int8_t;
using i16 = std::int16_t;
using i32 = std::int32_t;
using i64 = std::int64_t;

using f32 = float;
using f64 = double;

using usize = std::size_t;

// =============================================================================
// Smart Pointer Aliases
// =============================================================================

template<typename T>
using Unique = std::unique_ptr<T>;

template<typename T>
using Shared = std::shared_ptr<T>;

template<typename T>
using Weak = std::weak_ptr<T>;

template<typename T, typename... Args>
constexpr Unique<T> makeUnique(Args&&... args) {
    return std::make_unique<T>(std::forward<Args>(args)...);
}

template<typename T, typename... Args>
constexpr Shared<T> makeShared(Args&&... args) {
    return std::make_shared<T>(std::forward<Args>(args)...);
}

// =============================================================================
// Entity Types
// =============================================================================

/**
 * [generation(10) | index(22)] in a u32: up to 4,194,303 entities, and 1,023
 * generations before a recycled index wraps. The generation catches stale
 * handles. The packing lives in PackedId, which states why it is 32 bits.
 */
struct Entity {
    u32 raw;

    using Layout = PackedId<22, 10>;
    static constexpr u32 INDEX_BITS = Layout::INDEX_BITS;
    static constexpr u32 GEN_BITS = Layout::GEN_BITS;
    static constexpr u32 INDEX_MASK = Layout::INDEX_MASK;
    static constexpr u32 GEN_MASK = Layout::GEN_MASK;
    static constexpr u32 INVALID_RAW = 0xFFFFFFFF;

    constexpr Entity() : raw(INVALID_RAW) {}
    explicit constexpr Entity(u32 r) : raw(r) {}
    explicit constexpr operator u32() const { return raw; }

    constexpr u32 index() const { return Layout::indexOf(raw); }

    constexpr u32 generation() const { return Layout::generationOf(raw); }

    constexpr bool isValid() const { return raw != INVALID_RAW; }

    /** The raw packed value, as it crosses the FFI. */
    constexpr u32 id() const { return raw; }

    static constexpr Entity fromRaw(u32 v) { return Entity(v); }

    static constexpr Entity make(u32 idx, u32 gen) { return Entity(Layout::pack(idx, gen)); }

    constexpr bool operator==(Entity other) const { return raw == other.raw; }
    constexpr bool operator!=(Entity other) const { return raw != other.raw; }
};

static_assert(sizeof(Entity) == sizeof(u32), "Entity must be 4 bytes for FFI and dense array performance");

constexpr Entity INVALID_ENTITY{};

/** Marks an empty sparse-set slot. */
constexpr u32 INVALID_DENSE_INDEX = std::numeric_limits<u32>::max();

// =============================================================================
// Type ID System
// =============================================================================

using TypeId = u32;

namespace detail {
    /**
     * One counter per domain keeps each domain's ids dense and 0-based. The ECS
     * uses a component id as a `pools_` index and a per-entity mask bit, so ids
     * inflated by unrelated events or services would waste memory and could
     * overflow the 128-bit inline mask.
     */
    template<typename Domain>
    inline std::atomic<TypeId>& typeIdCounter() {
        static std::atomic<TypeId> counter{0};
        return counter;
    }

    template<typename Domain, typename T>
    inline TypeId domainTypeId() {
        static const TypeId id = typeIdCounter<Domain>().fetch_add(1, std::memory_order_relaxed);
        return id;
    }
}  // namespace detail

/** Each tag has its own TypeId sequence; use the typed helpers below. */
struct ComponentDomain {};
struct ServiceDomain {};

/** Dense 0-based id for a component type: its ECS pool index and mask bit. */
template<typename T>
inline TypeId componentTypeId() { return detail::domainTypeId<ComponentDomain, T>(); }

/** Dense 0-based id for a service type: its ServiceRegistry key. */
template<typename T>
inline TypeId serviceTypeId() { return detail::domainTypeId<ServiceDomain, T>(); }

// =============================================================================
// Span Types
// =============================================================================

template<typename T>
using ConstSpan = std::span<const T>;

inline std::ostream& operator<<(std::ostream& os, Entity e) {
    return os << e.raw;
}

}  // namespace esengine

using esengine::operator<<;

// =============================================================================
// std::hash specialization
// =============================================================================

template<>
struct std::hash<esengine::Entity> {
    std::size_t operator()(esengine::Entity e) const noexcept {
        return std::hash<esengine::u32>{}(e.raw);
    }
};
