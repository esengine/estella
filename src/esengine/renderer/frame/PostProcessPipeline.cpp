// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PostProcessPipeline.cpp
 * @brief   Post-processing effect chains.
 */

#include "./PostProcessPipeline.hpp"
#include "../RenderOrigin.hpp"
#include "./RenderContext.hpp"
#include "./VoxelGI.hpp"
#include "./DynamicGI.hpp"
#include "../rhi/GfxDevice.hpp"
#include "../store/MaterialConstants.hpp"
#include "../store/MaterialStore.hpp"
#include "../store/LightConstants.hpp"
#include "../rhi/Shader.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"
#include "../../resource/ResourceManager.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../../core/Log.hpp"
#include <algorithm>
#include <cmath>
#include <cstring>

#include "../rhi/GfxEnums.hpp"
#include "../../core/FrameProfiler.hpp"

namespace esengine {

PostProcessPipeline::PostProcessPipeline(GfxDevice& device,
                                         RenderContext& context,
                                         resource::ResourceManager& resourceManager,
                                         rg::RenderGraph& graph)
    : device_(device)
    , context_(context)
    , resourceManager_(resourceManager)
    , graph_(&graph)
    , frameGraph_(&graph) {
}

PostProcessPipeline::PostProcessPipeline(GfxDevice& device,
                                         RenderContext& context,
                                         resource::ResourceManager& resourceManager)
    : device_(device)
    , context_(context)
    , resourceManager_(resourceManager) {
}

PostProcessPipeline::~PostProcessPipeline() {
    if (initialized_) {
        shutdown();
    }
}

void PostProcessPipeline::init(u32 width, u32 height) {
    if (initialized_) return;

    width_ = pool_width_ = width;
    height_ = pool_height_ = height;

    blitShader_ = compileBlit({});
    if (!blitShader_.isValid()) {
        ES_LOG_ERROR("PostProcessPipeline: Failed to create blit shader");
        return;
    }

    applySampleRequest();

    initialized_ = true;
}

/**
 * A variant of blit.esshader, which is the chain's last pass in every mode.
 *
 * No loose non-sampler uniforms, so the DrawParams rewrite has nothing to lift;
 * u_texture seeds via setUniform (GLSL-only, guarded there). ES_LINEAR is not
 * passed here — the parser adds it from the process-global colour space.
 */
resource::ShaderHandle PostProcessPipeline::compileBlit(const std::vector<std::string>& features) {
    const auto target = resourceManager_.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::BLIT);
    const auto handle = resourceManager_.createShader(
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", features, target),
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", features, target),
        /*rewriteLoose=*/false,
        resourceManager_.preferredShaderLanguage(),
        // Linked in the background where the device does (the editor): its first user waits for it or, a draw that can, skips a frame.
        resourceManager_.deferLinks());
    // Its parameters are read as a material's are, off the reflected layout: the block and the texture slot every variant declares.
    if (handle.isValid()) {
        context_.materials().registerLayout(handle, MaterialStore::layoutOf(parsed));
        // The table's sampler is in the program only where the look is (the others do not read it, and the compiler drops it).
        // Seeded once the program has linked: asked here, a variant first needed mid-frame (the depth copy water takes the first
        // time a lake comes into view) held the frame for its link, 20 to 50 ms in the editor, where programs link in the background.
        i32 lutUnit = -1;
        for (const auto& p : parsed.properties) {
            if (p.fromParam && p.name == "u_displayLut" && p.textureUnit >= 0) lutUnit = p.textureUnit;
        }
        if (Shader* compiled = resourceManager_.getShader(handle);
            compiled && compiled->language() == GfxShaderLanguage::GLSL_ES300 && lutUnit >= 0) {
            compiled->whenLinked([lutUnit](Shader& linked) {
                if (!linked.hasUniform("u_displayLut")) return;
                linked.bind();
                linked.setUniform("u_displayLut", lutUnit);
                linked.unbind();
            });
        }
    }
    return handle;
}

void PostProcessPipeline::setViewExposure(f32 ev) {
    view_exposure_ = std::isfinite(ev) ? std::clamp(ev, -10.0f, 10.0f) : 0.0f;
    context_.setViewExposure(view_exposure_);
}

/**
 * The blit the current output transform needs. Compiled on first use rather
 * than at init: a project that never asks for a curve never pays for one.
 */
resource::ShaderHandle PostProcessPipeline::blitVariant(bool upscale, bool pixelArt, OutputTransform transform, bool lut,
                                                        bool intermediate, bool sky) {
    pixelArt = pixelArt && upscale;
    const u32 key = (upscale ? 1u : 0u) | (static_cast<u32>(transform) << 1) | (lut ? 8u : 0u) | (intermediate ? 16u : 0u)
        | (pixelArt ? 32u : 0u) | (sky ? 64u : 0u);
    if (key == 0) return blitShader_;
    if (const auto it = blitVariants_.find(key); it != blitVariants_.end()) return it->second;
    std::vector<std::string> features;
    if (upscale) features.push_back("ES_UPSCALE");
    if (intermediate) features.push_back("ES_COPY_EXACT");
    if (pixelArt) features.push_back("ES_UPSCALE_PIXEL");
    if (transform == OutputTransform::Neutral) features.push_back("ES_TONEMAP_NEUTRAL");
    if (transform == OutputTransform::ACES) features.push_back("ES_TONEMAP");
    if (sky) features.push_back("ES_OUTPUT_SKY");
    if (lut) features.push_back("ES_DISPLAY_LUT");
    const resource::ShaderHandle handle = compileBlit(features);
    if (!handle.isValid()) {
        ES_LOG_ERROR("PostProcessPipeline: the last pass would not compile with upscale={} pixelArt={} curve={} lut={}", upscale, pixelArt,
                     static_cast<u32>(transform), lut);
    }
    blitVariants_[key] = handle;
    return handle;
}

resource::ShaderHandle PostProcessPipeline::outputShader(bool sky) {
    // What the last pass is asked for, and then, where a variant would not compile, less of it: the look first (it is the part a flat frame
    // can do without), then the resampling, then the curve. Never a black frame.
    // The quality setting sharpUpscale: off, a stretched present is one bilinear tap instead of the nine of the sharp filter.
    const bool upscale = presentUpscales() && context_.qualityValues().get(QualityValue::SharpUpscale) > 0.5f;
    if (compositesToScreen()) {
        for (const bool pixelArt : {present_pixel_art_, false}) {
            const auto shader = blitVariant(upscale, pixelArt, OutputTransform::None, false, true);
            if (shader.isValid()) return shader;
        }
        return blitVariant(false, false, OutputTransform::None, false, true);
    }
    const bool lut = displayLutActive();
    const bool pixelArt = present_pixel_art_;
    const struct { bool upscale; bool pixelArt; OutputTransform transform; bool lut; } wants[] = {
        {upscale, pixelArt, output_transform_, lut},
        {upscale, pixelArt, output_transform_, false},
        {upscale, false, output_transform_, false},
        {false, false, output_transform_, false},
        {false, false, OutputTransform::None, false},
    };
    for (const auto& w : wants) {
        if (sky && w.transform != OutputTransform::None) {
            const auto handle = blitVariant(w.upscale, w.pixelArt, w.transform, w.lut, false, true);
            if (handle.isValid()) return handle;
        }
        const resource::ShaderHandle handle = blitVariant(w.upscale, w.pixelArt, w.transform, w.lut);
        if (handle.isValid()) return handle;
    }
    return blitShader_;
}

/**
 * The format this frame committed to — read, never re-derived: begin() and
 * declareChain() both build targets, and a colour-space flip between them would
 * give one frame two formats.
 */
GfxPixelFormat PostProcessPipeline::interFormat() const {
    return frame_format_.effective;
}

/** Take the format decision for the frame about to be built. */
void PostProcessPipeline::commitFormat() {
    frame_format_ = decideHdrFormat(linear_output_, device_.supportsFloatTargets());
}

void PostProcessPipeline::ensureGraph() {
    if (graph_) return;
    // Only the frame-less fallback reaches here; with a frame, graph_ is the
    // frame's from construction and this is a no-op.
    ownedGraph_ = makeUnique<rg::RenderGraph>(device_);
    graph_ = ownedGraph_.get();
    commitFormat();
    if (linear_output_) {
        ES_LOG_INFO("PostProcess intermediates: {}",
                    interFormat() == GfxPixelFormat::RGBA16F ? "RGBA16F (HDR)"
                                                            : "SRGB8_ALPHA8 (LDR linear)");
    }
}

/**
 * The shape every target in a chain has, the one the scene lands in included.
 *
 * Bilinear throughout: Kawase blur samples at half-texel offsets, which under
 * NEAREST land ON texel boundaries whose rounding is backend-dependent (GL and
 * Dawn diverged visibly). LINEAR makes the tap the 2x2 average it means.
 */
rg::TargetDesc PostProcessPipeline::chainTarget(bool withDepth) const {
    rg::TargetDesc desc;
    desc.format = interFormat();
    desc.linearFilter = true;
    desc.depthStencil = withDepth;
    return desc;
}

/**
 * The last target in the chain, which only the blit samples. Bilinear everywhere
 * else for the reason above; here the present decides, because a whole-multiple
 * upscale wants an exact copy and interpolating it blurs a picture that needed
 * no resampling.
 */
rg::TargetDesc PostProcessPipeline::blitSourceTarget(bool withDepth) const {
    rg::TargetDesc desc = chainTarget(withDepth);
    if (presentIsWholeMultiple()) desc.linearFilter = false;
    return desc;
}

void PostProcessPipeline::shutdown() {
    if (!initialized_) return;

    for (auto& pass : passes_) releasePassResources(pass);
    for (auto& pass : screenPasses_) releasePassResources(pass);
    releasePassResources(sky_capture_.copy);
    releasePassResources(cloud_shadow_copy_);
    dropSpareParamUbos();
    cancelSkyCapture();
    sky_capture_.target.reset();
    for (auto& [source, program] : compute_cache_) device_.deleteCompute(program);
    compute_cache_.clear();
    voxel_gis_.clear();
    dynamic_gis_.clear();
    if (compute_view_ubo_ != BufferHandle::Invalid) {
        device_.deleteBuffer(compute_view_ubo_);
        compute_view_ubo_ = BufferHandle::Invalid;
    }
    passes_.clear();
    screenPasses_.clear();
    temporal_.clear();
    feedback_.clear();
    kept_views_.clear();

    auto* device = &device_;
    if (projected_triangle_indices_ != BufferHandle::Invalid && device) {
        device->deleteBuffer(projected_triangle_indices_);
        projected_triangle_indices_ = BufferHandle::Invalid;
    }
    if (screen_quad_vbo_ != BufferHandle::Invalid && device) {
        device->deleteBuffer(screen_quad_vbo_);
        screen_quad_vbo_ = BufferHandle::Invalid;
    }
    if (screen_quad_layout_ != VertexLayoutHandle::Invalid && device) {
        device->deleteVertexLayout(screen_quad_layout_);
        screen_quad_layout_ = VertexLayoutHandle::Invalid;
    }

    ownedGraph_.reset();
    // Back to the frame's, not to none: the frame outlives a shutdown and goes on running its graph,
    // so a pipeline restarted on a graph of its own declares passes nothing executes, and presents black.
    graph_ = frameGraph_;
    screenFBO_.reset();
    sceneResource_ = rg::kNoResource;
    screenCaptureActive_ = false;
    screenFBOCreated_ = false;
    sceneTexture_ = TextureHandle::Invalid;

    if (blitShader_.isValid()) {
        resourceManager_.releaseShader(blitShader_);
    }
    if (copyShader_.isValid()) {
        resourceManager_.releaseShader(copyShader_);
        copyShader_ = resource::ShaderHandle{};
    }
    if (exactCopyShader_.isValid()) {
        resourceManager_.releaseShader(exactCopyShader_);
        exactCopyShader_ = resource::ShaderHandle{};
    }
    if (rgbmShader_.isValid()) {
        resourceManager_.releaseShader(rgbmShader_);
        rgbmShader_ = resource::ShaderHandle{};
    }
    for (auto& shader : copyDepthShader_) {
        if (shader.isValid()) resourceManager_.releaseShader(shader);
        shader = resource::ShaderHandle{};
    }
    if (occlusionDepthShader_.isValid()) {
        resourceManager_.releaseShader(occlusionDepthShader_);
        occlusionDepthShader_ = resource::ShaderHandle{};
    }
    occlusionDepthTried_ = false;
    for (auto* outline : {&outlineShader_, &outlineGroundShader_}) {
        if (outline->isValid()) resourceManager_.releaseShader(*outline);
        *outline = resource::ShaderHandle{};
    }
    for (auto& [key, shader] : blitVariants_) {
        if (shader.isValid()) resourceManager_.releaseShader(shader);
    }
    blitVariants_.clear();
    if (blitParamUbo_ != BufferHandle::Invalid) {
        device_.deleteBuffer(blitParamUbo_);
        blitParamUbo_ = BufferHandle::Invalid;
        blitParamAmount_ = -1.0f;
    }

    initialized_ = false;
    ES_LOG_INFO("PostProcessPipeline shutdown");
}

void PostProcessPipeline::resize(u32 width, u32 height) {
    if (!initialized_) return;
    if (width == width_ && height == height_) return;

    width_ = width;
    height_ = height;

    sceneResource_ = rg::kNoResource;
    // Cameras may alternate target sizes. prepareHistory invalidates a view's
    // buffers when its own history size changes.

    ensureGraph();

}

u32 PostProcessPipeline::addPass(const std::string& name, resource::ShaderHandle shader) {
    PostProcessPass pass;
    pass.name = name;
    pass.shader = shader;
    pass.enabled = true;

    passes_.push_back(pass);
    return static_cast<u32>(passes_.size() - 1);
}

bool PostProcessPipeline::supportsCompute() const { return device_.supportsCompute(); }

bool PostProcessPipeline::runnable(const PostProcessPass& pass) const {
    if (!pass.nativeKind.empty()) return pass.enabled && device_.supportsCompute();
    return pass.enabled && (!pass.isCompute || (device_.supportsCompute() && pass.compute != ComputeHandle::Invalid));
}

bool PostProcessPipeline::programPending(const PostProcessPass& pass) const {
    if (!device_.skipPendingPrograms() || !pass.nativeKind.empty() || pass.isCompute) return false;
    const Shader* shader = resourceManager_.getShader(pass.shader);
    return shader && !device_.programReady(shader->handle());
}

u32 PostProcessPipeline::addNativePass(const std::string& name, const std::string& kind) {
    PostProcessPass pass;
    pass.name = name;
    pass.enabled = true;
    pass.nativeKind = kind;
    passes_.push_back(pass);
    return static_cast<u32>(passes_.size() - 1);
}

u32 PostProcessPipeline::addComputePass(const std::string& name, const std::string& wgsl,
                                         const std::vector<std::string>& params, u32 workgroupX, u32 workgroupY) {
    PostProcessPass pass;
    pass.name = name;
    pass.enabled = true;
    pass.isCompute = true;
    pass.usesComputeDepth = wgsl.find("texture_depth") != std::string::npos;
    pass.computeParams = params;
    pass.workgroupX = std::max(workgroupX, 1u);
    pass.workgroupY = std::max(workgroupY, 1u);
    if (device_.supportsCompute()) {
        auto cached = compute_cache_.find(wgsl);
        if (cached == compute_cache_.end()) {
            std::string log;
            const ComputeHandle program = device_.createCompute(GfxComputeSource{GfxShaderLanguage::WGSL, wgsl.c_str(), "main"}, &log);
            if (program == ComputeHandle::Invalid) {
                ES_LOG_ERROR("PostProcessPipeline: compute pass '{}' did not compile: {}", name, log);
            }
            // A program that failed is remembered as failed, or every camera of every frame would try it again.
            cached = compute_cache_.emplace(wgsl, program).first;
        }
        pass.compute = cached->second;
    }
    passes_.push_back(pass);
    return static_cast<u32>(passes_.size() - 1);
}

/**
 * The device answers what it CAN do; the project says what it SHOULD do. The
 * effective count is the second clamped by the first — a backend must never
 * pick the quality level, or every low-end target inherits whatever its driver
 * happens to allow.
 */
