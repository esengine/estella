// Shared test double for the renderer GPU abstraction (GfxDevice).
//
// Records the device calls the renderer harnesses assert on; every other method
// is a no-op stub. Implementing the full GfxDevice contract here also proves the
// interface stays self-consistent as it evolves.
#pragma once
#include <functional>

#include "esengine/renderer/rhi/GfxDevice.hpp"

#include <cstring>
#include <array>
#include <string>
#include <vector>

namespace esengine {

struct MockGfxDevice : GfxDevice {
    std::vector<i32> stencilReferences;
    std::vector<std::array<i32, 4>> scissorRectangles;
    // Device-loss entry points a backend calls on itself. Protected on GfxDevice,
    // so a harness driving the state machine needs them republished here.
    using GfxDevice::markDeviceLost;
    using GfxDevice::setDeviceIdentity;

    // Which clip volume this stand-in keeps; settable so one harness can drive
    // both conventions rather than only the one the host happens to run.
    ClipDepthRange clipRange = ClipDepthRange::MinusOneToOne;

    // Stands in for a backend that can (or cannot) get its device back.
    bool recreateSucceeds = true;
    int recreateCalls = 0;
    int identityCaptures = 0;
    bool recreateDevice() override { ++recreateCalls; return recreateSucceeds; }
    void captureDeviceIdentity() override { ++identityCaptures; }

    // call counters
    // The render state a draw resolved to, as the pipeline saw it.
    PipelineDesc lastPipelineDesc{};
    int useProgramCalls = 0;
    int bindTextureCalls = 0;
    int beginRenderPassCalls = 0;
    int endRenderPassCalls = 0;
    int createProgramCalls = 0;
    bool programsReady = true;
    std::function<bool(u32)> checkProgramReady;
    // A stand-in for a backend with (or without) a compute stage.
    bool computeSupported = false;
    bool independentCompute = false;
    bool acceptAsyncDispatch = true;
    int asyncWaits = 0;
    AsyncComputePriority lastPriority = AsyncComputePriority::Default;
    bool supportsAsyncCompute() const override { return independentCompute; }
    bool backendDispatchAsyncCompute(AsyncComputePriority priority, u32, const GfxComputeBinding*, u32, u32, u32, u32) override {
        lastPriority = priority;
        return acceptAsyncDispatch;
    }
    void backendWaitAsyncCompute() override { ++asyncWaits; }
    int createComputeCalls = 0;
    int deleteComputeCalls = 0;
    int dispatchComputeCalls = 0;
    bool supportsCompute() const override { return computeSupported; }
    bool backendCreateCompute(u32, const GfxComputeSource&, std::string*) override { ++createComputeCalls; return true; }
    void backendDeleteCompute(u32) override { ++deleteComputeCalls; }
    bool backendDispatchCompute(u32, const GfxComputeBinding*, u32, u32, u32, u32) override { ++dispatchComputeCalls; return true; }
    int deleteProgramCalls = 0;
    std::vector<u32> deletedPipelines;
    /** Uniforms a compiler would have optimized out: no location. */
    std::vector<std::string> absentUniforms;
    /** When set, model a linked shader that exposes only this uniform. */
    std::string soleActiveUniform;
    int setUniform1iCalls = 0;
    int setUniform1fCalls = 0;
    int setUniform4fCalls = 0;
    int getActiveUniformsCalls = 0;
    std::vector<GfxUniformInfo> activeUniformsAnswer;
    int createTextureCalls = 0;
    int createCompressedTextureCalls = 0;
    int importExternalTextureCalls = 0;
    int deleteTextureCalls = 0;
    bool updateTextureFails = false;
    int updateTextureCalls = 0;
    int setTextureParamsCalls = 0;
    int generateMipmapsCalls = 0;
    std::optional<u8> lastMipFirstByte;
    bool lastMipFlipY = false;
    int createFramebufferCalls = 0;
    // Ordered call logs, for harnesses asserting on a SEQUENCE rather than a
    // count: which target each pass opened, and what was bound where.
    struct Viewport { i32 x, y; u32 w, h; };
    Viewport lastTextureUpdate{};
    std::vector<RenderPassDesc> passLog;
    std::vector<std::pair<u32, TextureHandle>> bindLog;
    std::vector<Viewport> viewportLog;
    int deleteFramebufferCalls = 0;
    int createBufferCalls = 0;
    int deleteBufferCalls = 0;
    int updateBufferCalls = 0;
    int resizeBufferCalls = 0;
    int setUniformBufferCalls = 0;
    int createVertexLayoutCalls = 0;
    int deleteVertexLayoutCalls = 0;
    int setVertexBufferCalls = 0;
    int setIndexBufferCalls = 0;
    int setPipelineCalls = 0;
    int drawElementsCalls = 0;
    std::function<void(const PipelineDesc&, u32)> observeDrawElements;
    std::function<void(const PipelineDesc&)> observeDrawElementsInstanced;
    std::function<void(const void*, u32)> observeUpdateBuffer;
    int drawElementsInstancedCalls = 0;
    // How many times the frame was declared over. A backend that borrows the
    // swapchain image gives it back here, so a frame that says so twice releases
    // an image it no longer holds — invisible on the GL backends, which stub this.
    int endFrameCalls = 0;
    void endFrame() override { ++endFrameCalls; }

