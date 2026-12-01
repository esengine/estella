// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ThreadCpuTime.hpp
 * @brief   The CPU time the calling thread has run, in milliseconds.
 * @details Wall time cannot tell work from waiting: a present that took 9 ms may have spent them building the GPU's
 *          commands or blocked on the display, and only the first is a cost a lower render resolution cannot buy back.
 *          The thread's own CPU clock counts the work alone. Not every platform has a usable one (a browser has none,
 *          Windows' moves in scheduler ticks): there the answer is negative, and the caller reads that as "not known".
 */
#pragma once

#include "Types.hpp"

#if !defined(__EMSCRIPTEN__) && !defined(_WIN32)
#include <time.h>
#endif

namespace esengine {

/** CPU time run by the calling thread, in ms, or -1 where the platform keeps none. Only differences mean anything. */
inline f64 threadCpuMs() {
#if defined(__EMSCRIPTEN__)
    return -1.0;
#elif defined(_WIN32)
    // GetThreadTimes moves in scheduler ticks (about 15.6 ms), coarser than the frames it would measure: no answer is
    // better than one that reads 0 or a whole tick at random.
    return -1.0;
#else
    timespec now{};
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &now) != 0) return -1.0;
    return static_cast<f64>(now.tv_sec) * 1000.0 + static_cast<f64>(now.tv_nsec) / 1.0e6;
#endif
}

}  // namespace esengine
