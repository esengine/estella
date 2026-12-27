// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    WebGPUDevice.cpp
 * @brief   WebGPU backend: surface, passes, pipelines, bind groups, draws and clear emulations.
 */
#include "WebGPUDevice.hpp"
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
#include "MetalComputeQueue.hpp"
#endif
#include "WebGPUMappings.hpp"
#include "../rhi/PixelUpload.hpp"
#include "../../core/Log.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../../core/ThreadCpuTime.hpp"
#include "../../core/Hash.hpp"

#include <algorithm>
#include <bit>
#include <chrono>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

namespace esengine {

using namespace webgpu;

namespace {
WGPUStringView sv(const char* text) {
    WGPUStringView view{};
    view.data = text;
    view.length = text ? std::strlen(text) : 0;
    return view;
}

std::string fromSv(const WGPUStringView& view) {
    if (!view.data) return {};
    return std::string(view.data,
                       view.length == WGPU_STRLEN ? std::strlen(view.data) : view.length);
}

bool isDepthFormat(WGPUTextureFormat format) {
    return format == WGPUTextureFormat_Depth24Plus ||
           format == WGPUTextureFormat_Depth24PlusStencil8;
}

#if !defined(__EMSCRIPTEN__)
// Dawn creates an error module for invalid WGSL. Its compilation info is
// ready immediately, but the browser's equivalent request is asynchronous.
std::string shaderModuleError(WGPUInstance instance, WGPUShaderModule module) {
    auto error = std::make_shared<std::string>();
    WGPUCompilationInfoCallbackInfo callback{};
    callback.mode = WGPUCallbackMode_WaitAnyOnly;
    callback.userdata1 = new std::shared_ptr<std::string>(error);
    callback.callback = [](WGPUCompilationInfoRequestStatus status, const WGPUCompilationInfo* info,
                           void* userdata, void*) {
        const std::unique_ptr<std::shared_ptr<std::string>> result(
            static_cast<std::shared_ptr<std::string>*>(userdata));
        if (status != WGPUCompilationInfoRequestStatus_Success || !info) {
            **result = "shader compilation info unavailable";
            return;
        }
        for (size_t i = 0; i < info->messageCount; ++i) {
            const auto& message = info->messages[i];
            if (message.type != WGPUCompilationMessageType_Error) continue;
            **result = fromSv(message.message);
            if ((**result).empty()) **result = "invalid shader module";
            return;
        }
    };
    WGPUFutureWaitInfo request{};
    request.future = wgpuShaderModuleGetCompilationInfo(module, callback);
    if (wgpuInstanceWaitAny(instance, 1, &request, 0) != WGPUWaitStatus_Success || !request.completed) {
        return "shader compilation info unavailable";
    }
    return std::move(*error);
}
#endif

u32 dsVariantOf(WGPUTextureFormat format) {
    if (format == WGPUTextureFormat_Undefined) return WebGPUDevice::kDsNone;
    return hasStencilPlanes(format) ? WebGPUDevice::kDsDepthStencil : WebGPUDevice::kDsDepthOnly;
}



constexpr u8 kSamplerHasMipChain = 1u << 6;

u8 packSamplerKey(TextureFilter minFilter, TextureFilter magFilter,
                  TextureWrap wrapS, TextureWrap wrapT, bool hasMipChain) {
    return static_cast<u8>((minFilter == TextureFilter::Nearest ? 1u : 0u) |
                           (magFilter == TextureFilter::Nearest ? 2u : 0u) |
                           (static_cast<u32>(wrapS) << 2) |
                           (static_cast<u32>(wrapT) << 4) |
                           (hasMipChain ? kSamplerHasMipChain : 0u));
}
}  // namespace

WebGPUDevice::WebGPUDevice(WGPUDevice device, WGPUInstance instance, WGPUAdapter adapter)
    : device_(device), adapter_(adapter) {
    if (device_) {
        queue_ = wgpuDeviceGetQueue(device_);
        if (instance) {
            instance_ = instance;      // native shell shares its instance (surface must match it)
            owns_instance_ = false;
        } else {
            instance_ = wgpuCreateInstance(nullptr);  // web/standalone: own one (emscripten singleton)
            owns_instance_ = true;
        }
    }
}

WebGPUDevice::~WebGPUDevice() {
    shutdown();
}

// One and four: what WebGPU guarantees for every renderable format. A target
// asking for more gets four, and its pipelines are built to match the pass they
// draw into — which WebGPU validates, unlike GL.
u32 WebGPUDevice::maxSamples() { return kMsaaSamples; }

void WebGPUDevice::init() {
    captureDeviceIdentity();
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
    backendSetAsyncComputeEnabled(asyncComputeEnabled());
#endif
}

void WebGPUDevice::captureDeviceIdentity() {
    // Ask the adapter who this GPU is. getString() below answers with constants
    // true of every WebGPU build, and so useless in a loss report; the adapter
    // knows the vendor, the chip and the driver build.
    std::string vendor = "WebGPU";
    std::string renderer = getString(GfxStringName::Renderer);
    std::string version = getString(GfxStringName::Version);
    if (adapter_) {
        WGPUAdapterInfo info = {};
        if (wgpuAdapterGetInfo(adapter_, &info) == WGPUStatus_Success) {
            vendor = fromSv(info.vendor);
            renderer = fromSv(info.device) + " (" + fromSv(info.architecture) + ")";
            version = fromSv(info.description);
            wgpuAdapterInfoFreeMembers(info);
        }
    }
    setDeviceIdentity("WebGPU", std::move(vendor), std::move(renderer), std::move(version));
}

GfxDeviceLostReason WebGPUDevice::reasonFromWgpu(u32 wgpuReason) {
    switch (static_cast<WGPUDeviceLostReason>(wgpuReason)) {
    // Not a failure: this is the device we destroyed reporting that it is gone.
    case WGPUDeviceLostReason_Destroyed:      return GfxDeviceLostReason::Destroyed;
    case WGPUDeviceLostReason_FailedCreation: return GfxDeviceLostReason::Internal;
    default:                                  return GfxDeviceLostReason::Unknown;
    }
}

bool WebGPUDevice::pollDeviceLost() {
    // The device-lost callback is registered AllowSpontaneous and so fires on
    // its own, but pumping here gives it a guaranteed point in the frame — and
    // keeps the loss detectable if the mode ever tightens to ProcessEvents.
    if (instance_) wgpuInstanceProcessEvents(instance_);
    drainCompletions();
    return false;
}

void WebGPUDevice::reportUncapturedError(u32 wgpuErrorType, const char* message) {
    // Only errors that mean the device is finished become losses. A validation
    // error is a bug in the frame we just built — WebGPU drops the call and keeps
    // the device — so promoting it would end the game over one bad draw.
    const auto type = static_cast<WGPUErrorType>(wgpuErrorType);
    if (type == WGPUErrorType_OutOfMemory) {
        markDeviceLost(GfxDeviceLostReason::OutOfMemory, message ? message : "",
                       "uncaptured error");
    } else if (type == WGPUErrorType_Internal) {
        markDeviceLost(GfxDeviceLostReason::Internal, message ? message : "",
                       "uncaptured error");
    } else if (type == WGPUErrorType_Validation) {
        submit_each_ = true;
        if (validation_errors_logged_ >= 8) return;
        // Said, the first few: otherwise all that reaches the console is the queue refusing an invalid command buffer, which names
        // nothing that made it invalid.
        ++validation_errors_logged_;
        ES_LOG_WARN("WebGPU validation error: {}", message ? message : "(no message)");
    }
}

bool WebGPUDevice::adoptDevice(WGPUDevice device) {
    if (!device) return false;

    // Everything below the device goes: a WebGPU object belongs to the device
    // that made it, so none of these caches can be carried over. The instance
    // stays — it outlives devices, and on native the surface must match it.
    releaseDeviceObjects();

    mailbox_ = std::make_shared<Mailbox>();
    device_ = device;
    queue_ = wgpuDeviceGetQueue(device_);
    init();

#if defined(__EMSCRIPTEN__)
    if (surface_selector_.empty()) return true;
    return configureSurface(surface_selector_.c_str(), surface_width_, surface_height_);
#else
    if (!surface_window_) return true;
    NativeSurface window{};
    window.handle = surface_window_;
    return configureSurface(window, surface_width_, surface_height_);
#endif
}

bool WebGPUDevice::recreateDevice() {
    // "Not yet", not "never": only whoever created the device can replace it, so
    // this waits for a host to hand one over rather than claiming a recovery it
    // cannot perform. The GL path waits on the browser the same way.
    if (!pending_device_) return false;
    WGPUDevice next = pending_device_;
    pending_device_ = nullptr;
    return adoptDevice(next);
}

void WebGPUDevice::shutdown() {
    releaseDeviceObjects();
    if (owns_device_ && pending_device_) wgpuDeviceRelease(pending_device_);
    pending_device_ = nullptr;
    if (instance_ && owns_instance_) { wgpuInstanceRelease(instance_); }
    instance_ = nullptr;
}

void WebGPUDevice::releaseDeviceObjects() {
#ifndef __EMSCRIPTEN__
    surface_pending_present_ = false;
#endif
    mailbox_.reset();
    frames_done_ = frames_ended_;
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
    manualComputeBarrier();
    metal_compute_.reset();
    metal_compute_attempted_ = false;
#endif
    if (pass_) { wgpuRenderPassEncoderRelease(pass_); pass_ = nullptr; }
    pass_pipeline_ = nullptr;
    if (encoder_) { wgpuCommandEncoderRelease(encoder_); encoder_ = nullptr; }
    if (frame_view_) { wgpuTextureViewRelease(frame_view_); frame_view_ = nullptr; }
    if (frame_texture_) { wgpuTextureRelease(frame_texture_); frame_texture_ = nullptr; }
    for (WGPUCommandBuffer commands : waiting_commands_) wgpuCommandBufferRelease(commands);
    waiting_commands_.clear();
    waiting_maps_.clear();
    submit_each_ = false;
    capture_id_ = 0;
    capture_copied_ = false;
    deferred_clear_.reset();
    surface_depth_kept_ = false;
    pass_is_surface_ = false;
    pass_timed_ = false;
    span_open_ = false;
    span_closing_ = false;
    span_slot_ = kGpuTimeRing;
    span_passes_ = 0;

    // bind_group_/texture_group_ point INTO the cache — release the cache, not them.
    invalidateTextureGroups();
    for (auto& bucket : bind_group_cache_) for (auto& e : bucket.second) if (e.bg) wgpuBindGroupRelease(e.bg);
    bind_group_cache_.clear();
    bind_group_count_ = 0;
    bind_group_ = nullptr;
    texture_group_ = nullptr;
    uniform_group_dirty_ = texture_group_dirty_ = true;
    bound_pipeline_ = 0;

    for (auto& [id, rec] : buffers_) {
        if (rec.buffer) wgpuBufferRelease(rec.buffer);
    }
    buffers_.clear();
    for (auto& [id, rec] : textures_) releaseTexture(rec);
    textures_.clear();
    for (auto& [id, rec] : programs_) {
        if (rec.vertex) wgpuShaderModuleRelease(rec.vertex);
        if (rec.fragment) wgpuShaderModuleRelease(rec.fragment);
    }
    programs_.clear();
    for (auto& [id, rec] : computes_) {
        for (auto& [key, pipeline] : rec.pipelines) {
            if (pipeline) wgpuComputePipelineRelease(pipeline);
        }
        if (rec.module) wgpuShaderModuleRelease(rec.module);
    }
    computes_.clear();
    for (auto& [key, layout] : compute_pipeline_layouts_) {
        if (layout) wgpuPipelineLayoutRelease(layout);
    }
    compute_pipeline_layouts_.clear();
    for (auto& [key, layout] : compute_layouts_) {
        if (layout) wgpuBindGroupLayoutRelease(layout);
    }
    compute_layouts_.clear();
    for (auto& [id, rec] : pipelines_) {
        for (WGPURenderPipeline variant : rec.variants) {
            if (variant) wgpuRenderPipelineRelease(variant);
        }
    }
    pipelines_.clear();

    if (dummy_ubo_.buffer) wgpuBufferRelease(dummy_ubo_.buffer);
    dummy_ubo_ = BufferRec{};
    if (dummy_storage_.buffer) wgpuBufferRelease(dummy_storage_.buffer);
    dummy_storage_ = BufferRec{};
    releaseTexture(dummy_texture_);
    releaseTexture(dummy_depth_texture_);
    releaseTexture(dummy_array_texture_);
    releaseTexture(dummy_volume_texture_);

    // GPU timing resources.
    parallel_span_ = false;
    if (clock_pipeline_) { wgpuComputePipelineRelease(clock_pipeline_); clock_pipeline_ = nullptr; }
    if (timestamp_qset_) { wgpuQuerySetRelease(timestamp_qset_); timestamp_qset_ = nullptr; }
    if (timestamp_resolve_) { wgpuBufferRelease(timestamp_resolve_); timestamp_resolve_ = nullptr; }
    for (auto& s : gpu_time_ring_) { if (s.buf) wgpuBufferRelease(s.buf); s.buf = nullptr; s.pending = false; }
    gpu_time_results_.clear();
    for (auto& ps : pass_time_pool_) { if (ps.buf) wgpuBufferRelease(ps.buf); }
    pass_time_pool_.clear();
    pass_time_results_.clear();
    pass_time_slot_ = kNoPassSlot;
    armed_pass_tag_ = 0;
    if (compute_.pass) wgpuComputePassEncoderRelease(compute_.pass);
    if (compute_.encoder) wgpuCommandEncoderRelease(compute_.encoder);
    compute_ = {};
    timestamp_supported_ = false;
    timestamp_init_done_ = false;
    if (clear_bind_group_) { wgpuBindGroupRelease(clear_bind_group_); clear_bind_group_ = nullptr; }
    if (clear_color_buffer_) { wgpuBufferRelease(clear_color_buffer_); clear_color_buffer_ = nullptr; }
    clear_color_ = {};
    for (auto& [key, pipeline] : clear_pipelines_) {
        if (pipeline) wgpuRenderPipelineRelease(pipeline);
    }
    clear_pipelines_.clear();
    if (clear_layout_) { wgpuPipelineLayoutRelease(clear_layout_); clear_layout_ = nullptr; }
    if (clear_bgl_) { wgpuBindGroupLayoutRelease(clear_bgl_); clear_bgl_ = nullptr; }
    for (auto& [key, pipeline] : flip_pipelines_) {
        if (pipeline) wgpuRenderPipelineRelease(pipeline);
    }
    flip_pipelines_.clear();
    if (surface_copy_view_) { wgpuTextureViewRelease(surface_copy_view_); surface_copy_view_ = nullptr; }
    if (surface_copy_) { wgpuTextureRelease(surface_copy_); surface_copy_ = nullptr; }
    surface_copy_width_ = surface_copy_height_ = 0;
    if (flip_layout_) { wgpuPipelineLayoutRelease(flip_layout_); flip_layout_ = nullptr; }
    if (flip_bgl_) { wgpuBindGroupLayoutRelease(flip_bgl_); flip_bgl_ = nullptr; }
    // The depth-resolve family, for the same reason: every one of these belongs to
    // the device that made it, and Dawn refuses one from the generation before.
    for (auto& [key, pipeline] : depth_resolve_pipelines_) {
        if (pipeline) wgpuRenderPipelineRelease(pipeline);
    }
    depth_resolve_pipelines_.clear();
    if (depth_resolve_layout_) { wgpuPipelineLayoutRelease(depth_resolve_layout_); depth_resolve_layout_ = nullptr; }
    if (depth_resolve_bgl_) { wgpuBindGroupLayoutRelease(depth_resolve_bgl_); depth_resolve_bgl_ = nullptr; }
    if (depth_resolve_vs_) { wgpuShaderModuleRelease(depth_resolve_vs_); depth_resolve_vs_ = nullptr; }
    if (depth_resolve_fs_) { wgpuShaderModuleRelease(depth_resolve_fs_); depth_resolve_fs_ = nullptr; }
    for (auto& [key, pipeline] : mip_pipelines_) {
        if (pipeline) wgpuRenderPipelineRelease(pipeline);
    }
    mip_pipelines_.clear();
    if (mip_layout_) { wgpuPipelineLayoutRelease(mip_layout_); mip_layout_ = nullptr; }
    if (mip_bgl_) { wgpuBindGroupLayoutRelease(mip_bgl_); mip_bgl_ = nullptr; }
    if (mip_module_) { wgpuShaderModuleRelease(mip_module_); mip_module_ = nullptr; }
    if (mip_sampler_) { wgpuSamplerRelease(mip_sampler_); mip_sampler_ = nullptr; }
    for (auto& [key, layout] : pipeline_layouts_) {
        if (layout) wgpuPipelineLayoutRelease(layout);
    }
    pipeline_layouts_.clear();
    for (auto& [key, layout] : group_layouts_) {
        if (layout) wgpuBindGroupLayoutRelease(layout);
    }
    group_layouts_.clear();
    // Erase before release: aborting a pending map fires the callback, which must
    // miss the lookup rather than see a half-dead record.
    while (!readbacks_.empty()) releaseReadback(readbacks_.begin()->first);
    for (auto& [key, sampler] : samplers_) {
        if (sampler) wgpuSamplerRelease(sampler);
    }
    samplers_.clear();
    if (surface_depth_view_) { wgpuTextureViewRelease(surface_depth_view_); surface_depth_view_ = nullptr; }
    if (surface_depth_texture_) { wgpuTextureRelease(surface_depth_texture_); surface_depth_texture_ = nullptr; }
    if (surface_msaa_view_) { wgpuTextureViewRelease(surface_msaa_view_); surface_msaa_view_ = nullptr; }
    if (surface_msaa_texture_) { wgpuTextureRelease(surface_msaa_texture_); surface_msaa_texture_ = nullptr; }
    surface_msaa_width_ = surface_msaa_height_ = 0;
    surface_msaa_samples_ = 0;
    releaseSurfaceProxy();
    if (surface_) { wgpuSurfaceRelease(surface_); surface_ = nullptr; }
    // Sizes are kept: a re-configured surface has to come back the same shape,
    // and the depth companion is rebuilt against them.
    surface_depth_width_ = 0;
    surface_depth_height_ = 0;
    if (queue_) { wgpuQueueRelease(queue_); queue_ = nullptr; }
    if (owns_device_ && device_) { wgpuDeviceRelease(device_); device_ = nullptr; }
}

// =============================================================================
// Surface (bring-up: a canvas is the Default framebuffer)
// =============================================================================

#if defined(__EMSCRIPTEN__)
bool WebGPUDevice::configureSurface(const char* selector, u32 width, u32 height) {
    if (!device_ || !instance_) {
        ES_LOG_ERROR("WebGPUDevice::configureSurface: no device/instance");
        return false;
    }

    WGPUEmscriptenSurfaceSourceCanvasHTMLSelector canvas{};
    canvas.chain.sType = WGPUSType_EmscriptenSurfaceSourceCanvasHTMLSelector;
    canvas.selector = sv(selector);

    WGPUSurfaceDescriptor sd{};
    sd.nextInChain = &canvas.chain;
    // Kept so a replacement device can re-make the surface: the old one belonged
    // to the device that died, and nothing else records which canvas it was.
    surface_selector_ = selector;
    surface_ = wgpuInstanceCreateSurface(instance_, &sd);
    if (!surface_) {
        ES_LOG_ERROR("WebGPUDevice::configureSurface: surface creation failed for '{}'", selector);
        return false;
    }

    return configureSwapchain(width, height);
}
#endif  // __EMSCRIPTEN__

#if !defined(__EMSCRIPTEN__)
// Native surfaces come from a window handle; the host owns its lifetime. Native Dawn builds only.
bool WebGPUDevice::configureSurface(const NativeSurface& window, u32 width, u32 height) {
    if (!device_ || !instance_) {
        ES_LOG_ERROR("WebGPUDevice::configureSurface(native): no device/instance");
        return false;
    }
    if (!window.handle) {
        ES_LOG_ERROR("WebGPUDevice::configureSurface(native): null window handle");
        return false;
    }

    // Same window at a new size reconfigures; a second surface would leave the swapchain owned (black screen on
    // Vulkan).
    if (surface_ && surface_window_ == window.handle) {
        endFrame();   // a held texture belongs to the swapchain being replaced
        return configureSwapchain(width, height);
    }

    // A genuinely new window (an Android screen-off/on destroys it and hands back
    // another): let go of the old swapchain before building one on the new one.
    if (surface_) {
        endFrame();
        surface_pending_present_ = false;
        wgpuSurfaceUnconfigure(surface_);
        wgpuSurfaceRelease(surface_);
        surface_ = nullptr;
    }
    if (surface_depth_view_) { wgpuTextureViewRelease(surface_depth_view_); surface_depth_view_ = nullptr; }
    if (surface_depth_texture_) { wgpuTextureRelease(surface_depth_texture_); surface_depth_texture_ = nullptr; }
    surface_depth_width_ = surface_depth_height_ = 0;
    if (surface_msaa_view_) { wgpuTextureViewRelease(surface_msaa_view_); surface_msaa_view_ = nullptr; }
    if (surface_msaa_texture_) { wgpuTextureRelease(surface_msaa_texture_); surface_msaa_texture_ = nullptr; }
    surface_msaa_width_ = surface_msaa_height_ = 0;
    surface_msaa_samples_ = 0;


    WGPUSurfaceDescriptor sd{};
    switch (window.kind) {
        case NativeWindowKind::MetalLayer: {
            WGPUSurfaceSourceMetalLayer metal{};
            metal.chain.sType = WGPUSType_SurfaceSourceMetalLayer;
            metal.layer = window.handle;  // CAMetalLayer*
            sd.nextInChain = &metal.chain;
            surface_ = wgpuInstanceCreateSurface(instance_, &sd);
            break;
        }
        case NativeWindowKind::AndroidWindow: {
            WGPUSurfaceSourceAndroidNativeWindow android{};
            android.chain.sType = WGPUSType_SurfaceSourceAndroidNativeWindow;
            android.window = window.handle;  // ANativeWindow*
            sd.nextInChain = &android.chain;
            surface_ = wgpuInstanceCreateSurface(instance_, &sd);
            break;
        }
        case NativeWindowKind::Win32Hwnd: {
#if defined(_WIN32)
            WGPUSurfaceSourceWindowsHWND win32{};
            win32.chain.sType = WGPUSType_SurfaceSourceWindowsHWND;
            win32.hinstance = window.instance;
            win32.hwnd = window.handle;
            sd.nextInChain = &win32.chain;
            surface_ = wgpuInstanceCreateSurface(instance_, &sd);
#endif
            break;
        }
        case NativeWindowKind::WaylandSurface: {
#if defined(__linux__)
            WGPUSurfaceSourceWaylandSurface wayland{};
            wayland.chain.sType = WGPUSType_SurfaceSourceWaylandSurface;
            wayland.display = window.instance;   // wl_display*
            wayland.surface = window.handle;     // wl_surface*
            sd.nextInChain = &wayland.chain;
            surface_ = wgpuInstanceCreateSurface(instance_, &sd);
#endif
            break;
        }
        case NativeWindowKind::XlibWindow: {
#if defined(__linux__)
            WGPUSurfaceSourceXlibWindow xlib{};
            xlib.chain.sType = WGPUSType_SurfaceSourceXlibWindow;
            xlib.display = window.instance;      // Display*
            // The XID is an integer, not a pointer — it travels in `handle`
            // because the seam carries one window field, and is read back as the
            // integer it is rather than dereferenced.
            xlib.window = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(window.handle));
            sd.nextInChain = &xlib.chain;
            surface_ = wgpuInstanceCreateSurface(instance_, &sd);
#endif
            break;
        }
    }
    if (!surface_) {
        ES_LOG_ERROR("WebGPUDevice::configureSurface(native): surface creation failed");
        return false;
    }
    surface_window_ = window.handle;

    return configureSwapchain(width, height);
}

/** Whether a surface format makes the hardware encode on write. */
static bool isSrgbFormat(WGPUTextureFormat f) {
    return f == WGPUTextureFormat_BGRA8UnormSrgb || f == WGPUTextureFormat_RGBA8UnormSrgb;
}

void WebGPUDevice::present() {
    if (!surface_) return;
    presentSurfaceProxy();   // a frame the renderer never ended still reaches the swapchain the right way up
    present_work_ms_ = 0.0f;
    if (surface_pending_present_) {
        surface_pending_present_ = false;
        // Some drivers build the frame's GPU work inside present on this thread (see presentWorkMs).
        const f64 before = threadCpuMs();
        wgpuSurfacePresent(surface_);
        const f64 after = threadCpuMs();
        if (before >= 0.0 && after >= before) present_work_ms_ = static_cast<f32>(after - before);
    }
    surface_wait_ms_ = 0.0f;
    // Also the frame's end, for a frame the renderer never finished (the host's
    // fallback frame, or a tick that drew nothing): a swapchain texture must
    // never outlive the present it belongs to.
    endFrame();
}
#endif  // !__EMSCRIPTEN__