void PostProcessPipeline::applySampleRequest() {
    scene_samples_ = std::clamp(requested_samples_, 1u, device_.maxSamples());
    // A frame with no chain draws straight to the backbuffer, which on a surface
    // the host does not antialias needs the same answer — one setting, both paths.
    device_.setSurfaceSamples(scene_samples_);
}

void PostProcessPipeline::setRequestedSamples(u32 samples) {
    requested_samples_ = samples < 1u ? 1u : samples;
    if (initialized_) applySampleRequest();
}

void PostProcessPipeline::setPassScale(const std::string& passName, f32 scale) {
    if (auto* pass = findPass(passName)) {
        // A pass that draws at zero has no pixels and one that draws above the
        // chain size would resample upward for nothing: neither is a fraction.
        pass->scale = std::clamp(scale, 0.01f, 1.0f);
    }
}

void PostProcessPipeline::setPassContinuesEffect(const std::string& passName) {
    if (auto* pass = findPass(passName)) pass->continuesEffect = true;
}

void PostProcessPipeline::setPassDisplay(const std::string& passName, resource::ShaderHandle shader, resource::ShaderHandle table) {
    auto* pass = findPass(passName);
    if (!pass || !shader.isValid() || !table.isValid()) return;
    pass->display.assign(2, {});
    pass->display[0].name = passName;
    pass->display[0].shader = shader;
    pass->display[1].name = "color-table";
    pass->display[1].shader = table;
}

bool PostProcessPipeline::drawsForDisplay(const PostProcessPass& pass) const {
    // With no curve the colours are flat art's own, and are to come out exactly.
    if (pass.display.size() != 2 || !linear_output_ || output_transform_ == OutputTransform::None || compositesToScreen() || displayLutActive()) return false;
    if (presentUpscales() && (present_pixel_art_ || context_.qualityValues().get(QualityValue::SharpUpscale) > 0.5f)) return false;
    return std::none_of(pass.display.begin(), pass.display.end(), [this](const PostProcessPass& p) {
        return !resourceManager_.getShader(p.shader) || programPending(p);
    });
}

bool PostProcessPipeline::passHasTexture(const PostProcessPass& pass, const char* name) {
    const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
    if (!layout) return false;
    for (const auto& slot : layout->textures) {
        if (slot.name == name) return true;
    }
    return false;
}

bool PostProcessPipeline::passUsesLights(const PostProcessPass& pass) {
    const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
    return layout && layout->usesLights;
}

bool PostProcessPipeline::passIsTemporal(const PostProcessPass& pass) {
    return passHasTexture(pass, "u_history");
}

bool PostProcessPipeline::passIsUpscaler(const PostProcessPass& pass) {
    if (!passIsTemporal(pass)) return false;
    const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
    return layout && layout->find("u_upscale");
}

u64 PostProcessPipeline::feedbackKey(const std::string& passName) const {
    return temporalKey_ * 1000003ull + std::hash<std::string>{}(passName);
}

bool PostProcessPipeline::passesWantGBuffer() {
    if (bypass_) return false;
    for (const auto& pass : passes_) {
        if (!pass.enabled) continue;
        // The voxel GI reads the surface's normal, whatever the effect's shader (it has none).
        if (!pass.nativeKind.empty()) {
            // Measuring (DynamicGI u_skip bit 32): this pass does not ask for the G-buffer, to read what the G-buffer scene costs by itself.
            if (const auto skip = pass.floatUniforms.find("u_skip"); skip != pass.floatUniforms.end() && (static_cast<u32>(skip->second) & 32u)) continue;
            if (device_.supportsCompute()) return true;
            continue;
        }
        const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
        if (layout && layout->usesGBuffer) return true;
    }
    return false;
}

bool PostProcessPipeline::temporalActive() {
    if (!initialized_ || bypass_) return false;
    for (const auto& pass : passes_) {
        if (pass.enabled && passIsTemporal(pass)) return true;
    }
    return false;
}

bool PostProcessPipeline::cameraMotionWanted() {
    if (!initialized_ || bypass_) return false;
    for (const auto& pass : passes_) {
        if (!pass.enabled || !pass.nativeKind.empty() || passIsTemporal(pass)) continue;
        const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
        if (layout && layout->find("u_prevViewProjection0")) return true;
    }
    return false;
}

void PostProcessPipeline::selectView(u64 key) {
    temporalKey_ = key;
    keepView(key);
}

void PostProcessPipeline::forgetCamera(u32 camera) {
    std::erase_if(kept_views_, [&](const auto& entry) {
        const auto& [key, view] = entry;
        if (view.camera != camera) return false;
        temporal_.erase(key);
        feedback_.erase(key);
        voxel_gis_.erase(key);
        dynamic_gis_.erase(key);
        return true;
    });
}

void PostProcessPipeline::settleSize() {
    if (width_ == pool_width_ && height_ == pool_height_) {
        frames_resized_ = 0;
        return;
    }
    if (++frames_resized_ < 2) return;
    if (graph_) graph_->releasePool();
    pool_width_ = width_;
    pool_height_ = height_;
    frames_resized_ = 0;
}

void PostProcessPipeline::ageViews() {
    ++drawn_frames_;
    std::erase_if(kept_views_, [&](const auto& entry) {
        const auto& [key, view] = entry;
        if (drawn_frames_ - view.seen < rg::TargetPool::kIdleTicksBeforeEvict) return false;
        temporal_.erase(key);
        feedback_.erase(key);
        // What a GI has gathered takes many frames to gather again: a camera seldom drawn keeps it (few have one at all).
        return !voxel_gis_.contains(key) && !dynamic_gis_.contains(key);
    });
}

void PostProcessPipeline::trackView(const glm::mat4& viewProjection, u64 key) {
    TemporalState& state = temporal_[key];
    selectView(key);
    state.previous = state.frame > 0 ? viewProjectionFromOrigin(state.current, state.origin) : viewProjection;
    state.current = viewProjection;
    state.origin = renderOrigin();
    ++state.frame;
}

bool PostProcessPipeline::sceneCoverageWanted(bool alreadyTransparent) {
    if (!initialized_ || bypass_) return false;
    for (const auto& pass : passes_) {
        if (!pass.enabled || !pass.nativeKind.empty()) continue;
        if (alreadyTransparent && passHasTexture(pass, "u_sceneCoverageSource")) return true;
        const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
        if (!layout || !layout->find("u_sceneCoverage")) continue;
        if (const auto it = pass.floatUniforms.find("u_panorama"); it != pass.floatUniforms.end() && it->second > 0.001f) continue;
        return true;
    }
    return false;
}

bool PostProcessPipeline::velocityWanted() {
    if (!initialized_ || bypass_ || !device_.supportsFloatTargets()) return false;
    for (const auto& pass : passes_) {
        if (pass.enabled && passHasTexture(pass, "u_velocity")) return true;
    }
    return false;
}

namespace {
/// Van der Corput in @p base: the low-discrepancy sequence a jitter walks the pixel with.
f32 halton(u32 index, u32 base) {
    f32 f = 1.0f, r = 0.0f;
    while (index > 0) {
        f /= static_cast<f32>(base);
        r += f * static_cast<f32>(index % base);
        index /= base;
    }
    return r;
}
/// Samples before the pattern repeats. Eight covers a pixel evenly enough that the
/// accumulated image is stable, and repeats fast enough to settle in a few frames.
constexpr u32 kJitterPhases = 8;
/// The same, when the picture is drawn smaller than it is shown: a pixel of the output is then covered by fewer samples of each frame.
constexpr u32 kUpscaleJitterPhases = 16;
}  // namespace

u32 PostProcessPipeline::jitterPhases() const {
    return presentScales() && (output_vp_w_ > width_ || output_vp_h_ > height_) ? kUpscaleJitterPhases : kJitterPhases;
}

glm::vec2 PostProcessPipeline::beginTemporalView(const glm::mat4& viewProjection, u64 key) {
    TemporalState& state = temporal_[key];
    selectView(key);
    if (state.frame > 0) state.previous = viewProjectionFromOrigin(state.current, state.origin);
    else state.previous = viewProjection;
    state.current = viewProjection;
    state.origin = renderOrigin();
    ++state.frame;
    // A chain that did not write last frame leaves history of a picture this one no
    // longer follows (a camera that was off, a frame the host skipped).
    if (state.writtenFrame + 1 != state.frame || !historyFromPreviousRenderFrame(state)) state.valid = false;
    const u32 phase = (state.frame % jitterPhases()) + 1;
    const f32 jx = halton(phase, 2) - 0.5f;
    const f32 jy = halton(phase, 3) - 0.5f;
    const f32 w = static_cast<f32>(std::max(width_, 1u));
    const f32 h = static_cast<f32>(std::max(height_, 1u));
    state.jitter = {jx * 2.0f / w, jy * 2.0f / h};
    return state.jitter;
}

PostProcessPipeline::TemporalView PostProcessPipeline::peekTemporalView(const glm::mat4& viewProjection,
                                                                        u64 key) const {
    const auto it = temporal_.find(key);
    const u32 frame = it == temporal_.end() ? 0u : it->second.frame;
    TemporalView view;
    view.previous = frame > 0 ? viewProjectionFromOrigin(it->second.current, it->second.origin) : viewProjection;
    // The step beginTemporalView will take next: one frame on, the same phase of the same sequence.
    const u32 phase = ((frame + 1) % jitterPhases()) + 1;
    const f32 w = static_cast<f32>(std::max(width_, 1u));
    const f32 h = static_cast<f32>(std::max(height_, 1u));
    view.jitter = {(halton(phase, 2) - 0.5f) * 2.0f / w, (halton(phase, 3) - 0.5f) * 2.0f / h};
    if (frame > 0) {
        const u32 before = (frame % jitterPhases()) + 1;
        view.previousJitter = {(halton(before, 2) - 0.5f) * 2.0f / w, (halton(before, 3) - 0.5f) * 2.0f / h};
    }
    return view;
}

// The map is drawn for an effect that says how far it reaches (rain, snow): one that only reads it (reflections, keeping the
// ground under a roof dry) borrows it where it is drawn, and does not cost a second picture of the scene by being on alone.
bool PostProcessPipeline::passDrawsCover(const PostProcessPass& pass) {
    if (!passHasTexture(pass, "u_rainCover")) return false;
    const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
    return layout && layout->find("u_shelterRange");
}

bool PostProcessPipeline::coverWanted() {
    if (!initialized_ || bypass_) return false;
    for (const auto& pass : passes_) {
        if (pass.enabled && passDrawsCover(pass)) return true;
    }
    return false;
}

f32 PostProcessPipeline::coverRange() {
    for (const auto& pass : passes_) {
        if (!pass.enabled || !passDrawsCover(pass)) continue;
        if (auto it = pass.floatUniforms.find("u_shelterRange"); it != pass.floatUniforms.end()) {
            return std::max(it->second, 10.0f);
        }
    }
    return 3000.0f;
}

f32 PostProcessPipeline::coverBias() {
    for (const auto& pass : passes_) {
        if (!pass.enabled || !passDrawsCover(pass)) continue;
        if (auto it = pass.floatUniforms.find("u_shelterBias"); it != pass.floatUniforms.end()) return it->second;
        return 40.0f;
    }
    return 40.0f;
}

void PostProcessPipeline::coverDrawn() {
    cover_drawn_.takeSource(device_.deviceSource());
}

rg::ResourceId PostProcessPipeline::declareCover(u32 size) {
    cover_active_ = false;
    if (!graph_) return rg::kNoResource;
    if (!cover_fbo_ || cover_fbo_->getWidth() != size) {
        FramebufferSpec spec;
        spec.width = size;
        spec.height = size;
        spec.colorFormat = GfxPixelFormat::RGBA8;
        spec.depthStencil = true;
        spec.linearFilter = false;
        cover_fbo_ = Framebuffer::create(device_, spec);
        if (!cover_fbo_) {
            ES_LOG_ERROR("PostProcessPipeline: Failed to create the rain cover target");
            return rg::kNoResource;
        }
        static u32 nextCoverSerial = 0;
        cover_serial_ = ++nextCoverSerial;
        cover_drawn_.clear();
    }
    cover_resource_ = graph_->importTarget(cover_fbo_->handle(), size, size, /*output=*/false,
                                           cover_fbo_->getColorAttachment());
    cover_active_ = true;
    cover_last_serial_ = cover_serial_;
    return cover_resource_;
}

rg::ResourceId PostProcessPipeline::declareVelocity() {
    velocity_active_ = false;
    if (!graph_ || !device_.supportsFloatTargets()) return rg::kNoResource;
    const u32 w = std::max(width_, 1u);
    const u32 h = std::max(height_, 1u);
    if (!velocity_fbo_ || velocity_fbo_->getWidth() != w || velocity_fbo_->getHeight() != h) {
        FramebufferSpec spec;
        spec.width = w;
        spec.height = h;
        spec.colorFormat = GfxPixelFormat::RGBA32F;
        spec.depthStencil = true;
        spec.linearFilter = false;
        velocity_fbo_ = Framebuffer::create(device_, spec);
        if (!velocity_fbo_) {
            ES_LOG_ERROR("PostProcessPipeline: Failed to create the motion target");
            return rg::kNoResource;
        }
    }
    velocity_resource_ = graph_->importTarget(velocity_fbo_->handle(), w, h, /*output=*/false,
                                              velocity_fbo_->getColorAttachment());
    velocity_active_ = true;
    return velocity_resource_;
}

bool PostProcessPipeline::passIsHighPrecision(const PostProcessPass& pass) {
    const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
    return layout && layout->highPrecision && device_.supportsFloatTargets();
}

bool PostProcessPipeline::passWritesLight(const PostProcessPass& pass) {
    const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
    return layout && layout->lightOnly;
}

PostProcessPipeline::TemporalState* PostProcessPipeline::prepareHistory(TemporalState& state,
                                                                         u32 w, u32 h,
                                                                         GfxPixelFormat format) {
    w = std::max(w, 1u);
    h = std::max(h, 1u);
    if (state.history[0] && state.width == w && state.height == h
        && state.format == format) {
        return &state;
    }
    for (auto& fbo : state.history) {
        FramebufferSpec spec;
        spec.colorFormat = format;
        spec.width = w;
        spec.height = h;
        spec.depthStencil = false;
        // The reprojected read lands between texels, so it wants the filter.
        spec.linearFilter = true;
        fbo = Framebuffer::create(device_, spec);
        if (!fbo) {
            ES_LOG_ERROR("PostProcessPipeline: Failed to create a temporal history target");
            state.history[0].reset();
            state.history[1].reset();
            return nullptr;
        }
    }
    state.width = w;
    state.height = h;
    state.format = format;
    state.valid = false;
    return &state;
}

void PostProcessPipeline::encodeRgbm() {
    if (!rgbmShader_.isValid()) {
        rgbmShader_ = compileBlit({"ES_RGBM"});
        if (!rgbmShader_.isValid()) { ES_LOG_ERROR("PostProcessPipeline: the RGBM pack would not compile"); return; }
    }
    Shader* shader = resourceManager_.getShader(rgbmShader_);
    if (!shader) return;
    applyPassPipeline(*shader);
    if (shader->hasUniform("u_texture")) shader->setUniform("u_texture", 0);
    shader->commitParams();
    bindBlitInputs(rgbmShader_);
    drawScreenQuad();
}

void PostProcessPipeline::cancelSkyCapture() {
    SkyCapture& c = sky_capture_;
    if (c.readback != ReadbackHandle::Invalid) device_.discardReadback(c.readback);
    c.readback = ReadbackHandle::Invalid;
    c.state = SkyCapture::State::Idle;
    c.pixels.clear();
}

void PostProcessPipeline::requestSkyCapture(const std::string& passName, u32 width, u32 height) {
    cancelSkyCapture();
    if (passName.empty()) return;
    sky_capture_.pass = passName;
    sky_capture_.width = std::clamp(width, 4u, 512u);
    sky_capture_.height = std::clamp(height, 2u, 256u);
    sky_capture_.state = SkyCapture::State::Requested;
}

