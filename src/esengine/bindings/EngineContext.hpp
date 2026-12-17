// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once


#include "../core/Types.hpp"
#include "../core/ServiceRegistry.hpp"
#include "../core/EstellaContext.hpp"

namespace esengine {

/** @brief Process default EstellaContext, used when no context is installed. */
class EngineContext {
public:
    static EngineContext& instance();

    EngineContext(const EngineContext&) = delete;
    EngineContext& operator=(const EngineContext&) = delete;

    EstellaContext& context() { return context_; }

    ServiceRegistry& services() { return context_.services(); }

    template<typename T>
    T& require() { return context_.require<T>(); }

    template<typename T>
    T* tryGet() { return context_.tryGet<T>(); }

    EngineState& state() { return context_.state(); }
    const EngineState& state() const { return context_.state(); }

    void shutdown() { context_.shutdown(); }

private:
    EngineContext() = default;
    ~EngineContext() = default;

    EstellaContext context_;
};

}  // namespace esengine

