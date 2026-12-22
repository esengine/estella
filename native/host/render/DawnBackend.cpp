// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    DawnBackend.cpp
 * @brief   The WebGPU backend: Dawn on the platform's own API (Vulkan, Metal, D3D12).
 */
#include "RenderBackend.hpp"
#include "DawnDiskCache.hpp"

#include "../BootLog.hpp"
#include "../Bench.hpp"
#include "../Runtime.hpp"

#include <cstring>
#include <mutex>
#include <vector>

using namespace esengine;

namespace eshost {
namespace {

/** Dawn returns strings as pointer+length, with WGPU_STRLEN meaning "null-terminated". */
std::string svText(const WGPUStringView& v) {
    return v.data ? std::string(v.data, v.length == WGPU_STRLEN ? strlen(v.data) : v.length)
                  : std::string();
}

// Dawn may report loss or validation from inside a driver call on another
// thread. Never wait for the render owner from that callback.
struct DeviceMessage {
    bool lost;
    u32 code;
    std::string text;
};
std::mutex deviceMessageMutex;
std::vector<DeviceMessage> deviceMessages;

void postDeviceMessage(bool lost, u32 code, std::string text) {
    std::lock_guard lock(deviceMessageMutex);
    deviceMessages.push_back({lost, code, std::move(text)});
}

const char* backendName(WGPUBackendType type) {
    switch (type) {
        case WGPUBackendType_Vulkan: return "Vulkan";
        case WGPUBackendType_Metal: return "Metal";
        case WGPUBackendType_D3D12: return "D3D12";
        case WGPUBackendType_D3D11: return "D3D11";
        case WGPUBackendType_OpenGLES: return "OpenGL ES";
        default: return "?";
    }
}

class DawnBackend final : public RenderBackend {
public:
    GraphicsApi api() const override { return GraphicsApi::WebGPU; }
    bool supportsRenderThread() const override { return true; }

    bool create(Platform& platform, std::string_view) override {
        backend_ = platform.backend();
        if (!createDevice(platform)) return false;
        logAdapter();
        owned_ = makeUnique<WebGPUDevice>(device_, instance_, adapter_);
        gfx_ = owned_.get();
        return true;
    }

    std::unique_ptr<GfxDevice> takeDevice() override { return std::move(owned_); }
    GfxDevice& device() override { return *gfx_; }

    bool bindSurface(const WebGPUDevice::NativeSurface& window, u32 width, u32 height, SurfaceOptions options) override {
        // Before configureSurface, always: the copy usage is part of the swapchain's configuration, so asking
        // afterwards would silently do nothing.
        gfx_->setSurfaceReadback(options.readback);
        gfx_->setPresentUncapped(options.uncapped);
        return gfx_->configureSurface(window, width, height);
    }

    void pollDeviceEvents() override {
        std::vector<DeviceMessage> batch;
        {
            std::lock_guard lock(deviceMessageMutex);
            batch.swap(deviceMessages);
        }
        for (const auto& message : batch) {
            if (message.lost) gfx_->notifyDeviceLost(WebGPUDevice::reasonFromWgpu(message.code),
                                                     message.text, "Dawn device-lost callback");
            else gfx_->reportUncapturedError(message.code, message.text.c_str());
        }
    }