// Not native-only: a web surface can be BGRA too, and a capture consumer has to
// know which order the bytes came back in.
bool WebGPUDevice::surfaceBytesAreBGRA() const {
    return surface_format_ == WGPUTextureFormat_BGRA8Unorm
        || surface_format_ == WGPUTextureFormat_BGRA8UnormSrgb;
}

/** Prefer Immediate: Dawn Metal disables vsync only for it, not Mailbox. */
WGPUPresentMode WebGPUDevice::pickUncappedPresentMode() const {
#if !defined(__EMSCRIPTEN__)
    if (surface_ && adapter_) {
        WGPUSurfaceCapabilities caps{};
        if (wgpuSurfaceGetCapabilities(surface_, adapter_, &caps) == WGPUStatus_Success) {
            WGPUPresentMode chosen = WGPUPresentMode_Fifo;
            for (size_t i = 0; i < caps.presentModeCount; ++i) {
                if (caps.presentModes[i] == WGPUPresentMode_Immediate) {
                    chosen = WGPUPresentMode_Immediate;
                    break;
                }
                if (caps.presentModes[i] == WGPUPresentMode_Mailbox) chosen = WGPUPresentMode_Mailbox;
            }
            wgpuSurfaceCapabilitiesFreeMembers(caps);
            return chosen;
        }
    }
#endif
    return WGPUPresentMode_Fifo;
}

bool WebGPUDevice::configureSwapchain(u32 width, u32 height) {
    // Anything but the canvas' preferred format costs a full-frame copy per
    // present, and only the page can name it (setPreferredSurfaceBGRA). Readback
    // asks frameCaptureIsBGRA which order it got.
    surface_format_ = prefer_surface_bgra_ ? WGPUTextureFormat_BGRA8Unorm
                                           : WGPUTextureFormat_RGBA8Unorm;
#if !defined(__EMSCRIPTEN__)
    // Use the surface's preferred non-sRGB format: unsupported ones fail at getCurrentTexture, and sRGB would encode
    // twice.
    if (adapter_) {
        WGPUSurfaceCapabilities caps{};
        if (wgpuSurfaceGetCapabilities(surface_, adapter_, &caps) == WGPUStatus_Success
            && caps.formatCount > 0) {
            surface_format_ = caps.formats[0];
            for (size_t i = 0; i < caps.formatCount; ++i) {
                if (!isSrgbFormat(caps.formats[i])) {
                    surface_format_ = caps.formats[i];
                    break;
                }
            }
            wgpuSurfaceCapabilitiesFreeMembers(caps);
        }
    }
#endif
    WGPUSurfaceConfiguration cfg{};
    cfg.device = device_;
    cfg.format = surface_format_;
    cfg.usage = WGPUTextureUsage_RenderAttachment;
    // Opt-in (setSurfaceReadback): lets captureNextFrame copy the presented frame.
    if (surface_readback_) cfg.usage |= WGPUTextureUsage_CopySrc;
    cfg.width = width;
    cfg.height = height;
    // Auto alpha mode: native Vulkan surfaces may reject Opaque.
    cfg.alphaMode = WGPUCompositeAlphaMode_Auto;
    // Fifo is the only mode every surface must support, and the only one a shipped
    // game should want. setPresentUncapped asks for a measurable frame instead —
    // see its comment for why a vsynced one cannot be measured.
    cfg.presentMode = present_uncapped_ ? pickUncappedPresentMode() : WGPUPresentMode_Fifo;
    // Said out loud, because a fallback here makes a measurement WRONG rather than
    // absent: a frame that was throttled reads as the refresh interval, and the
    // bench consuming it cannot tell that from a frame that cost that much.
    if (present_uncapped_) {
        ES_LOG_WARN("WebGPUDevice: uncapped present asked for, surface gave {}",
                    cfg.presentMode == WGPUPresentMode_Immediate ? "Immediate"
                    : cfg.presentMode == WGPUPresentMode_Mailbox ? "Mailbox — the compositor still shows one frame per vsync"
                                                                 : "Fifo — the frame IS the refresh interval");
    }
#ifndef __EMSCRIPTEN__
    surface_pending_present_ = false;
#endif
    wgpuSurfaceConfigure(surface_, &cfg);
    surface_width_ = width;
    surface_height_ = height;

    return ensureSurfaceDepth(width, height);
}

/** The default target's depth-stencil, recreated with its size; mismatched attachments drop the pass. */
bool WebGPUDevice::ensureSurfaceDepth(u32 width, u32 height) {
    if (surface_depth_view_ && width == surface_depth_width_ && height == surface_depth_height_
        && surface_depth_samples_ == surface_samples_) {
        return true;
    }
    if (surface_depth_view_) { wgpuTextureViewRelease(surface_depth_view_); surface_depth_view_ = nullptr; }
    if (surface_depth_texture_) { wgpuTextureRelease(surface_depth_texture_); surface_depth_texture_ = nullptr; }
    WGPUTextureDescriptor dd{};
    dd.dimension = WGPUTextureDimension_2D;
    dd.format = WGPUTextureFormat_Depth24PlusStencil8;
    dd.size = WGPUExtent3D{width, height, 1};
    dd.mipLevelCount = 1;
    // Every attachment of a pass shares its sample count, so the backbuffer's
    // depth follows the colour it is paired with.
    dd.sampleCount = surface_samples_;
    dd.usage = WGPUTextureUsage_RenderAttachment;
    surface_depth_texture_ = wgpuDeviceCreateTexture(device_, &dd);
    if (surface_depth_texture_) {
        surface_depth_view_ = wgpuTextureCreateView(surface_depth_texture_, nullptr);
        surface_depth_width_ = width;
        surface_depth_height_ = height;
        surface_depth_samples_ = surface_samples_;
    }
    return surface_depth_view_ != nullptr;
}

/**
 * The backbuffer's multisampled companion: what a surface pass draws into when
 * the project asks for MSAA, resolving into the surface texture at pass end. A
 * WebGL canvas is created antialiased; a WebGPU surface texture never is, so
 * this is where the two backends are made to agree.
 */
bool WebGPUDevice::ensureSurfaceMsaa(u32 width, u32 height) {
    if (surface_samples_ <= 1) {
        if (surface_msaa_view_) { wgpuTextureViewRelease(surface_msaa_view_); surface_msaa_view_ = nullptr; }
        if (surface_msaa_texture_) { wgpuTextureRelease(surface_msaa_texture_); surface_msaa_texture_ = nullptr; }
        surface_msaa_samples_ = 0;
        return false;
    }
    if (surface_msaa_view_ && width == surface_msaa_width_ && height == surface_msaa_height_
        && surface_samples_ == surface_msaa_samples_) {
        return true;
    }
    if (surface_msaa_view_) { wgpuTextureViewRelease(surface_msaa_view_); surface_msaa_view_ = nullptr; }
    if (surface_msaa_texture_) { wgpuTextureRelease(surface_msaa_texture_); surface_msaa_texture_ = nullptr; }
    WGPUTextureDescriptor cd{};
    cd.dimension = WGPUTextureDimension_2D;
    cd.format = surface_format_;
    cd.size = WGPUExtent3D{width, height, 1};
    cd.mipLevelCount = 1;
    cd.sampleCount = surface_samples_;
    cd.usage = WGPUTextureUsage_RenderAttachment;
    surface_msaa_texture_ = wgpuDeviceCreateTexture(device_, &cd);
    if (surface_msaa_texture_) {
        surface_msaa_view_ = wgpuTextureCreateView(surface_msaa_texture_, nullptr);
        surface_msaa_width_ = width;
        surface_msaa_height_ = height;
        surface_msaa_samples_ = surface_samples_;
    }
    return surface_msaa_view_ != nullptr;
}

void WebGPUDevice::releaseSurfaceProxy() {
    if (surface_proxy_view_) { wgpuTextureViewRelease(surface_proxy_view_); surface_proxy_view_ = nullptr; }
    if (surface_proxy_) { wgpuTextureRelease(surface_proxy_); surface_proxy_ = nullptr; }
    surface_proxy_width_ = surface_proxy_height_ = 0;
    surface_proxy_format_ = WGPUTextureFormat_Undefined;
    surface_proxy_drawn_ = false;
}

bool WebGPUDevice::ensureSurfaceProxy(u32 width, u32 height) {
    if (surface_proxy_view_ && width == surface_proxy_width_ && height == surface_proxy_height_
        && surface_format_ == surface_proxy_format_) {
        return true;
    }
    releaseSurfaceProxy();
    WGPUTextureDescriptor td{};
    td.dimension = WGPUTextureDimension_2D;
    td.format = surface_format_;
    td.size = WGPUExtent3D{width, height, 1};
    td.mipLevelCount = 1;
    td.sampleCount = 1;
    td.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopySrc;
    surface_proxy_ = wgpuDeviceCreateTexture(device_, &td);
    if (!surface_proxy_) return false;
    surface_proxy_view_ = wgpuTextureCreateView(surface_proxy_, nullptr);
    surface_proxy_width_ = width;
    surface_proxy_height_ = height;
    surface_proxy_format_ = surface_format_;
    return surface_proxy_view_ != nullptr;
}

bool WebGPUDevice::acquireFrameView() {
    if (frame_view_) return true;
    if (surface_reconfigure_) {
        surface_reconfigure_ = false;
        configureSwapchain(surface_width_, surface_height_);
    }
    WGPUSurfaceTexture st{};
#ifndef __EMSCRIPTEN__
    // Blocks while every image is still queued behind the GPU (issue #245). A browser hands one over at once.
    const auto asked = std::chrono::steady_clock::now();
    wgpuSurfaceGetCurrentTexture(surface_, &st);
    surface_wait_ms_ += std::chrono::duration<f32, std::milli>(std::chrono::steady_clock::now() - asked).count();
#else
    wgpuSurfaceGetCurrentTexture(surface_, &st);
#endif
    if (st.status != WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal &&
        st.status != WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal) {
        ES_LOG_ERROR("WebGPUDevice: surface texture unavailable ({})",
                     static_cast<u32>(st.status));
        if (st.texture) wgpuTextureRelease(st.texture);
        return false;
    }
    if (!st.texture) return false;
#ifndef __EMSCRIPTEN__
    surface_pending_present_ = true;
#endif
    frame_texture_ = st.texture;
    frame_view_ = wgpuTextureCreateView(frame_texture_, nullptr);
    // Size by the returned texture: a native surface may ignore the configured extent.
    const u32 texW = wgpuTextureGetWidth(frame_texture_);
    const u32 texH = wgpuTextureGetHeight(frame_texture_);
    if (texW > 0 && texH > 0) {
        surface_width_ = texW;
        surface_height_ = texH;
        ensureSurfaceDepth(texW, texH);
    }
    return frame_view_ != nullptr;
}

void WebGPUDevice::presentSurfaceProxy() {
    if (!surface_proxy_drawn_) return;
    if (pass_) endRenderPass();
    flushDeferredClear();
    surface_proxy_drawn_ = false;
    if (!device_ || !surface_proxy_view_ || !isDeviceUsable() || !acquireFrameView()) return;
    WGPURenderPipeline pipeline = ensureFlipPipeline(surface_format_, /*flip=*/true);
    if (!pipeline) return;
    WGPUBindGroupEntry entry{};
    entry.binding = 0;
    entry.textureView = surface_proxy_view_;
    WGPUBindGroupDescriptor bgd{};
    bgd.layout = flip_bgl_;
    bgd.entryCount = 1;
    bgd.entries = &entry;
    WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &bgd);
    WGPURenderPassColorAttachment color{};
    color.view = frame_view_;
    color.depthSlice = WGPU_DEPTH_SLICE_UNDEFINED;
    color.loadOp = WGPULoadOp_Clear;
    color.storeOp = WGPUStoreOp_Store;
    WGPURenderPassDescriptor rp{};
    rp.colorAttachmentCount = 1;
    rp.colorAttachments = &color;
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &rp);
    submissions().pass();
    wgpuRenderPassEncoderSetPipeline(pass, pipeline);
    wgpuRenderPassEncoderSetBindGroup(pass, 0, group, 0, nullptr);
    wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    submit(encoder);
    wgpuBindGroupRelease(group);
}

void WebGPUDevice::resizeBackbuffer(u32 width, u32 height) {
    if (!surface_ || !device_ || width == 0 || height == 0) return;
    if (width == surface_width_ && height == surface_height_) return;
    if (pass_) {
        ES_LOG_WARN("WebGPUDevice::resizeBackbuffer: ignored inside a render pass");
        return;
    }
    configureSwapchain(width, height);
}

void WebGPUDevice::stubOnce(const char* what) {
    for (const auto& logged : stub_logged_) {
        if (logged == what) return;
    }
    stub_logged_.emplace_back(what);
    ES_LOG_WARN("WebGPUDevice: {} not implemented yet (REARCH_WGSL Phase 2 slice 2)", what);
}

// =============================================================================
// Dynamic state (recorded in slice 2's pass encoder)
// =============================================================================

// The RHI states a rectangle the way GL does: origin bottom-left, y up. A target
// here holds its rows bottom-up as GL does (clip y is turned over on the way in),
// so WebGPU's row 0 is the bottom row and the rect is used as it is given.
void WebGPUDevice::setViewport(i32 x, i32 y, u32 w, u32 h) {
    viewport_ = {x, y, w, h};
    if (pass_) {
        wgpuRenderPassEncoderSetViewport(pass_, static_cast<f32>(x), static_cast<f32>(y),
                                         static_cast<f32>(w), static_cast<f32>(h), 0.0f, 1.0f);
    }
}

void WebGPUDevice::clearStencil(i32 value) {
    // Mid-pass stencil reset (mask rebuild) — the one clear that cannot restart
    // the pass. Emulated with a stencil-write triangle under whatever scissor is
    // currently active, matching GL's glClear-honors-scissor semantics.
    if (!pass_) {
        ES_LOG_WARN("WebGPUDevice::clearStencil: no active pass");
        return;
    }
    if (!hasStencilPlanes(pass_ds_format_)) {
        ES_LOG_WARN("WebGPUDevice::clearStencil: pass target has no stencil planes");
        return;
    }
    drawInternalClear(false, false, true, nullptr, value, nullptr);
}

void WebGPUDevice::setScissorTest(bool enabled) {
    // WebGPU's scissor is always on; "disabled" = the full target rectangle.
    if (pass_ && !enabled) {
        setPassScissor({0, 0, pass_width_, pass_height_});
    }
}

void WebGPUDevice::setScissor(i32 x, i32 y, i32 w, i32 h) {
    if (!pass_ || w <= 0 || h <= 0) return;
    // Clamped to the attachment: WebGPU rejects a rect that leaves it, where GL
    // simply clips — and a mask scrolled half off screen is ordinary.
    const i32 x0 = std::clamp(x, 0, static_cast<i32>(pass_width_));
    const i32 y0 = std::clamp(y, 0, static_cast<i32>(pass_height_));
    const i32 x1 = std::clamp(x + w, 0, static_cast<i32>(pass_width_));
    const i32 y1 = std::clamp(y + h, 0, static_cast<i32>(pass_height_));
    setPassScissor({static_cast<u32>(x0), static_cast<u32>(y0),
                    static_cast<u32>(std::max(0, x1 - x0)),
                    static_cast<u32>(std::max(0, y1 - y0))});
}

void WebGPUDevice::setPassScissor(const std::array<u32, 4>& rect) {
    if (pass_scissor_ == rect) return;
    pass_scissor_ = rect;
    wgpuRenderPassEncoderSetScissorRect(pass_, rect[0], rect[1], rect[2], rect[3]);
}

// =============================================================================
// Buffers
// =============================================================================

u64 WebGPUDevice::estimatedGpuBytes() const {
    if (!device_ || !isDeviceUsable()) return 0;
    u64 bytes = 0;
    const auto bufferBytes = [](WGPUBuffer buffer) -> u64 { return buffer ? wgpuBufferGetSize(buffer) : 0; };
    for (const auto& [id, buffer] : buffers_) bytes += bufferBytes(buffer.buffer);
    bytes += bufferBytes(dummy_ubo_.buffer) + bufferBytes(dummy_storage_.buffer) + bufferBytes(clear_color_buffer_) + bufferBytes(timestamp_resolve_);
    for (const auto& slot : gpu_time_ring_) bytes += bufferBytes(slot.buf);
    for (const auto& [id, readback] : readbacks_) bytes += bufferBytes(readback.buffer);
    const auto textureBytes = [](WGPUTexture texture) -> u64 {
        if (!texture) return 0;
        u32 width = wgpuTextureGetWidth(texture), height = wgpuTextureGetHeight(texture);
        const auto format = wgpuTextureGetFormat(texture);
        const u32 pixelBytes = format == WGPUTextureFormat_RGBA32Float ? 16 : format == WGPUTextureFormat_RGBA16Float ? 8 : 4;
        GfxBlockInfo block{1, 1, pixelBytes};
        for (const auto compressed : {GfxCompressedFormat::ETC2_RGB8, GfxCompressedFormat::ETC2_RGBA8,
             GfxCompressedFormat::ASTC_4x4, GfxCompressedFormat::ASTC_8x8, GfxCompressedFormat::S3TC_DXT1,
             GfxCompressedFormat::S3TC_DXT5, GfxCompressedFormat::ETC2_RGBA8_SRGB,
             GfxCompressedFormat::ASTC_4x4_SRGB, GfxCompressedFormat::S3TC_DXT5_SRGB}) {
            if (format == toWGPUCompressedFormat(compressed)) { block = gfxCompressedBlockInfo(compressed); break; }
        }
        u64 size = 0;
        for (u32 level = 0; level < wgpuTextureGetMipLevelCount(texture); ++level) {
            size += ((static_cast<u64>(width) + block.blockWidth - 1) / block.blockWidth)
                * ((static_cast<u64>(height) + block.blockHeight - 1) / block.blockHeight) * block.bytesPerBlock
                * wgpuTextureGetSampleCount(texture);
            width = std::max(1u, width / 2); height = std::max(1u, height / 2);
        }
        return size * wgpuTextureGetDepthOrArrayLayers(texture);
    };
    for (const auto& [id, texture] : textures_) bytes += textureBytes(texture.texture);
    bytes += textureBytes(dummy_texture_.texture) + textureBytes(dummy_depth_texture_.texture)
             + textureBytes(dummy_array_texture_.texture) + textureBytes(dummy_volume_texture_.texture);
    bytes += textureBytes(surface_depth_texture_) + textureBytes(surface_msaa_texture_);
    return bytes;
}

WGPUBuffer WebGPUDevice::makeBuffer(GfxBufferUsage usage, u32 size, const void* data) {
    if (!device_) {
        ES_LOG_ERROR("WebGPUDevice: no device to create a buffer on");
        return nullptr;
    }
    WGPUBufferDescriptor bd{};
    bd.usage = toWGPUBufferUsage(usage);
    // Round the allocation, never the caller's data — see alignedWriteSize.
    bd.size = webgpu::alignedWriteSize(size);
    WGPUBuffer buffer = wgpuDeviceCreateBuffer(device_, &bd);
    if (!buffer) {
        ES_LOG_ERROR("WebGPUDevice: buffer creation failed ({} bytes)", size);
        return nullptr;
    }
    if (data && size > 0) writeBufferPadded(buffer, 0, data, size);
    return buffer;
}

bool WebGPUDevice::backendCreateBuffer(u32 id, const BufferDesc& desc, const void* data) {
    WGPUBuffer buffer = makeBuffer(desc.usage, desc.size, data);
    if (!buffer) return false;
    buffers_[id] = BufferRec{buffer, desc.size, desc.usage};
    return true;
}

void WebGPUDevice::writeBufferPadded(WGPUBuffer buffer, u32 offset, const void* data, u32 size) {
    if (!webgpu::needsWriteStaging(size)) {
        wgpuQueueWriteBuffer(queue_, buffer, offset, data, size);
        return;
    }
    std::vector<u8> padded(webgpu::alignedWriteSize(size), 0);
    std::memcpy(padded.data(), data, size);
    wgpuQueueWriteBuffer(queue_, buffer, offset, padded.data(), padded.size());
}

void WebGPUDevice::forgetPassBuffer(u32 id) {
    if (!pass_) return;
    for (auto& binding : pass_vertex_bindings_) {
        if (binding.id == id) binding = {};
    }
    if (pass_index_buffer_ == id) pass_index_buffer_ = 0;
}

void WebGPUDevice::backendDeleteBuffer(u32 id) {
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
    if (metal_compute_) metal_compute_->forgetBuffer(id);
#endif
    auto it = buffers_.find(id);
    if (it == buffers_.end()) return;
    forgetPassBuffer(id);
    if (it->second.buffer) {
        evictBindGroups(static_cast<u64>(reinterpret_cast<uintptr_t>(it->second.buffer)));
        wgpuBufferRelease(it->second.buffer);
    }
    buffers_.erase(it);
}

void WebGPUDevice::evictBindGroups(u64 id) {
    invalidateTextureGroups();
    for (auto it = bind_group_cache_.begin(); it != bind_group_cache_.end();) {
        auto& bucket = it->second;
        for (usize i = bucket.size(); i-- > 0;) {
            auto& e = bucket[i];
            bool hit = false;
            for (u64 v : e.ids) {
                if (v == id) { hit = true; break; }
            }
            if (!hit) continue;
            if (e.bg == bind_group_) bind_group_ = nullptr;
            if (e.bg == texture_group_) texture_group_ = nullptr;
            if (e.bg) wgpuBindGroupRelease(e.bg);
            bucket.erase(bucket.begin() + static_cast<std::ptrdiff_t>(i));
            --bind_group_count_;
            uniform_group_dirty_ = texture_group_dirty_ = true;
        }
        it = bucket.empty() ? bind_group_cache_.erase(it) : std::next(it);
    }
}

void WebGPUDevice::backendUpdateBuffer(u32 id, u32 offsetBytes, const void* data, u32 sizeBytes) {
    auto it = buffers_.find(id);
    if (it == buffers_.end() || !it->second.buffer || !data || sizeBytes == 0) return;
    if (!webgpu::writeFitsInBuffer(offsetBytes, sizeBytes, it->second.size)) {
        ES_LOG_ERROR("WebGPUDevice::updateBuffer: range {}+{} exceeds buffer size {}",
                     offsetBytes, sizeBytes, it->second.size);
        return;
    }
    // GL takes any offset and size; WriteBuffer takes 4-byte multiples of both.
    if ((offsetBytes & 3u) != 0) {
        ES_LOG_ERROR("WebGPUDevice::updateBuffer: offset {} is not 4-byte aligned", offsetBytes);
        return;
    }
    // Only a write ending at the logical end may pad, into the slack the rounded
    // allocation has. One ending mid-buffer would clobber the next field.
    if (webgpu::needsWriteStaging(sizeBytes) && offsetBytes + sizeBytes != it->second.size) {
        ES_LOG_ERROR("WebGPUDevice::updateBuffer: unaligned partial write {}+{} of {}",
                     offsetBytes, sizeBytes, it->second.size);
        return;
    }
    submitBeforeWrite(it->second, offsetBytes, sizeBytes);
    writeBufferPadded(it->second.buffer, offsetBytes, data, sizeBytes);
}

void WebGPUDevice::backendResizeBuffer(u32 id, const BufferDesc& desc, const void* data) {
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
    if (metal_compute_) metal_compute_->forgetBuffer(id);
#endif
    auto it = buffers_.find(id);
    if (it == buffers_.end()) return;
    forgetPassBuffer(id);

    // WebGPU buffers are fixed-size, so the store is re-created behind the same id.
    // A cached bind group names the old WGPUBuffer, not the id, and would keep
    // drawing its bytes.
    if (it->second.buffer) {
        evictBindGroups(static_cast<u64>(reinterpret_cast<uintptr_t>(it->second.buffer)));
        wgpuBufferRelease(it->second.buffer);
    }
    uniform_group_dirty_ = true;
    it->second.buffer = makeBuffer(desc.usage, desc.size, data);
    it->second.size = desc.size;
    it->second.reads = {};
}

