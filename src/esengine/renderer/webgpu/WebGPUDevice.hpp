// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    WebGPUDevice.hpp
 * @brief   WebGPU (Dawn / emdawnwebgpu) backend for GfxDevice (REARCH_WGSL Phase 2).
 * @details The live render path: a canvas surface (configureSurface) with a
 *          companion depth-stencil texture, per-pass command encoding
 *          (beginRenderPass applies the RenderPassDesc load-ops on color AND
 *          depth-stencil; endRenderPass submits), lazy WGPURenderPipeline builds
 *          from the retained PipelineDesc + layout + shader modules — one variant
 *          per pass depth-stencil shape, since WebGPU validates that coupling —
 *          EXPLICIT bind-group layouts built from each program's binding masks
 *          (group 0 = UBO slots, group 1 = texture/sampler pairs per the
 *          WebGPUMappings unit→binding convention, with dummy backfill for
 *          declared-but-unbound bindings — GL's tolerance for unused
 *          declarations, which the dual-language emitter's uniform injection
 *          relies on), indexed/instanced draw recording, and an internal
 *          clear-triangle family that emulates region-scoped clears and
 *          mid-pass stencil resets (the two clears WebGPU load-ops cannot spell).
 *          The class stays null-device safe: constructed without a WGPUDevice it
 *          degrades every entry point to a logged no-op, so handle bookkeeping
 *          and the language gate are testable without an adapter.
 *
 *          Compiled only under ES_ENABLE_WEBGPU; never part of the GL build.
 *
 * @author  ESEngine Team
 * @date    2026
 *
 * @copyright Copyright (c) 2026 ESEngine Team
 *            Licensed under the Apache License, Version 2.0.
 */
#pragma once

#include "../rhi/GfxDevice.hpp"

#include <webgpu/webgpu.h>

#include <array>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace esengine {

class MetalComputeQueue;

class WebGPUDevice final : public GfxDevice {
public:
    u64 estimatedGpuBytes() const override;
    f32 surfaceWaitMs() const override { return surface_wait_ms_; }
    /** @brief Depth-stencil attachment shape of a pass — one WGPURenderPipeline
     *         per shape, since WebGPU validates a pipeline's depthStencil state
     *         against the pass it draws into (GL has no such coupling). */
    enum DsVariant : u32 { kDsNone = 0, kDsDepthOnly = 1, kDsDepthStencil = 2, kDsVariantCount = 3 };

    /** @brief Color attachment format of a pass — like DsVariant, WebGPU
     *         validates the pipeline's color target format against the pass, and
     *         BGRA is a DIFFERENT format from RGBA to that check even though both
     *         are 8-bit unorm: a surface is usually the former, a render target
     *         the latter, so they cannot share a slot. */
    enum ColorVariant : u32 {
        kColorRgba8 = 0, kColorBgra8 = 1, kColorSrgb8 = 2, kColorRgba16f = 3, kColorRgba32f = 4, kColorRg16f = 5,
        kColorVariantCount = 6,
    };

    /** @brief Sample count of a pass — a third thing WebGPU validates a pipeline
     *         against, and the reason a multisampled scene needs its own variant
     *         of every pipeline that draws into it. One or {@link kMsaaSamples}. */
    enum SampleVariant : u32 { kSingleSample = 0, kMultiSample = 1, kSampleVariantCount = 2 };

    /** @brief The multisampled count this backend offers. WebGPU guarantees 1 and
     *         4 for every renderable format; nothing else is portable. */
    static constexpr u32 kMsaaSamples = 4;

    /** @brief Which variant slot a pass's colour format uses. Beside the enum
     *         because the two are one decision: a format that shares a slot with
     *         another is a pipeline handed to a pass that rejects it. */
    static u32 colorVariantOf(WGPUTextureFormat format);

    /** @brief @p device may be null for bookkeeping-only use (tests, bring-up).
     *  @param instance  The host's WGPUInstance to share. Web/emscripten passes
     *         null and the device creates its own (the emscripten singleton). A
     *         native shell that already built the instance to acquire the
     *         adapter/device passes it here so the surface is created on the SAME
     *         instance — native Dawn ties a surface to its creating instance. */
    /** @param adapter Native hosts pass theirs so the swapchain can ask the surface
     *                 which formats it supports; omitting it assumes RGBA8. */
    explicit WebGPUDevice(WGPUDevice device = nullptr, WGPUInstance instance = nullptr,
                          WGPUAdapter adapter = nullptr);
    ~WebGPUDevice() override;

    ClipDepthRange clipDepthRange() const override { return ClipDepthRange::ZeroToOne; }

    void init() override;
    void shutdown() override;

    // Device loss reaches this class from OUTSIDE it: WebGPU accepts a
    // device-lost callback only in the descriptor that creates the device, and
    // both hosts create theirs before handing it over. Hence these entry points.

    /** @brief Maps a WGPUDeviceLostReason to the backend-neutral reason. */
    static GfxDeviceLostReason reasonFromWgpu(u32 wgpuReason);

    /** @brief Routes the device's uncaptured-error callback; only fatal kinds become losses. */
    void reportUncapturedError(u32 wgpuErrorType, const char* message);
    /// Validation errors said so far (reportUncapturedError says the first few).
    u32 validation_errors_logged_ = 0;

    bool pollDeviceLost() override;

    /// The web host transfers the reference it imported from JavaScript.
    void ownDeviceReference() { owns_device_ = true; }
    /** @brief Hands a replacement in for the next recovery attempt to take up. */
    bool provideReplacementDevice(void* nativeDevice) override {
        if (!nativeDevice) return false;
        if (owns_device_ && pending_device_) wgpuDeviceRelease(pending_device_);
        pending_device_ = static_cast<WGPUDevice>(nativeDevice);
        return true;
    }

    void setViewport(i32 x, i32 y, u32 w, u32 h) override;
    void clearStencil(i32 value) override;

    void setScissorTest(bool enabled) override;
    void setScissor(i32 x, i32 y, i32 w, i32 h) override;

