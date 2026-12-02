// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Headless acceptance through the same bindings used by the native game.
#include "esengine/bindings/BoundarySpan.hpp"
#include "esengine/bindings/RenderBinding.hpp"
#include "esengine/bindings/RendererBindings.hpp"
#include "esengine/ecs/Registry.hpp"
#include "esengine/ecs/components/Sprite.hpp"
#include "esengine/ecs/components/Transform.hpp"
#include "esengine/renderer/rhi/RenderTarget.hpp"
#include "esengine/renderer/webgpu/WebGPUDevice.hpp"
#include <webgpu/webgpu_cpp.h>
#include <array>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <future>

using namespace esengine;

static bool checkSamplerUnits(GfxDevice& gfx) {
    constexpr auto vertex = "@vertex fn main() -> @builtin(position) vec4f { return vec4f(0.0); }";
    constexpr auto empty = "@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }";
    constexpr auto texturedVertex = R"(
@group(1) @binding(32) var t16: texture_2d<f32>;
@vertex fn main() -> @builtin(position) vec4f { return textureLoad(t16, vec2i(0), 0); }
)";
    constexpr auto texturedFragment = R"(
@group(1) @binding(3) var t3: texture_2d<f32>;
@group(1) @binding(11) var s3: sampler;
@fragment fn main() -> @location(0) vec4f { return textureSample(t3, s3, vec2f(0.0)); }
)";
    const auto check = [&](const char* vs, const char* fs, u32 expected) {
        const auto program = gfx.createProgram({GfxShaderLanguage::WGSL, vs, fs}, nullptr, 0, nullptr, nullptr);
        if (program == ShaderHandle::Invalid) return false;
        gfx.useProgram(program);
        const u32 got = gfx.boundSamplerUnits();
        gfx.useProgram(ShaderHandle::Invalid);
        gfx.deleteProgram(program);
        if (got != expected) std::fprintf(stderr, "sampler mask 0x%x, expected 0x%x\n", got, expected);
        return got == expected;
    };
    return check(vertex, empty, 0) && check(texturedVertex, texturedFragment, (1u << 16) | (1u << 3));
}

static bool checkTextureGroupChanges(GfxDevice& gfx) {
    constexpr auto vertex = R"(
@vertex fn vs_main(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let vertices = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(vertices[i], 0.0, 1.0);
}
)";
    constexpr auto fragment = R"(
@group(0) @binding(1) var<uniform> tint: vec4f;
@group(1) @binding(0) var t0: texture_2d<f32>;
@group(1) @binding(8) var s0: sampler;
@fragment fn fs_main() -> @location(0) vec4f {
    return textureSample(t0, s0, vec2f(1.25, 0.5)) * tint;
}
)";
    constexpr auto otherFragment = R"(