void WebGPUDevice::backendSetUniformBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes, u32 sizeBytes) {
    if (slot >= kUniformSlots) return;
    const u32 id = static_cast<u32>(buffer);
    if (uniform_slots_[slot] != id || uniform_offsets_[slot] != offsetBytes ||
        uniform_sizes_[slot] != sizeBytes) {
        uniform_slots_[slot] = id;
        uniform_offsets_[slot] = offsetBytes;
        uniform_sizes_[slot] = sizeBytes;
        // A per-draw range change leaves every sampled view and sampler intact.
        uniform_group_dirty_ = true;
    }
}

void WebGPUDevice::backendSetStorageBuffer(u32 binding, BufferHandle buffer) {
    if (binding < kUniformSlots || binding >= kUniformSlots + kStorageSlots) return;
    u32& slot = storage_slots_[binding - kUniformSlots];
    if (slot == static_cast<u32>(buffer)) return;
    slot = static_cast<u32>(buffer);
    uniform_group_dirty_ = true;
}

// =============================================================================
// Vertex layouts (descriptors retained; pipelines consume them at build time)
// =============================================================================

bool WebGPUDevice::backendAcceptsVertexLayout(const VertexLayoutDesc& desc) {
    // Every attribute needs a WebGPU spelling — a mismatch is an engine bug, not a
    // runtime condition, so it is refused where the layout is declared.
    for (u32 i = 0; i < desc.attributeCount; ++i) {
        const auto& a = desc.attributes[i];
        if (toWGPUVertexFormat(a.components, a.type, a.normalized) == kInvalidVertexFormat) {
            ES_LOG_ERROR("WebGPUDevice::createVertexLayout: attribute {} ({} x type {}) has no WGPU format",
                         i, a.components, static_cast<u32>(a.type));
            return false;
        }
    }
    return true;
}

void WebGPUDevice::setVertexBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes) {
    const u32 id = static_cast<u32>(buffer);
    if (!pass_ || !id) return;
    auto* binding = slot < pass_vertex_bindings_.size() ? &pass_vertex_bindings_[slot] : nullptr;
    if (binding && binding->id == id && binding->offset == offsetBytes) return;
    auto it = buffers_.find(id);
    if (it == buffers_.end()) return;
    markRead(it->second, offsetBytes);
    wgpuRenderPassEncoderSetVertexBuffer(pass_, slot, it->second.buffer, offsetBytes,
                                         it->second.size - offsetBytes);
    if (binding) *binding = {id, offsetBytes};
}

void WebGPUDevice::setIndexBuffer(BufferHandle buffer) {
    // The RHI carries the index TYPE on the draw, not the bind - record the
    // buffer and bind it at draw time with the draw's format.
    bound_index_buffer_ = static_cast<u32>(buffer);
}

// =============================================================================
// Textures
// =============================================================================

u32 WebGPUDevice::colorVariantOf(WGPUTextureFormat format) {
    switch (format) {
    case WGPUTextureFormat_RGBA8UnormSrgb: return kColorSrgb8;
    case WGPUTextureFormat_RGBA16Float:    return kColorRgba16f;
    case WGPUTextureFormat_RGBA32Float:    return kColorRgba32f;
    case WGPUTextureFormat_RG16Float:      return kColorRg16f;
    case WGPUTextureFormat_RG11B10Ufloat:  return kColorRg11b10f;
    case WGPUTextureFormat_BGRA8Unorm:     return kColorBgra8;
    default:                               return kColorRgba8;
    }
}

bool WebGPUDevice::makeTexture(const TextureDesc& desc, const void* pixels, TextureRec& out) {
    if (!device_) {
        ES_LOG_ERROR("WebGPUDevice: no device to create a texture on");
        return false;
    }

    const u32 layers = desc.layers > 1 ? desc.layers : 1;
    WGPUTextureDescriptor td{};
    td.dimension = desc.volume ? WGPUTextureDimension_3D : WGPUTextureDimension_2D;
    td.format = toWGPUTextureFormat(desc.format);
    td.size = WGPUExtent3D{desc.width, desc.height, layers};
    td.sampleCount = desc.samples > 1 ? kMsaaSamples : 1;
    td.mipLevelCount = 1;
    if (desc.mipmaps && !desc.volume && td.sampleCount == 1 && !isDepthFormat(td.format)) {
        for (u32 side = std::max(desc.width, desc.height); side > 1; side >>= 1) ++td.mipLevelCount;
    }
    // Depth-stencil takes no upload and no readback (writeTexture cannot fill
    // it, CopySrc is refused on depth24plus) but IS sampled: an effect reads the
    // scene's depth. Colour carries CopySrc for the async readback seam.
    td.usage = isDepthFormat(td.format)
                   ? (WGPUTextureUsage_TextureBinding | WGPUTextureUsage_RenderAttachment)
                   : desc.volume
                   ? (WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst)
                   : (WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst |
                      WGPUTextureUsage_CopySrc | WGPUTextureUsage_RenderAttachment);
    // A compute target is also written by shaders. Only these formats have the capability in core WebGPU,
    // and one that does not is created plain rather than refused: the record says what it got.
    const bool storage = desc.storage && !desc.volume && td.sampleCount == 1 &&
                         (td.format == WGPUTextureFormat_RGBA8Unorm || td.format == WGPUTextureFormat_RGBA16Float ||
                          td.format == WGPUTextureFormat_RGBA32Float);
    if (storage) td.usage |= WGPUTextureUsage_StorageBinding;
    // WebGPU transfer commands require single-sample textures. The resolve
    // and the colour sample copy instead read multisampled attachments in a shader.
    if (td.sampleCount > 1) {
        td.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding;
    }

    WGPUTexture texture = wgpuDeviceCreateTexture(device_, &td);
    if (!texture) {
        ES_LOG_ERROR("WebGPUDevice: texture creation failed ({}x{})", desc.width, desc.height);
        return false;
    }

    WGPUTextureView view = nullptr;
    if (desc.volume) {
        // Never an attachment: the one view is the sampled one, every slice.
        WGPUTextureViewDescriptor vd{};
        vd.format = td.format;
        vd.dimension = WGPUTextureViewDimension_3D;
        vd.mipLevelCount = 1;
        vd.arrayLayerCount = 1;
        vd.aspect = WGPUTextureAspect_All;
        view = wgpuTextureCreateView(texture, &vd);
    } else if (desc.isArray()) {
        // Never an attachment, so the one view is the sampled one: every layer, every level.
        WGPUTextureViewDescriptor vd{};
        vd.format = td.format;
        vd.dimension = WGPUTextureViewDimension_2DArray;
        vd.mipLevelCount = td.mipLevelCount;
        vd.arrayLayerCount = layers;
        vd.aspect = WGPUTextureAspect_All;
        view = wgpuTextureCreateView(texture, &vd);
    } else if (td.mipLevelCount > 1) {
        WGPUTextureViewDescriptor vd{};
        vd.format = td.format;
        vd.dimension = WGPUTextureViewDimension_2D;
        vd.mipLevelCount = 1;
        vd.arrayLayerCount = 1;
        vd.aspect = WGPUTextureAspect_All;
        view = wgpuTextureCreateView(texture, &vd);
    } else {
        view = wgpuTextureCreateView(texture, nullptr);
    }
    // A depth-stencil texture has two aspects and a sample may name only one, so
    // the view a binding uses is depth-only. Every other format samples through
    // the view it already has — the two members alias, and cleanup knows it.
    WGPUTextureView sampleView = view;
    if (isDepthFormat(td.format)) {
        WGPUTextureViewDescriptor vd{};
        // The ASPECT's format, not the texture's: a depth-only view of a
        // depth24plus-stencil8 texture is a depth24plus view, and asking for it
        // under the combined format is rejected as incompatible.
        vd.format = td.format == WGPUTextureFormat_Depth24PlusStencil8
                        ? WGPUTextureFormat_Depth24Plus
                        : td.format;
        vd.dimension = WGPUTextureViewDimension_2D;
        vd.mipLevelCount = 1;
        vd.arrayLayerCount = 1;
        vd.aspect = WGPUTextureAspect_DepthOnly;
        sampleView = wgpuTextureCreateView(texture, &vd);
    } else if (td.mipLevelCount > 1 && !desc.layered()) {
        sampleView = wgpuTextureCreateView(texture, nullptr);
    }

    out = TextureRec{texture, view, sampleView,
                     desc.width, desc.height, td.format, desc.format,
                     packSamplerKey(desc.minFilter, desc.magFilter, desc.wrapS, desc.wrapT, td.mipLevelCount > 1),
                     td.sampleCount, td.mipLevelCount};
    out.storage = storage;
    out.layers = layers;
    out.volume = desc.volume;
    out.array = desc.isArray();
    if (out.array && td.sampleCount == 1 && !isDepthFormat(td.format)) {
        // Each layer as a 2D view of its own, for a pass that draws into it: an attachment is one layer of one level.
        out.layerViews.reserve(layers);
        for (u32 layer = 0; layer < layers; ++layer) {
            WGPUTextureViewDescriptor lv{};
            lv.format = td.format;
            lv.dimension = WGPUTextureViewDimension_2D;
            lv.baseMipLevel = 0;
            lv.mipLevelCount = 1;
            lv.baseArrayLayer = layer;
            lv.arrayLayerCount = 1;
            lv.aspect = WGPUTextureAspect_All;
            out.layerViews.push_back(wgpuTextureCreateView(texture, &lv));
        }
    }

    if (pixels && !isDepthFormat(td.format) && desc.layered()) {
        // An array takes its layers in the rows given, as GL does (which cannot flip a 3D upload); a volume its slices,
        // each written at its depth as a layer is at its index.
        const usize layerBytes = static_cast<usize>(desc.width) * desc.height * gfxBytesPerPixel(desc.format);
        for (u32 layer = 0; layer < layers; ++layer) {
            writeTexture(out, 0, 0, desc.width, desc.height,
                         static_cast<const u8*>(pixels) + layerBytes * layer, false, layer);
        }
        if (out.mipLevels > 1) buildMipChain(out);
    } else if (pixels && !isDepthFormat(td.format)) {
        // desc.flipY, not false: the caller's orientation request has to reach the
        // upload, which is where the row reversal happens (see writeTexture).
        writeTexture(out, 0, 0, desc.width, desc.height, pixels, desc.flipY);
        if (out.mipLevels > 1) buildMipChain(out);
    }
    return true;
}

bool WebGPUDevice::backendCreateTexture(u32 id, const TextureDesc& desc, const void* pixels) {
    TextureRec rec;
    if (!makeTexture(desc, pixels, rec)) return false;
    textures_[id] = rec;
    invalidateTextureGroups();
    return true;
}

bool WebGPUDevice::backendCreateCompressedTexture(u32 id, const TextureDesc& desc, GfxCompressedFormat format,
                                                  const void* data, u32 byteLength, u32 mipLevels) {
    if (!device_ || !queue_) {
        ES_LOG_ERROR("WebGPUDevice::createCompressedTexture: no device");
        return false;
    }
    const WGPUTextureFormat wgpuFmt = toWGPUCompressedFormat(format);
    if (wgpuFmt == WGPUTextureFormat_Undefined) {
        ES_LOG_ERROR("WebGPUDevice::createCompressedTexture: unmapped format");
        return false;
    }
    // Dawn can return an error texture and report the validation failure asynchronously.
    // Reject an invalid base before it can enter the resource pool as a successful upload.
    if (gfxWholeBlockLevels(format, desc.width, desc.height, 1) == 0) return false;
    const u32 levels = mipLevels ? mipLevels : 1;

    WGPUTextureDescriptor td{};
    td.dimension = WGPUTextureDimension_2D;
    td.format = wgpuFmt;
    td.size = WGPUExtent3D{desc.width, desc.height, 1};
    td.mipLevelCount = levels;
    td.sampleCount = 1;
    td.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst;   // compressed = sampled, never a target

    WGPUTexture texture = wgpuDeviceCreateTexture(device_, &td);
    if (!texture) {
        ES_LOG_ERROR("WebGPUDevice::createCompressedTexture: creation failed ({}x{})", desc.width, desc.height);
        return false;
    }

    // Upload each mip level from the concatenated pyramid. writeTexture counts
    // BLOCKS, not pixels (a partial edge block still counts a whole block).
    const GfxBlockInfo bi = gfxCompressedBlockInfo(format);
    const u8* ptr = static_cast<const u8*>(data);
    const u8* end = ptr + byteLength;
    for (u32 level = 0; ptr && level < levels; ++level) {
        const u32 lw = (desc.width >> level) ? (desc.width >> level) : 1u;
        const u32 lh = (desc.height >> level) ? (desc.height >> level) : 1u;
        const u32 blocksX = (lw + bi.blockWidth - 1) / bi.blockWidth;
        const u32 blocksY = (lh + bi.blockHeight - 1) / bi.blockHeight;
        const u32 levelBytes = blocksX * blocksY * bi.bytesPerBlock;
        if (levelBytes > static_cast<usize>(end - ptr)) break;   // truncated pyramid
        WGPUTexelCopyTextureInfo dst{};
        dst.texture = texture;
        dst.mipLevel = level;
        dst.origin = WGPUOrigin3D{0, 0, 0};
        WGPUTexelCopyBufferLayout layout{};
        layout.bytesPerRow = blocksX * bi.bytesPerBlock;
        layout.rowsPerImage = blocksY;
        // The level's physical size, whole blocks: a level 634 texels tall is stored as 636, and a copy must name whole blocks. Its last
        // block row holds texels past the edge, which the sampler never reads.
        WGPUExtent3D extent{blocksX * bi.blockWidth, blocksY * bi.blockHeight, 1};
        wgpuQueueWriteTexture(queue_, &dst, ptr, levelBytes, &layout, &extent);
        ptr += levelBytes;
    }

    // A compressed texture is never a depth one, so it samples through the view
    // it already has — the two members alias, as they do for any colour format.
    WGPUTextureView view = wgpuTextureCreateView(texture, nullptr);
    textures_[id] = TextureRec{texture, view, view,
                               desc.width, desc.height, wgpuFmt, desc.format,
                               packSamplerKey(desc.minFilter, desc.magFilter,
                                              desc.wrapS, desc.wrapT, levels > 1)};
    invalidateTextureGroups();
    return true;
}

void WebGPUDevice::releaseTexture(TextureRec& rec) {
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
    if (metal_compute_ && rec.texture) metal_compute_->forgetTexture(rec.texture);
#endif
    // The sample view first, and only when it is a view of its own: for a colour
    // texture it aliases `view`, and releasing that twice frees a live object.
    if (rec.sampleView && rec.sampleView != rec.view) {
        evictBindGroups(static_cast<u64>(reinterpret_cast<uintptr_t>(rec.sampleView)));
        wgpuTextureViewRelease(rec.sampleView);
    }
    if (rec.view) {
        evictBindGroups(static_cast<u64>(reinterpret_cast<uintptr_t>(rec.view)));
        wgpuTextureViewRelease(rec.view);
    }
    for (WGPUTextureView layer : rec.layerViews) {
        if (layer) wgpuTextureViewRelease(layer);
    }
    if (rec.texture) wgpuTextureRelease(rec.texture);
    rec = TextureRec{};
}

void WebGPUDevice::backendDeleteTexture(u32 id) {
    auto it = textures_.find(id);
    if (it == textures_.end()) return;
    releaseTexture(it->second);
    textures_.erase(it);
}

void WebGPUDevice::backendMoveTexture(u32 into, u32 from) {
    auto it = textures_.find(from);
    if (it == textures_.end()) return;
    textures_[into] = it->second;
    textures_.erase(from);
    invalidateTextureGroups();
}

bool WebGPUDevice::backendUpdateTexture(u32 id, i32 x, i32 y, u32 width, u32 height,
                                        const void* pixels, bool flipY) {
    auto it = textures_.find(id);
    if (it == textures_.end()) return false;
    submitBeforeWrite(it->second);
    return writeTexture(it->second, x, y, width, height, pixels, flipY);
}

bool WebGPUDevice::writeTexture(const TextureRec& rec, i32 x, i32 y, u32 width, u32 height,
                                const void* pixels, bool flipY, u32 layer) {
    if (!pixels || !queue_ || !rec.texture) return false;
    if (isDepthFormat(rec.format)) {
        ES_LOG_ERROR("WebGPUDevice::updateTexture: depth-stencil textures are attachment-only");
        return false;
    }
    WGPUTexelCopyTextureInfo dst{};
    dst.texture = rec.texture;
    dst.origin = WGPUOrigin3D{static_cast<u32>(x), static_cast<u32>(y), layer};

    // Source rows are what the caller allocated; destination rows are the texel
    // size WebGPU stores. They differ for RGB8, which has no WebGPU format and so
    // lands in an RGBA8 texture — reading dstRow from the source is the over-read.
    const u32 srcBpp = gfxBytesPerPixel(rec.srcFormat);
    const u32 dstBpp = wgpuBytesPerPixel(rec.srcFormat);
    const usize dstRow = static_cast<usize>(width) * dstBpp;

    WGPUTexelCopyBufferLayout layout{};
    layout.bytesPerRow = static_cast<u32>(dstRow);
    layout.rowsPerImage = height;

    // Decoded images arrive top-first while the engine samples v upward. GL flips
    // with UNPACK_FLIP_Y_WEBGL; WebGPU has no pixel-store parameter, so rows are
    // reversed here — the same bytes GL sends, which is what keeps the two equal.
    const bool reverseRows = flipY && height > 1;
    std::vector<u8> staged;
    const void* src = pixels;
    if (reverseRows || srcBpp != dstBpp) {
        staged.resize(dstRow * height);
        stageTextureRows(staged.data(), static_cast<const u8*>(pixels),
                         width, height, srcBpp, dstBpp, reverseRows);
        src = staged.data();
    }

    WGPUExtent3D extent{width, height, 1};
    wgpuQueueWriteTexture(queue_, &dst, src, dstRow * height, &layout, &extent);
    return true;
}

void WebGPUDevice::backendSetTextureParams(u32 id, const TextureDesc& desc) {
    // GL's texture-object sampler state, de-combined: the texture record carries
    // its params key and the bind group pairs it with a cached sampler object.
    auto it = textures_.find(id);
    if (it == textures_.end()) return;
    // A sampling edit changes filtering and wrap. The uploaded mip chain belongs to the texture.
    const bool hasMipChain = (it->second.samplerKey & kSamplerHasMipChain) != 0;
    const u8 key = packSamplerKey(desc.minFilter, desc.magFilter, desc.wrapS, desc.wrapT, hasMipChain);
    if (it->second.samplerKey == key) return;
    it->second.samplerKey = key;
    invalidateTextureGroups();
}

void WebGPUDevice::backendGenerateMipmaps(u32 id, const void*, bool) {
    auto it = textures_.find(id);
    if (it != textures_.end() && it->second.mipLevels > 1) buildMipChain(it->second);
}

void WebGPUDevice::bindTexture(u32 slot, TextureHandle texture) {
    if (slot >= kTextureSlots) return;
    const u32 id = static_cast<u32>(texture);
    if (texture_slots_[slot] != id) {
        texture_slots_[slot] = id;
        texture_group_dirty_ = true;
    }
}

bool WebGPUDevice::supportsCompressedFormat(GfxCompressedFormat format) {
    if (toWGPUCompressedFormat(format) == WGPUTextureFormat_Undefined) return false;
    if (!device_) return false;
    // The DEVICE, not the adapter: a format the adapter offers is unusable until
    // the device was created asking for its feature, and createTexture rejects it
    // — which arrives as a texture that never loaded rather than as this answer.
    return wgpuDeviceHasFeature(device_, compressionFeatureFor(format)) != 0;
}

// =============================================================================
// Programs (WGSL shader modules)
// =============================================================================

bool WebGPUDevice::backendCreateProgram(u32 id, const GfxShaderSource& source,
                                        const GfxAttribBinding*, u32,
                                        std::string* outLog, GfxShaderStage* outFailedStage) {
    if (source.language != GfxShaderLanguage::WGSL) {
        if (outLog) *outLog = "WebGPUDevice compiles WGSL only";
        if (outFailedStage) *outFailedStage = GfxShaderStage::Vertex;
        ES_LOG_ERROR("WebGPUDevice::createProgram: unsupported shader language");
        return false;
    }
    if (!device_) {
        if (outLog) *outLog = "no WGPUDevice";
        ES_LOG_ERROR("WebGPUDevice::createProgram: no device");
        return false;
    }

    // A stage that names `tN`/`sN` without declaring it cannot compile, and WebGPU says
    // so as an invalid PIPELINE naming no shader — so the refusal is here, where the
    // source is still in hand. check-wgsl-twin holds the repo's own to the same rule.
    const auto undeclared = [&](const char* src, const char* stage) -> bool {
        u32 reachedTex = 0;
        u32 reachedSam = 0;
        scanWGSLReachedUnits(src, reachedTex, reachedSam);
        const u64 declared = scanWGSLBindingMask(src, 1);
        for (u32 unit = 0; unit < 16; ++unit) {
            const bool tex = (reachedTex & (1u << unit)) != 0
                             && (declared & (u64{1} << textureBindingForUnit(unit))) == 0;
            const bool sam = (reachedSam & (1u << unit)) != 0
                             && (declared & (u64{1} << samplerBindingForUnit(unit))) == 0;
            if (!tex && !sam) continue;
            if (outLog) {
                *outLog = std::string("the ") + stage + " stage reaches "
                        + (tex ? "t" : "s") + std::to_string(unit) + " and declares no binding for it";
            }
            ES_LOG_ERROR("WebGPUDevice::createProgram: the {} stage reaches {}{} and declares "
                         "no binding for it", stage, tex ? "t" : "s", unit);
            return true;
        }
        return false;
    };
    if (undeclared(source.vertexSrc, "vertex")) {
        if (outFailedStage) *outFailedStage = GfxShaderStage::Vertex;
        return false;
    }
    if (undeclared(source.fragmentSrc, "fragment")) {
        if (outFailedStage) *outFailedStage = GfxShaderStage::Fragment;
        return false;
    }

    auto makeModule = [&](const char* code) -> WGPUShaderModule {
        WGPUShaderSourceWGSL wgsl{};
        wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
        wgsl.code = sv(code);
        WGPUShaderModuleDescriptor md{};
        md.nextInChain = &wgsl.chain;
        auto module = wgpuDeviceCreateShaderModule(device_, &md);
#if !defined(__EMSCRIPTEN__)
        if (module) {
            auto error = shaderModuleError(instance_, module);
            if (!error.empty()) {
                if (outLog) *outLog = std::move(error);
                wgpuShaderModuleRelease(module);
                return nullptr;
            }
        }
#endif
        return module;
    };

    ProgramRec rec{};
    rec.vertex = makeModule(source.vertexSrc);
    if (rec.vertex) rec.fragment = makeModule(source.fragmentSrc);
    if (!rec.vertex || !rec.fragment) {
        if (rec.vertex) wgpuShaderModuleRelease(rec.vertex);
        if (outLog && outLog->empty()) *outLog = "shader module creation failed";
        if (outFailedStage) *outFailedStage = rec.vertex ? GfxShaderStage::Fragment : GfxShaderStage::Vertex;
        return false;
    }
    // Reflection-by-scan: bind groups must match the pipeline's auto layout
    // exactly, so record which group-0 UBO slots and group-1 texture/sampler
    // bindings the program declares (twin discipline: declare = use).
    rec.group0Mask = scanWGSLBindingMask(source.vertexSrc, 0) |
                     scanWGSLBindingMask(source.fragmentSrc, 0);
    rec.group1Mask = scanWGSLBindingMask(source.vertexSrc, 1) |
                     scanWGSLBindingMask(source.fragmentSrc, 1);
    for (u32 unit = 0; unit < kTextureSlots; ++unit) {
        const u64 bindings = (u64{1} << textureBindingForUnit(unit)) | (u64{1} << samplerBindingForUnit(unit));
        if (rec.group1Mask & bindings) rec.sampledUnits |= 1u << unit;
    }
    rec.group1DepthMask = scanWGSLDepthTextureMask(source.vertexSrc, 1) |
                          scanWGSLDepthTextureMask(source.fragmentSrc, 1);
    rec.group1ArrayMask = scanWGSLArrayTextureMask(source.vertexSrc, 1) |
                          scanWGSLArrayTextureMask(source.fragmentSrc, 1);
    rec.group1VolumeMask = scanWGSLVolumeTextureMask(source.vertexSrc, 1) |
                           scanWGSLVolumeTextureMask(source.fragmentSrc, 1);
    // What the VERTEX stage declares, on its own: a sampled texture is visible
    // to the fragment stage alone unless the layout says otherwise, and reading
    // one it was not given is a pipeline WebGPU rejects with nothing named.
    rec.group1VertexMask = scanWGSLBindingMask(source.vertexSrc, 1);
    rec.group1FragmentMask = scanWGSLBindingMask(source.fragmentSrc, 1);
    programs_[id] = rec;
    return true;
}