    void setVertexBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes) override;
    void setIndexBuffer(BufferHandle buffer) override;

    void bindTexture(u32 slot, TextureHandle texture) override;
    bool supportsCompressedFormat(GfxCompressedFormat format) override;
    // Float-target rendering is a WebGPU core capability.
    bool supportsFloatTargets() override { return true; }
    /** The surface record's target carries no blend state of its own (see createPipeline). */
    bool supportsUnblendedSurfaceTarget() const override { return true; }
    u32 maxSamples() override;
    bool supportsProgrammableSampleMask() const override { return true; }
    bool supportsColorSampleCopy() const override { return true; }
    bool copyColorSamples(FramebufferHandle source, FramebufferHandle destination) override;
    /** Colour resolves in the pass; depth is resolved by a pass of our own
     *  ({@link resolveDepthAttachment}), since WebGPU's depth attachment has no
     *  resolve target. Either way nothing above the RHI knows. */
    bool resolvesDepth() const override { return true; }
    /**
     * @brief How many samples a SURFACE pass draws with — a frame with no post
     *        chain draws straight to the backbuffer.
     * @details A WebGL canvas is created antialiased; a WebGPU surface texture
     *          never is, so the backbuffer gets a multisampled companion that
     *          resolves into it. The change lands on the next frame.
     */
    void setSurfaceSamples(u32 samples) override {
        surface_samples_ = samples > 1 ? kMsaaSamples : 1;
    }

    /// WebGPU is the backend with a compute stage; a device-less instance (bookkeeping only) has none to offer.
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
    bool supportsAsyncCompute() const override;
#endif
    bool supportsCompute() const override { return device_ != nullptr; }
    bool readsBackWithoutWaiting() const override { return true; }
    ReadbackHandle requestBufferReadback(BufferHandle buffer, u32 offsetBytes, u32 sizeBytes) override;
    ReadbackHandle requestTextureReadback(TextureHandle texture) override;

    bool supportsShaderLanguage(GfxShaderLanguage language) const override {
        return language == GfxShaderLanguage::WGSL;
    }

    /// WebGPU stores a texture from the top down.

    void setStencilReference(i32 reference) override;

    void drawElements(u32 indexCount, GfxDataType indexType, u32 indexByteOffset) override;
    void drawArrays(u32 firstVertex, u32 vertexCount) override;
    void drawElementsInstanced(u32 indexCount, GfxDataType indexType, u32 indexByteOffset,
                               u32 instanceCount) override;

    void beginRenderPass(const RenderPassDesc& desc) override;
    void endRenderPass() override;
    void resizeBackbuffer(u32 width, u32 height) override;

    ReadbackHandle requestReadback(FramebufferHandle target, u32 w, u32 h) override;
    GfxReadbackStatus pollReadback(ReadbackHandle handle) override;
    bool takeReadback(ReadbackHandle handle, void* dest, usize destSize) override;
    void discardReadback(ReadbackHandle handle) override;

    void beginTimerQuery(u32 query) override;
    void endTimerQuery() override;
    bool timerDisjoint() override;
    bool getTimerQueryNs(u32 query, u64* outNs) override;

    void setWireframe(bool enabled) override;
    u32 getError() override;
    std::string getString(GfxStringName name) override;
    i32 getInt(GfxIntParam param) override;

protected:
    void captureDeviceIdentity() override;
    bool recreateDevice() override;

    bool backendCreateBuffer(u32 id, const BufferDesc& desc, const void* data) override;
    void backendDeleteBuffer(u32 id) override;
    void backendUpdateBuffer(u32 id, u32 offsetBytes, const void* data, u32 sizeBytes) override;
    void backendResizeBuffer(u32 id, const BufferDesc& desc, const void* data) override;
    void backendSetUniformBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes, u32 sizeBytes) override;

    bool backendCreateTexture(u32 id, const TextureDesc& desc, const void* pixels) override;
    bool backendCreateCompressedTexture(u32 id, const TextureDesc& desc, GfxCompressedFormat format,
                                        const void* data, u32 byteLength, u32 mipLevels) override;
    /** A foreign surface (canvas, video frame) arrives as a WGPUTexture, never an integer. */
    bool backendAdoptTexture(u32, u32, TextureDesc&) override { return false; }
    void backendDeleteTexture(u32 id) override;
    void backendMoveTexture(u32 into, u32 from) override;
    bool backendUpdateTexture(u32 id, i32 x, i32 y, u32 width, u32 height,
                              const void* pixels, bool flipY) override;
    void backendSetTextureParams(u32 id, const TextureDesc& desc) override;
    void backendGenerateMipmaps(u32 id, const void*, bool) override;

    bool backendCreateCompute(u32 id, const GfxComputeSource& source, std::string* outLog) override;
    void backendDeleteCompute(u32 id) override;
    bool backendDispatchCompute(u32 id, const GfxComputeBinding* bindings, u32 bindingCount,
                                u32 groupsX, u32 groupsY, u32 groupsZ) override;

    bool backendCreateProgram(u32 id, const GfxShaderSource& source,
                              const GfxAttribBinding* bindings, u32 bindingCount,
                              std::string* outLog, GfxShaderStage* outFailedStage) override;
    void backendDeleteProgram(u32 id) override;
    // Programs bind through pipelines, uniforms through UBO bindings and blocks by
    // @group/@binding: the GL-shaped program state has nothing to reach here.
    void backendUseProgram(u32) override {}
    i32 backendUniformLocation(u32, const char*) override { return -1; }
    i32 backendAttribLocation(u32, const char*) override { return -1; }
    void backendSetUniform(i32, const GfxUniformValue&) override {}
    std::vector<GfxUniformInfo> backendActiveUniforms(u32) override { return {}; }
    std::optional<u32> backendSamplerUnits(u32 program) override;
    u32 backendUniformBlockIndex(u32, const char*) override { return GFX_INVALID_UNIFORM_BLOCK; }
    void backendUniformBlockBinding(u32, u32, u32) override {}

    bool backendAcceptsVertexLayout(const VertexLayoutDesc& desc) override;
    void backendDeleteVertexLayout(u32) override {}
    void backendSetPipeline(u32 id, const PipelineDesc& desc) override;
    void backendInvalidatePipelineCache() override;

    bool backendCreateFramebuffer(u32 id, const FramebufferDesc& desc) override;
    void backendDeleteFramebuffer(u32) override {}

    bool backendCreateTimerQuery(u32 id) override;
    u32 backendReadbackCount() const override { return static_cast<u32>(readbacks_.size()); }