@group(1) @binding(1) var t1: texture_2d<f32>;
@group(1) @binding(9) var s1: sampler;
@fragment fn fs_main() -> @location(0) vec4f {
    return textureSample(t1, s1, vec2f(0.5));
}
)";
    const auto program = gfx.createProgram({GfxShaderLanguage::WGSL, vertex, fragment}, nullptr, 0, nullptr, nullptr);
    const auto otherProgram = gfx.createProgram({GfxShaderLanguage::WGSL, vertex, otherFragment}, nullptr, 0, nullptr, nullptr);
    const auto layout = gfx.createVertexLayout({});
    if (program == ShaderHandle::Invalid || otherProgram == ShaderHandle::Invalid ||
        layout == VertexLayoutHandle::Invalid) return false;
    PipelineDesc desc{};
    desc.program = program;
    desc.vertexLayout = layout;
    const auto pipeline = gfx.createPipeline(desc);
    desc.blend = BlendMode::Additive;
    const auto compatible = gfx.createPipeline(desc);
    desc.program = otherProgram;
    const auto incompatible = gfx.createPipeline(desc);
    const u8 redGreen[] = {255, 0, 0, 255, 0, 255, 0, 255};
    const u8 blue[] = {0, 0, 255, 255};
    TextureDesc texture{};
    texture.width = 2;
    texture.height = 1;
    texture.minFilter = texture.magFilter = TextureFilter::Nearest;
    texture.wrapS = TextureWrap::Repeat;
    const auto striped = gfx.createTexture(texture, GfxContent::retained(), redGreen);
    texture.width = 1;
    const auto solid = gfx.createTexture(texture, GfxContent::retained(), blue);
    RenderTarget target;
    constexpr u32 width = 40;
    target.init(gfx, width, 8, false, false);
    constexpr u32 tintOffset = GFX_UNIFORM_OFFSET_ALIGNMENT;
    constexpr u32 tintBytes = 4 * sizeof(f32);
    std::array<f32, (tintOffset + tintBytes) / sizeof(f32)> tints{};
    tints.fill(1.0f);
    tints[tintOffset / sizeof(f32)] = 0.0f;
    const auto tintBuffer = gfx.createBuffer({GfxBufferUsage::Uniform, sizeof(tints)}, GfxContent::retained(), tints.data());
    if (pipeline == PipelineHandle::Invalid || compatible == PipelineHandle::Invalid || incompatible == PipelineHandle::Invalid
        || striped == TextureHandle::Invalid || solid == TextureHandle::Invalid
        || tintBuffer == BufferHandle::Invalid
        || target.getFramebuffer() == FramebufferHandle::Default) return false;

    gfx.beginRenderPass({.target = target.getFramebuffer(), .clearColor = true});
    gfx.setPipeline(pipeline);
    gfx.bindTexture(1, solid);
    const auto strip = [&](i32 n, TextureHandle handle) {
        gfx.setScissor(4 * n, 0, 4, 8);
        gfx.bindTexture(0, handle);
        gfx.drawArrays(0, 3);
    };
    gfx.setUniformBuffer(1, tintBuffer, 0, tintBytes);
    strip(0, striped);
    gfx.setPipeline(compatible);
    gfx.setUniformBuffer(1, tintBuffer, tintOffset, tintBytes);
    strip(1, striped);
    gfx.setPipeline(incompatible);
    strip(2, striped);
    gfx.setPipeline(pipeline);
    gfx.setUniformBuffer(1, tintBuffer, 0, tintBytes);
    strip(3, striped);
    strip(4, solid);
    strip(5, striped);
    gfx.setTextureParams(striped, TextureFilter::Nearest, TextureFilter::Nearest,
                         TextureWrap::ClampToEdge, TextureWrap::ClampToEdge);
    strip(6, striped);
    gfx.deleteTexture(striped);
    strip(7, striped); // The deleted handle resolves to the white fallback.
    const f32 cyan[] = {0, 1, 1, 1};
    gfx.resizeBuffer(tintBuffer, sizeof(cyan), cyan);
    strip(8, striped); // Same bound handle, new buffer storage.
    gfx.deleteBuffer(tintBuffer);
    strip(9, striped); // A deleted uniform must resolve to the zero block.
    gfx.endRenderPass();
    const auto read = gfx.requestReadback(target.getFramebuffer(), width, 8);
    gfx.endFrame();
    if (read == ReadbackHandle::Invalid) return false;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (gfx.pollReadback(read) == GfxReadbackStatus::Pending && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    std::array<u8, width * 8 * 4> pixels{};
    if (!gfx.takeReadback(read, pixels.data(), pixels.size())) return false;
    constexpr std::array expected{
        std::array<u8, 3>{255, 0, 0}, std::array<u8, 3>{0, 0, 0}, std::array<u8, 3>{0, 0, 255},
        std::array<u8, 3>{255, 0, 0}, std::array<u8, 3>{0, 0, 255}, std::array<u8, 3>{255, 0, 0},
        std::array<u8, 3>{0, 255, 0}, std::array<u8, 3>{255, 255, 255},
        std::array<u8, 3>{0, 255, 255}, std::array<u8, 3>{0, 0, 0},
    };
    for (usize i = 0; i < expected.size(); ++i) {
        const auto* pixel = pixels.data() + 4 * (4 * width + 4 * i + 2);
        if (std::equal(expected[i].begin(), expected[i].end(), pixel)) continue;
        std::fprintf(stderr, "texture group strip %zu has color %u,%u,%u\n", i, pixel[0], pixel[1], pixel[2]);
        return false;
    }
    gfx.deleteTexture(solid);
    gfx.invalidatePipelineCache();
    gfx.deleteVertexLayout(layout);
    gfx.deleteProgram(program);
    gfx.deleteProgram(otherProgram);
    return true;
}