i32 PostProcessPipeline::pollSkyCapture() {
    SkyCapture& c = sky_capture_;
    switch (c.state) {
        case SkyCapture::State::Idle: return 2;
        case SkyCapture::State::Requested: return 0;
        case SkyCapture::State::Drawn:
            c.readback = c.target ? device_.requestReadback(c.target->handle(), c.width, c.height) : ReadbackHandle::Invalid;
            if (c.readback == ReadbackHandle::Invalid) { c.state = SkyCapture::State::Idle; return 2; }
            c.state = SkyCapture::State::Reading;
            [[fallthrough]];
        case SkyCapture::State::Reading: {
            const GfxReadbackStatus status = device_.pollReadback(c.readback);
            if (status == GfxReadbackStatus::Pending) return 0;
            if (status == GfxReadbackStatus::Ready) {
                c.pixels.resize(static_cast<usize>(c.width) * c.height * 4);
                if (device_.takeReadback(c.readback, c.pixels.data(), c.pixels.size())) {
                    c.readback = ReadbackHandle::Invalid;
                    c.state = SkyCapture::State::Idle;
                    return 1;
                }
            }
            cancelSkyCapture();
            return 2;
        }
    }
    return 2;
}

void PostProcessPipeline::declareSkyCapture(const PostProcessPass& pass, rg::ResourceId input, rg::ResourceId effectInput) {
    SkyCapture& c = sky_capture_;
    if (!c.target || c.target->getSpecification().width != c.width || c.target->getSpecification().height != c.height) {
        FramebufferSpec spec;
        spec.colorFormat = GfxPixelFormat::RGBA8;
        spec.width = c.width;
        spec.height = c.height;
        spec.depthStencil = false;
        spec.linearFilter = true;
        c.target = Framebuffer::create(device_, spec);
        if (!c.target) {
            ES_LOG_ERROR("PostProcessPipeline: could not make the sky capture target");
            c.state = SkyCapture::State::Idle;
            return;
        }
    }
    // The pass's shader and settings, its own parameter buffer kept.
    const BufferHandle ubo = c.copy.paramUbo;
    c.copy = pass;
    c.copy.paramUbo = ubo;
    c.copy.name = pass.name + "_skyCapture";
    c.copy.temporal = false;
    c.copy.feedback = false;
    c.copy.earlierInputs.clear();
    c.copy.floatUniforms["u_skyCapture"] = 1.0f;
    c.copy.paramDirty = true;

    rg::PassDesc node;
    node.name = c.copy.name;
    node.reads = {input, effectInput};
    node.keep = true;
    node.write = graph_->importTarget(c.target->handle(), c.width, c.height, /*output=*/false, c.target->getColorAttachment());
    node.execute = [this](const rg::PassContext& ctx) {
        renderPass(sky_capture_.copy, ctx);
        sky_capture_.state = SkyCapture::State::Drawn;
    };
    graph_->addPass(std::move(node));
}

const PostProcessPass* PostProcessPipeline::cloudShadowCaster(CloudShadowSettings& settings) const {
    for (const PostProcessPass& pass : passes_) {
        // A caster whose program is still compiling casts nothing yet, as its effect draws nothing yet.
        if (!pass.enabled || programPending(pass)) continue;
        const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
        if (!layout || !layout->find("u_cloudShadowPass")) continue;
        // What the pass was set to, else what its shader declares.
        const auto value = [&](const char* name, f32 fallback) {
            if (auto it = pass.floatUniforms.find(name); it != pass.floatUniforms.end()) return it->second;
            if (const MaterialParamSlot* slot = layout->find(name)) return slot->defaults[0];
            return fallback;
        };
        if (value("u_castCloudShadows", 0.0f) < 0.5f) continue;
        if (layout->find("u_cloudShadow") && value("u_cloudShadow", 0.0f) <= 0.001f) continue;
        settings.extentKm = std::max(value("u_cloudShadowExtentKm", 16.0f), 0.1f);
        settings.unitsPerKm = layout->find("u_unitsPerKm") ? std::max(value("u_unitsPerKm", 0.0f), 0.0f) : 0.0f;
        settings.cameraRelative = layout->find("u_planetRadius") && value("u_planetRadius", 0.0f) > 0.0f;
        settings.layerHeights = glm::vec4(0.0f);
        if (layout->find("u_layeredCloudShadow") && value("u_layeredCloudShadow", 0.0f) > 0.5f) {
            const f32 lower = value("u_cloudBase", 0.0f);
            const f32 upper = value("u_cloud2Base", 0.0f);
            settings.layerHeights = {lower, lower + value("u_cloudThickness", 0.0f),
                                     upper, upper + value("u_cloud2Thickness", 0.0f)};
            settings.altitudeKm = value("u_altitude", 0.0f);
            // The stock shader receives the same centre split into high and low floats.
            settings.planetCentre = glm::dvec3(value("u_planetX", 0.0f), value("u_planetY", 0.0f), value("u_planetZ", 0.0f))
                                  + glm::dvec3(value("u_planetXLow", 0.0f), value("u_planetYLow", 0.0f), value("u_planetZLow", 0.0f));
        }
        return &pass;
    }
    return nullptr;
}

bool PostProcessPipeline::cloudShadowInputs(CloudShadowInputs& out) const {
    CloudShadowSettings settings;
    const PostProcessPass* caster = cloudShadowCaster(settings);
    if (!caster) return false;
    out = {};
    // Summed per entry, so the answer does not depend on the order a map walks its entries in.
    u64 sum = std::hash<u32>{}(static_cast<u32>(caster->shader.id()));
    const auto add = [&sum](const std::string& name, const void* bytes, usize size) {
        u64 h = std::hash<std::string>{}(name);
        const auto* b = static_cast<const u8*>(bytes);
        for (usize i = 0; i < size; ++i) h = (h ^ b[i]) * 1099511628211ull;
        sum += h * 0x9E3779B97F4A7C15ull + (h >> 29);
    };
    for (const auto& [name, v] : caster->floatUniforms) {
        if (name == "u_cloudDriftX") { out.drift.x = v; continue; }
        if (name == "u_cloudDriftZ") { out.drift.y = v; continue; }
        if (name == "u_cloud2DriftX") { out.drift2.x = v; continue; }
        if (name == "u_cloud2DriftZ") { out.drift2.y = v; continue; }
        if (name == "u_cloudEvolve") { out.evolve = v; continue; }
        // What weather eases from one value to the next, a little every frame.
        if (name == "u_overcast") { out.weather.x = v; continue; }
        if (name == "u_clouds") { out.weather.y = v; continue; }
        if (name == "u_cloud2Coverage") { out.weather.z = v; continue; }
        add(name, &v, sizeof(v));
    }
    for (const auto& [name, v] : caster->vec4Uniforms) add(name, &v, sizeof(v));
    for (const auto& [name, id] : caster->textureUniforms) add(name, &id, sizeof(id));
    out.params = sum;
    return true;
}

void PostProcessPipeline::drawCloudShadow(const glm::mat4& inverse, const glm::vec4& rect, const rg::PassContext& ctx) {
    CloudShadowSettings settings;
    const PostProcessPass* caster = cloudShadowCaster(settings);
    if (!caster) return;
    // The pass's shader and settings, its own parameter buffer kept, as the sky capture's copy is.
    const BufferHandle ubo = cloud_shadow_copy_.paramUbo;
    cloud_shadow_copy_ = *caster;
    cloud_shadow_copy_.paramUbo = ubo;
    cloud_shadow_copy_.name = caster->name + "_cloudShadow";
    cloud_shadow_copy_.temporal = false;
    cloud_shadow_copy_.feedback = false;
    cloud_shadow_copy_.earlierInputs.clear();
    cloud_shadow_copy_.floatUniforms["u_cloudShadowPass"] = 1.0f;
    for (int c = 0; c < 4; ++c) {
        cloud_shadow_copy_.vec4Uniforms["u_cloudShadowInv" + std::to_string(c)] = glm::vec4(inverse[c]);
    }
    cloud_shadow_copy_.vec4Uniforms["u_cloudShadowRect"] = rect;
    const MaterialUniformLayout* layout = context_.materials().layoutFor(caster->shader);
    if (layout && layout->find("u_cloudShadowGrid")) {
        // Recover the snapped texel grid from the light projection. Wrap it
        // before passing it to the GPU so large world coordinates keep their phase.
        constexpr f64 period = 256.0;
        const f64 side = static_cast<f64>(ctx.width) * rect.z;
        const f64 halfSide = 0.5 * side;
        const glm::dvec3 center = renderOrigin() + glm::dvec3(inverse[3]);
        const auto firstTexel = [&](const glm::dvec3& axis) {
            const f64 first = glm::dot(center, axis) / glm::dot(axis, axis) * halfSide - halfSide;
            return static_cast<f32>(std::fmod(std::round(first), period));
        };
        cloud_shadow_copy_.vec4Uniforms["u_cloudShadowGrid"] = {
            firstTexel(glm::dvec3(inverse[0])), firstTexel(glm::dvec3(inverse[1])),
            static_cast<f32>(side), static_cast<f32>(period),
        };
    }
    cloud_shadow_copy_.paramDirty = true;
    drawing_cloud_shadow_ = true;
    // Nothing of a scene on the input units either: the pass reads none, and the last bound may be a target of this frame's.
    device_.bindTexture(0, TextureHandle::Invalid);
    device_.bindTexture(1, TextureHandle::Invalid);
    renderPass(cloud_shadow_copy_, ctx);
    drawing_cloud_shadow_ = false;
}

bool PostProcessPipeline::drawMaterialThrough(u32 material, u32 shader,
                                              const std::vector<std::pair<std::string, glm::vec4>>& overrides, u32 scratch) {
    const resource::ShaderHandle handle(shader);
    Shader* program = resourceManager_.getShader(handle);
    if (!program) return false;
    applyPassPipeline(*program);
    // Nothing of a scene on the units a fullscreen program declares: a bake reads none, and the last bound may be this frame's target.
    device_.bindTexture(0, TextureHandle::Invalid);
    device_.bindTexture(1, TextureHandle::Invalid);
    device_.bindTexture(kSceneDepthUnit, TextureHandle::Invalid);
    device_.bindTexture(kGBufferUnit, TextureHandle::Invalid);
    if (!context_.materials().bindThrough(material, handle, overrides, scratch)) return false;
    drawScreenQuad();
    return true;
}

bool PostProcessPipeline::canDrawMaterialOver(u32 material) {
    const resource::ShaderHandle handle = context_.materials().shaderOf(material);
    Shader* program = handle.isValid() ? resourceManager_.getShader(handle) : nullptr;
    return program && context_.materials().layoutFor(handle) && device_.programReady(program->handle());
}

bool PostProcessPipeline::drawMaterialOver(u32 material) {
    const resource::ShaderHandle handle = context_.materials().shaderOf(material);
    Shader* program = handle.isValid() ? resourceManager_.getShader(handle) : nullptr;
    if (!program) return false;
    applyPassPipeline(*program, /*over=*/true);
    if (program->language() == GfxShaderLanguage::GLSL_ES300 && program->hasUniform("u_texture")) {
        program->setUniform("u_texture", 0);
    }
    device_.bindTexture(1, TextureHandle::Invalid);
    device_.bindTexture(kSceneDepthUnit, TextureHandle::Invalid);
    device_.bindTexture(kGBufferUnit, TextureHandle::Invalid);
    context_.materials().bindForDraw(material);
    drawScreenQuad();
    return true;
}

void PostProcessPipeline::releasePassResources(PostProcessPass& pass) {
    for (auto& part : pass.display) releasePassResources(part);
    if (pass.skyGeometryUbo != BufferHandle::Invalid) {
        device_.deleteBuffer(pass.skyGeometryUbo);
        pass.skyGeometryUbo = BufferHandle::Invalid;
    }
    if (pass.paramUbo != BufferHandle::Invalid) {
        device_.deleteBuffer(pass.paramUbo);
        pass.paramUbo = BufferHandle::Invalid;
        pass.paramUboBytes = 0;
    }
}

BufferHandle PostProcessPipeline::takeParamUbo(u32 bytes, const void* data) {
    const usize end = spare_param_ubos_.size();
    usize reuse = end;
    bool unchanged = false;
    for (usize i = 0; i < end; ++i) {
        if (spare_param_ubos_[i].bytes != bytes) continue;
        if (reuse == end) reuse = i;
        if (device_.retainedUniformEquals(spare_param_ubos_[i].handle, data, bytes)) {
            reuse = i;
            unchanged = true;
            break;
        }
    }
    if (reuse == end) {
        return device_.createBuffer({GfxBufferUsage::Uniform, bytes, /*dynamic=*/true}, GfxContent::retained(), data);
    }
    const BufferHandle handle = spare_param_ubos_[reuse].handle;
    spare_param_ubos_[reuse] = spare_param_ubos_.back();
    spare_param_ubos_.pop_back();
    if (!unchanged) device_.updateBuffer(handle, 0, data, bytes);
    return handle;
}

void PostProcessPipeline::dropSpareParamUbos() {
    for (const SpareParamUbo& spare : spare_param_ubos_) device_.deleteBuffer(spare.handle);
    spare_param_ubos_.clear();
}

void PostProcessPipeline::setPassUniformFloat(const std::string& passName,
                                               const std::string& uniform, f32 value) {
    if (auto* pass = findPass(passName)) {
        pass->floatUniforms[uniform] = value;
        pass->paramDirty = true;
    }
}

bool PostProcessPipeline::setPassUniformFloats(const std::string& passName, const std::string& names,
                                              const f32* values, u32 count) {
    auto* pass = findPass(passName);
    if (!pass || !values || count == 0 || std::count(names.begin(), names.end(), '\n') != count - 1) return false;
    usize start = 0;
    for (u32 i = 0; i < count; ++i) {
        const usize end = names.find('\n', start);
        pass->floatUniforms.insert_or_assign(names.substr(start, end - start), values[i]);
        if (end != std::string::npos) start = end + 1;
    }
    pass->paramDirty = true;
    return true;
}

void PostProcessPipeline::setPassTexture(const std::string& passName,
                                          const std::string& uniform, u32 glTextureId) {
    auto* pass = findPass(passName);
    if (!pass) return;
    for (auto& [name, id] : pass->textureUniforms) {
        if (name == uniform) { id = glTextureId; return; }
    }
    pass->textureUniforms.emplace_back(uniform, glTextureId);
}

void PostProcessPipeline::setPassUniformVec4(const std::string& passName,
                                              const std::string& uniform,
                                              const glm::vec4& value) {
    if (auto* pass = findPass(passName)) {
        pass->vec4Uniforms[uniform] = value;
        pass->paramDirty = true;
    }
}

const PostProcessPass* PostProcessPipeline::getPass(u32 index) const {
    if (index >= passes_.size()) return nullptr;
    return &passes_[index];
}

const PostProcessPass* PostProcessPipeline::getPass(const std::string& name) const {
    for (const auto& pass : passes_) {
        if (pass.name == name) {
            return &pass;
        }
    }
    return nullptr;
}

PostProcessPass* PostProcessPipeline::findPass(const std::string& name) {
    for (auto& pass : passes_) {
        if (pass.name == name) {
            return &pass;
        }
    }
    return nullptr;
}

void PostProcessPipeline::ensureScreenQuad() {
    if (screen_quad_layout_ != VertexLayoutHandle::Invalid) return;

    // One fullscreen triangle (position + uv), drawn non-indexed.
    f32 vertices[] = {
        -1.0f, -1.0f,  0.0f, 0.0f,
         3.0f, -1.0f,  2.0f, 0.0f,
        -1.0f,  3.0f,  0.0f, 2.0f,
    };
    screen_quad_vbo_ = device_.createBuffer(
        {GfxBufferUsage::Vertex, static_cast<u32>(sizeof(vertices)), /*dynamic=*/false},
        GfxContent::retained(), vertices);

    VertexLayoutDesc desc;
    desc.attributeCount = 2;
    desc.strides[0] = 4 * sizeof(f32);
    desc.attributes[0] = {0, 2, GfxDataType::Float, false, 0, 0};
    desc.attributes[1] = {1, 2, GfxDataType::Float, false, 2 * sizeof(f32), 0};
    screen_quad_layout_ = device_.createVertexLayout(desc);
}

void PostProcessPipeline::drawScreenQuad() {
    device_.setVertexBuffer(0, screen_quad_vbo_, 0);
    device_.setIndexBuffer(BufferHandle::Invalid);
    device_.drawArrays(0, 3);
}