std::optional<u32> WebGPUDevice::backendSamplerUnits(u32 program) {
    const auto it = programs_.find(program);
    if (it == programs_.end()) return std::nullopt;
    return it->second.sampledUnits;
}

void WebGPUDevice::backendDeleteProgram(u32 id) {
    auto it = programs_.find(id);
    if (it == programs_.end()) return;
    if (it->second.vertex) wgpuShaderModuleRelease(it->second.vertex);
    if (it->second.fragment) wgpuShaderModuleRelease(it->second.fragment);
    programs_.erase(it);
}

// =============================================================================
// Pipelines (descriptors retained; WGPURenderPipeline built lazily per pass
// depth-stencil shape — WebGPU validates that coupling, GL never had it)
// =============================================================================

WGPURenderPipeline WebGPUDevice::ensurePipeline(const PipelineDesc& desc, PipelineRec& built) {
    const u32 dsVariant = dsVariantOf(pass_ds_format_);
    const bool writesAlbedo = pass_albedo_ && desc.gbuffer && desc.albedo;
    const u32 gbufferVariant = !pass_gbuffer_ ? kGBufferNone
                              : writesAlbedo ? kGBufferWritesAlbedo
                              : desc.gbuffer ? kGBufferWrites : kGBufferSkips;
    const u32 variant = ((dsVariant * kColorVariantCount + colorVariantOf(pass_color_format_))
                         * kSampleVariantCount + (pass_samples_ > 1 ? kMultiSample : kSingleSample))
                        * kGBufferVariantCount + gbufferVariant;
    if (built.variants[variant]) return built.variants[variant];

    auto progIt = programs_.find(static_cast<u32>(desc.program));
    const VertexLayoutDesc* layout = vertexLayoutDesc(desc.vertexLayout);
    if (progIt == programs_.end() || !layout) {
        ES_LOG_ERROR("WebGPUDevice::ensurePipeline: missing program or layout");
        return nullptr;
    }
    const VertexLayoutDesc& vl = *layout;

    // RHI layout (attributes across up to 2 slots) -> per-slot WGPU buffer layouts.
    WGPUVertexAttribute attrs[MAX_VERTEX_ATTRIBUTES] = {};
    WGPUVertexBufferLayout slots[MAX_VERTEX_BUFFER_SLOTS] = {};
    u32 attrCursor = 0;
    u32 slotCount = 0;
    for (u32 slot = 0; slot < MAX_VERTEX_BUFFER_SLOTS; ++slot) {
        const u32 first = attrCursor;
        for (u32 i = 0; i < vl.attributeCount; ++i) {
            const auto& a = vl.attributes[i];
            if (a.bufferSlot != slot) continue;
            attrs[attrCursor].format = toWGPUVertexFormat(a.components, a.type, a.normalized);
            attrs[attrCursor].offset = a.offset;
            attrs[attrCursor].shaderLocation = a.location;
            ++attrCursor;
        }
        if (attrCursor == first) continue;
        slots[slotCount].stepMode = vl.instanceStep[slot] ? WGPUVertexStepMode_Instance
                                                          : WGPUVertexStepMode_Vertex;
        slots[slotCount].arrayStride = vl.strides[slot];
        slots[slotCount].attributeCount = attrCursor - first;
        slots[slotCount].attributes = &attrs[first];
        ++slotCount;
    }

    const BlendStateWGPU blend = toWGPUBlend(desc.blend, desc.layerAlpha);
    WGPUBlendState blendState{};
    blendState.color = blend.color;
    blendState.alpha = blend.alpha;

    WGPUColorTargetState targets[3]{};
    targets[0].format = pass_color_format_;
    targets[0].blend = desc.blendEnabled ? &blendState : nullptr;
    // The surface pass's draw writes the record and leaves the colour its colour draw wrote.
    targets[0].writeMask = (writesStencil(desc.stencil) || !desc.colorWrite || desc.surfaceOverlay) ? WGPUColorWriteMask_None
                                                                                                    : WGPUColorWriteMask_All;
    // The second attachment: write mask empty unless the shader writes it, never blended.
    targets[1].format = WGPUTextureFormat_RGBA8Unorm;
    targets[1].writeMask = (desc.gbuffer && desc.colorWrite && !writesStencil(desc.stencil)) ? WGPUColorWriteMask_All
                                                                         : WGPUColorWriteMask_None;
    // The third, the albedo, the same way: written only by a shader that has a location-2 output.
    targets[2].format = WGPUTextureFormat_RGBA8Unorm;
    targets[2].writeMask = (writesAlbedo && desc.colorWrite && !writesStencil(desc.stencil)) ? WGPUColorWriteMask_All
                                                                                         : WGPUColorWriteMask_None;

    WGPUFragmentState fragment{};
    fragment.module = progIt->second.fragment;
    fragment.entryPoint = sv("fs_main");
    fragment.targetCount = !pass_gbuffer_ ? 1 : pass_albedo_ ? 3 : 2;
    fragment.targets = targets;

    WGPURenderPipelineDescriptor pd{};
    // Explicit layout from binding masks, shared with flushBindGroup, so unbound declarations are legal.
    pd.layout = pipelineLayoutFor(progIt->second);
    built.uniformLayout = progIt->second.uniformLayout;
    built.textureLayout = progIt->second.textureLayout;
    pd.vertex.module = progIt->second.vertex;
    pd.vertex.entryPoint = sv("vs_main");
    pd.vertex.bufferCount = slotCount;
    pd.vertex.buffers = slots;
    pd.primitive.topology = desc.topology == GfxTopology::Lines ? WGPUPrimitiveTopology_LineList
                                                                : WGPUPrimitiveTopology_TriangleList;
    // Every vertex stage of this device turns clip y over, so a target's rows land bottom-up as GL lays them; that mirrors
    // each triangle on the way to the target, so the winding GL calls front (counter-clockwise) arrives clockwise.
    pd.primitive.frontFace = WGPUFrontFace_CW;
    pd.primitive.cullMode = toWGPUCullMode(desc.cullEnabled, desc.cullFront);
    // The pass's count, which WebGPU validates against the attachment: a pipeline
    // built for one sample cannot draw into a multisampled target at all.
    pd.multisample.count = pass_samples_;
    pd.multisample.mask = 0xFFFFFFFFu;
    // WebGPU refuses coverage from alpha on a single-sampled pipeline.
    pd.multisample.alphaToCoverageEnabled = desc.alphaToCoverage && pass_samples_ > 1;
    pd.fragment = &fragment;
    WGPUDepthStencilState ds{};
    if (dsVariant != kDsNone) {
        ds = toWGPUDepthStencil(desc, pass_ds_format_);
        pd.depthStencil = &ds;
    } else if (desc.depthTest || desc.stencil != GfxStencilMode::Off) {
        ES_LOG_WARN("WebGPUDevice::ensurePipeline: depth/stencil requested but the "
                    "pass target has no depth-stencil attachment");
    }

    built.variants[variant] = wgpuDeviceCreateRenderPipeline(device_, &pd);
    if (!built.variants[variant]) {
        ES_LOG_ERROR("WebGPUDevice::ensurePipeline: creation failed");
    }
    return built.variants[variant];
}

void WebGPUDevice::backendSetPipeline(u32 id, const PipelineDesc&) {
    bound_pipeline_ = id;
    if (pass_) bindPassPipeline();
}

void WebGPUDevice::backendDeletePipeline(u32 id) {
    if (pass_pipeline_id_ == id) pass_pipeline_ = nullptr;
    const auto it = pipelines_.find(id);
    if (it == pipelines_.end()) return;
    // The variants alone are owned here: the bind group layouts are shared. An open pass holds its own reference.
    for (WGPURenderPipeline variant : it->second.variants) {
        if (variant) wgpuRenderPipelineRelease(variant);
    }
    pipelines_.erase(it);
}

void WebGPUDevice::backendInvalidatePipelineCache() {
    pass_pipeline_ = nullptr;
    uniform_group_dirty_ = texture_group_dirty_ = true;
}

bool WebGPUDevice::bindPassPipeline() {
    if (pass_pipeline_ && pass_pipeline_id_ == bound_pipeline_) return true;
    const PipelineDesc* desc = pipelineDesc(PipelineHandle{bound_pipeline_});
    if (!desc || !device_) return false;
    auto& built = pipelines_[bound_pipeline_];
    const WGPURenderPipeline pipeline = ensurePipeline(*desc, built);
    if (!pipeline) return false;
    wgpuRenderPassEncoderSetPipeline(pass_, pipeline);
    // A pipeline switch preserves the encoder's bind groups. Keep compatible
    // groups until their resources change or the encoder state is invalidated.
    uniform_group_dirty_ |= !pass_pipeline_ || pass_uniform_layout_ != built.uniformLayout;
    texture_group_dirty_ |= !pass_pipeline_ || pass_texture_layout_ != built.textureLayout;
    pass_uniform_layout_ = built.uniformLayout;
    pass_texture_layout_ = built.textureLayout;
    pass_pipeline_ = pipeline;
    pass_pipeline_id_ = bound_pipeline_;
    pass_depth_tested_ = desc->depthTest;
    return true;
}

void WebGPUDevice::setStencilReference(i32 reference) {
    stencil_ref_ = reference;
    if (pass_) wgpuRenderPassEncoderSetStencilReference(pass_, static_cast<u32>(reference));
}

WGPUSampler WebGPUDevice::samplerFor(u8 key) {
    auto it = samplers_.find(key);
    if (it != samplers_.end()) return it->second;
    if (!device_) return nullptr;

    WGPUSamplerDescriptor sd{};
    sd.minFilter = (key & 1u) ? WGPUFilterMode_Nearest : WGPUFilterMode_Linear;
    sd.magFilter = (key & 2u) ? WGPUFilterMode_Nearest : WGPUFilterMode_Linear;
    sd.addressModeU = toWGPUAddressMode(static_cast<TextureWrap>((key >> 2) & 3u));
    sd.addressModeV = toWGPUAddressMode(static_cast<TextureWrap>((key >> 4) & 3u));
    sd.addressModeW = WGPUAddressMode_ClampToEdge;
    // Match the minification filter between mip levels as well as within each level.
    sd.mipmapFilter = (key & 1u) ? WGPUMipmapFilterMode_Nearest : WGPUMipmapFilterMode_Linear;
    sd.lodMinClamp = 0.0f;
    sd.lodMaxClamp = 32.0f;
    // Match GL: only mipmapped linear textures get extra samples along the footprint's long side.
    // A base-level atlas or data texture keeps its ordinary bilinear footprint.
    sd.maxAnisotropy = (key & kSamplerHasMipChain) && (key & 3u) == 0u ? 16 : 1;
    WGPUSampler sampler = wgpuDeviceCreateSampler(device_, &sd);
    samplers_[key] = sampler;
    return sampler;
}

// Depth resolve by a fullscreen pass, taking the nearest covered sample; stencil is not resolved.

WGPURenderPipeline WebGPUDevice::ensureDepthResolvePipeline(WGPUTextureFormat format) {
    const u32 key = static_cast<u32>(format);
    auto it = depth_resolve_pipelines_.find(key);
    if (it != depth_resolve_pipelines_.end()) return it->second;
    if (!device_) return nullptr;

    static const char* kVS = R"(
@vertex fn vs_main(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {
    var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(3.0, 1.0), vec2f(-1.0, 1.0));
    return vec4f(p[i], 0.0, 1.0);
}
)";
    static const char* kFS = R"(
@group(0) @binding(0) var src : texture_depth_multisampled_2d;
@fragment fn fs_main(@builtin(position) pos : vec4f) -> @builtin(frag_depth) f32 {
    let pixel = vec2i(pos.xy);
    var depth = textureLoad(src, pixel, 0);
    let samples = textureNumSamples(src);
    for (var sample = 1u; sample < samples; sample += 1u) {
        depth = min(depth, textureLoad(src, pixel, i32(sample)));
    }
    return depth;
}
)";
    auto makeModule = [&](const char* code) {
        WGPUShaderSourceWGSL wgsl{};
        wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
        wgsl.code = sv(code);
        WGPUShaderModuleDescriptor md{};
        md.nextInChain = &wgsl.chain;
        return wgpuDeviceCreateShaderModule(device_, &md);
    };
    if (!depth_resolve_vs_) depth_resolve_vs_ = makeModule(kVS);
    if (!depth_resolve_fs_) depth_resolve_fs_ = makeModule(kFS);
    if (!depth_resolve_bgl_) {
        WGPUBindGroupLayoutEntry ble{};
        ble.binding = 0;
        ble.visibility = WGPUShaderStage_Fragment;
        ble.texture.sampleType = WGPUTextureSampleType_Depth;
        ble.texture.viewDimension = WGPUTextureViewDimension_2D;
        ble.texture.multisampled = true;
        WGPUBindGroupLayoutDescriptor bld{};
        bld.entryCount = 1;
        bld.entries = &ble;
        depth_resolve_bgl_ = wgpuDeviceCreateBindGroupLayout(device_, &bld);
        WGPUPipelineLayoutDescriptor pld{};
        pld.bindGroupLayoutCount = 1;
        pld.bindGroupLayouts = &depth_resolve_bgl_;
        depth_resolve_layout_ = wgpuDeviceCreatePipelineLayout(device_, &pld);
    }

    WGPURenderPipelineDescriptor pd{};
    pd.layout = depth_resolve_layout_;
    pd.vertex.module = depth_resolve_vs_;
    pd.vertex.entryPoint = sv("vs_main");
    pd.primitive.topology = WGPUPrimitiveTopology_TriangleList;
    pd.primitive.frontFace = WGPUFrontFace_CCW;
    pd.primitive.cullMode = WGPUCullMode_None;
    pd.multisample.count = 1;
    pd.multisample.mask = 0xFFFFFFFFu;
    // No colour target: the pass writes depth and nothing else.
    WGPUFragmentState fragment{};
    fragment.module = depth_resolve_fs_;
    fragment.entryPoint = sv("fs_main");
    fragment.targetCount = 0;
    pd.fragment = &fragment;
    WGPUDepthStencilState ds{};
    ds.format = format;
    ds.depthWriteEnabled = WGPUOptionalBool_True;
    ds.depthCompare = WGPUCompareFunction_Always;
    WGPUStencilFaceState face{};
    face.compare = WGPUCompareFunction_Always;
    face.failOp = WGPUStencilOperation_Keep;
    face.depthFailOp = WGPUStencilOperation_Keep;
    face.passOp = WGPUStencilOperation_Keep;
    ds.stencilFront = face;
    ds.stencilBack = face;
    ds.stencilReadMask = 0xFFFFFFFFu;
    ds.stencilWriteMask = 0u;
    pd.depthStencil = &ds;

    WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(device_, &pd);
    if (!pipeline) ES_LOG_ERROR("WebGPUDevice: depth resolve pipeline creation failed");
    depth_resolve_pipelines_[key] = pipeline;
    return pipeline;
}

WGPURenderPipeline WebGPUDevice::ensureMipPipeline(WGPUTextureFormat format) {
    const u32 key = static_cast<u32>(format);
    auto it = mip_pipelines_.find(key);
    if (it != mip_pipelines_.end()) return it->second;
    if (!device_) return nullptr;

    // The triangle's uv runs down the target as its rows do, so a level keeps the
    // orientation of the one it is made from.
    static const char* kWGSL = R"(
struct VSOut { @builtin(position) pos : vec4f, @location(0) uv : vec2f };
@vertex fn vs_main(@builtin(vertex_index) i : u32) -> VSOut {
    var p = array<vec2f, 3>(vec2f(-1.0, 1.0), vec2f(3.0, 1.0), vec2f(-1.0, -3.0));
    var out : VSOut;
    out.pos = vec4f(p[i], 0.0, 1.0);
    out.uv = vec2f(p[i].x * 0.5 + 0.5, 0.5 - p[i].y * 0.5);
    return out;
}
@group(0) @binding(0) var src : texture_2d<f32>;
@group(0) @binding(1) var smp : sampler;
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    let sourceSize = textureDimensions(src);
    let destSize = max(sourceSize / 2u, vec2u(1));
    if (all(max(sourceSize, vec2u(2)) == destSize * 2u)) {
        return textureSampleLevel(src, smp, v.uv, 0.0);
    }

    // The destination rounds down, so odd source extents cover up to three texels per axis.
    // Express the overlap in integer units of 1 / destSize to share edge texels exactly.
    let low = vec2u(v.pos.xy) * sourceSize;
    let high = low + sourceSize;
    let first = low / destSize;
    let end = (high + destSize - vec2u(1)) / destSize;
    var sum = vec4f(0.0);
    for (var y = first.y; y < end.y; y++) {
        let wy = min(high.y, (y + 1u) * destSize.y) - max(low.y, y * destSize.y);
        for (var x = first.x; x < end.x; x++) {
            let wx = min(high.x, (x + 1u) * destSize.x) - max(low.x, x * destSize.x);
            sum += textureLoad(src, vec2i(i32(x), i32(y)), 0) * f32(wx * wy);
        }
    }
    return sum / f32(sourceSize.x * sourceSize.y);
}
)";
    if (!mip_module_) {
        WGPUShaderSourceWGSL wgsl{};
        wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
        wgsl.code = sv(kWGSL);
        WGPUShaderModuleDescriptor md{};
        md.nextInChain = &wgsl.chain;
        mip_module_ = wgpuDeviceCreateShaderModule(device_, &md);
    }
    if (!mip_bgl_) {
        WGPUBindGroupLayoutEntry entries[2]{};
        entries[0].binding = 0;
        entries[0].visibility = WGPUShaderStage_Fragment;
        entries[0].texture.sampleType = WGPUTextureSampleType_Float;
        entries[0].texture.viewDimension = WGPUTextureViewDimension_2D;
        entries[1].binding = 1;
        entries[1].visibility = WGPUShaderStage_Fragment;
        entries[1].sampler.type = WGPUSamplerBindingType_Filtering;
        WGPUBindGroupLayoutDescriptor bld{};
        bld.entryCount = 2;
        bld.entries = entries;
        mip_bgl_ = wgpuDeviceCreateBindGroupLayout(device_, &bld);
        WGPUPipelineLayoutDescriptor pld{};
        pld.bindGroupLayoutCount = 1;
        pld.bindGroupLayouts = &mip_bgl_;
        mip_layout_ = wgpuDeviceCreatePipelineLayout(device_, &pld);
        WGPUSamplerDescriptor sd{};
        sd.minFilter = WGPUFilterMode_Linear;
        sd.magFilter = WGPUFilterMode_Linear;
        sd.mipmapFilter = WGPUMipmapFilterMode_Nearest;
        sd.addressModeU = WGPUAddressMode_ClampToEdge;
        sd.addressModeV = WGPUAddressMode_ClampToEdge;
        sd.addressModeW = WGPUAddressMode_ClampToEdge;
        sd.lodMaxClamp = 32.0f;
        sd.maxAnisotropy = 1;
        mip_sampler_ = wgpuDeviceCreateSampler(device_, &sd);
    }

    WGPURenderPipelineDescriptor pd{};
    pd.layout = mip_layout_;
    pd.vertex.module = mip_module_;
    pd.vertex.entryPoint = sv("vs_main");
    pd.primitive.topology = WGPUPrimitiveTopology_TriangleList;
    pd.primitive.frontFace = WGPUFrontFace_CCW;
    pd.primitive.cullMode = WGPUCullMode_None;
    pd.multisample.count = 1;
    pd.multisample.mask = 0xFFFFFFFFu;
    WGPUColorTargetState target{};
    target.format = format;
    target.writeMask = WGPUColorWriteMask_All;
    WGPUFragmentState fragment{};
    fragment.module = mip_module_;
    fragment.entryPoint = sv("fs_main");
    fragment.targetCount = 1;
    fragment.targets = &target;
    pd.fragment = &fragment;

    WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(device_, &pd);
    if (!pipeline) ES_LOG_ERROR("WebGPUDevice: mip pipeline creation failed");
    mip_pipelines_[key] = pipeline;
    return pipeline;
}

void WebGPUDevice::buildMipChain(TextureRec& rec) {
    if (!device_ || !queue_ || rec.mipLevels < 2) return;
    WGPURenderPipeline pipeline = ensureMipPipeline(rec.format);
    if (!pipeline) return;

    flushDeferredClear();
    // Its own encoder: an upload can land in the middle of a frame, and the frame's encoder may have a pass open.
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    if (!encoder) return;
    // Each layer of an array is its own chain: views[layer * mipLevels + level] is one level of one layer.
    std::vector<WGPUTextureView> views;
    std::vector<WGPUBindGroup> groups;
    for (u32 layer = 0; layer < rec.layers; ++layer) {
        for (u32 level = 0; level < rec.mipLevels; ++level) {
            WGPUTextureViewDescriptor vd{};
            vd.format = rec.format;
            vd.dimension = WGPUTextureViewDimension_2D;
            vd.baseMipLevel = level;
            vd.mipLevelCount = 1;
            vd.baseArrayLayer = layer;
            vd.arrayLayerCount = 1;
            vd.aspect = WGPUTextureAspect_All;
            views.push_back(wgpuTextureCreateView(rec.texture, &vd));
        }
    }
    for (u32 step = 0; step < rec.layers * rec.mipLevels; ++step) {
        const u32 level = step % rec.mipLevels;
        if (level == 0) continue;
        WGPUBindGroupEntry entries[2]{};
        entries[0].binding = 0;
        entries[0].textureView = views[step - 1];
        entries[1].binding = 1;
        entries[1].sampler = mip_sampler_;
        WGPUBindGroupDescriptor bgd{};
        bgd.layout = mip_bgl_;
        bgd.entryCount = 2;
        bgd.entries = entries;
        WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &bgd);
        if (!group) break;
        groups.push_back(group);

        WGPURenderPassColorAttachment color{};
        color.view = views[step];
        color.depthSlice = WGPU_DEPTH_SLICE_UNDEFINED;
        color.loadOp = WGPULoadOp_Clear;
        color.storeOp = WGPUStoreOp_Store;
        WGPURenderPassDescriptor rp{};
        rp.colorAttachmentCount = 1;
        rp.colorAttachments = &color;
        WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &rp);
        submissions().pass();
        if (!pass) break;
        wgpuRenderPassEncoderSetPipeline(pass, pipeline);
        wgpuRenderPassEncoderSetBindGroup(pass, 0, group, 0, nullptr);
        wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
        wgpuRenderPassEncoderEnd(pass);
        wgpuRenderPassEncoderRelease(pass);
    }
    submit(encoder);
    rec.lastRead = webgpu::SubmitOrder::kUnnumbered;
    for (WGPUBindGroup group : groups) wgpuBindGroupRelease(group);
    for (WGPUTextureView view : views) wgpuTextureViewRelease(view);
}

void WebGPUDevice::resolveDepthAttachment(u32 msaaDepth, u32 resolveDepth) {
    if (!device_ || !encoder_) return;
    auto srcIt = textures_.find(msaaDepth);
    auto dstIt = textures_.find(resolveDepth);
    if (srcIt == textures_.end() || dstIt == textures_.end()) return;
    WGPURenderPipeline pipeline = ensureDepthResolvePipeline(dstIt->second.format);
    if (!pipeline) return;

    // The MULTISAMPLED view, not the depth-only sample view: a multisampled depth
    // texture is read through `texture_depth_multisampled_2d`, whose view carries
    // every aspect the texture has.
    WGPUBindGroupEntry entry{};
    entry.binding = 0;
    entry.textureView = srcIt->second.sampleView;
    WGPUBindGroupDescriptor bgd{};
    bgd.layout = depth_resolve_bgl_;
    bgd.entryCount = 1;
    bgd.entries = &entry;
    WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &bgd);
    if (!group) return;

    WGPURenderPassDepthStencilAttachment ds{};
    ds.view = dstIt->second.view;
    ds.depthLoadOp = WGPULoadOp_Clear;
    ds.depthStoreOp = WGPUStoreOp_Store;
    ds.depthClearValue = 1.0f;
    if (hasStencilPlanes(dstIt->second.format)) {
        ds.stencilLoadOp = WGPULoadOp_Clear;
        ds.stencilStoreOp = WGPUStoreOp_Store;
    }
    WGPURenderPassDescriptor rp{};
    rp.colorAttachmentCount = 0;
    rp.depthStencilAttachment = &ds;

    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder_, &rp);
    submissions().pass();
    if (pass) {
        wgpuRenderPassEncoderSetPipeline(pass, pipeline);
        wgpuRenderPassEncoderSetBindGroup(pass, 0, group, 0, nullptr);
        wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
        wgpuRenderPassEncoderEnd(pass);
        wgpuRenderPassEncoderRelease(pass);
    }
    wgpuBindGroupRelease(group);
}

