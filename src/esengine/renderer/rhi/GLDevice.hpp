// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    GLDevice.hpp
 * @brief   OpenGL ES / WebGL implementation of GfxDevice
 * @details Implements the backend primitives with OpenGL ES 3.0 calls. A handle is
 *          the registry's id; the GL name behind it belongs to one generation of
 *          the context and lives only in this backend's maps.
 *
 * @author  ESEngine Team
 * @date    2026
 *
 * @copyright Copyright (c) 2026 ESEngine Team
 *            Licensed under the Apache License, Version 2.0.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "./GfxDevice.hpp"
#include "../../core/Hash.hpp"

#include <array>
#include <functional>
#include <initializer_list>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace esengine {

// =============================================================================
// GLDevice Class
// =============================================================================

/**
 * @brief OpenGL ES 3.0 / WebGL 2.0 implementation of GfxDevice
 */
class GLDevice final : public GfxDevice {
public:
    GLDevice() = default;
    ~GLDevice() override = default;

    ClipDepthRange clipDepthRange() const override { return ClipDepthRange::MinusOneToOne; }

    void init() override;
    void shutdown() override;

    /**
     * Native GLES: what shows a finished frame — the host's eglSwapBuffers on the window surface it bound. Answers false
     * only when the context is lost, which then loses this device. A browser shows the frame itself and sets none.
     */
    void setPresenter(std::function<bool()> swap);
    /** Shows the frame through the presenter, reading a booked capture first; a no-op without one (a browser). */
    void present() override;
    f32 presentWorkMs() const override { return present_work_ms_; }

    bool pollDeviceLost() override;

    void setViewport(i32 x, i32 y, u32 w, u32 h) override;
    void clearStencil(i32 value) override;

    void setScissorTest(bool enabled) override;
    void setScissor(i32 x, i32 y, i32 w, i32 h) override;

    void setVertexBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes) override;
    void setIndexBuffer(BufferHandle buffer) override;

    void bindTexture(u32 slot, TextureHandle texture) override;
    bool supportsCompressedFormat(GfxCompressedFormat format) override;
    bool supportsFloatTargets() override;
    bool supportsUnblendedSurfaceTarget() const override { return indexed_blend_ == 1; }
    u32 maxSamples() override;
    bool supportsProgrammableSampleMask() const override { return sample_variables_; }
    /** A GL blit resolves depth as well as colour. */
    bool resolvesDepth() const override { return true; }

    bool supportsShaderLanguage(GfxShaderLanguage language) const override {
        return language == GfxShaderLanguage::GLSL_ES300;
    }

    /// GL reads a framebuffer from the bottom up.

    void setStencilReference(i32 ref) override;

    void drawElements(u32 indexCount, GfxDataType indexType, u32 byteOffset) override;
    void drawArrays(u32 first, u32 vertexCount) override;
    void drawElementsInstanced(u32 indexCount, GfxDataType indexType, u32 byteOffset, u32 instanceCount) override;
    bool supportsMultiDraw() const override { return multi_draw_; }

    bool supportsVertexFeedback() const override { return true; }
    u32 createFeedbackProgram(const char* vertexSrc, const char* const* varyings, u32 varyingCount,
                              const char* const* blocks, u32 blockCount, std::string* outLog = nullptr) override;
    void deleteFeedbackProgram(u32 program) override;
    bool runFeedback(const GfxFeedbackRun& run) override;
    void drawElementsInstancedMulti(GfxDataType indexType, const u32* counts, const u32* byteOffsets,
                                    const u32* instanceCounts, u32 drawCount) override;

    void beginRenderPass(const RenderPassDesc& desc) override;
    void endRenderPass() override;

    ReadbackHandle requestReadback(FramebufferHandle target, u32 w, u32 h) override;
    bool copyFramebufferColor(FramebufferHandle source, TextureHandle dst) override;
    bool supportsColorCheckpoint() const override { return color_checkpoints_supported_; }
    void beginColorCheckpoint(FramebufferHandle target, const f32 clear[4]) override;
    void sealColorCheckpoint(FramebufferHandle target) override;
    bool colorCheckpointComplete(FramebufferHandle target) const override;
    bool programWritesColorCheckpoint(ShaderHandle program) const override;
    bool restoreColorCheckpoint(FramebufferHandle target) override;
    void endColorCheckpoint(FramebufferHandle target) override;
    /// What is on the canvas now, read at once: a capture asks for the frame it is looking at and waits for it anyway, and a fence
    /// polled across tasks took a headless CPU rasterizer half as long again per capture as the read it replaced.
    ReadbackHandle captureNextFrame(u32 w, u32 h) override;
    bool setScreenTarget(u32 nativeName) override;
    GfxReadbackStatus pollReadback(ReadbackHandle handle) override;
    bool takeReadback(ReadbackHandle handle, void* dest, usize destSize) override;
    void discardReadback(ReadbackHandle handle) override;

    void beginTimerQuery(u32 query) override;
    void endTimerQuery() override;
    bool timerDisjoint() override;
    bool getTimerQueryNs(u32 query, u64* outNanoseconds) override;

    void setWireframe(bool enabled) override;
    u32 getError() override;
    std::string getString(GfxStringName name) override;
    i32 getInt(GfxIntParam name) override;

    /** @brief This generation's GL name behind a texture, for a host uploading into it. */
    u32 nativeTextureName(TextureHandle texture) const override { return nameOf(texture_names_, static_cast<u32>(texture)); }