static bool checkPassPipeline(GfxDevice& gfx) {
    constexpr auto vertex = R"(
@vertex fn vs_main(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let vertices = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(vertices[i], 0.0, 1.0);
}
)";
    constexpr auto fragment = "@fragment fn fs_main() -> @location(0) vec4f { return vec4f(1.0); }";
    const auto program = gfx.createProgram({GfxShaderLanguage::WGSL, vertex, fragment}, nullptr, 0, nullptr, nullptr);
    const auto layout = gfx.createVertexLayout({});
    if (program == ShaderHandle::Invalid || layout == VertexLayoutHandle::Invalid) return false;
    PipelineDesc desc{};
    desc.program = program;
    desc.vertexLayout = layout;
    const auto pipeline = gfx.createPipeline(desc);
    if (pipeline == PipelineHandle::Invalid) return false;

    RenderTarget color, depth;
    color.init(gfx, 16, 16, false, false);
    depth.init(gfx, 16, 16, true, false);
    std::array<ReadbackHandle, 2> reads{};
    const auto draw = [&](const RenderTarget& target, bool hasDepth, bool bindBeforePass) {
        if (bindBeforePass) gfx.setPipeline(pipeline);
        gfx.beginRenderPass({.target = target.getFramebuffer(), .clearColor = true, .clearDepth = hasDepth});
        if (!bindBeforePass) gfx.setPipeline(pipeline);
        gfx.drawArrays(0, 3);
        gfx.setPipeline(pipeline);
        gfx.drawArrays(0, 3);
        gfx.endRenderPass();
        return gfx.requestReadback(target.getFramebuffer(), 16, 16);
    };
    if (color.getFramebuffer() == FramebufferHandle::Default || depth.getDepthTexture() == TextureHandle::Invalid) return false;
    reads[0] = draw(color, false, false);
    reads[1] = draw(depth, true, true);
    gfx.endFrame();
    for (const auto read : reads) {
        if (read == ReadbackHandle::Invalid) return false;
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (gfx.pollReadback(read) == GfxReadbackStatus::Pending && std::chrono::steady_clock::now() < deadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        std::array<u8, 16 * 16 * 4> pixels{};
        if (!gfx.takeReadback(read, pixels.data(), pixels.size()) || pixels[4 * (8 * 16 + 8)] != 255) return false;
    }
    gfx.invalidatePipelineCache();
    gfx.deleteVertexLayout(layout);
    gfx.deleteProgram(program);
    return true;
}