    std::string describe() const override { return std::string("Dawn / ") + backendName(backend_) + " / " + gpu_; }

private:
    /** Ask Dawn for an adapter and a device on the platform's backend, enabling the block-compression families this
     *  adapter supports (a device rejects a format it did not opt into, even when the adapter advertises it). */
    bool createDevice(Platform& platform) {
        WGPUInstanceFeatureName feats[] = {WGPUInstanceFeatureName_TimedWaitAny,
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
            WGPUInstanceFeatureName_MultipleDevicesPerAdapter,
#endif
        };
        WGPUInstanceDescriptor idesc = {};
        idesc.requiredFeatureCount = 1;
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
        if (wgpuHasInstanceFeature(feats[1])) ++idesc.requiredFeatureCount;
#endif
        idesc.requiredFeatures = feats;
        instance_ = wgpuCreateInstance(&idesc);

        WGPURequestAdapterOptions opts = {};
        opts.backendType = backend_;
        auto onAdapter = [](WGPURequestAdapterStatus s, WGPUAdapter ad, WGPUStringView, void* u, void*) {
            if (s == WGPURequestAdapterStatus_Success) *static_cast<WGPUAdapter*>(u) = ad; };
        WGPURequestAdapterCallbackInfo aci = {};
        aci.mode = WGPUCallbackMode_WaitAnyOnly; aci.callback = onAdapter; aci.userdata1 = &adapter_;
        WGPUFutureWaitInfo af = {wgpuInstanceRequestAdapter(instance_, &opts, aci), 0};
        wgpuInstanceWaitAny(instance_, 1, &af, UINT64_MAX);
        if (!adapter_) { ESHOST_LOGE("no adapter"); return false; }

        // Timestamps feed the engine's GPU frame timer (renderer_getGpuTimeMs, the
        // profiler's GPU track); without them a device reports -1 for every frame.
        WGPUFeatureName compFeats[8];
        size_t compCount = 0;
        for (WGPUFeatureName f : {WGPUFeatureName_TextureCompressionETC2,
                                  WGPUFeatureName_TextureCompressionASTC,
                                  WGPUFeatureName_TextureCompressionBC,
                                  WGPUFeatureName_RG11B10UfloatRenderable,
                                  WGPUFeatureName_TimestampQuery}) {
            if (wgpuAdapterHasFeature(adapter_, f)) compFeats[compCount++] = f;
        }
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
        if (idesc.requiredFeatureCount == 2 &&
            wgpuAdapterHasFeature(adapter_, WGPUFeatureName_SharedTextureMemoryIOSurface) &&
            wgpuAdapterHasFeature(adapter_, WGPUFeatureName_SharedFenceMTLSharedEvent)) {
            compFeats[compCount++] = WGPUFeatureName_SharedTextureMemoryIOSurface;
            compFeats[compCount++] = WGPUFeatureName_SharedFenceMTLSharedEvent;
        }
#endif
        auto onDevice = [](WGPURequestDeviceStatus s, WGPUDevice d, WGPUStringView, void* u, void*) {
            if (s == WGPURequestDeviceStatus_Success) *static_cast<WGPUDevice*>(u) = d; };
        WGPUDeviceDescriptor dd = {};
        dd.requiredFeatureCount = compCount;
        dd.requiredFeatures = compCount ? compFeats : nullptr;
        // Dawn rounds timestamps before the engine can subtract them. Use the GPU's
        // timer precision for an explicitly requested native benchmark.
        constexpr const char* disabledToggle = "timestamp_quantization";
        WGPUDawnTogglesDescriptor benchToggles = WGPU_DAWN_TOGGLES_DESCRIPTOR_INIT;
        const bool preciseBench = benchWanted() && wgpuAdapterHasFeature(adapter_, WGPUFeatureName_TimestampQuery);
        if (preciseBench) {
            benchToggles.disabledToggleCount = 1;
            benchToggles.disabledToggles = &disabledToggle;
            dd.nextInChain = &benchToggles.chain;
        }
        WGPUDawnCacheDeviceDescriptor cache = WGPU_DAWN_CACHE_DEVICE_DESCRIPTOR_INIT;
        if (diskCache_.open(platform.cacheDir())) {
            cache.dawnLoadCacheDataCallbackInfo.userdata1 = &diskCache_;
            cache.dawnLoadCacheDataCallbackInfo.callback = [](size_t keySize, const u8* key,
                                                             size_t valueSize, u8* value, void* data, void*) -> size_t {
#ifdef __cpp_exceptions
                try { return static_cast<DawnDiskCache*>(data)->load(key, keySize, value, valueSize); }
                catch (...) { return 0; }
#else
                return static_cast<DawnDiskCache*>(data)->load(key, keySize, value, valueSize);
#endif
            };
            cache.dawnStoreCacheDataCallbackInfo.userdata1 = &diskCache_;
            cache.dawnStoreCacheDataCallbackInfo.callback = [](size_t keySize, const u8* key,
                                                              size_t valueSize, const u8* value, void* data, void*) {
#ifdef __cpp_exceptions
                try { static_cast<DawnDiskCache*>(data)->store(key, keySize, value, valueSize); }
                catch (...) { /* The compiled pipeline is still usable. */ }
#else
                static_cast<DawnDiskCache*>(data)->store(key, keySize, value, valueSize);
#endif
            };
            cache.chain.next = dd.nextInChain;
            dd.nextInChain = &cache.chain;
        }
        // Without this, a validation failure is silent: WebGPU does not throw, the
        // offending call is dropped, and all that reaches anyone is a black frame.
        dd.uncapturedErrorCallbackInfo.callback =
            [](WGPUDevice const*, WGPUErrorType type, WGPUStringView message, void*, void*) {
                const std::string text = svText(message);
                ESHOST_LOGE("WebGPU: %s", text.c_str());
                // An out-of-memory or internal error is the device telling us it is
                // finished; the backend decides which kinds end it.
                postDeviceMessage(false, static_cast<u32>(type), text);
            };
        // Device loss can only be subscribed to HERE — WebGPU takes the callback in
        // the descriptor that creates the device, and there is no way to attach one
        // afterwards. A device created without it loses itself in silence.
        dd.deviceLostCallbackInfo.mode = WGPUCallbackMode_AllowSpontaneous;
        dd.deviceLostCallbackInfo.callback =
            [](WGPUDevice const*, WGPUDeviceLostReason reason, WGPUStringView message, void*, void*) {
                const std::string text = svText(message);
                ESHOST_LOGE("WebGPU device lost (%d): %s", (int)reason, text.c_str());
                postDeviceMessage(true, static_cast<u32>(reason), text);
            };
        WGPURequestDeviceCallbackInfo dci = {};
        dci.mode = WGPUCallbackMode_WaitAnyOnly; dci.callback = onDevice; dci.userdata1 = &device_;
        WGPUFutureWaitInfo df = {wgpuAdapterRequestDevice(adapter_, &dd, dci), 0};
        wgpuInstanceWaitAny(instance_, 1, &df, UINT64_MAX);
        if (!device_) { ESHOST_LOGE("no device"); return false; }
        if (preciseBench) bootNote("bench: native GPU timestamps use unquantized timing");
        return true;
    }