protected:
    void captureDeviceIdentity() override;
    bool recreateDevice() override;
    void onDeviceLost() override;

    bool backendCreateBuffer(u32 id, const BufferDesc& desc, const void* data) override;
    void backendDeleteBuffer(u32 id) override;
    void backendUpdateBuffer(u32 id, u32 offsetBytes, const void* data, u32 sizeBytes) override;
    void backendResizeBuffer(u32 id, const BufferDesc& desc, const void* data) override;
    void backendSetUniformBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes, u32 sizeBytes) override;

    bool backendCreateTexture(u32 id, const TextureDesc& desc, const void* pixels) override;
    bool backendCreateCompressedTexture(u32 id, const TextureDesc& desc, GfxCompressedFormat format,
                                        const void* data, u32 byteLength, u32 mipLevels) override;
    bool backendAdoptTexture(u32 id, u32 nativeId, TextureDesc& desc) override;
    void backendDeleteTexture(u32 id) override;
    void backendMoveTexture(u32 into, u32 from) override;
    bool backendUpdateTexture(u32 id, i32 x, i32 y, u32 width, u32 height,
                              const void* pixels, bool flipY) override;
    void backendSetTextureParams(u32 id, const TextureDesc& desc) override;
    void backendGenerateMipmaps(u32 id, const void* pixels, bool flipY) override;

    bool backendCreateProgram(u32 id, const GfxShaderSource& source,
                              const GfxAttribBinding* bindings, u32 bindingCount,
                              std::string* outLog, GfxShaderStage* outFailedStage) override;
    void backendDeleteProgram(u32 id) override;
    void backendUseProgram(u32 id) override;
    i32 backendUniformLocation(u32 program, const char* name) override;
    i32 backendAttribLocation(u32 program, const char* name) override;
    void backendSetUniform(i32 nativeLocation, const GfxUniformValue& value) override;
    std::vector<GfxUniformInfo> backendActiveUniforms(u32 program) override;
    u32 backendUniformBlockIndex(u32 program, const char* name) override;
    void backendUniformBlockBinding(u32 program, u32 nativeBlockIndex, u32 bindingPoint) override;

    void backendDeleteVertexLayout(u32 id) override;
    void backendSetPipeline(u32 id, const PipelineDesc& desc) override;
    /** The GL primitive mode of the bound pipeline's topology. */
    u32 primitiveMode() const;
    void backendInvalidatePipelineCache() override;

    bool supportsDeferredLink() const override { return true; }
    bool backendProgramPending(u32 id) const override {
        return (!pending_programs_.empty() && pending_programs_.count(id))
            || (!unrequested_programs_.empty() && unrequested_programs_.count(id));
    }
    bool backendFinishProgram(u32 id) override;
    void endFrame() override;
    bool framePending() override;
    bool backendProgramReady(u32 id) override;
    u32 backendPendingProgramCount() override;
    std::string backendPendingProgramLabels() override;

    bool backendCreateFramebuffer(u32 id, const FramebufferDesc& desc) override;
    void backendDeleteFramebuffer(u32 id) override;

    bool backendCreateTimerQuery(u32 id) override;
    u32 backendReadbackCount() const override { return static_cast<u32>(readbacks_.size()); }