// Scoped clears and stencil reset as fullscreen triangles at z = 1.

WGPURenderPipeline WebGPUDevice::ensureClearPipeline(bool color, bool depth, bool stencil) {
    // The sample count is part of the key for the same reason the formats are:
    // a clear pipeline is validated against the pass it runs in.
    const u32 key = (pass_gbuffer_ ? 1u << 12 : 0u) | (pass_albedo_ ? 1u << 13 : 0u) |
                    colorVariantOf(pass_color_format_) << 6 |
                    dsVariantOf(pass_ds_format_) << 4 |
                    (pass_samples_ > 1 ? 8u : 0u) |
                    (color ? 1u : 0u) | (depth ? 2u : 0u) | (stencil ? 4u : 0u);
    auto it = clear_pipelines_.find(key);
    if (it != clear_pipelines_.end()) return it->second;

    static const char* kClearVS = R"(
@vertex fn vs_main(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {
    var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(3.0, 1.0), vec2f(-1.0, 1.0));
    return vec4f(p[i], 1.0, 1.0);
}
)";
    static const char* kClearFS = R"(
struct ClearColor { value : vec4f };
@group(0) @binding(0) var<uniform> clearColor : ClearColor;
@fragment fn fs_main() -> @location(0) vec4f { return clearColor.value; }
)";
    auto makeModule = [&](const char* code) {
        WGPUShaderSourceWGSL wgsl{};
        wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
        wgsl.code = sv(code);
        WGPUShaderModuleDescriptor md{};
        md.nextInChain = &wgsl.chain;
        return wgpuDeviceCreateShaderModule(device_, &md);
    };

    // One explicit layout for the whole family, so the single bind group is
    // valid with every write-mask variant (auto layouts are per-pipeline).
    if (!clear_bgl_) {
        WGPUBindGroupLayoutEntry ble{};
        ble.binding = 0;
        ble.visibility = WGPUShaderStage_Fragment;
        ble.buffer.type = WGPUBufferBindingType_Uniform;
        ble.buffer.minBindingSize = 16;
        WGPUBindGroupLayoutDescriptor bld{};
        bld.entryCount = 1;
        bld.entries = &ble;
        clear_bgl_ = wgpuDeviceCreateBindGroupLayout(device_, &bld);

        WGPUPipelineLayoutDescriptor pld{};
        pld.bindGroupLayoutCount = 1;
        pld.bindGroupLayouts = &clear_bgl_;
        clear_layout_ = wgpuDeviceCreatePipelineLayout(device_, &pld);

        clear_color_buffer_ = makeBuffer(GfxBufferUsage::Uniform, 16, nullptr);
        WGPUBindGroupEntry entry{};
        entry.binding = 0;
        entry.buffer = clear_color_buffer_;
        entry.offset = 0;
        entry.size = 16;
        WGPUBindGroupDescriptor bgd{};
        bgd.layout = clear_bgl_;
        bgd.entryCount = 1;
        bgd.entries = &entry;
        clear_bind_group_ = wgpuDeviceCreateBindGroup(device_, &bgd);
    }

    WGPUShaderModule vs = makeModule(kClearVS);
    WGPUShaderModule fs = makeModule(kClearFS);

    WGPUColorTargetState clearTargets[3]{};
    clearTargets[0].format = pass_color_format_;
    clearTargets[0].writeMask = color ? WGPUColorWriteMask_All : WGPUColorWriteMask_None;
    // A scoped clear is the camera's background, which a surface record has no part in.
    clearTargets[1].format = WGPUTextureFormat_RGBA8Unorm;
    clearTargets[1].writeMask = WGPUColorWriteMask_None;
    clearTargets[2].format = WGPUTextureFormat_RGBA8Unorm;
    clearTargets[2].writeMask = WGPUColorWriteMask_None;

    WGPUFragmentState fragment{};
    fragment.module = fs;
    fragment.entryPoint = sv("fs_main");
    fragment.targetCount = !pass_gbuffer_ ? 1 : pass_albedo_ ? 3 : 2;
    fragment.targets = clearTargets;

    WGPURenderPipelineDescriptor pd{};
    pd.layout = clear_layout_;
    pd.vertex.module = vs;
    pd.vertex.entryPoint = sv("vs_main");
    pd.primitive.topology = WGPUPrimitiveTopology_TriangleList;
    pd.primitive.frontFace = WGPUFrontFace_CCW;
    pd.primitive.cullMode = WGPUCullMode_None;
    pd.multisample.count = pass_samples_;
    pd.multisample.mask = 0xFFFFFFFFu;
    pd.fragment = &fragment;

    WGPUDepthStencilState ds{};
    if (pass_ds_format_ != WGPUTextureFormat_Undefined) {
        ds.format = pass_ds_format_;
        ds.depthCompare = WGPUCompareFunction_Always;
        ds.depthWriteEnabled = depth ? WGPUOptionalBool_True : WGPUOptionalBool_False;
        WGPUStencilFaceState face{};
        face.compare = WGPUCompareFunction_Always;
        face.failOp = stencil ? WGPUStencilOperation_Replace : WGPUStencilOperation_Keep;
        face.depthFailOp = face.failOp;
        face.passOp = face.failOp;
        ds.stencilFront = face;
        ds.stencilBack = face;
        ds.stencilReadMask = 0xFFu;
        ds.stencilWriteMask = stencil ? 0xFFu : 0x00u;
        pd.depthStencil = &ds;
    }

    WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(device_, &pd);
    wgpuShaderModuleRelease(vs);
    wgpuShaderModuleRelease(fs);
    clear_pipelines_[key] = pipeline;
    return pipeline;
}

void WebGPUDevice::drawInternalClear(bool color, bool depth, bool stencil,
                                     const f32 rgba[4], i32 stencilValue,
                                     const RenderPassDesc* region) {
    if (!pass_ || !device_) return;
    WGPURenderPipeline pipeline = ensureClearPipeline(color, depth, stencil);
    if (!pipeline || !clear_bind_group_) return;

    std::array<f32, 4> wanted{};
    if (rgba) std::copy_n(rgba, 4, wanted.begin());
    if (color && wanted != clear_color_) {
        flushCommands();
        writeBufferPadded(clear_color_buffer_, 0, wanted.data(), 16);
        clear_color_ = wanted;
    }

    // A region rides its own scissor and restores the full target; without one
    // (mid-pass stencil reset) the currently active scissor applies — the same
    // rectangle glClear would have honored.
    if (region) {
        setScissor(region->clearX, region->clearY,
                   static_cast<i32>(region->clearW), static_cast<i32>(region->clearH));
    }
    wgpuRenderPassEncoderSetPipeline(pass_, pipeline);
    wgpuRenderPassEncoderSetBindGroup(pass_, 0, clear_bind_group_, 0, nullptr);
    if (stencil) {
        wgpuRenderPassEncoderSetStencilReference(pass_, static_cast<u32>(stencilValue));
    }
    wgpuRenderPassEncoderDraw(pass_, 3, 1, 0, 0);
    pass_drawn_ = true;
    if (region) setScissorTest(false);
    if (stencil) {
        wgpuRenderPassEncoderSetStencilReference(pass_, static_cast<u32>(stencil_ref_));
    }

    bound_pipeline_ = 0;
    pass_pipeline_ = nullptr;
    uniform_group_dirty_ = texture_group_dirty_ = true;
}

WGPURenderPipeline WebGPUDevice::ensureFlipPipeline(WGPUTextureFormat format, bool flip, u32 samples) {
    const bool multisampled = samples > 1;
    const u32 key = static_cast<u32>(format) | (flip ? 0u : 0x80000000u) | (multisampled ? samples << 24 : 0u);
    if (auto it = flip_pipelines_.find(key); it != flip_pipelines_.end()) return it->second;
    static const char* kFlipVS = R"(
@vertex fn vs_main(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {
    var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(3.0, 1.0), vec2f(-1.0, 1.0));
    return vec4f(p[i], 0.0, 1.0);
}
)";
    static const char* kFlipFS = R"(
@group(0) @binding(0) var source : texture_2d<f32>;
@fragment fn fs_main(@builtin(position) at : vec4f) -> @location(0) vec4f {
    let size = vec2i(textureDimensions(source));
    return textureLoad(source, vec2i(i32(at.x), size.y - 1 - i32(at.y)), 0);
}
)";
    static const char* kCopyFS = R"(
@group(0) @binding(0) var source : texture_2d<f32>;
@fragment fn fs_main(@builtin(position) at : vec4f) -> @location(0) vec4f {
    return textureLoad(source, vec2i(i32(at.x), i32(at.y)), 0);
}
)";
    static const char* kSampleCopyFS = R"(
@group(0) @binding(0) var source : texture_multisampled_2d<f32>;
@fragment fn fs_main(@builtin(position) at : vec4f, @builtin(sample_index) sample : u32) -> @location(0) vec4f {
    return textureLoad(source, vec2i(at.xy), i32(sample));
}
)";
    auto makeModule = [&](const char* code) {
        WGPUShaderSourceWGSL wgsl{};
        wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
        wgsl.code = sv(code);
        WGPUShaderModuleDescriptor md{};
        md.nextInChain = &wgsl.chain;
        return wgpuDeviceCreateShaderModule(device_, &md);
    };
    if (!multisampled && !flip_bgl_) {
        WGPUBindGroupLayoutEntry entry{};
        entry.binding = 0;
        entry.visibility = WGPUShaderStage_Fragment;
        entry.texture.sampleType = WGPUTextureSampleType_UnfilterableFloat;
        entry.texture.viewDimension = WGPUTextureViewDimension_2D;
        WGPUBindGroupLayoutDescriptor bld{};
        bld.entryCount = 1;
        bld.entries = &entry;
        flip_bgl_ = wgpuDeviceCreateBindGroupLayout(device_, &bld);
        WGPUPipelineLayoutDescriptor pld{};
        pld.bindGroupLayoutCount = 1;
        pld.bindGroupLayouts = &flip_bgl_;
        flip_layout_ = wgpuDeviceCreatePipelineLayout(device_, &pld);
    }
    WGPUShaderModule vs = makeModule(kFlipVS);
    WGPUShaderModule fs = makeModule(multisampled ? kSampleCopyFS : flip ? kFlipFS : kCopyFS);
    WGPUColorTargetState target{};
    target.format = format;
    target.writeMask = WGPUColorWriteMask_All;
    WGPUFragmentState fragment{};
    fragment.module = fs;
    fragment.entryPoint = sv("fs_main");
    fragment.targetCount = 1;
    fragment.targets = &target;
    WGPURenderPipelineDescriptor pd{};
    pd.layout = multisampled ? nullptr : flip_layout_;
    pd.vertex.module = vs;
    pd.vertex.entryPoint = sv("vs_main");
    pd.primitive.topology = WGPUPrimitiveTopology_TriangleList;
    pd.primitive.frontFace = WGPUFrontFace_CCW;
    pd.primitive.cullMode = WGPUCullMode_None;
    pd.multisample.count = samples;
    pd.multisample.mask = 0xFFFFFFFFu;
    pd.fragment = &fragment;
    WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(device_, &pd);
    wgpuShaderModuleRelease(vs);
    wgpuShaderModuleRelease(fs);
    flip_pipelines_[key] = pipeline;
    return pipeline;
}

bool WebGPUDevice::copyColorSamples(FramebufferHandle source, FramebufferHandle destination) {
    if (!isDeviceUsable() || !device_) return false;
    const auto* sourceDesc = framebufferDesc(source);
    const auto* destinationDesc = framebufferDesc(destination);
    if (!sourceDesc || !destinationDesc || sourceDesc->color0 == destinationDesc->color0) return false;

    const auto src = textures_.find(static_cast<u32>(sourceDesc->color0));
    const auto dst = textures_.find(static_cast<u32>(destinationDesc->color0));
    if (src == textures_.end() || dst == textures_.end() || src->second.samples <= 1 ||
        src->second.samples != dst->second.samples || src->second.format != dst->second.format ||
        src->second.width != dst->second.width || src->second.height != dst->second.height) return false;

    WGPURenderPipeline pipeline = ensureFlipPipeline(dst->second.format, false, dst->second.samples);
    if (!pipeline) return false;
    WGPUBindGroupLayout layout = wgpuRenderPipelineGetBindGroupLayout(pipeline, 0);
    if (!layout) return false;
    WGPUBindGroupEntry entry{};
    entry.binding = 0;
    entry.textureView = src->second.sampleView;
    WGPUBindGroupDescriptor bindings{};
    bindings.layout = layout;
    bindings.entryCount = 1;
    bindings.entries = &entry;
    WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &bindings);
    wgpuBindGroupLayoutRelease(layout);
    if (!group) return false;

    RenderPassDesc target{};
    target.target = destination;
    target.clearColor = true;
    beginRenderPassImpl(target, /*firstColorOnly=*/true);
    const bool started = pass_ != nullptr;
    if (started) {
        src->second.lastRead = order_.recording();
        wgpuRenderPassEncoderSetPipeline(pass_, pipeline);
        wgpuRenderPassEncoderSetBindGroup(pass_, 0, group, 0, nullptr);
        wgpuRenderPassEncoderDraw(pass_, 3, 1, 0, 0);
        pass_drawn_ = true;
        endRenderPass();
    }
    wgpuBindGroupRelease(group);
    return started;
}

bool WebGPUDevice::surfaceAllowsCopy() const {
#if !defined(__EMSCRIPTEN__)
    if (surface_ && adapter_) {
        WGPUSurfaceCapabilities caps{};
        if (wgpuSurfaceGetCapabilities(surface_, adapter_, &caps) == WGPUStatus_Success) {
            const bool allowed = (caps.usages & WGPUTextureUsage_CopySrc) != 0;
            wgpuSurfaceCapabilitiesFreeMembers(caps);
            return allowed;
        }
    }
#endif
    return true;
}

bool WebGPUDevice::copyFramebufferColor(FramebufferHandle source, TextureHandle dst) {
    if (!device_ || !isDeviceUsable()) return false;
    const auto to = textures_.find(static_cast<u32>(dst));
    if (to == textures_.end() || to->second.samples > 1 || to->second.array || to->second.volume) return false;
    if (pass_) endRenderPass();
    flushDeferredClear();

    WGPUTexture from = nullptr;
    WGPUTextureFormat fromFormat = WGPUTextureFormat_Undefined;
    u32 width = 0;
    u32 height = 0;
    if (source == FramebufferHandle::Default) {
        if (!surface_readback_) {
            if (!surfaceAllowsCopy()) return false;
            surface_readback_ = true;
            surface_reconfigure_ = true;
            return false;
        }
        if (surface_reconfigure_ || (!frame_texture_ && !surface_proxy_drawn_) || !surface_proxy_) return false;
        from = surface_proxy_;
        fromFormat = surface_format_;
        width = surface_width_;
        height = surface_height_;
    } else {
        const FramebufferDesc* fb = framebufferDesc(source);
        if (!fb) return false;
        auto color = textures_.find(static_cast<u32>(fb->color0));
        if (color != textures_.end() && color->second.samples > 1) color = textures_.find(static_cast<u32>(fb->resolveColor0));
        if (color == textures_.end() || color->second.samples > 1) return false;
        color->second.lastRead = webgpu::SubmitOrder::kUnnumbered;
        from = color->second.texture;
        fromFormat = color->second.format;
        width = color->second.width;
        height = color->second.height;
    }
    if (!from || width != to->second.width || height != to->second.height) return false;

    to->second.lastRead = webgpu::SubmitOrder::kUnnumbered;
    const bool direct = fromFormat == to->second.format;
    WGPUTexture target = to->second.texture;
    if (!direct) {
        if (!surface_copy_ || surface_copy_format_ != fromFormat || surface_copy_width_ != width || surface_copy_height_ != height) {
            if (surface_copy_view_) { wgpuTextureViewRelease(surface_copy_view_); surface_copy_view_ = nullptr; }
            if (surface_copy_) { wgpuTextureRelease(surface_copy_); surface_copy_ = nullptr; }
            WGPUTextureDescriptor td{};
            td.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst;
            td.dimension = WGPUTextureDimension_2D;
            td.size = {width, height, 1};
            td.format = fromFormat;
            td.mipLevelCount = 1;
            td.sampleCount = 1;
            surface_copy_ = wgpuDeviceCreateTexture(device_, &td);
            if (!surface_copy_) return false;
            surface_copy_view_ = wgpuTextureCreateView(surface_copy_, nullptr);
            surface_copy_format_ = fromFormat;
            surface_copy_width_ = width;
            surface_copy_height_ = height;
        }
        target = surface_copy_;
    }

    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    WGPUTexelCopyTextureInfo src{};
    src.texture = from;
    src.aspect = WGPUTextureAspect_All;
    WGPUTexelCopyTextureInfo dest{};
    dest.texture = target;
    dest.aspect = WGPUTextureAspect_All;
    const WGPUExtent3D extent{width, height, 1};
    wgpuCommandEncoderCopyTextureToTexture(encoder, &src, &dest, &extent);
    if (!direct) {
        WGPURenderPipeline pipeline = ensureFlipPipeline(to->second.format, /*flip=*/false);
        if (!pipeline) {
            wgpuCommandEncoderRelease(encoder);
            return false;
        }
        WGPUBindGroupEntry entry{};
        entry.binding = 0;
        entry.textureView = surface_copy_view_;
        WGPUBindGroupDescriptor bgd{};
        bgd.layout = flip_bgl_;
        bgd.entryCount = 1;
        bgd.entries = &entry;
        WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &bgd);
        WGPURenderPassColorAttachment color{};
        color.view = to->second.view;
        color.depthSlice = WGPU_DEPTH_SLICE_UNDEFINED;
        color.loadOp = WGPULoadOp_Clear;
        color.storeOp = WGPUStoreOp_Store;
        WGPURenderPassDescriptor rp{};
        rp.colorAttachmentCount = 1;
        rp.colorAttachments = &color;
        WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &rp);
        submissions().pass();
        wgpuRenderPassEncoderSetPipeline(pass, pipeline);
        wgpuRenderPassEncoderSetBindGroup(pass, 0, group, 0, nullptr);
        wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
        wgpuRenderPassEncoderEnd(pass);
        wgpuRenderPassEncoderRelease(pass);
        wgpuBindGroupRelease(group);
    }
    submit(encoder);
    return true;
}

WGPUBindGroupLayout WebGPUDevice::groupLayoutFor(u32 group, u64 mask, u64 depthMask,
                                                u64 vertexMask, u64 arrayMask, u64 volumeMask, u64 fragmentMask) {
    // Every mask is part of the key: the same bindings sampled as depth or as an
    // array are a DIFFERENT layout, and visibility is part of an entry too.
    const std::array<u64, 7> key{group, mask, depthMask, vertexMask, arrayMask, volumeMask, fragmentMask};
    auto cached = group_layouts_.find(key);
    if (cached != group_layouts_.end()) return cached->second;
    if (!device_) return nullptr;

    WGPUBindGroupLayoutEntry entries[kTextureSlots * 2];
    u32 count = 0;
    if (group == 0) {
        // Engine UBO slots. minBindingSize stays 0: the shader's own struct
        // size is validated per draw, and dummy backfill covers unbound slots.
        for (u32 slot = 0; slot < kUniformSlots; ++slot) {
            if ((mask & (1u << slot)) == 0) continue;
            WGPUBindGroupLayoutEntry e{};
            e.binding = slot;
            e.visibility = WGPUShaderStage_Vertex | WGPUShaderStage_Fragment;
            e.buffer.type = WGPUBufferBindingType_Uniform;
            entries[count++] = e;
        }
        for (u32 binding = kUniformSlots; binding < kUniformSlots + kStorageSlots; ++binding) {
            if ((mask & (1u << binding)) == 0) continue;
            WGPUBindGroupLayoutEntry e{};
            e.binding = binding;
            e.visibility = WGPUShaderStage_Fragment;
            e.buffer.type = WGPUBufferBindingType_ReadOnlyStorage;
            entries[count++] = e;
        }
    } else {
        // Track vertex and fragment visibility separately so vertex records never consume a fragment slot.
        static_assert(kTextureSlots == kGroup1TextureUnits,
                      "device texture slots mirror the group-1 convention");
        for (u32 unit = 0; unit < kTextureSlots; ++unit) {
            const u32 tb = textureBindingForUnit(unit);
            const u32 sb = samplerBindingForUnit(unit);
            const auto stages = [&](u32 binding) {
                const u64 bit = u64{1} << binding;
                return ((vertexMask & bit) ? WGPUShaderStage_Vertex : 0) |
                       ((fragmentMask & bit) ? WGPUShaderStage_Fragment : 0);
            };
            if (mask & (u64{1} << tb)) {
                WGPUBindGroupLayoutEntry e{};
                e.binding = tb;
                e.visibility = stages(tb);
                // A unit with no sampler cannot be textureSample'd, so it is
                // unfilterable by construction — which is what lets rgba32float
                // bind here. Filterable formats satisfy it too.
                e.texture.sampleType =
                    (depthMask & (u64{1} << tb))  ? WGPUTextureSampleType_Depth
                    : (mask & (u64{1} << sb))     ? WGPUTextureSampleType_Float
                                              : WGPUTextureSampleType_UnfilterableFloat;
                e.texture.viewDimension = (arrayMask & (u64{1} << tb))    ? WGPUTextureViewDimension_2DArray
                                          : (volumeMask & (u64{1} << tb)) ? WGPUTextureViewDimension_3D
                                                                      : WGPUTextureViewDimension_2D;
                entries[count++] = e;
            }
            if (mask & (u64{1} << sb)) {
                WGPUBindGroupLayoutEntry e{};
                e.binding = sb;
                e.visibility = stages(sb);
                e.sampler.type = WGPUSamplerBindingType_Filtering;
                entries[count++] = e;
            }
        }
    }

    WGPUBindGroupLayoutDescriptor bld{};
    bld.entryCount = count;
    bld.entries = entries;
    WGPUBindGroupLayout layout = wgpuDeviceCreateBindGroupLayout(device_, &bld);
    group_layouts_[key] = layout;
    return layout;
}

WGPUPipelineLayout WebGPUDevice::pipelineLayoutFor(ProgramRec& program) {
    if (program.pipelineLayout) return program.pipelineLayout;
    if (!device_) return nullptr;

    // Group indices are positional: a program with group-1 bindings always
    // carries a group-0 layout too (zero entries when the mask is empty).
    WGPUBindGroupLayout bgls[2];
    u32 count = 0;
    if (program.group0Mask != 0 || program.group1Mask != 0) {
        program.uniformLayout = groupLayoutFor(0, program.group0Mask);
        bgls[count++] = program.uniformLayout;
    }
    if (program.group1Mask != 0) {
        program.textureLayout = groupLayoutFor(1, program.group1Mask, program.group1DepthMask, program.group1VertexMask,
                                                program.group1ArrayMask, program.group1VolumeMask, program.group1FragmentMask);
        bgls[count++] = program.textureLayout;
    }

    const std::array<u64, 7> key{program.group0Mask, program.group1Mask, program.group1DepthMask, program.group1VertexMask,
                                program.group1ArrayMask, program.group1VolumeMask, program.group1FragmentMask};
    if (const auto cached = pipeline_layouts_.find(key); cached != pipeline_layouts_.end()) {
        program.pipelineLayout = cached->second;
        return program.pipelineLayout;
    }
    WGPUPipelineLayoutDescriptor pld{};
    pld.bindGroupLayoutCount = count;
    pld.bindGroupLayouts = bgls;
    program.pipelineLayout = wgpuDeviceCreatePipelineLayout(device_, &pld);
    pipeline_layouts_[key] = program.pipelineLayout;
    return program.pipelineLayout;
}

void WebGPUDevice::ensureDummies() {
    if (!dummy_ubo_.buffer) {
        // Sized past the largest engine block (LightConstants, just under 16 KB with the tiled lights) so a
        // declared-but-unbound block always satisfies draw-time size validation.
        const std::vector<u8> zeros(16384, 0);
        dummy_ubo_ = BufferRec{makeBuffer(GfxBufferUsage::Uniform, 16384, zeros.data()), 16384,
                               GfxBufferUsage::Uniform};
    }
    if (!dummy_texture_.texture) {
        const u8 white[4] = {255, 255, 255, 255};
        makeTexture(TextureDesc{}, white, dummy_texture_);
    }
    if (!dummy_depth_texture_.texture) {
        // Never written, only bound: a depth format takes no upload, and the
        // point is a texture of the right KIND under a declared depth binding.
        TextureDesc td{};
        td.format = GfxPixelFormat::Depth24Stencil8;
        makeTexture(td, nullptr, dummy_depth_texture_);
    }
    if (!dummy_array_texture_.texture) {
        const u8 white[8] = {255, 255, 255, 255, 255, 255, 255, 255};
        TextureDesc td{};
        td.layers = 2;
        makeTexture(td, white, dummy_array_texture_);
    }
    if (!dummy_volume_texture_.texture) {
        const u8 white[4] = {255, 255, 255, 255};
        TextureDesc td{};
        td.volume = true;
        makeTexture(td, white, dummy_volume_texture_);
    }
}

