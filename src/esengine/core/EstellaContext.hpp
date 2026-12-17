// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    EstellaContext.hpp
 * @brief   One engine instance: owns its device, renderer and logic systems.
 */
#pragma once

#include "Types.hpp"
#include "ServiceRegistry.hpp"
#include "../renderer/frame/RenderThread.hpp"
#include "../bindings/EngineState.hpp"

namespace esengine {

class GfxDevice;

class EstellaContext {
public:
    EstellaContext();
    ~EstellaContext();

    EstellaContext(const EstellaContext&) = delete;
    EstellaContext& operator=(const EstellaContext&) = delete;

    /**
     * Web builds only: makes the WebGL context current and runs on a GLDevice.
     * Borrows the handle; its owner must keep it registered until shutdown.
     */
    bool init(int webglContextHandle);

    /** Adopt a WebGL handle only when its creator explicitly transfers ownership. */
    bool init(int webglContextHandle, bool ownsContext);

    /**
     * Takes a ready device (e.g. a WebGPUDevice with its surface configured).
     * The platform edge chooses the backend, so this class has no backend code.
     */
    bool init(Unique<GfxDevice> device);

    void shutdown();

    bool isInitialized() const { return state_.initialized; }

    RenderThread& renderThread() { return render_thread_; }

    ServiceRegistry& services() { return services_; }

    template<typename T>
    T& require() { return services_.require<T>(); }

    template<typename T>
    T* tryGet() { return services_.getService<T>(); }

    EngineState& state() { return state_; }
    const EngineState& state() const { return state_; }

private:
    void initSubsystems(Unique<GfxDevice> gfxDevice);
    /**
     * Registers the GPU-independent systems (Transform/UI/Tween/Tilemap, random).
     * The constructor calls it so headless apps that never init() have them, and
     * initSubsystems calls it again after a shutdown() cleared them. Idempotent.
     */
    void registerLogicSystems();

    ServiceRegistry services_;
    EngineState state_;
    RenderThread render_thread_;
};

}  // namespace esengine