bool PostProcessPipeline::drawProjectedMaterial(u32 material, u32 instances, u32 scratch, const glm::vec4& sun,
                               const glm::vec4& receiverWindow, TextureHandle receiverDepth, TextureHandle movingDepth) {
    const auto ref = context_.materials().shaderOf(material);
    Shader* shader = resourceManager_.getShader(ref);
    const auto* layout = context_.materials().layoutFor(ref);
    if (!shader || !layout) return false;
    if (projected_triangle_indices_ == BufferHandle::Invalid) {
        const u16 triangle[] = {0, 1, 2};
        projected_triangle_indices_ = device_.createBuffer({GfxBufferUsage::Index, sizeof(triangle), false},
                                                           GfxContent::retained(), triangle);
        if (projected_triangle_indices_ == BufferHandle::Invalid) return false;
    }
    applyPassPipeline(*shader, false, true);
    // The shadow shader packs z * 0.5 + 0.5 on every device. Expand a
    // zero-to-one device's upper half before using it as optical depth.
    const f32 nearClip = clipDepthNearZ(device_.clipDepthRange());
    const glm::vec4 receiverEncoding(receiverDepth != TextureHandle::Invalid ? 1.0f : 0.0f,
                                     2.0f + nearClip, -1.0f - nearClip, 0.0f);
    if (!context_.materials().bindThrough(material, ref, {{"u_bakeSun", sun}, {"u_bakeReceiverWindow", receiverWindow},
                                                        {"u_bakeReceiverEncoding", receiverEncoding}}, scratch)) return false;
    device_.setVertexBuffer(0, screen_quad_vbo_, 0);
    if (receiverDepth != TextureHandle::Invalid) {
        if (const auto* slot = layout->findTexture("u_bakeReceiverDepth")) device_.bindTexture(slot->unit, receiverDepth);
    }
    if (movingDepth != TextureHandle::Invalid) {
        if (const auto* slot = layout->findTexture("u_bakeMovingDepth")) device_.bindTexture(slot->unit, movingDepth);
    }
    device_.setIndexBuffer(projected_triangle_indices_);
    device_.drawElementsInstanced(3, GfxDataType::UnsignedShort, 0, instances);
    return true;
}

void PostProcessPipeline::applyPassPipeline(const Shader& shader, bool over, bool additive) {
    ensureScreenQuad();
    // Fullscreen passes overwrite every pixel: no blend, no depth, no stencil. The one exception is the present of a
    // camera that keeps the colour under it, which lays its picture over by coverage. The capture was cleared to
    // transparent, so its colour is already weighted by its alpha (a resolve averages both): premultiplied.
    PipelineDesc desc{};
    desc.program = shader.handle();
    desc.vertexLayout = screen_quad_layout_;
    desc.blendEnabled = over || additive;
    if (additive) desc.blend = BlendMode::PmaAdditive;
    else if (over) desc.blend = BlendMode::PremultipliedAlpha;
    desc.depthTest = false;
    desc.depthWrite = false;
    device_.setPipeline(device_.createPipeline(desc));
}

FramebufferHandle PostProcessPipeline::currentSceneFBO() const {
    if (inFrame_ && graph_) return graph_->framebufferOf(sceneResource_);
    if (screenCaptureActive_ && screenFBOCreated_) return screenFBO_->handle();
    return FramebufferHandle::Default;
}

void PostProcessPipeline::begin(const f32* clearColor) {
    if (!isEngaged() || inFrame_) return;

    ensureGraph();
    if (!graph_) return;

    // The frame's format is taken HERE, before its first resource exists, and
    // every target built between here and end() reads it. A policy flip lands on
    // the next frame rather than halfway through this one.
    commitFormat();

    // The graph opens HERE and not at end(), because the scene target is its
    // first resource and the scene is drawn before any pass can be declared.
    graph_->begin(width_, height_);
    // With no pass to run, the blit samples the scene target itself, so the
    // present's filter is the one that applies to it.
    const bool sceneIsBlitSource = bypass_ || passes_.empty();
    // A depth reader needs the attachment even before the first mesh finishes
    // loading. Visibility in an earlier frame cannot tell us that it is safe to omit.
    const bool wantsGBuffer = passesWantGBuffer();
    scene_has_depth_ = scene_needs_depth_ || wantsGBuffer || (!sceneIsBlitSource &&
        std::any_of(passes_.begin(), passes_.end(), [&](const PostProcessPass& pass) {
            const auto* layout = pass.enabled ? context_.materials().layoutFor(pass.shader) : nullptr;
            return layout && layout->readsSceneDepth;
        }));
    // The surface record needs the scene's depth to test against and to be read beside, so a frame
    // with no depth has no use for one.
    scene_gbuffer_ = wantsGBuffer;
    scene_packed_ = (!clearColor || clearColor[3] >= 1.0f) && packsSceneColor();
    inFrame_ = openSceneTarget(clearColor);
}

bool PostProcessPipeline::packsSceneColor() {
    return context_.qualityValues().get(QualityValue::PackedSceneColor) > 0.5f && interFormat() == GfxPixelFormat::RGBA16F
        && device_.supportsPackedFloatTargets() && scene_samples_ == 1 && !scene_gbuffer_ && !sceneCoverageWanted();
}

void PostProcessPipeline::settleSceneFormat(bool opaqueClear) {
    if (!inFrame_ || !scene_packed_ || opaqueClear) return;
    scene_packed_ = false;
    inFrame_ = openSceneTarget(nullptr);
}

bool PostProcessPipeline::openSceneTarget(const f32* clearColor) {
    const bool sceneIsBlitSource = bypass_ || passes_.empty();
    rg::TargetDesc sceneDesc =
        sceneIsBlitSource ? blitSourceTarget(scene_has_depth_) : chainTarget(scene_has_depth_);
    if (scene_packed_) sceneDesc.format = GfxPixelFormat::R11G11B10F;
    // The only target geometry is rasterised into, so the only one with edges.
    // Every other target in the chain is a fullscreen pass and stays at one
    // sample. Gate: check-postfx-aa.
    sceneDesc.samples = scene_samples_;
    sceneDesc.gbuffer = scene_gbuffer_;
    sceneResource_ = graph_->createExternalTarget(sceneDesc);
    if (sceneResource_ == rg::kNoResource) {
        ES_LOG_ERROR("PostProcessPipeline: no scene target this frame");
        return false;
    }

    RenderPassDesc pass{graph_->framebufferOf(sceneResource_),
                        /*clearColor=*/true, /*clearDepth=*/true};
    if (clearColor) {
        for (int i = 0; i < 4; ++i) pass.clearColorValue[i] = clearColor[i];
        if (linear_output_) {
            // Authored sRGB -> linear; the sRGB attachment re-encodes on store.
            for (int i = 0; i < 3; ++i) {
                const f32 v = pass.clearColorValue[i];
                pass.clearColorValue[i] =
                    v <= 0.04045f ? v / 12.92f : std::pow((v + 0.055f) / 1.055f, 2.4f);
            }
        }
    }
    device_.beginRenderPass(pass);
    device_.setViewport(0, 0, width_, height_);
    return true;
}

bool PostProcessPipeline::supportsLogarithmicSceneDepth() const {
    if (!scene_has_depth_) return false;
    if (bypass_) return true;
    return std::ranges::all_of(passes_, [this](const PostProcessPass& pass) {
        if (!pass.enabled) return true;
        if (pass.nativeKind == "voxelGI" || pass.nativeKind == "dynamicGI") return true;
        if (pass.isCompute) return !pass.usesComputeDepth;
        const auto* layout = context_.materials().layoutFor(pass.shader);
        return layout && (!layout->readsSceneDepth || layout->readsLogarithmicSceneDepth);
    });
}

SceneDistanceFog PostProcessPipeline::sceneDistanceFog() const {
    if (!inFrame_ || bypass_ || !scene_has_depth_ || scene_samples_ <= 1
        || background_sky_
        || device_.clipDepthRange() != ClipDepthRange::MinusOneToOne) return {};

    const auto first = std::find_if(passes_.begin(), passes_.end(),
                                   [this](const PostProcessPass& pass) { return runnable(pass); });
    if (first == passes_.end() || first->name != "distanceFog" || programPending(*first)) return {};

    // This texture names the scene before any colour effects. Keep it raw for
    // passes that read through to it behind their regular chain input.
    for (auto next = first + 1; next != passes_.end(); ++next) {
        if (!runnable(*next)) continue;
        const auto* consumerLayout = context_.materials().layoutFor(next->shader);
        if (consumerLayout && consumerLayout->findTexture("u_sceneColor")) return {};
    }

    // The coverage flag identifies the volume path that shades the scene before
    // laying sky under it. A colour effect ahead of fog keeps the fullscreen path.
    const auto* layout = context_.materials().layoutFor(first->shader);
    if (!layout || !layout->find("u_fogCoverage")) return {};
    const auto value = [&](const char* name) {
        const auto it = first->floatUniforms.find(name);
        if (it != first->floatUniforms.end()) return it->second;
        const auto* param = layout->find(name);
        return param ? param->defaults[0] : 0.0f;
    };
    if (value("u_fogCoverage") < 0.5f) return {};
    SceneDistanceFog fog;
    fog.range = {value("u_fogNear"), value("u_fogFar"), value("u_intensity"), 0.0f};
    if (const auto it = first->vec4Uniforms.find("u_fogColor"); it != first->vec4Uniforms.end()) {
        fog.color = it->second;
    } else if (const auto* param = layout->find("u_fogColor")) {
        fog.color = glm::vec4(param->defaults[0], param->defaults[1], param->defaults[2], param->defaults[3]);
    }
    return fog;
}

const PostProcessPass* PostProcessPipeline::sceneHeightFogPass() const {
    if (!inFrame_ || bypass_ || !scene_has_depth_) return nullptr;
    // A marched light puts fog_volume ahead of the composite.
    const auto first = std::find_if(passes_.begin(), passes_.end(), [this](const PostProcessPass& pass) { return runnable(pass); });
    if (first == passes_.end() || first->name != "fog_composite") return nullptr;
    const auto asked = first->floatUniforms.find("u_sceneFog");
    if (asked == first->floatUniforms.end() || asked->second < 0.5f) return nullptr;
    for (auto next = first + 1; next != passes_.end(); ++next) {
        if (!runnable(*next)) continue;
        const auto* consumer = context_.materials().layoutFor(next->shader);
        if (consumer && consumer->findTexture("u_sceneColor")) return nullptr;
    }
    return &*first;
}

bool PostProcessPipeline::sceneHeightFogPossible() const { return sceneHeightFogPass() != nullptr; }

glm::dvec3 PostProcessPipeline::sceneHeightFogAir() const {
    const PostProcessPass* pass = sceneHeightFogPass();
    const auto* layout = pass ? context_.materials().layoutFor(pass->shader) : nullptr;
    if (!layout) return glm::dvec3(0.0);
    const auto value = [&](const char* name) -> f64 {
        if (const auto it = pass->floatUniforms.find(name); it != pass->floatUniforms.end()) return it->second;
        const auto* param = layout->find(name);
        return param ? param->defaults[0] : 0.0f;
    };
    return {value("u_density") * value("u_maxOpacity"), value("u_heightFalloff"), value("u_baseHeight") + value("u_fogBaseHeightLow")};
}

bool PostProcessPipeline::sceneHeightFogOnSky() const {
    const PostProcessPass* pass = sceneHeightFogPass();
    if (!pass) return false;
    const auto it = pass->floatUniforms.find("u_skyFog");
    return it == pass->floatUniforms.end() || it->second > 0.0f;
}

std::pair<SceneDistanceFog, SceneHeightFog> PostProcessPipeline::sceneHeightFog(const LightConstants& lights, const glm::vec4& camera,
                                                                                const glm::dvec3& renderOrigin, bool linear, bool backdropDrawn) const {
    const PostProcessPass* pass = sceneHeightFogPass();
    const auto* layout = pass ? context_.materials().layoutFor(pass->shader) : nullptr;
    if (!layout || camera.w < 0.5f) return {};
    const auto value = [&](const char* name) {
        if (const auto it = pass->floatUniforms.find(name); it != pass->floatUniforms.end()) return it->second;
        const auto* param = layout->find(name);
        return param ? param->defaults[0] : 0.0f;
    };
    const auto colour = [&](const char* name) {
        glm::vec3 c(0.0f);
        if (const auto it = pass->vec4Uniforms.find(name); it != pass->vec4Uniforms.end()) c = glm::vec3(it->second);
        else if (const auto* param = layout->find(name)) c = {param->defaults[0], param->defaults[1], param->defaults[2]};
        // srgbToLinear, as the shaders write it.
        if (linear) c = glm::mix(c / 12.92f, glm::pow((glm::max(c, 0.0f) + 0.055f) / 1.055f, glm::vec3(2.4f)), glm::step(glm::vec3(0.04045f), c));
        return c;
    };
    // The picture's empty pixels are fogged as sky: only a sky or a backdrop that is drawn can take it here.
    const f32 skyFog = value("u_skyFog");
    if (value("u_planetRadius") > 0.0f || value("u_volumetric") > 0.0f || (skyFog > 0.0f && !background_sky_ && !backdropDrawn)) return {};

    glm::vec3 sun(0.0f), sunColor(0.0f);
    const i32 slot = static_cast<i32>(lights.shadowParams.z) - 1;
    const bool shining = slot >= 0;
    f32 strength = 0.0f;
    if (shining) {
        const GpuLight& light = lights.lights[slot];
        sun = -glm::normalize(glm::vec3(light.posDir.x, light.posDir.y, light.posDir.w));
        sunColor = glm::vec3(light.color);
        strength = std::clamp(light.color.a, 0.0f, 8.0f) * 0.5f;
    }
    const bool follow = value("u_followSun") > 0.5f && shining;
    // skySunHorizonWeight and skySunVisibility (sdk/src/postprocess/sources/shared.ts).
    f32 horizon = value("u_skyHorizonWeight");
    if (!shining) {
        horizon = value("u_skyHorizonFallbackWeight");
    } else if (const f32 aligned = value("u_skyHorizonAlignedWeight"); aligned > 0.0f) {
        const glm::vec3 authored{value("u_skyHorizonSunX"), value("u_skyHorizonSunY"), value("u_skyHorizonSunZ")};
        if (glm::all(glm::lessThanEqual(glm::abs(sun - authored), glm::vec3(1e-5f)))) horizon = aligned;
    }
    if (!follow) {
        const f32 az = glm::radians(value("u_sunAzimuth")), el = glm::radians(value("u_sunElevation"));
        sun = {std::cos(el) * std::sin(az), std::sin(el), std::cos(el) * std::cos(az)};
    }
    f32 visible = 1.0f;
    if (horizon > 0.0f) {
        const f32 height = glm::dot(sun, glm::vec3(value("u_skyUpX"), value("u_skyUpY"), value("u_skyUpZ")));
        visible = glm::mix(1.0f, glm::smoothstep(value("u_skyHorizonMin"), value("u_skyHorizonMax"), height), horizon);
    }
    const glm::vec3 sunlight = sunColor * strength;
    const f32 peak = std::max({sunlight.r, sunlight.g, sunlight.b});

    glm::vec3 fog = colour("u_fogColor");
    if (const f32 skyLit = value("u_skyLit"); skyLit > 0.0f) {
        const glm::vec3 irradiance = glm::vec3(lights.ambient) + 0.5f * glm::vec3(lights.ambientGround)
            + 0.282095f * glm::vec3(lights.envIrradiance[0]) * glm::vec3(lights.envTint);
        fog = glm::mix(fog, fog * glm::max(irradiance, glm::vec3(0.0f)), skyLit);
    }
    const f32 authored = value("u_followSun") > 0.5f && value("u_requireSceneSun") > 0.5f ? 0.0f : 1.0f;
    SceneDistanceFog range;
    range.range = {value("u_startDistance"), glm::mix(visible, 1.0f - horizon, value("u_fogSunOvercast")), value("u_maxOpacity"), 1.0f};
    range.color = glm::vec4(fog, value("u_inscatter") * (follow ? peak : authored));
    SceneHeightFog air;
    air.heightFogSun = glm::vec4(sun, value("u_sunExponent"));
    air.heightFogTint = glm::vec4(follow ? sunlight / std::max(peak, 1e-6f) : colour("u_sunColor"), skyFog);
    const f64 height = renderOrigin.y - static_cast<f64>(value("u_baseHeight")) - static_cast<f64>(value("u_fogBaseHeightLow")) + static_cast<f64>(camera.y);
    air.heightFogAir = {value("u_density"), static_cast<f32>(height), value("u_skyFogDistance"), value("u_heightFalloff")};
    return {range, air};
}