    /** Record which GPU this is: the first question about a failure on someone else's phone, and one a log without it
     *  cannot answer. Dawn knows it as soon as the adapter exists. */
    void logAdapter() {
        WGPUAdapterInfo info = {};
        if (wgpuAdapterGetInfo(adapter_, &info) != WGPUStatus_Success) return;
        gpu_ = svText(info.device);
        bootNote("gpu: %s %s (%s) — %s", svText(info.vendor).c_str(), gpu_.c_str(),
                 svText(info.architecture).c_str(), svText(info.description).c_str());
        // The class, for the bench: a ceiling on what a frame spends drawing is one
        // number on a GPU and another on a rasterizer that draws on the CPU it times.
        benchNoteAdapter(info.adapterType == WGPUAdapterType_DiscreteGPU ? "discrete"
                         : info.adapterType == WGPUAdapterType_IntegratedGPU ? "integrated"
                         : info.adapterType == WGPUAdapterType_CPU ? "cpu" : "unknown");
        wgpuAdapterInfoFreeMembers(info);
    }

    WGPUBackendType backend_ = WGPUBackendType_Undefined;
    WGPUInstance instance_ = nullptr;
    WGPUAdapter adapter_ = nullptr;
    WGPUDevice device_ = nullptr;
    DawnDiskCache diskCache_;
    std::unique_ptr<WebGPUDevice> owned_;
    WebGPUDevice* gfx_ = nullptr;
    std::string gpu_;
};

}  // namespace

std::unique_ptr<RenderBackend> makeDawnBackend() { return std::make_unique<DawnBackend>(); }

}  // namespace eshost