static bool checkPassBuffers(GfxDevice& gfx) {
    constexpr auto vertex = R"(
struct Output {
    @builtin(position) position: vec4f,
    @location(0) color: vec3f,
}
@vertex fn vs_main(@location(0) xy: vec2f, @location(1) color: vec3f) -> Output {
    return Output(vec4f(xy, 0.0, 1.0), color);
}
)";
    constexpr auto fragment = "@fragment fn fs_main(@location(0) color: vec3f) -> @location(0) vec4f { return vec4f(color, 1.0); }";
    const auto program = gfx.createProgram({GfxShaderLanguage::WGSL, vertex, fragment}, nullptr, 0, nullptr, nullptr);
    VertexLayoutDesc layoutDesc{};
    layoutDesc.attributes[0] = {.location = 0, .components = 2};
    layoutDesc.attributes[1] = {.location = 1, .components = 3, .bufferSlot = 1};
    layoutDesc.attributeCount = 2;
    layoutDesc.strides[0] = 2 * sizeof(f32);
    layoutDesc.strides[1] = 3 * sizeof(f32);
    const auto layout = gfx.createVertexLayout(layoutDesc);
    if (program == ShaderHandle::Invalid || layout == VertexLayoutHandle::Invalid) return false;
    PipelineDesc desc{};
    desc.program = program;
    desc.vertexLayout = layout;
    const auto pipeline = gfx.createPipeline(desc);
    if (pipeline == PipelineHandle::Invalid) return false;

    const f32 positions[] = {-1, -1, 3, -1, -1, 3};
    const f32 redGreen[] = {1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0};
    const f32 blue[] = {0, 0, 1, 0, 0, 1, 0, 0, 1};
    const u32 indexData[] = {0x10000, 2, 0, 0, 1, 2};
    const u32 resizedIndices[] = {0, 1, 2, 0, 0, 0, 0};
    const auto positionsBuffer = gfx.createBuffer({GfxBufferUsage::Vertex, sizeof(positions)}, GfxContent::retained(), positions);
    const auto colorsBuffer = gfx.createBuffer({GfxBufferUsage::Vertex, sizeof(redGreen)}, GfxContent::retained(), redGreen);
    const auto indexBuffer = gfx.createBuffer({GfxBufferUsage::Index, sizeof(indexData)}, GfxContent::retained(), indexData);
    if (positionsBuffer == BufferHandle::Invalid || colorsBuffer == BufferHandle::Invalid ||
        indexBuffer == BufferHandle::Invalid) return false;

    RenderTarget target;
    target.init(gfx, 16, 16, false, false);
    if (target.getFramebuffer() == FramebufferHandle::Default) return false;
    const auto begin = [&](bool clear) {
        gfx.beginRenderPass({.target = target.getFramebuffer(), .clearColor = clear});
        gfx.setPipeline(pipeline);
        gfx.setVertexBuffer(0, positionsBuffer, 0);
        gfx.setIndexBuffer(indexBuffer);
    };
    begin(true);
    gfx.setScissor(-2, 0, 6, 16);
    gfx.setScissor(0, 0, 4, 16);
    gfx.setVertexBuffer(1, colorsBuffer, 0);
    gfx.drawElements(3, GfxDataType::UnsignedShort, 0);
    gfx.setScissor(4, 0, 4, 16);
    gfx.setVertexBuffer(1, colorsBuffer, sizeof(blue));
    gfx.drawElementsInstanced(3, GfxDataType::UnsignedInt, 3 * sizeof(u32), 2);
    gfx.setScissor(8, 0, 4, 16);
    gfx.setVertexBuffer(1, colorsBuffer, 0);
    gfx.resizeBuffer(colorsBuffer, sizeof(blue), blue);
    gfx.resizeBuffer(indexBuffer, sizeof(resizedIndices), resizedIndices);
    gfx.setVertexBuffer(1, colorsBuffer, 0);
    gfx.drawElements(3, GfxDataType::UnsignedInt, 0);
    gfx.endRenderPass();

    begin(false);
    // The same rectangle still has to be installed on a new encoder.
    gfx.setScissor(8, 0, 4, 16);
    gfx.setVertexBuffer(1, colorsBuffer, 0);
    gfx.drawElements(3, GfxDataType::UnsignedInt, 0);
    gfx.setScissor(12, 0, 4, 16);
    gfx.setVertexBuffer(1, colorsBuffer, 0);
    gfx.drawElements(3, GfxDataType::UnsignedInt, 0);
    gfx.endRenderPass();

    // A scoped clear restores the full target. Reusing its rectangle then
    // must scissor the blue draw again, preserving the other strips.
    gfx.beginRenderPass({
        .target = target.getFramebuffer(), .clearColor = true,
        .clearColorValue = {0, 0, 1, 1}, .clearX = 12, .clearW = 4, .clearH = 16,
    });
    gfx.setPipeline(pipeline);
    gfx.setVertexBuffer(0, positionsBuffer, 0);
    gfx.setVertexBuffer(1, colorsBuffer, 0);
    gfx.setIndexBuffer(indexBuffer);
    gfx.setScissor(12, 0, 4, 16);
    gfx.drawElements(3, GfxDataType::UnsignedInt, 0);
    gfx.endRenderPass();
    const auto read = gfx.requestReadback(target.getFramebuffer(), 16, 16);
    gfx.endFrame();
    if (read == ReadbackHandle::Invalid) return false;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (gfx.pollReadback(read) == GfxReadbackStatus::Pending && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    std::array<u8, 16 * 16 * 4> pixels{};
    if (!gfx.takeReadback(read, pixels.data(), pixels.size())) return false;
    const std::array<u32, 4> channels{0, 1, 2, 2};
    for (u32 strip = 0; strip < channels.size(); ++strip) {
        const auto* rgb = pixels.data() + 4 * (8 * 16 + 4 * strip + 2);
        for (u32 channel = 0; channel < 3; ++channel) {
            if (rgb[channel] == (channel == channels[strip] ? 255 : 0)) continue;
            std::fprintf(stderr, "pass buffer strip %u has color %u,%u,%u\n", strip, rgb[0], rgb[1], rgb[2]);
            return false;
        }
    }
    gfx.deleteBuffer(indexBuffer);
    gfx.deleteBuffer(colorsBuffer);
    gfx.deleteBuffer(positionsBuffer);
    gfx.invalidatePipelineCache();
    gfx.deleteVertexLayout(layout);
    gfx.deleteProgram(program);
    return true;
}

