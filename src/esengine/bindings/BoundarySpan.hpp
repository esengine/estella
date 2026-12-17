// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    BoundarySpan.hpp
 * @brief   Always-on validation for JS-supplied pointer+length pairs at the WASM boundary.
 * @details A wrong count or a 0 pointer from JS would read garbage or corrupt engine
 *          state. These checks stay on in release; on failure they log and return
 *          nullptr so the entry point degrades instead of hitting UB.
 */
#pragma once

#include "../core/Types.hpp"

#ifdef __EMSCRIPTEN__
#include <emscripten/heap.h>
#endif

#include <cstdint>
#include <cstdio>

namespace esengine {

namespace detail {
#ifndef __EMSCRIPTEN__
// The native host's heap arena that JS buffers live in; zero until registered.
inline uintptr_t g_boundaryBase = 0;
inline usize g_boundarySize = 0;
#endif

/** Whether [ptr, ptr+bytes) is inside the memory JS can legitimately address.
 *  Reports the region it checked against, so a rejection names what it compared. */
inline bool boundaryContains(uintptr_t ptr, u64 bytes, uintptr_t* base, u64* size) {
#ifdef __EMSCRIPTEN__
    *base = 0;
    *size = static_cast<u64>(emscripten_get_heap_size());
#else
    *base = g_boundaryBase;
    *size = static_cast<u64>(g_boundarySize);
    if (*size == 0) {
        // No host region registered: only the null and overflow checks apply.
        return true;
    }
#endif
    if (static_cast<u64>(ptr) < static_cast<u64>(*base)) return false;
    const u64 offset = static_cast<u64>(ptr) - static_cast<u64>(*base);
    return offset <= *size && bytes <= *size - offset;
}
}  // namespace detail

#ifndef __EMSCRIPTEN__
/** @brief Declare the region a native host lets JS address (its heap arena). */
inline void setBoundaryRegion(uintptr_t base, usize size) {
    detail::g_boundaryBase = base;
    detail::g_boundarySize = size;
}
#endif

/**
 * @brief Validates a JS-supplied pointer to @p count elements of T; nullptr when invalid.
 * @note Errors go to stderr, not the engine Log: side modules (physics) share this
 *       header and do not link the Log implementation.
 */
template <typename T>
inline const T* boundarySpan(uintptr_t ptr, u64 count, const char* what) {
    if (ptr == 0) {
        std::fprintf(stderr, "[boundary] %s: null buffer pointer; rejected\n", what);
        return nullptr;
    }
    const u64 bytes = count * static_cast<u64>(sizeof(T));
    if (count != 0 && bytes / count != sizeof(T)) {
        std::fprintf(stderr, "[boundary] %s: byte size overflows (count %llu); rejected\n",
                     what, static_cast<unsigned long long>(count));
        return nullptr;
    }
    uintptr_t base = 0;
    u64 size = 0;
    if (!detail::boundaryContains(ptr, bytes, &base, &size)) {
        std::fprintf(stderr,
                     "[boundary] %s: span [%llu + %llu bytes] leaves the heap "
                     "(%llu bytes at %llu); rejected\n",
                     what, static_cast<unsigned long long>(ptr),
                     static_cast<unsigned long long>(bytes),
                     static_cast<unsigned long long>(size),
                     static_cast<unsigned long long>(base));
        return nullptr;
    }
    return reinterpret_cast<const T*>(ptr);
}

template <typename T>
inline T* boundarySpanMut(uintptr_t ptr, u64 count, const char* what) {
    return const_cast<T*>(boundarySpan<T>(ptr, count, what));
}

}  // namespace esengine