public:
    // -------------------------------------------------------------------------
    // Bring-up introspection (tests / slice-2 plumbing)
    // -------------------------------------------------------------------------

    bool hasDevice() const { return device_ != nullptr; }

    /**
     * @brief Binds a canvas as the default render target (bring-up entry, not part
     *        of the GfxDevice interface). @p selector is a CSS selector the
     *        emscripten surface source resolves, e.g. "#canvas". The web build's
     *        surface source; a native Dawn build reaches the surface through the
     *        {@link NativeSurface} overload instead.
     */
#if defined(__EMSCRIPTEN__)
    bool configureSurface(const char* selector, u32 width, u32 height);
#endif

    /** The kind of native window a non-emscripten host draws into. */
    /** Linux is TWO kinds because a Linux desktop is two display servers, and
     *  which one a machine is running is not a build-time fact. */
    enum class NativeWindowKind { MetalLayer, AndroidWindow, Win32Hwnd, WaylandSurface, XlibWindow };

    /** A `CAMetalLayer*` / `ANativeWindow*` / `HWND` / `wl_surface*` for a
     *  native-C++ build; compiled out of the wasm build, where the host injects an
     *  already-built surface instead. */
    struct NativeSurface {
        NativeWindowKind kind;
        /** The window: an `HWND`, a `wl_surface*` — or, for Xlib, the `Window`
         *  XID, which is an integer and travels here as one. */
        void* handle;
        /** What the window belongs to, which the descriptor asks for beside it:
         *  the `HINSTANCE` on Win32, the `wl_display*` on Wayland, the `Display*`
         *  on Xlib. */
        void* instance = nullptr;
    };

#if !defined(__EMSCRIPTEN__)
    /** @brief Binds a native window as the render target; shares configureSwapchain
     *         with the web path. Native Dawn build only. */
    bool configureSurface(const NativeSurface& window, u32 width, u32 height);

    /** @brief Flips the swapchain to the display. The web path relies on the
     *         browser presenting the canvas after the frame callback; a native
     *         host must present the surface explicitly, once per frame after
     *         endRenderPass. No-op until a surface is configured. */
    void present() override;
    f32 presentWorkMs() const override { return present_work_ms_; }

#endif

    /**
     * @brief Whether bytes read back from the DEFAULT framebuffer are BGRA rather
     *        than RGBA.
     *
     * The format is the surface's choice (BGRA8 on Metal, RGBA8 on Vulkan), so
     * anyone writing an image has to ask rather than assume.
     */
    bool surfaceBytesAreBGRA() const;

    bool frameCaptureIsBGRA() const override { return surfaceBytesAreBGRA(); }

    /**
     * @brief The surface format the host says its canvas prefers.
     *
     * Only the page can answer it (`navigator.gpu.getPreferredCanvasFormat()`),
     * and configuring anything else costs a full-frame copy per present. Must be
     * set BEFORE the surface is configured.
     */
    void setPreferredSurfaceBGRA(bool bgra) { prefer_surface_bgra_ = bgra; }

    /**
     * @brief Configure the swapchain with CopySrc, so {@link captureNextFrame}
     *        can read it. Must be set BEFORE the surface is configured.
     *
     * Off by default: a surface is entitled not to support the usage, and every
     * shipped frame would pay for a check nobody asked for.
     */
    void setSurfaceReadback(bool enabled) { surface_readback_ = enabled; }
    /// Worker passes can span browser tasks. Acquire their expiring canvas texture at present.
    void setLateSurfaceAcquire(bool enabled) { late_surface_acquire_ = enabled; }

    /**
     * @brief Present as fast as the surface allows instead of waiting for the
     *        display. Set BEFORE the surface is configured; off by default.
     *
     * For MEASUREMENT only: under Fifo every frame reads as the refresh interval
     * or a multiple of one, and a cost quantised to the panel is not a cost.
     * Best effort — Mailbox, then Immediate, then Fifo.
     */
    void setPresentUncapped(bool enabled) { present_uncapped_ = enabled; }

    /**
     * @brief Copy the next completed frame's swapchain image into a readback.
     *
     * Books the copy; endFrame performs it, because the renderer gives the
     * swapchain image back there and every caller outside runs too late. This is
     * the whole reason the seam is virtual: a GL default framebuffer can be read
     * on demand, and this one cannot.
     *
     * Invalid without {@link setSurfaceReadback}, or with a capture in flight.
     */
    ReadbackHandle captureNextFrame(u32 w, u32 h) override;

    void endFrame() override;
    bool framePending() override;

private:
    static constexpr u32 kMaxComputeBindings = 16;
    static constexpr u32 kMaxWorkgroupsPerDimension = 65535;
    bool backendComputeScopeAvailable() const override { return !inPass(); }
#ifdef ES_ENABLE_METAL_ASYNC_COMPUTE
    friend class MetalComputeQueue;
    std::unique_ptr<MetalComputeQueue> metal_compute_;
    bool metal_compute_attempted_ = false;
    void backendSetAsyncComputeEnabled(bool enabled) override;
    bool backendDispatchAsyncCompute(AsyncComputePriority, u32, const GfxComputeBinding*, u32, u32, u32, u32) override;
    void backendWaitAsyncCompute() override;