template <class CreateGroup>
WGPUBindGroup WebGPUDevice::cachedBindGroup(const u64* ids, u32 idCount,
                                            WGPUBindGroupLayout layout, CreateGroup createGroup) {
    u64 hash = esengine::hash::kFnv64Offset ^ reinterpret_cast<uintptr_t>(layout);
    for (u32 i = 0; i < idCount; ++i) hash = esengine::hash::fnv1aWord(hash, ids[i]);
    auto found = bind_group_cache_.find(hash);
    if (found != bind_group_cache_.end()) {
        for (auto& e : found->second) {
            if (e.layout != layout || e.ids.size() != idCount) continue;
            bool same = true;
            for (u32 i = 0; i < idCount; ++i) {
                if (e.ids[i] != ids[i]) { same = false; break; }
            }
            if (same) {
                e.used = bind_group_frame_;
                ++bind_group_cache_hits_;
                return e.bg;
            }
        }
    }
    // Miss. When full, only what neither this frame nor the last bound goes: emptying the cache made a view of more groups than
    // it holds create every one of them again each frame, and the device ran out of descriptors within some hundreds of frames.
    if (bind_group_count_ >= kBindGroupCacheCap) {
        for (auto it = bind_group_cache_.begin(); it != bind_group_cache_.end();) {
            auto& bucket = it->second;
            for (usize i = bucket.size(); i-- > 0;) {
                if (bucket[i].used + 1 >= bind_group_frame_) continue;
                if (bucket[i].bg) wgpuBindGroupRelease(bucket[i].bg);
                bucket.erase(bucket.begin() + static_cast<std::ptrdiff_t>(i));
                --bind_group_count_;
            }
            it = bucket.empty() ? bind_group_cache_.erase(it) : std::next(it);
        }
    }
    WGPUBindGroup bg = createGroup();
    if (bg) {
        bind_group_cache_[hash].push_back({layout, std::vector<u64>(ids, ids + idCount), bg, bind_group_frame_});
        ++bind_group_count_;
        ++bind_group_creates_;
    }
    return bg;
}

void WebGPUDevice::invalidateTextureGroups() {
    for (auto& entry : pass_texture_groups_) entry.group = nullptr;
    texture_group_dirty_ = true;
}

WGPUBindGroup WebGPUDevice::resolveTextureGroup(const ProgramRec& program) {
    // Group 1 maps units to texture and sampler bindings per convention, with dummies for unbound ones.
    const TextureRec* dummy = dummy_texture_.texture ? &dummy_texture_ : nullptr;
    const TextureRec* depthDummy = dummy_depth_texture_.texture ? &dummy_depth_texture_ : nullptr;
    const TextureRec* arrayDummy = dummy_array_texture_.texture ? &dummy_array_texture_ : nullptr;
    const TextureRec* volumeDummy = dummy_volume_texture_.texture ? &dummy_volume_texture_ : nullptr;

    WGPUBindGroupEntry texEntries[kTextureSlots * 2];
    u32 texCount = 0;
    for (u32 units = program.sampledUnits; units != 0; units &= units - 1) {
        const u32 unit = static_cast<u32>(std::countr_zero(units));
        // A pass may not sample what it draws into: WebGPU rejects the whole
        // COMMAND BUFFER for it, not the draw. The dummy stands in — reading
        // one's own attachment is undefined under every backend anyway.
        const u32 bound = texture_slots_[unit];
        const bool feedback = bound != 0 && (bound == pass_color_texture_ ||
                                             bound == pass_depth_texture_);
        auto it = feedback ? textures_.end() : textures_.find(bound);
        if (it != textures_.end()) it->second.lastRead = order_.recording();
        const TextureRec* rec = (it != textures_.end()) ? &it->second : dummy;
        if (!rec) continue;
        const u32 tb = textureBindingForUnit(unit);
        const u32 sb = samplerBindingForUnit(unit);
        if (program.group1Mask & (u64{1} << tb)) {
            // A depth declaration must be fed a depth texture even when the
            // unit is unbound: the white dummy under `sampleType = Depth` is
            // a validation error, not a blank sample.
            const bool wantsDepth = (program.group1DepthMask & (u64{1} << tb)) != 0;
            // The view's dimension must be the declaration's: an array where a
            // 2D texture is declared, or the reverse, is the dummy of the right kind.
            const bool wantsArray = (program.group1ArrayMask & (u64{1} << tb)) != 0;
            const bool wantsVolume = (program.group1VolumeMask & (u64{1} << tb)) != 0;
            const bool isArray = rec->array;
            const TextureRec* src = rec;
            if (wantsDepth && !isDepthFormat(src->format)) src = depthDummy;
            // A colour slot holding a depth texture (still bound after post) gets the dummy.
            else if (!wantsDepth && isDepthFormat(src->format)) src = dummy;
            else if (wantsVolume) src = rec->volume ? rec : volumeDummy;
            else if (wantsArray && !isArray) src = arrayDummy;
            else if (!wantsArray && (isArray || rec->volume)) src = dummy;
            if (!src) continue;
            WGPUBindGroupEntry e{};
            e.binding = tb;
            e.textureView = src->sampleView;
            texEntries[texCount++] = e;
        }
        if (program.group1Mask & (u64{1} << sb)) {
            WGPUBindGroupEntry e{};
            e.binding = sb;
            e.sampler = samplerFor(rec->samplerKey);
            texEntries[texCount++] = e;
        }
    }

    WGPUBindGroupDescriptor tgd{};
    tgd.layout = program.textureLayout;
    tgd.entryCount = texCount;
    tgd.entries = texEntries;
    u64 tids[kTextureSlots * 2];
    for (u32 i = 0; i < texCount; ++i) {
        const uintptr_t p = texEntries[i].textureView
            ? reinterpret_cast<uintptr_t>(texEntries[i].textureView)
            : reinterpret_cast<uintptr_t>(texEntries[i].sampler);
        tids[i] = static_cast<u64>(p);
    }
    return cachedBindGroup(tids, texCount, tgd.layout, [&] { return wgpuDeviceCreateBindGroup(device_, &tgd); });
}

WGPUBindGroup WebGPUDevice::resolveUniformGroup(const ProgramRec& program) {
    struct Binding {
        WGPUBuffer buffer;
        u32 slot;
        u32 offset;
        u32 size;
    };
    Binding bindings[kUniformSlots + kStorageSlots];
    u64 ids[(kUniformSlots + kStorageSlots) * 2];
    u32 count = 0;
    // Unbound slots need the zero buffer. A texture-only program still uses
    // an empty group 0 so its texture group keeps index 1.
    for (u32 slots = static_cast<u32>(program.group0Mask) & ((1u << (kUniformSlots + kStorageSlots)) - 1u); slots; slots &= slots - 1) {
        const u32 slot = static_cast<u32>(std::countr_zero(slots));
        const bool uniform = slot < kUniformSlots;
        const auto it = buffers_.find(uniform ? uniform_slots_[slot] : storage_slots_[slot - kUniformSlots]);
        const bool armed = it != buffers_.end() && it->second.buffer;
        // Made when a program first asks: a game that draws nothing lit never does. A buffer nobody wrote is zeros.
        if (!armed && !uniform && !dummy_storage_.buffer) {
            dummy_storage_ = BufferRec{makeBuffer(GfxBufferUsage::Storage, GFX_FRAGMENT_STORAGE_BYTES, nullptr), GFX_FRAGMENT_STORAGE_BYTES,
                                       GfxBufferUsage::Storage};
        }
        const BufferRec& bound = armed ? it->second : uniform ? dummy_ubo_ : dummy_storage_;
        if (!bound.buffer) continue;
        const u32 offset = armed && uniform ? uniform_offsets_[slot] : 0;
        const u32 size = armed && uniform && uniform_sizes_[slot] ? uniform_sizes_[slot] : bound.size;
        if (armed) order_.read(it->second.reads, offset, offset + size);
        bindings[count] = {bound.buffer, slot, offset, size};
        ids[count * 2] = static_cast<u64>(reinterpret_cast<uintptr_t>(bound.buffer));
        // Mark range keys so resource eviction never mistakes one for a buffer pointer.
        ids[count * 2 + 1] = (u64{1} << 63) | (u64{offset} << 20) | size;
        ++count;
    }

    return cachedBindGroup(ids, count * 2, program.uniformLayout, [&] {
        WGPUBindGroupEntry entries[kUniformSlots + kStorageSlots];
        for (u32 i = 0; i < count; ++i) {
            const auto& binding = bindings[i];
            WGPUBindGroupEntry entry{};
            entry.binding = binding.slot;
            entry.buffer = binding.buffer;
            entry.offset = binding.offset;
            entry.size = binding.size;
            entries[i] = entry;
        }
        WGPUBindGroupDescriptor desc{};
        desc.layout = program.uniformLayout;
        desc.entryCount = count;
        desc.entries = entries;
        return wgpuDeviceCreateBindGroup(device_, &desc);
    });
}

void WebGPUDevice::flushBindGroup() {
    if ((!uniform_group_dirty_ && !texture_group_dirty_) || !pass_ || !device_) return;

    if (!bindPassPipeline()) return;

    const ProgramRec* prog = nullptr;
    if (const PipelineDesc* desc = pipelineDesc(PipelineHandle{bound_pipeline_})) {
        auto progIt = programs_.find(static_cast<u32>(desc->program));
        if (progIt != programs_.end()) prog = &progIt->second;
    }
    if (!prog) return;
    if (prog->group0Mask == 0 && prog->group1Mask == 0) {
        uniform_group_dirty_ = texture_group_dirty_ = false;
        return;
    }

    ensureDummies();

    if (uniform_group_dirty_) {
        bind_group_ = resolveUniformGroup(*prog);
        if (bind_group_) {
            wgpuRenderPassEncoderSetBindGroup(pass_, 0, bind_group_, 0, nullptr);
            ++uniform_group_sets_;
            submissions().bind();
        }
    }

    if (texture_group_dirty_ && prog->group1Mask != 0) {
        u64 hash = esengine::hash::kFnv64Offset ^ reinterpret_cast<uintptr_t>(prog->textureLayout);
        for (const u32 id : texture_slots_) hash = esengine::hash::fnv1aWord(hash, id);
        auto& cached = pass_texture_groups_[hash % pass_texture_groups_.size()];
        if (!cached.group || cached.layout != prog->textureLayout || cached.slots != texture_slots_) {
            cached = {prog->textureLayout, texture_slots_, resolveTextureGroup(*prog)};
        }
        texture_group_ = cached.group;
        if (texture_group_) {
            wgpuRenderPassEncoderSetBindGroup(pass_, 1, texture_group_, 0, nullptr);
            ++texture_group_sets_;
            submissions().bind();
        }
    }
    uniform_group_dirty_ = texture_group_dirty_ = false;
}

// =============================================================================
// Draws / passes — slice 2 (per-frame command encoder + surface plumbing)
// =============================================================================

void WebGPUDevice::drawElements(u32 indexCount, GfxDataType indexType, u32 indexByteOffset) {
    WebGPUDevice::drawElementsInstanced(indexCount, indexType, indexByteOffset, 1);
}

void WebGPUDevice::drawArrays(u32 firstVertex, u32 vertexCount) {
    if (!isDeviceUsable() || !pass_) return;
    flushBindGroup();
    countDraw(!pass_pipeline_ || pass_depth_tested_);
    pass_drawn_ = true;
    wgpuRenderPassEncoderDraw(pass_, vertexCount, 1, firstVertex, 0);
}

bool WebGPUDevice::prepareIndexedDraw(GfxDataType indexType) {
    if (!isDeviceUsable() || !pass_ || !bound_index_buffer_) return false;
    const auto format = toWGPUIndexFormat(indexType);
    if (pass_index_buffer_ != bound_index_buffer_ || pass_index_format_ != format) {
        auto it = buffers_.find(bound_index_buffer_);
        if (it == buffers_.end()) return false;
        markRead(it->second);
        wgpuRenderPassEncoderSetIndexBuffer(pass_, it->second.buffer, format, 0, it->second.size);
        pass_index_buffer_ = bound_index_buffer_;
        submissions().bind();
        pass_index_format_ = format;
    }
    flushBindGroup();
    countDraw(!pass_pipeline_ || pass_depth_tested_);
    pass_drawn_ = true;
    return true;
}

void WebGPUDevice::drawElementsInstanced(u32 indexCount, GfxDataType indexType, u32 indexByteOffset,
                                         u32 instanceCount) {
    if (!prepareIndexedDraw(indexType)) return;
    const u32 indexSize = (indexType == GfxDataType::UnsignedShort) ? 2 : 4;
    wgpuRenderPassEncoderDrawIndexed(pass_, indexCount, instanceCount,
                                     indexByteOffset / indexSize, 0, 0);
}

void WebGPUDevice::drawElementsInstancedIndirect(GfxDataType indexType, BufferHandle arguments, u32 offsetBytes) {
    const auto it = buffers_.find(static_cast<u32>(arguments));
    if (it == buffers_.end() || !it->second.buffer || it->second.usage != GfxBufferUsage::Indirect || (offsetBytes & 3u) != 0
        || static_cast<u64>(offsetBytes) + 5 * sizeof(u32) > it->second.size) {
        ES_LOG_ERROR("WebGPUDevice::drawElementsInstancedIndirect: no draw arguments at byte {} of buffer {}", offsetBytes,
                     static_cast<u32>(arguments));
        return;
    }
    if (!prepareIndexedDraw(indexType)) return;
    markRead(it->second, offsetBytes);
    wgpuRenderPassEncoderDrawIndexedIndirect(pass_, it->second.buffer, offsetBytes);
}

bool WebGPUDevice::backendCreateFramebuffer(u32, const FramebufferDesc& desc) {
    const u32 depthStencil = static_cast<u32>(desc.depthStencil);
    if (depthStencil != 0 && !textures_.count(depthStencil)) {
        ES_LOG_ERROR("WebGPUDevice::createFramebuffer: unknown depth-stencil texture");
        return false;
    }
    return true;
}

void WebGPUDevice::beginRenderPass(const RenderPassDesc& desc) {
    beginRenderPassImpl(desc, /*firstColorOnly=*/false);
}

void WebGPUDevice::beginRenderPassImpl(const RenderPassDesc& desc, bool firstColorOnly) {
    if (computeJobOpen()) {
        ES_LOG_ERROR("WebGPUDevice::beginRenderPass: a compute job is open");
        return;
    }
    if (!isDeviceUsable()) return;
    if (!device_) return;
    if (pass_) endRenderPass();  // defensive: a dangling pass would deadlock the queue
    // Another target's pass may read the one that is still to be cleared.
    // A pass without the depth leaves its clear undone (the surface's needs none: see surface_depth_kept_).
    if (deferred_clear_ && (firstColorOnly || deferred_clear_->target != desc.target
                            || (desc.colorOnly && desc.target != FramebufferHandle::Default && (deferred_clear_->clearDepth || deferred_clear_->clearStencil)))) {
        flushDeferredClear();
    }

    WGPUTextureView targetView = nullptr;
    WGPUTextureView resolveView = nullptr;
    WGPUTextureView dsView = nullptr;
    pass_ds_format_ = WGPUTextureFormat_Undefined;
    pass_color_format_ = surface_format_;
    pass_color_texture_ = 0;
    pass_depth_texture_ = 0;
    pass_is_surface_ = desc.target == FramebufferHandle::Default;
    pass_samples_ = 1;
    pass_gbuffer_ = false;
    pass_albedo_ = false;
    WGPUTextureView gbufferView = nullptr;
    WGPUTextureView gbufferResolveView = nullptr;
    WGPUTextureView albedoView = nullptr;
    WGPUTextureView albedoResolveView = nullptr;
    pass_depth_msaa_ = 0;
    pass_depth_resolve_ = 0;
    if (desc.target != FramebufferHandle::Default) {
        const FramebufferDesc* fb = framebufferDesc(desc.target);
        if (!fb) {
            ES_LOG_ERROR("WebGPUDevice::beginRenderPass: unknown framebuffer");
            return;
        }
        const u32 color0 = static_cast<u32>(fb->color0);
        const u32 depthStencil = static_cast<u32>(fb->depthStencil);
        auto texIt = textures_.find(color0);
        if (texIt == textures_.end()) {
            ES_LOG_ERROR("WebGPUDevice::beginRenderPass: framebuffer color texture missing");
            return;
        }
        targetView = texIt->second.array && fb->color0Layer < texIt->second.layerViews.size()
            ? texIt->second.layerViews[fb->color0Layer] : texIt->second.view;
        pass_color_format_ = texIt->second.format;
        pass_color_texture_ = color0;
        pass_samples_ = texIt->second.samples;
        pass_width_ = texIt->second.width;
        pass_height_ = texIt->second.height;
        // Readback and ordinary post effects read the resolve. A sample copy
        // addresses the multisampled colour attachment directly instead.
        if (pass_samples_ > 1) {
            const u32 resolve = static_cast<u32>(fb->resolveColor0);
            auto resolveIt = textures_.find(resolve);
            if (resolveIt == textures_.end()) {
                ES_LOG_ERROR("WebGPUDevice::beginRenderPass: a multisampled target with no resolve twin");
                return;
            }
            resolveView = resolveIt->second.view;
            pass_color_texture_ = resolve;
        }
        if (!firstColorOnly && fb->color1 != TextureHandle::Invalid) {
            auto gIt = textures_.find(static_cast<u32>(fb->color1));
            if (gIt != textures_.end()) {
                gbufferView = gIt->second.view;
                pass_gbuffer_ = true;
                if (gIt->second.samples > 1) {
                    auto gResolve = textures_.find(static_cast<u32>(fb->resolveColor1));
                    if (gResolve == textures_.end()) {
                        ES_LOG_ERROR("WebGPUDevice::beginRenderPass: a multisampled surface record with no resolve twin");
                        return;
                    }
                    gbufferResolveView = gResolve->second.view;
                }
            }
        }
        if (pass_gbuffer_ && fb->color2 != TextureHandle::Invalid) {
            auto aIt = textures_.find(static_cast<u32>(fb->color2));
            if (aIt != textures_.end()) {
                albedoView = aIt->second.view;
                pass_albedo_ = true;
                if (aIt->second.samples > 1) {
                    auto aResolve = textures_.find(static_cast<u32>(fb->resolveColor2));
                    if (aResolve == textures_.end()) {
                        ES_LOG_ERROR("WebGPUDevice::beginRenderPass: a multisampled albedo with no resolve twin");
                        return;
                    }
                    albedoResolveView = aResolve->second.view;
                }
            }
        }
        if (!firstColorOnly && !desc.colorOnly && depthStencil != 0) {
            auto dsIt = textures_.find(depthStencil);
            if (dsIt != textures_.end()) {
                dsView = dsIt->second.view;
                pass_ds_format_ = dsIt->second.format;
                pass_depth_texture_ = depthStencil;
                // A multisampled depth attachment owes its contents to the twin
                // whatever samples scene depth will read; the resolve runs once
                // the pass is closed, on the same encoder.
                const u32 resolveDepth = static_cast<u32>(fb->resolveDepthStencil);
                if (dsIt->second.samples > 1 && resolveDepth != 0) {
                    pass_depth_msaa_ = depthStencil;
                    pass_depth_resolve_ = resolveDepth;
                    pass_depth_texture_ = resolveDepth;
                }
            }
        }
    } else {
        if (!surface_) {
            ES_LOG_ERROR("WebGPUDevice::beginRenderPass: no surface configured");
            return;
        }
        // A browser worker may yield to its event loop between passes. Its
        // canvas texture expires at that boundary, while our surface proxy persists.
        if (!late_surface_acquire_ && !acquireFrameView()) return;
        pass_width_ = surface_width_;
        pass_height_ = surface_height_;
        // Drawn into the proxy, whose rows are bottom-up like every target's here; the swapchain texture receives the
        // frame at its end. Multisampled: draw into the companion and resolve into the proxy.
        if (!ensureSurfaceProxy(surface_width_, surface_height_)) {
            ES_LOG_ERROR("WebGPUDevice::beginRenderPass: no backbuffer texture");
            return;
        }
        if (!ensureSurfaceDepth(surface_width_, surface_height_)) return;
        const bool multisampled = ensureSurfaceMsaa(surface_width_, surface_height_);
        if (surface_samples_ > 1 && !multisampled) return;
        surface_proxy_drawn_ = true;
        if (multisampled) {
            targetView = surface_msaa_view_;
            resolveView = surface_proxy_view_;
            pass_samples_ = surface_msaa_samples_;
        } else {
            targetView = surface_proxy_view_;
        }
        if (!desc.colorOnly) {
            dsView = surface_depth_view_;
            pass_ds_format_ = WGPUTextureFormat_Depth24PlusStencil8;
        }
    }

    encoder_ = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    order_.begin();
    if (const FramebufferDesc* target = framebufferDesc(desc.target)) markTargets(*target);

    // GPU timing. A pass the graph armed is timed under its own name; any other pass that opens inside a timer span
    // adds its time to the span, whatever it draws to — the span is the frame's, not the surface pass's.
    pass_time_slot_ = takePassTimeSlot();
    pass_timed_ = pass_time_slot_ == kNoPassSlot && spanTakesPass();

    // A region's clears are drawn below; what is left to the load-op is the whole target's, this pass's or one before it that drew nothing.
    const bool scoped = clearsRegion(desc, pass_width_, pass_height_);
    RenderPassDesc whole = desc;
    whole.clearW = whole.clearH = 0;
    if (scoped) whole.clearColor = whole.clearDepth = whole.clearStencil = false;
    if (deferred_clear_) {
        whole = withClearsOf(*deferred_clear_, whole);
        deferred_clear_.reset();
    }
    pass_clears_ = whole;
    pass_first_color_only_ = firstColorOnly;
    pass_drawn_ = false;
    WGPURenderPassColorAttachment color{};
    color.view = targetView;
    color.resolveTarget = resolveView;
    color.depthSlice = WGPU_DEPTH_SLICE_UNDEFINED;
    color.loadOp = toWGPULoadOp(whole.clearColor, false);
    // Resolved into its single-sample twin by the pass itself; when nothing continues on this target the samples need not be kept.
    color.storeOp = (desc.discardMultisampled && resolveView) ? WGPUStoreOp_Discard : WGPUStoreOp_Store;
    color.clearValue = toWGPUClearColor(whole);

    // The surface record clears to zero — "nothing wrote here" — whatever the background is.
    WGPURenderPassColorAttachment colors[3]{};
    colors[0] = color;
    if (pass_gbuffer_) {
        colors[1].view = gbufferView;
        colors[1].resolveTarget = gbufferResolveView;
        colors[1].depthSlice = WGPU_DEPTH_SLICE_UNDEFINED;
        colors[1].loadOp = toWGPULoadOp(whole.clearColor, false);
        colors[1].storeOp = (desc.discardMultisampled && gbufferResolveView) ? WGPUStoreOp_Discard : WGPUStoreOp_Store;
        colors[1].clearValue = {0.0, 0.0, 0.0, 0.0};
    }
    if (pass_albedo_) {
        colors[2].view = albedoView;
        colors[2].resolveTarget = albedoResolveView;
        colors[2].depthSlice = WGPU_DEPTH_SLICE_UNDEFINED;
        colors[2].loadOp = toWGPULoadOp(whole.clearColor, false);
        colors[2].storeOp = (desc.discardMultisampled && albedoResolveView) ? WGPUStoreOp_Discard : WGPUStoreOp_Store;
        colors[2].clearValue = {0.0, 0.0, 0.0, 0.0};
    }

    WGPURenderPassDescriptor rp{};
    rp.colorAttachmentCount = !pass_gbuffer_ ? 1 : pass_albedo_ ? 3 : 2;
    rp.colorAttachments = colors;

    WGPURenderPassDepthStencilAttachment ds{};
    if (dsView) {
        ds.view = dsView;
        ds.depthLoadOp = toWGPULoadOp(whole.clearDepth, false);
        // Kept unless the pass said it is only for testing, and unless a multisampled one is resolved by hand after the pass.
        ds.depthStoreOp = (desc.discardDepth && pass_depth_msaa_ == 0) ? WGPUStoreOp_Discard : WGPUStoreOp_Store;
        ds.depthClearValue = 1.0f;  // GL's default clear depth; no RHI override exists
        if (hasStencilPlanes(pass_ds_format_)) {
            ds.stencilLoadOp = toWGPULoadOp(whole.clearStencil, false);
            ds.stencilStoreOp = WGPUStoreOp_Store;
            ds.stencilClearValue = static_cast<u32>(whole.clearStencilValue);
        }
        if (pass_is_surface_ && !surface_depth_kept_) {
            ds.depthLoadOp = WGPULoadOp_Clear;
            if (ds.stencilLoadOp != WGPULoadOp_Undefined) ds.stencilLoadOp = WGPULoadOp_Clear;
        }
        rp.depthStencilAttachment = &ds;
    }
    WGPUPassTimestampWrites tw{};
    if (pass_timed_ || pass_time_slot_ != kNoPassSlot) {
        tw.querySet = timestamp_qset_;
        tw.beginningOfPassWriteIndex = 0;
        tw.endOfPassWriteIndex = 1;
        rp.timestampWrites = &tw;  // outlives the call below (same scope)
    }
    pass_ = wgpuCommandEncoderBeginRenderPass(encoder_, &rp);
    pass_work_ = submissions().currentWork();
    pass_pipeline_ = nullptr;
    pass_vertex_bindings_.fill({});
    pass_scissor_.reset();
    pass_index_buffer_ = 0;
    uniform_group_dirty_ = true;
    invalidateTextureGroups();
    stencil_ref_ = 0;  // a fresh pass encoder resets its stencil reference

    // Region-scoped clear = load + scissored clear-triangle, per the RHI
    // contract — for every attachment the desc asks to clear.
    if (scoped && (desc.clearColor || desc.clearDepth || desc.clearStencil)) {
        drawInternalClear(desc.clearColor, desc.clearDepth && dsView,
                          desc.clearStencil && hasStencilPlanes(pass_ds_format_),
                          desc.clearColorValue, desc.clearStencilValue, &desc);
    }
}

