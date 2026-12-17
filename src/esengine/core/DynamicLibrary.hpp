// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    DynamicLibrary.hpp
 * @brief   Open a shared library and take a symbol out of it.
 *
 *
 * One copy, so callers cannot drift apart about `RTLD_LOCAL` or a null handle.
 * Header-only and free of the engine, so a host, harness or tool links nothing.
 * It neither throws nor logs: what a failed open means is the caller's (a
 * missing Steam library is optional, a missing systems module is fatal).
 */
#pragma once

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
// Otherwise min/max arrive as macros and break numeric_limits<T>::max() in
// every includer, with the error reported there, not here.
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <windows.h>
#else
#  include <dlfcn.h>
#endif

namespace esengine::core {

/** A loaded library, or nullptr. A leaf name is searched the platform's way,
 *  which is rarely what a caller wants: pass an absolute path. */
inline void* openLibrary(const char* path) {
#if defined(_WIN32)
    return reinterpret_cast<void*>(::LoadLibraryA(path));
#else
    // LOCAL, so a symbol here cannot satisfy an unrelated lookup elsewhere.
    return ::dlopen(path, RTLD_LAZY | RTLD_LOCAL);
#endif
}

/** Safe on nullptr. */
inline void closeLibrary(void* handle) {
    if (handle == nullptr) return;
#if defined(_WIN32)
    ::FreeLibrary(reinterpret_cast<HMODULE>(handle));
#else
    ::dlclose(handle);
#endif
}

/** nullptr when missing, and for a null handle, so a failed open needs no second branch. */
inline void* librarySymbol(void* handle, const char* name) {
    if (handle == nullptr) return nullptr;
#if defined(_WIN32)
    return reinterpret_cast<void*>(::GetProcAddress(reinterpret_cast<HMODULE>(handle), name));
#else
    return ::dlsym(handle, name);
#endif
}

}  // namespace esengine::core