void PostProcessPipeline::declareChain(bool sceneAlphaIsCoverage) {
    // Gated on inFrame_ alone, not on isEngaged(): whatever begin() opened has
    // to be resolved even if the answer changed underneath in between.
    if (!initialized_ || !inFrame_) return;

    // Read while the resource still holds its target — the graph hands it back
    // at the last pass that reads it.
    sceneTexture_ = graph_->textureOf(sceneResource_);
    // What Framebuffer::unbind did for the FBO this replaced: a WebGPU pass
    // encoder has to be closed before the graph opens the first one of its own.
    device_.endRenderPass();

    runChain(passes_, sceneResource_, sceneAlphaIsCoverage);
}

i32 PostProcessPipeline::lightingAOEffect() const {
    // The four passes the effect registers (sdk/src/postprocess/effects.ts): the estimate, two depth-aware blurs and the composite,
    // whose AO-only form is what the lit shaders read.
    for (usize i = 0; i + 3 < passes_.size(); ++i) {
        const auto& first = passes_[i];
        if (first.continuesEffect || (first.name != "ssao_ao" && first.name != "gtao_ao")) continue;
        const std::string kind = first.name.substr(0, 4);
        bool ok = true;
        for (usize k = 0; k < 4 && ok; ++k) {
            const auto& pass = passes_[i + k];
            ok = runnable(pass) && !programPending(pass) && (k == 0 || pass.continuesEffect) && pass.name.rfind(kind, 0) == 0;
        }
        if (ok && passes_[i + 3].name == kind + "_composite") return static_cast<i32>(i);
    }
    return -1;
}

bool PostProcessPipeline::declareLightingAO(rg::ResourceId scene, rg::ResourceId layer, const std::function<void()>& declareDepth) {
    const i32 first = lightingAOEffect();
    if (first < 0 || !graph_ || scene == rg::kNoResource || layer == rg::kNoResource) return false;
    declareDepth();
    lighting_ao_first_ = first;
    const rg::TargetDesc desc = chainTarget(/*withDepth=*/false);
    rg::ResourceId input = scene;
    for (usize k = 0; k < 4; ++k) {
        auto& pass = passes_[static_cast<usize>(first) + k];
        pass.temporal = false;
        pass.feedback = false;
        pass.earlierInputs.clear();
        if (const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader); layout && layout->find("u_aoOnly")) {
            const f32 value = k == 3 ? 1.0f : 0.0f;
            const auto [held, added] = pass.floatUniforms.try_emplace("u_aoOnly", value);
            if (added || held->second != value) {
                held->second = value;
                pass.paramDirty = true;
            }
        }
        rg::PassDesc node;
        node.name = pass.name + "-lighting";
        // Unit 1 is what the effect started from, as in the chain: the scene, whose colour the AO-only composite does not read.
        node.reads = {input, scene};
        node.dependencies.push_back(scene);
        if (k < 3) {
            rg::TargetDesc d = desc;
            d.scale = pass.scale;
            if (passIsHighPrecision(pass)) d.format = GfxPixelFormat::RGBA16F;
            node.write = graph_->createTarget(d);
        } else {
            node.write = layer;
        }
        node.execute = [this, &pass](const rg::PassContext& ctx) { renderPass(pass, ctx); };
        input = node.write;
        graph_->addPass(std::move(node));
    }
    return true;
}

void PostProcessPipeline::chainDone() {
    lighting_ao_first_ = -1;
    velocity_active_ = false;
    cover_active_ = false;
    background_sky_ = false;
    scene_distance_fog_applied_ = false;
    if (!initialized_ || !inFrame_) return;
    device_.invalidatePipelineCache();
    inFrame_ = false;
    output_target_fbo_ = FramebufferHandle::Default;
    present_over_ = false;
    // Per-frame, like the target above: a camera that asked for a present must not
    // leave the next one engaged for a frame it never asked about.
    present_required_ = false;
}

void PostProcessPipeline::renderPass(PostProcessPass& pass, const rg::PassContext& ctx, bool skyGeometryOnly) {
    Shader* shader = resourceManager_.getShader(pass.shader);
    if (!shader) return;

    auto* device = &device_;
    applyPassPipeline(*shader);
    const bool glsl = shader->language() == GfxShaderLanguage::GLSL_ES300;
    if (glsl) {
        // Engine sampler seeding is a GLSL concept; the WGSL twins read the
        // input/scene as the t0/s0 and t1/s1 bind-group pairs.
        // An effect that makes its picture rather than reading one (the sky) has no input to seat.
        if (shader->hasUniform("u_texture")) shader->setUniform("u_texture", 0);
        if (shader->hasUniform("u_sceneTexture")) shader->setUniform("u_sceneTexture", 1);
        if (shader->hasUniform("u_sceneDepth")) {
            shader->setUniform("u_sceneDepth", static_cast<i32>(kSceneDepthUnit));
        }
        if (shader->hasUniform("u_gbuffer")) {
            shader->setUniform("u_gbuffer", static_cast<i32>(kGBufferUnit));
        }
        if (shader->hasUniform("u_shadowMap")) {
            shader->setUniform("u_shadowMap", static_cast<i32>(SHADOW_MAP_TEXTURE_UNIT));
        }
    }

    // `#pragma param` effects use the reflected MaterialConstants block; u_passSize gives the pass target size.
    const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader);
    // The cloud-shadow pass runs before the scene. The previous scene's resource
    // ID can name the atlas being drawn into now.
    const bool scene = graph_ && !drawing_cloud_shadow_;
    const TextureHandle sceneDepth = scene ? graph_->depthTextureOf(sceneResource_) : TextureHandle::Invalid;
    if (layout && layout->find("u_hasSceneDepth")) {
        const f32 available = sceneDepth != TextureHandle::Invalid ? 1.0f : 0.0f;
        const auto [held, added] = pass.floatUniforms.try_emplace("u_hasSceneDepth", available);
        if (added || held->second != available) {
            held->second = available;
            pass.paramDirty = true;
        }
    }
    TemporalState* temporal = nullptr;
    if (pass.temporal) {
        if (auto it = temporal_.find(temporalKey_); it != temporal_.end()) temporal = &it->second;
    } else if (pass.feedback) {
        if (auto it = feedback_.find(pass.historyKey); it != feedback_.end()) temporal = &it->second;
    }
    // A pass that draws from noise asks whether anything in the chain averages frames: only then may the noise move from frame to frame.
    if (layout && layout->find("u_temporalActive")) {
        const f32 averaging = temporalActive() ? 1.0f : 0.0f;
        const auto [held, added] = pass.floatUniforms.try_emplace("u_temporalActive", averaging);
        if (added || held->second != averaging) {
            held->second = averaging;
            pass.paramDirty = true;
        }
    }
    if (layout && layout->find("u_backgroundSky")) {
        const f32 behind = background_sky_ ? 1.0f : 0.0f;
        const auto [held, added] = pass.floatUniforms.try_emplace("u_backgroundSky", behind);
        if (added || held->second != behind) {
            held->second = behind;
            pass.paramDirty = true;
        }
    }
    // A pass can have a different size from the scene viewport or any of its inputs.
    if (layout && layout->find("u_passSize")) {
        const glm::vec4 size(static_cast<f32>(ctx.width), static_cast<f32>(ctx.height), 0.0f, 0.0f);
        const auto [held, added] = pass.vec4Uniforms.try_emplace("u_passSize", size);
        if (added || held->second != size) {
            held->second = size;
            pass.paramDirty = true;
        }
    }
    // An effect that reflects the environment declares its parameters, and takes them from the
    // light block the scene was drawn with: how the atlas is laid out, how bright it is, how far the sky has turned.
    // An effect that asks what stands over a place is handed the matrix the answer was drawn through, and whether there is one.
    if (layout && layout->find("u_coverMatrix0")) {
        for (int c = 0; c < 4; ++c) {
            pass.vec4Uniforms["u_coverMatrix" + std::to_string(c)] = glm::vec4(cover_matrix_[c]);
        }
        pass.floatUniforms["u_coverActive"] = cover_active_ ? 1.0f : 0.0f;
        // The reach the map was drawn with and the bias it is read with, for a pass that reads it without stating either (reflections
        // read the rain's): both are the drawing effect's, in its world's units.
        if (layout->find("u_coverRange")) pass.floatUniforms["u_coverRange"] = coverRange();
        if (layout->find("u_coverBias")) pass.floatUniforms["u_coverBias"] = coverBias();
        pass.paramDirty = true;
    }
    if (layout && layout->usesLights) {
        // The block the scene was lit with, bound again: the passes between have no claim on its slot, but a
        // chain is not the place to find out. And the atlas on the unit the Lit shaders read it from.
        context_.lights().uploadAndBind();
        // Not while the atlas is the target being drawn: a texture read and written in one pass is no answer on GL and an error on WebGPU.
        if (drawing_cloud_shadow_) {
            device->bindTexture(SHADOW_MAP_TEXTURE_UNIT, context_.materials().builtinDefault(MaterialDefaultTexture::White));
        } else if (shadow_texture_ != 0) {
            device->bindTexture(SHADOW_MAP_TEXTURE_UNIT, TextureHandle{shadow_texture_});
        }
    }
    if (layout && layout->find("u_envParams")) {
        const LightConstants& lights = context_.lights().data();
        pass.vec4Uniforms["u_envParams"] = lights.envParams;
        pass.vec4Uniforms["u_envTint"] = lights.envTint;
        pass.vec4Uniforms["u_reflParams"] = lights.reflParams;
        pass.paramDirty = true;
    }
    if (temporal && pass.temporal) {
        // The previous picture's camera, as columns: a world point times it is where
        // that point was one frame ago. Re-sent each frame because it is each frame's.
        for (int c = 0; c < 4; ++c) {
            pass.vec4Uniforms["u_prevViewProjection" + std::to_string(c)] =
                glm::vec4(temporal->previous[c]);
        }
        pass.floatUniforms["u_historyValid"] = temporal->valid ? 1.0f : 0.0f;
        pass.vec4Uniforms["u_jitter"] = glm::vec4(temporal->jitter, 0.0f, 0.0f);
        pass.paramDirty = true;
    } else if (temporal) {
        bool historyValid = temporal->valid;
        if (const auto* continuity = layout ? layout->find("u_sunHistoryCosine") : nullptr) {
            const auto setting = [&](const char* name) {
                const auto it = pass.floatUniforms.find(name);
                if (it != pass.floatUniforms.end()) return it->second;
                const auto* slot = layout->find(name);
                return slot ? slot->defaults[0] : 0.0f;
            };
            glm::vec4 sun = setting("u_followSun") > 0.5f ? context_.lights().primarySun() : glm::vec4(0.0f);
            if (sun.w < 0.5f) {
                const f32 az = glm::radians(setting("u_sunAzimuth"));
                const f32 el = glm::radians(setting("u_sunElevation"));
                sun = glm::vec4(std::cos(el) * std::sin(az), std::sin(el), std::cos(el) * std::cos(az), 0.0f);
            }
            historyValid = historyValid && temporal->sun.w == sun.w
                && glm::dot(glm::vec3(temporal->sun), glm::vec3(sun)) >= continuity->defaults[0];
            temporal->sun = sun;
        }
        pass.floatUniforms["u_historyValid"] = historyValid ? 1.0f : 0.0f;
        pass.paramDirty = true;
    }
    // An effect that wants only where the camera WAS (motion blur): no history, so no `temporal` above, but the
    // same matrix. Nothing to send before the view has been followed once.
    if (!pass.temporal && layout && layout->find("u_prevViewProjection0")) {
        if (auto it = temporal_.find(temporalKey_); it != temporal_.end()) {
            for (int c = 0; c < 4; ++c) {
                pass.vec4Uniforms["u_prevViewProjection" + std::to_string(c)] = glm::vec4(it->second.previous[c]);
            }
            pass.paramDirty = true;
        }
    }
    if (layout) {
        if (layout->blockSize > 0) {
            if (pass.paramDirty || pass.paramBytes.size() < layout->blockSize) {
                // Defaults first, then the pass's set values by reflected offset.
                // A multi-pass effect (bloom) carries its full uniform set; each
                // sub-pass layout picks only the params it declares.
                pass.paramBytes.assign(layout->blockSize, 0);
                for (const auto& p : layout->params) {
                    std::memcpy(pass.paramBytes.data() + p.offset, p.defaults,
                                p.arity * sizeof(f32));
                    if (auto fit = pass.floatUniforms.find(p.name); fit != pass.floatUniforms.end()) {
                        std::memcpy(pass.paramBytes.data() + p.offset, &fit->second, sizeof(f32));
                    }
                    if (auto vit = pass.vec4Uniforms.find(p.name); vit != pass.vec4Uniforms.end()) {
                        std::memcpy(pass.paramBytes.data() + p.offset, &vit->second.x,
                                    std::min(p.arity, 4u) * sizeof(f32));
                    }
                }
                pass.paramDirty = false;
                if (pass.paramUbo == BufferHandle::Invalid) {
                    pass.paramUbo = takeParamUbo(layout->blockSize, pass.paramBytes.data());
                    pass.paramUboBytes = layout->blockSize;
                } else if (!device->retainedUniformEquals(pass.paramUbo, pass.paramBytes.data(), layout->blockSize)) {
                    device->updateBuffer(pass.paramUbo, 0, pass.paramBytes.data(),
                                         static_cast<u32>(pass.paramBytes.size()));
                }
            }
            BufferHandle params = pass.paramUbo;
            if (skyGeometryOnly) {
                // The composite and its geometry draw can share a command encoder. They need
                // independent buffers so neither draw reads the other's output selector.
                const auto* selector = layout->find("u_skyGeometryOnly");
                if (selector) {
                    auto bytes = pass.paramBytes;
                    const f32 geometryOnly = 1.0f;
                    std::memcpy(bytes.data() + selector->offset, &geometryOnly, sizeof(f32));
                    if (pass.skyGeometryUbo == BufferHandle::Invalid) {
                        pass.skyGeometryUbo = takeParamUbo(layout->blockSize, bytes.data());
                    } else if (!device->retainedUniformEquals(pass.skyGeometryUbo, bytes.data(), layout->blockSize)) {
                        device->updateBuffer(pass.skyGeometryUbo, 0, bytes.data(), layout->blockSize);
                    }
                    params = pass.skyGeometryUbo;
                }
            }
            if (params != BufferHandle::Invalid) {
                device->setUniformBuffer(MATERIAL_CONSTANTS_BINDING, params);
            }
        }
    // WGSL declares the unit even when the pass doesn't read it. runChain keeps
    // the scene alive, and u_hasSceneDepth lets effects interpret a missing binding.
    device->bindTexture(kSceneDepthUnit, sceneDepth);
    // And the surface record, on the unit below it, on the same terms: nothing where the frame drew none.
    device->bindTexture(kGBufferUnit, scene && scene_gbuffer_ ? graph_->gbufferTextureOf(sceneResource_)
                                                               : TextureHandle::Invalid);

    // Texture params (LUTs, masks) bind at their reflected material units;
        // an unset param gets its declared default (white/black/flatnormal).
        for (const auto& slot : layout->textures) {
            TextureHandle gpu = context_.materials().builtinDefault(slot);
            if (temporal && (slot.name == "u_history" || slot.name == "u_feedback")
                && temporal->history[temporal->readIndex]) {
                gpu = temporal->history[temporal->readIndex]->getColorAttachment();
            }
            if (slot.name == "u_environment" && environment_texture_ != 0) {
                gpu = TextureHandle{environment_texture_};
            }
            if (slot.name == "u_velocity" && velocity_active_ && velocity_fbo_) {
                gpu = velocity_fbo_->getColorAttachment();
            }
            // The scene's albedo, beside its surface record: what bounce light an effect adds is coloured by.
            if (slot.name == "u_sceneAlbedo" && graph_ && scene_gbuffer_ && !drawing_cloud_shadow_) {
                const TextureHandle albedo = graph_->albedoTextureOf(sceneResource_);
                if (albedo != TextureHandle::Invalid) gpu = albedo;
            }
            if (slot.name == "u_rainCover" && cover_active_ && cover_fbo_) {
                gpu = cover_fbo_->getColorAttachment();
            }
            for (const auto& [name, glId] : pass.textureUniforms) {
                if (name == slot.name && glId != 0) { gpu = TextureHandle{glId}; break; }
            }
            for (const auto& [name, id] : pass.earlierInputs) {
                if (name != slot.name || !graph_) continue;
                const TextureHandle earlier = graph_->textureOf(id);
                if (earlier != TextureHandle::Invalid) gpu = earlier;
                break;
            }
            if (gpu != TextureHandle::Invalid) device->bindTexture(slot.unit, gpu);
        }
    } else if (glsl) {
        // Raw-GLSL passes: loose resolution, ordered textures and DrawParams; sized by the pass, not the screen.
        if (shader->hasUniform("u_resolution")) {
            shader->setUniform("u_resolution", glm::vec2(static_cast<f32>(ctx.width), static_cast<f32>(ctx.height)));
        }
        u32 extraUnit = 2;
        for (const auto& [name, glId] : pass.textureUniforms) {
            // Stops below the scene-depth unit rather than walking into it: a
            // sixth loose texture would otherwise take the binding depth is on.
            if (extraUnit >= kGBufferUnit) break;
            if (glId != 0 && shader->hasUniform(name)) {
                device->bindTexture(extraUnit, TextureHandle{glId});
                shader->setUniform(name, static_cast<i32>(extraUnit));
            }
            ++extraUnit;
        }
        for (const auto& [name, value] : pass.floatUniforms) {
            if (shader->hasUniform(name)) shader->setUniform(name, value);
        }
        for (const auto& [name, value] : pass.vec4Uniforms) {
            if (shader->hasUniform(name)) shader->setUniform(name, value);
        }
        shader->commitParams();
    }

    drawScreenQuad();
}