#endif
    /** Match the backbuffer's depth-stencil companion to @p width x @p height. */
    bool ensureSurfaceDepth(u32 width, u32 height);

    /**
     * @brief Takes up a replacement device: every object of the old one is released
     *        and the surface is re-made, leaving the registry to rebuild the rest.
     */
    bool adoptDevice(WGPUDevice device);

    /** A GL-style rect's y (origin bottom-left) in this pass' coordinates
     *  (origin top-left). See the definition. */

    struct BufferRec {
        WGPUBuffer buffer = nullptr;
        u32 size = 0;
        GfxBufferUsage usage = GfxBufferUsage::Vertex;
    };
    struct TextureRec {
        WGPUTexture texture = nullptr;
        WGPUTextureView view = nullptr;  ///< Default full view, created with the texture.
        /// The view a SAMPLE binds. Depth-stencil textures cannot be sampled
        /// through an all-aspects view, so theirs is depth-only; for every other
        /// format this is `view` and is not released twice.
        WGPUTextureView sampleView = nullptr;
        u32 width = 0;
        u32 height = 0;
        WGPUTextureFormat format = WGPUTextureFormat_RGBA8Unorm;
        /// The RHI format the texture was created with — the layout an upload reads
        /// the caller's pixels in. WebGPU has no 3-channel format, so RGB8 sources
        /// land in an RGBA8 texture and `format` alone cannot size the source rows.
        GfxPixelFormat srcFormat = GfxPixelFormat::RGBA8;
        u8 samplerKey = 0;  ///< Packed filter/wrap params (sampler cache key).
        /// 1, or kMsaaSamples for an attachment drawn into and resolved out of.
        u32 samples = 1;
        /// 1, or the whole chain for a texture that declared mipmaps. `view` is
        /// then level 0 alone (an attachment is one level) and `sampleView` all.
        u32 mipLevels = 1;
        /// Created with StorageBinding: a compute shader may write it.
        bool storage = false;
        u32 layers = 1;
        /// A 2D array, with one view of every layer and mip level.
        bool array = false;
        /// An array's layers, one 2D view each: what a pass that draws into one layer attaches (FramebufferDesc::color0Layer).
        std::vector<WGPUTextureView> layerViews;
        /// A 3D texture `layers` deep: `view` and `sampleView` are its one 3D view.
        bool volume = false;
    };
    struct ProgramRec {
        WGPUShaderModule vertex = nullptr;
        WGPUShaderModule fragment = nullptr;
        /** @brief `@group(0/1) @binding(i)` masks scanned from the WGSL (both
         *         stages). They drive the program's EXPLICIT bind-group and
         *         pipeline layouts: group 0 = which UBO slots the program
         *         declares, group 1 = which texture/sampler bindings. Declared
         *         bindings with no bound resource are backfilled with dummies,
         *         so an unused declaration is as legal as in GLSL. */
        u32 group0Mask = 0;
        u64 group1Mask = 0;
        u32 sampledUnits = 0;
        /// Each binding is visible only to stages that declare it. Texture limits apply per stage.
        u64 group1VertexMask = 0;
        u64 group1FragmentMask = 0;
        /// Which of group1Mask's bindings are `texture_depth_2d`.
        u64 group1DepthMask = 0;
        /// Which of group1Mask's bindings are `texture_2d_array`.
        u64 group1ArrayMask = 0;
        /// Which of group1Mask's bindings are `texture_3d`.
        u64 group1VolumeMask = 0;
        /// Borrowed from this device's layout caches for the lifetime of the program.
        WGPUBindGroupLayout uniformLayout = nullptr;
        WGPUBindGroupLayout textureLayout = nullptr;
        WGPUPipelineLayout pipelineLayout = nullptr;
    };
    /// What a pass's second colour attachment means to the pipeline drawn into it: there is none, the
    /// pipeline writes it, or the pipeline leaves it alone (its target is declared with an empty write mask).
    enum GBufferVariant : u32 { kGBufferNone = 0, kGBufferWrites = 1, kGBufferSkips = 2, kGBufferWritesAlbedo = 3, kGBufferVariantCount = 4 };
    struct PipelineRec {
        WGPUBindGroupLayout uniformLayout = nullptr;
        WGPUBindGroupLayout textureLayout = nullptr;
        /// Lazily built per pass shape:
        /// [((ds * kColorVariantCount + color) * kSampleVariantCount + samples) * kGBufferVariantCount + gbuffer].
        WGPURenderPipeline variants[static_cast<u32>(kDsVariantCount) * static_cast<u32>(kColorVariantCount)
                                    * static_cast<u32>(kSampleVariantCount)
                                    * static_cast<u32>(kGBufferVariantCount)] = {};
    };
    struct ComputeRec {
        WGPUShaderModule module = nullptr;
        std::string entry;
        /// One pipeline per bind-group layout the program has been dispatched with.
        std::unordered_map<std::string, WGPUComputePipeline> pipelines;
    };
    struct ReadbackRec {
        WGPUBuffer buffer = nullptr;  ///< CopyDst|MapRead staging buffer.
        u32 width = 0;
        u32 height = 0;
        u32 paddedBytesPerRow = 0;  ///< Row stride in the buffer (256-aligned).
        GfxReadbackStatus status = GfxReadbackStatus::Pending;
        /// A compute readback: tight rows in the source's own bytes, top-down, never flipped to GL's order.
        bool raw = false;
        u32 bytesPerTexel = 4;
        u32 tightBytes = 0;  ///< What takeReadback hands back for a raw readback.
    };

    /** @brief Logs a not-yet-implemented path once per entry point. */
    void stubOnce(const char* what);

    /** @brief (Re)configures the surface swapchain + companion depth-stencil
     *         at @p width x @p height (configureSurface's second half; also the
     *         resizeBackbuffer implementation). */
    bool configureSwapchain(u32 width, u32 height);

    /** @brief Builds (once) and returns the WGPURenderPipeline for a handle,
     *         in the variant matching the current pass's depth-stencil shape. */
    WGPURenderPipeline ensurePipeline(const PipelineDesc& desc, PipelineRec& built);
    bool bindPassPipeline();

    WGPUBuffer makeBuffer(GfxBufferUsage usage, u32 size, const void* data);
    /** @brief A texture and its views; false with @p out untouched when creation fails. */
    bool makeTexture(const TextureDesc& desc, const void* pixels, TextureRec& out);
    /** @brief Writes a rectangle of one layer (layer 0 of a plain 2D texture). */
    bool writeTexture(const TextureRec& rec, i32 x, i32 y, u32 width, u32 height,
                      const void* pixels, bool flipY, u32 layer = 0);
    /** @brief Releases a texture's views and storage, dropping bind groups that name them. */
    void releaseTexture(TextureRec& rec);
    /** @brief Returns the cached explicit bind-group layout for a binding mask.
     *         Group 0 entries are uniform buffers at their slot; group 1 entries
     *         are texture_2d/sampler pairs per the WebGPUMappings unit→binding
     *         convention (engine units 0..7 at 0..7/8..15, material units 8..15
     *         at 16..23/24..31). */
    WGPUBindGroupLayout groupLayoutFor(u32 group, u64 mask, u64 depthMask = 0,
                                       u64 vertexMask = 0, u64 arrayMask = 0, u64 volumeMask = 0, u64 fragmentMask = 0);
    /** @brief Returns the cached explicit pipeline layout for a program's masks.
     *         A program with group-1 bindings but an empty group 0 still gets a
     *         (zero-entry) group-0 layout, so group indices stay positional. */
    WGPUPipelineLayout pipelineLayoutFor(ProgramRec& program);
    /** @brief Lazily creates the dummy backfill resources: a zeroed uniform
     *         buffer and a 1x1 white texture, standing in for declared-but-
     *         unbound bindings (GL reads an unbound block/unit without
     *         validation errors; here it reads zeros/white). */
    void ensureDummies();
    /** @brief (Re)creates the bind groups against the program's explicit
     *         layouts: group 0 = UBO slots, group 1 = texture units mapped
     *         through the unit→binding convention, sampler i carrying texture
     *         i's filter/wrap params (GL's combined texture+sampler state
     *         de-combined). Every declared binding gets an entry — bound
     *         resource or dummy — so the groups always match the layouts. */
    void flushBindGroup();
    /** @brief Returns the cached sampler for packed filter/wrap params. */
    WGPUSampler samplerFor(u8 key);
    /** @brief Builds (once) an internal clear pipeline: fullscreen triangle at
     *         z=1, color from the internal UBO. Keyed on which attachments it
     *         writes (color/depth/stencil masks) plus the pass DS shape. */
    WGPURenderPipeline ensureClearPipeline(bool color, bool depth, bool stencil);
    /** @brief Draws the internal clear triangle mid-pass. Restores scissor (when
     *         @p region is given), the user's stencil reference, and forces
     *         pipeline + bind groups to re-establish on the next user draw. */
    void beginRenderPassImpl(const RenderPassDesc& desc, bool firstColorOnly);
    bool copyFramebufferColor(FramebufferHandle source, TextureHandle dst) override;
    WGPURenderPipeline ensureFlipPipeline(WGPUTextureFormat format, bool flip = true, u32 samples = 1);
    bool surfaceAllowsCopy() const;
    void drawInternalClear(bool color, bool depth, bool stencil,
                           const f32 rgba[4], i32 stencilValue, const RenderPassDesc* region);
    /** @brief True while inside beginRenderPass/endRenderPass. */
    bool inPass() const { return pass_ != nullptr; }

    WGPUDevice device_ = nullptr;
    bool owns_device_ = false;
    WGPUQueue queue_ = nullptr;
    WGPUDevice pending_device_ = nullptr;  ///< Replacement a host handed over, not yet adopted.
    WGPUInstance instance_ = nullptr;
    WGPUAdapter adapter_ = nullptr;  ///< Native only, host-owned: surface capability queries.
    bool owns_instance_ = true;  ///< False when a native host injected its instance (don't release it).

    // Surface (the Default framebuffer target). The companion depth-stencil
    // texture mirrors the WebGL canvas's depth+stencil planes — engine stencil
    // masks and depth-tested draws target the backbuffer and expect them.
    WGPUSurface surface_ = nullptr;
    WGPUTextureFormat surface_format_ = WGPUTextureFormat_RGBA8Unorm;
    /** Whether the host's canvas prefers BGRA8 (see setPreferredSurfaceBGRA). */
    bool prefer_surface_bgra_ = false;
    /** Whether the surface was configured with CopySrc — see setSurfaceReadback. */
    bool surface_readback_ = false;
    bool surface_reconfigure_ = false;