    int requestReadbackCalls = 0;
    int takeReadbackCalls = 0;
    int discardReadbackCalls = 0;

    u32 nextReadbackId = 900;

    FramebufferHandle lastReadbackTarget = FramebufferHandle::Default;
    u32 lastReadbackW = 0;
    u32 lastReadbackH = 0;

    bool createTextureFails = false;  // toggle to exercise the OOM / lost-context path (-> Invalid)
    bool compressedSupported = true;  // toggle to exercise the RGBA8 fallback path
    bool wgslSupported = false;       // toggle to exercise the language capability gate
    GfxShaderLanguage lastShaderLanguage = GfxShaderLanguage::GLSL_ES300;

    // last args
    ShaderHandle lastProgram = ShaderHandle::Invalid;
    VertexLayoutDesc lastVertexLayoutDesc{};
    BufferHandle lastVbo = BufferHandle::Invalid;
    BufferHandle lastIbo = BufferHandle::Invalid;
    RenderPassDesc lastPassDesc{};
    i32 lastUniform1iLoc = -999, lastUniform1iVal = 0;
    u32 lastUniformBufferSlot = 0xFFFFFFFFu;
    BufferHandle lastUniformBuffer = BufferHandle::Invalid;
    u32 lastUniformOffset = 0;
    u32 lastUniformSize = 0;
    std::vector<u8> lastUpdateData;
    u32 lastUpdateOffset = 0;
    BufferDesc lastBufferDesc{};
    bool lastCreateBufferHadData = false;
    std::vector<u8> lastCreateBufferBytes;
    /// Every buffer created with contents, in order: a caller that makes a vertex buffer and then an index buffer leaves only the last in the above.
    struct CreatedBuffer { u32 id; BufferDesc desc; std::vector<u8> bytes; };
    std::vector<CreatedBuffer> createdBuffers;
    TextureDesc lastTextureDesc{};
    bool lastCreateTextureHadPixels = false;
    std::vector<u8> lastCreateTextureBytes;
    /// What a program's block index lookup answers; GL-shaped by default "absent".
    u32 blockIndexAnswer = GFX_INVALID_UNIFORM_BLOCK;
    std::vector<std::pair<u32, u32>> blockBindingLog;
    TextureHandle lastDeletedTexture = TextureHandle::Invalid;
    GfxCompressedFormat lastCompressedFormat = GfxCompressedFormat::ETC2_RGBA8;
    u32 lastCompressedByteLength = 0;
    u32 lastCompressedMipLevels = 0;
    FramebufferDesc lastFramebufferDesc{};
    u32 lastDrawIndexCount = 0;
    u32 lastDrawIndexByteOffset = 0;
    u32 lastDrawInstanceCount = 0;