void WebGPUDevice::endRenderPass() {
    if (!pass_) return;
    wgpuRenderPassEncoderEnd(pass_);
    wgpuRenderPassEncoderRelease(pass_);
    pass_ = nullptr;
    pass_pipeline_ = nullptr;

    // Nothing was drawn: the pass is let go unsubmitted and its clears wait for the next one here. One with samples to resolve and nothing
    // cleared still has them to resolve, one that is timed has to be there to be timed, and a capture reads the surface as it is left.
    const bool clears = pass_clears_.clearColor || pass_clears_.clearDepth || pass_clears_.clearStencil;
    if (!pass_drawn_ && !pass_first_color_only_ && pass_time_slot_ == kNoPassSlot && !(capture_id_ && pass_is_surface_) &&
        (clears || pass_samples_ == 1)) {
        if (clears) deferred_clear_ = pass_clears_;
        pass_depth_msaa_ = pass_depth_resolve_ = 0;
        pass_timed_ = pass_is_surface_ = false;
        wgpuCommandEncoderRelease(encoder_);
        encoder_ = nullptr;
        ++passes_folded_;
        if (span_closing_) {
            span_closing_ = false;
            finishSpan();
        }
        return;
    }
    ++passes_submitted_;
    submissions().pass(pass_work_);
    if (pass_is_surface_ && pass_ds_format_ != WGPUTextureFormat_Undefined) surface_depth_kept_ = true;

    // Depth, on the same encoder and after the pass that wrote it: colour was
    // resolved by the pass itself, and this is the half WebGPU leaves to us.
    if (pass_depth_msaa_ && pass_depth_resolve_) {
        resolveDepthAttachment(pass_depth_msaa_, pass_depth_resolve_);
        pass_depth_msaa_ = 0;
        pass_depth_resolve_ = 0;
    }

    // GPU timing: resolve this pass's begin/end timestamps into the reserved ring
    // slot (recorded on the same encoder, so it runs after the pass on the GPU).
    const u32 passSlot = encoder_ ? pass_time_slot_ : kNoPassSlot;
    pass_time_slot_ = kNoPassSlot;
    if (passSlot != kNoPassSlot) resolvePassTime(encoder_, passSlot);
    if (pass_timed_ && encoder_) resolveSpanPass(encoder_);
    pass_timed_ = false;

    // A booked capture rides the pass's own encoder. Several surface passes overwrite; the last one wins.
    if (capture_id_ && pass_is_surface_ && surface_proxy_ && encoder_) {
        encodeReadbackCopy(encoder_, capture_id_, surface_proxy_);
        capture_copied_ = true;
    }
    pass_is_surface_ = false;

    WGPUCommandEncoder encoder = encoder_;
    encoder_ = nullptr;
    submit(encoder);

    if (passSlot != kNoPassSlot) {
        pass_time_pool_[passSlot].pending = true;
        mapWhenSubmitted(CompletionKind::PassTime, passSlot);
    }
    // The span was closed while this pass was still open: it was the last one in it.
    if (span_closing_) {
        span_closing_ = false;
        finishSpan();
    }
}

void WebGPUDevice::submit(WGPUCommandEncoder encoder) {
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, nullptr);
    wgpuCommandEncoderRelease(encoder);
    if (!commands) return;
    waiting_commands_.push_back(commands);
    if (!frame_open_ || submit_each_) flushCommands();
}

void WebGPUDevice::flushCommands() {
    if (waiting_commands_.empty()) return;
    wgpuQueueSubmit(queue_, waiting_commands_.size(), waiting_commands_.data());
    for (WGPUCommandBuffer commands : waiting_commands_) wgpuCommandBufferRelease(commands);
    waiting_commands_.clear();
    order_.submitted(pass_ != nullptr || compute_.pass != nullptr);
    ++submits_;
    submissions().submitted();
    for (const auto& [kind, id] : waiting_maps_) startMap(kind, id);
    waiting_maps_.clear();
}

void WebGPUDevice::submitBeforeWrite(const BufferRec& rec, u32 offsetBytes, u32 sizeBytes) {
    if (order_.owes(rec.reads, offsetBytes, offsetBytes + webgpu::alignedWriteSize(sizeBytes))) flushCommands();
}

void WebGPUDevice::submitBeforeWrite(const TextureRec& rec) {
    if (order_.owes(rec.lastRead)) flushCommands();
}

void WebGPUDevice::markRead(BufferRec& rec, u32 offsetBytes) {
    order_.read(rec.reads, offsetBytes, webgpu::alignedWriteSize(rec.size));
}

void WebGPUDevice::markTargets(const FramebufferDesc& target) {
    for (const TextureHandle texture : {target.color0, target.resolveColor0, target.color1, target.resolveColor1, target.color2,
                                        target.resolveColor2, target.depthStencil, target.resolveDepthStencil}) {
        const auto it = textures_.find(static_cast<u32>(texture));
        if (it != textures_.end()) it->second.lastRead = order_.recording();
    }
}

void WebGPUDevice::mapWhenSubmitted(CompletionKind kind, u32 id) {
    if (waiting_commands_.empty()) startMap(kind, id);
    else waiting_maps_.emplace_back(kind, id);
}

void WebGPUDevice::startMap(CompletionKind kind, u32 id) {
    const auto map = [&](WGPUBuffer buffer, u64 bytes) {
        wgpuBufferMapAsync(buffer, WGPUMapMode_Read, 0, bytes, mapCallback(kind, id));
    };
    if (kind == CompletionKind::PassTime) map(pass_time_pool_[id].buf, 16);
    else if (kind == CompletionKind::GpuTime) map(gpu_time_ring_[id].buf, 16ull * gpu_time_ring_[id].passes);
    else if (const auto it = readbacks_.find(id); it != readbacks_.end()) {
        map(it->second.buffer, static_cast<u64>(it->second.paddedBytesPerRow) * it->second.height);
    }
}

void WebGPUDevice::flushDeferredClear() {
    if (!deferred_clear_) return;
    const RenderPassDesc clear = *deferred_clear_;
    deferred_clear_.reset();
    if (clear.target != FramebufferHandle::Default) {
        const FramebufferDesc* fb = framebufferDesc(clear.target);
        if (!fb || !textures_.contains(static_cast<u32>(fb->color0))) return;   // deleted since
    }
    // A pass of its own, which would take the time the pass it goes before was armed for.
    const u32 armed = armed_pass_tag_;
    armed_pass_tag_ = 0;
    beginRenderPassImpl(clear, /*firstColorOnly=*/false);
    pass_drawn_ = true;
    endRenderPass();
    armed_pass_tag_ = armed;
}

/** Give the swapchain texture back: the frame is over (see GfxDevice::endFrame).
 *  A frame may have opened several passes on it, so no single pass may do this. */
bool WebGPUDevice::framePending() {
    if (frames_done_ >= frames_ended_) return false;
    if (instance_) wgpuInstanceProcessEvents(instance_);
    drainCompletions();
    return frames_done_ < frames_ended_;
}

void WebGPUDevice::beginFrame() {
    frame_open_ = true;
}

void WebGPUDevice::endFrame() {
    ES_PROFILE_COUNTER("webgpu.bindGroupCacheHits", bind_group_cache_hits_);
    ES_PROFILE_COUNTER("webgpu.bindGroupCreates", bind_group_creates_);
    bind_group_cache_hits_ = bind_group_creates_ = 0;
    ES_PROFILE_COUNTER("webgpu.passes", passes_submitted_);
    ES_PROFILE_COUNTER("webgpu.passesFolded", passes_folded_);
    passes_submitted_ = passes_folded_ = 0;
    ES_PROFILE_COUNTER("webgpu.submits", submits_);
    submits_ = 0;
    ES_PROFILE_COUNTER("webgpu.uniformGroupSets", uniform_group_sets_);
    ES_PROFILE_COUNTER("webgpu.textureGroupSets", texture_group_sets_);
    uniform_group_sets_ = texture_group_sets_ = 0;
    drainCompletions();
    ++bind_group_frame_;
    presentSurfaceProxy();
    frame_open_ = false;
    flushCommands();
    surface_depth_kept_ = false;
    // Told when the queue has finished everything submitted so far: this frame and all before it.
    if (queue_) {
        const u64 frame = ++frames_ended_;
        WGPUQueueWorkDoneCallbackInfo done = WGPU_QUEUE_WORK_DONE_CALLBACK_INFO_INIT;
        done.mode = WGPUCallbackMode_AllowSpontaneous;
        done.callback = [](WGPUQueueWorkDoneStatus, WGPUStringView, void* ticket, void*) {
            publishCompletion(ticket);
        };
        done.userdata1 = new Ticket{mailbox_, {CompletionKind::Frame, frame}};
        wgpuQueueOnSubmittedWorkDone(queue_, done);
    }
    // A capture is served HERE and nowhere else: this is the last instant at which
    // the frame is both finished and still ours. Asking from outside cannot work —
    // whoever could ask runs after the renderer has already given the image back.
    if (capture_id_) {
        const u32 id = capture_id_;
        capture_id_ = 0;
        if (capture_copied_) {
            capture_copied_ = false;
            startMap(CompletionKind::Readback, id);
        } else if (frame_texture_ && surface_proxy_) {
            submitReadbackCopy(id, surface_proxy_);
        } else {
            // Nothing drew, so there is no image to copy. Leaving the record
            // Pending would hang whoever is polling it.
            auto it = readbacks_.find(id);
            if (it != readbacks_.end()) it->second.status = GfxReadbackStatus::Failed;
        }
    }
    if (frame_view_) { wgpuTextureViewRelease(frame_view_); frame_view_ = nullptr; }
    if (frame_texture_) { wgpuTextureRelease(frame_texture_); frame_texture_ = nullptr; }
}

ReadbackHandle WebGPUDevice::captureNextFrame(u32 w, u32 h) {
    if (!isDeviceUsable() || !device_ || w == 0 || h == 0) return ReadbackHandle::Invalid;
    if (!surface_readback_) {
        ES_LOG_ERROR("WebGPUDevice::captureNextFrame: the surface was configured without CopySrc "
                     "(setSurfaceReadback must be on before configureSurface)");
        return ReadbackHandle::Invalid;
    }
    if (capture_id_) return ReadbackHandle::Invalid;   // one in flight is enough
    capture_id_ = allocReadback(w, h);
    return static_cast<ReadbackHandle>(capture_id_);
}

// =============================================================================
// Readback (async seam: texture → staging copy, resolved when the map lands)
// =============================================================================

void WebGPUDevice::publishCompletion(void* userdata, WGPUMapAsyncStatus status) {
    std::unique_ptr<Ticket> ticket(static_cast<Ticket*>(userdata));
    ticket->result.status = status;
    std::lock_guard lock(ticket->mailbox->mutex);
    ticket->mailbox->ready.push_back(ticket->result);
}

WGPUBufferMapCallbackInfo WebGPUDevice::mapCallback(CompletionKind kind, u32 id) {
    WGPUBufferMapCallbackInfo cb = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_AllowSpontaneous;
    cb.callback = [](WGPUMapAsyncStatus status, WGPUStringView, void* data, void*) {
        publishCompletion(data, status);
    };
    cb.userdata1 = new Ticket{mailbox_, {kind, id}};
    return cb;
}

void WebGPUDevice::drainCompletions() {
    if (!mailbox_) return;
    std::vector<Completion> ready;
    {
        std::lock_guard lock(mailbox_->mutex);
        ready.swap(mailbox_->ready);
    }
    for (const auto& result : ready) {
        const u32 id = static_cast<u32>(result.id);
        switch (result.kind) {
            case CompletionKind::Frame: frames_done_ = std::max(frames_done_, result.id); break;
            case CompletionKind::Readback: onReadbackMapped(result.status, id); break;
            case CompletionKind::PassTime: onPassTimeMapped(result.status, id); break;
            case CompletionKind::GpuTime: onGpuTimeMapped(result.status, id); break;
        }
    }
}

void WebGPUDevice::onReadbackMapped(WGPUMapAsyncStatus status, u32 id) {
    auto it = readbacks_.find(id);
    if (it == readbacks_.end()) return;  // taken or discarded while in flight
    it->second.status = (status == WGPUMapAsyncStatus_Success) ? GfxReadbackStatus::Ready
                                                               : GfxReadbackStatus::Failed;
}

void WebGPUDevice::releaseReadback(u32 id) {
    auto it = readbacks_.find(id);
    if (it == readbacks_.end()) return;
    WGPUBuffer buffer = it->second.buffer;
    // Erase first: releasing a buffer with a pending map fires the callback with
    // an abort status, which must miss the lookup.
    readbacks_.erase(it);
    if (buffer) wgpuBufferRelease(buffer);
}

ReadbackHandle WebGPUDevice::requestReadback(FramebufferHandle target, u32 w, u32 h) {
    if (!isDeviceUsable()) return ReadbackHandle::Invalid;
    if (!device_ || w == 0 || h == 0) return ReadbackHandle::Invalid;
    if (inPass()) {
        ES_LOG_ERROR("WebGPUDevice::requestReadback: must be called outside a render pass");
        return ReadbackHandle::Invalid;
    }
    if (target == FramebufferHandle::Default) {
        // Not addressable from out here: the renderer gives the swapchain image
        // back at the end of its own frame, so any caller is already too late.
        // captureNextFrame reads the presented frame instead.
        stubOnce("requestReadback(default framebuffer) — use captureNextFrame");
        return ReadbackHandle::Invalid;
    }
    const FramebufferDesc* fb = framebufferDesc(target);
    if (!fb) return ReadbackHandle::Invalid;
    auto tit = textures_.find(static_cast<u32>(fb->color0));
    if (tit == textures_.end() || !tit->second.texture) return ReadbackHandle::Invalid;

    const u32 id = allocReadback(w, h);
    if (!id) return ReadbackHandle::Invalid;
    tit->second.lastRead = webgpu::SubmitOrder::kUnnumbered;
    submitReadbackCopy(id, tit->second.texture);
    return static_cast<ReadbackHandle>(id);
}

/** The staging buffer and its record, with no copy yet. Split from the copy so a
 *  capture can be handed a handle to poll NOW and filled in later, at the only
 *  moment the swapchain image exists (see captureNextFrame). */
u32 WebGPUDevice::allocReadback(u32 w, u32 h) {
    // copyTextureToBuffer requires a 256-byte row alignment; rows are compacted
    // (and flipped to the bottom-up contract) in takeReadback.
    const u32 padded = (w * 4u + 255u) & ~255u;
    WGPUBufferDescriptor bd{};
    bd.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
    bd.size = static_cast<u64>(padded) * h;
    WGPUBuffer buffer = wgpuDeviceCreateBuffer(device_, &bd);
    if (!buffer) return 0;
    const u32 id = next_readback_id_++;
    readbacks_[id] = ReadbackRec{buffer, w, h, padded, GfxReadbackStatus::Pending};
    return id;
}

void WebGPUDevice::encodeReadbackCopy(WGPUCommandEncoder encoder, u32 id, WGPUTexture source) {
    auto it = readbacks_.find(id);
    if (it == readbacks_.end() || !source || !encoder) return;
    ReadbackRec& rec = it->second;

    WGPUTexelCopyTextureInfo src = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    src.texture = source;
    WGPUTexelCopyBufferInfo dst = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
    dst.buffer = rec.buffer;
    dst.layout.offset = 0;
    dst.layout.bytesPerRow = rec.paddedBytesPerRow;
    dst.layout.rowsPerImage = rec.height;
    WGPUExtent3D size{rec.width, rec.height, 1};
    wgpuCommandEncoderCopyTextureToBuffer(encoder, &src, &dst, &size);
}

void WebGPUDevice::submitReadbackCopy(u32 id, WGPUTexture source) {
    if (readbacks_.find(id) == readbacks_.end() || !source) return;
    flushDeferredClear();
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    encodeReadbackCopy(encoder, id, source);
    submit(encoder);
    mapWhenSubmitted(CompletionKind::Readback, id);
}

GfxReadbackStatus WebGPUDevice::pollReadback(ReadbackHandle handle) {
    // AllowSpontaneous callbacks fire from the browser's event loop on their own;
    // the pump is defensive (and required if the callback mode ever tightens).
    if (instance_) wgpuInstanceProcessEvents(instance_);
    drainCompletions();
    auto it = readbacks_.find(static_cast<u32>(handle));
    if (it == readbacks_.end()) return GfxReadbackStatus::Failed;
    if (it->second.status == GfxReadbackStatus::Failed) {
        releaseReadback(static_cast<u32>(handle));
        return GfxReadbackStatus::Failed;
    }
    // Asked for before the frame's end, and perhaps in a loop: a copy the queue does not have never arrives.
    const std::pair waiting{CompletionKind::Readback, static_cast<u32>(handle)};
    if (std::find(waiting_maps_.begin(), waiting_maps_.end(), waiting) != waiting_maps_.end()) flushCommands();
    return it->second.status;
}

bool WebGPUDevice::takeReadback(ReadbackHandle handle, void* dest, usize destSize) {
    drainCompletions();
    auto it = readbacks_.find(static_cast<u32>(handle));
    if (it == readbacks_.end() || it->second.status != GfxReadbackStatus::Ready) return false;
    ReadbackRec& rec = it->second;
    if (rec.raw) {
        // A compute readback: the source's own bytes, rows top-down with the padding taken out.
        if (destSize < rec.tightBytes) return false;
        const auto* mapped = static_cast<const u8*>(
            wgpuBufferGetConstMappedRange(rec.buffer, 0, static_cast<u64>(rec.paddedBytesPerRow) * rec.height));
        if (!mapped) {
            releaseReadback(static_cast<u32>(handle));
            return false;
        }
        auto* out = static_cast<u8*>(dest);
        const u32 rowBytes = rec.width * rec.bytesPerTexel;
        for (u32 row = 0; row < rec.height; ++row) {
            std::memcpy(out + static_cast<usize>(row) * rowBytes, mapped + static_cast<usize>(row) * rec.paddedBytesPerRow, rowBytes);
        }
        wgpuBufferUnmap(rec.buffer);
        releaseReadback(static_cast<u32>(handle));
        return true;
    }
    const usize tight = static_cast<usize>(rec.width) * rec.height * 4;
    if (destSize < tight) return false;
    const auto* mapped = static_cast<const u8*>(
        wgpuBufferGetConstMappedRange(rec.buffer, 0, static_cast<u64>(rec.paddedBytesPerRow) * rec.height));
    if (!mapped) {
        releaseReadback(static_cast<u32>(handle));
        return false;
    }
    // A target's rows are bottom-up here, as the contract (GL readPixels) has them.
    auto* out = static_cast<u8*>(dest);
    const u32 rowBytes = rec.width * 4u;
    for (u32 row = 0; row < rec.height; ++row) {
        std::memcpy(out + static_cast<usize>(row) * rowBytes,
                    mapped + static_cast<usize>(row) * rec.paddedBytesPerRow, rowBytes);
    }
    wgpuBufferUnmap(rec.buffer);
    releaseReadback(static_cast<u32>(handle));
    return true;
}

void WebGPUDevice::discardReadback(ReadbackHandle handle) {
    releaseReadback(static_cast<u32>(handle));
}

// =============================================================================
// Timing / queries / debug
// =============================================================================

void WebGPUDevice::ensureTimestamps() {
    if (timestamp_init_done_) return;
    timestamp_init_done_ = true;
    if (!device_ || !wgpuDeviceHasFeature(device_, WGPUFeatureName_TimestampQuery)) return;

    WGPUQuerySetDescriptor qd{};
    qd.type = WGPUQueryType_Timestamp;
    qd.count = 2;  // begin + end of the pass being timed; resolved out before the next pass reuses them
    timestamp_qset_ = wgpuDeviceCreateQuerySet(device_, &qd);
    if (!timestamp_qset_) return;

    WGPUBufferDescriptor rd{};
    rd.usage = WGPUBufferUsage_QueryResolve | WGPUBufferUsage_CopySrc;
    rd.size = 16;  // 2 × u64 nanosecond timestamps
    timestamp_resolve_ = wgpuDeviceCreateBuffer(device_, &rd);
    for (u32 i = 0; i < kGpuTimeRing; ++i) {
        WGPUBufferDescriptor bd{};
        bd.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst;
        bd.size = 16 * kSpanPasses;
        gpu_time_ring_[i].buf = wgpuDeviceCreateBuffer(device_, &bd);
    }
    timestamp_supported_ = timestamp_resolve_ && gpu_time_ring_[0].buf;
}

// One query set serves every timer: timing rides the passes, so a query id
// only has to exist for the engine's GpuTimer to turn on.
bool WebGPUDevice::backendCreateTimerQuery(u32) {
    ensureTimestamps();
    return timestamp_supported_;
}

// A span is what GL's GL_TIME_ELAPSED gives between the same two calls: the GPU's time for everything issued inside
// it. Single-queue spans sum timed passes. Parallel spans measure the interval between two GPU timestamps.
void WebGPUDevice::beginTimerQuery(u32) {
    if (!timestamp_supported_) return;
    span_closing_ = false;
    span_slot_ = kGpuTimeRing;
    span_passes_ = 0;
    for (u32 i = 0; i < kGpuTimeRing; ++i) {
        const u32 s = (gpu_time_next_ + i) % kGpuTimeRing;
        if (!gpu_time_ring_[s].pending) {
            span_slot_ = s;
            gpu_time_next_ = (s + 1) % kGpuTimeRing;
            break;
        }
    }
    // With every readback still in flight the span goes untimed, and says so with a zero rather than no answer:
    // the caller keeps one query in flight per span and would otherwise wait on this one for good.
    span_open_ = true;
    parallel_span_ = asyncComputeEnabled() && supportsAsyncCompute();
    if (parallel_span_ && span_slot_ < kGpuTimeRing) stampParallelSpan(false);
}