private:
    /** The GL name a framebuffer id binds: the screen's (see setScreenTarget) for 0, else the one the device made. */
    u32 fbName(u32 id) const { return id == 0 ? screen_name_ : nameOf(framebuffer_names_, id); }
    static u32 nameOf(const std::vector<u32>& names, u32 id) {
        return id < names.size() ? names[id] : 0u;
    }
    static void setName(std::vector<u32>& names, u32 id, u32 name) {
        if (id >= names.size()) names.resize(static_cast<usize>(id) + 1, 0u);
        names[id] = name;
    }
    /** A multisampled texture is a renderbuffer in WebGL2, in its own GL namespace. */
    bool isRenderbuffer(u32 textureId) const;
    /**
     * Whether the bound framebuffer is complete, asked of the driver once per make (@p attachments in attach-point order, Invalid
     * for none): completeness follows formats, samples, renderbuffer or texture and sizes, not which textures. Asking waits for the
     * GPU process to drain its queue (every background compile, every undrawn frame): a pool remaking targets waited seconds each time.
     */
    bool boundFramebufferComplete(std::initializer_list<TextureHandle> attachments);
    /// boundFramebufferComplete's answers, by make. Kept for the context: a new one asks again.
    std::unordered_map<std::string, bool> framebuffer_complete_;

    // Clear machinery: backend-internal since RenderPassDesc became the only way
    // to request clears (it carries the values; beginRenderPass applies them).
    void setClearColor(f32 r, f32 g, f32 b, f32 a);
    void setClearStencil(i32 value);
    void clear(bool color, bool depth, bool stencil);

    // The loose state setters a pipeline bundles (blend/depth/stencil/cull/masks):
    // backend-internal since the pipeline became the only way to set them.
    void setBlendEnabled(bool enabled);
    void setBlendMode(BlendMode mode, bool layerAlpha = false);
    void setDepthTest(bool enabled);
    void setDepthWrite(bool enabled);
    void setStencilTest(bool enabled);
    void setStencilFunc(GfxStencilFunc func, i32 ref, u32 mask);
    void setStencilOp(GfxStencilOp sfail, GfxStencilOp dpfail, GfxStencilOp dppass);
    void setStencilMask(u32 mask);
    void setColorMask(bool r, bool g, bool b, bool a);
    void setCulling(bool enabled);
    void setCullFace(bool front);
    /// @p extraUnits: +1 for the depth prepass, -1 for the surface pass's draw (see PipelineDesc).
    void setDepthBias(i16 bias, i32 extraUnits);

    void applyStencilMode(GfxStencilMode mode);

    void uploadBufferStore(u32 id, u32 offsetBytes, const void* data, u32 sizeBytes, bool respec);

    // Drops every "what is currently bound" cache. Those answers are only valid
    // for the context that was asked; after a restore they would suppress the
    // very binds that re-establish state.
    void resetStateCache();

    // Applies the current pipeline's vertex layout to the pending buffer bindings:
    // the layout's lazily-created VAO is bound, and any slot whose buffer/offset
    // differs from what the VAO has baked is re-pointed. WebGL2 has no explicit
    // vertex-input object, so the VAO is purely a backend cache here.
    void prepareVertexState();
    bool compileProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* bindings, u32 bindingCount,
                        std::string* outLog, GfxShaderStage* outFailedStage, bool optional);
    void prepareCheckpointDraw(bool writesColor);
    struct ColorCheckpoint {
        TextureHandle color = TextureHandle::Invalid;
        bool validated = false;
        bool attached = false;
        bool recording = false;
        bool complete = false;
        bool swapped = false;
    };
    std::unordered_map<u32, ColorCheckpoint> color_checkpoints_;
    ColorCheckpoint* current_checkpoint_ = nullptr;
    std::unordered_set<u32> checkpoint_programs_;
    bool color_checkpoints_supported_ = false;
    bool checkpoint_program_bound_ = false;

    // Binds a texture on the active unit for a create/update/mipmap edit while
    // keeping the sampler-binding cache coherent, so bindTexture() can skip
    // redundant per-draw binds (every gl* call is a WASM→JS FFI crossing).
    void bindTextureForEdit(u32 name);

    // Detach a texture from every sampler slot it lingers in, keeping the sampler
    // cache coherent. Used by beginRenderPass to break feedback loops: a render
    // target's own attachment must not stay bound to a sampler while it is drawn to.
    void evictSamplerBinding(u32 name);

    /** GL_TEXTURE_2D_ARRAY for a name created as an array, GL_TEXTURE_3D for a volume, GL_TEXTURE_2D otherwise. */
    u32 textureTarget(u32 name) const;
    /** The GL names of this generation's texture arrays: every bind and edit of one names its target. */
    std::unordered_set<u32> array_names_;
    /** The names created as GL_TEXTURE_3D (TextureDesc::volume). */
    std::unordered_set<u32> volume_names_;

    /** GL names by registry id for this generation; 0 = none. */
    std::vector<u32> buffer_names_;
    std::vector<u32> texture_names_;
    std::vector<u32> program_names_;
    /// A program made with deferLink, until something waits for it: the shader objects to delete once it has linked.
    struct PendingProgram { u32 vertex = 0; u32 fragment = 0; std::string label; };
    std::unordered_map<u32, PendingProgram> pending_programs_;
    /// The registry owns the sources. Keep these out of the loading screen's
    /// pending count until someone requests a link, even on a readiness poll.
    std::unordered_set<u32> unrequested_programs_;
    bool requestProgram(u32 id);
    /// The program's GL name, waiting for it first if it was deferred: every use of a program goes through here.
    u32 programName(u32 id);
    /// What the pass now running said of its attachments (RenderPassDesc::discard*), acted on when it is left.
    bool pass_discard_msaa_ = false;
    bool pass_discard_depth_ = false;
    /// What the default framebuffer has to be told to forget at the end of a frame: its depth and its stencil, where it has them (-1 not yet asked).
    i8 default_depth_bits_ = -1;
    i8 default_stencil_bits_ = -1;
    /// The target being left: its depth, if the pass said nothing reads it.
    void discardLeftDepth();
    /// Programs whose link failed, found out when something first asked: never ready, so a draw that skips what is not ready skips them for good.
    std::unordered_set<u32> failed_programs_;
    /// 0 unknown, 1 the browser reports a program's completion without waiting for it (KHR_parallel_shader_compile), 2 it does not.
    i8 completion_status_ = 0;
    std::vector<u32> framebuffer_names_;
    /** What framebuffer 0 is drawn into: 0, the default framebuffer, or one the platform owns (an XR layer's), which is never deleted here. */
    u32 screen_name_ = 0;
    std::vector<u32> query_names_;
    /// A vertex feedback program: its sources are kept, so one lost with the context is linked again when next run.
    struct FeedbackProgram {
        std::string vertex;
        std::vector<std::string> varyings;
        std::vector<std::string> blocks;
        u32 name = 0;
        bool failed = false;
    };
    std::unordered_map<u32, FeedbackProgram> feedback_programs_;
    u32 next_feedback_id_ = 1;
    /// The vertex array a feedback run reads its input through, and the feedback object it writes through.
    u32 feedback_vao_ = 0;
    u32 feedback_object_ = 0;
    bool linkFeedback(FeedbackProgram& program, std::string* outLog);

    /** Buffer id per uniform binding slot, as the renderer set it. */
    std::vector<u32> uniform_slots_;
    /** The range of that buffer each slot reads; a size of 0 is the whole buffer. */
    struct UniformRange { u32 offset = 0; u32 size = 0; };
    std::vector<UniformRange> uniform_ranges_;
    void bindUniformSlot(u32 slot, u32 name);

    /// What the context is known to hold for the states every draw sets, so one a pipeline sets to what it already is costs no call. A frame of
    /// the terrain and water example made 26,000 GL calls and over half of them said what the context already knew: through the browser each is a
    /// crossing, and on a phone a dear one. -1 is unknown (after init, after a lost context): the next set is made.
    enum Cap : u32 { kCapDepthTest, kCapStencilTest, kCapCull, kCapBlend, kCapCount };
    i8 cap_state_[kCapCount] = {-1, -1, -1, -1};
    i8 depth_mask_ = -1;
    i16 color_mask_ = -1;     ///< the four channels as bits
    i64 stencil_mask_ = -1;
    struct StencilTestState {
        GfxStencilFunc func;
        i32 reference;
        u32 mask;
        bool operator==(const StencilTestState&) const = default;
    };
    std::optional<StencilTestState> stencil_test_state_;
    std::optional<std::array<GfxStencilOp, 3>> stencil_ops_;
    /// The buffer, offset and size each uniform slot was last bound to. A buffer's deletion forgets the slots that held it.
    struct UniformBound { u32 name = 0; u32 offset = 0; u32 size = 0; bool known = false; };
    std::vector<UniformBound> uniform_bound_;
    void setCap(Cap cap, u32 glCap, bool enabled);  ///< glCap is the GL enum of the capability (this header holds no GL types)
    void resetDrawStateCaches();

    u32 current_pipeline_id_ = 0;
    GfxTopology current_topology_ = GfxTopology::Triangles;
    GfxStencilMode current_stencil_mode_ = GfxStencilMode::Off;
    // Redundant-state caches: a pipeline switch sharing the program or blend func
    // skips the FFI-crossing GL call. 0xFF is an out-of-range BlendMode, so the
    // first real set always issues.
    u32 current_program_name_ = 0;
    BlendMode current_blend_ = static_cast<BlendMode>(0xFF);
    bool current_blend_adds_only_ = false;

    // Redundant-state caches for the two per-draw hot paths. glActiveTexture is
    // the only site that moves the active unit, so active_texture_unit_ is
    // authoritative; bound_texture_[unit] mirrors the sampler bindings by GL name.
    static constexpr u32 kTextureSlots = 18;
    u32 active_texture_unit_ = 0;
    u32 bound_texture_[kTextureSlots] = {};
    i16 current_depth_bias_ = 0;
    i32 current_depth_bias_units_ = 0;
    bool depth_func_set_ = false;
    /// 0 GL_LESS, 1 GL_LEQUAL (the surface pass's draw).
    i8 depth_func_ = 0;
    i8 alpha_to_coverage_ = -1;  ///< -1: unknown, so the next pipeline sets it.
    i8 cull_front_ = -1;  ///< -1: unknown. 1 when the front faces are the ones culled.
    /// The framebuffer being drawn into carries a second colour attachment (and a third, the albedo, beside
    /// it), and which draw buffer set is live: 0 = colour only, 1 = colour and surface, 2 = all three,
    /// -1 = not yet said for this pass.
    bool current_fbo_has_gbuffer_ = false;
    bool current_fbo_has_albedo_ = false;
    i8 draw_buffers_ = -1;
    void applyDrawBuffers(bool gbuffer, bool albedo, bool surfaceOnly = false);
    /// OES_draw_buffers_indexed: 1 enabled, 0 absent (asked once at init).
    i8 indexed_blend_ = 0;
    /// Blending is off on the second draw buffer while the first blends (a composing draw writing the surface record).
    bool surface_blend_off_ = false;
    /// The first draw buffer's colour mask is off (the surface pass's draw; see applyFirstMask).
    bool first_masked_ = false;
    void applyFirstMask(bool masked);
    void applySurfaceBlend(bool off);
    int scissor_test_ = -1;  // tri-state: -1 unknown, 0 disabled, 1 enabled
    std::optional<std::array<i32, 4>> scissor_rect_;
    int float_targets_ = -1;  // supportsFloatTargets(), answered once per context: -1 not asked yet

    struct VaoCache {
        u32 vao = 0;
        bool configured = false;
        u32 bakedVbo[MAX_VERTEX_BUFFER_SLOTS] = {};
        u32 bakedOffset[MAX_VERTEX_BUFFER_SLOTS] = {};
        u32 bakedIbo = 0;
    };
    // A vertex array object per (layout, the buffers it reads from): it holds the attribute pointers, which name their buffer, so one VAO shared by
    // every buffer of a layout re-pointed all of them at each draw that changed buffer (a tilemap's strips, a mesh's own vertices). Slots the
    // layout does not read are 0 in the key, so a stale handle left in one does not make a second VAO. Offsets are not in the key: a draw that
    // moves along a buffer (instance records) re-points just that slot, as before.
    struct VaoKey {
        u32 layout = 0;
        u32 vbo[MAX_VERTEX_BUFFER_SLOTS] = {};
        u32 ibo = 0;
        bool operator==(const VaoKey&) const = default;
    };
    struct VaoKeyHash {
        usize operator()(const VaoKey& key) const {
            u64 h = hash::fnv1aWord(hash::kFnv64Offset, key.layout);
            for (u32 slot = 0; slot < MAX_VERTEX_BUFFER_SLOTS; ++slot) h = hash::fnv1aWord(h, key.vbo[slot]);
            return static_cast<usize>(hash::fnv1aWord(h, key.ibo));
        }
    };
    std::unordered_map<VaoKey, VaoCache, VaoKeyHash> vaos_;
    /// The last VAO looked up, and by what: draws one after another through the same buffers (meshes sharing a page) ask for
    /// the same one, and are answered without a hash. Forgotten whenever vaos_ erases.
    VaoKey last_vao_key_{};
    VaoCache* last_vao_ = nullptr;
    /// Deletes every VAO that reads from a GL buffer name, before the name is deleted and reused.
    void releaseVaosUsing(u32 bufferName);
    u32 current_layout_ = 0;
    u32 pending_vbo_[MAX_VERTEX_BUFFER_SLOTS] = {};
    u32 pending_vbo_offset_[MAX_VERTEX_BUFFER_SLOTS] = {};
    u32 pending_ibo_ = 0;
    u32 bound_vao_ = 0;
    /// WEBGL_multi_draw is enabled: a run of mesh draws is one call, and mesh programs read their entry by gl_DrawID.
    bool multi_draw_ = false;
    bool sample_variables_ = false;
    bool loop_floor_ = false;
    std::vector<i32> multi_counts_, multi_instances_;
    std::vector<const void*> multi_offsets_;

    // Where a multisampled framebuffer resolves to, and how big, by framebuffer id.
    // The blit runs whenever the target is left, which is the only reason anything
    // above the RHI can sample a target it drew into multisampled.
    struct ResolvePair {
        u32 destFbo = 0;
        u32 width = 0;
        u32 height = 0;
        bool depth = false;
        bool gbuffer = false;
        bool albedo = false;
    };
    std::unordered_map<u32, ResolvePair> framebuffer_resolve_;
    /// Blit a multisampled target into the single-sample one it owns; no-op for
    /// a target that owns none. Called whenever a target is left.
    void resolveFramebuffer(u32 framebufferId);
    /// The framebuffer id a pass is currently drawing into (0 = default).
    u32 current_framebuffer_ = 0;
    /// 0 = unprobed; otherwise GL_MAX_SAMPLES, floored at 1.
    u32 max_samples_ = 0;

    // A readback until it is taken. On WebGL2 the read goes into a pixel-pack buffer behind a fence, so asking for it does not wait for
    // the GPU to finish the frame (glReadPixels into memory waited for the whole scene: seconds a camera preview on a heavy one) and it
    // is Ready once the fence has passed; elsewhere the pixels are read at once and Ready at the first poll.
    struct Readback {
        std::vector<u8> pixels;
        u32 buffer = 0;
        void* fence = nullptr;  // GLsync
        usize size = 0;
    };
    std::unordered_map<u32, Readback> readbacks_;
    /** Reads the bound framebuffer into a pixel-pack buffer behind a fence, the same on WebGL2 and GLES 3. */
    void readIntoBuffer(Readback& readback, u32 w, u32 h);
    /** Shows the frame on native GLES; empty in a browser. See setPresenter. */
    std::function<bool()> presenter_;
    bool screen_pending_present_ = false;
    /** The CPU time the last present ran on this thread (see GfxDevice::presentWorkMs). */
    f32 present_work_ms_ = 0.0f;
    /** A capture booked for the next present (captureNextFrame with a presenter); 0 when none. */
    u32 pending_capture_ = 0;
    u32 pending_capture_w_ = 0;
    u32 pending_capture_h_ = 0;
    /** Reused for the rows of a flipped upload on native GL (FlippedRows). */
    std::vector<u8> upload_scratch_;
    /// The GL objects a readback holds, given back (a lost context's are already gone: @p live false only forgets them).
    void releaseReadback(Readback& readback, bool live);
    u32 next_readback_id_ = 1;

    // 0 = unprobed, 1 = timer queries available, 2 = unavailable.
    int timer_query_state_ = 0;
    bool timer_disjoint_pending_ = false;
    /// The fence after the last frame's work (endFrame); null once it has passed. A GLsync, held untyped as the readbacks hold theirs.
    void* frame_fence_ = nullptr;
};

}  // namespace esengine
