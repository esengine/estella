// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Revision.hpp
 * @brief   What a resource's content is, as a number that changes whenever it does.
 *
 * Meshes, materials, textures and probe grids take one when their content is made and whenever it changes; a reader
 * keeps it beside what it derived and redoes the work only when it moved. One counter for every kind, so a new resource
 * reusing a released one's memory or slot is never taken for it. Components use change stamps (Registry::changedSince).
 */
#pragma once

#include "Types.hpp"

#include <atomic>

namespace esengine {

/** A revision no content has had before. Never 0, which reads as "none". */
inline u64 nextRevision() {
    static std::atomic<u64> next{0};
    return ++next;
}

}  // namespace esengine