    ClipDepthRange clipDepthRange() const override { return clipRange; }

    void init() override {}
    void shutdown() override {}

    void setViewport(i32 x, i32 y, u32 w, u32 h) override { viewportLog.push_back({x, y, w, h}); }
    void clearStencil(i32) override {}

    void setScissorTest(bool) override {}
    void setScissor(i32 x, i32 y, i32 w, i32 h) override { scissorRectangles.push_back({x, y, w, h}); }

    /** Set false to make allocation fail, the way a GPU out of memory does — the
     *  path a caller's "leaves it as it found it" promise is only true along. */
    bool createBufferSucceeds = true;

    void backendSetUniformBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes, u32 sizeBytes) override {
        ++setUniformBufferCalls;
        lastUniformBufferSlot = slot;
        lastUniformBuffer = buffer;
        lastUniformOffset = offsetBytes;
        lastUniformSize = sizeBytes;
    }
    void setVertexBuffer(u32, BufferHandle buffer, u32) override { ++setVertexBufferCalls; lastVbo = buffer; }
    void setIndexBuffer(BufferHandle buffer) override { ++setIndexBufferCalls; lastIbo = buffer; }

    void bindTexture(u32 unit, TextureHandle texture) override {
        ++bindTextureCalls;
        bindLog.push_back({unit, texture});
    }
    bool supportsCompressedFormat(GfxCompressedFormat) override { return compressedSupported; }
    bool supportsFloatTargets() override { return true; }
    // No multisampling: these tests exercise the device seam, not a resolve.
    u32 maxSamples() override { return 1; }

    bool supportsShaderLanguage(GfxShaderLanguage language) const override {
        return language == GfxShaderLanguage::GLSL_ES300 || (wgslSupported && language == GfxShaderLanguage::WGSL);
    }

    /// Answers as GL does; a test that cares sets it.
    void setStencilReference(i32 ref) override { stencilReferences.push_back(ref); }

    void drawElements(u32 indexCount, GfxDataType, u32 byteOffset) override {
        ++drawElementsCalls;
        if (observeDrawElements) observeDrawElements(lastPipelineDesc, byteOffset);
        lastDrawIndexCount = indexCount;
        lastDrawIndexByteOffset = byteOffset;
    }
    void drawArrays(u32, u32) override {}
    bool multiDrawSupported = false;
    bool supportsMultiDraw() const override { return multiDrawSupported; }
    bool supportsIndirectDraw() const override { return computeSupported; }
    /// The offset into its arguments of every indirect draw, in order.
    std::vector<u32> indirectDraws;
    void drawElementsInstancedIndirect(GfxDataType, BufferHandle, u32 offsetBytes) override { indirectDraws.push_back(offsetBytes); }
    void drawElementsInstanced(u32 indexCount, GfxDataType, u32, u32 instanceCount) override {
        ++drawElementsInstancedCalls;
        if (observeDrawElementsInstanced) observeDrawElementsInstanced(lastPipelineDesc);
        lastDrawIndexCount = indexCount;
        lastDrawInstanceCount = instanceCount;
    }

    void beginRenderPass(const RenderPassDesc& desc) override {
        ++beginRenderPassCalls;
        lastPassDesc = desc;
        passLog.push_back(desc);
    }
    void endRenderPass() override { ++endRenderPassCalls; }

    // Async readback seam: every request is immediately Ready (the GL shape);
    // takeReadback fills a fixed pattern so callers can assert data flow.
    ReadbackHandle requestReadback(FramebufferHandle target, u32 w, u32 h) override {
        ++requestReadbackCalls;
        lastReadbackTarget = target;
        lastReadbackW = w;
        lastReadbackH = h;
        return static_cast<ReadbackHandle>(nextReadbackId++);
    }
    GfxReadbackStatus pollReadback(ReadbackHandle) override { return GfxReadbackStatus::Ready; }
    bool takeReadback(ReadbackHandle, void* dest, usize destSize) override {
        ++takeReadbackCalls;
        std::memset(dest, 0x42, destSize);
        return true;
    }
    void discardReadback(ReadbackHandle) override { ++discardReadbackCalls; }