void PostProcessPipeline::computePass(PostProcessPass& pass, const rg::PassContext& ctx) {
    if (pass.compute == ComputeHandle::Invalid || ctx.output == TextureHandle::Invalid) return;
    const TextureHandle input = ctx.input(0);
    if (input == TextureHandle::Invalid) return;

    // The params block: the pass's floats in the order the effect declared them, at least one vec4 (a uniform
    // binding is never smaller than that).
    const usize floats = std::max<usize>(4, (pass.computeParams.size() + 3) / 4 * 4);
    std::vector<f32> values(floats, 0.0f);
    for (usize i = 0; i < pass.computeParams.size(); ++i) {
        if (auto it = pass.floatUniforms.find(pass.computeParams[i]); it != pass.floatUniforms.end()) values[i] = it->second;
    }
    const u32 paramBytes = static_cast<u32>(values.size() * sizeof(f32));
    if (pass.paramUbo == BufferHandle::Invalid) {
        pass.paramUbo = takeParamUbo(paramBytes, values.data());
        pass.paramUboBytes = paramBytes;
    } else if (!device_.retainedUniformEquals(pass.paramUbo, values.data(), paramBytes)) {
        device_.updateBuffer(pass.paramUbo, 0, values.data(), paramBytes);
    }

    const f32 w = static_cast<f32>(std::max(ctx.width, 1u));
    const f32 h = static_cast<f32>(std::max(ctx.height, 1u));
    const f32 view[4] = {w, h, 1.0f / w, 1.0f / h};
    if (compute_view_ubo_ == BufferHandle::Invalid) {
        compute_view_ubo_ = device_.createBuffer({GfxBufferUsage::Uniform, sizeof(view), /*dynamic=*/true},
                                                 GfxContent::retained(), view);
    } else {
        device_.updateBuffer(compute_view_ubo_, 0, view, sizeof(view));
    }

    // The scene's depth where the frame wrote one; the device stands a blank in where it did not.
    const TextureHandle depth = (pass.usesComputeDepth && graph_ && sceneResource_ != rg::kNoResource) ? graph_->depthTextureOf(sceneResource_)
                                                                              : TextureHandle::Invalid;
    const GfxComputeBinding bindings[6] = {
        GfxComputeBinding::sampled(0, input),
        GfxComputeBinding::storageTexture(1, ctx.output),
        GfxComputeBinding::uniform(2, pass.paramUbo),
        GfxComputeBinding::uniform(3, compute_view_ubo_),
        GfxComputeBinding::depth(4, depth),
        GfxComputeBinding::sampler(5, TextureFilter::Linear),
    };
    const u32 groupsX = (ctx.width + pass.workgroupX - 1) / pass.workgroupX;
    const u32 groupsY = (ctx.height + pass.workgroupY - 1) / pass.workgroupY;
    device_.dispatchCompute(pass.compute, bindings, 6, groupsX, groupsY, 1);
}

void PostProcessPipeline::recycleParamUbos(PostProcessPass& pass) {
    for (auto& part : pass.display) recycleParamUbos(part);
    if (pass.skyGeometryUbo != BufferHandle::Invalid) {
        spare_param_ubos_.push_back({pass.skyGeometryUbo, pass.paramUboBytes, 0});
        pass.skyGeometryUbo = BufferHandle::Invalid;
    }
    if (pass.paramUbo == BufferHandle::Invalid) return;
    if (pass.paramUboBytes > 0) spare_param_ubos_.push_back({pass.paramUbo, pass.paramUboBytes, 0});
    else device_.deleteBuffer(pass.paramUbo);
    pass.paramUbo = BufferHandle::Invalid;
    pass.paramUboBytes = 0;
}

void PostProcessPipeline::clearPasses() {
    // What no chain took over in the last few clears is nobody's; what this chain holds is a later one's to take.
    constexpr u32 kSpareClears = 8;
    for (usize i = 0; i < spare_param_ubos_.size();) {
        if (++spare_param_ubos_[i].clears <= kSpareClears) { ++i; continue; }
        device_.deleteBuffer(spare_param_ubos_[i].handle);
        spare_param_ubos_[i] = spare_param_ubos_.back();
        spare_param_ubos_.pop_back();
    }
    for (auto& pass : passes_) recycleParamUbos(pass);
    passes_.clear();
    // The display look is the chain's, like its passes: the next camera says its own.
    display_lut_texture_ = 0;
    display_lut_amount_ = 0.0f;
}

void PostProcessPipeline::setOutputTarget(FramebufferHandle target) {
    output_target_fbo_ = target;
}

void PostProcessPipeline::setOutputViewport(u32 x, u32 y, u32 w, u32 h) {
    output_vp_x_ = x;
    output_vp_y_ = y;
    output_vp_w_ = w;
    output_vp_h_ = h;
}

resource::ShaderHandle PostProcessPipeline::exactCopyShader() {
    if (!exactCopyShader_.isValid()) exactCopyShader_ = compileBlit({"ES_COPY_EXACT"});
    return exactCopyShader_;
}

void PostProcessPipeline::grabScene(bool marked) {
    resource::ShaderHandle handle = marked ? copyShader_ : exactCopyShader();
    if (!handle.isValid()) {
        if (marked) handle = copyShader_ = compileBlit({"ES_COPY"});
        if (!handle.isValid()) {
            ES_LOG_ERROR("PostProcessPipeline: no copy shader; a refractive surface sees nothing behind it");
            return;
        }
    }
    Shader* shader = resourceManager_.getShader(handle);
    if (!shader) return;
    // As the depth copy: a refractive surface sees nothing behind it for the frames its program takes to link in the background.
    if (device_.skipPendingPrograms() && !device_.programReady(shader->handle())) return;
    applyPassPipeline(*shader);
    if (shader->hasUniform("u_texture")) shader->setUniform("u_texture", 0);
    shader->commitParams();
    bindBlitInputs(handle);
    drawScreenQuad();
}

bool PostProcessPipeline::canGrabDepth() {
    return device_.supportsFloatTargets();
}

namespace {
// The top unit: the post header gives units 0-6 a sampler and the material's textures start at 8. A unit read by texel
// alone is unfilterable, as the RGBA32F mask needs.
constexpr u32 kSelectionMaskUnit = 15;
}  // namespace

void PostProcessPipeline::drawSelectionOutline(TextureHandle mask) {
    if (mask == TextureHandle::Invalid) return;
    if (!outlineShader_.isValid()) {
        outlineShader_ = compileBlit({"ES_SELECTION_OUTLINE"});
        if (!outlineShader_.isValid()) return;
    }
    Shader* shader = resourceManager_.getShader(outlineShader_);
    if (!shader) return;
    // The first selection's outline is drawn once its program has linked, as every other draw of a background-linking editor is.
    if (device_.skipPendingPrograms() && !device_.programReady(shader->handle())) return;
    applyPassPipeline(*shader, /*over=*/true);
    if (shader->hasUniform("u_selectionMask")) shader->setUniform("u_selectionMask", static_cast<i32>(kSelectionMaskUnit));
    shader->commitParams();
    // After the blit's own inputs, which bind a default to every sampler the variant declares.
    bindBlitInputs(outlineShader_);
    device_.bindTexture(kSelectionMaskUnit, mask);
    drawScreenQuad();
    device_.bindTexture(kSelectionMaskUnit, TextureHandle::Invalid);
}

void PostProcessPipeline::drawSelectionGround(TextureHandle depth) {
    if (depth == TextureHandle::Invalid) return;
    if (!outlineGroundShader_.isValid()) {
        outlineGroundShader_ = compileBlit({"ES_SELECTION_SCENE_DEPTH"});
        if (!outlineGroundShader_.isValid()) return;
    }
    Shader* shader = resourceManager_.getShader(outlineGroundShader_);
    if (!shader) return;
    if (device_.skipPendingPrograms() && !device_.programReady(shader->handle())) return;
    applyPassPipeline(*shader);
    if (shader->hasUniform("u_sceneDepth")) shader->setUniform("u_sceneDepth", static_cast<i32>(kSceneDepthUnit));
    shader->commitParams();
    bindBlitInputs(outlineGroundShader_);
    device_.bindTexture(kSceneDepthUnit, depth);
    drawScreenQuad();
    device_.bindTexture(kSceneDepthUnit, TextureHandle::Invalid);
}

void PostProcessPipeline::grabDepth(bool colourHasCoverage) {
    auto& handle = copyDepthShader_[colourHasCoverage ? 1 : 0];
    if (!handle.isValid()) {
        handle = colourHasCoverage ? compileBlit({"ES_COPY_DEPTH", "ES_DEPTH_COLOUR_COVERAGE"})
                                   : compileBlit({"ES_COPY_DEPTH"});
        if (!handle.isValid()) {
            ES_LOG_ERROR("PostProcessPipeline: no depth copy shader; water sees no depth behind it");
            return;
        }
    }
    Shader* shader = resourceManager_.getShader(handle);
    if (!shader) return;
    // Where programs link in the background (the editor), the copy waits for its own: the water reads no depth behind it for the
    // frames it takes, where asking for the program now held the frame for its link.
    if (device_.skipPendingPrograms() && !device_.programReady(shader->handle())) return;
    applyPassPipeline(*shader);
    if (shader->hasUniform("u_texture")) shader->setUniform("u_texture", 0);
    if (shader->hasUniform("u_sceneDepth")) shader->setUniform("u_sceneDepth", static_cast<i32>(kSceneDepthUnit));
    shader->commitParams();
    device_.bindTexture(kSceneDepthUnit, graph_ ? graph_->depthTextureOf(sceneResource_) : TextureHandle::Invalid);
    bindBlitInputs(handle);
    drawScreenQuad();
}

void PostProcessPipeline::reduceOcclusionDepth(TextureHandle sceneDepth) {
    if (!occlusionDepthShader_.isValid()) {
        if (occlusionDepthTried_) return;
        occlusionDepthTried_ = true;
        occlusionDepthShader_ = compileBlit({"ES_OCCLUSION_DEPTH"});
        if (!occlusionDepthShader_.isValid()) {
            ES_LOG_ERROR("PostProcessPipeline: no occlusion depth shader; depth occlusion is off this run");
            return;
        }
    }
    Shader* shader = resourceManager_.getShader(occlusionDepthShader_);
    if (!shader) return;
    applyPassPipeline(*shader);
    if (shader->hasUniform("u_texture")) shader->setUniform("u_texture", 0);
    if (shader->hasUniform("u_sceneDepth")) shader->setUniform("u_sceneDepth", static_cast<i32>(kSceneDepthUnit));
    shader->commitParams();
    device_.bindTexture(kSceneDepthUnit, sceneDepth);
    bindBlitInputs(occlusionDepthShader_);
    drawScreenQuad();
    device_.bindTexture(kSceneDepthUnit, TextureHandle::Invalid);
}

void PostProcessPipeline::blitPass(bool sky, bool encoded) {
    const resource::ShaderHandle outputHandle = encoded ? exactCopyShader() : outputShader(sky);
    Shader* shader = resourceManager_.getShader(outputHandle);
    if (!shader) return;

    // The output rect is the one thing a pass does not get from its target: the
    // graph sized the viewport to the whole target, and a camera writing into a
    // shared surface owns only part of it.
    if (output_vp_w_ > 0 && output_vp_h_ > 0) {
        device_.setViewport(output_vp_x_, output_vp_y_, output_vp_w_, output_vp_h_);
    }

    applyPassPipeline(*shader, present_over_);
    if (shader->hasUniform("u_texture")) shader->setUniform("u_texture", 0);
    if (shader->hasUniform("u_sceneTexture")) shader->setUniform("u_sceneTexture", 1);
    shader->commitParams();
    bindBlitInputs(outputHandle);

    drawScreenQuad();
}

void PostProcessPipeline::bindBlitInputs(const resource::ShaderHandle& handle, f32 layerExposure) {
    const MaterialUniformLayout* layout = context_.materials().layoutFor(handle);
    if (!layout) return;
    // Only the last pass applies the look: the copies share the file, and read the amount as none.
    const bool lastPass = handle.id() != copyShader_.id() && handle.id() != exactCopyShader_.id()
        && handle.id() != copyDepthShader_[0].id() && handle.id() != copyDepthShader_[1].id();
    const f32 amount = lastPass && displayLutActive() ? display_lut_amount_ : 0.0f;
    if (layout->blockSize > 0) {
        if (blitParamUbo_ == BufferHandle::Invalid || blitParamAmount_ != amount || blitParamLayerExposure_ != layerExposure) {
            std::vector<u8> bytes(layout->blockSize, 0);
            for (const auto& p : layout->params) {
                if (p.name == "u_displayLutAmount") std::memcpy(bytes.data() + p.offset, &amount, sizeof(f32));
                if (p.name == "u_layerExposure") std::memcpy(bytes.data() + p.offset, &layerExposure, sizeof(f32));
            }
            if (blitParamUbo_ == BufferHandle::Invalid) {
                blitParamUbo_ = device_.createBuffer({GfxBufferUsage::Uniform, layout->blockSize, /*dynamic=*/true},
                                                     GfxContent::retained(), bytes.data());
            } else {
                device_.updateBuffer(blitParamUbo_, 0, bytes.data(), static_cast<u32>(bytes.size()));
            }
            blitParamAmount_ = amount;
            blitParamLayerExposure_ = layerExposure;
        }
        device_.setUniformBuffer(MATERIAL_CONSTANTS_BINDING, blitParamUbo_);
    }
    for (const auto& slot : layout->textures) {
        TextureHandle gpu = context_.materials().builtinDefault(slot);
        if (slot.name == "u_displayLut" && lastPass && display_lut_texture_ != 0) gpu = TextureHandle{display_lut_texture_};
        if (gpu != TextureHandle::Invalid) device_.bindTexture(slot.unit, gpu);
    }
}

