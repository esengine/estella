// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderBackend.hpp
 * @brief   The graphics API a native host draws through, behind one seam.
 * @details Everything above this line is the same whichever API draws: the engine renders through GfxDevice, the frame
 *          ends with GfxDevice::present, a capture is a GfxDevice readback. What differs is only how a device comes to
 *          exist and how it is tied to the window — Dawn asks for an adapter and configures a swapchain, GLES creates an
 *          EGL context and a window surface — and that is all a backend is.
 *
 *          Which one a host uses is decided once, at boot (chooseGraphicsApi): a developer's override wins over the
 *          project's setting, which wins over the platform's default.
 */
#pragma once

#include <memory>
#include <string>
#include <string_view>

#include "esengine/core/Types.hpp"
#include "esengine/renderer/rhi/GfxDevice.hpp"
#include "esengine/renderer/webgpu/WebGPUDevice.hpp"

namespace eshost {

struct Platform;

/** The graphics APIs a native host can draw through. */
enum class GraphicsApi {
    WebGPU,   ///< Dawn, on the platform's own API: Vulkan, Metal, D3D12.
    GLES,     ///< OpenGL ES 3 through EGL, the engine's GLDevice (the WebGL2 backend on the platform's driver).
};

/** How the swapchain of a bound window is configured. */
struct SurfaceOptions {
    bool readback = false;   ///< A capture will read the frame (Shot.hpp); some APIs must be told up front.
    bool uncapped = false;   ///< Present as fast as frames come (Bench.hpp), not held to the display's rate.
};

class RenderBackend {
public:
    virtual ~RenderBackend() = default;

    virtual GraphicsApi api() const = 0;

    /** Bring the device up. Called once, on the thread that will draw, with the packaged game.config.json; false when
     *  the API is not available here. */
    virtual bool create(Platform& platform, std::string_view packagedConfig) = 0;

    /** The engine device, handed over once to EstellaContext::init. The backend keeps using it through device(). */
    virtual std::unique_ptr<esengine::GfxDevice> takeDevice() = 0;
    virtual esengine::GfxDevice& device() = 0;

    /** Tie the platform's current window to the device, at @p width x @p height pixels. Again on every new window. */
    virtual bool bindSurface(const esengine::WebGPUDevice::NativeSurface& window, esengine::u32 width,
                             esengine::u32 height, SurfaceOptions options) = 0;

    /** The window is going away: let go of everything that refers to it, before the OS destroys it. */
    virtual void releaseSurface() {}

    /** At the start of each frame, on the drawing thread: report what the API said since the last one (a lost device). */
    virtual void pollDeviceEvents() {}

    /** Whether this backend can draw on a thread of its own (threadedRendering). */
    virtual bool supportsRenderThread() const = 0;

    /** "Dawn / Vulkan", "OpenGL ES 3.2 / Adreno (TM) 512": which API and which GPU, for the boot record. */
    virtual std::string describe() const = 0;
};

/** Dawn, on @p platform's backend. */
std::unique_ptr<RenderBackend> makeDawnBackend();

#if defined(ES_NATIVE_GLES)
/** OpenGL ES 3 through EGL. Only where the engine carries GLDevice (ES_NATIVE_GLES). */
std::unique_ptr<RenderBackend> makeGlesBackend();
#endif

/** Whether this build can draw through @p api at all. */
bool graphicsApiBuilt(GraphicsApi api);

/**
 * The API this run draws through.
 *
 * The platform's default (Platform::defaultGraphicsApi: GLES on an Android below 12, WebGPU elsewhere) gives way to the
 * project's `nativeGraphics` in the packaged config, which gives way to a developer's override (Platform::
 * graphicsOverride: a system property on Android). An API this build does not carry is never chosen.
 */
GraphicsApi chooseGraphicsApi(Platform& platform, std::string_view packagedConfig);

/** "webgpu" / "gles", as the settings spell them. */
const char* graphicsApiName(GraphicsApi api);

}  // namespace eshost