    /// Timer queries, off unless a test turns them on: each span answers `timerLatency` frames (timerFrame) after it ended,
    /// with timerNs.
    bool timersWork = false;
    bool timerDisturbed = false;
    u32 timerFrame = 0;
    u32 timerLatency = 0;
    u64 timerNs = 1'000'000;
    std::vector<u32> timerEndedAt;
    u32 failedPassTimer = 0;
    std::vector<u32> discardedPassTimers;
    u32 timerOpen = 0;
    void beginTimerQuery(u32 query) override { timerOpen = query; }
    void endTimerQuery() override {
        if (timerEndedAt.size() <= timerOpen) timerEndedAt.resize(timerOpen + 1, ~0u);
        timerEndedAt[timerOpen] = timerFrame;
    }
    bool timerDisjoint() override {
        const bool disturbed = timerDisturbed;
        timerDisturbed = false;
        return disturbed;
    }
    bool getTimerQueryNs(u32 query, u64* ns) override {
        if (query >= timerEndedAt.size() || timerEndedAt[query] == ~0u || timerFrame < timerEndedAt[query] + timerLatency) {
            return false;
        }
        if (ns) *ns = timerNs;
        return true;
    }
    GfxReadbackStatus pollPassTimer(u32 query, u64* ns) override {
        if (query == failedPassTimer) {
            failedPassTimer = 0;
            return GfxReadbackStatus::Failed;
        }
        return GfxDevice::pollPassTimer(query, ns);
    }
    void discardPassTimer(u32 query) override {
        discardedPassTimers.push_back(query);
        if (query < timerEndedAt.size()) timerEndedAt[query] = ~0u;
    }

    void setWireframe(bool) override {}
    u32 getError() override { return 0; }
    std::string getString(GfxStringName) override { return {}; }
    i32 getInt(GfxIntParam) override { return 16; }

protected:
    bool backendCreateBuffer(u32 id, const BufferDesc& desc, const void* data) override {
        ++createBufferCalls;
        lastBufferDesc = desc;
        lastCreateBufferHadData = data != nullptr;
        if (data) {
            lastCreateBufferBytes.assign(static_cast<const u8*>(data), static_cast<const u8*>(data) + desc.size);
            createdBuffers.push_back({id, desc, lastCreateBufferBytes});
        } else {
            lastCreateBufferBytes.clear();
        }
        return createBufferSucceeds;
    }
    void backendDeleteBuffer(u32) override { ++deleteBufferCalls; }
    void backendUpdateBuffer(u32, u32 offset, const void* data, u32 sizeBytes) override {
        ++updateBufferCalls;
        lastUpdateOffset = offset;
        lastUpdateData.assign(static_cast<const u8*>(data), static_cast<const u8*>(data) + sizeBytes);
        if (observeUpdateBuffer) observeUpdateBuffer(data, sizeBytes);
    }
    void backendResizeBuffer(u32, const BufferDesc&, const void*) override { ++resizeBufferCalls; }