static bool draw(WGPUInstance instance, WGPUAdapter adapter, WGPUDevice device) {
    EstellaContext context;
    g_activeContext = &context;
    if (!startRenderThread(context)) return false;
    auto& thread = context.renderThread();
    const auto caller = std::this_thread::get_id();
    if (!thread.invoke([&] { return thread.isOwner() && std::this_thread::get_id() != caller; })) return false;
    if (!thread.invoke([&] { return context.init(makeUnique<WebGPUDevice>(device, instance, adapter)); })) return false;
    if (!thread.invoke([&] { return checkSamplerUnits(context.require<GfxDevice>()); })) return false;
    if (!thread.invoke([&] { return checkTextureGroupChanges(context.require<GfxDevice>()); })) return false;
    if (!thread.invoke([&] { return checkPassPipeline(context.require<GfxDevice>()); })) return false;
    if (!thread.invoke([&] { return checkPassBuffers(context.require<GfxDevice>()); })) return false;
    struct {
        glm::mat4 matrix{1};
        std::array<u8, 32 * 32 * 4> pixels{};
    } input;
    setBoundaryRegion(reinterpret_cast<uintptr_t>(&input), sizeof(input));
    ES_RENDER_BIND(renderer_init)(32, 32);
    const auto target = ES_RENDER_BIND(renderer_createTarget)(32, 32, 1);
    if (!target) return false;
    ecs::Registry world;
    for (unsigned i = 0; i < 5; ++i) {
        const auto entity = world.create();
        world.emplace<ecs::Transform>(entity);
        auto& sprite = world.emplace<ecs::Sprite>(entity);
        sprite.color = i % 2 ? glm::vec4(1,0,0,1) : glm::vec4(0,1,0,1);
        sprite.size = {1,1};
        input.matrix = glm::mat4(1);
        ES_RENDER_BIND(renderer_beginFrame)(i / 60.f);
        ES_RENDER_BIND(renderer_setViewport)(0, 0, 32, 32);
        ES_RENDER_BIND(renderer_begin)(reinterpret_cast<uintptr_t>(&input.matrix), target, 3, 0,0,1,1, 0,0,32,32);
        ES_RENDER_BIND(renderer_submitAll)(world, 0, 0, 32, 32);
        // Hold the owner until AFTER the scene entity and its input matrix are gone.
        std::promise<void> release;
        auto gate = release.get_future();
        thread.enqueue([&gate] { gate.wait(); });
        ES_RENDER_BIND(renderer_flush)();
        ES_RENDER_BIND(renderer_end)();
        const auto fence = renderThread_fence();
        const bool outstanding = !renderThread_complete(fence);
        world.destroy(entity);
        input.matrix = glm::mat4(0);
        release.set_value();
        thread.wait(static_cast<RenderThread::Fence>(fence));
        if (!outstanding || !renderThread_complete(fence)) return false;
        const u32 read = ES_RENDER_BIND(renderer_captureTarget)(target, 32, 32);
        ES_RENDER_BIND(renderer_endFrame)();
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (ES_RENDER_BIND(renderer_pollFrameCapture)(read) == 0 && std::chrono::steady_clock::now() < deadline)
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        if (!ES_RENDER_BIND(renderer_takeTargetCapture)(read, reinterpret_cast<uintptr_t>(input.pixels.data()), input.pixels.size())) return false;
        const u8* center = input.pixels.data() + 4 * (16 * 32 + 16);
        if (center[i % 2 ? 0 : 1] < 250 || center[2] > 4 || input.pixels[2] < 250) {
            std::fprintf(stderr, "frame %u center %u,%u,%u background %u,%u,%u\n", i,
                         center[0], center[1], center[2], input.pixels[0], input.pixels[1], input.pixels[2]);
            return false;
        }
    }
    ES_RENDER_BIND(renderer_releaseTarget)(target);
    renderThread_flush();
    context.shutdown();
    g_activeContext = nullptr;
    return !thread.enabled();
}