#ifndef __EMSCRIPTEN__
    // The SDK can end its frame before the host presents the acquired image.
    bool surface_pending_present_ = false;
#endif
    WGPUTexture surface_copy_ = nullptr;
    WGPUTextureView surface_copy_view_ = nullptr;
    WGPUTextureFormat surface_copy_format_ = WGPUTextureFormat_Undefined;
    u32 surface_copy_width_ = 0;
    u32 surface_copy_height_ = 0;
    /** Whether the surface should present unthrottled — see setPresentUncapped. */
    bool present_uncapped_ = false;
    /** CPU time the last native present ran on this thread (GfxDevice::presentWorkMs). */
    f32 present_work_ms_ = 0.0f;
    /** The fastest mode this surface advertises, for setPresentUncapped. */
    WGPUPresentMode pickUncappedPresentMode() const;
    /** The pass being recorded draws to the surface, so a capture rides its encoder. */
    bool pass_is_surface_ = false;
    /** A booked capture was already copied by a pass; endFrame only maps it. */
    bool capture_copied_ = false;
    /** A capture booked by captureNextFrame, served by endFrame. 0 = none. */
    u32 capture_id_ = 0;
    u32 surface_width_ = 0;
    f32 surface_wait_ms_ = 0.0f;   // since the last present
    u32 surface_height_ = 0;
    /** The canvas the surface was made for, so a replacement device can re-make it. */
    std::string surface_selector_;
    WGPUTexture surface_depth_texture_ = nullptr;
    WGPUTextureView surface_depth_view_ = nullptr;

    // In-flight readbacks: staging buffers whose mapAsync callback flips status.
    std::unordered_map<u32, ReadbackRec> readbacks_;
    u32 next_readback_id_ = 1;

    // Driver callbacks may run on any thread, including after device replacement.
    // They own only this generation's mailbox; the render owner consumes the results.
    enum class CompletionKind { Frame, Readback, PassTime, GpuTime };
    struct Completion { CompletionKind kind; u64 id; WGPUMapAsyncStatus status{}; };
    struct Mailbox { std::mutex mutex; std::vector<Completion> ready; };
    struct Ticket { std::shared_ptr<Mailbox> mailbox; Completion result; };
    std::shared_ptr<Mailbox> mailbox_ = std::make_shared<Mailbox>();
    static void publishCompletion(void* ticket, WGPUMapAsyncStatus status = {});
    WGPUBufferMapCallbackInfo mapCallback(CompletionKind kind, u32 id);
    void drainCompletions();
    void onReadbackMapped(WGPUMapAsyncStatus status, u32 id);
    /** @brief Erases + releases a readback record (aborts a still-pending map). */
    void releaseReadback(u32 id);

    /** Frees everything the device owns, keeping the instance and surface shape. */
    void releaseDeviceObjects();
    /** A staging buffer + record with no copy submitted yet; 0 on failure. */
    u32 allocReadback(u32 w, u32 h);
    /// The same for a compute readback: @p bytes of a buffer, or a w x h texture of @p bytesPerTexel.
    u32 allocRawReadback(u32 w, u32 h, u32 bytesPerTexel, u32 tightBytes);
    void submitReadbackCopy(u32 id, WGPUTexture source);
    void encodeReadbackCopy(WGPUCommandEncoder encoder, u32 id, WGPUTexture source);
    void mapReadback(u32 id);

    // Internal clear family (region-scoped clears + mid-pass clearStencil).
    // Explicit layout so ONE bind group serves every write-mask variant.
    std::unordered_map<u32, WGPURenderPipeline> clear_pipelines_;
    std::unordered_map<u32, WGPURenderPipeline> flip_pipelines_;
    WGPUBindGroupLayout flip_bgl_ = nullptr;
    WGPUPipelineLayout flip_layout_ = nullptr;
    WGPUBindGroupLayout clear_bgl_ = nullptr;
    WGPUPipelineLayout clear_layout_ = nullptr;
    WGPUBindGroup clear_bind_group_ = nullptr;
    WGPUBuffer clear_color_buffer_ = nullptr;

    // Per-pass state.
    u32 pass_width_ = 0;   ///< Current pass target size (scissor-off rectangle).
    u32 pass_height_ = 0;
    WGPUTextureFormat pass_ds_format_ = WGPUTextureFormat_Undefined;
    WGPUTextureFormat pass_color_format_ = WGPUTextureFormat_RGBA8Unorm;
    /// Samples of the pass's colour attachment — what its pipelines must declare.
    u32 pass_samples_ = 1;
    /// The pass draws into a second colour attachment (always RGBA8) beside the first.
    bool pass_gbuffer_ = false;
    /// The pass also carries the third attachment, the surface's diffuse colour (FramebufferDesc::color2).
    bool pass_albedo_ = false;
    /// The multisampled depth attachment of the pass being ended, and the
    /// single-sample texture it owes its contents to. Both 0 unless resolving.
    u32 pass_depth_msaa_ = 0;
    u32 pass_depth_resolve_ = 0;
    /// Samples the backbuffer is drawn with (see setSurfaceSamples).
    u32 surface_samples_ = 1;
    /// The multisampled companion the backbuffer resolves out of, and the depth
    /// beside it. Rebuilt whenever the surface size or sample count changes.
    WGPUTexture surface_msaa_texture_ = nullptr;
    WGPUTextureView surface_msaa_view_ = nullptr;
    u32 surface_msaa_width_ = 0;
    u32 surface_msaa_height_ = 0;
    u32 surface_msaa_samples_ = 0;
    /// Samples the backbuffer's depth companion was built with.
    u32 surface_depth_samples_ = 1;
    bool ensureSurfaceMsaa(u32 width, u32 height);
    /// What a pass on the backbuffer draws into: a texture of the surface's size and format whose rows are bottom-up, as
    /// every other target's are here. The swapchain texture shows row 0 at the top, so the frame reaches it turned over,
    /// once, at its end (presentSurfaceProxy); a capture or a copy of the backbuffer reads this, never the swapchain.
    WGPUTexture surface_proxy_ = nullptr;
    WGPUTextureView surface_proxy_view_ = nullptr;
    WGPUTextureFormat surface_proxy_format_ = WGPUTextureFormat_Undefined;
    u32 surface_proxy_width_ = 0;
    u32 surface_proxy_height_ = 0;
    /// A pass drew into the proxy since the swapchain texture last received it.
    bool acquireFrameView();
    bool late_surface_acquire_ = false;
    bool surface_proxy_drawn_ = false;
    bool ensureSurfaceProxy(u32 width, u32 height);
    void releaseSurfaceProxy();
    /** @brief Hands the frame drawn into the proxy to the swapchain texture, turned over: called at the frame's end. */
    void presentSurfaceProxy();

    /** @brief Copies sample 0 of a multisampled depth attachment into its
     *         single-sample twin, so an effect can sample scene depth on a
     *         multisampled target. WebGPU has no depth resolve of its own. */
    void resolveDepthAttachment(u32 msaaDepth, u32 resolveDepth);
    WGPURenderPipeline ensureDepthResolvePipeline(WGPUTextureFormat format);
    /** @brief Fills every level below 0 from the one above, a linear sample at each
     *         texel's centre — a box average of the four under it. */
    void buildMipChain(const TextureRec& rec);
    WGPURenderPipeline ensureMipPipeline(WGPUTextureFormat format);
    WGPUShaderModule mip_module_ = nullptr;
    WGPUBindGroupLayout mip_bgl_ = nullptr;
    WGPUPipelineLayout mip_layout_ = nullptr;
    WGPUSampler mip_sampler_ = nullptr;
    std::unordered_map<u32, WGPURenderPipeline> mip_pipelines_;
    WGPUShaderModule depth_resolve_vs_ = nullptr;
    WGPUShaderModule depth_resolve_fs_ = nullptr;
    WGPUBindGroupLayout depth_resolve_bgl_ = nullptr;
    WGPUPipelineLayout depth_resolve_layout_ = nullptr;
    std::unordered_map<u32, WGPURenderPipeline> depth_resolve_pipelines_;
    /// What this pass draws INTO, so flushBindGroup can refuse to also sample it.
    /// 0 = none (the surface, which nothing can hold as a texture anyway).
    u32 pass_color_texture_ = 0;
    u32 pass_depth_texture_ = 0;
    WGPUCommandEncoder encoder_ = nullptr;
    WGPURenderPassEncoder pass_ = nullptr;
    WGPURenderPipeline pass_pipeline_ = nullptr;
    u32 pass_pipeline_id_ = 0;  ///< Valid while pass_pipeline_ is set on the current encoder.
    bool pass_depth_tested_ = true;
    WGPUBindGroupLayout pass_uniform_layout_ = nullptr;
    WGPUBindGroupLayout pass_texture_layout_ = nullptr;
    void* surface_window_ = nullptr;        ///< Native window the surface was made for.
    u32 surface_depth_width_ = 0;           ///< Size the depth companion was built for.
    u32 surface_depth_height_ = 0;
    WGPUTexture frame_texture_ = nullptr;   ///< The frame's swapchain texture (released at endFrame).
    WGPUTextureView frame_view_ = nullptr;
    u32 bound_pipeline_ = 0;
    u32 bound_index_buffer_ = 0;
    // Encoder bindings expire at the end of the pass and when a buffer's
    // storage is replaced. The RHI handle itself stays the same on resize.
    struct VertexBinding {
        u32 id = 0;
        u32 offset = 0;
    };
    std::array<VertexBinding, MAX_VERTEX_BUFFER_SLOTS> pass_vertex_bindings_{};
    std::optional<std::array<u32, 4>> pass_scissor_;
    void setPassScissor(const std::array<u32, 4>& rect);
    u32 pass_index_buffer_ = 0;
    WGPUIndexFormat pass_index_format_ = WGPUIndexFormat_Undefined;
    void forgetPassBuffer(u32 id);
    i32 stencil_ref_ = 0;  ///< Last user-set reference (re-applied after internal quads).
    /// Slots 0..9 include the per-draw planar capture. Ten is inside both
    /// WebGPU's and WebGL2's guaranteed 12 uniform buffers per stage.
    static constexpr u32 kUniformSlots = 10;
    u32 uniform_slots_[kUniformSlots] = {};  ///< BufferHandle id per UBO binding slot.
    u32 uniform_offsets_[kUniformSlots] = {};
    u32 uniform_sizes_[kUniformSlots] = {};  ///< 0 = the whole buffer.
    /// Engine units 0..7 (batch multi-texture) + material-param units 8..15
    /// (== webgpu::kGroup1TextureUnits, static_asserted in the .cpp).
    static constexpr u32 kTextureSlots = 18;
    std::array<u32, kTextureSlots> texture_slots_{};  ///< TextureHandle id per sampler unit.
    bool uniform_group_dirty_ = true;
    bool texture_group_dirty_ = true;
    u32 uniform_group_sets_ = 0;
    u32 texture_group_sets_ = 0;
    u32 bind_group_cache_hits_ = 0;
    u32 bind_group_creates_ = 0;
    WGPUBindGroup bind_group_ = nullptr;    ///< Currently bound group 0 (points INTO the cache; not owned).
    WGPUBindGroup texture_group_ = nullptr; ///< Currently bound group 1 (points INTO the cache; not owned).

    // Pass-local lookup by logical bindings. The main cache owns the groups;
    // clearing this table also drops any aliases to resources that can change.
    struct PassTextureGroup {
        WGPUBindGroupLayout layout = nullptr;
        std::array<u32, kTextureSlots> slots;
        WGPUBindGroup group = nullptr;
    };
    std::array<PassTextureGroup, 32> pass_texture_groups_{};
    void invalidateTextureGroups();
    WGPUBindGroup resolveUniformGroup(const ProgramRec& program);
    WGPUBindGroup resolveTextureGroup(const ProgramRec& program);

    // Reuse immutable bind groups only when their layout and ordered bindings match.
    // Evict before resource release: emscripten reuses WGPU handle indices immediately.
    // Layouts belong to the device and outlive this cache.
    struct BindGroupCacheEntry {
        WGPUBindGroupLayout layout;
        std::vector<u64> ids;   ///< WGPU resource pointers (buffers, or view+sampler), binding order.
        WGPUBindGroup bg;
        u64 used;               ///< The frame that last bound it.
    };
    /// How many groups are kept before those no frame has bound lately are let go. A group bound this frame or the last is never
    /// let go for room: a view with more than this many is kept whole, since making them again every frame exhausts the device.
    static constexpr u32 kBindGroupCacheCap = 4096;
    /// By a hash of the layout and the ids; a bucket holds the few that share one.
    std::unordered_map<u64, std::vector<BindGroupCacheEntry>> bind_group_cache_;
    u32 bind_group_count_ = 0;
    u64 bind_group_frame_ = 0;
    /// Reuse a cached group with these exact contents, else create + insert one.
    template <class CreateGroup>
    WGPUBindGroup cachedBindGroup(const u64* ids, u32 idCount,
                                  WGPUBindGroupLayout layout, CreateGroup createGroup);
    /// Drop every cached group referencing a dying resource id (see cache note).
    void evictBindGroups(u64 id);

    /// The single WriteBuffer call site. Its size must be a 4-byte multiple and the
    /// caller's allocation is only @p size bytes, so a short tail is staged through a
    /// zero-padded copy rather than over-read. @p offset must already be aligned.
    void writeBufferPadded(WGPUBuffer buffer, u32 offset, const void* data, u32 size);

    // GPU timing requires TimestampQuery. Single-queue spans sum pass durations. With independent
    // compute enabled, two timestamps on the graphics queue bracket all work, including the final GPU wait.
    bool timestamp_supported_ = false;
    bool timestamp_init_done_ = false;
    WGPUQuerySet timestamp_qset_ = nullptr;   ///< 2 slots: begin/end of the timed pass.
    WGPUComputePipeline clock_pipeline_ = nullptr;  ///< One workgroup marks each end of a two-queue frame.
    bool parallel_span_ = false;
    void stampParallelSpan(bool end);
    WGPUBuffer timestamp_resolve_ = nullptr;  ///< QueryResolve target (16 bytes).
    static constexpr u32 kGpuTimeRing = 4;
    /// Passes one single-queue span can sum. A frame with more is timed up to here, which reads low rather than wrong-way.
    static constexpr u32 kSpanPasses = 96;
    struct GpuTimeSlot { WGPUBuffer buf = nullptr; bool pending = false; u32 passes = 0; };
    GpuTimeSlot gpu_time_ring_[kGpuTimeRing] = {};
    u32 gpu_time_next_ = 0;                ///< Round-robin cursor into the ring.
    bool span_open_ = false;               ///< Between beginTimerQuery and endTimerQuery.
    bool span_closing_ = false;            ///< Ended with a render pass still open; that pass's end finishes it.
    u32 span_slot_ = kGpuTimeRing;         ///< Ring slot the open span resolves into (== kGpuTimeRing: none).
    u32 span_passes_ = 0;                  ///< Passes resolved into it so far.
    bool pass_timed_ = false;              ///< Does the open render pass carry timestamps for the span?
    std::vector<u64> gpu_time_results_;    ///< Resolved elapsed-ns, FIFO, drained by getTimerQueryNs.
    void ensureTimestamps();               ///< Lazily create the query set + buffers (feature-gated).
    bool spanTakesPass() const;            ///< Should a pass opening now be stamped for the span?
    void resolveSpanPass(WGPUCommandEncoder encoder);  ///< After such a pass ends, on its encoder.
    void finishSpan();                     ///< Map the span's buffer; its sum arrives in gpu_time_results_.

    // Per-pass timing: armPassTimer names the next pass, which carries the timestamps and has them resolved into a
    // pooled readback buffer; the result is filed under the name (a timer query id) it was armed with.
    bool timesPassesByArming() const override { return true; }
    void armPassTimer(u32 query) override;
    GfxReadbackStatus pollPassTimer(u32 query, u64* outNs) override;
    void discardPassTimer(u32 query) override;
    static constexpr u32 kNoPassSlot = ~0u;
    static constexpr u32 kPassTimePool = 256;
    struct PassTimeSlot { WGPUBuffer buf = nullptr; bool pending = false; u32 tag = 0; };
    struct PassTimeResult {
        GfxReadbackStatus status = GfxReadbackStatus::Pending;
        u32 slot = kNoPassSlot;
        u64 ns = 0;
    };
    std::vector<PassTimeSlot> pass_time_pool_;
    std::unordered_map<u32, PassTimeResult> pass_time_results_;  ///< Outstanding samples, consumed by pollPassTimer.
    u32 armed_pass_tag_ = 0;
    u32 pass_time_slot_ = kNoPassSlot;                ///< Pool slot of the open render pass, if it is timed.
    /// Claims a pool slot for the armed tag and clears the arm; kNoPassSlot when nothing is armed or the pool is full.
    u32 takePassTimeSlot();
    void resolvePassTime(WGPUCommandEncoder encoder, u32 slot);
    void mapPassTime(u32 slot);
    void onPassTimeMapped(WGPUMapAsyncStatus status, u32 slot);
    void onGpuTimeMapped(WGPUMapAsyncStatus status, u32 slot);

    std::unordered_map<u8, WGPUSampler> samplers_;  ///< Keyed by packed filter/wrap params.

    // Explicit layouts, cached by every mask that shapes them: {group, mask, depth, vertex, array} for
    // bind-group layouts, {group0, group1, depth, vertex, array} for pipeline layouts. Pipelines and bind groups
    // share the cached objects, so group compatibility holds by identity.
    std::map<std::array<u64, 7>, WGPUBindGroupLayout> group_layouts_;
    std::map<std::array<u64, 7>, WGPUPipelineLayout> pipeline_layouts_;
    // Backfill belongs to this backend, not to the registry: nothing above it can
    // name these, so they are made again lazily rather than recovered.
    BufferRec dummy_ubo_;         ///< Zeroed backfill for declared-but-unbound UBO slots.
    TextureRec dummy_texture_;    ///< 1x1 white backfill for declared-but-unbound units.
    /// The same for a depth unit: an RGBA8 dummy under a `sampleType = Depth`
    /// entry is a validation error, so a declared-but-unbound depth binding
    /// needs a depth texture to stand in.
    TextureRec dummy_depth_texture_;
    /// The same for an array unit: white layers under a `texture_2d_array` declaration.
    TextureRec dummy_array_texture_;
    /// And for a `texture_3d` declaration: one white texel, a 1x1x1 volume.
    TextureRec dummy_volume_texture_;

    /** This device's objects by registry id. */
    std::unordered_map<u32, BufferRec> buffers_;
    std::unordered_map<u32, TextureRec> textures_;
    std::unordered_map<u32, ProgramRec> programs_;
    std::unordered_map<u32, ComputeRec> computes_;
    /// Bind-group layouts of compute dispatches, by what they bind (see computeLayoutKey).
    std::unordered_map<std::string, WGPUBindGroupLayout> compute_layouts_;
    std::unordered_map<std::string, WGPUPipelineLayout> compute_pipeline_layouts_;
    std::unordered_map<u32, PipelineRec> pipelines_;
    std::vector<std::string> stub_logged_;
    /// The frames ended and the one the queue last said it finished (onSubmittedWorkDone): pending while they differ.
    u64 frames_ended_ = 0;
    u64 frames_done_ = 0;
};

}  // namespace esengine