    bool backendCreateTexture(u32, const TextureDesc& desc, const void* pixels) override {
        ++createTextureCalls;
        lastTextureDesc = desc;
        lastCreateTextureHadPixels = pixels != nullptr;
        if (pixels) {
            const usize bytes = static_cast<usize>(desc.width) * desc.height * gfxBytesPerPixel(desc.format);
            lastCreateTextureBytes.assign(static_cast<const u8*>(pixels), static_cast<const u8*>(pixels) + bytes);
        } else {
            lastCreateTextureBytes.clear();
        }
        return !createTextureFails;
    }
    bool backendCreateCompressedTexture(u32, const TextureDesc& desc, GfxCompressedFormat format,
                                        const void*, u32 byteLength, u32 mipLevels) override {
        ++createCompressedTextureCalls;
        lastTextureDesc = desc;
        lastCompressedFormat = format;
        lastCompressedByteLength = byteLength;
        lastCompressedMipLevels = mipLevels;
        return true;
    }
    bool backendAdoptTexture(u32, u32 nativeId, TextureDesc& desc) override {
        ++importExternalTextureCalls;
        lastTextureDesc = desc;
        return nativeId != 0;
    }
    void backendDeleteTexture(u32 id) override { ++deleteTextureCalls; lastDeletedTexture = TextureHandle{id}; }
    void backendMoveTexture(u32, u32) override {}
    bool backendUpdateTexture(u32, i32 x, i32 y, u32 width, u32 height, const void*, bool) override {
        ++updateTextureCalls;
        lastTextureUpdate = {x, y, width, height};
        return !updateTextureFails;
    }
    void backendSetTextureParams(u32, const TextureDesc&) override { ++setTextureParamsCalls; }
    void backendGenerateMipmaps(u32, const void* pixels, bool flipY) override {
        ++generateMipmapsCalls;
        lastMipFirstByte = pixels ? std::optional{*static_cast<const u8*>(pixels)} : std::nullopt;
        lastMipFlipY = flipY;
    }

    bool backendCreateProgram(u32, const GfxShaderSource& source, const GfxAttribBinding*, u32,
                              std::string*, GfxShaderStage* stage) override {
        ++createProgramCalls;
        lastShaderLanguage = source.language;
        if (stage) *stage = GfxShaderStage::None;
        return true;
    }
    bool backendProgramReady(u32 id) override { return checkProgramReady ? checkProgramReady(id) : programsReady; }
    void backendDeleteProgram(u32) override { ++deleteProgramCalls; }
    void backendUseProgram(u32 id) override { ++useProgramCalls; lastProgram = ShaderHandle{id}; }
    i32 backendUniformLocation(u32, const char* name) override {
        if (!soleActiveUniform.empty() && soleActiveUniform != name) return -1;
        for (const auto& absent : absentUniforms) if (absent == name) return -1;
        return 0;
    }
    i32 backendAttribLocation(u32, const char*) override { return 0; }
    void backendSetUniform(i32 location, const GfxUniformValue& value) override {
        switch (value.type) {
        case GfxUniformValue::Type::Int:
            ++setUniform1iCalls;
            lastUniform1iLoc = location;
            lastUniform1iVal = value.i;
            break;
        case GfxUniformValue::Type::Float: ++setUniform1fCalls; break;
        case GfxUniformValue::Type::Vec4: ++setUniform4fCalls; break;
        default: break;
        }
    }
    std::vector<GfxUniformInfo> backendActiveUniforms(u32) override { ++getActiveUniformsCalls; return activeUniformsAnswer; }
    u32 backendUniformBlockIndex(u32, const char*) override { return blockIndexAnswer; }
    void backendUniformBlockBinding(u32, u32 block, u32 binding) override {
        blockBindingLog.push_back({block, binding});
    }

    bool backendAcceptsVertexLayout(const VertexLayoutDesc& desc) override {
        ++createVertexLayoutCalls;
        lastVertexLayoutDesc = desc;
        return true;
    }
    void backendDeleteVertexLayout(u32) override { ++deleteVertexLayoutCalls; }
    void backendDeletePipeline(u32 id) override { deletedPipelines.push_back(id); }
    void backendSetPipeline(u32, const PipelineDesc& desc) override {
        ++setPipelineCalls;
        lastPipelineDesc = desc;
    }
    void backendInvalidatePipelineCache() override {}

    bool backendCreateFramebuffer(u32, const FramebufferDesc& desc) override {
        ++createFramebufferCalls;
        lastFramebufferDesc = desc;
        return true;
    }
    void backendDeleteFramebuffer(u32) override { ++deleteFramebufferCalls; }

    // No GPU timing, like a bare backend.
    bool backendCreateTimerQuery(u32) override { return timersWork; }
    u32 backendReadbackCount() const override { return 0; }
};

}  // namespace esengine