int main() {
    const WGPUInstanceFeatureName timed = WGPUInstanceFeatureName_TimedWaitAny;
    WGPUInstanceDescriptor desc{};
    desc.requiredFeatures = &timed;
    desc.requiredFeatureCount = 1;
    auto instance = wgpu::Instance::Acquire(wgpuCreateInstance(&desc));
    WGPUAdapter rawAdapter{};
    WGPURequestAdapterCallbackInfo adapterCallback{};
    adapterCallback.mode = WGPUCallbackMode_WaitAnyOnly;
    adapterCallback.userdata1 = &rawAdapter;
    adapterCallback.callback = [](WGPURequestAdapterStatus status, WGPUAdapter value, WGPUStringView, void* out, void*) {
        if (status == WGPURequestAdapterStatus_Success) *static_cast<WGPUAdapter*>(out) = value;
    };
    WGPUFutureWaitInfo a{wgpuInstanceRequestAdapter(instance.Get(), nullptr, adapterCallback), 0};
    wgpuInstanceWaitAny(instance.Get(), 1, &a, UINT64_MAX);
    if (!rawAdapter) return 1;
    auto adapter = wgpu::Adapter::Acquire(rawAdapter);
    WGPUDevice rawDevice{};
    WGPUDeviceDescriptor deviceDesc{};
    std::atomic_uint errors{0};
    deviceDesc.uncapturedErrorCallbackInfo.userdata1 = &errors;
    deviceDesc.uncapturedErrorCallbackInfo.callback = [](WGPUDevice const*, WGPUErrorType, WGPUStringView msg, void* n, void*) {
        ++*static_cast<std::atomic_uint*>(n);
        std::fprintf(stderr, "Dawn: %.*s\n", static_cast<int>(msg.length), msg.data);
    };
    WGPURequestDeviceCallbackInfo deviceCallback{};
    deviceCallback.mode = WGPUCallbackMode_WaitAnyOnly;
    deviceCallback.userdata1 = &rawDevice;
    deviceCallback.callback = [](WGPURequestDeviceStatus status, WGPUDevice value, WGPUStringView, void* out, void*) {
        if (status == WGPURequestDeviceStatus_Success) *static_cast<WGPUDevice*>(out) = value;
    };
    WGPUFutureWaitInfo d{wgpuAdapterRequestDevice(adapter.Get(), &deviceDesc, deviceCallback), 0};
    wgpuInstanceWaitAny(instance.Get(), 1, &d, UINT64_MAX);
    if (!rawDevice) return 1;
    auto device = wgpu::Device::Acquire(rawDevice);
    if (!draw(instance.Get(), adapter.Get(), device.Get()) || errors.load()) return 1;
    std::puts("Native render thread: five sprite readbacks after entity destruction, CPU fences and shutdown passed.");
}