void PostProcessPipeline::runChain(std::vector<PostProcessPass>& passes, rg::ResourceId scene, bool sceneAlphaIsCoverage) {
    if (!graph_ || scene == rg::kNoResource) return;
    if (&passes == &passes_) ES_PROFILE_COUNTER("render.scene.packed", scene_packed_ ? 1.0 : 0.0);

    // The surface has to be declared big enough to hold the rect the blit writes,
    // which is NOT the chain's size once the present scales. Only the extent
    // matters: blitPass sets its own viewport, so the graph's default never runs.
    const u32 outW = std::max(width_, output_vp_x_ + output_vp_w_);
    const u32 outH = std::max(height_, output_vp_y_ + output_vp_h_);
    const rg::ResourceId out = compositesToScreen()
        ? graph_->importTarget(screenFBO_->handle(), screenFBO_->getWidth(), screenFBO_->getHeight())
        : graph_->importTarget(output_target_fbo_, outW, outH);
    const rg::TargetDesc desc = chainTarget(/*withDepth=*/false);
    const rg::TargetDesc blitDesc = blitSourceTarget(/*withDepth=*/false);

    // What runs this frame. With background compiles on, an effect whose program the browser is still compiling sits the frame out, the
    // way a draw does - every pass of the effect together, since a later one reads the earlier ones' pictures by name.
    std::vector<char> live(passes.size());
    for (usize i = 0; i < passes.size(); ++i) live[i] = runnable(passes[i]) ? 1 : 0;
    // The occlusion effect ran ahead of the scene's colour (declareLightingAO): the lit shaders took it, and the picture is not darkened again.
    if (&passes == &passes_ && lighting_ao_first_ >= 0) {
        for (usize k = 0; k < 4 && static_cast<usize>(lighting_ao_first_) + k < live.size(); ++k) live[static_cast<usize>(lighting_ao_first_) + k] = 0;
    }
    if (device_.skipPendingPrograms()) {
        for (usize begin = 0; begin < passes.size();) {
            usize end = begin + 1;
            while (end < passes.size() && passes[end].continuesEffect) ++end;
            bool ready = true;
            for (usize k = begin; k < end && ready; ++k) ready = !live[k] || !programPending(passes[k]);
            if (!ready) std::fill(live.begin() + static_cast<std::ptrdiff_t>(begin), live.begin() + static_cast<std::ptrdiff_t>(end), 0);
            begin = end;
        }
    }

    if (&passes == &passes_ && scene_distance_fog_applied_) {
        const auto first = std::find_if(passes.begin(), passes.end(),
                                       [this](const PostProcessPass& pass) { return runnable(pass); });
        if (first != passes.end() && (first->name == "distanceFog" || first->name == "fog_composite")) {
            live[static_cast<usize>(first - passes.begin())] = 0;
        }
    }

    // Which enabled pass is last decides which target the blit will sample.
    usize lastEnabled = passes.size();
    for (usize i = passes.size(); i-- > 0;) {
        if (live[i]) { lastEnabled = i; break; }
    }
    const bool outputReadsSky = sceneAlphaIsCoverage && !compositesToScreen() && output_transform_ != OutputTransform::None;
    const auto followedBySkyLayerReader = [&](usize first) {
        for (usize end = first; end < passes.size();) {
            const usize begin = end++;
            while (end < passes.size() && passes[end].continuesEffect) ++end;
            bool runs = false;
            bool forwardsSky = false;
            for (usize k = begin; k < end; ++k) {
                if (!live[k]) continue;
                runs = true;
                if (!passHasTexture(passes[k], "u_skySource")) continue;
                const auto* layout = context_.materials().layoutFor(passes[k].shader);
                if (!layout->find("u_skyInputOnlyForGeometry")) return true;
                forwardsSky = true;
            }
            if (runs && !forwardsSky) return false;
        }
        return outputReadsSky;
    };

    rg::ResourceId input = scene;
    rg::ResourceId effectInput = scene;
    struct SkyLayers {
        rg::ResourceId geometry = rg::kNoResource;
        rg::ResourceId depthGuide = rg::kNoResource;
    };
    SkyLayers skyLayers, skyLayersForEffect;
    const bool sampledDepthResolve = scene_samples_ > 1
        && device_.supportsShaderLanguage(GfxShaderLanguage::GLSL_ES300);
    // After a temporal upscale, pass scales are relative to the output's exact dimensions.
    if (&passes == &passes_) tsr_resolved_ = false;
    bool chainUpscaled = false;
    // The outputs of the current effect's passes so far, by pass name: what a `u_pass_<name>` texture reads.
    std::vector<std::pair<std::string, rg::ResourceId>> effectOutputs;
    // What the chain scales the scene by before its curve, for the full-resolution layers to take too: the stops a grade or a
    // manual tone map multiplies by, and the exposure auto exposure settled on (the adapt pass's one texel).
    f32 chainExposure = 0.0f;
    rg::ResourceId exposureMap = rg::kNoResource;
    bool encoded = false;
    for (usize i = 0; i < passes.size(); ++i) {
        auto& pass = passes[i];
        if (!live[i]) continue;
        if (pass.enabled) {
            if (const auto it = pass.floatUniforms.find("u_exposure"); it != pass.floatUniforms.end()) chainExposure += it->second;
        }
        if (!pass.continuesEffect) {
            effectInput = input;
            effectOutputs.clear();
            skyLayersForEffect = skyLayers;
        }
        // The first effect after an underlaid sky can read the same geometry colour the sky saw.
        // A fog composite can keep the geometry separate for another fog effect to use.
        skyLayers = {};
        bool carrySkyGeometry = false;
        rg::PassDesc node;
        node.name = pass.name;
        pass.earlierInputs.clear();
        if (const MaterialUniformLayout* layout = context_.materials().layoutFor(pass.shader)) {
            const auto setFlag = [&](const char* name, bool enabled) {
                if (!layout->find(name)) return;
                const f32 value = enabled ? 1.0f : 0.0f;
                const auto [held, added] = pass.floatUniforms.try_emplace(name, value);
                if (added || held->second != value) {
                    held->second = value;
                    pass.paramDirty = true;
                }
            };
            setFlag("u_sceneAlphaIsCoverage", sceneAlphaIsCoverage);
            setFlag("u_hasResolvedCoverage", sceneAlphaIsCoverage);
            setFlag("u_hasSkySource", skyLayersForEffect.geometry != rg::kNoResource);
            setFlag("u_skyGeometryOnly", false);
            setFlag("u_sampledDepthResolve", sampledDepthResolve);
            setFlag("u_aoOnly", false);
            carrySkyGeometry = skyLayersForEffect.geometry != rg::kNoResource
                && layout->find("u_skyGeometryOnly") && followedBySkyLayerReader(i + 1);
            const bool usesSkyInput = !layout->find("u_skyInputOnlyForGeometry") || carrySkyGeometry;
            if (layout->find("u_skyLayers")) {
                const auto panorama = pass.floatUniforms.find("u_panorama");
                if (panorama == pass.floatUniforms.end() || panorama->second <= 0.001f) skyLayers = {effectInput, effectInput};
            }
            for (const auto& slot : layout->textures) {
                if (slot.name == "u_skySource" && usesSkyInput && skyLayersForEffect.geometry != rg::kNoResource) {
                    pass.earlierInputs.emplace_back(slot.name, skyLayersForEffect.geometry);
                    node.dependencies.push_back(skyLayersForEffect.geometry);
                    continue;
                }
                if (slot.name == "u_skyDepthGuide" && sampledDepthResolve && skyLayersForEffect.depthGuide != rg::kNoResource) {
                    pass.earlierInputs.emplace_back(slot.name, skyLayersForEffect.depthGuide);
                    node.dependencies.push_back(skyLayersForEffect.depthGuide);
                    continue;
                }
                // Coverage-only readers can use the original alpha even when fog has already shaded its colour.
                if (slot.name == "u_sceneColor" || (sceneAlphaIsCoverage && slot.name == "u_sceneCoverageSource")) {
                    pass.earlierInputs.emplace_back(slot.name, scene);
                    node.dependencies.push_back(scene);
                    continue;
                }
                if (slot.name.rfind("u_pass_", 0) != 0) continue;
                const std::string wanted = slot.name.substr(7);
                for (const auto& [name, id] : effectOutputs) {
                    if (name != wanted) continue;
                    pass.earlierInputs.emplace_back(slot.name, id);
                    node.dependencies.push_back(id);
                    break;
                }
            }
        }
        // Unit 1 is the image the pass's effect started from, which a composite
        // (bloom's and SSAO's last link) lays its result over — not the untouched
        // scene, which would discard every effect earlier in the chain.
        node.reads = {input, effectInput};
        // The scene target outlives every pass reading its depth; added to, so `u_pass_` dependencies remain.
        if (scene_has_depth_) node.dependencies.push_back(scene);
        // The motion pass wrote a target this one reads by name, not by unit: the graph owes it ordering
        // (and the pass its place in the culled set), and the pipeline binds it.
        if (velocity_active_ && velocity_resource_ != rg::kNoResource && passHasTexture(pass, "u_velocity")) {
            node.dependencies.push_back(velocity_resource_);
        }
        if (cover_active_ && cover_resource_ != rg::kNoResource && passHasTexture(pass, "u_rainCover")) {
            node.dependencies.push_back(cover_resource_);
        }
        if (shadow_resource_ != rg::kNoResource && passUsesLights(pass)) {
            node.dependencies.push_back(shadow_resource_);
        }
        // The last pass feeds the blit, which copies into the output rect at the
        // chain's size — so it draws full-size whatever fraction it asked for.
        rg::TargetDesc writeDesc = (i == lastEnabled) ? blitDesc : desc;
        writeDesc.scale = i != lastEnabled ? pass.scale : 1.0f;
        if (chainUpscaled) {
            const f32 scale = writeDesc.scale > 0.0f ? writeDesc.scale : 1.0f;
            writeDesc.width = std::max(1u, static_cast<u32>(static_cast<f32>(output_vp_w_) * scale));
            writeDesc.height = std::max(1u, static_cast<u32>(static_cast<f32>(output_vp_h_) * scale));
        }
        const auto dimension = [&pass](const char* name, u32 fallback) {
            const auto it = pass.floatUniforms.find(name);
            return it != pass.floatUniforms.end() && it->second >= 1.0f
                ? static_cast<u32>(std::min(it->second, 4096.0f)) : fallback;
        };
        // Measurement grids can cover a fixed set of screen regions as the chain resizes.
        if (i != lastEnabled && !pass.isCompute && pass.nativeKind.empty()) {
            writeDesc.width = dimension("u_targetWidth", writeDesc.width);
            writeDesc.height = dimension("u_targetHeight", writeDesc.height);
        }
        if (passIsHighPrecision(pass)) writeDesc.format = GfxPixelFormat::RGBA16F;
        if (scene_packed_ && passWritesLight(pass)) writeDesc.format = GfxPixelFormat::R11G11B10F;
        if (!pass.nativeKind.empty()) {
            // A pass the engine implements itself, in compute passes of its own that it declares onto the graph.
            if (pass.nativeKind == "dynamicGI" && &passes == &passes_ && scene_gbuffer_) {
                const auto get = [&pass](const char* name, f32 fallback) {
                    const auto it = pass.floatUniforms.find(name);
                    return it != pass.floatUniforms.end() ? it->second : fallback;
                };
                DynamicGIParams gi;
                gi.intensity = get("u_intensity", gi.intensity);
                gi.blend = get("u_blend", gi.blend);
                gi.cardSlices = static_cast<u32>(std::max(get("u_cardSlices", static_cast<f32>(gi.cardSlices)), 1.0f));
                gi.probeStride = static_cast<u32>(std::max(get("u_probeStride", static_cast<f32>(gi.probeStride)), 1.0f));
                gi.skip = static_cast<u32>(std::max(get("u_skip", 0.0f), 0.0f));
                gi.probeSpacing = static_cast<u32>(std::max(get("u_probeSpacing", 0.0f), 0.0f));
                gi.halfRes = get("u_halfRes", 0.0f) > 0.5f;
                gi.probeDensity = get("u_probeDensity", 1.0f);
                gi.probeRows = static_cast<u32>(std::max(get("u_probeRows", static_cast<f32>(gi.probeRows)), 1.0f) + 0.5f);
                auto& cache = dynamic_gis_[temporalKey_];
                if (!cache) {
                    if (dynamic_gis_.size() > 4) {
                        for (auto it = dynamic_gis_.begin(); it != dynamic_gis_.end(); ++it) {
                            if (it->first != temporalKey_) { dynamic_gis_.erase(it); break; }
                        }
                    }
                    dynamic_gis_[temporalKey_] = makeUnique<DynamicGI>(device_, context_);
                }
                input = dynamic_gis_[temporalKey_]->declare(*graph_, input, scene, gi);
            }
            if (pass.nativeKind == "voxelGI" && &passes == &passes_ && scene_gbuffer_) {
                const auto get = [&pass](const char* name, f32 fallback) {
                    const auto it = pass.floatUniforms.find(name);
                    return it != pass.floatUniforms.end() ? it->second : fallback;
                };
                VoxelGIParams gi;
                gi.intensity = get("u_intensity", gi.intensity);
                gi.rays = static_cast<u32>(std::max(get("u_rays", static_cast<f32>(gi.rays)), 1.0f));
                gi.voxelSize = get("u_voxelSize", gi.voxelSize);
                gi.range = get("u_range", gi.range);
                gi.maxBounce = get("u_maxBounce", gi.maxBounce);
                gi.decay = get("u_decay", gi.decay);
                gi.bias = get("u_bias", gi.bias);
                gi.divisor = static_cast<u32>(std::max(get("u_divisor", static_cast<f32>(gi.divisor)), 1.0f));
                gi.debug = get("u_debug", gi.debug);
                gi.blend = get("u_blend", gi.blend);
                gi.sunAlbedo = get("u_sunAlbedo", gi.sunAlbedo);
                gi.bounceFeedback = get("u_bounceFeedback", gi.bounceFeedback);
                gi.gridSize = static_cast<u32>(std::max(get("u_gridSize", static_cast<f32>(gi.gridSize)), 1.0f) + 0.5f);
                gi.sunSamples = static_cast<u32>(std::max(get("u_sunSamples", static_cast<f32>(gi.sunSamples)), 1.0f) + 0.5f);
                auto& cache = voxel_gis_[temporalKey_];
                if (!cache) {
                    // A handful of cameras at most have a cache each; one past that evicts another's, which rebuilds when its camera returns.
                    if (voxel_gis_.size() > 4) {
                        for (auto it = voxel_gis_.begin(); it != voxel_gis_.end(); ++it) {
                            if (it->first != temporalKey_) { voxel_gis_.erase(it); break; }
                        }
                    }
                    voxel_gis_[temporalKey_] = makeUnique<VoxelGI>(device_, context_);
                }
                input = voxel_gis_[temporalKey_]->declare(*graph_, input, scene, gi,
                                                          TextureHandle{shadow_texture_}, shadow_resource_);
            }
            continue;
        }
        if (pass.isCompute) {
            // A compute pass writes a storage texture, which is a half float whatever the chain keeps between passes (the
            // shader says its format), and it reads the scene's depth, so the scene has to outlive it.
            writeDesc.format = GfxPixelFormat::RGBA16F;
            writeDesc.storage = true;
            writeDesc.linearFilter = true;
            pass.temporal = false;
            pass.feedback = false;
            node.compute = true;
            node.asyncCompute = true;
            node.reads = {input};
            if (pass.usesComputeDepth) node.dependencies = {scene};
            node.write = graph_->createTarget(writeDesc);
            node.execute = [this, &pass](const rg::PassContext& ctx) { computePass(pass, ctx); };
            input = node.write;
            effectOutputs.emplace_back(pass.name, input);
            graph_->addPass(std::move(node));
            continue;
        }
        if (sky_capture_.state == SkyCapture::State::Requested && pass.name == sky_capture_.pass && &passes == &passes_) {
            declareSkyCapture(pass, input, effectInput);
        }
        // A temporal pass writes the history target itself, so that what it wrote is
        // still there next frame, and the passes after it read it from there.
        TemporalState* temporal = nullptr;
        pass.temporal = false;
        pass.feedback = false;
        if (&passes == &passes_) {
            if (passIsTemporal(pass)) {
                // Never begun: nothing shifted this frame's picture, and nothing is remembered.
                if (auto it = temporal_.find(temporalKey_); it != temporal_.end() && it->second.frame > 0) {
                    // An upscaling pass keeps its history at the size of the output, and what comes after it is that size too.
                    const bool upscales = passIsUpscaler(pass) && presentScales()
                        && (output_vp_w_ > width_ || output_vp_h_ > height_) && width_ > 0 && height_ > 0;
                    temporal = upscales ? prepareHistory(it->second, output_vp_w_, output_vp_h_, interFormat())
                                        : prepareHistory(it->second, width_, height_, interFormat());
                    pass.temporal = temporal != nullptr;
                    if (temporal && upscales) {
                        chainUpscaled = true;
                        tsr_resolved_ = true;
                    }
                }
            } else if (passHasTexture(pass, "u_feedback")) {
                // Match the pass target, including the larger chain after temporal upscaling.
                pass.historyKey = feedbackKey(pass.name);
                keepView(pass.historyKey);
                const f32 scale = writeDesc.scale > 0.0f ? writeDesc.scale : 1.0f;
                const bool absolute = writeDesc.width > 0 && writeDesc.height > 0;
                u32 fw = absolute ? writeDesc.width : std::max(1u, static_cast<u32>(static_cast<f32>(width_) * scale));
                u32 fh = absolute ? writeDesc.height : std::max(1u, static_cast<u32>(static_cast<f32>(height_) * scale));
                // A memory that is not a picture (the voxel cache laid out as an atlas) names its own size, in texels.
                fw = dimension("u_feedbackWidth", fw);
                fh = dimension("u_feedbackHeight", fh);
                // What it remembers is a measurement: kept in a float even where the picture is 8 bits a channel.
                temporal = prepareHistory(feedback_[pass.historyKey], fw, fh,
                                          passIsHighPrecision(pass) ? GfxPixelFormat::RGBA16F : interFormat());
                pass.feedback = temporal != nullptr;
                if (temporal && !historyFromPreviousRenderFrame(*temporal)) temporal->valid = false;
            }
        }
        if (temporal) {
            const u32 write = temporal->readIndex ^ 1u;
            Framebuffer& target = *temporal->history[write];
            node.write = graph_->importTarget(target.handle(), temporal->width, temporal->height,
                                              /*output=*/false, target.getColorAttachment());
            node.execute = [this, &pass, temporal, write](const rg::PassContext& ctx) {
                renderPass(pass, ctx);
                temporal->readIndex = write;
                temporal->valid = true;
                temporal->writtenFrame = temporal->frame;
                temporal->writtenRenderFrame = renderFrame_;
            };
        } else {
            PostProcessPass* drawn = &pass;
            encoded = i == lastEnabled && &passes == &passes_ && !sceneAlphaIsCoverage && skyLayersForEffect.geometry == rg::kNoResource
                && drawsForDisplay(pass) && exactCopyShader().isValid();
            if (encoded) {
                drawn = &pass.display[0];
                PostProcessPass& colours = pass.display[1];
                for (auto& part : pass.display) {
                    part.floatUniforms = pass.floatUniforms;
                    part.vec4Uniforms = pass.vec4Uniforms;
                    part.paramDirty = true;
                }
                colours.floatUniforms["u_tableCurve"] = static_cast<f32>(output_transform_);
                rg::PassDesc table;
                table.name = colours.name;
                rg::TargetDesc tableDesc = desc;
                tableDesc.scale = 1.0f;
                tableDesc.width = 1024;
                tableDesc.height = 32;
                table.write = graph_->createTarget(tableDesc);
                table.execute = [this, &colours](const rg::PassContext& ctx) { renderPass(colours, ctx); };
                drawn->earlierInputs = {{"u_pass_colorTable", table.write}};
                node.dependencies.push_back(table.write);
                graph_->addPass(std::move(table));
                // Encoded for the display, the picture needs no more than the display takes.
                writeDesc.format = GfxPixelFormat::RGBA8;
            }
            if (i == lastEnabled && &passes == &passes_) ES_PROFILE_COUNTER("render.post.colorTable", encoded ? 1.0 : 0.0);
            node.write = graph_->createTarget(writeDesc);
            node.execute = [this, drawn](const rg::PassContext& ctx) { renderPass(*drawn, ctx); };
        }
        input = node.write;
        effectOutputs.emplace_back(pass.name, input);
        if (pass.name == "ae_adapt") exposureMap = input;
        if (carrySkyGeometry) {
            rg::PassDesc geometry = node;
            geometry.name += "_geometry";
            geometry.write = graph_->createTarget(writeDesc);
            geometry.execute = [this, &pass](const rg::PassContext& ctx) { renderPass(pass, ctx, true); };
            // The next layer reader sees the new geometry colour and the original evidence for its depth.
            skyLayers = {geometry.write, skyLayersForEffect.depthGuide};
            graph_->addPass(std::move(geometry));
        }
        graph_->addPass(std::move(node));
    }

    rg::PassDesc blit;
    blit.name = "blit";
    blit.reads = {input};
    const bool blitReadsSky = outputReadsSky && skyLayers.geometry != rg::kNoResource;
    if (blitReadsSky) blit.reads.push_back(skyLayers.geometry);
    blit.write = out;
    blit.colorOnly = true;
    blit.execute = [this, blitReadsSky, encoded](const rg::PassContext&) { blitPass(blitReadsSky, encoded); };
    graph_->addPass(std::move(blit));

    // The editor's selection, ringed over the finished picture: after the look, so the outline keeps its colour.
    if (selectionMask_ != rg::kNoResource) {
        const rg::ResourceId mask = selectionMask_;
        rg::PassDesc outline;
        outline.name = "selection-outline";
        outline.reads = {mask};
        outline.write = out;
        outline.execute = [this, mask](const rg::PassContext&) {
            if (output_vp_w_ > 0 && output_vp_h_ > 0) device_.setViewport(output_vp_x_, output_vp_y_, output_vp_w_, output_vp_h_);
            drawSelectionOutline(graph_->textureOf(mask));
        };
        graph_->addPass(std::move(outline));
    }
    selectionMask_ = rg::kNoResource;
    if (&passes == &passes_) declareFullResolutionPasses(out, exposureMap, chainExposure);
}

