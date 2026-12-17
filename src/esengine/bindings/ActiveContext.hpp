// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once


#include "../core/EstellaContext.hpp"
#include "EngineContext.hpp"

namespace esengine {

/** @brief The installed engine context, or null; read it through activeCtx. */
inline EstellaContext* g_activeContext = nullptr;
#ifdef ES_RENDER_THREADS
inline thread_local EstellaContext* renderOwnerContext = nullptr;
#endif

/**
 * @brief The engine context every binding routes through.
 * @details Falls back to the process default context when none is installed, so
 *          headless tools that never call initRenderer still run UI layout and
 *          hit-tests. The fallback is not a privileged singleton.
 */
inline EstellaContext& activeCtx() {
#ifdef ES_RENDER_THREADS
    if (renderOwnerContext) return *renderOwnerContext;
#endif
    return g_activeContext ? *g_activeContext : EngineContext::instance().context();
}

inline bool startRenderThread(EstellaContext& context, const char* canvas = nullptr) {
#ifdef ES_RENDER_THREADS
    auto& queue = context.renderThread();
    if (!queue.start(canvas)) return false;
    queue.invoke([&] { renderOwnerContext = &context; });
    return true;
#else
    (void)context;
    (void)canvas;
    return false;
#endif
}

}  // namespace esengine