void WebGPUDevice::stampParallelSpan(bool end) {
    if (!clock_pipeline_) {
        WGPUShaderSourceWGSL code{};
        code.chain.sType = WGPUSType_ShaderSourceWGSL;
        code.code = sv("@compute @workgroup_size(1) fn main() {}");
        WGPUShaderModuleDescriptor md{};
        md.nextInChain = &code.chain;
        auto module = wgpuDeviceCreateShaderModule(device_, &md);
        WGPUComputePipelineDescriptor pd = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
        pd.compute.module = module;
        pd.compute.entryPoint = sv("main");
        clock_pipeline_ = wgpuDeviceCreateComputePipeline(device_, &pd);
        wgpuShaderModuleRelease(module);
    }
    if (!clock_pipeline_) return;
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    WGPUPassTimestampWrites time{};
    time.querySet = timestamp_qset_;
    time.beginningOfPassWriteIndex = 0;
    time.endOfPassWriteIndex = 1;
    WGPUComputePassDescriptor pd{};
    pd.timestampWrites = &time;
    auto pass = wgpuCommandEncoderBeginComputePass(encoder, &pd);
    submissions().pass();
    wgpuComputePassEncoderSetPipeline(pass, clock_pipeline_);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderResolveQuerySet(encoder, timestamp_qset_, 0, 2, timestamp_resolve_, 0);
    const u64 offset = end ? sizeof(u64) : 0;
    wgpuCommandEncoderCopyBufferToBuffer(encoder, timestamp_resolve_, offset, gpu_time_ring_[span_slot_].buf, offset, sizeof(u64));
    if (end) span_passes_ = 1; // The existing readback consumes one pair of timestamps.
    submit(encoder);
}

void WebGPUDevice::endTimerQuery() {
    if (!span_open_) return;
    span_open_ = false;
    // A pass still open belongs to the span and has not been stamped yet; its end finishes the span.
    if (pass_) span_closing_ = true;
    else finishSpan();
}

bool WebGPUDevice::spanTakesPass() const {
    return timestamp_supported_ && span_open_ && !parallel_span_ && span_slot_ < kGpuTimeRing && span_passes_ < kSpanPasses;
}

void WebGPUDevice::resolveSpanPass(WGPUCommandEncoder encoder) {
    wgpuCommandEncoderResolveQuerySet(encoder, timestamp_qset_, 0, 2, timestamp_resolve_, 0);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, timestamp_resolve_, 0,
                                         gpu_time_ring_[span_slot_].buf, 16ull * span_passes_, 16);
    ++span_passes_;
}

void WebGPUDevice::finishSpan() {
    // A sum of pass durations double-counts overlap. The closing timestamp follows the GPU join.
    if (parallel_span_) {
        parallel_span_ = false;
        manualComputeBarrier();
        if (span_slot_ < kGpuTimeRing && isDeviceUsable()) stampParallelSpan(true);
    }
    const u32 slot = span_slot_;
    const u32 passes = span_passes_;
    span_slot_ = kGpuTimeRing;
    span_passes_ = 0;
    if (!timestamp_supported_) return;
    if (slot >= kGpuTimeRing || passes == 0) {
        if (gpu_time_results_.size() < 16) gpu_time_results_.push_back(0);
        return;
    }
    // Map async — drained by getTimerQueryNs a few frames later (the GpuTimer ring tolerates the latency).
    gpu_time_ring_[slot].pending = true;
    gpu_time_ring_[slot].passes = passes;
    mapWhenSubmitted(CompletionKind::GpuTime, slot);
}
bool WebGPUDevice::timerDisjoint() { return false; }

bool WebGPUDevice::getTimerQueryNs(u32, u64* outNs) {
    drainCompletions();
    if (gpu_time_results_.empty()) return false;
    if (outNs) *outNs = gpu_time_results_.front();
    gpu_time_results_.erase(gpu_time_results_.begin());
    return true;
}

void WebGPUDevice::armPassTimer(u32 query) {
    if (armed_pass_tag_) {
        // A compute graph node can end without issuing a GPU pass.
        pass_time_results_.at(armed_pass_tag_).status = GfxReadbackStatus::Failed;
    }
    armed_pass_tag_ = timestamp_supported_ ? query : 0;
    if (armed_pass_tag_) pass_time_results_.try_emplace(armed_pass_tag_);
}

GfxReadbackStatus WebGPUDevice::pollPassTimer(u32 query, u64* outNs) {
    drainCompletions();
    const auto it = pass_time_results_.find(query);
    if (it == pass_time_results_.end()) return GfxReadbackStatus::Failed;
    const auto status = it->second.status;
    if (status == GfxReadbackStatus::Pending) return status;
    if (status == GfxReadbackStatus::Ready && outNs) *outNs = it->second.ns;
    pass_time_results_.erase(it);
    return status;
}

void WebGPUDevice::discardPassTimer(u32 query) {
    if (armed_pass_tag_ == query) armed_pass_tag_ = 0;
    const auto it = pass_time_results_.find(query);
    if (it == pass_time_results_.end()) return;
    if (it->second.slot != kNoPassSlot) {
        // The buffer stays in flight until the callback, which must not answer a reused tag.
        pass_time_pool_[it->second.slot].tag = 0;
    }
    pass_time_results_.erase(it);
}

u32 WebGPUDevice::takePassTimeSlot() {
    const u32 tag = armed_pass_tag_;
    armed_pass_tag_ = 0;
    if (!tag || !timestamp_supported_) return kNoPassSlot;
    u32 slot = kNoPassSlot;
    for (u32 i = 0; i < pass_time_pool_.size(); ++i) {
        if (!pass_time_pool_[i].pending) { slot = i; break; }
    }
    if (slot == kNoPassSlot && pass_time_pool_.size() < kPassTimePool) {
        WGPUBufferDescriptor bd{};
        bd.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst;
        bd.size = 16;
        PassTimeSlot fresh;
        fresh.buf = wgpuDeviceCreateBuffer(device_, &bd);
        if (fresh.buf) {
            pass_time_pool_.push_back(fresh);
            slot = static_cast<u32>(pass_time_pool_.size() - 1);
        }
    }
    auto& result = pass_time_results_.at(tag);
    if (slot == kNoPassSlot) result.status = GfxReadbackStatus::Failed;
    else {
        result.slot = slot;
        pass_time_pool_[slot].tag = tag;
    }
    return slot;
}

void WebGPUDevice::resolvePassTime(WGPUCommandEncoder encoder, u32 slot) {
    wgpuCommandEncoderResolveQuerySet(encoder, timestamp_qset_, 0, 2, timestamp_resolve_, 0);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, timestamp_resolve_, 0, pass_time_pool_[slot].buf, 0, 16);
}

void WebGPUDevice::onPassTimeMapped(WGPUMapAsyncStatus status, u32 slot) {
    if (slot >= pass_time_pool_.size()) return;
    PassTimeSlot& ps = pass_time_pool_[slot];
    const auto it = pass_time_results_.find(ps.tag);
    if (it != pass_time_results_.end()) {
        it->second.slot = kNoPassSlot;
        it->second.status = GfxReadbackStatus::Failed;
    }
    if (status == WGPUMapAsyncStatus_Success && ps.buf) {
        if (it != pass_time_results_.end()) {
            const auto* ts = static_cast<const u64*>(wgpuBufferGetConstMappedRange(ps.buf, 0, 16));
            if (ts && ts[1] >= ts[0]) {
                it->second.status = GfxReadbackStatus::Ready;
                it->second.ns = ts[1] - ts[0];
            }
        }
        wgpuBufferUnmap(ps.buf);
    }
    ps.tag = 0;
    ps.pending = false;
}

void WebGPUDevice::onGpuTimeMapped(WGPUMapAsyncStatus status, u32 slot) {
    if (slot >= kGpuTimeRing) return;
    WGPUBuffer buf = gpu_time_ring_[slot].buf;
    const u32 passes = gpu_time_ring_[slot].passes;
    if (status == WGPUMapAsyncStatus_Success && buf) {
        const auto* ts = static_cast<const u64*>(wgpuBufferGetConstMappedRange(buf, 0, 16ull * passes));
        // Either one elapsed interval or the sum of per-pass pairs. Discard pairs spanning a timestamp reset.
        u64 total = 0;
        for (u32 i = 0; ts && i < passes; ++i) {
            if (ts[2 * i + 1] >= ts[2 * i]) total += ts[2 * i + 1] - ts[2 * i];
        }
        // Cap the FIFO so a stalled consumer can't grow it without bound.
        if (ts && gpu_time_results_.size() < 16) gpu_time_results_.push_back(total);
        wgpuBufferUnmap(buf);
    }
    gpu_time_ring_[slot].pending = false;
}

void WebGPUDevice::setWireframe(bool) {}
u32 WebGPUDevice::getError() { return 0; }

std::string WebGPUDevice::getString(GfxStringName name) {
    switch (name) {
    case GfxStringName::Renderer: return "WebGPU (Dawn/emdawnwebgpu)";
    case GfxStringName::Vendor:   return "WebGPU";
    case GfxStringName::Version:  return "WebGPU 1.0";
    case GfxStringName::ShadingLanguageVersion: return "WGSL";
    default: return {};
    }
}

i32 WebGPUDevice::getInt(GfxIntParam param) {
    switch (param) {
    case GfxIntParam::MaxTextureSize:       return 8192;
    case GfxIntParam::MaxTextureImageUnits: return 16;
    case GfxIntParam::MaxVertexAttribs:     return 16;
    default: return 0;
    }
}


// =============================================================================
// Compute
// =============================================================================

namespace {
/// Bytes a texel takes in the formats a compute shader can write, 0 for the rest.
u32 storageTexelBytes(WGPUTextureFormat format) {
    switch (format) {
    case WGPUTextureFormat_RGBA8Unorm:
    case WGPUTextureFormat_BGRA8Unorm:
    case WGPUTextureFormat_RGBA8UnormSrgb: return 4;
    case WGPUTextureFormat_RGBA16Float:    return 8;
    case WGPUTextureFormat_RGBA32Float:    return 16;
    default:                               return 0;
    }
}

}  // namespace

bool WebGPUDevice::backendCreateCompute(u32 id, const GfxComputeSource& source, std::string* outLog) {
    if (source.language != GfxShaderLanguage::WGSL || !source.source) {
        if (outLog) *outLog = "WebGPUDevice compiles WGSL only";
        return false;
    }
    if (!device_) {
        if (outLog) *outLog = "no WGPUDevice";
        return false;
    }
    WGPUShaderSourceWGSL wgsl{};
    wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
    wgsl.code = sv(source.source);
    WGPUShaderModuleDescriptor md{};
    md.nextInChain = &wgsl.chain;
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(device_, &md);
    if (!module) {
        if (outLog) *outLog = "shader module creation failed";
        return false;
    }
    ComputeRec rec;
    rec.module = module;
    rec.entry = source.entry && *source.entry ? source.entry : "main";
    computes_[id] = std::move(rec);
    return true;
}

void WebGPUDevice::backendDeleteCompute(u32 id) {
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
    if (metal_compute_) metal_compute_->forgetProgram(id);
#endif
    auto it = computes_.find(id);
    if (it == computes_.end()) return;
    for (auto& [key, pipeline] : it->second.pipelines) {
        if (pipeline) wgpuComputePipelineRelease(pipeline);
    }
    if (it->second.module) wgpuShaderModuleRelease(it->second.module);
    computes_.erase(it);
}

bool WebGPUDevice::backendDispatchCompute(u32 id, const GfxComputeBinding* bindings, u32 bindingCount,
                                          u32 groupsX, u32 groupsY, u32 groupsZ) {
    if (inPass()) {
        ES_LOG_ERROR("WebGPUDevice::dispatchCompute: must be called outside a render pass");
        return false;
    }
    flushDeferredClear();
    auto program = computes_.find(id);
    if (program == computes_.end() || !program->second.module) return false;
    if (groupsX > kMaxWorkgroupsPerDimension || groupsY > kMaxWorkgroupsPerDimension ||
        groupsZ > kMaxWorkgroupsPerDimension || bindingCount > kMaxComputeBindings) {
        ES_LOG_ERROR("WebGPUDevice::dispatchCompute: {}x{}x{} groups with {} bindings is over the limit",
                     groupsX, groupsY, groupsZ, bindingCount);
        return false;
    }

    WGPUBindGroupLayoutEntry layoutEntries[kMaxComputeBindings] = {};
    WGPUBindGroupEntry groupEntries[kMaxComputeBindings] = {};
    u64 groupIds[kMaxComputeBindings * 2];
    std::string key;
    for (u32 i = 0; i < bindingCount; ++i) {
        const GfxComputeBinding& b = bindings[i];
        WGPUBindGroupLayoutEntry& le = layoutEntries[i];
        WGPUBindGroupEntry& ge = groupEntries[i];
        le.binding = ge.binding = b.binding;
        le.visibility = WGPUShaderStage_Compute;
        key += std::to_string(b.binding) + "." + std::to_string(static_cast<u32>(b.kind));
        switch (b.kind) {
        case GfxComputeBinding::Kind::Uniform:
        case GfxComputeBinding::Kind::StorageRead:
        case GfxComputeBinding::Kind::Storage: {
            auto it = buffers_.find(static_cast<u32>(b.buffer));
            if (it == buffers_.end() || !it->second.buffer) {
                ES_LOG_ERROR("WebGPUDevice::dispatchCompute: binding {} names a buffer that is gone", b.binding);
                return false;
            }
            const bool uniform = b.kind == GfxComputeBinding::Kind::Uniform;
            if ((uniform && it->second.usage != GfxBufferUsage::Uniform) ||
                (!uniform && !webgpu::isStorageUsage(it->second.usage))) {
                ES_LOG_ERROR("WebGPUDevice::dispatchCompute: binding {} is bound as {} but the buffer was not made for it",
                             b.binding, uniform ? "a uniform" : "storage");
                return false;
            }
            le.buffer.type = uniform ? WGPUBufferBindingType_Uniform
                           : b.kind == GfxComputeBinding::Kind::StorageRead ? WGPUBufferBindingType_ReadOnlyStorage
                                                                           : WGPUBufferBindingType_Storage;
            ge.buffer = it->second.buffer;
            ge.offset = b.offset;
            const u32 whole = webgpu::alignedWriteSize(it->second.size);
            ge.size = b.size ? b.size : (whole > b.offset ? whole - b.offset : 0);
            break;
        }
        case GfxComputeBinding::Kind::Texture: {
            auto it = textures_.find(static_cast<u32>(b.texture));
            if (it == textures_.end() || !it->second.texture) {
                ES_LOG_ERROR("WebGPUDevice::dispatchCompute: binding {} names a texture that is gone", b.binding);
                return false;
            }
            const WGPUTextureFormat f = it->second.format;
            le.texture.sampleType = isDepthFormat(f) ? WGPUTextureSampleType_Depth
                                  : f == WGPUTextureFormat_RGBA32Float ? WGPUTextureSampleType_UnfilterableFloat
                                                                       : WGPUTextureSampleType_Float;
            le.texture.viewDimension = WGPUTextureViewDimension_2D;
            ge.textureView = it->second.sampleView;
            key += "." + std::to_string(static_cast<u32>(le.texture.sampleType));
            break;
        }
        case GfxComputeBinding::Kind::DepthTexture: {
            auto it = textures_.find(static_cast<u32>(b.texture));
            const TextureRec* rec = (it != textures_.end() && it->second.texture && isDepthFormat(it->second.format)) ? &it->second : nullptr;
            if (!rec) {
                ensureDummies();
                rec = &dummy_depth_texture_;
            }
            le.texture.sampleType = WGPUTextureSampleType_Depth;
            le.texture.viewDimension = WGPUTextureViewDimension_2D;
            ge.textureView = rec->sampleView;
            break;
        }
        case GfxComputeBinding::Kind::StorageTexture: {
            auto it = textures_.find(static_cast<u32>(b.texture));
            if (it == textures_.end() || !it->second.texture) {
                ES_LOG_ERROR("WebGPUDevice::dispatchCompute: binding {} names a texture that is gone", b.binding);
                return false;
            }
            if (!it->second.storage) {
                ES_LOG_ERROR("WebGPUDevice::dispatchCompute: binding {} is a storage texture but the texture was not made with storage", b.binding);
                return false;
            }
            le.storageTexture.access = WGPUStorageTextureAccess_WriteOnly;
            le.storageTexture.format = it->second.format;
            le.storageTexture.viewDimension = WGPUTextureViewDimension_2D;
            ge.textureView = it->second.view;
            key += "." + std::to_string(static_cast<u32>(it->second.format));
            break;
        }
        case GfxComputeBinding::Kind::Sampler:
            le.sampler.type = WGPUSamplerBindingType_Filtering;
            ge.sampler = samplerFor(packSamplerKey(b.filter, b.filter, TextureWrap::ClampToEdge, TextureWrap::ClampToEdge, false));
            break;
        }
        key += "/";
        const void* bound = ge.buffer ? static_cast<const void*>(ge.buffer)
                          : ge.textureView ? static_cast<const void*>(ge.textureView) : static_cast<const void*>(ge.sampler);
        groupIds[i * 2] = static_cast<u64>(reinterpret_cast<uintptr_t>(bound));
        // Marked as in resolveUniformGroup, so that evicting a resource never takes one for a pointer.
        groupIds[i * 2 + 1] = (u64{1} << 63) | (u64{ge.offset} << 20) | (ge.buffer ? ge.size : 0);
    }

    WGPUBindGroupLayout layout = nullptr;
    auto cachedLayout = compute_layouts_.find(key);
    if (cachedLayout != compute_layouts_.end()) {
        layout = cachedLayout->second;
    } else {
        WGPUBindGroupLayoutDescriptor bld{};
        bld.entryCount = bindingCount;
        bld.entries = layoutEntries;
        layout = wgpuDeviceCreateBindGroupLayout(device_, &bld);
        compute_layouts_[key] = layout;
    }
    if (!layout) return false;

    WGPUPipelineLayout pipelineLayout = nullptr;
    auto cachedPipelineLayout = compute_pipeline_layouts_.find(key);
    if (cachedPipelineLayout != compute_pipeline_layouts_.end()) {
        pipelineLayout = cachedPipelineLayout->second;
    } else {
        WGPUPipelineLayoutDescriptor pld{};
        pld.bindGroupLayoutCount = 1;
        pld.bindGroupLayouts = &layout;
        pipelineLayout = wgpuDeviceCreatePipelineLayout(device_, &pld);
        compute_pipeline_layouts_[key] = pipelineLayout;
    }
    if (!pipelineLayout) return false;

    WGPUComputePipeline pipeline = nullptr;
    auto cachedPipeline = program->second.pipelines.find(key);
    if (cachedPipeline != program->second.pipelines.end()) {
        pipeline = cachedPipeline->second;
    } else {
        WGPUComputePipelineDescriptor cpd = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
        cpd.layout = pipelineLayout;
        cpd.compute.module = program->second.module;
        cpd.compute.entryPoint = sv(program->second.entry.c_str());
        pipeline = wgpuDeviceCreateComputePipeline(device_, &cpd);
        program->second.pipelines[key] = pipeline;
    }
    if (!pipeline) return false;

    WGPUBindGroupDescriptor bgd{};
    bgd.layout = layout;
    bgd.entryCount = bindingCount;
    bgd.entries = groupEntries;
    WGPUBindGroup group = cachedBindGroup(groupIds, bindingCount * 2, layout, [&] { return wgpuDeviceCreateBindGroup(device_, &bgd); });
    if (!group) return false;

    if (!compute_.pass) openComputePass();
    for (u32 i = 0; i < bindingCount; ++i) {
        const auto buffer = buffers_.find(static_cast<u32>(bindings[i].buffer));
        if (buffer != buffers_.end()) markRead(buffer->second);
        const auto texture = textures_.find(static_cast<u32>(bindings[i].texture));
        if (texture != textures_.end()) texture->second.lastRead = order_.recording();
    }
    wgpuComputePassEncoderSetPipeline(compute_.pass, pipeline);
    wgpuComputePassEncoderSetBindGroup(compute_.pass, 0, group, 0, nullptr);
    wgpuComputePassEncoderDispatchWorkgroups(compute_.pass, groupsX, groupsY, groupsZ);
    if (!compute_.batch) submitComputePass();
    return true;
}

void WebGPUDevice::openComputePass() {
    compute_.encoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    order_.begin();
    WGPUComputePassDescriptor pd = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
    compute_.timeSlot = takePassTimeSlot();
    // A kernel is the frame's GPU time as much as a draw is. No render pass is open here to carry a span past its
    // end, so this one is resolved and counted when it is submitted.
    compute_.inSpan = compute_.timeSlot == kNoPassSlot && spanTakesPass();
    WGPUPassTimestampWrites tw{};
    if (compute_.timeSlot != kNoPassSlot || compute_.inSpan) {
        tw.querySet = timestamp_qset_;
        tw.beginningOfPassWriteIndex = 0;
        tw.endOfPassWriteIndex = 1;
        pd.timestampWrites = &tw;
    }
    compute_.pass = wgpuCommandEncoderBeginComputePass(compute_.encoder, &pd);
    submissions().pass();
}

void WebGPUDevice::submitComputePass() {
    wgpuComputePassEncoderEnd(compute_.pass);
    wgpuComputePassEncoderRelease(compute_.pass);
    if (compute_.timeSlot != kNoPassSlot) resolvePassTime(compute_.encoder, compute_.timeSlot);
    if (compute_.inSpan) resolveSpanPass(compute_.encoder);
    const ComputePass done = std::exchange(compute_, {});
    submit(done.encoder);
    if (done.timeSlot == kNoPassSlot) return;
    pass_time_pool_[done.timeSlot].pending = true;
    mapWhenSubmitted(CompletionKind::PassTime, done.timeSlot);
}

void WebGPUDevice::backendBeginComputeBatch() {
    compute_.batch = true;
}

void WebGPUDevice::backendEndComputeBatch() {
    if (compute_.pass) submitComputePass();
    else compute_ = {};
}

u32 WebGPUDevice::allocRawReadback(u32 w, u32 h, u32 bytesPerTexel, u32 tightBytes) {
    // A texture copy wants 256-byte rows; a buffer copy is one row of any multiple of four.
    const u32 padded = (h > 1 || bytesPerTexel != 1) ? ((w * bytesPerTexel + 255u) & ~255u) : tightBytes;
    WGPUBufferDescriptor bd{};
    bd.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
    bd.size = static_cast<u64>(padded) * h;
    WGPUBuffer buffer = wgpuDeviceCreateBuffer(device_, &bd);
    if (!buffer) return 0;
    const u32 id = next_readback_id_++;
    ReadbackRec rec{buffer, w, h, padded, GfxReadbackStatus::Pending};
    rec.raw = true;
    rec.bytesPerTexel = bytesPerTexel;
    rec.tightBytes = tightBytes;
    readbacks_[id] = rec;
    return id;
}

ReadbackHandle WebGPUDevice::requestBufferReadback(BufferHandle buffer, u32 offsetBytes, u32 sizeBytes) {
    if (!isDeviceUsable() || !device_ || sizeBytes == 0 || (offsetBytes & 3u) || (sizeBytes & 3u)) {
        return ReadbackHandle::Invalid;
    }
    if (inPass()) {
        ES_LOG_ERROR("WebGPUDevice::requestBufferReadback: must be called outside a render pass");
        return ReadbackHandle::Invalid;
    }
    auto it = buffers_.find(static_cast<u32>(buffer));
    if (it == buffers_.end() || !it->second.buffer || !webgpu::isStorageUsage(it->second.usage) ||
        static_cast<u64>(offsetBytes) + sizeBytes > webgpu::alignedWriteSize(it->second.size)) {
        return ReadbackHandle::Invalid;
    }
    // One row of sizeBytes bytes: width counts bytes, a texel is one.
    const u32 id = allocRawReadback(sizeBytes, 1, 1, sizeBytes);
    if (!id) return ReadbackHandle::Invalid;
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    order_.begin();
    markRead(it->second);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, it->second.buffer, offsetBytes, readbacks_[id].buffer, 0, sizeBytes);
    submit(encoder);
    mapWhenSubmitted(CompletionKind::Readback, id);
    return static_cast<ReadbackHandle>(id);
}

ReadbackHandle WebGPUDevice::requestTextureReadback(TextureHandle texture) {
    if (!isDeviceUsable() || !device_) return ReadbackHandle::Invalid;
    if (inPass()) {
        ES_LOG_ERROR("WebGPUDevice::requestTextureReadback: must be called outside a render pass");
        return ReadbackHandle::Invalid;
    }
    auto it = textures_.find(static_cast<u32>(texture));
    if (it == textures_.end() || !it->second.texture || it->second.samples > 1) return ReadbackHandle::Invalid;
    const u32 bpt = storageTexelBytes(it->second.format);
    if (bpt == 0) return ReadbackHandle::Invalid;
    const u32 w = it->second.width, h = it->second.height;
    const u32 id = allocRawReadback(w, h, bpt, w * h * bpt);
    if (!id) return ReadbackHandle::Invalid;
    it->second.lastRead = webgpu::SubmitOrder::kUnnumbered;
    submitReadbackCopy(id, it->second.texture);
    return static_cast<ReadbackHandle>(id);
}

}  // namespace esengine