void PostProcessPipeline::declareFullResolutionPasses(rg::ResourceId out, rg::ResourceId exposureMap, f32 exposure) {
    std::function<void()> prepare = std::move(fullResolutionPrepare_);
    std::function<void()> draw = std::move(fullResolutionDraw_);
    std::vector<rg::ResourceId> dependencies = std::move(fullResolutionDependencies_);
    fullResolutionPrepare_ = nullptr;
    fullResolutionDraw_ = nullptr;
    fullResolutionDependencies_.clear();
    if (!draw || !graph_ || sceneResource_ == rg::kNoResource) return;
    // The size of the rect the chain presents into: the screen's pixels, whatever size the chain itself was drawn at.
    const u32 w = output_vp_w_ > 0 ? output_vp_w_ : width_;
    const u32 h = output_vp_h_ > 0 ? output_vp_h_ : height_;
    if (w == 0 || h == 0) return;
    rg::TargetDesc desc = chainTarget(/*withDepth=*/true);
    desc.scale = 1.0f;
    desc.width = w;
    desc.height = h;
    desc.samples = 1;
    desc.gbuffer = false;
    const rg::ResourceId picture = graph_->createTarget(desc);

    rg::PassDesc depth;
    depth.name = "full-resolution-depth";
    depth.write = picture;
    depth.clear = true;
    depth.clearDepth = true;
    depth.clearColor[0] = depth.clearColor[1] = depth.clearColor[2] = depth.clearColor[3] = 0.0f;
    depth.dependencies = {sceneResource_};
    depth.execute = [this, prepare](const rg::PassContext&) {
        if (prepare) prepare();
        drawFullResolutionDepth();
    };
    graph_->addPass(std::move(depth));

    rg::PassDesc layers;
    layers.name = "full-resolution";
    layers.write = picture;
    layers.dependencies = dependencies;
    layers.execute = [this, draw](const rg::PassContext&) {
        device_.setViewport(0, 0, output_vp_w_ > 0 ? output_vp_w_ : width_, output_vp_h_ > 0 ? output_vp_h_ : height_);
        draw();
        device_.invalidatePipelineCache();
        device_.setScissorTest(false);
    };
    graph_->addPass(std::move(layers));

    rg::PassDesc over;
    over.name = "full-resolution-over";
    over.reads = {picture};
    if (exposureMap != rg::kNoResource) over.reads.push_back(exposureMap);
    over.write = out;
    over.colorOnly = true;
    over.execute = [this, picture, exposureMap, exposure](const rg::PassContext&) {
        if (output_vp_w_ > 0 && output_vp_h_ > 0) device_.setViewport(output_vp_x_, output_vp_y_, output_vp_w_, output_vp_h_);
        drawFullResolutionOver(graph_->textureOf(picture),
                               exposureMap != rg::kNoResource ? graph_->textureOf(exposureMap) : TextureHandle::Invalid, exposure);
    };
    graph_->addPass(std::move(over));
}

void PostProcessPipeline::drawFullResolutionDepth() {
    if (!fullResolutionDepthShader_.isValid()) {
        fullResolutionDepthShader_ = compileBlit({"ES_FULL_RES_DEPTH"});
        if (!fullResolutionDepthShader_.isValid()) return;
    }
    Shader* shader = resourceManager_.getShader(fullResolutionDepthShader_);
    if (!shader) return;
    // Not linked yet where programs link in the background: the layers are then drawn against no depth this frame, over all.
    if (device_.skipPendingPrograms() && !device_.programReady(shader->handle())) return;
    ensureScreenQuad();
    PipelineDesc desc{};
    desc.program = shader->handle();
    desc.vertexLayout = screen_quad_layout_;
    desc.blendEnabled = false;
    desc.depthTest = true;
    desc.depthWrite = true;
    device_.setPipeline(device_.createPipeline(desc));
    if (shader->hasUniform("u_texture")) shader->setUniform("u_texture", 0);
    if (shader->hasUniform("u_sceneDepth")) shader->setUniform("u_sceneDepth", static_cast<i32>(kSceneDepthUnit));
    shader->commitParams();
    // After the blit's own inputs, which bind a default to every sampler the variant declares.
    bindBlitInputs(fullResolutionDepthShader_);
    device_.bindTexture(kSceneDepthUnit, graph_->depthTextureOf(sceneResource_));
    drawScreenQuad();
    device_.bindTexture(kSceneDepthUnit, TextureHandle::Invalid);
}

void PostProcessPipeline::drawFullResolutionOver(TextureHandle picture, TextureHandle exposureMap, f32 exposure) {
    if (picture == TextureHandle::Invalid) return;
    const bool sceneValues = compositesToScreen();
    const bool metered = exposureMap != TextureHandle::Invalid;
    const u32 key = (sceneValues ? 0u : 1u + static_cast<u32>(output_transform_)) | (metered ? 8u : 0u);
    resource::ShaderHandle& handle = fullResolutionOverShaders_[key];
    if (!handle.isValid()) {
        std::vector<std::string> features{"ES_FULL_RES_OVER"};
        if (metered) features.push_back("ES_FULL_RES_METERED");
        if (sceneValues) features.push_back("ES_FULL_RES_SCENE_VALUES");
        else if (output_transform_ == OutputTransform::Neutral) features.push_back("ES_TONEMAP_NEUTRAL");
        else if (output_transform_ == OutputTransform::ACES) features.push_back("ES_TONEMAP");
        handle = compileBlit(features);
        if (!handle.isValid()) return;
    }
    Shader* shader = resourceManager_.getShader(handle);
    if (!shader) return;
    if (device_.skipPendingPrograms() && !device_.programReady(shader->handle())) return;
    applyPassPipeline(*shader, /*over=*/true);
    if (shader->hasUniform("u_texture")) shader->setUniform("u_texture", 0);
    if (shader->hasUniform("u_sceneTexture")) shader->setUniform("u_sceneTexture", 1);
    shader->commitParams();
    bindBlitInputs(handle, exposure);
    device_.bindTexture(0, picture);
    if (metered) device_.bindTexture(1, exposureMap);
    drawScreenQuad();
}

void PostProcessPipeline::ensureScreenFBO(u32 width, u32 height) {
    // The composition surface retains the whole screen even when cameras use
    // different sizes for their own captures.
    if (screenFBOCreated_ && screenFBOFormat_ == interFormat()
        && screenFBO_->getWidth() == width && screenFBO_->getHeight() == height) return;
    screenFBO_.reset();
    screenFBOCreated_ = false;

    FramebufferSpec spec;
    // The multi-camera composition surface carries scene values too — same
    // format + filter story as the capture/ping-pong chain (HDR in
    // linear+float mode; bilinear for the blur taps).
    spec.colorFormat = interFormat();
    spec.width = width;
    spec.height = height;
    spec.depthStencil = true;
    spec.linearFilter = true;

    screenFBO_ = Framebuffer::create(device_, spec);
    if (!screenFBO_) {
        ES_LOG_ERROR("PostProcessPipeline: Failed to create screen FBO");
        return;
    }

    screenFBOFormat_ = spec.colorFormat;
    screenFBOCreated_ = true;
}

void PostProcessPipeline::beginScreenCapture(u32 width, u32 height) {
    if (!initialized_ || screenCaptureActive_ || width == 0 || height == 0) return;

    commitFormat();
    ensureScreenFBO(width, height);
    if (!screenFBOCreated_) return;

    device_.beginRenderPass({screenFBO_->handle(), /*clearColor=*/true, /*clearDepth=*/true});
    device_.setViewport(0, 0, width, height);

    screenCaptureActive_ = true;
}

void PostProcessPipeline::endScreenCapture() {
    if (!initialized_ || !screenCaptureActive_) return;

    screenFBO_->unbind();
    screenCaptureActive_ = false;
}

void PostProcessPipeline::executeScreenPasses() {
    if (!initialized_ || !screenFBOCreated_) return;

    auto* device = &device_;
    device->invalidatePipelineCache();
    device->setScissorTest(false);

    ensureGraph();
    if (!graph_) return;

    sceneTexture_ = screenFBO_->getColorAttachment();
    screenFBO_->unbind();

    const u32 cameraW = width_, cameraH = height_;
    const glm::uvec4 cameraViewport{output_vp_x_, output_vp_y_, output_vp_w_, output_vp_h_};
    output_target_fbo_ = FramebufferHandle::Default;
    width_ = screenFBO_->getWidth();
    height_ = screenFBO_->getHeight();
    setOutputViewport(0, 0, width_, height_);
    // The composition surface every camera drew into is NOT a transient (it
    // outlives each camera graph), so this chain imports it and opens a graph
    // of its own.
    graph_->begin(width_, height_);
    runChain(screenPasses_, graph_->importTexture(sceneTexture_, width_, height_));
    // Its own graph and its own run: this chain composes what every camera drew
    // and happens after the last of them ended, so no frame is declaring here.
    graph_->execute();

    width_ = cameraW;
    height_ = cameraH;
    setOutputViewport(cameraViewport.x, cameraViewport.y, cameraViewport.z, cameraViewport.w);
    device->invalidatePipelineCache();
}

u32 PostProcessPipeline::addScreenPass(const std::string& name, resource::ShaderHandle shader) {
    PostProcessPass pass;
    pass.name = name;
    pass.shader = shader;
    pass.enabled = true;

    screenPasses_.push_back(pass);
    return static_cast<u32>(screenPasses_.size() - 1);
}

void PostProcessPipeline::clearScreenPasses() {
    for (auto& pass : screenPasses_) releasePassResources(pass);
    screenPasses_.clear();
}

PostProcessPass* PostProcessPipeline::findScreenPass(const std::string& name) {
    for (auto& pass : screenPasses_) {
        if (pass.name == name) {
            return &pass;
        }
    }
    return nullptr;
}

void PostProcessPipeline::setScreenPassUniformFloat(const std::string& passName,
                                                     const std::string& uniform, f32 value) {
    if (auto* pass = findScreenPass(passName)) {
        pass->floatUniforms[uniform] = value;
        pass->paramDirty = true;
    }
}

void PostProcessPipeline::setScreenPassUniformVec4(const std::string& passName,
                                                    const std::string& uniform,
                                                    const glm::vec4& value) {
    if (auto* pass = findScreenPass(passName)) {
        pass->vec4Uniforms[uniform] = value;
        pass->paramDirty = true;
    }
}

}  // namespace esengine
