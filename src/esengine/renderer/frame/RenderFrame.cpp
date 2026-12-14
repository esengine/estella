// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderFrame.cpp
 * @brief   Assemble and submit shared scene views, lighting and shadow passes.
 */
#include "./RenderFrame.hpp"
#include "../LightPulse.hpp"
#include "../../ui/UIRenderData.hpp"
#ifdef ES_ENABLE_PARTICLES
#include "./GpuParticles.hpp"
#endif
#include "../rhi/Shader.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"
#include "../store/LightStore.hpp"
#include "../draw/BatchBuilder.hpp"
#include "../draw/ImmediateDraw.hpp"
#include "../draw/MeshGeometry.hpp"
#include "../draw/PlacementBounds.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/Light.hpp"
#include "../../ecs/components/Occluder.hpp"
#include "../../ecs/components/ReflectionProbe.hpp"
#include "../../ecs/components/ShadowCaster2D.hpp"
#include "../../ecs/components/SortingGroup.hpp"
#include "../../ecs/components/SpriteMask.hpp"
#include "../../ecs/components/Sprite.hpp"
#include "../../ecs/components/Hierarchy.hpp"
#include "../../ecs/components/MeshRenderer.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../../core/Log.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../../core/Hash.hpp"

#include <glm/gtc/matrix_transform.hpp>
#include <glm/gtc/type_ptr.hpp>
#include "../RenderOrigin.hpp"

#include <algorithm>
#include <span>
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif
#include <cmath>
#include <cstring>
#include <bit>
#include <limits>
#include <utility>
#include <vector>

namespace esengine {

glm::vec3 srgbToLinearCpu(const glm::vec3& c);

f32 Plane::signedDistance(const glm::vec3& point) const {
    return glm::dot(normal, point) + distance;
}

void Frustum::extractFromMatrix(const glm::mat4& vp) {
    const f32* m = glm::value_ptr(vp);

    planes[0].normal = glm::vec3(m[3] + m[0], m[7] + m[4], m[11] + m[8]);
    planes[0].distance = m[15] + m[12];

    planes[1].normal = glm::vec3(m[3] - m[0], m[7] - m[4], m[11] - m[8]);
    planes[1].distance = m[15] - m[12];

    planes[2].normal = glm::vec3(m[3] + m[1], m[7] + m[5], m[11] + m[9]);
    planes[2].distance = m[15] + m[13];

    planes[3].normal = glm::vec3(m[3] - m[1], m[7] - m[5], m[11] - m[9]);
    planes[3].distance = m[15] - m[13];

    planes[4].normal = glm::vec3(m[3] + m[2], m[7] + m[6], m[11] + m[10]);
    planes[4].distance = m[15] + m[14];

    planes[5].normal = glm::vec3(m[3] - m[2], m[7] - m[6], m[11] - m[10]);
    planes[5].distance = m[15] - m[14];

    for (u32 i = 0; i < 6; ++i) {
        f32 len = glm::length(planes[i].normal);
        if (len > 1e-7f) {
            planes[i].normal /= len;
            planes[i].distance /= len;
        }
    }
}

namespace {
/** How far a perspective sun's cascades reach when no shadow distance is set, in metres: a common default reach for a movable light's cascades. */
constexpr f32 DEFAULT_SHADOW_REACH_METERS = 200.0f;

bool outsidePlane(const Plane& plane, const glm::vec3& center, const glm::vec3& halfExtents) {
    const f32 r = halfExtents.x * std::abs(plane.normal.x) +
                  halfExtents.y * std::abs(plane.normal.y) +
                  halfExtents.z * std::abs(plane.normal.z);
    return plane.signedDistance(center) < -r;
}

glm::vec3 supportMinimum(const Plane& plane, const glm::vec3& minimum, const glm::vec3& maximum) {
    return {plane.normal.x < 0.0f ? maximum.x : minimum.x,
            plane.normal.y < 0.0f ? maximum.y : minimum.y,
            plane.normal.z < 0.0f ? maximum.z : minimum.z};
}
}  // namespace

bool Frustum::intersectsAABB(const glm::vec3& center, const glm::vec3& halfExtents) const {
    for (const Plane& plane : planes) {
        if (outsidePlane(plane, center, halfExtents)) return false;
    }
    return true;
}

bool Frustum::intersectsAABB(const glm::vec3& center, const glm::vec3& halfExtents, u32 planesToCheck) const {
    planesToCheck &= kAllPlanes;
    if (planesToCheck == kAllPlanes) return intersectsAABB(center, halfExtents);
    for (; planesToCheck; planesToCheck &= planesToCheck - 1) {
        if (outsidePlane(planes[std::countr_zero(planesToCheck)], center, halfExtents)) return false;
    }
    return true;
}

u32 Frustum::remainingAABBPlanes(const glm::vec3& minimum, const glm::vec3& maximum) const {
    const glm::vec3 largest = glm::max(glm::abs(minimum), glm::abs(maximum));
    u32 mask = 0;
    for (u32 i = 0; i < kPlaneCount; ++i) {
        const Plane& plane = planes[i];
        const f32 magnitude = glm::dot(glm::abs(plane.normal), largest) + std::abs(plane.distance);
        // The group and child tests use different forms of the plane equation.
        // Keep near-boundary planes so rounding in either form cannot skip a test.
        const f32 margin = magnitude * (16.0f * std::numeric_limits<f32>::epsilon());
        if (!(plane.signedDistance(supportMinimum(plane, minimum, maximum)) > margin)) mask |= 1u << i;
    }
    return mask;
}

bool Frustum::containsAABB(const glm::vec3& minimum, const glm::vec3& maximum) const {
    for (const Plane& plane : planes) {
        if (!(plane.signedDistance(supportMinimum(plane, minimum, maximum)) >= 0.0f)) return false;
    }
    return true;
}

bool Frustum::intersectsSweptSphere(const glm::vec3& a, const glm::vec3& b, f32 radius) const {
    for (u32 i = 0; i < 6; ++i) {
        if (planes[i].signedDistance(a) < -radius && planes[i].signedDistance(b) < -radius) return false;
    }
    return true;
}

RenderFrame::RenderFrame(GfxDevice& device, RenderContext& context,
                         resource::ResourceManager& resource_manager)
    : device_(device)
    , context_(context)
    , resource_manager_(resource_manager)
    , pool_(device)
    , target_pool_(device)
    , graph_(device, target_pool_)
    , shadow_pool_(device)
    , velocity_pool_(device)
    , selection_pool_(device)
    , cover_pool_(device) {
    target_manager_.setDevice(device);
}

RenderFrame::~RenderFrame() {
    shutdown();
}

void RenderFrame::init(u32 width, u32 height) {
    width_ = width;
    height_ = height;

    // state_tracker_ is inited once by EstellaContext (its owner); flush()/replay
    // reset() it each frame, so no per-RenderFrame init is needed here.

    // Adopt the boot-declared color space before any shader compiles below —
    // renderer_setColorSpace may run before this frame exists (pre-init).
    linear_color_ = resource::ShaderParser::linearColorSpace();

#ifdef ES_ENABLE_POSTPROCESS
    post_process_ = makeUnique<PostProcessPipeline>(device_, context_, resource_manager_,
                                                    graph_);
    post_process_->setLinearOutput(linear_color_);
    // The requirement may have been declared before the pipeline existed (a depth
    // layer arrives with the project, init happens on the first frame) — and until
    // a frame has answered, the answer is that the capture carries depth.
    applySceneDepthNeed();
    post_process_->init(width, height);
#endif

#ifdef ES_ENABLE_PARTICLES
    gpu_particles_ = makeUnique<GpuParticleWorlds>(device_);
#endif
    if (!skin_cache_) skin_cache_ = makeUnique<SkinCache>(device_);
    pool_.init();
    shadow_pool_.init();
    velocity_pool_.init();
    selection_pool_.init();
    cover_pool_.init();
    shadow_mover_pool_.init();
    cover_mover_pool_.init();
    planar_pool_.init();
    probe_pool_.init();
    batch_shader_id_ = initBatchShader();
    context_.materials().setPremultipliedOutputResolver([this](u32 program) { return premultipliedOutputProgram(program); });

    RenderFrameContext initCtx{
        context_,
        resource_manager_,
        context_.getWhiteTextureId(),
        batch_shader_id_,
        RenderStage::Transparent,
        glm::mat4(1.0f),
        nullptr,
        this
    };
    for (auto& plugin : plugins_) {
        plugin->init(initCtx);
    }
}

void RenderFrame::setUIRenderData(Shared<const ecs::UIRenderData> data) {
    ui_data_ = std::move(data);
    const auto* layout = ui_data_ && ui_data_->laidOut ? ui_data_.get() : nullptr;
    setScreenDomain(layout ? &layout->domain : nullptr);
    setScreenRoots(layout ? &layout->roots : nullptr, layout ? &layout->rootByIndex : nullptr);
    setUITreeLayers(ui_data_ && ui_data_->order.entitySet ? &ui_data_->order.layers : nullptr);
}

void RenderFrame::shutdown() {
    if (ui_data_) setUIRenderData(nullptr);
    for (auto& plugin : plugins_) {
        plugin->shutdown();
    }
    plugins_.clear();
#ifdef ES_ENABLE_PARTICLES
    gpu_particles_.reset();
#endif
    pool_.shutdown();
    shadow_pool_.shutdown();
    velocity_pool_.shutdown();
    selection_pool_.shutdown();
    cover_pool_.shutdown();
#ifdef ES_ENABLE_POSTPROCESS
    receiver_captures_.clear();
    water_sun_ = {};
#endif
    shadow_mover_pool_.shutdown();
    cover_mover_pool_.shutdown();
    if (cover_frame_ubo_ != BufferHandle::Invalid) {
        device_.deleteBuffer(cover_frame_ubo_);
        cover_frame_ubo_ = BufferHandle::Invalid;
    }
    planar_pool_.shutdown();
    swapOverlayOut();
    if (overlay_hold_) overlay_hold_->pool.shutdown();
    overlay_hold_.reset();
    for (auto& segment : segments_) if (segment.hold) segment.hold->pool.shutdown();
    segments_.clear();
    segments_trusted_ = false;
    overlay_valid_ = false;
    probe_pool_.shutdown();
    if (probe_capture_.frameUbo != BufferHandle::Invalid) {
        device_.deleteBuffer(probe_capture_.frameUbo);
        probe_capture_.frameUbo = BufferHandle::Invalid;
    }
    releasePlanarCaptures();
    releaseShadowFrameUbos();
    releaseShadow2DResources();
    releaseShape2DResources();
    releaseFrameScreen();
    releaseRadiance2DResources();
    releaseOverlayBackdrop();
    releaseFrameTargets();
    target_pool_.clear();

#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) {
        post_process_->shutdown();
        post_process_.reset();
    }
#endif

    ES_LOG_INFO("RenderFrame shutdown");
}

void RenderFrame::resize(u32 width, u32 height) {
    width_ = width;
    height_ = height;

#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) {
        post_process_->resize(width, height);
    }
#endif
}

// The scene pass's body. The graph has bound the target and set the camera's
// viewport; this is the draw and the constants it needs current.
bool RenderFrame::gpuDetailWanted() const {
    if (device_.timesPassesByArming()) return false;
#ifdef __EMSCRIPTEN__
    // A harness's switch, read only while the profiler is on: `module.esGpuDetail = true` from the page.
    return gpu_detail_ || EM_ASM_INT({ return Module.esGpuDetail ? 1 : 0; }) != 0;
#else
    return gpu_detail_;
#endif
}

void RenderFrame::submitColorList(DrawList& list, TransientBufferPool& buffers, FrameCapture* capture,
                                  DrawList::Phase phase, const char* prepassCounter) {
    const bool opaque = phase == DrawList::Phase::All || phase == DrawList::Phase::WithoutSceneColor || phase == DrawList::Phase::OpaqueOnly;
    const u32 prepassDraws = depth_prepass_ && opaque ? list.depthPrepassDraws() : 0u;
    const bool prepass = prepassDraws > 0;
    if (opaque && prepass_split_ != PrepassSplit::ColorOnly) ES_PROFILE_COUNTER(prepassCounter, prepassDraws);
    const bool detail = running_pass_timer_ && gpuDetailWanted();
    const auto sinkFor = [this, &list](const char* prefix) {
        rg::PassTimer* timer = running_pass_timer_;
        list.setShaderRunSink([timer, prefix](const char* shader) {
            timer->segment(shader ? std::string(prefix) + shader : std::string("tail"));
        });
    };
    if (prepass && prepass_split_ != PrepassSplit::ColorOnly) {
        ES_PROFILE_SCOPE("render.submit.prepass");
        if (detail) sinkFor("prepass:");
        // The color pass reuses these instance entries, including the individual draws of a capture.
        list.execute(device_, buffers, context_.materials(), context_.getWhiteTextureId(),
                     capture, context_.perDrawBlocks(), phase, DrawList::DrawPass::DepthPrepass);
        if (detail) list.setShaderRunSink(nullptr);
    }
    // The depth half of a scene lit with its own occlusion: the colour follows once the occlusion is worked out from this depth.
    if (prepass_split_ == PrepassSplit::DepthOnly) return;
    if (detail) sinkFor("");
    list.execute(device_, buffers, context_.materials(), context_.getWhiteTextureId(),
                 capture, context_.perDrawBlocks(), phase,
                 prepass ? DrawList::DrawPass::ColorAfterPrepass : DrawList::DrawPass::Color);
    if (detail) {
        running_pass_timer_->segment("tail");
        list.setShaderRunSink(nullptr);
    }
}

u64 RenderFrame::temporalKey() const {
    const u64 camera = static_cast<u64>(current_target_) | (static_cast<u64>(view_id_) << 32);
    return temporal_view_ == 0 ? camera : hash::combine(camera, temporal_view_);
}

void RenderFrame::drawScene(DrawList::Phase phase) {
    // A temporal effect in the chain asks for the picture to be shifted by a different
    // sub-pixel amount each frame, so its history samples what a single frame cannot.
    // The scene only: the overlay and the shadow maps are drawn with constants of their own.
    glm::vec2 jitter{0.0f};
#ifdef ES_ENABLE_POSTPROCESS
    // The atlas the meshes reflect, for an effect that adds a reflection of its own where the scene's ray found none.
    if (post_process_) post_process_->setEnvironmentTexture(environment_texture_id_);
    if (phase == DrawList::Phase::SceneColorOnly || phase == DrawList::Phase::BlendedOnly || phase == DrawList::Phase::ScreenColorOnly
        || prepass_split_ == PrepassSplit::ColorOnly) {
        // The second half of a scene drawn in two: the same camera, shifted the same way, and a frame that must not step the
        // temporal view a second time.
        jitter = scene_jitter_;
    } else if (post_process_ && post_process_->isEngaged()) {
        const u64 view = temporalKey();
        if (post_process_->temporalActive()) {
            jitter = post_process_->beginTemporalView(view_projection_, view);
        } else if (post_process_->cameraMotionWanted()) {
            post_process_->trackView(view_projection_, view);
        } else {
            post_process_->selectView(view);
        }
    }
#endif
    scene_jitter_ = jitter;
#ifdef ES_ENABLE_POSTPROCESS
    const bool singleSample = post_process_ && post_process_->isEngaged() && post_process_->sceneSamples() == 1;
    const bool sharpened = singleSample && post_process_->temporalActive();
    // z: the frame's screen layer the lit shaders read the ambient occlusion from, plus one; zero where it darkens the picture after.
    scene_raster_ = {singleSample ? 1.0f : 0.0f,
                     sharpened ? -context_.qualityValues().get(QualityValue::CutoutMipSharpen) : 0.0f,
                     screen_ao_lit_ ? static_cast<f32>(screen_ao_layer_ + 1) : 0.0f, 0.0f};
#endif
    context_.updateCameraConstants(view_projection_, jitter, scene_raster_, scene_distance_fog_, perspective_clip_planes_);
    // Where THIS camera's pixels sit inside the 2D shadow mask. Per camera because the
    // mask is screen space: two cameras drew into two parts of one target, and a
    // fragment has to read the part its own camera filled.
    if ((shadow2DActive() || shape2DActive()) && width_ > 0 && height_ > 0) {
        const f32 w = static_cast<f32>(width_);
        const f32 h = static_cast<f32>(height_);
        // Rows are bottom-up on every backend (WebGPU turns clip y over to lay them so).
        context_.lights().setMask2DRect(glm::vec4(
            static_cast<f32>(std::max(scene_viewport_.x, 0)) / w,
            static_cast<f32>(std::max(scene_viewport_.y, 0)) / h,
            static_cast<f32>(scene_viewport_.w) / w,
            static_cast<f32>(scene_viewport_.h) / h));
    } else {
        context_.lights().setMask2DRect(glm::vec4(0.0f));
    }

    // Here and not in flush(): the shadow pass runs before this one and decides
    // which atlas tile each light reads, so the block has to go up after it.
    // Multiple views and paused redraws can consume the last completed simulation step.
    // Rebase its absolute window for this draw. Releasing its target invalidates the record.
    WaterSunField field = water_sun_;
    if (cloud_sun_slot_ < 0 || glm::dot(-cloud_sun_aim_, field.sunDirection) < 0.99999f) field = {};
    const auto origin = renderOrigin();
    field.rect.x -= origin.x;
    field.rect.y -= origin.z;
    field.depth.x = static_cast<f32>(field.level - origin.y);
    field.sun.z = static_cast<f32>(cloud_sun_slot_);
    glm::vec4 patternPhase(0.0f);
    if (field.rect.z > 0.0 && field.sun.w != 0.0f) {
        const f32 cell = std::max(static_cast<f32>(field.rect.z) / 21.0f, 1e-4f);
        const glm::dvec2 p = glm::dvec2(origin.x, origin.z) / static_cast<f64>(cell);
        // Match the two frequencies and the integer hash period in WaterSunShader.hpp.
        // Reduce in double precision before adding the phase to render-relative positions on the GPU.
        const auto wrap = [](f64 x) { return static_cast<f32>(std::remainder(x, 10000.0)); };
        const glm::dvec2 q = p * static_cast<f64>(1.37f);
        patternPhase = {wrap(p.x), wrap(p.y), wrap(q.x), wrap(q.y)};
    }
    context_.lights().setWaterSun(glm::vec4(field.rect), field.depth, field.sun, patternPhase);
    // The unit is the water's or the 2D gathered light's (EngineTextureUnits.hpp): the water's when the frame has its field.
    const bool radiance2D = field.texture == TextureHandle::Invalid && radiance_2d_light_texture_ != 0;
    context_.lights().setRadiance2D(radiance2D ? radiance_2d_intensity_ : 0.0f, radiance2D ? radiance_2d_margin_ : 0.0f);
    device_.bindTexture(WATER_SUN_TEXTURE_UNIT, radiance2D ? TextureHandle{radiance_2d_light_texture_}
        : field.texture == TextureHandle::Invalid ? TextureHandle{context_.getWhiteTextureId()} : field.texture);
    // The frame's screen layers, one array on one unit (prepareFrameScreen). Bound only where the frame draws a layer: a lit shader
    // reads none otherwise (u_mask2DRect and raster.z say so), and WebGPU fills an unbound array binding with a blank one.
    if (const TextureHandle layers = frameScreenTexture(); layers != TextureHandle::Invalid) device_.bindTexture(FRAME_SCREEN_TEXTURE_UNIT, layers);
    context_.lights().uploadAndBind();

    {
        ES_PROFILE_SCOPE("render.submit");
#ifdef ES_ENABLE_POSTPROCESS
        draw_list_.setGBufferPass(post_process_ && post_process_->sceneHasGBuffer());
#endif
        draw_list_.setLayerAlpha(true);
        draw_list_.setSceneDistanceFog(scene_distance_fog_.range.z > 0.0f);
        submitColorList(draw_list_, pool_, &frame_capture_, phase, "render.prepass.draws");
        draw_list_.setLayerAlpha(false);
        draw_list_.setSceneDistanceFog(false);
        draw_list_.setGBufferPass(false);
        if (device_.skipPendingPrograms()) {
            ES_PROFILE_COUNTER("render.draws.waitingForProgram", draw_list_.skippedForProgram());
            stats_.waiting_for_program = draw_list_.skippedForProgram();
            ES_PROFILE_COUNTER("render.programs.pending", device_.pendingProgramCount());
        }
        // What the probe volumes cost the frame: draws that read the brick atlas per pixel, draws that read one value,
        // and what the atlas holds on the GPU (0 while nothing reads it per pixel).
        {
            const ProbeStore& probes = context_.probes();
            ES_PROFILE_COUNTER("render.probes.perPixelDraws", probes.perPixelDraws());
            ES_PROFILE_COUNTER("render.probes.perObjectDraws", probes.perObjectDraws());
            ES_PROFILE_COUNTER("render.probes.atlasBytes", probes.atlasTexture() != 0 ? probes.atlasBytes() : 0);
        }
    }

    // Handed over to whatever the graph runs next. Blend/depth/colour-mask come
    // from each fullscreen pass's own pipeline, but scissor is dynamic state and
    // a chain pass would inherit whatever the last scene draw left.
    device_.invalidatePipelineCache();
    device_.setScissorTest(false);
}

// The atlas texture this frame published, unpublished — the target behind it is
// the graph's loan. Owed by a new frame, a device loss and shutdown, because the
// id the receiving draws were keyed by names nothing once its device is gone.
void RenderFrame::releaseFrameTargets() {
    shadow_texture_id_ = 0;
}

void RenderFrame::setShadowView(const glm::mat4* viewProjection) {
    shadow_view_set_ = viewProjection != nullptr;
    if (!viewProjection) return;
    shadow_view_projection_ = *viewProjection;
    shadow_frustum_.extractFromMatrix(*viewProjection);
}

void RenderFrame::beginFrame() {
    // A view shared by the cameras of one frame (a headset's eyes) is that frame's alone, and so is its collect.
    shadow_view_set_ = false;
    collect_view_set_ = false;
    replay_ready_ = false;
    if (ui_data_) setUIRenderData(nullptr);
    ++planar_frame_;
#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) post_process_->setRenderFrame(planar_frame_);
#endif
    if (skin_cache_) skin_cache_->beginFrame(planar_frame_);
    // An overlay left open by a host that never closed it gives the frame its pool and list back.
    swapOverlayOut();
    overlay_active_ = false;
    overlay_segmented_ = false;
    overlay_passes_ = 0;
#ifdef ES_ENABLE_PARTICLES
    if (gpu_particles_) gpu_particles_->beginFrame();
#endif
    for (auto it = planar_captures_.begin(); it != planar_captures_.end();) {
        if (frame_collected_ && it->second.lastSeen + 1 < planar_frame_) {
            if (it->second.frameUbo != BufferHandle::Invalid) device_.deleteBuffer(it->second.frameUbo);
            it = planar_captures_.erase(it);
        } else ++it;
    }
    // Here and not at end(), which runs once per CAMERA: every camera plans and
    // renders its own maps, and the pool hands the same physical atlas to each in
    // turn. Then one tick of the clock, by the frame that owns the pool.
    releaseFrameTargets();
    target_pool_.age();

    // Last frame's answer becomes this frame's, once. A frame that collected
    // nothing answered nothing — an editor frame that only blits, a frame the host
    // skipped — so it neither latches nor releases.
    if (frame_collected_) {
        depth_answered_ = true;
        if (frame_depth_seen_) depth_seen_ = true;
        scene_picture_seen_ = frame_scene_picture_seen_;
    }
    frame_scene_picture_seen_ = false;
    frame_collected_ = false;
    frame_depth_seen_ = false;
    applySceneDepthNeed();

    // Counted over the whole frame rather than per camera, because a selection is
    // one view's answer: the same object seen by two cameras is two selections, and
    // that they can differ is the whole claim.
    lod_counts_ = {};
    // On a monotonic clock, not the game's: a fade must finish in a paused editor view and in a game slowed or stopped.
    lod_worlds_.beginFrame(es_profile_now_ms() / 1000.0);

    // The per-draw blocks go back at the FRAME boundary and not at each pass's:
    // a frame reaches the device as several passes with one submission behind
    // them, so a buffer reused between two of them is read by both.
    context_.beginPerDrawBlocks();
    frame_capture_.beginFrame();

    // The frame's tally, over every camera and the overlay.
    stats_ = Stats{};
    frame_merged_ = 0;
    std::fill(std::begin(frame_breaks_), std::end(frame_breaks_), 0u);
}

void RenderFrame::applySceneDepthNeed() {
#ifdef ES_ENABLE_POSTPROCESS
    if (!post_process_) return;
    bool computeNeedsDepth = false;
#ifdef ES_ENABLE_PARTICLES
    computeNeedsDepth = gpu_particles_ && gpu_particles_->wantsDepth();
#endif
    post_process_->setComputeNeedsDepth(computeNeedsDepth || scene_picture_seen_);
    // An editor selection is outlined over the scene's depth (declareSelectionMask), so it engages the chain and keeps that depth readable.
    const bool outlining = !view_selection_.empty() && device_.supportsFloatTargets();
    post_process_->setSelectionWanted(outlining);
    post_process_->setSceneNeedsDepth(!depth_answered_ || depth_seen_ || computeNeedsDepth || scene_picture_seen_
                                      || draw_list_.depthMask() != 0 || outlining);
#endif
}

bool RenderFrame::postEngaged() const {
#ifdef ES_ENABLE_POSTPROCESS
    return !data_pass_ && post_process_ && post_process_->isEngaged();
#else
    return false;
#endif
}

void RenderFrame::begin(const glm::mat4& view_projection, RenderTargetManager::Handle target) {
    begin(view_projection, target, PassClear{});
}

void RenderFrame::begin(const glm::mat4& view_projection, RenderTargetManager::Handle target,
                        const PassClear& camera_clear) {
#ifdef ES_ENABLE_PARTICLES
    if (gpu_particles_) gpu_particles_->beginPass();
#endif
    // Emptied before the device is asked, so a refused frame starts empty too: the host still submits text and skinned batches into
    // it, and while a lost device waits for its content no end() ever ran to empty them, so the staging grew every frame until an
    // allocation of gigabytes failed.
    pool_.beginFrame();
    projected_bake_resources_.clear();
    draw_list_.clear();
    for (auto& plugin : plugins_) plugin->beginPass();
    clip_state_.clear();
    // A list collected now is this camera's; whether another may draw it again is decided when it is collected.
    replay_ready_ = false;
    replaying_ = false;
    openView(view_projection, target, camera_clear);
}

bool RenderFrame::beginReplay(const glm::mat4& view_projection, RenderTargetManager::Handle target, const PassClear& camera_clear) {
    if (!replay_ready_) return false;
    // The list, its staging and its clip rects stand; the passes this camera declares are declared again.
    projected_bake_resources_.clear();
    replaying_ = true;
    openView(view_projection, target, camera_clear);
    // Finalized and uploaded already: end() draws it as it is.
    if (in_frame_) flushed_ = true;
    return true;
}

void RenderFrame::setCollectView(const glm::mat4* viewProjection) {
    collect_view_set_ = viewProjection != nullptr;
    if (!viewProjection) return;
    collect_view_projection_ = *viewProjection;
    collect_frustum_.extractFromMatrix(*viewProjection);
}

void RenderFrame::setPerspectiveClipPlanes(f32 nearPlane, f32 farPlane) {
    if (!in_frame_ || !(nearPlane > 0.0f && farPlane > nearPlane && std::isfinite(farPlane))) return;
    const glm::mat4& p = view_projection_;
    const glm::vec3 w(p[0].w, p[1].w, p[2].w);
    const f32 length = glm::length(w);
    if (!(length > 0.0f) || !std::isfinite(length)) return;

    // Clip W is the axial view depth. The projection's Z row can round the
    // authored far plane away even though this row still represents the view.
    const glm::vec3 forward = w / length;
    frustum_.planes[4] = {forward, (p[3].w - nearPlane) / length};
    frustum_.planes[5] = {-forward, (farPlane - p[3].w) / length};
    perspective_clip_planes_ = {nearPlane, farPlane, 0.0f, 0.0f};
}

void RenderFrame::openView(const glm::mat4& view_projection, RenderTargetManager::Handle target,
                           const PassClear& camera_clear) {
    // A chain that is engaged draws the scene into a capture exactly as big as the camera's rect, and only its present lands at
    // the rect's offset (setOutputViewport). So the camera's rect starts at the capture's origin: left at the camera's own x/y
    // it names pixels outside the capture, and a camera that does not start at the window's corner (the right half of a split,
    // a minimap) drew nothing at all whenever the frame was linear, tone mapped or post-processed.
    PassClear clear = camera_clear;
#ifdef ES_ENABLE_POSTPROCESS
    data_pass_ = camera_clear.data;
    if (post_process_) {
        post_process_->setBackgroundSky(false);
        const auto* rt = target_manager_.get(target);
        post_process_->setOutputTarget(rt ? rt->getFramebuffer() : FramebufferHandle::Default);
    }
    if (postEngaged()) {
        clear.x = 0;
        clear.y = 0;
    }
#endif

    // A lost device makes the whole frame meaningless, so it is refused here
    // rather than discovered by each pass and readback failing separately.
    // in_frame_ stays false, which makes end() a no-op too: no half-frame.
    if (!device_.beginDeviceFrame()) {
        in_frame_ = false;
        return;
    }

    view_projection_ = view_projection;
    frustum_.extractFromMatrix(view_projection);
    perspective_clip_planes_ = glm::vec4(0.0f);
    // A camera that names no view looks from the shared default one rather than
    // remembering the levels the previous camera settled on.
    view_id_ = 0;
    current_target_ = target;
    current_stage_ = RenderStage::Transparent;
    in_frame_ = true;
    frame_capture_.beginPass(CapturePass::Scene);

    openPass(clear, target);
    scene_open_depth_tested_draws_ = device_.depthTestedDrawCount();

    // The rect this camera draws into, taken where the camera STATES it — a zero size
    // means the whole target, as it does to a pass. Read off the device at flush it is
    // whatever the collect between left there, and one camera covered the other.
    scene_viewport_ = {clear.x, clear.y, clear.w, clear.h};
    scene_distance_fog_ = {};
    scene_clears_depth_ = clear.depth;

    // What the scene pass writes. With a chain engaged the capture is already a
    // graph resource (the pipeline declared it when it opened); without one the
    // frame's own target is imported, and the graph culls back from it.
    scene_resource_ = rg::kNoResource;
#ifdef ES_ENABLE_POSTPROCESS
    if (postEngaged()) {
        scene_resource_ = post_process_->sceneResource();
    }
#endif
    if (scene_resource_ == rg::kNoResource) {
        graph_.begin(width_, height_);
        scene_resource_ = graph_.importTarget(scene_fbo_, width_, height_);
    }
}

// Opening the frame's target: the load-op clear, the post-process capture when
// one is engaged, the default surface otherwise. Bound EAGERLY, before the graph
// runs, so a host draw between this call and end() lands in the scene.
void RenderFrame::openPass(const PassClear& clear, RenderTargetManager::Handle target) {
    const bool usePostProcess = postEngaged();

    // The pass's load-op clear, values carried in the desc (never sticky device
    // state). Region-scoped when the caller renders one camera's viewport of a
    // shared target.
    RenderPassDesc pass{};
    pass.clearColor = clear.color;
    pass.clearDepth = clear.depth;
    // Stencil shares depth's attachment, so it clears on the same terms and costs the same
    // load-op. A frame keeping last frame's stencil cuts along a mask that has since moved;
    // a camera deliberately keeping depth means to keep that cut too.
    pass.clearStencil = clear.depth;
    // Authored clear colors are sRGB; the linear frame clears in linear light. A data pass clears to the numbers it was given.
    const glm::vec3 clearRgb = linear_color_ && !clear.data
        ? srgbToLinearCpu({clear.colorValue.r, clear.colorValue.g, clear.colorValue.b})
        : glm::vec3{clear.colorValue.r, clear.colorValue.g, clear.colorValue.b};
    pass.clearColorValue[0] = clearRgb.r;
    pass.clearColorValue[1] = clearRgb.g;
    pass.clearColorValue[2] = clearRgb.b;
    pass.clearColorValue[3] = clear.colorValue.a;
    scene_clear_ = glm::make_vec4(pass.clearColorValue);
#ifdef ES_ENABLE_POSTPROCESS
    // An effect that lays a sky UNDER the scene needs the scene's alpha to be its coverage, which a clear to nothing makes it.
    if (usePostProcess && post_process_->sceneCoverageWanted()) {
        for (f32& channel : pass.clearColorValue) channel = 0.0f;
    }
    // A camera that keeps the colour under it still draws into a capture of its own when the frame is linear or has an
    // output transform. The capture starts transparent and the present lays it over the camera beneath by coverage, rather
    // than replacing that camera's picture with black around a held gun.
    if (usePostProcess && !clear.color) {
        // The SDK may have already opened the capture with its default
        // clear. Clear the private colour target here before the overlay draws.
        pass.clearColor = true;
        for (f32& channel : pass.clearColorValue) channel = 0.0f;
        post_process_->setPresentOver(true);
    }
#endif
    pass.clearX = clear.x;
    pass.clearY = clear.y;
    pass.clearW = clear.w;
    pass.clearH = clear.h;

    if (usePostProcess) {
#ifdef ES_ENABLE_POSTPROCESS
        // Fresh begin: colors the capture's own load-op clear. When TS already
        // began the capture (renderCamera drives pp.begin first) this no-ops.
        post_process_->begin(pass.clearColorValue);
        // Then BIND it, clear or no clear: this is where the frame gets its target
        // back after the shadow pass drew through one of its own. Skipping it for
        // a camera with nothing to clear left the atlas current — a black frame.
        pass.target = post_process_->currentSceneFBO();
        device_.beginRenderPass(pass);
        if (device_.supportsColorCheckpoint() && clear.color && clear.depth &&
            post_process_->sceneSamples() > 1 && context_.materials().hasSceneColorMaterial()) {
            const auto [width, height] = graph_.extentOf(post_process_->sceneResource());
            if (clear.x == 0 && clear.y == 0 && (clear.w == 0 || (clear.w == width && clear.h == height))) {
                device_.beginColorCheckpoint(pass.target, pass.clearColorValue);
            }
        }
#endif
    } else if (target != RenderTargetManager::INVALID_HANDLE) {
        auto* rt = target_manager_.get(target);
        if (rt) {
            pass.target = rt->getFramebuffer();
            device_.beginRenderPass(pass);
        }
    } else {
        // The scene may be rendering into the TS screen-capture FBO (screen post
        // stack without a per-camera stack): the clear must land on that surface —
        // blind-rebinding the default target here would break the capture.
#ifdef ES_ENABLE_POSTPROCESS
        if (post_process_) pass.target = post_process_->currentSceneFBO();
#endif
        device_.beginRenderPass(pass);
    }

    // What the scene pass will draw into. Bound already, because a host draw
    // between this call and the graph's run (the editor's grid) has to land in
    // the scene; the pass re-opens it with a load, so that work survives.
    scene_fbo_ = pass.target;
}

// What a finalized list cost, added to the frame's tally. Accumulated rather
// than assigned because a frame reports more than one list: the scene's, and the
// screen overlay's after every camera.
void RenderFrame::accumulateStats(const DrawList& list) {
    stats_.draw_calls += list.mergedDrawCallCount();
    for (u32 i = 0; i < list.commandCount(); ++i) {
        const auto& cmd = list.command(i);
        // An instanced command holds ONE copy of the geometry and draws it
        // instance_count times; a batched one merged its indices in already. The
        // multiply is what stops the number meaning two things on the two paths.
        stats_.triangles += (cmd.index_count / 3) * (cmd.instance_count ? cmd.instance_count : 1);
    }
    stats_.sprites += list.sourceEntityCount(RenderType::Sprite) + list.sourceEntityCount(RenderType::UIElement);
    stats_.text += list.sourceEntityCount(RenderType::Text);
    stats_.meshes += list.sourceEntityCount(RenderType::Mesh) + list.sourceEntityCount(RenderType::ExternalMesh)
                   + list.sourceEntityCount(RenderType::Trail);
#ifdef ES_ENABLE_PARTICLES
    stats_.particles += list.sourceEntityCount(RenderType::Particle);
#endif
    stats_.shapes += list.sourceEntityCount(RenderType::Shape);
    stats_.skeletal += list.sourceEntityCount(RenderType::Skeletal);
}

void RenderFrame::flush() {
    if (!in_frame_ || flushed_) return;

    flushed_ = true;

    // The device can still die between begin() and here — a GL error check, a
    // spontaneous WebGPU callback. Marked flushed above first, so end() does not
    // come back for a second attempt at a frame that has nowhere to go.
    if (!device_.isDeviceUsable()) return;

    // Drop any pipeline a prior phase left bound, so the first draw re-applies its state.
    device_.invalidatePipelineCache();

    // finalize() sorts + coalesces and rewrites per-vertex texIndex into the staging, so it
    // must run before upload() ships that staging to the GPU. Both stay here rather
    // than riding the pass: the counters below read what finalize decided, and the
    // host asks for them before the graph has run.
    {
        ES_PROFILE_SCOPE("render.finalize");
        // Around the CALLS, which are synchronous: what the device does with an
        // upload afterwards is its own clock and cannot be read off this one.
        {
            ES_PROFILE_SCOPE("render.finalize.drawList");
            draw_list_.finalize(pool_);
        }
        {
            ES_PROFILE_SCOPE("render.finalize.upload");
            pool_.upload(/*meshStagingSealed=*/true);
        }
    }

    accumulateStats(draw_list_);

    // What the frame's render targets cost. The atlas and every chain
    // intermediate come out of one pool, so one number answers for all of them —
    // and a pool that stopped giving targets back is visible in no pixel.
    tallyPass(draw_list_);
}

void RenderFrame::endFrame() {
    // The frame's GPU timing, closed over every graph it ran, before the device closes the frame.
    if (gpu_frame_open_) {
        gpu_frame_open_ = false;
        if (gpu_frame_passes_ && pass_timer_) {
            rg::PassTimer& passTimer = *pass_timer_;
            passTimer.endFrame();
            // Since the timer was made: frames read back, dropped before the device answered, and disturbed. A pass time that does
            // not move while frames are drawn is explained by these.
            ES_PROFILE_COUNTER("render.gpuTimer.read", passTimer.framesRead());
            ES_PROFILE_COUNTER("render.gpuTimer.dropped", passTimer.framesDropped());
            ES_PROFILE_COUNTER("render.gpuTimer.disjoint", passTimer.framesDisjoint());
            ES_PROFILE_COUNTER("render.gpuTimer.skipped", passTimer.framesSkipped());
            // The scope names are the passes' own, under pass/ so they cannot meet a scope of another kind; passes that share a
            // name, in one graph or several, are one scope (PassTimer sums them).
            for (const auto& e : passTimer.last()) {
                pass_scope_names_.try_emplace(e.name, std::string("pass/") + e.name);
                FrameProfiler::get().gpuScope(pass_scope_names_[e.name].c_str(), e.ms);
            }
            stats_.gpu_time_ms = passTimer.lastTotalMs();
        } else if (!gpu_frame_passes_) {
            gpu_timer_.end(device_);
            stats_.gpu_time_ms = gpu_timer_.lastMs();
        }
        if (stats_.gpu_time_ms >= 0.0f) FrameProfiler::get().gpuScope("graph", stats_.gpu_time_ms);
    }
    frame_capture_.endFrame();
    if (ui_data_) setUIRenderData(nullptr);
    device_.endFrame();
    stats_.gpu_draws = device_.takeDraws();
    publishFrameCounters();
    // Once per frame and not per camera: a commit at each camera's end kept only
    // the last camera's scopes and counters.
    FrameProfiler::get().commit();
}

// What one real pass's merge decided, added to the frame's tally. A preview
// surface finalizes a list too, and is not part of the frame.
void RenderFrame::tallyPass(const DrawList& list) {
    frame_merged_ += list.mergedAwayCount();
    for (u32 r = 1; r < static_cast<u32>(BatchBreak::Count); ++r) {
        frame_breaks_[r] += list.breakCount(static_cast<BatchBreak>(r));
    }
}

void RenderFrame::publishFrameCounters() {
    if (!FrameProfiler::get().enabled()) return;
    ES_PROFILE_COUNTER("batch.draws", stats_.draw_calls);
    ES_PROFILE_COUNTER("render.gpu.draws", stats_.gpu_draws);
    ES_PROFILE_COUNTER("batch.merged", frame_merged_);
    // Every material bake drawn since the renderer started: a check that a baked surface was drawn at all, which no pixel of a correct
    // one tells from the same surface drawn live.
    ES_PROFILE_COUNTER("render.bakes.drawn", material_bakes_drawn_);
    // Emitted per reason and only where it happened, so a clean frame publishes
    // nothing rather than a wall of zeroes for a caller to read past.
    for (u32 r = 1; r < static_cast<u32>(BatchBreak::Count); ++r) {
        if (frame_breaks_[r] == 0) continue;
        FrameProfiler::get().counter(batchBreakCounter(static_cast<BatchBreak>(r)), frame_breaks_[r]);
    }
    // The shadow atlas is the frame's own and kept, not pooled, and counted with the pool it used to come from: a colour and a
    // depth texel per atlas texel, four bytes each, as the pool counts its own.
    const u64 atlasSide = shadow_target_ ? shadow_target_->getWidth() : 0u;
    ES_PROFILE_COUNTER("render.targets", target_pool_.count() + (shadow_target_ ? 1u : 0u));
    ES_PROFILE_COUNTER("render.targets.bytes", target_pool_.bytes() + atlasSide * atlasSide * 8u);
    // Memory on the other side: pixels and buffers the device copies so they
    // survive a loss, which no GPU figure counts.
    ES_PROFILE_COUNTER("render.retained.bytes", device_.retainedBytes());

    ES_PROFILE_COUNTER("render.culled", stats_.culled);
    // Which question did the culling, and how much was declared to do it with. A
    // scene whose occluders stopped being taken — turned past the near plane, or
    // authored to nothing — reads zero boxes here while render.culled says nothing.
    ES_PROFILE_COUNTER("render.cull.occluded", stats_.occluded);
    ES_PROFILE_COUNTER("render.cull.occluders", occlusion_.boxes());
    ES_PROFILE_COUNTER("render.reflection.probes", context_.reflections().count());
    ES_PROFILE_COUNTER("render.sprites", stats_.sprites);
    // Light slots the lit quads were spared: a light out of reach added nothing before either, so no pixel says whether it is skipped.
    ES_PROFILE_COUNTER("render.lights2d.spared", stats_.lightsSpared);
    // The same for what has no quads of its own to say it (a tilemap's strips): how many (screen tile, loop light) pairs are left set.
    ES_PROFILE_COUNTER("render.lights2d.tileBits", context_.lights().loopTileBits());
    ES_PROFILE_COUNTER("render.lights3d.tileBits", context_.lights().loopTileBits3D());
    ES_PROFILE_COUNTER("render.lights.loop", context_.lights().count());
    ES_PROFILE_COUNTER("render.lights.tiled", context_.lights().tiledCount());
    // The 3D path had no counter at all, and its cost is the one a pixel hides
    // best: identical geometry drawn N times merges into ONE instanced call, so
    // batch.draws does not move when a cull stops working. These two do.
    ES_PROFILE_COUNTER("render.meshes", stats_.meshes);
    ES_PROFILE_COUNTER("render.triangles", stats_.triangles);
    ES_PROFILE_COUNTER("render.text", stats_.text);
    ES_PROFILE_COUNTER("render.lod.groups", lod_counts_.selections);
    ES_PROFILE_COUNTER("render.lod.level0", lod_counts_.level[0]);
    ES_PROFILE_COUNTER("render.lod.level1", lod_counts_.level[1]);
    ES_PROFILE_COUNTER("render.lod.level2", lod_counts_.level[2]);
    ES_PROFILE_COUNTER("render.lod.level3", lod_counts_.level[3]);
    ES_PROFILE_COUNTER("render.lod.culled", lod_counts_.culled);
    ES_PROFILE_COUNTER("render.shapes", stats_.shapes);
#ifdef ES_ENABLE_PARTICLES
    ES_PROFILE_COUNTER("render.particles", stats_.particles);
    // What the compute-simulated emitters asked of the GPU: a scene whose emitters fell back to the CPU reads zero here.
    ES_PROFILE_COUNTER("render.particles.gpuSlots", gpu_particles_ ? gpu_particles_->drawnSlots() : 0u);
#endif
}

void RenderFrame::selectSceneDepthEncoding() {
#ifdef ES_ENABLE_POSTPROCESS
    const f32 nearPlane = perspective_clip_planes_.x;
    if (!(nearPlane > 0.0f && perspective_clip_planes_.y / nearPlane >= static_cast<f32>(widePerspectiveDepthRatio()))) return;

    // An isolated scene can keep precise depth after color-only underlays such
    // as the editor grid. Earlier depth-tested draws have already used linear depth.
    if (!postEngaged() || collect_view_set_ || replaying_ || !scene_clears_depth_
        || scene_resource_ != post_process_->sceneResource()
        || scene_open_depth_tested_draws_ != device_.depthTestedDrawCount()) return;
    if (!post_process_->supportsLogarithmicSceneDepth()) {
        ES_PROFILE_COUNTER("render.depth.incompatiblePostProcess", 1u);
        return;
    }

    auto ctx = makeContext();
    std::unordered_map<u32, u32> variants;
    const auto resolve = [&](u32 original) {
        auto [entry, fresh] = variants.try_emplace(original, 0);
        if (!fresh || original == 0) return entry->second;
        u32 program = logarithmicBatchProgram(original);
        if (program == original) {
            program = context_.materials().logarithmicDepthProgram(original);
            for (const auto& plugin : plugins_) {
                if (program != 0) break;
                program = plugin->logarithmicDepthProgram(ctx, original);
            }
        }
        return entry->second = program;
    };
    const std::array lists{&draw_list_, &velocity_list_, &selection_list_};
    for (const DrawList* list : lists) {
        for (u32 i = 0; i < list->mergedDrawCallCount(); ++i) {
            const auto& cmd = list->commands()[i];
            if (!cmd.depth_test) continue;
            if (resolve(cmd.shader_id) == 0 || (cmd.surface_shader_id != 0 && resolve(cmd.surface_shader_id) == 0)) {
                ES_PROFILE_COUNTER("render.depth.incompatibleProgram", cmd.shader_id);
                return;
            }
            // A generated material depth program may not have a matching variant. Its
            // colour draw then uses the ordinary strict test against the scene.
            if (cmd.depth_shader_id != 0) resolve(cmd.depth_shader_id);
        }
    }
    const auto programReady = [this](ShaderHandle program) {
        const bool ready = program != ShaderHandle::Invalid
            && (device_.skipPendingPrograms() ? device_.programReady(program) : device_.finishProgram(program));
        if (!ready) { ES_PROFILE_COUNTER("render.depth.waitingForProgram", 1u); }
        return ready;
    };
    for (const auto& [original, alternate] : variants) {
        if (alternate == 0) continue;
        if (!programReady(ShaderHandle{alternate})) return;
    }
    if (variants.empty()) return;
    if (presented_overlay_draw_) {
        // Deferred world overlays share the scene pass and its camera constants.
        // Select both encodings together, even when a variant is still linking.
        const auto usage = presented_overlay_draw_->deferredDepthUsage();
        const ShaderHandle streamed{usage.streamed ? batchProgram({"ES_LOG_SCENE_DEPTH"}) : 0};
        const ShaderHandle instanced{usage.instanced ? batchProgram({"INSTANCED", "ES_LOG_SCENE_DEPTH"}) : 0};
        if ((usage.streamed && !programReady(streamed)) || (usage.instanced && !programReady(instanced))) return;
        if (usage.streamed || usage.instanced) presented_overlay_draw_->useDeferredDepthPrograms(streamed, instanced);
    }
    for (DrawList* list : lists) list->useSceneDepthPrograms(variants);
    perspective_clip_planes_.z = 1.0f;
    ES_PROFILE_COUNTER("render.depth.logarithmic", 1u);
#endif
}

void RenderFrame::end() {
    if (!in_frame_) return;

    if (!flushed_) {
        flush();
    }
    selectSceneDepthEncoding();

    const bool usePostProcess = postEngaged();
#ifdef ES_ENABLE_POSTPROCESS
    bool sceneAlphaIsCoverage = false;
#endif

    // Everything this camera draws, declared in one place and run once. The
    // scene is a pass like the effects that read it: the graph binds its target,
    // sets the camera's rect and calls drawScene.
    if (scene_resource_ != rg::kNoResource) {
        rg::PassDesc scene;
        scene.name = "scene";
        scene.write = scene_resource_;
        scene.viewportX = static_cast<u32>(std::max(scene_viewport_.x, 0));
        scene.viewportY = static_cast<u32>(std::max(scene_viewport_.y, 0));
        scene.viewportW = scene_viewport_.w;
        scene.viewportH = scene_viewport_.h;
        // Named, not read: every draw that receives a shadow carries the atlas in
        // its own key, so the graph owes the scene ordering and lifetime but must
        // not spend a texture unit on it.
        if (shadow_resource_ != rg::kNoResource) {
            scene.dependencies.push_back(shadow_resource_);
        }
        // The same terms for the 2D mask: every Lit draw samples it through a pinned
        // unit, so the graph owes the scene its ordering and its lifetime, not a bind.
        if (shape_2d_resource_ != rg::kNoResource) {
            scene.dependencies.push_back(shape_2d_resource_);
        }
        for (const Shadow2DMask& mask : shadow_2d_masks_) {
            if (mask.resource != rg::kNoResource) scene.dependencies.push_back(mask.resource);
        }
        if (radiance_2d_light_ != rg::kNoResource) scene.dependencies.push_back(radiance_2d_light_);
        if (planar_resource_ != rg::kNoResource) scene.dependencies.push_back(planar_resource_);
        scene.dependencies.insert(scene.dependencies.end(), projected_bake_resources_.begin(), projected_bake_resources_.end());
#ifdef ES_ENABLE_PARTICLES
        // The particles a kernel advances this frame are drawn by the scene, so it runs first.
        if (gpu_particles_) {
            gpu_particles_->declare(graph_, scene.dependencies);
        }
#endif
        // A surface that refracts has to see what stands behind it, and what stands behind it is the opaque scene: the pass is
        // drawn in two, with a copy of the picture taken between. Only where the scene is a texture a pass can read (a chain is
        // engaged) and a draw in the list asks for the copy.
        bool glass = false;
#ifdef ES_ENABLE_POSTPROCESS
        glass = usePostProcess && draw_list_.anyUsesSceneColor(context_.materials());
#endif
        bool screen = false;
#ifdef ES_ENABLE_POSTPROCESS
        screen = usePostProcess && draw_list_.anyUsesScreenColor(context_.materials());
#endif
        draw_list_.setDeferScreenColor(screen);
        // A blended surface (a pane, a particle, a leaf card) writes no depth, so drawn before the water it is covered by it wherever the water is in
        // front of the pixel's opaque, whichever side of the surface it is on. So where there are any, the scene is built in layers: the opaque
        // scene, then the blended draws over it (the picture the water refracts, so what is under the surface is seen through it), then the opaque
        // scene put back and the water drawn, and last the blended draws once more, depth-tested against the water now: those in front of the
        // surface land on it, those behind it fail and are only seen through it. The pixels the water does not cover were put back, so they are blended once.
        bool layered = false;
#ifdef ES_ENABLE_POSTPROCESS
        // Screen-colour draws come after both phases and do not need a replay.
        layered = glass && draw_list_.anyBlendedWithoutSceneColor(context_.materials());
#endif
        rg::PassDesc screenPass;
        if (screen) screenPass = scene;
        bool depthFade = false;
#ifdef ES_ENABLE_POSTPROCESS
        depthFade = usePostProcess && !glass && draw_list_.anyUsesSceneDepth(context_.materials()) && post_process_->canGrabDepth();
#endif
#ifdef ES_ENABLE_POSTPROCESS
        rg::ResourceId opaqueSamples = rg::kNoResource;
        if (layered && post_process_->sceneSamples() > 1 && device_.supportsColorSampleCopy()) {
            auto desc = post_process_->grabTarget();
            desc.samples = post_process_->sceneSamples();
            opaqueSamples = graph_.createExternalTarget(desc);
        }
        // The grab passes sample a resolve but leave the original attachments
        // intact. Restoring a resolved image for layered refraction loses the
        // association between its original colour and depth samples.
        if (usePostProcess && scene_clears_depth_
            && post_process_->sceneCoverageWanted(post_process_->presentsOver() || scene_clear_ == glm::vec4(0.0f))) {
            const bool useColorCheckpoint = layered && opaqueSamples == rg::kNoResource &&
                device_.colorCheckpointComplete(scene_fbo_);
            sceneAlphaIsCoverage = post_process_->sceneSamples() == 1
                || draw_list_.prepareSampleCoverage(device_, context_.materials(),
                    !layered || opaqueSamples != rg::kNoResource || useColorCheckpoint,
                    post_process_->sceneHasGBuffer(), useColorCheckpoint);
        }
        if (usePostProcess && scene_clears_depth_ && !glass && !screen && !depthFade) {
            SceneDistanceFog fog = post_process_->sceneDistanceFog();
            if (fog.range.z > 0.0f && draw_list_.supportsSceneDistanceFog(device_)) {
                const auto width = scene_viewport_.w > 0 ? scene_viewport_.w : width_;
                const auto height = scene_viewport_.h > 0 ? scene_viewport_.h : height_;
                if (width > 0 && height > 0) {
                    fog.rasterRect = {static_cast<f32>(scene.viewportX), static_cast<f32>(scene.viewportY),
                                      1.0f / static_cast<f32>(width), 1.0f / static_cast<f32>(height)};
                    scene_distance_fog_ = fog;
                    post_process_->setSceneDistanceFogApplied(true);
                }
            }
        }
#endif
        rg::PassDesc glassPass;
        rg::PassDesc blendedPass, overPass;
        rg::ResourceId grabOpaque = rg::kNoResource;
        rg::ResourceId grab = rg::kNoResource;
        rg::ResourceId grabDepth = rg::kNoResource;
        if (depthFade) {
#ifdef ES_ENABLE_POSTPROCESS
            grabDepth = graph_.createTarget(post_process_->grabDepthTarget());
            blendedPass = scene;
            blendedPass.name = "scene-blended";
            blendedPass.dependencies.push_back(grabDepth);
            blendedPass.execute = [this, grabDepth, screen](const rg::PassContext&) {
                context_.materials().setSceneDepth(graph_.textureOf(grabDepth));
                drawScene(DrawList::Phase::BlendedOnly);
                context_.materials().setSceneDepth(TextureHandle::Invalid);
                if (!screen && presented_overlay_draw_) presented_overlay_draw_->flushDeferred();
            };
#endif
        }
        if (glass) {
#ifdef ES_ENABLE_POSTPROCESS
            grab = graph_.createTarget(post_process_->grabTarget());
            if (layered) {
                grabOpaque = opaqueSamples != rg::kNoResource ? opaqueSamples : graph_.createTarget(post_process_->grabTarget());
            }
            // The distance to what stands behind, for a surface that measures the water in front of it: only when one asks, and
            // only where a float target can hold distances.
            if (draw_list_.anyUsesSceneDepth(context_.materials()) && post_process_->canGrabDepth()) {
                grabDepth = graph_.createTarget(post_process_->grabDepthTarget());
            }
            glassPass = scene;
            glassPass.name = "scene-glass";
            glassPass.dependencies.push_back(grab);
            if (grabDepth != rg::kNoResource) glassPass.dependencies.push_back(grabDepth);
            if (layered) {
                blendedPass = scene;
                blendedPass.name = "scene-blended";
                blendedPass.dependencies.push_back(grabOpaque);
                if (grabDepth != rg::kNoResource) blendedPass.dependencies.push_back(grabDepth);
                blendedPass.execute = [this, grabDepth](const rg::PassContext&) {
                    if (grabDepth != rg::kNoResource) context_.materials().setSceneDepth(graph_.textureOf(grabDepth));
                    // Drawn again over the surface (scene-blended-over), which writes the depth: written here too, each failed its own test there.
                    draw_list_.setBlendedDepthWrites(false);
                    drawScene(DrawList::Phase::BlendedOnly);
                    draw_list_.setBlendedDepthWrites(true);
                    context_.materials().setSceneDepth(TextureHandle::Invalid);
                };
                overPass = scene;
                overPass.name = "scene-blended-over";
                overPass.dependencies.push_back(grab);
                if (grabDepth != rg::kNoResource) overPass.dependencies.push_back(grabDepth);
                overPass.execute = [this, grabDepth, screen](const rg::PassContext&) {
                    if (grabDepth != rg::kNoResource) context_.materials().setSceneDepth(graph_.textureOf(grabDepth));
                    drawScene(DrawList::Phase::BlendedOnly);
                    context_.materials().setSceneDepth(TextureHandle::Invalid);
                    if (!screen && presented_overlay_draw_) presented_overlay_draw_->flushDeferred();
                };
            }
            glassPass.execute = [this, grab, grabDepth, layered, screen](const rg::PassContext&) {
                context_.materials().setSceneColor(graph_.textureOf(grab));
                if (grabDepth != rg::kNoResource) context_.materials().setSceneDepth(graph_.textureOf(grabDepth));
                drawScene(DrawList::Phase::SceneColorOnly);
                context_.materials().setSceneColor(TextureHandle::Invalid);
                context_.materials().setSceneDepth(TextureHandle::Invalid);
                if (!layered && !screen && presented_overlay_draw_) presented_overlay_draw_->flushDeferred();
            };
#endif
        }
        // With no chain to take the scene from, water and glass draw in the one pass, and the order the list sorts blended draws in (by
        // where each object stands) put a water surface after every pane in front of it: the surface follows the camera, so it stands
        // nearest of all. Ordered by the pixel instead, as the layers above do without the copies: the opaque scene, then the water, which
        // writes depth, then the blended draws, depth-tested against it. Those in front of the surface land on it, those under it are hidden.
        const bool ordered = !glass && draw_list_.anyUsesSceneColor(context_.materials())
                     && draw_list_.anyBlendedWithoutSceneColor(context_.materials());
        // The scene's ambient occlusion worked out before it is lit (screen_ao_layer_), on the plain path only: its depth drawn alone
        // first, the occlusion effect's passes run from that depth into the frame's screen layer, then its colour, the lit shaders
        // reading the layer. The chain then skips the effect, which would otherwise darken the finished picture, direct light and all.
        bool aoLit = false;
#ifdef ES_ENABLE_POSTPROCESS
        if (usePostProcess && !glass && !depthFade && !screen && !ordered && screen_ao_layer_ >= 0 && depth_prepass_
            && draw_list_.depthPrepassDraws() > 0) {
            const rg::ResourceId aoLayer = frameScreenLayer(static_cast<u32>(screen_ao_layer_));
            if (aoLayer != rg::kNoResource && post_process_->declareLightingAO(scene_resource_, aoLayer, [this, scene]() {
                    rg::PassDesc depth = scene;
                    depth.name = "scene-depth";
                    depth.execute = [this](const rg::PassContext&) {
                        prepass_split_ = PrepassSplit::DepthOnly;
                        drawScene(DrawList::Phase::All);
                        prepass_split_ = PrepassSplit::Both;
                    };
                    graph_.addPass(std::move(depth));
                })) {
                aoLit = true;
                screen_ao_lit_ = true;
                scene.dependencies.push_back(aoLayer);
            }
        }
#endif
        scene.execute = [this, glass, layered, ordered, depthFade, screen, aoLit](const rg::PassContext&) {
            if (aoLit) prepass_split_ = PrepassSplit::ColorOnly;
            if (ordered) {
                drawScene(DrawList::Phase::OpaqueOnly);
                drawScene(DrawList::Phase::SceneColorOnly);
                drawScene(DrawList::Phase::BlendedOnly);
            } else {
                drawScene(layered || depthFade ? DrawList::Phase::OpaqueOnly : glass ? DrawList::Phase::WithoutSceneColor : DrawList::Phase::All);
            }
            prepass_split_ = PrepassSplit::Both;
            if (!glass && !depthFade && !screen && presented_overlay_draw_) presented_overlay_draw_->flushDeferred();
        };
        graph_.addPass(std::move(scene));
        declareDepthOcclusionPass();
#ifdef ES_ENABLE_PARTICLES
        if (gpu_particles_) {
            gpu_particles_->declareDepthCopy(graph_, scene_resource_, width_, height_,
                                            view_projection_, scene_jitter_, perspective_clip_planes_);
        }
#endif
        if (glass) {
#ifdef ES_ENABLE_POSTPROCESS
            rg::PassDesc copy;
            copy.name = "scene-grab";
            copy.write = layered ? grabOpaque : grab;
            if (opaqueSamples != rg::kNoResource) {
                copy.copyColorSamplesFrom = scene_resource_;
            } else {
                copy.reads = {scene_resource_};
                // The layered path saves the original alpha for scene-restore. Otherwise water reads the marked grab.
                copy.execute = [this, layered](const rg::PassContext&) {
                    device_.sealColorCheckpoint(scene_fbo_);
                    post_process_->grabScene(/*marked=*/!layered);
                };
            }
            graph_.addPass(std::move(copy));
            if (grabDepth != rg::kNoResource) {
                rg::PassDesc copyDepth;
                copyDepth.name = "scene-grab-depth";
                copyDepth.reads = {scene_resource_};
                copyDepth.write = grabDepth;
                copyDepth.execute = [this, sceneAlphaIsCoverage](const rg::PassContext&) {
                    post_process_->grabDepth(sceneAlphaIsCoverage);
                };
                graph_.addPass(std::move(copyDepth));
            }
            if (layered) {
                graph_.addPass(std::move(blendedPass));
                rg::PassDesc copyBlended;
                copyBlended.name = "scene-grab-blended";
                copyBlended.reads = {scene_resource_};
                copyBlended.write = grab;
                copyBlended.execute = [this](const rg::PassContext&) { post_process_->grabScene(); };
                graph_.addPass(std::move(copyBlended));
                // The opaque scene put back: what the blended draws left in the pixels is theirs to leave again, in the pass after the water.
                rg::PassDesc restore;
                restore.name = "scene-restore";
                restore.write = scene_resource_;
                if (opaqueSamples != rg::kNoResource) {
                    restore.copyColorSamplesFrom = grabOpaque;
                } else {
                    restore.reads = {grabOpaque};
                    // Restoring through the marked copy would halve the coverage read by the sky.
                    restore.execute = [this](const rg::PassContext&) {
                        if (!device_.restoreColorCheckpoint(scene_fbo_)) post_process_->grabScene(/*marked=*/false);
                    };
                }
                graph_.addPass(std::move(restore));
            }
#endif
            graph_.addPass(std::move(glassPass));
            if (layered) graph_.addPass(std::move(overPass));
        }
        if (depthFade) {
#ifdef ES_ENABLE_POSTPROCESS
            rg::PassDesc copyDepth;
            copyDepth.name = "scene-grab-depth";
            copyDepth.reads = {scene_resource_};
            copyDepth.write = grabDepth;
            copyDepth.execute = [this](const rg::PassContext&) { post_process_->grabDepth(); };
            graph_.addPass(std::move(copyDepth));
            graph_.addPass(std::move(blendedPass));
#endif
        }
        if (screen) {
#ifdef ES_ENABLE_POSTPROCESS
            const rg::ResourceId grabScreen = graph_.createTarget(post_process_->grabTarget());
            rg::PassDesc copyScreen;
            copyScreen.name = "screen-grab";
            copyScreen.reads = {scene_resource_};
            copyScreen.write = grabScreen;
            copyScreen.execute = [this](const rg::PassContext&) { post_process_->grabScene(); };
            graph_.addPass(std::move(copyScreen));
            screenPass.name = "scene-screen";
            screenPass.dependencies.push_back(grabScreen);
            rg::ResourceId screenSceneColor = rg::kNoResource;
            if (grab != rg::kNoResource) {
                const auto& materials = context_.materials();
                const std::span draws(draw_list_.commands(), draw_list_.mergedDrawCallCount());
                // The copies can share storage unless a draw needs them both at once.
                if (std::ranges::any_of(draws, [&materials](const DrawCommand& draw) {
                        return materials.usesScreenColor(draw.material_id) && materials.usesSceneColor(draw.material_id);
                    })) {
                    screenSceneColor = grab;
                    screenPass.dependencies.push_back(screenSceneColor);
                }
            }
            // The late screen draw can also read the opaque scene's depth.
            if (grabDepth != rg::kNoResource) screenPass.dependencies.push_back(grabDepth);
            screenPass.execute = [this, grabScreen, screenSceneColor, grabDepth](const rg::PassContext&) {
                context_.materials().setScreenColor(graph_.textureOf(grabScreen));
                if (screenSceneColor != rg::kNoResource) context_.materials().setSceneColor(graph_.textureOf(screenSceneColor));
                if (grabDepth != rg::kNoResource) context_.materials().setSceneDepth(graph_.textureOf(grabDepth));
                drawScene(DrawList::Phase::ScreenColorOnly);
                context_.materials().setScreenColor(TextureHandle::Invalid);
                context_.materials().setSceneColor(TextureHandle::Invalid);
                context_.materials().setSceneDepth(TextureHandle::Invalid);
                if (presented_overlay_draw_) presented_overlay_draw_->flushDeferred();
            };
            graph_.addPass(std::move(screenPass));
#endif
        }
#ifdef ES_ENABLE_POSTPROCESS
        if (usePostProcess && post_process_->sceneHasGBuffer() && draw_list_.anyUsesSurfaceDepth(context_.materials())) {
            rg::PassDesc surface = scene;
            surface.name = "scene-surface-depth";
            if (grabDepth != rg::kNoResource) surface.dependencies.push_back(grabDepth);
            surface.execute = [this, grabDepth](const rg::PassContext&) {
                if (grabDepth != rg::kNoResource) context_.materials().setSceneDepth(graph_.textureOf(grabDepth));
                draw_list_.execute(device_, pool_, context_.materials(), context_.getWhiteTextureId(),
                    nullptr, context_.perDrawBlocks(), DrawList::Phase::All, DrawList::DrawPass::SurfaceDepth);
                context_.materials().setSceneDepth(TextureHandle::Invalid);
                device_.invalidatePipelineCache();
                device_.setScissorTest(false);
            };
            graph_.addPass(std::move(surface));
        }
#endif
    }

#ifdef ES_ENABLE_POSTPROCESS
    // What the scene drew, drawn again for how far each moving surface travelled: a temporal pass in the
    // chain reads it, and nothing else does, so a frame whose meshes all stood still declares nothing.
    if (usePostProcess && scene_resource_ != rg::kNoResource && velocity_list_.commandCount() > 0) {
        const rg::ResourceId velocity = post_process_->declareVelocity();
        if (velocity != rg::kNoResource) {
            rg::PassDesc motion;
            motion.name = "motion";
            motion.write = velocity;
            motion.clear = true;
            motion.clearDepth = true;
            // Nothing written is alpha 0: a reader treats it as "the camera's motion, not an object's".
            motion.clearColor[0] = motion.clearColor[1] = motion.clearColor[2] = motion.clearColor[3] = 0.0f;
            motion.execute = [this](const rg::PassContext&) { executeMotionPass(); };
            graph_.addPass(std::move(motion));
        }
    }
#endif

#ifdef ES_ENABLE_POSTPROCESS
    // What stands over each place, for an effect that keeps rain off what is sheltered.
    if (usePostProcess && scene_resource_ != rg::kNoResource && cover_wanted_ && coverCommandCount() > 0) {
        const rg::ResourceId cover = post_process_->declareCover(1024);
        const bool standing = cover_drawn_valid_ && cover_trusted_ && cover_drawn_key_ == cover_key_
                           && cover_drawn_target_ == post_process_->coverTargetId();
        ES_PROFILE_COUNTER("render.cover.reused", standing ? 1u : 0u);
        if (standing) ++cover_kept_total_;
        if (cover != rg::kNoResource) post_process_->setCoverMatrix(cover_view_projection_);
        if (cover != rg::kNoResource && !standing) {
            rg::PassDesc pass;
            pass.name = "rain-cover";
            pass.write = cover;
            pass.clear = true;
            pass.clearDepth = true;
            // White is depth 1: nothing above.
            pass.clearColor[0] = pass.clearColor[1] = pass.clearColor[2] = pass.clearColor[3] = 1.0f;
            pass.execute = [this](const rg::PassContext&) { executeCoverPass(); };
            graph_.addPass(std::move(pass));
        }
    }
#endif

#ifdef ES_ENABLE_POSTPROCESS
    // The editor's selection outline (setViewSelection): the mask now, the ring after the chain's last pass. A selection
    // engages the chain (applySceneDepthNeed), so the scene's depth is a texture the mask can be laid on.
    if (usePostProcess && scene_resource_ != rg::kNoResource) {
        const rg::ResourceId selectionMask = declareSelectionMask();
        if (selectionMask != rg::kNoResource) post_process_->setSelectionMask(selectionMask);
    }
#endif
    if (usePostProcess) {
#ifdef ES_ENABLE_POSTPROCESS
        post_process_->setShadowAtlas(shadow_texture_id_, shadow_resource_);
        post_process_->declareChain(sceneAlphaIsCoverage);
#endif
    }

    {
        ES_PROFILE_SCOPE("render.graph");
        // With the profiler on, each pass is timed and the graph is their sum; otherwise one query spans the graph.
        // A frame runs a graph per camera and per chain, and is timed as one: opened by its first graph and closed in endFrame().
        // Timed a graph at a time, a frame of eight graphs went through a timer that keeps four in flight before the device had
        // answered for any, every one was dropped, and the times read were the first frame's for as long as the game ran.
        if (!gpu_frame_open_) {
            bool timePasses = false;
            if (FrameProfiler::get().enabled()) {
                if (!pass_timer_) pass_timer_ = makeUnique<rg::PassTimer>(device_);
                timePasses = pass_timer_->available();
            }
            if (timePasses != gpu_frame_passes_) {
                if (timePasses) gpu_timer_.suspend();
                else pass_timer_->suspend();
            }
            gpu_frame_open_ = true;
            gpu_frame_passes_ = timePasses;
            if (gpu_frame_passes_) {
                pass_timer_->beginFrame();
            } else {
                gpu_timer_.poll(device_);
                gpu_timer_.begin(device_);
            }
        }
        if (gpu_frame_passes_) {
            auto* passTimer = pass_timer_.get();
            graph_.setPassTimer(passTimer);
            running_pass_timer_ = passTimer;
            graph_.execute();
            running_pass_timer_ = nullptr;
            graph_.setPassTimer(nullptr);
        } else {
            graph_.execute();
        }
    }
#ifdef ES_ENABLE_PARTICLES
    // After the graph, which is where the kernels run: a frame that dispatched none (its emitters fell back to the CPU, or
    // nothing moved) says so.
    ES_PROFILE_COUNTER("render.particles.gpuDispatches", gpu_particles_ ? gpu_particles_->lastDispatches() : 0u);
    ES_PROFILE_COUNTER("render.particles.depthGridWidth", gpu_particles_ ? gpu_particles_->depthGridWidth() : 0u);
#endif
    scene_resource_ = rg::kNoResource;
    shadow_resource_ = rg::kNoResource;
    shadow_views_.clear();

    if (usePostProcess) {
#ifdef ES_ENABLE_POSTPROCESS
        post_process_->chainDone();
#endif
    } else if (current_target_ != RenderTargetManager::INVALID_HANDLE) {
        auto* rt = target_manager_.get(current_target_);
        if (rt) {
            rt->unbind();
        }
    }

    // The frame's pass closes HERE, not at the next begin: a WebGPU backend
    // submits on endRenderPass, and a surface texture acquired this task must
    // not ride into the next one (the swapchain recycles it at task end). On
    // GL this is just the default-framebuffer rebind.
    device_.endRenderPass();
    device_.endColorCheckpoint(scene_fbo_);
    // Outside any pass, which a WebGPU copy out needs.
    requestDepthOcclusionReadback();
    runPendingReplay(view_projection_, scene_viewport_.w, scene_viewport_.h);

    in_frame_ = false;
    flushed_ = false;

}

void RenderFrame::replayToDrawCall(i32 drawIndex) {
    if (drawIndex < 0 || static_cast<u32>(drawIndex) >= frame_capture_.getRecordCount()) return;
    const DrawCallRecord* records = frame_capture_.getRecords();
    const u32 pass = records[drawIndex].pass;
    i32 local = 0;
    for (i32 i = 0; i < drawIndex; ++i) {
        if (records[i].pass == pass) ++local;
    }
    replay_pass_ = static_cast<i32>(pass);
    replay_draw_ = local;
    if (snapshot_readback_ != ReadbackHandle::Invalid) device_.discardReadback(snapshot_readback_);
    snapshot_readback_ = ReadbackHandle::Invalid;
    snapshot_pixels_.clear();
}

void RenderFrame::runPendingReplay(const glm::mat4& projection, u32 w, u32 h) {
    if (replay_draw_ < 0 || frame_capture_.currentPass() != replay_pass_) return;
    const i32 stopAt = replay_draw_;
    replay_pass_ = -1;
    replay_draw_ = -1;
    if (w == 0 || h == 0) {
        w = width_;
        h = height_;
    }
    snapshot_matches_ = draw_list_.mergedDrawCallCount()
                        == frame_capture_.recordsInPass(frame_capture_.currentPass());

    // With depth and stencil: a replayed 3D draw tests against the draws before
    // it, and a UI mask writes the stencil the draws after it read.
    if (replay_rt_ == 0) {
        replay_rt_ = target_manager_.create(w, h, /*depth=*/true, /*linearFilter=*/false);
    } else if (auto* existing = target_manager_.get(replay_rt_);
               existing && (existing->getWidth() != w || existing->getHeight() != h)) {
        existing->resize(w, h);
    }
    auto* rt = target_manager_.get(replay_rt_);
    if (!rt) return;

    RenderPassDesc replayPass{rt->getFramebuffer(), /*clearColor=*/true};
    replayPass.clearDepth = true;
    replayPass.clearStencil = true;
    replayPass.clearColorValue[3] = 0.0f;
    device_.beginRenderPass(replayPass);
    device_.setViewport(0, 0, w, h);

    frame_capture_.setReplayMode(stopAt + 1);
    context_.updateCameraConstants(projection);
    context_.lights().uploadAndBind();
    draw_list_.execute(device_, pool_, context_.materials(), context_.getWhiteTextureId(),
                       &frame_capture_, context_.perDrawBlocks());
    frame_capture_.clearReplayMode();

    device_.setScissorTest(false);
    device_.invalidatePipelineCache();
    device_.endRenderPass();

    snapshot_w_ = w;
    snapshot_h_ = h;
    snapshot_pixels_.clear();
    snapshot_readback_ = device_.requestReadback(rt->getFramebuffer(), w, h);
}

namespace {

class ScopedPreviewView {
public:
    ScopedPreviewView(const glm::dvec3& origin, RenderFrame::ViewLighting& lighting,
                      const RenderFrame::ViewLighting& previewLighting, bool& sharedCollect)
        : origin_(origin),
          lighting_(lighting),
          shared_collect_(sharedCollect),
          saved_lighting_(std::exchange(lighting, previewLighting)),
          saved_shared_collect_(std::exchange(sharedCollect, false)) {}

    ~ScopedPreviewView() {
        lighting_ = saved_lighting_;
        shared_collect_ = saved_shared_collect_;
    }

    ScopedPreviewView(const ScopedPreviewView&) = delete;
    ScopedPreviewView& operator=(const ScopedPreviewView&) = delete;

private:
    ScopedRenderOrigin origin_;
    RenderFrame::ViewLighting& lighting_;
    bool& shared_collect_;
    const RenderFrame::ViewLighting saved_lighting_;
    const bool saved_shared_collect_;
};

} // namespace

bool RenderFrame::renderToTarget(ecs::Registry& registry, const glm::mat4& viewProjection, u32 w, u32 h,
                                 const glm::dvec3& origin) {
    return renderSurface(registry, viewProjection, preview_, w, h, {}, origin);
}

RenderTarget* RenderFrame::preparePreviewTarget(PreviewSurface& surface, u32 w, u32 h) {
    if (w == 0 || h == 0 || !device_.isDeviceUsable()) return nullptr;
    if (surface.target == 0) {
        surface.target = target_manager_.create(w, h, /*depth=*/true, /*linearFilter=*/false);
    } else if (auto* existing = target_manager_.get(surface.target);
               existing && (existing->getWidth() != w || existing->getHeight() != h)) {
        existing->resize(w, h);
    }
    auto* target = target_manager_.get(surface.target);
    if (target && target->getFramebuffer() != FramebufferHandle::Default) return target;
    target_manager_.release(surface.target);
    surface.target = 0;
    return nullptr;
}

bool RenderFrame::renderSurface(ecs::Registry& registry, const glm::mat4& viewProjection,
                                PreviewSurface& surface, u32 w, u32 h,
                                std::span<const PendingSkeletalBatch> extraSkeletalBatches,
                                const glm::dvec3& origin) {
    auto* rt = preparePreviewTarget(surface, w, h);
    if (!rt) return false;
    // Preview geometry uses its own camera and registry lights.
    const ScopedPreviewView previewView{origin, view_lighting_, ViewLighting{}, collect_view_set_};

    RenderPassDesc previewPass{rt->getFramebuffer(), /*clearColor=*/true};
    previewPass.clearDepth = true;  // a mesh drawn here needs its near faces to win
    previewPass.clearStencil = true;
    previewPass.clearColorValue[3] = 0.0f;  // transparent black
    device_.beginRenderPass(previewPass);
    device_.setViewport(0, 0, w, h);

    // A self-contained collect (begin()'s setup minus post-process) + execute (flush()'s body),
    // drawn to the bound preview target. Reuses the real collect+material+execute path so a
    // preview is pixel-identical to the viewport.
    view_projection_ = viewProjection;
    frustum_.extractFromMatrix(viewProjection);
    view_id_ = kPreviewViewId;
    current_stage_ = RenderStage::Transparent;
    pool_.beginFrame();
    draw_list_.clear();
    clip_state_.clear();

    // A preview target is a plain one, whatever the camera's chain is doing. A draw whose program is still compiling is left out,
    // not drawn with a stand-in, and counted below: the caller takes the picture again rather than waiting here for the link.
    exact_programs_ = true;
    collectAll(registry, /*sceneGBuffer=*/false);
    exact_programs_ = false;

    // AFTER the collect, because the clear above would have eaten them. Geometry
    // a caller posed itself and handed over, replayed through the one skeletal
    // path a scene's batches take.
    for (const auto& batch : extraSkeletalBatches) {
        submitSkeletalBatch(batch.vertices.data(), static_cast<i32>(batch.vertices.size() / 8),
                            batch.indices.data(), static_cast<i32>(batch.indices.size()),
                            batch.textureId, batch.blendMode, &batch.transform[0][0],
                            batch.entity, batch.layer, batch.depth, batch.materialId, batch.premultipliedColor);
    }

    draw_list_.finalize(pool_);
    pool_.upload();
    context_.updateCameraConstants(viewProjection);
    context_.lights().uploadAndBind();
    draw_list_.execute(device_, pool_, context_.materials(), context_.getWhiteTextureId(),
                       nullptr, context_.perDrawBlocks());
    surface.waiting = device_.skipPendingPrograms() ? draw_list_.skippedForProgram() : 0;

    rt->unbind();
    device_.invalidatePipelineCache();

    // Async readback seam (same shape as the replay snapshot above).
    if (surface.readback != ReadbackHandle::Invalid) device_.discardReadback(surface.readback);
    surface.width = w;
    surface.height = h;
    surface.pixels.clear();
    surface.readback = device_.requestReadback(rt->getFramebuffer(), w, h);
    return surface.readback != ReadbackHandle::Invalid;
}

bool RenderFrame::renderRegistryToTarget(ecs::Registry& registry, Shared<const ecs::UIRenderData> uiData,
                                         const glm::mat4& worldViewProjection,
                                         const glm::mat4* screenProjection,
                                         const ViewLighting& lighting, u32 w, u32 h) {
    auto& surface = preview_;
    auto* rt = preparePreviewTarget(surface, w, h);
    if (!rt) return false;

    // The frame's own UI binding and overlay projection belong to the
    // registry the viewport draws. This one is borrowed for the picture and put
    // back, so the next real frame partitions its own entities, not these.
    auto savedUI = ui_data_;
    const glm::mat4 savedOverlay = overlay_projection_;
    const i32 savedX = overlay_vp_x_, savedY = overlay_vp_y_;
    const u32 savedW = overlay_vp_w_, savedH = overlay_vp_h_;
    const ScopedPreviewView previewView{glm::dvec3(0.0), view_lighting_, lighting, collect_view_set_};
    setUIRenderData(std::move(uiData));

    RenderPassDesc pass{rt->getFramebuffer(), /*clearColor=*/true};
    pass.clearDepth = true;
    pass.clearStencil = true;
    pass.clearColorValue[3] = 0.0f;
    device_.beginRenderPass(pass);
    device_.setViewport(0, 0, w, h);

    // The world: what a camera sees — meshes, sprites, world-space UI and text.
    view_projection_ = worldViewProjection;
    frustum_.extractFromMatrix(worldViewProjection);
    view_id_ = kPreviewViewId;
    current_stage_ = RenderStage::Transparent;
    pool_.beginFrame();
    draw_list_.clear();
    clip_state_.clear();
    processMasks(registry, worldViewProjection, 0, 0, static_cast<i32>(w), static_cast<i32>(h));
    // As renderSurface: what is still compiling is left out and counted, for the caller to take the picture again.
    exact_programs_ = true;
    collectAll(registry, /*sceneGBuffer=*/false);
    exact_programs_ = false;
    draw_list_.finalize(pool_);
    pool_.upload();
    context_.updateCameraConstants(worldViewProjection);
    context_.lights().uploadAndBind();
    draw_list_.execute(device_, pool_, context_.materials(), context_.getWhiteTextureId(),
                       nullptr, context_.perDrawBlocks());
    surface.waiting = device_.skipPendingPrograms() ? draw_list_.skippedForProgram() : 0;

    // Screen-space UI: the camera collect leaves it out by design, and the
    // overlay pass is the one that draws it — over the world, as on screen.
    if (screenProjection) {
        overlay_projection_ = *screenProjection;
        overlay_vp_x_ = 0; overlay_vp_y_ = 0; overlay_vp_w_ = w; overlay_vp_h_ = h;
        pool_.beginFrame();
        draw_list_.clear();
        clip_state_.clear();
        processMasks(registry, overlay_projection_, 0, 0, static_cast<i32>(w), static_cast<i32>(h));
        buildClipState();
        collectScreenOverlayInto(registry, 0);
        draw_list_.finalize(pool_);
        pool_.upload();
        context_.updateCameraConstants(overlay_projection_);
        draw_list_.execute(device_, pool_, context_.materials(), context_.getWhiteTextureId(),
                           nullptr, context_.perDrawBlocks());
        if (device_.skipPendingPrograms()) surface.waiting += draw_list_.skippedForProgram();
        device_.setScissorTest(false);
    }

    rt->unbind();
    device_.invalidatePipelineCache();

    overlay_projection_ = savedOverlay;
    overlay_vp_x_ = savedX; overlay_vp_y_ = savedY; overlay_vp_w_ = savedW; overlay_vp_h_ = savedH;
    setUIRenderData(std::move(savedUI));

    if (surface.readback != ReadbackHandle::Invalid) device_.discardReadback(surface.readback);
    surface.width = w;
    surface.height = h;
    surface.pixels.clear();
    surface.readback = device_.requestReadback(rt->getFramebuffer(), w, h);
    return surface.readback != ReadbackHandle::Invalid;
}

i32 RenderFrame::pollSnapshotReadback() {
    if (replay_draw_ >= 0) return 0;
    return pollReadback(snapshot_readback_, snapshot_pixels_, snapshot_w_, snapshot_h_);
}

RenderFrame::SkeletalPreview* RenderFrame::skeletalPreview(SkeletalPreviewId id) {
    auto it = skeletal_previews_.find(id);
    return it == skeletal_previews_.end() ? nullptr : it->second.get();
}

const RenderFrame::SkeletalPreview* RenderFrame::skeletalPreview(SkeletalPreviewId id) const {
    auto it = skeletal_previews_.find(id);
    return it == skeletal_previews_.end() ? nullptr : it->second.get();
}

RenderFrame::SkeletalPreviewId RenderFrame::createSkeletalPreview(u32 w, u32 h) {
    if (w == 0 || h == 0) return 0;
    auto preview = std::make_unique<SkeletalPreview>();
    // Its own one-entity scene. The transform is identity and stays that way:
    // where a preview stands is the preview camera's business, and a batch
    // arrives with its own model matrix.
    preview->entity = preview->registry.create();
    preview->registry.emplace<ecs::Transform>(preview->entity);
    preview->surface.width = w;
    preview->surface.height = h;
    const SkeletalPreviewId id = next_skeletal_preview_++;
    skeletal_previews_.emplace(id, std::move(preview));
    return id;
}

bool RenderFrame::submitSkeletalPreviewBatch(
    SkeletalPreviewId id,
    const f32* vertices, i32 vertexCount,
    const u16* indices, i32 indexCount,
    u32 textureId, i32 blendMode, const f32* transform16,
    i32 layer, f32 depth, u32 materialId, bool premultipliedColor
) {
    auto* preview = skeletalPreview(id);
    if (!preview || !vertices || !indices || vertexCount < 0 || indexCount < 0) return false;
    PendingSkeletalBatch batch;
    // COPIED, not referenced: this sits until the next render call, and the
    // caller's scratch is gone the moment it returns.
    batch.vertices.assign(vertices, vertices + static_cast<usize>(vertexCount) * 8);
    batch.indices.assign(indices, indices + static_cast<usize>(indexCount));
    batch.textureId = textureId;
    batch.blendMode = blendMode;
    batch.premultipliedColor = premultipliedColor;
    if (transform16) std::memcpy(&batch.transform[0][0], transform16, sizeof(f32) * 16);
    batch.entity = preview->entity;
    batch.layer = layer;
    batch.depth = depth;
    batch.materialId = materialId;
    preview->pending.push_back(std::move(batch));
    return true;
}

bool RenderFrame::renderSkeletalPreview(SkeletalPreviewId id, const glm::mat4& viewProjection) {
    auto* preview = skeletalPreview(id);
    if (!preview) return false;
    // One in flight per preview. A second render would land two images for one
    // camera and leave a caller no way to say which its overlay belongs to.
    if (preview->surface.readback != ReadbackHandle::Invalid) return false;
    // Taken before the draw: a render that throws or bails must not leave last
    // frame's geometry to be drawn again on top of the next one.
    const auto batches = std::exchange(preview->pending, {});
    return renderSurface(preview->registry, viewProjection, preview->surface,
                  preview->surface.width, preview->surface.height, batches, glm::dvec3(0.0));
}

i32 RenderFrame::pollSkeletalPreview(SkeletalPreviewId id) {
    auto* preview = skeletalPreview(id);
    if (!preview) return 2;
    return pollReadback(preview->surface.readback, preview->surface.pixels,
                        preview->surface.width, preview->surface.height);
}

const u8* RenderFrame::skeletalPreviewPixels(SkeletalPreviewId id) const {
    const auto* preview = skeletalPreview(id);
    return preview ? preview->surface.pixels.data() : nullptr;
}

u32 RenderFrame::skeletalPreviewSize(SkeletalPreviewId id) const {
    const auto* preview = skeletalPreview(id);
    return preview ? static_cast<u32>(preview->surface.pixels.size()) : 0;
}

u32 RenderFrame::skeletalPreviewWidth(SkeletalPreviewId id) const {
    const auto* preview = skeletalPreview(id);
    return preview ? preview->surface.width : 0;
}

u32 RenderFrame::skeletalPreviewHeight(SkeletalPreviewId id) const {
    const auto* preview = skeletalPreview(id);
    return preview ? preview->surface.height : 0;
}

void RenderFrame::destroySkeletalPreview(SkeletalPreviewId id) {
    auto it = skeletal_previews_.find(id);
    if (it == skeletal_previews_.end()) return;
    // Logical ownership ends now; the device's outstanding work is handed back
    // the same way every other readback is, so nothing lands in freed pixels.
    auto& surface = it->second->surface;
    if (surface.readback != ReadbackHandle::Invalid) {
        device_.discardReadback(surface.readback);
        surface.readback = ReadbackHandle::Invalid;
    }
    if (surface.target != 0) target_manager_.release(surface.target);
    skeletal_previews_.erase(it);
}

i32 RenderFrame::pollPreviewReadback() {
    return pollReadback(preview_.readback, preview_.pixels, preview_.width, preview_.height);
}

i32 RenderFrame::pollReadback(ReadbackHandle& handle, std::vector<u8>& pixels, u32 w, u32 h) {
    if (handle == ReadbackHandle::Invalid) {
        // No readback in flight: the last landed pixels (if any) stay available.
        return pixels.empty() ? 2 : 1;
    }
    switch (device_.pollReadback(handle)) {
        case GfxReadbackStatus::Pending:
            return 0;
        case GfxReadbackStatus::Ready: {
            pixels.resize(static_cast<usize>(w) * h * 4);
            const bool ok = device_.takeReadback(handle, pixels.data(), pixels.size());
            handle = ReadbackHandle::Invalid;
            if (!ok) pixels.clear();
            return ok ? 1 : 2;
        }
        case GfxReadbackStatus::Failed:
        default:
            handle = ReadbackHandle::Invalid;
            pixels.clear();
            return 2;
    }
}

void RenderFrame::setEntityClipRect(u32 entity, i32 x, i32 y, i32 w, i32 h) {
    clip_rects_[entity] = ScissorRect{x, y, w, h};
}

void RenderFrame::clearAllClipRects() {
    clip_rects_.clear();
    soft_clips_.clear();
}

void RenderFrame::setEntitySoftClip(u32 entity, const ClipConstants& soft) {
    soft_clips_[entity] = soft;
}

void RenderFrame::setEntityStencilMask(u32 entity, i32 refValue, bool hierarchical) {
    stencil_masks_[entity] = {refValue, true, hierarchical};
}

void RenderFrame::setEntityStencilTest(u32 entity, i32 refValue, bool hierarchical) {
    stencil_masks_[entity] = {refValue, false, hierarchical};
}

void RenderFrame::clearAllStencilMasks() {
    stencil_masks_.clear();
}

// ─── Mask Processing ── see RenderFrameMask.cpp ─────────────────────────────

// ─── Tile/Spine Submit ── see RenderFrameSubmit.cpp ──────────────────────────

// ============================================================================
// Plugin Pipeline
// ============================================================================

void RenderFrame::addPlugin(std::unique_ptr<RenderTypePlugin> plugin) {
    plugins_.push_back(std::move(plugin));
}

void RenderFrame::buildClipState() {
    clip_state_.clear();

    for (const auto& [entity, rect] : clip_rects_) {
        clip_state_.setScissor(entity, rect.x, rect.y, rect.w, rect.h);
    }
    for (const auto& [entity, soft] : soft_clips_) {
        clip_state_.setSoftClip(entity, soft);
    }

    for (const auto& [entity, info] : stencil_masks_) {
        if (info.hierarchical) {
            if (info.is_mask) clip_state_.setUIStencilMask(entity, info.ref_value);
            else clip_state_.setUIStencilTest(entity, info.ref_value);
            continue;
        }
        if (info.is_mask) {
            clip_state_.setStencilMask(entity, info.ref_value);
        } else {
            clip_state_.setStencilTest(entity, info.ref_value);
        }
    }
}

namespace {

/**
 * @brief Hands one group's identity to a subtree, stopping the descent at nothing.
 *
 * @details An inner group does not start a new identity — a weapon rigged under an arm
 *          would drift out of its character. It becomes a BLOCK in the outer one:
 *          everything below shares the inner group's order.
 */
void assignSortingSubtree(ecs::Registry& registry, DrawList& list, Entity entity,
                          DrawList::GroupIdentity identity) {
    list.setSortingGroup(entity.id(), identity);
    if (!registry.has<ecs::Children>(entity)) return;
    for (auto child : registry.get<ecs::Children>(entity).entities) {
        DrawList::GroupIdentity childIdentity = identity;
        // The FIRST nesting decides the block; deeper ones join it. A grandchild group
        // restating it would interleave its contents with a sibling of its own block.
        if (!childIdentity.blockOrder && registry.has<ecs::SortingGroup>(child)) {
            const auto& inner = registry.get<ecs::SortingGroup>(child);
            if (inner.enabled) {
                childIdentity.blockOrder = true;
                childIdentity.block = inner.order;
            }
        }
        assignSortingSubtree(registry, list, child, childIdentity);
    }
}

/// Whether some ENABLED group already encloses @p entity, making it a member rather
/// than a root. A disabled group is not a group, so it does not enclose anything.
bool hasEnclosingGroup(ecs::Registry& registry, Entity entity) {
    Entity current = entity;
    while (registry.has<ecs::Parent>(current)) {
        Entity parent = registry.get<ecs::Parent>(current).entity;
        if (parent == INVALID_ENTITY) break;
        if (registry.has<ecs::SortingGroup>(parent) &&
            registry.get<ecs::SortingGroup>(parent).enabled) {
            return true;
        }
        current = parent;
    }
    return false;
}

}  // namespace

void RenderFrame::buildSortingGroups(ecs::Registry& registry) {
    draw_list_.clearSortingGroups();

    auto groups = registry.activeView<ecs::SortingGroup>();
    for (auto entity : groups) {
        const auto& group = groups.get(entity);
        if (!group.enabled) continue;
        // Only the OUTERMOST group seeds an identity; the walk below reaches the inner
        // ones as blocks. Seeding from an inner group too would overwrite what the outer
        // one just wrote, and which of the two won would be view iteration order.
        if (hasEnclosingGroup(registry, entity)) continue;
        assignSortingSubtree(registry, draw_list_, entity,
                             {group.layer, group.order, false, 0});
    }
}

void RenderFrame::buildTreeSequence(ecs::Registry& registry) {
    std::vector<u32>& sequence = draw_list_.treeSequence();
    sequence.clear();
    if (draw_list_.treeMask() == 0) return;
    u32 counter = 1;
    auto walk = [&](Entity root) {
        tree_pending_.push_back(root);
        while (!tree_pending_.empty()) {
            const Entity entity = tree_pending_.back();
            tree_pending_.pop_back();
            if (!registry.valid(entity)) continue;
            const u32 index = entity.index();
            if (index >= sequence.size()) sequence.resize(index + 1, 0u);
            sequence[index] = counter++;
            const auto* children = registry.tryGet<ecs::Children>(entity);
            if (!children) continue;
            for (auto child = children->entities.rbegin(); child != children->entities.rend(); ++child) tree_pending_.push_back(*child);
        }
    };
    auto transforms = registry.view<ecs::Transform>();
    for (auto entity : transforms) {
        const auto* parent = registry.tryGet<ecs::Parent>(entity);
        if (parent && parent->entity != INVALID_ENTITY && registry.valid(parent->entity)) continue;
        walk(entity);
    }
}

void RenderFrame::buildSpriteMasks(ecs::Registry& registry) {
    // 255 is the stencil attachment's, not a budget: refs are per FRAME and a mask past
    // the last one is dropped rather than aliased onto another mask's cut.
    static constexpr i32 MAX_MASK_REF = 255;

    std::vector<ResolvedMask>& masks = sprite_mask_scratch_;
    masks.clear();

    auto maskView = registry.activeView<ecs::SpriteMask>();
    for (auto entity : maskView) {
        const auto& mask = maskView.get(entity);
        if (!mask.enabled) continue;
        // The mask IS its sprite, so a sprite that will not be drawn cuts nothing. Without
        // this, hiding a mask makes everything it reached disappear instead of appear.
        if (!registry.has<ecs::Sprite>(entity)) continue;
        const auto& sprite = registry.get<ecs::Sprite>(entity);
        if (!sprite.enabled) continue;

        masks.push_back({
            draw_list_.sortIdentity(entity.id(), sprite.layer, sprite.order),
            {mask.rangeEndLayer, mask.rangeEndOrder},
            mask.limitRange,
            0,
        });
        mask_entities_scratch_.push_back(entity);
    }
    if (masks.empty()) { mask_entities_scratch_.clear(); return; }

    // Refs run in DRAW order so a later mask overwrites an earlier one where they overlap,
    // which is what the stencil does anyway — assigning them in view order would make which
    // mask wins depend on entity creation.
    std::vector<u32> byDraw(masks.size());
    for (u32 i = 0; i < masks.size(); ++i) byDraw[i] = i;
    std::sort(byDraw.begin(), byDraw.end(),
              [&](u32 a, u32 b) { return masks[a].at < masks[b].at; });

    i32 nextRef = 1;
    for (u32 slot : byDraw) {
        if (nextRef > MAX_MASK_REF) {
            ES_LOG_WARN("SpriteMask: more than 255 masks in one frame; the rest cut nothing");
            break;
        }
        masks[slot].ref = nextRef++;
        clip_state_.setStencilMask(mask_entities_scratch_[slot].id(), masks[slot].ref);
    }
    if (clip_state_.reserveSpriteStencilReferences(nextRef - 1)) {
        ES_LOG_WARN("UI masks exceed remaining stencil references after SpriteMask allocation; overflowing subtrees are clipped");
    }

    auto spriteView = registry.activeView<ecs::Sprite>();
    for (auto entity : spriteView) {
        const auto& sprite = spriteView.get(entity);
        if (sprite.maskInteraction == 0 || !sprite.enabled) continue;
        if (registry.has<ecs::SpriteMask>(entity)) continue;  // a mask is not its own subject

        const auto where = draw_list_.sortIdentity(entity.id(), sprite.layer, sprite.order);
        const ResolvedMask* nearest =
            nearestReachingMask(masks.data(), static_cast<u32>(masks.size()), where);
        if (!nearest) continue;

        if (sprite.maskInteraction == static_cast<i32>(ecs::SpriteMaskInteraction::VisibleOutside)) {
            clip_state_.setStencilTestOutside(entity.id(), nearest->ref);
        } else {
            clip_state_.setStencilTest(entity.id(), nearest->ref);
        }
    }
    mask_entities_scratch_.clear();
}

std::string RenderFrame::takeTextureWants() {
    std::string out;
    out.reserve(texture_wants_.size() * 12);
    for (const auto& [texture, side] : texture_wants_) {
        if (!out.empty()) out += ',';
        out += std::to_string(texture);
        out += ':';
        out += std::to_string(static_cast<u32>(std::ceil(side)));
    }
    texture_wants_.clear();
    return out;
}

RenderFrameContext RenderFrame::makeContext() {
    RenderFrameContext ctx{
        context_,
        resource_manager_,
        context_.getWhiteTextureId(),
        batch_shader_id_,
        current_stage_,
        view_projection_,
        &context_.materials(),
        this,
        RenderPurpose::Scene,
        shadow_texture_id_,
        environment_texture_id_
    };
    ctx.depth_prepass = depth_prepass_;
    ctx.exact_programs = exact_programs_;
    ctx.lighting_direct = lighting_direct_;
    const glm::vec4 eye = cameraFromViewProjection(view_projection_);
    ctx.has_view_eye = eye.w > 0.5f;
    if (ctx.has_view_eye) ctx.view_eye = glm::vec3(eye);
    return ctx;
}

RenderFrameContext RenderFrame::makeShadowContext() {
    RenderFrameContext ctx = makeContext();
    if (!shadow_view_set_) return ctx;
    ctx.view_projection = shadow_view_projection_;
    const glm::vec4 eye = cameraFromViewProjection(shadow_view_projection_);
    ctx.has_view_eye = eye.w > 0.5f;
    if (ctx.has_view_eye) ctx.view_eye = glm::vec3(eye);
    return ctx;
}

/// Where a light aims: the entity's forward, its rotation applied to -Z. A light
/// without a Transform aims the way an unrotated one does, which is into the screen —
/// where a 2D scene's light comes from.
static glm::vec3 lightForward(ecs::Transform* transform) {
    if (!transform) return glm::vec3(0.0f, 0.0f, -1.0f);
    transform->ensureDecomposed();
    return transform->worldRotation * glm::vec3(0.0f, 0.0f, -1.0f);
}

// The clock writes rotations through the parent chain in the SDK. Compose the
// same rotations here so nonuniform scale cannot shear an astronomical direction.
static glm::vec3 clockLightForward(ecs::Registry& registry, Entity entity) {
    glm::quat rotation{1.0f, 0.0f, 0.0f, 0.0f};
    for (Entity ancestor = entity; registry.valid(ancestor); ancestor = registry.childOf().target(ancestor)) {
        if (const auto* transform = registry.tryGet<ecs::Transform>(ancestor)) {
            rotation = glm::normalize(transform->rotation) * rotation;
        }
    }
    return rotation * glm::vec3(0.0f, 0.0f, -1.0f);
}

/**
 * @brief Gathers the frame's probe volumes: a world box each, and the grid inside it.
 *
 * @details A volume BORROWS its coefficients from the resource manager rather than
 *          copying them — the store is filled and read within one collect, and a
 *          grid is kilobytes an every-frame copy would spend nothing to gain.
 */
void RenderFrame::collectProbes(ecs::Registry& registry) {
    ProbeStore& probes = context_.probes();
    probes.clear();

    auto view = registry.activeView<ecs::LightProbeVolume>();
    for (auto entity : view) {
        const auto& volume = view.get(entity);
        if (!volume.enabled) continue;
        // A volume filled at run time (a capture's grid) reads that instead of what it was baked with.
        const auto overridden = probe_overrides_.find(static_cast<u32>(entity));
        const ProbeVolume* grid = resource_manager_.getProbeVolume(
            overridden != probe_overrides_.end() ? overridden->second : volume.probes);
        if (!grid) continue;
        // The box is axis-aligned around the entity's world position: a grid was
        // solved on world axes, so a turned volume would be read along axes it
        // never had. Scale is not read for the same reason.
        auto* transform = registry.tryGet<ecs::Transform>(entity);
        if (transform) transform->ensureDecomposed();
        const glm::vec3 centre = transform ? rebased(*transform) : rebased(glm::vec3(0.0f));
        const glm::vec3 half = glm::abs(volume.halfExtents);
        probes.add(centre - half, centre + half, grid);
    }

    // Per object only (a quality level for a weak GPU): no atlas is laid out or held, and every draw reads its one value.
    if (!probes_per_pixel_) {
        if (probe_atlas_) probe_atlas_.reset();
        probes.forgetAtlas();
        return;
    }
    // 256 is the 3D side WebGL2 guarantees; a grid past it keeps the per-object read rather than failing.
    if (probes.layoutAtlas(256) && probes.atlasWidth() > 0) {
        probes.fillAtlas(probe_atlas_texels_);
        probe_atlas_ = Texture::createVolume(device_, GfxContent::retained(), probes.atlasWidth(), probes.atlasHeight(),
                                             probes.atlasDepth(), probe_atlas_texels_.data(), TextureFormat::RGBA16F);
    }
    probes.setAtlasTexture(probes.atlasWidth() > 0 && probe_atlas_ ? probe_atlas_->getId() : 0);
}

/**
 * @brief Rasterises this camera's occluders: every declared box, as this view sees it.
 *
 * @details Before the plugins, because every one of them reads it: a renderable is
 *          tested against the whole scene's occluders and not against those that
 *          happen to have been walked first. The box is ORIENTED, never its own
 *          bounding box — that would claim the corners the wall does not fill.
 */
void RenderFrame::collectOccluders(ecs::Registry& registry) {
    // What hides what is judged from where the scene is collected for: a box hiding something from one eye may not from the other.
    occlusion_.begin(collect_view_set_ ? collect_view_projection_ : view_projection_,
                     collect_view_set_ ? glm::vec4(0.0f) : perspective_clip_planes_);
    auto view = registry.activeView<ecs::Occluder>();
    for (auto entity : view) {
        const auto& occluder = view.get(entity);
        if (!occluder.enabled) continue;
        auto* transform = registry.tryGet<ecs::Transform>(entity);
        if (!transform) continue;
        transform->ensureDecomposed();
        // Scale is not read, matching every other authored extent and the box the
        // viewport draws: one value, two readers, and the picture an author places
        // the box by IS what the cull uses.
        occlusion_.addBox(rebased(*transform), transform->worldRotation,
                          glm::abs(occluder.halfExtents));
    }
    takeDepthOcclusion(registry);
    occlusion_.finish();
}

bool RenderFrame::depthOcclusionWanted() const {
#ifdef ES_ENABLE_POSTPROCESS
    // One eye's depth answers for that eye: a view collected for another (a headset's shared frustum) has no grid of its own.
    // Read back without the CPU waiting for it, or not at all: a stall on every grid would cost more than the cull saves.
    return post_process_ && !collect_view_set_ && device_.readsBackWithoutWaiting()
           && context_.qualityValues().get(QualityValue::DepthOcclusion) >= 0.5f
           && cameraFromViewProjection(view_projection_).w > 0.5f;
#else
    return false;
#endif
}

namespace {

/// Whether two views put every point within a quarter of a texel of an occlusion grid @p size a side of where the other does: a
/// temporal pass's jitter moves the projection every frame by under a pixel, and a grid's cells do not care.
bool sameGridView(const glm::mat4& a, const glm::mat4& b, u32 size) {
    if (a == b) return true;
    const glm::mat4 back = glm::inverse(a);
    const f32 tolerance = 0.25f * 2.0f / static_cast<f32>(std::max(size, 1u));
    for (const glm::vec3& ndc : {glm::vec3(-0.9f, -0.9f, 0.0f), glm::vec3(0.9f, -0.9f, 0.0f), glm::vec3(-0.9f, 0.9f, 0.9f),
                                 glm::vec3(0.9f, 0.9f, 0.9f), glm::vec3(0.0f, 0.0f, 0.99f)}) {
        const glm::vec4 world = back * glm::vec4(ndc, 1.0f);
        if (std::fabs(world.w) < 1e-12f) return false;
        const glm::vec4 clip = b * glm::vec4(glm::vec3(world) / world.w, 1.0f);
        if (clip.w <= 1e-6f) return false;
        const glm::vec3 there = glm::vec3(clip) / clip.w;
        if (std::fabs(there.x - ndc.x) > tolerance || std::fabs(there.y - ndc.y) > tolerance || std::fabs(there.z - ndc.z) > 1e-4f) return false;
    }
    return true;
}

}  // namespace

void RenderFrame::takeDepthOcclusion(ecs::Registry& registry) {
    depth_occlusion_texels_ = 0;
    depth_occlusion_age_ = 0;
    if (!depthOcclusionWanted()) {
        if (!depth_occlusion_.empty()) {
            for (auto& [view, grid] : depth_occlusion_) {
                if (grid.readback != ReadbackHandle::Invalid) device_.discardReadback(grid.readback);
            }
            depth_occlusion_.clear();
            depth_occlusion_target_.reset();
        }
        ES_PROFILE_COUNTER("render.cull.depthTexels", 0u);
        return;
    }
    { ES_PROFILE_SCOPE("render.collect.depthMovers"); trackDepthOcclusionMovers(registry); }
    DepthOcclusionGrid& grid = depth_occlusion_[view_id_];
    ++grid.renders;
    // A scene edit can invalidate both the accepted grid and a readback from
    // an earlier frame. Returning that readback to the device frees the slot
    // for the changed scene without letting the stale depth become valid again.
    if (grid.sceneRender < depth_occlusion_valid_from_) grid.valid = false;
    if (grid.readback != ReadbackHandle::Invalid && grid.pendingSceneRender < depth_occlusion_valid_from_) {
        device_.discardReadback(grid.readback);
        grid.readback = ReadbackHandle::Invalid;
    }
    // Asked every fourth render: each ask is a round trip to the GPU process on some browsers, and a grid takes tens of frames to
    // come back under a busy GPU anyway.
    if (grid.readback != ReadbackHandle::Invalid && (grid.renders & 3u) == 0) {
        ES_PROFILE_SCOPE("render.collect.depthPoll");
        switch (device_.pollReadback(grid.readback)) {
            case GfxReadbackStatus::Pending:
                break;
            case GfxReadbackStatus::Ready: {
                const u32 side = OcclusionView::kSize;
                std::vector<u8> bytes(static_cast<usize>(side) * side * 4);
                bool took = false;
                { ES_PROFILE_SCOPE("render.collect.depthTake"); took = device_.takeReadback(grid.readback, bytes.data(), bytes.size()); }
                if (took) {
                    grid.depth.resize(static_cast<usize>(side) * side);
                    for (usize i = 0; i < grid.depth.size(); ++i) {
                        const u32 v = (static_cast<u32>(bytes[i * 4]) << 16) | (static_cast<u32>(bytes[i * 4 + 1]) << 8) | bytes[i * 4 + 2];
                        // Window depth back to the clip depth the matrices here are built in: the device's own range is mapped onto
                        // this one before anything is drawn, so 0..1 is -1..1 on both.
                        grid.depth[i] = v >= 0xFFFFFFu ? 1.0f : static_cast<f32>(v) / 16777215.0f * 2.0f - 1.0f;
                    }
                    u32 drawn = 0;
                    for (f32 z : grid.depth) drawn += z < 1.0f ? 1u : 0u;
                    grid.drawnBlocks = drawn;
                    grid.movers = std::move(grid.pendingMovers);
                    grid.viewProjection = grid.pendingViewProjection;
                    grid.clipPlanes = grid.pendingClipPlanes;
                    grid.origin = grid.pendingOrigin;
                    grid.render = grid.pendingRender;
                    grid.sceneRender = grid.pendingSceneRender;
                    grid.valid = true;
                    grid.cellsKnown = false;
                }
                grid.readback = ReadbackHandle::Invalid;
                break;
            }
            default:
                grid.readback = ReadbackHandle::Invalid;
                break;
        }
    }
    if (grid.valid && grid.renders - grid.render <= kDepthOcclusionMaxAge) {
        const glm::mat4 source = viewProjectionFromOrigin(grid.viewProjection, grid.origin);
        const glm::vec4 then = cameraFromViewProjection(source);
        const glm::vec4 now = cameraFromViewProjection(view_projection_);
        const f32 moved = (then.w > 0.5f && now.w > 0.5f) ? glm::length(glm::vec3(now) - glm::vec3(then)) : -1.0f;
        if (moved >= 0.0f) {
            // The same grid seen through the same view gives the same cells: a still camera works them out once a grid.
            if (!grid.cellsKnown || grid.cellsSize != occlusion_.size() || grid.cellsMoved != moved
                || grid.cellsClipPlanes != perspective_clip_planes_
                || !sameGridView(grid.cellsView, view_projection_, occlusion_.size())) {
                ES_PROFILE_SCOPE("render.collect.depthGrid");
                grid.cellsTaken = occlusion_.depthGridCells(grid.depth.data(), OcclusionView::kSize, source, moved,
                                                            grid.movers.empty() ? nullptr : grid.movers.data(), grid.cells,
                                                            grid.clipPlanes);
                grid.cellsKnown = true;
                grid.cellsSize = occlusion_.size();
                grid.cellsView = view_projection_;
                grid.cellsClipPlanes = perspective_clip_planes_;
                grid.cellsMoved = moved;
            }
            occlusion_.takeCells(grid.cells.data(), grid.cellsTaken);
            depth_occlusion_texels_ = grid.cellsTaken;
        }
    }
    if (grid.readback == ReadbackHandle::Invalid) collectDepthOcclusionMoverBounds(registry);
    if (grid.valid) depth_occlusion_age_ = static_cast<u32>(grid.renders - grid.render);
    // How much of the grid a drawn frame blocked, and how many renders old the frame was.
    ES_PROFILE_COUNTER("render.cull.depthTexels", depth_occlusion_texels_);
    ES_PROFILE_COUNTER("render.cull.depthAge", depth_occlusion_age_);
    // Of the newest grid back, the blocks the frame drew anything in: none means the grid saw only sky.
    ES_PROFILE_COUNTER("render.cull.depthBlocks", grid.valid ? grid.drawnBlocks : 0u);
}

void RenderFrame::declareDepthOcclusionPass() {
    depth_occlusion_drawn_ = false;
    depth_occlusion_reduced_ = false;
#ifdef ES_ENABLE_POSTPROCESS
    if (!depthOcclusionWanted() || scene_resource_ == rg::kNoResource) return;
    auto it = depth_occlusion_.find(view_id_);
    // One read in flight a view: a grid not back yet is still the newest one coming.
    if (it == depth_occlusion_.end() || it->second.readback != ReadbackHandle::Invalid) return;
    const u32 side = OcclusionView::kSize;
    if (!depth_occlusion_target_) {
        FramebufferSpec spec;
        spec.width = side;
        spec.height = side;
        spec.depthStencil = false;
        spec.linearFilter = false;
        spec.colorFormat = GfxPixelFormat::RGBA8;
        depth_occlusion_target_ = Framebuffer::create(device_, spec);
        if (!depth_occlusion_target_) return;
    }
    const rg::ResourceId target = graph_.importTarget(depth_occlusion_target_->handle(), side, side, /*output=*/false,
                                                      depth_occlusion_target_->getColorAttachment());
    if (target == rg::kNoResource) return;
    rg::PassDesc reduce;
    reduce.name = "depth-occlusion";
    reduce.reads = {scene_resource_};
    reduce.write = target;
    reduce.keep = true;
    reduce.execute = [this](const rg::PassContext&) {
        // A scene drawn straight into a target the graph does not own (no post chain) has no depth to read: no grid this render.
        const TextureHandle depth = graph_.depthTextureOf(scene_resource_);
        if (depth == TextureHandle::Invalid) return;
        depth_occlusion_view_projection_ = jitterViewProjection(view_projection_, scene_jitter_);
        post_process_->reduceOcclusionDepth(depth);
        depth_occlusion_reduced_ = true;
    };
    graph_.addPass(std::move(reduce));
    depth_occlusion_drawn_ = true;
#endif
}

void RenderFrame::requestDepthOcclusionReadback() {
    const bool reduced = depth_occlusion_drawn_ && depth_occlusion_reduced_;
    depth_occlusion_drawn_ = depth_occlusion_reduced_ = false;
    if (!reduced || !depth_occlusion_target_) return;
    auto it = depth_occlusion_.find(view_id_);
    if (it == depth_occlusion_.end()) return;
    DepthOcclusionGrid& grid = it->second;
    grid.readback = device_.requestReadback(depth_occlusion_target_->handle(), OcclusionView::kSize, OcclusionView::kSize);
    if (grid.readback == ReadbackHandle::Invalid) return;
    grid.pendingViewProjection = depth_occlusion_view_projection_;
    markDepthOcclusionMovers(grid.pendingViewProjection, grid.pendingMovers);
    grid.pendingClipPlanes = perspective_clip_planes_;
    grid.pendingOrigin = renderOrigin();
    grid.pendingRender = grid.renders;
    grid.pendingSceneRender = depth_movers_render_;
}

void RenderFrame::trackDepthOcclusionMovers(ecs::Registry& registry) {
    ++depth_movers_render_;
    // A new scene, or entities that came or went: what any grid saw may be gone, and what was still may be anywhere.
    if (registry.entitySetId() != depth_movers_registry_ || registry.activityEpoch() != depth_movers_activity_) {
        depth_movers_registry_ = registry.entitySetId();
        depth_movers_activity_ = registry.activityEpoch();
        depth_movers_.clear();
        depth_occlusion_valid_from_ = depth_movers_render_;
        depth_movers_tick_ = registry.beginChangeRead();
        return;
    }
    const u32 since = depth_movers_tick_;
    depth_movers_tick_ = registry.beginChangeRead();
    // A mesh or its placement set can change coverage without moving its Transform.
    if (registry.anyChangedSince<ecs::MeshRenderer>(since) || registry.anyChangedSince<ecs::MeshInstances>(since)) {
        depth_occlusion_valid_from_ = depth_movers_render_;
    }
    registry.anyChangedSinceWhere<ecs::Transform>(since, [&](Entity e) {
        if (!registry.has<ecs::MeshRenderer>(e)) return false;
        auto [at, fresh] = depth_movers_.try_emplace(e.index(), e, depth_movers_render_);
        // Something still until now: every grid drawn before this render saw it standing, and none of them leaves it out.
        if (fresh || at->second.first != e) depth_occlusion_valid_from_ = depth_movers_render_;
        at->second = {e, depth_movers_render_};
        return false;
    });
    for (auto at = depth_movers_.begin(); at != depth_movers_.end();) {
        if (depth_movers_render_ - at->second.second > kDepthOcclusionMoverRenders) at = depth_movers_.erase(at);
        else ++at;
    }
}

void RenderFrame::markDepthOcclusionMovers(const glm::mat4& rasterView, std::vector<u8>& mask) const {
    const u32 side = OcclusionView::kSize;
    mask.assign(static_cast<usize>(side) * side, 0);
    const f32 step = 2.0f / static_cast<f32>(side);
    for (const auto& [lo, hi] : depth_occlusion_mover_bounds_) {
        glm::vec2 a(2.0f), b(-2.0f);
        for (u32 i = 0; i < 8; ++i) {
            const glm::vec3 corner((i & 1) ? hi.x : lo.x, (i & 2) ? hi.y : lo.y, (i & 4) ? hi.z : lo.z);
            const glm::vec4 clip = rasterView * glm::vec4(corner, 1.0f);
            // Reaching behind the eye: it may stand in front of any block.
            if (clip.w <= OcclusionView::kMinW) {
                std::fill(mask.begin(), mask.end(), u8{1});
                return;
            }
            const glm::vec2 ndc = glm::vec2(clip) / clip.w;
            a = glm::min(a, ndc);
            b = glm::max(b, ndc);
        }
        // One block wider each way: what a skin's pose or the rounding to blocks reaches past the box.
        const i32 x0 = std::max(0, static_cast<i32>(std::floor((a.x + 1.0f) / step)) - 1);
        const i32 y0 = std::max(0, static_cast<i32>(std::floor((a.y + 1.0f) / step)) - 1);
        const i32 x1 = std::min(static_cast<i32>(side) - 1, static_cast<i32>(std::floor((b.x + 1.0f) / step)) + 1);
        const i32 y1 = std::min(static_cast<i32>(side) - 1, static_cast<i32>(std::floor((b.y + 1.0f) / step)) + 1);
        for (i32 y = y0; y <= y1; ++y) {
            for (i32 x = x0; x <= x1; ++x) mask[static_cast<usize>(y) * side + static_cast<usize>(x)] = 1;
        }
    }
}

void RenderFrame::collectDepthOcclusionMoverBounds(ecs::Registry& registry) {
    ES_PROFILE_SCOPE("render.collect.depthMoverBounds");
    depth_occlusion_mover_bounds_.clear();
    const auto markEntity = [&](Entity entity) {
        const auto* mesh = registry.tryGet<ecs::MeshRenderer>(entity);
        auto* transform = registry.tryGet<ecs::Transform>(entity);
        if (!mesh || !transform || !mesh->enabled || !mesh->mesh.isValid()) return;
        const Mesh* resident = resource_manager_.getMesh(mesh->mesh);
        if (!resident) return;
        const auto* placements = registry.tryGet<ecs::MeshInstances>(entity);
        if (placements && placements->transforms.empty()) return;
        const PlacementMeshes geometry = placements ? placementMeshes(resource_manager_, *resident, *placements)
                                                    : PlacementMeshes{{resident}};
        glm::vec3 lo, hi;
        meshLocalBounds(geometry, context_.materials().vertexBounds(mesh->material), lo, hi);
        // A skin's pose reaches past its rest: half again round it.
        if (registry.has<ecs::MeshSkin>(entity)) {
            const glm::vec3 c = (lo + hi) * 0.5f, h = (hi - lo) * 0.75f;
            lo = c - h;
            hi = c + h;
        }
        if (placements) meshPlacementLocalBounds(*placements, lo, hi);
        transform->ensureDecomposed();
        glm::vec3 centre, half;
        orientedWorldAabb(rebased(*transform), transform->worldRotation, transform->worldScale, lo, hi, centre, half);
        depth_occlusion_mover_bounds_.emplace_back(centre - half, centre + half);
    };
    for (const auto& [index, mover] : depth_movers_) {
        if (registry.valid(mover.first)) markEntity(mover.first);
    }
    auto skins = registry.activeView<ecs::MeshSkin, ecs::MeshRenderer>();
    for (auto entity : skins) markEntity(entity);
    ES_PROFILE_COUNTER("render.cull.depthMovers", depth_occlusion_mover_bounds_.size());
}

/**
 * @brief Gathers the frame's reflection probes: a box each, and the atlas column
 *        the bake gave it.
 *
 * @details After the lights, because it OVERRIDES what they bound: a baked scene
 *          reflects its bake, whose column 0 is the sky it was solved under. The
 *          irradiance stays the ambient light's — an atlas is the other half.
 */
void RenderFrame::collectReflections(ecs::Registry& registry) {
    ReflectionStore& store = context_.reflections();
    store.clear();

    auto view = registry.activeView<ecs::ReflectionProbe>();
    for (auto entity : view) {
        const auto& probe = view.get(entity);
        if (!probe.enabled || !probe.reflection.isValid()) continue;
        auto* transform = registry.tryGet<ecs::Transform>(entity);
        if (!transform) continue;
        transform->ensureDecomposed();
        const glm::vec3 centre = rebased(*transform);
        const glm::vec3 half = glm::abs(probe.halfExtents);
        store.add(centre - half, centre + half, probe.slot, probe.reflection.id());
    }
    // Probe volumes filled at run time reflect their capture too, a column each of the atlas the SDK built from them;
    // the frame binds one atlas, so a scene with baked reflection probes keeps those.
    if (store.empty() && !probe_reflections_.empty()) {
        auto volumes = registry.activeView<ecs::LightProbeVolume>();
        for (auto entity : volumes) {
            const auto found = probe_reflections_.find(static_cast<u32>(entity));
            if (found == probe_reflections_.end() || !volumes.get(entity).enabled) continue;
            auto* transform = registry.tryGet<ecs::Transform>(entity);
            if (!transform) continue;
            transform->ensureDecomposed();
            const glm::vec3 centre = rebased(*transform);
            const glm::vec3 half = glm::abs(volumes.get(entity).halfExtents);
            store.add(centre - half, centre + half, found->second.slot, found->second.environment);
        }
    }
    if (store.empty()) return;

    const Environment* baked =
        resource_manager_.getEnvironment(resource::EnvironmentHandle(store.environment()));
    if (!baked || !baked->hasSpecular()) return;
    Texture* atlas = resource_manager_.getTexture(baked->specular);
    if (!atlas) return;

    // Boxes by COLUMN and not in the order the registry walked them: the shader
    // indexes by the number written on the probe, and a frame that packed them
    // tightly would project one room's reflection onto another's walls.
    glm::vec4 boxes[2 * MAX_REFLECTION_PROBES]{};
    u32 highest = 0;
    for (const ReflectionStore::Probe& probe : store.probes()) {
        const u32 at = (probe.slot - 1) * 2;
        boxes[at] = glm::vec4(probe.min, 0.0f);
        boxes[at + 1] = glm::vec4(probe.max, 0.0f);
        highest = std::max(highest, probe.slot);
    }
    environment_texture_id_ = atlas->getId();
    context_.lights().setReflections(
        glm::vec4(1.0f, baked->maxRange, static_cast<f32>(baked->mipCount) - 1.0f,
                  baked->faceSize),
        boxes, highest);
}

/// A direction in an environment's own frame, in the world's: the inverse of the
/// shaders' envDirection, which turns a world direction by -yaw about +Y.
static glm::vec3 environmentToWorld(const glm::vec3& d, f32 yawDegrees) {
    const f32 a = glm::radians(yawDegrees);
    const f32 c = std::cos(a), s = std::sin(a);
    return {c * d.x + s * d.z, d.y, -s * d.x + c * d.z};
}

void RenderFrame::collectLights(ecs::Registry& registry) {
    LightStore& lights = context_.lights();
    lights.clear();
    shadow_casters_.clear();
    cloud_sun_slot_ = -1;
    light_cap_.clear();
    environment_texture_id_ = 0;
    sky_texture_id_ = 0;
    draw_sky_ = false;
    scene_sky_available_ = false;

    if (view_lighting_.studio) {
        collectStudioLights(registry);
        return;
    }

    // The frame's environment is decided before any light is: a directional light
    // following its sun needs it, and whether one does decides which irradiance
    // the environment lights with — so the answer cannot depend on registry order.
    auto view = registry.activeView<ecs::Light>();
    Entity skyLight{};
    const Environment* sky = nullptr;
    glm::vec3 skyScale(0.0f);
    f32 skyYaw = 0.0f;
    bool sunFollowed = false;
    for (auto entity : view) {
        const auto& light = view.get(entity);
        if (!light.enabled || light.intensity <= 0.0f || !std::isfinite(light.intensity)) continue;
        const auto type = static_cast<ecs::LightType>(light.type);
        if (type == ecs::LightType::Directional && light.followEnvironmentSun) sunFollowed = true;
        if (sky || type != ecs::LightType::Ambient || !environmentOf(light).isValid()) continue;
        if (const Environment* environment = resource_manager_.getEnvironment(environmentOf(light))) {
            sky = environment;
            skyLight = entity;
            const glm::vec3 rgb = linear_color_ ? srgbToLinearCpu(glm::vec3{light.color})
                                                : glm::vec3{light.color};
            skyScale = rgb * light.intensity;
            skyYaw = light.environmentRotation;
        }
    }
    // How the baked reflections are shown: the frame's environment light says, else the first ambient light does.
    {
        const ecs::Light* tone = nullptr;
        for (auto entity : view) {
            const auto& light = view.get(entity);
            if (!light.enabled || static_cast<ecs::LightType>(light.type) != ecs::LightType::Ambient) continue;
            if (entity == skyLight) { tone = &light; break; }
            if (!tone) tone = &light;
        }
        if (tone) context_.lights().setReflectionTone(tone->reflectionScale, tone->reflectionSaturation);
        context_.lights().setBakedTint(tone ? glm::vec3(tone->bakedTint) : glm::vec3(1.0f));
    }
    const bool sunCast = sunFollowed && sky && sky->hasSun;
    if (sunCast) {
        light_cap_.environmentSun = true;
        light_cap_.environmentSunAim = -environmentToWorld(sky->sunDirection, skyYaw);
    }

    // Gather non-ambient lights, then (if over the UBO's cap) keep the most intense — the
    // brightest contribute most, and an explicit importance cull beats silently dropping
    // whichever happened to come last in iteration order. Ambient lights sum without a cap.
    std::vector<CollectedLight>& collected = light_scratch_;
    collected.clear();
    // A light's Transform need is type-dependent. Ambient is a flat scene-wide term and
    // reads none of it; Directional takes only the rotation, so it works without one and
    // aims into the screen; Point/Spot need a position and are skipped without one.
    for (auto entity : view) {
        const auto& light = view.get(entity);
        if (!light.enabled || light.intensity <= 0.0f || !std::isfinite(light.intensity)) continue;

        const auto type = static_cast<ecs::LightType>(light.type);
        // color.a is unused; intensity carries the strength. Authored sRGB ->
        // linear when the frame lights in linear space.
        const glm::vec3 rgb = linear_color_ ? srgbToLinearCpu(glm::vec3{light.color})
                                            : glm::vec3{light.color};
        if (type == ecs::LightType::Ambient) {
            // An environment REPLACES this light's flat term rather than adding to
            // it: its coefficients already carry the same colour, and summing both
            // would light the scene twice from one source.
            if (collectEnvironment(light, rgb * light.intensity,
                                   sunCast && entity == skyLight)) continue;
            lights.addAmbient(rgb * light.intensity);
            if (light.hemisphere) {
                const glm::vec3 ground = linear_color_ ? srgbToLinearCpu(glm::vec3{light.groundColor})
                                                       : glm::vec3{light.groundColor};
                lights.addAmbientGround((ground - rgb) * light.intensity);
            }
            continue;
        }

        const bool followsSun = type == ecs::LightType::Directional && light.followEnvironmentSun;
        if (followsSun && !sunCast) {
            light_cap_.refused.push_back({entity, static_cast<u8>(type), light.intensity,
                                          LightRefusal::NoEnvironmentSun});
            continue;
        }

        GpuLight gpu;
        bool castsMeshShadow = false;
        ShadowCaster caster;
        caster.light = entity;
        caster.split = std::isfinite(light.cascadeSplit) ? std::clamp(light.cascadeSplit, 0.0f, 1.0f) : 0.75f;
        caster.bias = std::isfinite(light.shadowBias) ? std::clamp(light.shadowBias, 0.0f, 16.0f) : 1.5f;
        caster.slopeFloor = std::isfinite(light.shadowSlopeFloor) ? std::clamp(light.shadowSlopeFloor, 0.01f, 1.0f) : 0.15f;
        // The sun is the environment's, so the ambient light's colour and intensity
        // scale it as they scale the rest of the panorama; this light's own scale on top.
        // A pulse dims from the authored intensity as the frame clock runs; the component keeps what was set.
        const f32 intensity = light.intensity * lightPulseFactor(light, elapsed_, static_cast<u32>(entity));
        gpu.color = glm::vec4(followsSun ? sky->sunColor * skyScale * rgb : rgb, intensity);
        // shadow.x = penumbra softness (all types); shadow.y = directional march distance (only the
        // directional branch of shadowFactor2D reads it; 0 keeps directional shadows off).
        gpu.shadow = glm::vec4(std::max(light.shadowSoftness, 0.0f),
                               std::max(light.shadowDistance, 0.0f), 0.0f, 0.0f);
        // Clamped where it is PACKED: a shader given a negative exponent lights the far
        // side of the radius, and a fragment cannot say who authored it. The shader
        // floors the exponent too — pow(0, 0) is 1, which lights the whole screen.
        // y: the ramp's power, or for an inverse-square light minus the world units in a metre (a power is never
        // negative, so the sign says which; distanceFalloff reads both).
        gpu.falloff = glm::vec4(std::max(light.innerRadius, 0.0f),
                                light.inverseSquare ? -world_units_per_meter_ : std::max(light.falloff, 0.0f),
                                // w: the shape mask channel, -1 for a light with no shape of its own. A zero would read channel 0 of whatever sits on that unit.
                                std::clamp(light.shadowStrength, 0.0f, 1.0f), -1.0f);
        // The sprite layers it reaches ride above the tile count the shadow atlas fills in later.
        gpu.shadowMap.y = LIGHT_TILE_BITS * packLightLayerRange(light.layerMin, light.layerMax);
        if (type == ecs::LightType::Directional) {
            // z=1 flags directional (no attenuation) in the shader; w carries the aim's third
            // component, which only a directional light has a use for — point and spot spend
            // that slot on their falloff radius.
            const glm::vec3 aim = light.aimFollowedSun ? clockLightForward(registry, entity)
                : followsSun ? light_cap_.environmentSunAim : lightForward(registry.tryGet<ecs::Transform>(entity));
            gpu.posDir = glm::vec4(aim.x, aim.y, 1.0f, aim.z);
            // Under the horizon of a sky that lights the scene a sun is behind the ground, as that sky draws it: it lit two-sided
            // grass and leaves from beneath a night sky, through the land.
            if (sky_horizon_.w > 0.0f) {
                const f32 height = glm::dot(-aim, glm::vec3(sky_horizon_));
                const f32 risen = glm::smoothstep(sky_horizon_range_.x, sky_horizon_range_.y, height);
                gpu.color.a *= glm::mix(1.0f, risen, sky_horizon_.w);
            }
            // A source infinitely far away has no half-extent a map can divide by a
            // distance, so what it carries is the angle it subtends — as its tangent,
            // which is what the penumbra is made of either way.
            gpu.shadowMap.z = std::tan(glm::radians(
                std::clamp(light.sourceAngle, 0.0f, 179.0f) * 0.5f));
            if (light.meshShadows && gpu.color.a > 0.0f) {
                castsMeshShadow = true;
                caster.shape = ShadowShape::Box;
                caster.dir = aim;
                caster.extent = std::max(light.shadowExtent, 0.0f);
            }
        } else {  // Point / Spot — world position from the Transform, w=falloff radius.
            auto* transform = registry.tryGet<ecs::Transform>(entity);
            if (!transform) continue;  // a positional light with no position casts nothing
            transform->ensureDecomposed();
            const glm::vec3 p = rebased(*transform);
            const f32 typeId = (type == ecs::LightType::Spot) ? 2.0f : 0.0f;
            gpu.posDir = glm::vec4(p.x, p.y, typeId, light.radius);
            // The height a surface with real geometry measures against. A sprite has no
            // depth of its own and keeps the plane's convention, so this reaches only the
            // MESH_NORMALS half of the lighting loop.
            gpu.shadow.z = p.z;
            if (type == ecs::LightType::Spot) {
                // Split across two slots because the two shading halves read different
                // parts: the plane's xy, and the whole of it in three.
                const glm::vec3 aim = lightForward(transform);
                // The aim as it IS. A cone with no component in the plane needs a
                // substitute there, but that belongs where the plane's convention is
                // applied — stored, it tilts the three-dimensional axis as well.
                // Keep the authored outer cutoff and a representable ramp for hard cones.
                const f32 outerAngle = std::clamp(light.outerAngle, 0.0f, 180.0f);
                const f32 innerAngle = std::clamp(light.innerAngle, 0.0f, outerAngle);
                const f32 outerCos = std::cos(glm::radians(outerAngle * 0.5f));
                const f32 innerCos = std::max(std::cos(glm::radians(innerAngle * 0.5f)),
                                              outerCos + std::numeric_limits<f32>::epsilon());
                gpu.spot = glm::vec4(aim.x, aim.y, innerCos, outerCos);
                gpu.shadow.w = aim.z;
                caster.dir = aim;
                caster.outerAngle = outerAngle;
            }
            // A cone's map is the cone it opens. A point opens none and lights every
            // direction, so its map is six cones at right angles — the same projection,
            // six times.
            if (light.meshShadows) {
                castsMeshShadow = true;
                caster.shape = type == ecs::LightType::Spot ? ShadowShape::Cone
                                                              : ShadowShape::Cube;
                caster.pos = p;
                caster.range = std::max(light.radius, 0.0f);
            }
        }
        collected.push_back({gpu, castsMeshShadow, caster});
    }

    const QualityValues& quality = context_.qualityValues();
    const u32 loopLimit = std::clamp(quality.count(QualityValue::LoopLights), 1u, MAX_LIGHTS);
    const u32 tiledLimit = std::min(quality.count(QualityValue::TiledLights), MAX_TILED_LIGHTS);
    light_cap_.limit = loopLimit + tiledLimit;
    light_cap_.requested = static_cast<u32>(collected.size() + light_cap_.refused.size());
    const u32 loopCount = static_cast<u32>(std::min<usize>(collected.size(), loopLimit));
    const bool overflow = collected.size() > loopLimit;
    auto& order = light_order_scratch_;
    if (overflow) {
        order.clear();
        order.reserve(collected.size());
        for (u32 i = 0; i < collected.size(); ++i) {
            const auto& item = collected[i];
            const bool directional = item.gpu.posDir.z > 0.5f && item.gpu.posDir.z < 1.5f;
            const u32 priority = directional ? 0u : item.castsMeshShadow ? 1u : 2u;
            order.push_back({item.gpu.color.a, priority, i});
        }
        std::sort(order.begin(), order.end(), [](const LightOrder& a, const LightOrder& b) {
            if (a.priority != b.priority) return a.priority < b.priority;
            if (a.brightness != b.brightness) return a.brightness > b.brightness;
            return a.index < b.index;
        });
        for (usize i = loopCount; i < order.size(); ++i) {
            const auto& rest = collected[order[i].index];
            if (order[i].priority == 2u && lights.tiledCount() < tiledLimit) {
                lights.addTiledLight(rest.gpu, view_projection_);
                continue;
            }
            light_cap_.refused.push_back({rest.caster.light, static_cast<u8>(rest.gpu.posDir.z),
                                          rest.gpu.color.a, LightRefusal::Capacity});
            if (loopLimit == MAX_LIGHTS && tiledLimit == MAX_TILED_LIGHTS) {
                ES_LOG_WARN("collectLights: light {} is not in this frame ({}); {} kept of {}, brightest first",
                            rest.caster.light.raw, lightRefusalName(LightRefusal::Capacity),
                            loopCount + lights.tiledCount(), collected.size());
            }
        }
    }
    light_cap_.accepted = loopCount + lights.tiledCount();
    bool haveShadowSun = false;
    std::array<Entity, MAX_LIGHTS> loopEntities;
    for (u32 slot = 0; slot < loopCount; ++slot) {
        const auto& item = collected[overflow ? order[slot].index : slot];
        loopEntities[slot] = item.caster.light;
        const bool directionalShadow = item.caster.shape == ShadowShape::Box;
        // Only a retained, shining directional light can claim the sun's one set of cascades.
        if (item.castsMeshShadow && (!directionalShadow || !haveShadowSun)) {
            ShadowCaster caster = item.caster;
            caster.slot = slot;
            shadow_casters_.push_back(caster);
            haveShadowSun |= directionalShadow;
        }
        lights.addLight(item.gpu);
    }
    const glm::vec4 sun = lights.primarySun();
    if (sun.w > 0.5f && glm::length(glm::vec3(sun)) > 1e-6f) {
        cloud_sun_slot_ = lights.primarySunSlot();
        cloud_sun_aim_ = -glm::vec3(sun);
    }
    // ...and which screen tiles each of the loop's own lights can reach, for the flat lit surfaces (sprites, tilemap layers).
    lights.markLoopLights(view_projection_);

    // Both masks use the lights the loop accepted. A second shadow layer is
    // available when the shape pass did not claim it.
    collectShape2D(registry, {loopEntities.data(), loopCount});
    collectShadow2D(registry);
    prepareFrameScreen();
    collectRadiance2D(registry);
}

/// The studio rig. A sky that is light from above and less from below, so a surface
/// reads by its facing even before a light touches it; the radiance is a + b*y, whose
/// cosine-convolved nine coefficients (already over pi, like an imported environment's)
/// are a/Y00 for the constant term and (2/3)*b/Y1 for the y one.
static void neutralSkyIrradiance(std::array<glm::vec3, 9>& sh) {
    constexpr f32 a = 0.45f;
    constexpr f32 b = 0.15f;
    sh.fill(glm::vec3(0.0f));
    sh[0] = glm::vec3(a / 0.282095f);
    sh[1] = glm::vec3((2.0f / 3.0f) * b / 0.488603f);
}

void RenderFrame::collectStudioLights(ecs::Registry& registry) {
    LightStore& lights = context_.lights();
    const ViewLighting& view = view_lighting_;

    // The scene's own environment, found by the same rule the scene frame uses, only
    // to be LOOKED AT: it never lights anything here.
    auto lightView = registry.activeView<ecs::Light>();
    for (auto entity : lightView) {
        const auto& light = lightView.get(entity);
        if (!light.enabled || light.intensity <= 0.0f) continue;
        if (static_cast<ecs::LightType>(light.type) != ecs::LightType::Ambient) continue;
        if (!light.environment.isValid()) continue;
        const Environment* environment = resource_manager_.getEnvironment(light.environment);
        if (!environment) continue;
        u32 textureId = 0;
        if (environment->hasSpecular()) {
            if (Texture* atlas = resource_manager_.getTexture(environment->specular)) {
                textureId = atlas->getId();
            }
        }
        u32 panorama = 0;
        if (environment->sky.isValid()) {
            if (Texture* sky = resource_manager_.getTexture(environment->sky)) panorama = sky->getId();
        }
        scene_sky_available_ = textureId != 0 || panorama != 0;
        if (view.showSky && scene_sky_available_) {
            environment_texture_id_ = textureId;
            sky_texture_id_ = panorama;
            draw_sky_ = true;
        }
        break;
    }

    std::array<glm::vec3, 9> sh;
    neutralSkyIrradiance(sh);
    // params.x = 0: no specular atlas, so the sky is a diffuse term only.
    lights.setEnvironment(sh.data(), glm::vec4(0.0f, 1.0f, 0.0f, 0.0f),
                          glm::vec3(std::max(view.skyIntensity, 0.0f)), 0.0f);

    auto rig = [&](f32 azimuthDeg, f32 elevationDeg, f32 intensity) {
        if (intensity <= 0.0f) return;
        const f32 az = glm::radians(azimuthDeg + view.rotation);
        const f32 el = glm::radians(elevationDeg);
        // Toward the light; a directional light's aim is the way it travels.
        const glm::vec3 toLight(std::sin(az) * std::cos(el), std::sin(el), std::cos(az) * std::cos(el));
        const glm::vec3 aim = -toLight;
        GpuLight gpu;
        gpu.color = glm::vec4(1.0f, 1.0f, 1.0f, intensity);
        gpu.posDir = glm::vec4(aim.x, aim.y, 1.0f, aim.z);
        lights.addLight(gpu);
        ++light_cap_.accepted;
    };
    light_cap_.limit = MAX_LIGHTS;
    // Key from the upper left of a viewer standing on +z; the fill low on the far side.
    rig(-35.0f, 40.0f, view.keyIntensity);
    rig(145.0f, 15.0f, view.fillIntensity);
    light_cap_.requested = light_cap_.accepted;

    // Last, as in the scene path: the masks are a question about the array just filled,
    // and with none of the scene's lights in it they come back empty rather than stale.
    collectShape2D(registry, {});
    collectShadow2D(registry);
    prepareFrameScreen();
}

resource::EnvironmentHandle RenderFrame::environmentOf(const ecs::Light& light) const {
    return light.environment.isValid() ? light.environment : sky_environment_;
}

bool RenderFrame::collectEnvironment(const ecs::Light& light, const glm::vec3& scale,
                                     bool withoutSun) {
    const resource::EnvironmentHandle handle = environmentOf(light);
    if (!handle.isValid()) return false;
    const Environment* environment = resource_manager_.getEnvironment(handle);
    if (!environment) return false;

    u32 textureId = 0;
    if (environment->hasSpecular()) {
        if (Texture* atlas = resource_manager_.getTexture(environment->specular)) {
            textureId = atlas->getId();
        }
    }
    const glm::vec4 params{textureId != 0 ? 1.0f : 0.0f, environment->maxRange,
                           static_cast<f32>(environment->mipCount) - 1.0f,
                           environment->faceSize};
    const auto& baked = withoutSun ? environment->skyIrradiance : environment->irradiance;
    // The diffuse half on its own: the nine coefficients carry only what a surface is lit by, and the tint the shader
    // applies (scale) covers what it reflects as well, so this light's diffuse colour goes on the coefficients alone.
    const glm::vec3 tint = linear_color_ ? srgbToLinearCpu(glm::vec3{light.diffuseTint}) : glm::vec3{light.diffuseTint};
    const glm::vec3 diffuse = tint * std::max(light.diffuseScale, 0.0f);
    auto irradiance = baked;
    if (diffuse != glm::vec3(1.0f)) {
        for (glm::vec3& c : irradiance) c *= diffuse;
    }
    if (!context_.lights().setEnvironment(irradiance.data(), params, scale,
                                         glm::radians(light.environmentRotation))) {
        return false;
    }
    context_.lights().setEnvironmentGroundShade(std::clamp(environment->groundShade, 0.0f, 1.0f));
    environment_texture_id_ = textureId;
    sky_texture_id_ = 0;
    if (environment->sky.isValid()) {
        if (Texture* sky = resource_manager_.getTexture(environment->sky)) sky_texture_id_ = sky->getId();
    }
    // Only an image can be looked at directly: the nine coefficients are the sky
    // averaged over every direction, which as a background is one flat colour.
    draw_sky_ = light.drawEnvironment && (textureId != 0 || sky_texture_id_ != 0);
    return true;
}

RenderFrame::ShadowBounds RenderFrame::gatherShadowBounds(ecs::Registry& registry, bool includeHair) {
    auto meshes = registry.activeView<ecs::Transform, ecs::MeshRenderer>();
    const auto& materials = context_.materials();
    // Materials are stable during this walk, and many placement groups share one.
    struct MaterialBounds {
        u32 id = 0;
        f32 bend = 0.0f;
        bool hair = false;
        bool receives = true;
    };
    std::array<MaterialBounds, 128> materialBounds{};
    ShadowBounds bounds;
    u32 reused = 0;
    for (auto entity : meshes) {
        const auto& mesh = meshes.get<ecs::MeshRenderer>(entity);
        if (!mesh.enabled || !mesh.mesh.isValid()) continue;
        const Mesh* resident = resource_manager_.getMesh(mesh.mesh);
        if (!resident) continue;
        const auto* placements = registry.tryGet<ecs::MeshInstances>(entity);
        if (placements && placements->transforms.empty()) continue;
        auto& material = materialBounds[mesh.material % materialBounds.size()];
        if (material.id != mesh.material) {
            material = {mesh.material, materials.vertexBounds(mesh.material),
                        includeHair && materials.hairShadowDensity(mesh.material) > 0.0f,
                        materials.receivesShadows(mesh.material)};
        }
        // What neither blocks the light nor shows a shadow has no say in where a map reaches. An effect drawn round the eye (the rain's
        // drops) keeps bounds that hold the world so it is never culled; counted here, it stretched a sun's depth over a billion units
        // and left 24 bits of it a stair of acne across every floor.
        if (!mesh.castShadows && !(mesh.material != 0 ? material.receives : mesh.lit)) continue;
        const f32 bend = material.bend;
        const auto include = [&](const glm::vec3& lo, const glm::vec3& hi) {
            bounds.all.includeBounds(lo, hi);
            if (mesh.castShadows) bounds.casters.includeBounds(lo, hi);
            if (material.hair) bounds.hair.includeBounds(lo, hi);
        };
        const PlacementMeshes geometry = placements ? placementMeshes(resource_manager_, *resident, *placements)
                                                    : PlacementMeshes{{resident}};
        glm::vec3 lo, hi;
        if (placements && std::any_of(plugins_.begin(), plugins_.end(), [&](const auto& plugin) {
                return plugin->cachedPlacementBounds(registry, entity, geometry, bend, lo, hi);
            })) {
            include(lo, hi);
            ++reused;
            continue;
        }
        meshLocalBounds(geometry, bend, lo, hi);
        if (!placements) {
            const auto* group = registry.tryGet<ecs::LODGroup>(entity);
            LodLevels levels;
            if (group && group->enabled && gatherLodLevels(resource_manager_, *group, *resident, levels)) {
                lo = levels.localMin - glm::vec3(bend);
                hi = levels.localMax + glm::vec3(bend);
            }
        }
        auto& transform = meshes.get<ecs::Transform>(entity);
        transform.ensureDecomposed();
        const glm::vec3 position = rebased(transform);
        if (placements) {
            const glm::mat3 linear(glm::mat4_cast(transform.worldRotation) * glm::scale(glm::mat4(1.0f), transform.worldScale));
            const glm::vec3 localCentre = (lo + hi) * 0.5f, localHalf = (hi - lo) * 0.5f;
            for (usize i = 0; i + 16 <= placements->transforms.size(); i += 16) {
                const f32* r = placements->transforms.data() + i;
                const glm::vec3 origin = position + linear * glm::vec3(r[3], r[7], r[11]);
                glm::vec3 centre, half;
                placement_bounds::transformedBox(linear, r, origin, localCentre, localHalf, centre, half);
                include(centre - half, centre + half);
            }
        } else {
            glm::vec3 centre, half;
            orientedWorldAabb(position, transform.worldRotation, transform.worldScale, lo, hi, centre, half);
            include(centre - half, centre + half);
        }
    }
    ES_PROFILE_COUNTER("render.shadow.placementBoundsReused", reused);
    return bounds;
}

/// The camera frustum's eight world corners, near plane first (GL clip z in [-1,1],
/// which both backends' shared projection helpers write).
static void frustumCorners(const glm::mat4& invVP, glm::vec3 out[8]) {
    u32 at = 0;
    for (f32 z : {-1.0f, 1.0f}) {
        for (f32 y : {-1.0f, 1.0f}) {
            for (f32 x : {-1.0f, 1.0f}) {
                const glm::vec4 p = invVP * glm::vec4(x, y, z, 1.0f);
                out[at++] = glm::vec3(p) / p.w;
            }
        }
    }
}

static f32 splitFraction(u32 i, u32 count, f32 nearDist, f32 farDist, f32 lambda) {
    const f32 t = static_cast<f32>(i) / static_cast<f32>(count);
    const f32 logSplit = nearDist * std::pow(farDist / nearDist, t);
    const f32 uniform = nearDist + (farDist - nearDist) * t;
    const f32 d = uniform + lambda * (logSplit - uniform);
    return (d - nearDist) / std::max(farDist - nearDist, 1e-6f);
}

/**
 * The frustum a cone sees, with clip z running [0, 1] over [near, far].
 *
 * @details That range is the point: a GL-convention perspective puts half its volume
 *          below zero, which the second backend discards. This matrix is free to be
 *          built either way — its depths are only compared against a copy of itself.
 */
static glm::mat4 spotProjection(f32 fovDegrees, f32 nearDist, f32 farDist) {
    const f32 half = glm::radians(std::clamp(fovDegrees, 1.0f, 179.0f) * 0.5f);
    const f32 cot = 1.0f / std::tan(half);
    glm::mat4 proj(0.0f);
    proj[0][0] = cot;
    proj[1][1] = cot;
    proj[2][2] = farDist / (nearDist - farDist);
    proj[2][3] = -1.0f;
    proj[3][2] = (nearDist * farDist) / (nearDist - farDist);
    return proj;
}

/// An up that cannot be parallel to @p dir, whichever way it points.
static glm::vec3 shadowUp(const glm::vec3& dir) {
    return std::abs(dir.z) > 0.99f ? glm::vec3(0.0f, 1.0f, 0.0f) : glm::vec3(0.0f, 0.0f, 1.0f);
}

static glm::vec3 snapDirectionalShadowCentre(const glm::vec3& centre, const glm::mat3& lightRotation,
                                             const glm::dvec3& renderOrigin, f32 texel) {
    glm::vec3 local = lightRotation * centre;
    const glm::dvec3 originInLight = glm::dmat3(lightRotation) * renderOrigin;
    // Keep the phase of the world-space texel grid while the render origin moves.
    // Only add this small remainder to the local centre to keep sub-texel precision far from zero.
    for (int axis = 0; axis < 2; ++axis) {
        const double phase = std::fmod(originInLight[axis], static_cast<double>(texel));
        const double texels = (static_cast<double>(local[axis]) + phase) / texel;
        local[axis] = static_cast<f32>(std::floor(texels) * texel - phase);
    }
    return glm::inverse(lightRotation) * local;
}

/**
 * The map a light standing somewhere casts over one cone: the frustum it sees.
 *
 * @details A spot's whole map and one face of a point light's cube are this same call.
 *          They differ by how wide the cone opens and which way it points, which is the
 *          only sense in which a point light is a new kind of caster at all.
 */
static glm::mat4 coneShadow(const glm::vec3& pos, const glm::vec3& dir, f32 fovDegrees,
                            f32 reach) {
    // A fraction of the reach and not a constant: a perspective depth spends its
    // precision next to the near plane, and one fixed in world units would put that
    // wherever the scene's scale happened to be.
    const f32 farPlane = std::max(reach, 1e-3f);
    const f32 nearPlane = std::max(farPlane * 0.005f, 1e-3f);
    return spotProjection(fovDegrees, nearPlane, farPlane)
         * glm::lookAt(pos, pos + dir, shadowUp(dir));
}

/// Face @p index of a cube: the axis it looks down, positive first. Six of them cover
/// every direction from a point, which is what lets a point light's map be six cones
/// rather than a projection nothing else in the pass understands.
static glm::vec3 cubeFace(u32 index) {
    glm::vec3 dir(0.0f);
    dir[static_cast<i32>(index / 2)] = (index % 2 == 0) ? 1.0f : -1.0f;
    return dir;
}

void RenderFrame::setShadowBudget(u32 atlasSize, u32 cellSize, u32 cascades) {
    const auto powerOfTwo = [](u32 n) { return n > 0 && (n & (n - 1)) == 0; };
    if (!powerOfTwo(atlasSize) || atlasSize < 512 || atlasSize > 4096
        || !powerOfTwo(cellSize) || cellSize < 128 || cellSize > atlasSize / 2) {
        ES_LOG_WARN("invalid shadow quality budget: atlas {}, cell {}", atlasSize, cellSize);
        return;
    }
    shadow_cascades_ = std::clamp(cascades, 1u, MAX_SHADOW_CASCADES);
    if (shadow_atlas_size_ == atlasSize && shadow_cell_size_ == cellSize) return;
    shadow_atlas_size_ = atlasSize;
    shadow_cell_size_ = cellSize;
    shadow_atlas_ = ShadowAtlas(atlasSize, cellSize);
}

void RenderFrame::setShadowDistance(f32 distance) {
    shadow_distance_ = std::isfinite(distance) ? std::max(distance, 0.0f) : 0.0f;
}

void RenderFrame::setLightingDirect(bool on) {
    lighting_direct_ = on;
    context_.materials().setLightingDirect(on);
}

static_assert(qualityCap(QualityValue::LoopLights) == static_cast<f32>(MAX_LIGHTS), "the loop's cap is the light block's array");
static_assert(qualityCap(QualityValue::TiledLights) == static_cast<f32>(MAX_TILED_LIGHTS), "the tiled cap is the tiled array");
static_assert(qualityCap(QualityValue::ShadowTiles) == static_cast<f32>(MAX_SHADOW_TILES), "the tile cap is the shadow arrays");

bool RenderFrame::setQualityValue(const std::string& name, f32 value) {
    auto& quality = context_.qualityValues();
    if (!quality.set(name, value)) return false;
    if (quality.count(QualityValue::TextureStreaming) == 0) texture_wants_.clear();
    return true;
}

void RenderFrame::setShadow2DSoftSamples(u32 samples) {
    shadow_2d_soft_samples_ = std::clamp(samples, 1u, 32u);
}

void RenderFrame::buildShadowPlan(ecs::Registry& registry) {
    shadow_texture_id_ = 0;
    shadow_resource_ = rg::kNoResource;
    shadow_views_.clear();
    cloud_tile_ = -1;
    // Zeroed first, and the atlas given back: a tile that outlived its map would
    // shadow the scene against geometry from a frame that no longer exists.
    shadow_atlas_.reset();
    shadow_atlas_.setTileBudget(context_.qualityValues().count(QualityValue::ShadowTiles));
    std::swap(shadow_plan_, previous_shadow_plan_);
    shadow_plan_.clear();
    shadow_plan_.atlasSize = shadow_atlas_size_;
    shadow_plan_.cellSize = shadow_cell_size_;
    ES_PROFILE_COUNTER("render.shadow.atlasBudget", shadow_atlas_size_);
    ES_PROFILE_COUNTER("render.shadow.atlasSize", 0);
    context_.lights().setShadowTiles(nullptr, nullptr, 0, glm::vec4(0.0f));
    if (!in_frame_ || !device_.isDeviceUsable()) return;
    // Keep the authored reach around the moving camera covered while a new
    // atlas tile is staging. The remaining margin stays hidden in the shader.
    constexpr f32 kCloudMapMaxLag = 0.25f;
    f32 cloudReach = 0.0f;
    f32 cloudExtent = 0.0f;
    glm::vec2 cloudCoverageCenter(0.0f);
    bool cameraRelativeClouds = false;
    glm::vec4 cloudLayerHeights(0.0f);
    glm::dvec3 cloudPlanetCentre(0.0);
    f32 cloudAltitudeKm = 0.0f;
#ifdef ES_ENABLE_POSTPROCESS
    if (cloud_sun_slot_ >= 0 && post_process_ && post_process_->isEngaged()) {
        PostProcessPipeline::CloudShadowSettings settings;
        if (post_process_->cloudShadowCaster(settings)) {
            const f32 unitsPerKm = settings.unitsPerKm > 0.0f ? settings.unitsPerKm : 1000.0f * world_units_per_meter_;
            cloudReach = settings.extentKm * unitsPerKm;
            cloud_extent_km_ = settings.extentKm * (1.0f + kCloudMapMaxLag);
            cloudExtent = cloud_extent_km_ * unitsPerKm;
            cloud_extent_world_ = cloudExtent;
            cameraRelativeClouds = settings.cameraRelative;
            cloudLayerHeights = settings.layerHeights;
            cloudPlanetCentre = settings.planetCentre;
            cloudAltitudeKm = settings.altitudeKm;
        }
    }
#endif
    const bool hasMeshShadows = !shadow_casters_.empty();
    if (!hasMeshShadows && cloudExtent <= 0.0f) return;

    // The cascades are cut from the view shadows are planned for: the camera's, or the one a headset's eyes share.
    const glm::mat4& shadowView = shadowViewProjection();
    const glm::vec4 eye = cameraFromViewProjection(shadowView);
    const bool perspective = eye.w > 0.5f;

    glm::vec3 corners[8];
    if (!perspective) frustumCorners(glm::inverse(shadowView), corners);
    // A cloud-only tile is centred on the camera and sized by the sky's shadow extent.
    const ShadowBounds sceneBounds = hasMeshShadows ? gatherShadowBounds(registry, perspective) : ShadowBounds{};
    const auto& boundsMin = sceneBounds.all.min;
    const auto& boundsMax = sceneBounds.all.max;
    const bool haveBounds = sceneBounds.all.valid;
    // A map of a fixed size goes where the shadows come from. Centred on everything, a backdrop far behind a character takes it away from her: a large
    // receiver says nothing of where a shadow can start.
    const auto& castersMin = sceneBounds.casters.min;
    const auto& castersMax = sceneBounds.casters.max;
    const bool haveCasters = sceneBounds.casters.valid;
    // Hair is layers of cards a few millimetres apart, which a cascade spread over the view cannot tell apart: its texel is as wide as the gap.
    // So a perspective sun with cascades of its own also gets one fitted to the hair alone, first in its list (the nearest tile covering a
    // fragment wins), and everything that falls inside it, the face under a fringe included, is shadowed at that resolution.
    const auto& hairMin = sceneBounds.hair.min;
    const auto& hairMax = sceneBounds.hair.max;
    const bool haveHair = sceneBounds.hair.valid;

    f32 nearDist = 0.0f, farDist = 1.0f;
    if (perspective && hasMeshShadows) {
        const glm::vec3 eyePos(eye);
        const glm::dmat4 inverse = glm::inverse(glm::dmat4(shadowView));
        const glm::dvec3 preciseEye = glm::dvec3(inverse[2]) / inverse[2].w;
        const glm::dvec4 nearPoint = inverse[3] - inverse[2];
        const glm::dvec4 farPoint = inverse[3] + inverse[2];
        const double nearDistance = glm::length(glm::dvec3(nearPoint) / nearPoint.w - preciseEye);
        // A wide camera range can round the projection's far face to infinity.
        // Limit the shadow reach before creating any world points on that face.
        farDist = farPoint.w > 0.0
            ? static_cast<f32>(glm::length(glm::dvec3(farPoint) / farPoint.w - preciseEye))
            : std::numeric_limits<f32>::infinity();
        // A near plane at zero would make the logarithmic split infinite, and one far
        // behind the far plane is a camera nothing can be seen through.
        nearDist = std::max(static_cast<f32>(nearDistance), 1e-3f);
        farDist = std::max(farDist, nearDist * 1.001f);
        // Nothing past the farthest piece of geometry in the scene can receive a shadow, so the cascades are spread over what is there and
        // not over the whole view: a close shot of a character in a view that reaches fifty metres otherwise spends its first cascade on
        // three. Rounded up by quarter octaves so the split moves a few times as the camera does, not every frame (a continuously
        // changing split is shadow edges that swim).
        // With no distance set, no further than DEFAULT_SHADOW_REACH_METERS: a planet or a whole streamed land is geometry kilometres
        // away, and cascades spread to its far side make every texel near the camera wider than a person, so no shadow shows at all.
        f32 reach = shadow_distance_ > 0.0f ? shadow_distance_
            : std::min(farDist, DEFAULT_SHADOW_REACH_METERS * world_units_per_meter_);
        if (haveBounds) {
            f32 farthest = 0.0f;
            for (u32 i = 0; i < 8; ++i) {
                const glm::vec3 corner((i & 1) ? boundsMax.x : boundsMin.x, (i & 2) ? boundsMax.y : boundsMin.y,
                                       (i & 4) ? boundsMax.z : boundsMin.z);
                farthest = std::max(farthest, glm::length(corner - eyePos));
            }
            const f32 stepped = std::exp2(std::ceil(std::log2(std::max(farthest, 1e-3f)) * 4.0f) / 4.0f);
            reach = std::min(reach, stepped);
        }
        farDist = std::max(std::min(farDist, reach), nearDist * 1.001f);
        if (!std::isfinite(farDist)) farDist = nearDist * 2.0f;
        const double scale = static_cast<double>(farDist) / nearDistance;
        for (u32 i = 0; i < 4; ++i) {
            const glm::dvec4 corner = nearPoint + inverse[0] * ((i & 1) ? 1.0 : -1.0)
                                               + inverse[1] * ((i & 2) ? 1.0 : -1.0);
            const glm::dvec3 point = glm::dvec3(corner) / corner.w;
            corners[i] = glm::vec3(point);
            corners[i + 4] = glm::vec3(preciseEye + (point - preciseEye) * scale);
        }
    }

    // Who gets what. A light that stands somewhere claims first, because a sun taking the
    // atlas whole would leave every other caster mapless; the sun then loses its farthest
    // cascade rather than costing a light whose map cannot be shortened.
    struct TilePlan {
        u32 first = 0;
        u32 count = 0;
    };
    std::vector<TilePlan> plan(shadow_casters_.size());
    for (usize i = 0; i < shadow_casters_.size(); ++i) {
        const ShadowCaster& caster = shadow_casters_[i];
        if (caster.shape == ShadowShape::Box) continue;
        const u32 want = caster.shape == ShadowShape::Cube ? SHADOW_CUBE_FACES : 1;
        i32 at = -1;
        const ShadowGrant grant = claimTiles(shadow_atlas_, caster.light, want, 1, at);
        if (at >= 0) plan[i] = {static_cast<u32>(at), grant.granted};
        shadow_plan_.grants.push_back(grant);
    }
    // The sun's cloud shadow, before its cascades: one tile for the whole of what the camera sees under the clouds, where a cascade
    // is the nearest stretch of it. With the atlas full a sun then gives up its farthest cascade, as it does for a light that stands somewhere.
    if (cloudExtent > 0.0f) {
        claimTiles(shadow_atlas_, INVALID_ENTITY, 1, 1, cloud_tile_);
    }
    for (usize i = 0; i < shadow_casters_.size(); ++i) {
        const ShadowCaster& caster = shadow_casters_[i];
        if (caster.shape != ShadowShape::Box) continue;
        // A fixed reach is the author saying what the map covers; splitting it would
        // hand the rest of the atlas to slices they never asked for.
        const bool focus = haveHair && caster.extent <= 0.0f;
        const u32 want = (perspective && caster.extent <= 0.0f) ? shadow_cascades_ + (focus ? 1u : 0u) : 1;
        i32 at = -1;
        const ShadowGrant grant = claimTiles(shadow_atlas_, caster.light, want,
                                             kShadowCascadeCells, at, ShadowClaim::AllowFewer);
        if (at >= 0) plan[i] = {static_cast<u32>(at), grant.granted};
        shadow_plan_.grants.push_back(grant);
    }
    for (const ShadowGrant& g : shadow_plan_.grants) {
        shadow_plan_.requestedTiles += g.requested;
        shadow_plan_.grantedTiles += g.granted;
        // The light cap two hundred lines up warns when it drops a light. This is the
        // same contention over the same frame and said nothing at all, which is how a
        // light that stopped casting became a question with no answer in the engine.
        // Keep the live report every frame, but only log a new denial. A stable
        // over-budget scene must not spend every frame formatting the same warning.
        if (g.denied() && !previous_shadow_plan_.hasSameDenial(g)) {
            ES_LOG_WARN("shadow atlas: light {} asked for {} tile(s) and got none ({})",
                        g.light.raw, g.requested, refusalName(g.refusal));
        }
    }

    const u32 atlasSize = shadow_atlas_.occupiedSize();
    glm::mat4 matrices[MAX_SHADOW_TILES];
    glm::vec4 tiles[MAX_SHADOW_TILES];
    bool anyTile = false;
    if (cloud_tile_ >= 0) {
        // Along the sun's rays, round the camera, snapped to the map's own texels so the shadows do not crawl as the camera moves.
        // The map stores the transmission through each layer along the sun ray. Receivers use their own height.
        const ShadowTile& tile = shadow_atlas_.tile(static_cast<u32>(cloud_tile_));
        const f32 texel = (cloudExtent * 2.0f) / static_cast<f32>(tile.size);
        const glm::dvec3 origin = renderOrigin();
        // The rays are the ones the map was drawn along until the sun has turned by what moves a shadow cast from four kilometres up
        // half a texel; the map's strips are drawn again with the sun they see before that (planCloudStrips).
        const f32 worldPerKm = cloud_extent_km_ > 0.0f ? cloudExtent / cloud_extent_km_ : 1000.0f * world_units_per_meter_;
        const f32 turn = 0.5f * texel / (4.0f * std::max(worldPerKm, 1e-6f));
        const bool sameMap = cloud_anchor_valid_ && cloud_anchor_extent_ == cloudExtent && cloud_anchor_side_ == tile.size;
        const glm::vec3 seen = perspective ? glm::vec3(eye) : (corners[0] + corners[7]) * 0.5f;
        // Match the viewpoint of the cloud shader, which can differ from the shared shadow view.
        const glm::vec4 camera = cameraFromViewProjection(view_projection_);
        const glm::vec4 midpoint = camera.w > 0.5f ? camera : glm::inverse(view_projection_)[3];
        const glm::vec3 cloudEye = glm::vec3(midpoint) / midpoint.w;
        cloud_frame_eye_ = cameraRelativeClouds ? cloudEye : glm::vec3(0.0f);
        const auto raysOf = [](const glm::vec3& aim) { return glm::lookAt(glm::vec3(0.0f), aim, shadowUp(-aim)); };
        const auto matrixOf = [&](const glm::vec3& centre, const glm::vec3& aim) {
            const glm::vec3 toLight = -aim;
            const glm::mat4 lightView = glm::lookAt(centre + toLight * cloudExtent, centre, shadowUp(toLight));
            glm::mat4 lightProj(1.0f);
            lightProj[0][0] = 1.0f / cloudExtent;
            lightProj[1][1] = 1.0f / cloudExtent;
            lightProj[2][2] = -0.5f / cloudExtent;
            lightProj[3][2] = 0.0f;
            return lightProj * lightView;
        };
        // How far the eye is from where the map stands, across its rays.
        const auto across = [&](const glm::dvec3& anchor, const glm::vec3& aim) {
            const glm::vec3 offset = glm::vec3(raysOf(aim) * glm::vec4(seen - glm::vec3(anchor - origin), 0.0f));
            return std::max(std::abs(offset.x), std::abs(offset.y));
        };
        const auto adopt = [&](const glm::dvec3& anchor, const glm::vec3& aim) {
            cloud_anchor_ = anchor;
            cloud_anchor_aim_ = aim;
            cloud_anchor_extent_ = cloudExtent;
            cloud_anchor_side_ = tile.size;
            cloud_anchor_valid_ = true;
            ++cloud_recentres_;
        };
        // Where it stands, until the eye is an eighth of its reach away across the rays: the map still covers seven eighths of its
        // reach on the far side, and a camera that walks redraws it every two kilometres of a default sky, not every sixty metres.
        // A map that has to move is drawn into the stage a strip a frame while
        // the one in the atlas still covers the camera's visible square.
        cloud_swap_ = false;
        const bool keepAim = sameMap && glm::dot(cloud_anchor_aim_, cloud_sun_aim_) >= std::cos(turn);
        const f32 away = sameMap ? across(cloud_anchor_, cloud_anchor_aim_) : 0.0f;
        // A staged map assembled under different local horizons could have visible seams on a sphere.
        const bool serves = !cameraRelativeClouds && sameMap && cloud_held_.valid && away <= cloudReach * kCloudMapMaxLag;
        cloud_eye_y_ = cloudEye.y;
        bool discardStage = cloud_next_.active && (!serves || glm::dot(cloud_next_.aim, cloud_sun_aim_) < std::cos(turn));
        if (!discardStage && cloud_next_.active && cloud_next_.staged > 0) {
            CloudShadowHeld current;
            CloudStripHeld now;
            const auto* begin = cloud_next_.strips;
            discardStage = !cloudInputs(current, now) || current.params != cloud_next_.params
                || current.generation != cloud_next_.generation
                || std::any_of(begin, begin + cloud_next_.staged, [&](const CloudStripHeld& strip) {
                    return cloudStripMovement(strip, now, tile.size) > 1.0f;
                });
        }
        if (discardStage) cloud_next_.active = false;
        if (cloud_next_.active && cloud_next_.staged >= kCloudStrips) {
            adopt(cloud_next_.anchor, cloud_next_.aim);
            cloud_next_.active = false;
            cloud_swap_ = true;
        } else if (!cloud_next_.active && !(keepAim && away <= cloudReach * 0.125f)) {
            const glm::vec3 aim = keepAim ? cloud_anchor_aim_ : cloud_sun_aim_;
            const glm::mat3 lightRotation(raysOf(aim));
            const glm::dvec3 anchor = origin + glm::dvec3(snapDirectionalShadowCentre(seen, lightRotation, origin, texel));
            // A cancelled stage cannot stand in for the current map. Draw the
            // new anchor at once if the camera still needs it.
            if (serves && !discardStage) {
                cloud_next_ = {};
                cloud_next_.active = true;
                cloud_next_.anchor = anchor;
                cloud_next_.aim = aim;
            } else {
                adopt(anchor, aim);
            }
        }
        ES_PROFILE_COUNTER("render.shadow.cloudRecentres", cloud_recentres_);
        ES_PROFILE_COUNTER("render.shadow.cloudStaging", cloud_next_.active ? cloud_next_.staged + 1u : 0u);
        // Both from the render origin of this frame: a rebased origin moves them together.
        cloud_matrix_ = matrixOf(glm::vec3(cloud_anchor_ - origin), cloud_anchor_aim_);
        cloudCoverageCenter = glm::vec2(cloud_matrix_ * glm::vec4(seen, 1.0f));
        if (cloud_next_.active) cloud_next_.matrix = matrixOf(glm::vec3(cloud_next_.anchor - origin), cloud_next_.aim);
        glm::mat4& lookup = matrices[cloud_tile_];
        lookup = cloud_matrix_;
        if (cloudLayerHeights.y > cloudLayerHeights.x) {
            glm::vec3 up(0.0f, 1.0f, 0.0f);
            if (cameraRelativeClouds) {
                const glm::vec3 radial((origin - cloudPlanetCentre) + glm::dvec3(cloudEye));
                if (glm::dot(radial, radial) > 0.0f) up = glm::normalize(radial);
            }
            // The stock atlas reads XY in light space, Z as local altitude in
            // kilometres, and the fourth row as the two layer bounds.
            // The separate draw matrix still reconstructs the sun ray.
            const glm::vec3 kmUp = up / std::max(worldPerKm, 1e-3f);
            for (u32 j = 0; j < 3; ++j) lookup[j].z = kmUp[j];
            lookup[3].z = cloudAltitudeKm - glm::dot(kmUp, cloudEye);
            for (u32 j = 0; j < 4; ++j) lookup[j].w = cloudLayerHeights[j];
        }
        tiles[cloud_tile_] = shadow_atlas_.unitRect(static_cast<u32>(cloud_tile_), atlasSize);
        context_.lights().setLightCloudTile(static_cast<u32>(cloud_sun_slot_), static_cast<u32>(cloud_tile_));
        anyTile = true;
    }

    for (usize ci = 0; ci < shadow_casters_.size(); ++ci) {
        const ShadowCaster& caster = shadow_casters_[ci];
        const TilePlan mine = plan[ci];
        if (mine.count == 0) continue;
        u32 plannedTiles = 0;
        // The first tile of a perspective sun with cascades is the hair's, when there is hair; the cascades follow it.
        const bool hasFocus = haveHair && caster.shape == ShadowShape::Box && caster.extent <= 0.0f && mine.count > 1;
        const u32 cascadeCount = mine.count - (hasFocus ? 1u : 0u);

        for (u32 c = 0; c < mine.count; ++c) {
            const u32 tileIndex = mine.first + c;
            const ShadowTile& tile = shadow_atlas_.tile(tileIndex);
            glm::mat4 projection(1.0f);

            if (caster.shape != ShadowShape::Box) {
                // A receiver resolves in exactly one face, and whatever stands between
                // it and the light is inside that same face: a face's frustum IS the
                // cone from the light through everything the face covers.
                const bool cube = caster.shape == ShadowShape::Cube;
                projection = coneShadow(caster.pos, cube ? cubeFace(c) : caster.dir,
                                        cube ? 90.0f : caster.outerAngle, caster.range);
            } else {
                // The shader lights a surface from normalize(-aim), so rays travel the
                // other way; the rotation alone snaps a centre to the map's own grid.
                const glm::vec3 toLight = glm::normalize(-caster.dir);
                const glm::vec3 up = shadowUp(toLight);
                glm::vec3 centre(0.0f);
                f32 radius = 1.0f;
                if (!perspective || caster.extent > 0.0f) {
                    // What the map covers: the 3D geometry, unless the light asked for a
                    // fixed reach. A radius, so coverage does not change as the light turns.
                    const CameraView view = computeCameraView(shadowViewProjection());
                    const f32 fitted = haveBounds
                        ? 0.5f * glm::length(boundsMax - boundsMin)
                        : 0.5f * glm::length(glm::vec2(view.right - view.left,
                                                       view.top - view.bottom));
                    radius = caster.extent > 0.0f ? caster.extent : std::max(fitted, 1.0f);
                    centre = caster.extent > 0.0f && haveCasters ? (castersMin + castersMax) * 0.5f
                             : haveBounds ? (boundsMin + boundsMax) * 0.5f
                                          : glm::vec3(view.center.x, view.center.y, 0.0f);
                } else if (hasFocus && c == 0) {
                    // The hair, as a sphere a little wider than its box so the face under it is inside, its radius stepped by quarter octaves
                    // so the texel does not change every frame, and the centre snapped to the map's grid so the edges do not crawl.
                    centre = (hairMin + hairMax) * 0.5f;
                    const f32 wanted = std::max(0.5f * glm::length(hairMax - hairMin) * 1.25f, 0.02f);
                    radius = std::exp2(std::ceil(std::log2(wanted) * 4.0f) / 4.0f);
                } else {
                    // This slice of the view, as a sphere: a box would grow and shrink as
                    // the light turns, and the texel density with it.
                    const u32 slot = hasFocus ? c - 1 : c;
                    const f32 t0 = splitFraction(slot, cascadeCount, nearDist, farDist, caster.split);
                    const f32 t1 = splitFraction(slot + 1, cascadeCount, nearDist, farDist, caster.split);
                    glm::vec3 slice[8];
                    for (u32 i = 0; i < 4; ++i) {
                        const glm::vec3 ray = corners[i + 4] - corners[i];
                        slice[i] = corners[i] + ray * t0;
                        slice[i + 4] = corners[i] + ray * t1;
                    }
                    for (const glm::vec3& p : slice) centre += p;
                    centre *= 0.125f;
                    for (const glm::vec3& p : slice) {
                        radius = std::max(radius, glm::length(p - centre));
                    }
                }
                if (perspective && caster.extent <= 0.0f) {
                    const glm::mat3 lightRotation(glm::lookAt(glm::vec3(0.0f), -toLight, up));
                    const f32 texel = (radius * 2.0f) / static_cast<f32>(tile.size);
                    centre = snapDirectionalShadowCentre(centre, lightRotation, renderOrigin(), texel);
                }

                // ★ How far back the near plane goes. A cascade covers a slice of the VIEW,
                // but what shadows it can stand anywhere between the slice and the light —
                // clip at the slice and the caster is not drawn, and nothing says why.
                // Only casters are asked: a receiver out toward the light has nothing of this
                // slice to shade, and every unit of reach is depth precision the map spends.
                f32 castDistance = radius * 2.0f;
                if (haveCasters) {
                    for (u32 i = 0; i < 8; ++i) {
                        const glm::vec3 corner((i & 1) ? castersMax.x : castersMin.x,
                                               (i & 2) ? castersMax.y : castersMin.y,
                                               (i & 4) ? castersMax.z : castersMin.z);
                        castDistance = std::max(castDistance, glm::dot(corner - centre, toLight));
                    }
                }
                const glm::mat4 lightView = glm::lookAt(centre + toLight * castDistance,
                                                        centre, up);
                // Written out rather than built from math::ortho: this maps the occluders it
                // draws onto exactly [0,1], so it needs no conversion for either device —
                // which is what lets the depths it writes be compared against the receiver's.
                glm::mat4 lightProj(1.0f);
                const f32 range = castDistance + radius * 2.0f;
                lightProj[0][0] = 1.0f / radius;
                lightProj[1][1] = 1.0f / radius;
                lightProj[2][2] = -1.0f / range;
                lightProj[3][2] = 0.0f;
                projection = lightProj * lightView;
            }

            matrices[tileIndex] = projection;
            // Where the tile sits, and nothing else. What a comparison against it has
            // to forgive is not a property of the tile but of the fragment asking, and
            // is derived there out of this matrix and the size of the square.
            tiles[tileIndex] = shadow_atlas_.unitRect(tileIndex, atlasSize);
            tiles[tileIndex].w = packShadowBias(caster.bias, caster.slopeFloor);

            // A face whose frustum misses the whole of the geometry gathers nothing, and
            // asking each mesh in turn is the only way to find that out otherwise. The
            // box every mesh is inside answers it once, for the price of one test.
            Frustum tileFrustum;
            tileFrustum.extractFromMatrix(projection);
            if (haveBounds && !tileFrustum.intersectsAABB((boundsMin + boundsMax) * 0.5f,
                                                          (boundsMax - boundsMin) * 0.5f)) {
                continue;
            }

            ShadowView view{projection, tile.x, tile.y, tile.size};
            // A sun's rays are parallel, so what a caster shades is a segment along them, down to the lowest thing that can receive it. That is
            // worth drawing only where the camera sees some of it. Not with a planar reflection in the frame (it looks through a frustum
            // of its own, and receives from the same atlas), nor without bounds to say where the rays end.
            if (caster.shape == ShadowShape::Box && haveBounds && planar_captures_.empty() && glm::length(caster.dir) > 1e-6f) {
                view.sun = true;
                view.ray = glm::normalize(caster.dir);
                view.floorY = boundsMin.y;
                view.reachCap = glm::length(boundsMax - boundsMin);
            }
            shadow_views_.push_back(view);
            ++plannedTiles;
        }

        // A caster whose every tile was rejected has no map to read. Published anyway,
        // its range would cost each of the fragments it lights a fetch that can only
        // answer "nothing here".
        if (plannedTiles == 0) {
            plan[ci].count = 0;
        } else {
            anyTile = true;
        }
    }

    ES_PROFILE_COUNTER("render.shadow.collects", static_cast<u32>(shadow_views_.size()));
    // Asked for BESIDE handed out: the two being equal is the only reading under
    // which "16 tiles" says the frame got what it wanted.
    ES_PROFILE_COUNTER("render.shadow.requested", shadow_plan_.requestedTiles);
    ES_PROFILE_COUNTER("render.shadow.denied", shadow_plan_.deniedCasters());
    ES_PROFILE_COUNTER("render.shadow.reduced", shadow_plan_.reducedCasters());
    if (!anyTile) return;

    // The texture must exist before scene collection puts it in receiver sort keys.
    // Owned and kept, not pooled: what was drawn into it last frame is what lets this frame skip drawing it.
    if (!shadow_target_ || shadow_target_->getWidth() != atlasSize) {
        FramebufferSpec spec;
        spec.width = atlasSize;
        spec.height = atlasSize;
        spec.depthStencil = true;
        spec.linearFilter = false;
        spec.colorFormat = GfxPixelFormat::RGBA8;
        shadow_target_ = Framebuffer::create(device_, spec);
        shadow_drawn_valid_ = false;
        shadow_tiles_known_ = false;
    }
    if (!shadow_target_) {
        shadow_views_.clear();
        return;
    }
    shadow_resource_ = graph_.importTarget(shadow_target_->handle(), atlasSize, atlasSize, /*output=*/false,
                                           shadow_target_->getColorAttachment());
    if (shadow_resource_ == rg::kNoResource) {
        shadow_views_.clear();
        return;
    }

    shadow_texture_id_ = static_cast<u32>(graph_.textureOf(shadow_resource_));
    ES_PROFILE_COUNTER("render.shadow.atlasSize", atlasSize);
    context_.lights().setShadowTiles(
        matrices, tiles, shadow_atlas_.tileCount(),
        glm::vec4(1.0f, 1.0f / static_cast<f32>(atlasSize), 0.0f, 0.0f));
    if (cloud_tile_ >= 0) {
        context_.lights().setCloudShadowCoverage(static_cast<u32>(cloud_tile_), cloudCoverageCenter, cloudReach / cloudExtent);
    }
    // Which of them each light reads. Without it a fragment would test against
    // every map in the atlas, including ones rendered from where it cannot see.
    for (usize i = 0; i < shadow_casters_.size(); ++i) {
        if (plan[i].count == 0) continue;
        const auto& caster = shadow_casters_[i];
        const bool cascaded = perspective && caster.shape == ShadowShape::Box && caster.extent <= 0.0f;
        context_.lights().setLightShadowTiles(caster.slot, plan[i].first, plan[i].count, cascaded);
    }
}

void RenderFrame::declareShadowPass(ecs::Registry& registry) {
    if (shadow_resource_ == rg::kNoResource) {
        // A frame that plans no map gives the atlas back, as the pool it came from gave back what no frame asked for.
        shadow_target_.reset();
        shadow_drawn_valid_ = false;
        shadow_held_valid_ = false;
        shadow_lists_valid_ = false;
        return;
    }

    u64 inputs = 0, heldInputs = 0;
    bool heldVouched = false;
    const bool vouched = shadowInputs(registry, inputs, heldInputs, heldVouched);
    auto textureChange = ShadowTextureChange::None;
    for (const auto& [handle, previous] : shadow_texture_revisions_) {
        const u64 revision = device_.trackedTextureRevision(TextureHandle{handle});
        if (revision == previous) continue;
        // Updated pixels keep the draw's binding. A handle that can no longer be tracked needs to be resolved again.
        if (revision == 0) {
            textureChange = ShadowTextureChange::Binding;
            break;
        }
        textureChange = ShadowTextureChange::Contents;
    }
    const bool inputsMatch = vouched && shadow_drawn_valid_ && shadow_drawn_inputs_valid_ && inputs == shadow_drawn_inputs_
        && textureChange == ShadowTextureChange::None;
    const bool skipped = inputsMatch && !registry.changeAuditEnabled();
    if (skipped) {
        shadow_reused_ = true;
    } else {
        u64 key = 0;
        const bool trusted = collectShadowViews(registry, inputs, vouched, heldInputs, heldVouched, textureChange, key);
        shadow_reused_ = trusted && shadow_drawn_valid_ && key == shadow_drawn_key_;
        if (inputsMatch && !shadow_reused_) {
            ++shadow_inputs_stale_;
            if (!warned_shadow_inputs_) {
                warned_shadow_inputs_ = true;
                ES_LOG_WARN("change audit: the shadow collect's inputs were those of the frame that drew the atlas, but it drew"
                            " something else - it reads something its inputs do not say");
            }
        }
        if (shadow_reused_) {
            // The atlas stands, and now also for these inputs.
            shadow_drawn_inputs_ = inputs;
            shadow_drawn_inputs_valid_ = vouched;
        } else {
            shadow_pending_key_ = key;
            shadow_pending_trusted_ = trusted;
            shadow_pending_inputs_ = inputs;
            shadow_pending_inputs_valid_ = vouched;
        }
    }
    ES_PROFILE_COUNTER("render.shadow.collectSkipped", skipped ? 1u : 0u);
    // Why a frame could not skip it: 1 a caster could not vouch, 2 the atlas cannot be trusted to stand (a compute-written record, a
    // material that moves its vertices), 4 the caster inputs moved, 8 a sampled texture changed.
    ES_PROFILE_COUNTER("render.shadow.collectWhy", skipped ? 0u : (!vouched ? 1u : 0u) | (!shadow_drawn_valid_ ? 2u : 0u)
                                                    | (vouched && shadow_drawn_inputs_valid_ && inputs != shadow_drawn_inputs_ ? 4u : 0u)
                                                    | (textureChange != ShadowTextureChange::None ? 8u : 0u));
    ES_PROFILE_COUNTER("render.shadow.inputsStale", shadow_inputs_stale_);
    ES_PROFILE_COUNTER("render.shadow.reused", shadow_reused_ ? 1u : 0u);
    if (shadow_reused_) {
        // What this frame drew (nothing) and, apart from it, what the atlas it reads holds: the maps and draws of the frame that drew it.
        ES_PROFILE_COUNTER("render.shadow.tiles", 0u);
        ES_PROFILE_COUNTER("render.shadow.draws", 0u);
        ES_PROFILE_COUNTER("render.shadow.heldTiles", shadow_held_tiles_);
        ES_PROFILE_COUNTER("render.shadow.heldDraws", shadow_held_draws_);
        ES_PROFILE_COUNTER("render.shadow.castersCulled", shadow_casters_culled_);
    } else {
        // Recorded by the pass when it runs, not here: a pass the graph culls drew nothing, and its key would vouch for an atlas
        // that never held what it says.
        shadow_drawn_valid_ = false;
    }

    shadow_frame_tiles_ = shadow_frame_draws_ = 0;
    shadow_tile_passes_left_ = 0;
    // The atlas already holds what this would draw: no pass, and every reader samples last frame's squares, which are this frame's.
    // Otherwise, square by square: under the layout the squares were drawn in, one whose key is what it holds stands, and only
    // the others are drawn, each in a pass that clears its own square. When every square changed, or the layout did, one pass
    // clears the atlas and draws them all.
    u32 kept = 0;
    // A cloud map in the atlas some of which still stands is kept through a frame that redraws every square: each square then clears
    // only itself.
    const bool cloudStands = cloud_tile_ >= 0 && (cloud_swap_ || planCloudStrips(false) != kAllCloudStrips);
    if (!shadow_reused_) {
        const usize viewCount = shadow_views_.size();
        shadow_view_redraw_.assign(viewCount, 1);
        const bool bySquare = shadow_tiles_known_ && shadow_tile_layout_ == shadow_layout_ && shadow_tile_keys_.size() == viewCount;
        if (bySquare) {
            for (usize vi = 0; vi < viewCount; ++vi) {
                if (shadow_tile_held_[vi] && shadow_tile_keys_[vi] == shadow_view_keys_[vi]) {
                    shadow_view_redraw_[vi] = 0;
                    ++kept;
                }
            }
        }
        // White is depth 1 unpacked: nothing here. A square the plan kept but whose collect comes back empty reads as no occluder
        // rather than as a black wall. The map is the packed depth in its colour; the depth buffer beside it only orders the casters
        // while they are drawn.
        const auto square = [](rg::PassDesc& pass) {
            pass.discardDepth = true;
            pass.clear = true;
            pass.clearDepth = true;
            pass.clearColor[0] = pass.clearColor[1] = pass.clearColor[2] = pass.clearColor[3] = 1.0f;
        };
        if (kept == 0 && !cloudStands) {
            // One pass for every map, because they share an attachment: a point light's six faces are six viewports inside it
            // rather than six passes the device has to transition the atlas between.
            rg::PassDesc shadow;
            shadow.name = "shadow-atlas";
            shadow.write = shadow_resource_;
            square(shadow);
            shadow.execute = [this](const rg::PassContext&) { executeShadowPass(); };
            graph_.addPass(std::move(shadow));
        } else if (kept == viewCount) {
            // Every square holds what it would draw (the atlas as a whole differed only in what its key mixes beside them).
            recordShadowTiles(false);
        } else {
            shadow_tile_passes_left_ = static_cast<u32>(viewCount - kept);
            for (usize vi = 0; vi < viewCount; ++vi) {
                if (!shadow_view_redraw_[vi]) continue;
                const ShadowView& view = shadow_views_[vi];
                rg::PassDesc tile;
                tile.name = "shadow-square";
                tile.write = shadow_resource_;
                square(tile);
                tile.clearViewportOnly = true;
                tile.viewportX = view.x;
                tile.viewportY = view.y;
                tile.viewportW = view.size;
                tile.viewportH = view.size;
                tile.execute = [this, vi](const rg::PassContext&) { executeShadowTile(vi); };
                graph_.addPass(std::move(tile));
            }
        }
    }
    // Squares a frame that drew did not have to draw, because they hold what they would; and since the renderer started, those
    // and the squares drawn on their own beside them (a gate reads a frame after the one that did it).
    ES_PROFILE_COUNTER("render.shadow.tilesKept", kept);
    if (shadow_tile_passes_left_ > 0) {
        shadow_squares_kept_total_ += kept;
        shadow_squares_drawn_total_ += shadow_tile_passes_left_;
    }
    ES_PROFILE_COUNTER("render.shadow.squaresKeptTotal", shadow_squares_kept_total_);
    ES_PROFILE_COUNTER("render.shadow.squaresDrawnTotal", shadow_squares_drawn_total_);
#ifdef ES_ENABLE_POSTPROCESS
    if (cloud_tile_ < 0 || !post_process_) {
        cloud_held_.valid = false;
        return;
    }
    // A pass that clears the whole atlas takes the cloud map with it; a frame that keeps the atlas, or redraws only some squares of it,
    // leaves the map as it was drawn.
    const u32 tileIndex = static_cast<u32>(cloud_tile_);
    const ShadowTile tile = shadow_atlas_.tile(tileIndex);
    const glm::vec4 rect = shadow_atlas_.unitRect(tileIndex, shadow_atlas_.occupiedSize());
    if (cloud_swap_) {
        // The staged map is the map from this frame: copied into the tile whole (whatever the atlas around it did) before the scene
        // reads it, through the matrix it was drawn with.
        CloudShadowHeld shape;
        CloudStripHeld unused;
        const bool haveInputs = cloudInputs(shape, unused);
        cloud_held_.valid = false;
        rg::PassDesc swap;
        swap.name = "cloud-swap";
        swap.write = shadow_resource_;
        swap.keep = true;
        swap.discardDepth = true;
        swap.execute = [this, tile, shape, haveInputs](const rg::PassContext&) {
            if (!cloud_stage_) return;
            device_.setViewport(tile.x, tile.y, tile.size, tile.size);
            device_.setScissor(tile.x, tile.y, tile.size, tile.size);
            device_.setScissorTest(true);
            device_.bindTexture(0, cloud_stage_->getColorAttachment());
            post_process_->grabScene(false);
            device_.setScissorTest(false);
            if (!haveInputs) return;
            cloud_held_ = shape;
            for (u32 i = 0; i < kCloudStrips; ++i) cloud_strips_[i] = cloud_next_.strips[i];
        };
        graph_.addPass(std::move(swap));
        ES_PROFILE_COUNTER("render.shadow.cloudStrips", 0u);
        return;
    }
    const bool atlasCleared = !shadow_reused_ && kept == 0 && !cloudStands;
    const u32 strips = planCloudStrips(atlasCleared);
    u32 drawn = 0;
    for (u32 i = 0; i < kCloudStrips; ++i) {
        if (strips & (1u << i)) ++drawn;
        else ++cloud_strips_[i].age;
    }
    cloud_draws_total_ += drawn;
    cloud_kept_total_ += kCloudStrips - drawn;
    ES_PROFILE_COUNTER("render.shadow.cloudStrips", drawn);
    ES_PROFILE_COUNTER("render.shadow.cloudDrawsTotal", cloud_draws_total_);
    ES_PROFILE_COUNTER("render.shadow.cloudKeptTotal", cloud_kept_total_);
    if (strips != 0) {
    const bool haveInputs = cloudInputs(cloud_pending_, cloud_strip_pending_);
    // Until the pass has run, a map drawn whole holds nothing to keep.
    if (strips == kAllCloudStrips || !haveInputs) cloud_held_.valid = false;
    // The sky draws what of the sun its clouds leave into the sun's tile, before the scene reads it: white above, that in the alpha.
    rg::PassDesc cloud;
    cloud.name = "cloud-shadow";
    cloud.write = shadow_resource_;
    cloud.keep = true;
    cloud.discardDepth = true;
    const glm::mat4 inverse = glm::inverse(cloud_matrix_);
    cloud.execute = [this, tile, rect, inverse, strips, haveInputs](const rg::PassContext& ctx) {
        // The cloud shader reads the scene camera before the scene draws, after the shadow views.
        context_.updateCameraConstants(view_projection_);
        // Keep atlas-wide UVs and fragment coordinates for both stock and custom skies: a strip is the tile's rows, cut by the scissor.
        device_.setScissorTest(true);
        if (strips == kAllCloudStrips) {
            device_.setScissor(tile.x, tile.y, tile.size, tile.size);
            post_process_->drawCloudShadow(inverse, rect, ctx);
        } else {
            const u32 rows = tile.size / kCloudStrips;
            for (u32 i = 0; i < kCloudStrips; ++i) {
                if (!(strips & (1u << i))) continue;
                const u32 height = i + 1 == kCloudStrips ? tile.size - rows * i : rows;
                device_.setScissor(tile.x, tile.y + rows * i, tile.size, height);
                post_process_->drawCloudShadow(inverse, rect, ctx);
            }
        }
        device_.setScissorTest(false);
        // Recorded by the pass when it runs: a pass that never ran drew nothing to keep.
        if (!haveInputs) return;
        if (strips == kAllCloudStrips) cloud_held_ = cloud_pending_;
        for (u32 i = 0; i < kCloudStrips; ++i) {
            if (strips & (1u << i)) cloud_strips_[i] = cloud_strip_pending_;
        }
    };
    graph_.addPass(std::move(cloud));
    }
    // A map that has to move is drawn into the stage a strip a frame, through its own matrix, while the one in the atlas is read.
    if (cloud_next_.active && cloud_next_.staged < kCloudStrips) {
        if (!cloud_stage_ || cloud_stage_->getWidth() != tile.size) {
            FramebufferSpec spec;
            spec.width = tile.size;
            spec.height = tile.size;
            spec.depthStencil = false;
            spec.linearFilter = false;
            spec.colorFormat = GfxPixelFormat::RGBA8;
            cloud_stage_ = Framebuffer::create(device_, spec);
        }
        CloudShadowHeld source;
        CloudStripHeld now;
        if (cloud_stage_ && cloudInputs(source, now)) {
            rg::PassDesc stage;
            stage.name = "cloud-stage";
            stage.write = graph_.importTarget(cloud_stage_->handle(), tile.size, tile.size, /*output=*/false, cloud_stage_->getColorAttachment());
            stage.keep = true;
            const u32 strip = cloud_next_.staged, side = tile.size;
            const glm::mat4 inverse = glm::inverse(cloud_next_.matrix);
            stage.execute = [this, strip, side, inverse, now, params = source.params,
                             generation = source.generation](const rg::PassContext& ctx) {
                context_.updateCameraConstants(view_projection_);
                const u32 rows = side / kCloudStrips;
                const u32 height = strip + 1 == kCloudStrips ? side - rows * strip : rows;
                device_.setScissor(0, rows * strip, side, height);
                device_.setScissorTest(true);
                post_process_->drawCloudShadow(inverse, glm::vec4(0.0f, 0.0f, 1.0f, 1.0f), ctx);
                device_.setScissorTest(false);
                // Recorded by the pass when it runs, and only for the map it was drawn for.
                if (!cloud_next_.active || cloud_next_.staged != strip) return;
                cloud_next_.params = params;
                cloud_next_.generation = generation;
                cloud_next_.strips[strip] = now;
                ++cloud_next_.staged;
            };
            graph_.addPass(std::move(stage));
        }
    }
#endif
}

bool RenderFrame::cloudInputs(CloudShadowHeld& shape, CloudStripHeld& strip) const {
#ifdef ES_ENABLE_POSTPROCESS
    PostProcessPipeline::CloudShadowInputs in;
    if (!post_process_ || cloud_tile_ < 0 || !post_process_->cloudShadowInputs(in)) return false;
    const u32 tileIndex = static_cast<u32>(cloud_tile_);
    shape = {};
    shape.valid = true;
    const ShadowTile tile = shadow_atlas_.tile(tileIndex);
    shape.tileX = tile.x;
    shape.tileY = tile.y;
    shape.tileSide = tile.size;
    shape.generation = device_.deviceGeneration();
    shape.target = shadow_target_ ? static_cast<u32>(shadow_target_->handle()) : 0u;
    shape.targetWidth = shadow_target_ ? shadow_target_->getWidth() : 0u;
    shape.matrix = cloud_matrix_;
    shape.origin = renderOrigin();
    shape.frameEye = cloud_frame_eye_;
    shape.params = in.params;
    strip = {};
    strip.valid = true;
    strip.sun = cloud_sun_aim_;
    strip.eyeY = cloud_eye_y_;
    strip.drift = in.drift;
    strip.drift2 = in.drift2;
    strip.evolve = in.evolve;
    strip.weather = in.weather;
    return true;
#else
    (void)shape;
    (void)strip;
    return false;
#endif
}

f32 RenderFrame::cloudStripMovement(const CloudStripHeld& strip, const CloudStripHeld& now, u32 tileSide) const {
    const f32 side = static_cast<f32>(std::max(tileSide, 1u));
    const f32 slackKm = std::max(cloud_extent_km_ / side, 1e-6f);
    const f32 slackWorld = std::max(cloud_extent_world_ / side, 1e-6f);
    const f32 turn = slackKm / 4.0f;
    const glm::vec2 drift = glm::abs(strip.drift - now.drift);
    // A layer below the sky's coverage cutoff casts no shadow as its wind moves.
    const bool upperCasts = std::max(strip.weather.z, now.weather.z) > 0.01f;
    const glm::vec2 drift2 = upperCasts ? glm::abs(strip.drift2 - now.drift2) : glm::vec2(0.0f);
    const f32 angle = std::acos(std::clamp(glm::dot(strip.sun, now.sun), -1.0f, 1.0f));
    const glm::vec3 weather = glm::abs(strip.weather - now.weather) / 0.01f;
    return std::max({drift.x / slackKm, drift.y / slackKm, drift2.x / slackKm, drift2.y / slackKm,
                     std::abs(strip.evolve - now.evolve) / slackKm, angle / turn,
                     std::abs(strip.eyeY - now.eyeY) / slackWorld, weather.x, weather.y, weather.z});
}

u32 RenderFrame::planCloudStrips(bool atlasCleared) const {
    CloudShadowHeld shape;
    CloudStripHeld now;
    if (!cloudInputs(shape, now)) return kAllCloudStrips;
    const CloudShadowHeld& held = cloud_held_;
    if (atlasCleared || !held.valid || held.tileX != shape.tileX || held.tileY != shape.tileY || held.tileSide != shape.tileSide
        || held.generation != shape.generation || held.target != shape.target || held.targetWidth != shape.targetWidth
        || held.matrix != shape.matrix || held.origin != shape.origin || held.frameEye != shape.frameEye
        || held.params != shape.params) {
        return kAllCloudStrips;
    }
    // How far each strip's inputs moved, as a share of what half a texel allows (the shadow of a cloud is soft, and a strip is drawn
    // again before it gets there): drift and evolution in kilometres of the cloud
    // layer, the eye's height in world units, the sun by the angle that moves a shadow cast from four kilometres up by as much; and its
    // age, so a map nothing moves is still drawn again now and then, a strip at a time.
    constexpr f32 kMaxAge = 60.0f;
    const u32 side = shape.tileSide;
    u32 over = 0, worstAt = 0;
    f32 worst = 0.0f;
    for (u32 i = 0; i < kCloudStrips; ++i) {
        const CloudStripHeld& s = cloud_strips_[i];
        if (!s.valid) {
            over |= 1u << i;
            continue;
        }
        const f32 moved = std::max(cloudStripMovement(s, now, side), static_cast<f32>(s.age) / kMaxAge);
        if (moved > 1.0f) over |= 1u << i;
        else if (moved > worst) { worst = moved; worstAt = i; }
    }
    if (over != 0) return over;
    // Before any strip has to be drawn, the one that moved most is, one a frame: the strips come due at different times after.
    return worst > 0.75f ? 1u << worstAt : 0u;
}

u32 RenderFrame::queueMaterialBake(u32 material, u32 shader, u32 target, u32 x, u32 y, u32 w, u32 h,
                                   const glm::vec4& a, const glm::vec4& b) {
    const u32 ticket = next_material_bake_++;
    if (next_material_bake_ == 0) next_material_bake_ = 1;
#ifdef ES_ENABLE_POSTPROCESS
    material_bakes_.push_back({ticket, material, shader, target, x, y, w, h, a, b});
    material_bake_states_[ticket] = 0;
#else
    material_bake_states_[ticket] = -1;
#endif
    return ticket;
}

void RenderFrame::cancelMaterialBakesFor(u32 target) {
    if (!target) return;
#ifdef ES_ENABLE_POSTPROCESS
    if (water_sun_.target == target) water_sun_ = {};
    for (auto& capture : receiver_captures_) {
        if (capture && capture->bakeTarget == target) capture.reset();
    }
#endif
    material_bakes_.erase(std::remove_if(material_bakes_.begin(), material_bakes_.end(), [this, target](const MaterialBake& bake) {
        if (target != bake.target && target != bake.receiver) return false;
        material_bake_states_.erase(bake.ticket);
        return true;
    }), material_bakes_.end());
}

bool RenderFrame::projectMaterialBake(u32 ticket, u32 material, u32 target, u32 instances) {
    if (material_bakes_.empty() || !material || !target || !instances || instances > 4194304) return false;
    auto& bake = material_bakes_.back();
    if (bake.ticket != ticket || bake.target == target || bake.projection) return false;
    bake.projection = material;
    bake.receiver = target;
    bake.instances = instances;
    return true;
}

i32 RenderFrame::materialBakeState(u32 ticket) {
    auto it = material_bake_states_.find(ticket);
    if (it == material_bake_states_.end()) return -1;
    const i32 state = it->second;
    if (state != 0) material_bake_states_.erase(it);
    return state;
}

void RenderFrame::declareMaterialBakes(ecs::Registry& registry) {
#ifdef ES_ENABLE_POSTPROCESS
    // Once a frame, by the first view that collects: the passes write textures of their own, not any view's picture.
    if (material_bakes_.empty() || material_bakes_frame_ == planar_frame_ || !post_process_) return;
    material_bakes_frame_ = planar_frame_;
    std::vector<MaterialBake> waiting;
    u32 scratch = 0;
    usize captureIndex = 0;
    for (const MaterialBake& bake : material_bakes_) {
        RenderTarget* target = target_manager_.get(bake.target);
        Shader* shader = resource_manager_.getShader(resource::ShaderHandle(bake.shader));
        RenderTarget* receiver = bake.projection ? target_manager_.get(bake.receiver) : nullptr;
        const auto projectionShader = bake.projection ? context_.materials().shaderOf(bake.projection) : resource::ShaderHandle{};
        Shader* projector = projectionShader.isValid() ? resource_manager_.getShader(projectionShader) : nullptr;
        if (!target || !shader || bake.w == 0 || bake.h == 0 || (bake.projection && (!receiver || !projector))) {
            material_bake_states_[bake.ticket] = -1;
            continue;
        }
        const glm::vec4 sun = receiver ? context_.lights().primarySun() : glm::vec4(0.0f);
        const auto* layout = projector ? context_.materials().layoutFor(projectionShader) : nullptr;
        const bool caustics = layout && layout->findTexture("u_bakeReceiverDepth");
        const bool clearCaustics = caustics && !(sun.y > 0.0f);
        // The optical surface still locates the underwater lens. An empty receiver only needs a clear.
        if (!device_.programReady(shader->handle()) || (projector && !clearCaustics && !device_.programReady(projector->handle()))) {
            waiting.push_back(bake);
            continue;
        }
        ReceiverMaps maps;
        WaterSunField field;
        if (caustics && !clearCaustics) {
            f64 heightOrigin = 0.0;
            glm::dvec2 lowerCorner(bake.a);
            f32 strength = 1.0f, contrast = 1.24f;
            const auto& materials = context_.materials();
            if (const auto* record = materials.find(bake.projection)) {
                for (usize p = 0; p < layout->params.size(); ++p) {
                    const auto& name = layout->params[p].name;
                    if (name == "u_causticStrength") strength = materials.paramValue(*record, *layout, static_cast<i32>(p));
                    else if (name == "u_farContrast") contrast = materials.paramValue(*record, *layout, static_cast<i32>(p));
                    else if (name == "u_waterHeightOrigin") heightOrigin = materials.paramValue(*record, *layout, static_cast<i32>(p));
                    else if (name == "u_causticRectLow") {
                        const auto slot = static_cast<i32>(p);
                        lowerCorner += glm::dvec2(materials.paramValue(*record, *layout, slot, 0),
                                                  materials.paramValue(*record, *layout, slot, 1));
                    }
                }
            }
            maps = declareCausticReceivers(registry, bake, sun, lowerCorner, heightOrigin, captureIndex++);
            const glm::vec3 ray = -glm::refract(-glm::vec3(sun), glm::vec3(0,1,0), 1.0f / 1.333f);
            const f32 top = std::max(bake.b.x + bake.b.y - bake.b.z, 0.0f) + 0.01f * bake.b.w;
            field.texture = receiver->getColorTexture();
            field.target = bake.receiver;
            field.sunDirection = glm::vec3(sun);
            field.rect = {lowerCorner.x, lowerCorner.y, bake.a.z, bake.a.z / bake.w};
            field.level = heightOrigin + bake.b.z;
            field.depth = {0.0f, top, top + bake.b.w, bake.b.w / 15.0f};
            // w: how strongly the receivers past the measured window take the procedural pattern: the material's caustic strength
            // times the contrast the water module matched to the baked field's for these waves (u_farContrast).
            field.sun = {ray.x / ray.y, ray.z / ray.y, 0, strength * contrast};
        }
        rg::PassDesc pass;
        pass.name = "material-bake";
        pass.keep = true;
        pass.write = graph_.importTarget(target->getFramebuffer(), target->getWidth(), target->getHeight(), /*output=*/false,
                                         target->getColorTexture());
        pass.viewportX = bake.x;
        pass.viewportY = bake.y;
        pass.viewportW = bake.w;
        pass.viewportH = bake.h;
        const u32 slot = scratch++;
        pass.execute = [this, bake, slot](const rg::PassContext&) {
            const std::vector<std::pair<std::string, glm::vec4>> overrides{{"u_bakeA", bake.a}, {"u_bakeB", bake.b}};
            const bool drawn = post_process_ && post_process_->drawMaterialThrough(bake.material, bake.shader, overrides, slot);
            material_bake_states_[bake.ticket] = drawn ? 1 : -1;
            if (drawn) ++material_bakes_drawn_;
        };
        const auto source = pass.write;
        graph_.addPass(std::move(pass));
        if (receiver) {
            rg::PassDesc projection;
            projection.name = "material-forward-projection";
            projection.keep = true;
            projection.dependencies = {source};
            if (maps.fixed != rg::kNoResource) projection.dependencies.push_back(maps.fixed);
            if (maps.moving != rg::kNoResource) projection.dependencies.push_back(maps.moving);
            projection.write = graph_.importTarget(receiver->getFramebuffer(), receiver->getWidth(), receiver->getHeight(),
                                                   false, receiver->getColorTexture());
            projected_bake_resources_.push_back(projection.write);
            projection.clear = true;
            projection.clearColor[3] = 0.0f;
            if (clearCaustics) {
                projection.execute = [this, target = bake.receiver](const rg::PassContext&) {
                    if (water_sun_.target == target) water_sun_ = {};
                };
            } else {
                const u32 projectionSlot = scratch++;
                projection.execute = [this, bake, projectionSlot, sun, maps, field](const rg::PassContext&) {
                    if (material_bake_states_[bake.ticket] > 0)
                        material_bake_states_[bake.ticket] = post_process_->drawProjectedMaterial(bake.projection, bake.instances, projectionSlot, sun,
                            maps.window, graph_.textureOf(maps.fixed), graph_.textureOf(maps.moving)) ? 1 : -1;
                    if (field.target || water_sun_.target == bake.receiver)
                        water_sun_ = material_bake_states_[bake.ticket] > 0 ? field : WaterSunField{};
                };
            }
            graph_.addPass(std::move(projection));
        }
    }
    material_bakes_ = std::move(waiting);
#else
    (void)registry;
#endif
}

void RenderFrame::ensureShadowFrameUbos(u32 count) {
    const u32 bytes = RenderContext::frameConstantsSize();
    while (shadow_frame_ubos_.size() < count) {
        const BufferHandle ubo = device_.createBuffer(
            {GfxBufferUsage::Uniform, bytes, /*dynamic=*/true}, GfxContent::transient(), nullptr);
        if (ubo == BufferHandle::Invalid) break;
        shadow_frame_ubos_.push_back(ubo);
    }
}

void RenderFrame::releaseShadowFrameUbos() {
    for (BufferHandle ubo : shadow_frame_ubos_) {
        if (ubo != BufferHandle::Invalid) device_.deleteBuffer(ubo);
    }
    shadow_frame_ubos_.clear();
}

bool RenderFrame::shadowInputs(ecs::Registry& registry, u64& key, u64& heldKey, bool& heldVouched) {
    u64 h = hash::kFnv64Offset;
    u64 held = hash::kFnv64Offset;
    const auto mix = [&h, &held](u64 v) { h = hash::combine(h, v); held = hash::combine(held, v); };
    const auto words = [&h, &held](const void* data, usize bytes) {
        h = hash::combineWords(h, data, bytes);
        held = hash::combineWords(held, data, bytes);
    };
    bool vouched = true;
    heldVouched = true;
    auto ctx = makeShadowContext();
    ctx.purpose = RenderPurpose::ShadowDepth;
    for (auto& plugin : plugins_) {
        if (!plugin->castsShadows()) continue;
        u64 part = 0, heldPart = 0;
        if (!plugin->castInputs(ctx, registry, part)) vouched = false;
        if (!plugin->castHeldInputs(heldPart)) heldVouched = false;
        h = hash::combine(h, part);
        held = hash::combine(held, heldPart);
    }
    mix(device_.deviceGeneration());
    mix(device_.geometryWrites());
    mix(static_cast<u64>(shadow_target_ ? static_cast<u32>(shadow_target_->handle()) : 0u));
    mix(shadow_views_.size());
    for (const ShadowView& view : shadow_views_) {
        words(&view.view_projection, sizeof(glm::mat4));
        mix((static_cast<u64>(view.x) << 32) | view.y);
        mix(view.size);
        mix(view.sun ? 1u : 0u);
        words(&view.ray, sizeof(view.ray));
        words(&view.floorY, sizeof(view.floorY));
        words(&view.reachCap, sizeof(view.reachCap));
    }
    words(&shadowViewProjection(), sizeof(glm::mat4));
    mix(shadow_receiver_cull_ ? 1u : 0u);
    mix(view_id_);
    key = h;
    heldKey = held;
    heldVouched = heldVouched && vouched;
    return vouched;
}

void RenderFrame::collectShadowLists(ecs::Registry& registry, CasterSplit split, TransientBufferPool& pool,
                                     std::vector<DrawList>& lists, u32& culled) {
    const usize viewCount = shadow_views_.size();
    pool.beginFrame();
    if (lists.size() < viewCount) lists.resize(viewCount);
    culled = 0;
    for (usize vi = 0; vi < viewCount; ++vi) {
        const ShadowView& view = shadow_views_[vi];
        DrawList& list = lists[vi];
        list.clear();
        Frustum viewFrustum;
        viewFrustum.extractFromMatrix(view.view_projection);
        auto ctx = makeShadowContext();
        ctx.view_projection = view.view_projection;
        ctx.purpose = RenderPurpose::ShadowDepth;
        RenderCollectContext collectCtx{registry, viewFrustum, clip_state_, pool,
                                        list, ctx,
                                        computeCameraView(view.view_projection)};
        if (view.sun && shadow_receiver_cull_) {
            collectCtx.shadowReceivers = &shadowFrustum();
            collectCtx.shadowRay = view.ray;
            collectCtx.shadowFloor = view.floorY;
            collectCtx.shadowReachCap = view.reachCap;
        }
        collectCtx.screen_ui = screen_domain_;
        collectCtx.ui_tree_layers = ui_tree_layers_;
        collectCtx.lod = {view_id_, &lod_worlds_.collect(registry), nullptr, true};
        collectCtx.casters = split;
        for (auto& plugin : plugins_) {
            if (plugin->castsShadows()) plugin->collect(collectCtx);
        }
        culled += collectCtx.shadowCulled;
        list.finalize(pool);
    }
}

u32 RenderFrame::shadowViewDraws(usize vi) const {
    u32 draws = 0;
    if (vi < shadow_view_lists_.size() && shadow_view_lists_[vi].commandCount() > 0) draws += shadow_view_lists_[vi].mergedDrawCallCount();
    if (vi < shadow_mover_lists_.size() && shadow_mover_lists_[vi].commandCount() > 0) draws += shadow_mover_lists_[vi].mergedDrawCallCount();
    return draws;
}

bool RenderFrame::collectShadowViews(ecs::Registry& registry, u64 inputs, bool vouched, u64 heldInputs, bool heldVouched,
                                     ShadowTextureChange textureChange, u64& key) {
    const usize viewCount = shadow_views_.size();
    ensureShadowFrameUbos(static_cast<u32>(viewCount));
    u64 h = hash::kFnv64Offset;
    const auto mix = [&h](u64 v) { h = hash::combine(h, v); };
    mix(device_.deviceGeneration());
    mix(device_.geometryWrites());
    mix(static_cast<u64>(shadow_target_ ? static_cast<u32>(shadow_target_->handle()) : 0u));
    const u64 base = h;
    mix(viewCount);
    for (const ShadowView& view : shadow_views_) {
        mix((static_cast<u64>(view.x) << 32) | view.y);
        mix(view.size);
    }
    mix(static_cast<u64>(static_cast<i64>(cloud_tile_)));
    mix(shadow_target_ ? shadow_target_->getWidth() : 0u);
    shadow_layout_ = h;
    const bool audit = registry.changeAuditEnabled();
    const bool sized = shadow_view_lists_.size() >= viewCount && shadow_mover_lists_.size() >= viewCount
                    && shadow_held_hash_.size() == viewCount;
    const bool sameBindings = textureChange != ShadowTextureChange::Binding;
    const bool listsStand = !audit && vouched && sized && shadow_lists_valid_ && inputs == shadow_lists_inputs_ && sameBindings;
    if (listsStand) {
        ++shadow_lists_kept_;
        ES_PROFILE_COUNTER("render.shadow.collectMode", 1u);
        if (textureChange == ShadowTextureChange::None) {
            key = shadow_lists_key_;
            return shadow_lists_trusted_;
        }
        // Keep the records and buffers. The atlas keys below still hash the current texture revisions.
    }
    const bool heldStands = heldVouched && sized && shadow_held_valid_ && heldInputs == shadow_held_inputs_ && sameBindings;
    if (!listsStand && heldStands && !audit) {
        ES_PROFILE_COUNTER("render.shadow.collectMode", 2u);
    } else if (!listsStand) {
        const std::vector<u64> wasHashes = heldStands ? shadow_held_hash_ : std::vector<u64>{};
        collectShadowLists(registry, heldVouched ? CasterSplit::Held : CasterSplit::All, shadow_pool_, shadow_view_lists_,
                           shadow_held_culled_);
        shadow_held_uploaded_ = false;
        ++shadow_held_builds_;
        ES_PROFILE_COUNTER("render.shadow.collectMode", heldVouched ? 3u : 4u);
        bool poolTrusted = true;
        for (u32 layout = 0; layout < LAYOUT_COUNT; ++layout) {
            if (shadow_pool_.indicesUsed(static_cast<LayoutId>(layout)) > 0) poolTrusted = false;
        }
        shadow_held_hash_.assign(viewCount, 0);
        shadow_held_trusted_.assign(viewCount, 0);
        for (usize vi = 0; vi < viewCount; ++vi) {
            bool viewTrusted = poolTrusted;
            shadow_held_hash_[vi] = shadow_view_lists_[vi].contentHashOfRecords(hash::kFnv64Offset, shadow_pool_, viewTrusted);
            shadow_held_trusted_[vi] = viewTrusted ? 1 : 0;
        }
        if (heldStands && wasHashes != shadow_held_hash_) {
            ++shadow_held_stale_;
            if (!warned_shadow_held_) {
                warned_shadow_held_ = true;
                ES_LOG_WARN("change audit: the shadow casters held from an earlier frame are not what they collect now - something"
                            " they are derived from changed without moving their inputs");
            }
        }
        shadow_held_inputs_ = heldInputs;
        shadow_held_valid_ = heldVouched;
    }
    if (!listsStand) {
        u32 moverCulled = 0;
        if (shadow_mover_lists_.size() < viewCount) shadow_mover_lists_.resize(viewCount);
        if (shadow_held_valid_) {
            collectShadowLists(registry, CasterSplit::Movers, shadow_mover_pool_, shadow_mover_lists_, moverCulled);
            ++shadow_mover_collects_;
        } else {
            shadow_mover_pool_.beginFrame();
            for (usize vi = 0; vi < viewCount; ++vi) shadow_mover_lists_[vi].clear();
        }
        shadow_pool_uploaded_ = false;
        shadow_casters_culled_ = shadow_held_culled_ + moverCulled;
    }
    ES_PROFILE_COUNTER("render.shadow.heldBuilds", shadow_held_builds_);
    ES_PROFILE_COUNTER("render.shadow.heldStale", shadow_held_stale_);

    bool moverPoolTrusted = true;
    for (u32 layout = 0; layout < LAYOUT_COUNT; ++layout) {
        if (shadow_mover_pool_.indicesUsed(static_cast<LayoutId>(layout)) > 0) moverPoolTrusted = false;
    }
    bool trusted = true;
    shadow_texture_revisions_.clear();
    shadow_view_keys_.assign(viewCount, 0);
    shadow_view_trusted_.assign(viewCount, 0);
    const MaterialStore& materials = context_.materials();
    for (usize vi = 0; vi < viewCount; ++vi) {
        u64 v = base;
        const auto vmix = [&v](u64 x) { v = hash::combine(v, x); };
        const auto vwords = [&v](const void* data, usize bytes) { v = hash::combineWords(v, data, bytes); };
        const ShadowView& view = shadow_views_[vi];
        vwords(&view.view_projection, sizeof(glm::mat4));
        vmix((static_cast<u64>(view.x) << 32) | view.y);
        vmix(view.size);
        vmix(shadow_held_hash_[vi]);
        bool viewTrusted = shadow_held_trusted_[vi] != 0 && moverPoolTrusted;
        const auto trackTexture = [&](TextureHandle texture) {
            const auto [revision, inserted] = shadow_texture_revisions_.try_emplace(static_cast<u32>(texture), 0);
            if (inserted) revision->second = device_.trackedTextureRevision(texture);
            viewTrusted &= revision->second != 0;
            vmix(revision->second);
        };
        const DrawList& movers = shadow_mover_lists_[vi];
        v = movers.contentHashOfRecords(v, shadow_mover_pool_, viewTrusted);
        for (const DrawList* list : {static_cast<const DrawList*>(&shadow_view_lists_[vi]), &movers}) {
            for (u32 c = 0; c < list->commandCount(); ++c) {
                const DrawCommand& cmd = list->command(c);
                if (cmd.material_id == 0) continue;
                if (materials.hasVertexHook(cmd.material_id)) { viewTrusted = false; continue; }
                if (const MaterialRecord* m = materials.find(cmd.material_id)) {
                    vwords(m->uboBytes.data(), m->uboBytes.size());
                    const bool cutout = materials.castsCutoutShadow(cmd.material_id);
                    if (cutout && cmd.texture_count) trackTexture(TextureHandle{cmd.texture_ids[0]});
                    const auto* layout = cutout ? materials.layoutFor(m->shaderRef) : nullptr;
                    for (const auto& binding : m->textures) {
                        vmix(binding.texture.id());
                        if (layout && static_cast<i32>(binding.unit) == layout->shadowCoverageUnit) {
                            if (const auto* texture = resource_manager_.getTexture(binding.texture)) {
                                trackTexture(texture->handle());
                            }
                        }
                    }
                }
            }
        }
        shadow_view_keys_[vi] = v;
        shadow_view_trusted_[vi] = viewTrusted ? 1 : 0;
        trusted = trusted && viewTrusted;
        mix(v);
    }
    key = h;
    shadow_lists_inputs_ = inputs;
    shadow_lists_valid_ = vouched && !audit;
    shadow_lists_key_ = key;
    shadow_lists_trusted_ = trusted;
    return trusted;
}

void RenderFrame::drawShadowView(usize vi) {
    const ShadowView& view = shadow_views_[vi];
    DrawList& held = shadow_view_lists_[vi];
    DrawList* movers = vi < shadow_mover_lists_.size() ? &shadow_mover_lists_[vi] : nullptr;
    const bool anyHeld = held.commandCount() > 0;
    const bool anyMovers = movers && movers->commandCount() > 0;
    if (!anyHeld && !anyMovers) return;
    if (anyHeld && !shadow_held_uploaded_) {
        shadow_pool_.upload();
        shadow_held_uploaded_ = true;
    }
    if (anyMovers && !shadow_pool_uploaded_) {
        shadow_mover_pool_.upload();
        shadow_pool_uploaded_ = true;
    }
    device_.setViewport(view.x, view.y, view.size, view.size);
    context_.useFrameConstants(shadow_frame_ubos_[vi], view.view_projection,
                               cameraFromViewProjection(shadowViewProjection()));
    context_.lights().uploadAndBind();
    if (anyHeld) {
        held.execute(device_, shadow_pool_, context_.materials(), context_.getWhiteTextureId(), nullptr, context_.perDrawBlocks());
    }
    if (anyMovers) {
        movers->execute(device_, shadow_mover_pool_, context_.materials(), context_.getWhiteTextureId(), nullptr,
                        context_.perDrawBlocks());
    }
    ++shadow_frame_tiles_;
    shadow_frame_draws_ += shadowViewDraws(vi);
}

void RenderFrame::recordShadowTiles(bool all) {
    const usize viewCount = shadow_views_.size();
    if (all || !shadow_tiles_known_ || shadow_tile_keys_.size() != viewCount) {
        shadow_tile_keys_.assign(viewCount, 0);
        shadow_tile_held_.assign(viewCount, 0);
        shadow_tile_draws_.assign(viewCount, 0);
    }
    bool allDrawn = true;
    for (usize vi = 0; vi < viewCount; ++vi) {
        if (!all && !shadow_view_redraw_[vi]) continue;
        // A caster waiting for its depth shader still owes this tile a draw on a later frame.
        const bool complete = shadow_view_lists_[vi].skippedForProgram() == 0 && shadow_mover_lists_[vi].skippedForProgram() == 0;
        allDrawn = allDrawn && complete;
        shadow_tile_keys_[vi] = shadow_view_keys_[vi];
        shadow_tile_held_[vi] = shadow_view_trusted_[vi] && complete;
        shadow_tile_draws_[vi] = shadowViewDraws(vi);
    }
    shadow_tile_layout_ = shadow_layout_;
    shadow_tiles_known_ = true;
    // The atlas as a whole now holds this frame: the key (and the inputs) a frame with nothing changed compares with.
    shadow_drawn_key_ = shadow_pending_key_;
    shadow_drawn_valid_ = shadow_pending_trusted_ && allDrawn;
    shadow_drawn_inputs_ = shadow_pending_inputs_;
    shadow_drawn_inputs_valid_ = shadow_pending_inputs_valid_;
    u32 heldTiles = 0, heldDraws = 0;
    for (usize vi = 0; vi < viewCount; ++vi) {
        heldTiles += shadow_tile_draws_[vi] > 0 ? 1u : 0u;
        heldDraws += shadow_tile_draws_[vi];
    }
    shadow_held_tiles_ = heldTiles;
    shadow_held_draws_ = heldDraws;
    ES_PROFILE_COUNTER("render.shadow.tiles", shadow_frame_tiles_);
    ES_PROFILE_COUNTER("render.shadow.draws", shadow_frame_draws_);
    ES_PROFILE_COUNTER("render.shadow.heldTiles", shadow_held_tiles_);
    ES_PROFILE_COUNTER("render.shadow.heldDraws", shadow_held_draws_);
    ES_PROFILE_COUNTER("render.shadow.castersCulled", shadow_casters_culled_);
    ES_PROFILE_COUNTER("render.shadow.cullViews", [&] { u32 n = 0; for (const ShadowView& v : shadow_views_) n += v.sun ? 1u : 0u; return n; }());
}

void RenderFrame::executeShadowTile(usize vi) {
    drawShadowView(vi);
    // The last square of the frame: the others stood, so the atlas now holds this frame whole.
    if (shadow_tile_passes_left_ > 0 && --shadow_tile_passes_left_ == 0) recordShadowTiles(false);
    device_.invalidatePipelineCache();
}

void RenderFrame::executeShadowPass() {
    // What the pass cost, for a profiler and the gates that pin it: the maps it actually rendered and the draws they took. Neither
    // shows in a pixel, and a face that stopped being skipped would look exactly like one that never was.
    for (usize vi = 0; vi < shadow_views_.size(); ++vi) drawShadowView(vi);
    recordShadowTiles(true);
    // The scene draws next, through pipelines nothing here matches.
    device_.invalidatePipelineCache();
}

/**
 * The background an environment is, as a quad covering the screen. Not a plugin
 * and not an entity: a sky belongs to no transform and is culled by nothing. Its
 * corners are unprojected screen corners, so a fragment's direction is the one
 * from the eye through it — which viewDirection() already answers.
 */
void RenderFrame::collectSky(RenderCollectContext& ctx) {
    if (!draw_sky_) return;
    // The panorama where the environment carries one; the atlas' mip 0 is a
    // reflection's resolution, too coarse to look at, and only the fallback.
    const bool panorama = sky_texture_id_ != 0;
    if (!panorama && environment_texture_id_ == 0) return;
    u32& program = sky_programs_[panorama ? 1 : 0];
    bool& compiled = sky_compiled_[panorama ? 1 : 0];
    if (!compiled) {
        compiled = true;
        auto parsed = resource::ShaderParser::parse(ShaderEmbeds::SKY);
        const auto target = resource_manager_.preferredShaderTarget();
        std::vector<std::string> features{"ES_ENV_MAP"};
        if (panorama) features.push_back("ES_SKY_PANORAMA");
        resource::ShaderHandle handle = resource_manager_.createShaderWithBindings(
            resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "",
                                                  features, target),
            resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "",
                                                  features, target),
            {}, resource_manager_.preferredShaderLanguage(), resource_manager_.deferLinks());
        if (auto* shader = resource_manager_.getShader(handle)) {
            program = shader->getProgramId();
            // After it links: at once, or (where shaders are not waited for) when it first draws.
            if (panorama && shader->language() == GfxShaderLanguage::GLSL_ES300) shader->whenLinked([](Shader& s) {
                s.bind();
                s.setUniform("u_texture", 0);
                s.unbind();
            });
        }
    }
    if (program == 0) return;
    // Still compiling in the background: the sky is drawn from the frame its program is ready, as any draw is.
    if (device_.skipPendingPrograms() && !device_.programReady(ShaderHandle{program})) return;

    // The rays through the screen's corners, at a depth inside both backends'
    // ranges: a quad at clip z = 1 rounds past the far plane at some view angles and
    // is clipped whole. The depth does not change which rays are drawn.
    const glm::mat4 invVP = glm::inverse(ctx.frame_context.view_projection);
    glm::vec3 corners[4];
    const glm::vec2 ndc[4] = {{-1.0f, -1.0f}, {1.0f, -1.0f}, {1.0f, 1.0f}, {-1.0f, 1.0f}};
    for (u32 i = 0; i < 4; ++i) {
        const glm::vec4 p = invVP * glm::vec4(ndc[i], 0.5f, 1.0f);
        corners[i] = glm::vec3(p) / p.w;
    }

    BatchDrawKey key{};
    key.stage = RenderStage::Background;
    key.layer = std::numeric_limits<i32>::min();
    key.shaderId = program;
    key.blend = BlendMode::None;
    key.layoutId = LayoutId::Sky;
    // Slot 0 is the panorama, or a white fill the atlas variant never samples: the
    // atlas rides the unit the shaders pin it to either way.
    key.textureId = panorama ? sky_texture_id_ : ctx.frame_context.white_texture_id;
    key.envTextureId = environment_texture_id_;
    key.type = RenderType::Mesh;
    // Neither tested nor written: the sky is behind everything by being first, and
    // depth of its own would fight the geometry that draws over it.
    key.depthTest = false;
    key.depthWrite = false;
    appendIndexedDraw(ctx.buffer_pool, ctx.draw_list, ctx.clip_state, corners, 4,
                      BATCH_QUAD_INDICES, 6, key);
#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) post_process_->setBackgroundSky(true);
#endif
}

bool RenderFrame::visibleToCamera(i32 layer, const glm::vec3& center,
                                  const glm::vec3& halfExtents) const {
    if (!draw_list_.layerVisible(DrawList::layerBit(layer))) return false;
    return frustum_.intersectsAABB(center, halfExtents);
}

RenderPrewarmResult RenderFrame::prewarmPrograms(ecs::Registry& registry,
                                                 const Entity* entities, u32 count) {
    auto ctx = makeContext();
    // What the SCENE renders, read from the plan the last frame built rather than
    // assumed: a world with no shadow caster needs no depth variant, and readying
    // one would be six milliseconds spent on a program nothing asks for.
    const bool shadowPasses = !shadow_casters_.empty();
    RenderPrewarmResult out;
    for (auto& plugin : plugins_) {
        out += plugin->prewarm(ctx, registry, entities, count, shadowPasses);
    }
    return out;
}

RenderPrewarmResult RenderFrame::prewarmDocument(const MeshDocumentRecord* rows, u32 count) {
    auto ctx = makeContext();
    const bool shadowPasses = !shadow_casters_.empty();
    RenderPrewarmResult out;
    for (auto& plugin : plugins_) out += plugin->prewarmDocument(ctx, rows, count, shadowPasses);
    return out;
}

void RenderFrame::declareSkinCache(ecs::Registry& registry) {
    if (!skin_cache_ || !skin_cache_->active() || skin_cache_frame_ == planar_frame_) return;
    skin_cache_frame_ = planar_frame_;
    auto ctx = makeContext();
    for (auto& plugin : plugins_) plugin->scheduleSkins(ctx, registry, *skin_cache_);
    ES_PROFILE_COUNTER("render.skinCache.meshes", skin_cache_->entryCount());
    ES_PROFILE_COUNTER("render.skinCache.refused", skin_cache_->refusedThisFrame());
    if (!skin_cache_->hasWork()) return;
    // A compute pass, kept, its own token target: what it writes are vertex buffers the graph does not track, and the passes
    // after it in the frame read them.
    rg::TargetDesc token;
    token.width = 1;
    token.height = 1;
    token.format = GfxPixelFormat::RGBA8;
    token.storage = true;
    token.linearFilter = false;
    rg::PassDesc pass;
    pass.name = "skin-cache";
    pass.compute = true;
    pass.keep = true;
    pass.write = graph_.createTarget(token);
    pass.execute = [this](const rg::PassContext&) { skin_cache_->run(); };
    graph_.addPass(std::move(pass));
}

void RenderFrame::collectAll(ecs::Registry& registry, bool sceneGBuffer, bool replay) {
    ES_PROFILE_SCOPE("render.collect");
    // A replay draws the list the previous camera collected; what it needs again is what depends on its own view.
    replay = replay && replaying_;
#ifdef ES_ENABLE_PARTICLES
    if (gpu_particles_) gpu_particles_->collect(registry.entitySetId());
#endif
    // Split because "collect is expensive" names no mechanism: planning shadows,
    // gathering lights and walking one render type's population are different
    // work that a single total cannot be told apart by.
    if (!replay) {
        { ES_PROFILE_SCOPE("render.collect.clip"); buildClipState(); }
        { ES_PROFILE_SCOPE("render.collect.sorting"); buildSortingGroups(registry); buildTreeSequence(registry); }
        // After the groups, because a mask's reach is stated in the order a group may own.
        { ES_PROFILE_SCOPE("render.collect.spriteMasks"); buildSpriteMasks(registry); }
    }
    { ES_PROFILE_SCOPE("render.collect.lights"); collectLights(registry); }
    // Beside the lights and for the same reason: this answers what reaches a point
    // that no light can be asked about, and the mesh collect below reads both.
    { ES_PROFILE_SCOPE("render.collect.probes"); collectProbes(registry); }
    // After the lights: what a bake says a surface MIRRORS replaces what the
    // ambient light's own environment would have answered.
    { ES_PROFILE_SCOPE("render.collect.reflections"); collectReflections(registry); }
    // A view that shows one part of the light keeps only that part, for this camera alone.
    {
        const ShadingMode viewMode = view_shading_.get(view_id_);
        if (viewMode == ShadingMode::DirectLighting) context_.lights().isolate(true);
        else if (viewMode == ShadingMode::IndirectLighting) context_.lights().isolate(false);
    }
    // Before the plugins and after nothing: it reads the scene and this camera's
    // projection, both of which are already settled when the collect opens.
    { ES_PROFILE_SCOPE("render.collect.occluders"); collectOccluders(registry); }
    // Decided here, drawn by the graph. Nothing in this function may touch the
    // device: the frame reaches the host as several calls with its own draws
    // between them, and a pass opened here would swallow them.
    // Before the shadows: every pass of the frame draws the skins one dispatch posed.
    { ES_PROFILE_SCOPE("render.collect.skinCache"); declareSkinCache(registry); }
    { ES_PROFILE_SCOPE("render.collect.shadowPlan"); buildShadowPlan(registry); }
    { ES_PROFILE_SCOPE("render.collect.shadowDeclare"); declareShadowPass(registry); }
    declareMaterialBakes(registry);
    { ES_PROFILE_SCOPE("render.collect.shadow2dDeclare"); declareShadow2DPass(); }
    { ES_PROFILE_SCOPE("render.collect.shape2dDeclare"); declareShape2DPass(); }
    { ES_PROFILE_SCOPE("render.collect.radiance2dDeclare"); declareRadiance2DPasses(); }
    { ES_PROFILE_SCOPE("render.collect.planar"); declarePlanarReflection(registry); }
    { ES_PROFILE_SCOPE("render.collect.probeCapture"); declareProbeCapture(registry); }

    auto ctx = makeContext();
    // Collected for the view every eye shares, so the list is each eye's: what one eye alone sees is not culled by the other.
    if (collect_view_set_) {
        ctx.view_projection = collect_view_projection_;
        const glm::vec4 eye = cameraFromViewProjection(collect_view_projection_);
        ctx.has_view_eye = eye.w > 0.5f;
        if (ctx.has_view_eye) ctx.view_eye = glm::vec3(eye);
    }
#ifdef ES_ENABLE_POSTPROCESS
    // Asked at the collect, because it decides which program each material draw is compiled as; the
    // scene pass that executes them is the one the answer is about.
    ctx.gbuffer = sceneGBuffer && post_process_ && post_process_->sceneHasGBuffer();
    // A temporal effect that follows moving surfaces: the scene collect remembers where each mesh stands,
    // and the motion collect below compares.
    const bool followMotion = sceneGBuffer && post_process_ && post_process_->isEngaged()
                           && post_process_->velocityWanted();
    ctx.track_motion = followMotion;
    ctx.motion_key = temporalKey();
    ctx.motion_frame = planar_frame_;
#else
    (void)sceneGBuffer;
#endif

    RenderCollectContext collectCtx{registry, collect_view_set_ ? collect_frustum_ : frustum_, clip_state_, pool_, draw_list_, ctx,
                                    computeCameraView(ctx.view_projection)};
    // What this collect must NOT draw. A camera's job is the world; the screen's
    // entities are laid out in pixels centred on the origin, and drawing them
    // through a view matrix puts a HUD wherever the view happens to be looking.
    collectCtx.screen_ui = screen_domain_;
    collectCtx.ui_tree_layers = ui_tree_layers_;
    collectCtx.lod = {view_id_, &lod_worlds_.collect(registry), &lod_counts_};
    collectCtx.shading = view_shading_.get(view_id_);
    collectCtx.weights = view_shading_.weights(view_id_);
    // Only the camera collect. The shadow collect above builds its own context and
    // leaves this null: what a player cannot see still casts, and a caster dropped
    // because the camera cannot see IT takes its shadow off the ground with it.
    collectCtx.occlusion = &occlusion_;
    if (!replay) {
        { ES_PROFILE_SCOPE("render.collect.sky"); collectSky(collectCtx); }
        for (auto& plugin : plugins_) {
            ES_PROFILE_SCOPE(plugin->collectScope());
            plugin->collect(collectCtx);
        }
        // After every plugin, so a label draws over what shares its layer.
        if (retainedTextCollected(registry)) {
            ES_PROFILE_SCOPE("render.collect.text");
            submitRetainedText(registry, false, glm::value_ptr(ctx.view_projection));
        }

        // The other half of what the frame cost: what it did NOT draw. Accumulated
        // like the per-type counts beside it, so a frame composited from several
        // cameras reports every cull each of them made.
        stats_.culled += collectCtx.culled;
        stats_.occluded += collectCtx.occluded;
        stats_.lightsSpared += collectCtx.lightsSpared;
    } else {
        // Drawn again, so counted again: what the frame drew is both eyes' draws.
        accumulateStats(draw_list_);
        tallyPass(draw_list_);
    }
    ES_PROFILE_COUNTER("render.collect.replayed", replay ? 1u : 0u);

    velocity_list_.clear();
    selection_list_.clear();
    cover_wanted_ = false;
#ifdef ES_ENABLE_POSTPROCESS
    if (followMotion) collectMotion(registry);
    // The editor's selection, for its outline: only a view that has one, on a device with float targets for the mask's depth.
    if (view_selection_.count(view_id_) && device_.supportsFloatTargets()) collectSelection(registry);
    if (sceneGBuffer && post_process_ && post_process_->isEngaged() && post_process_->coverWanted()) collectCover(registry);
#endif

    // OR-ed across the frame's cameras, applied at the next beginFrame and never
    // mid-frame: the capture is scratch each camera composites out of, and the
    // editor's grid draws into it between begin() and this collect.
    frame_collected_ = true;
    // A list collected for the shared view can be drawn again from another eye's.
    if (!replay) replay_ready_ = collect_view_set_;
    frame_depth_seen_ = frame_depth_seen_ || draw_list_.needsDepth();
    frame_scene_picture_seen_ = frame_scene_picture_seen_ || draw_list_.anyNeedsScenePicture(context_.materials());
}

void RenderFrame::collectSelection(ecs::Registry& registry) {
    ES_PROFILE_SCOPE("render.collect.selection");
#ifdef ES_ENABLE_POSTPROCESS
    selection_pool_.beginFrame();
    auto ctx = makeContext();
    // The motion program with no movement: "last frame" is this frame's camera, so it writes depth and coverage only.
    ctx.purpose = RenderPurpose::Motion;
    ctx.motion_key = temporalKey();
    ctx.motion_frame = planar_frame_;
    ctx.motion_prev_view_projection = ctx.view_projection;
    ctx.motion_prev_jitter = glm::vec2(0.0f);
    RenderCollectContext collectCtx{registry, frustum_, clip_state_, selection_pool_, selection_list_, ctx,
                                    computeCameraView(ctx.view_projection)};
    collectCtx.screen_ui = screen_domain_;
    collectCtx.ui_tree_layers = ui_tree_layers_;
    collectCtx.lod = {view_id_, &lod_worlds_.collect(registry), nullptr};
    collectCtx.selection = &view_selection_[view_id_];
    for (auto& plugin : plugins_) {
        if (plugin->drawsMotion()) plugin->collect(collectCtx);
    }
    selection_list_.finalize(selection_pool_);
#else
    (void)registry;
#endif
}

rg::ResourceId RenderFrame::declareSelectionMask() {
    if (selection_list_.commandCount() == 0 || scene_viewport_.w <= 0 || scene_viewport_.h <= 0) return rg::kNoResource;
    const u32 w = static_cast<u32>(scene_viewport_.w), h = static_cast<u32>(scene_viewport_.h);
    if (!selection_fbo_ || selection_fbo_->getWidth() != w || selection_fbo_->getHeight() != h) {
        FramebufferSpec spec;
        spec.width = w;
        spec.height = h;
        // Depth in a 32-bit float, compared with the scene's to tell the selection in sight from the selection behind something.
        spec.colorFormat = GfxPixelFormat::RGBA32F;
        spec.depthStencil = true;
        spec.linearFilter = false;
        selection_fbo_ = Framebuffer::create(device_, spec);
        if (!selection_fbo_) return rg::kNoResource;
    }
    const rg::ResourceId mask = graph_.importTarget(selection_fbo_->handle(), w, h, /*output=*/false,
                                                    selection_fbo_->getColorAttachment());
    rg::PassDesc pass;
    pass.name = "selection-mask";
    // The scene's depth is the mask's ground (see executeSelectionPass), so the scene is drawn first. Named, not read: a read
    // is bound at a unit as a colour, and the ground binds the depth itself.
    pass.dependencies = {scene_resource_};
    pass.write = mask;
    pass.clear = true;
    pass.clearDepth = true;
    // Alpha 0 is nothing selected there; g is the scene's distance from the eye, as far as a float goes where it has none to give.
    pass.clearColor[0] = pass.clearColor[2] = pass.clearColor[3] = 0.0f;
    pass.clearColor[1] = 1e30f;
    pass.execute = [this](const rg::PassContext&) { executeSelectionPass(); };
    graph_.addPass(std::move(pass));
    return mask;
}

void RenderFrame::executeSelectionPass() {
    if (selection_list_.commandCount() == 0) return;
    ES_PROFILE_SCOPE("render.selection");
#ifdef ES_ENABLE_POSTPROCESS
    // The scene's depth where nothing selected covers: the outline tells at each of its pixels whether the scene stands in
    // front of the selection there. Read here, into the mask, because the pass that draws the ring may be drawing on the
    // very target that holds that depth.
    if (post_process_) post_process_->drawSelectionGround(graph_.depthTextureOf(scene_resource_));
#endif
    selection_pool_.upload();
    context_.updateCameraConstants(view_projection_, glm::vec2(0.0f), glm::vec4(0.0f), {}, perspective_clip_planes_);
    // The program is still a Lit shader and still declares the light block (see executeMotionPass).
    context_.lights().uploadAndBind();
    selection_list_.execute(device_, selection_pool_, context_.materials(), context_.getWhiteTextureId(),
                            nullptr, context_.perDrawBlocks());
    device_.invalidatePipelineCache();
}

void RenderFrame::collectMotion(ecs::Registry& registry) {
    ES_PROFILE_SCOPE("render.collect.motion");
#ifdef ES_ENABLE_POSTPROCESS
    const auto view = post_process_->peekTemporalView(view_projection_, temporalKey());
    // The shift is only there when something resolves it; a chain that follows motion without a history draws still.
    const bool shifted = post_process_->temporalActive();
    velocity_jitter_ = shifted ? view.jitter : glm::vec2(0.0f);
    velocity_pool_.beginFrame();
    velocity_list_.clear();

    auto ctx = makeContext();
    ctx.purpose = RenderPurpose::Motion;
    ctx.track_motion = true;
    ctx.motion_key = temporalKey();
    ctx.motion_frame = planar_frame_;
    ctx.motion_prev_view_projection = view.previous;
    ctx.motion_prev_jitter = shifted ? view.previousJitter : glm::vec2(0.0f);
    RenderCollectContext collectCtx{registry, frustum_, clip_state_, velocity_pool_, velocity_list_, ctx,
                                    computeCameraView(ctx.view_projection)};
    collectCtx.screen_ui = screen_domain_;
    collectCtx.ui_tree_layers = ui_tree_layers_;
    // The level the scene settled on, not a new choice, and not counted a second time.
    collectCtx.lod = {view_id_, &lod_worlds_.collect(registry), nullptr};
    collectCtx.occlusion = &occlusion_;
    for (auto& plugin : plugins_) {
        if (plugin->drawsMotion()) plugin->collect(collectCtx);
    }
    velocity_list_.finalize(velocity_pool_);
#else
    (void)registry;
#endif
}

bool RenderFrame::coverInputs(ecs::Registry& registry, u64& key, u64& heldKey, bool& heldVouched) {
    u64 h = hash::kFnv64Offset;
    u64 held = hash::kFnv64Offset;
    const auto mix = [&h, &held](u64 v) { h = hash::combine(h, v); held = hash::combine(held, v); };
    bool vouched = true;
    heldVouched = true;
    auto ctx = makeContext();
    ctx.purpose = RenderPurpose::ShadowDepth;
    ctx.rainCover = true;
    for (auto& plugin : plugins_) {
        if (!plugin->castsShadows()) continue;
        u64 part = 0, heldPart = 0;
        if (!plugin->castInputs(ctx, registry, part)) vouched = false;
        if (!plugin->castHeldInputs(heldPart)) heldVouched = false;
        h = hash::combine(h, part);
        held = hash::combine(held, heldPart);
    }
    mix(device_.deviceGeneration());
    mix(device_.geometryWrites());
    h = hash::combineWords(h, &cover_view_projection_, sizeof(glm::mat4));
    held = hash::combineWords(held, &cover_view_projection_, sizeof(glm::mat4));
    mix(view_id_);
    key = h;
    heldKey = held;
    heldVouched = heldVouched && vouched;
    return vouched;
}

void RenderFrame::collectCover(ecs::Registry& registry) {
    ES_PROFILE_SCOPE("render.collect.cover");
#ifdef ES_ENABLE_POSTPROCESS
    cover_wanted_ = true;
    const f32 range = post_process_->coverRange();
    const glm::vec4 eye4 = cameraFromViewProjection(view_projection_);
    const glm::vec3 eye = eye4.w > 0.5f ? glm::vec3(eye4) : glm::vec3(0.0f);
    const f32 texel = (range * 2.0f) / 1024.0f;
    const glm::vec3 centre(std::floor(eye.x / texel) * texel, eye.y, std::floor(eye.z / texel) * texel);
    const f32 depth = range * 2.0f;
    const glm::mat4 view = glm::lookAt(centre + glm::vec3(0.0f, range, 0.0f), centre, glm::vec3(0.0f, 0.0f, -1.0f));
    glm::mat4 proj(1.0f);
    proj[0][0] = 1.0f / range;
    proj[1][1] = 1.0f / range;
    proj[2][2] = -1.0f / depth;
    proj[3][2] = 0.0f;
    cover_view_projection_ = proj * view;

    u64 inputs = 0, heldInputs = 0;
    bool heldVouched = false;
    const bool vouched = coverInputs(registry, inputs, heldInputs, heldVouched);
    const bool audit = registry.changeAuditEnabled();
    if (!audit && vouched && cover_lists_valid_ && inputs == cover_lists_inputs_) {
        ES_PROFILE_COUNTER("render.cover.collectMode", 1u);
        return;
    }

    Frustum frustum;
    frustum.extractFromMatrix(cover_view_projection_);
    const auto collectInto = [&](CasterSplit split, TransientBufferPool& pool, DrawList& list) {
        pool.beginFrame();
        list.clear();
        auto ctx = makeContext();
        ctx.view_projection = cover_view_projection_;
        ctx.purpose = RenderPurpose::ShadowDepth;
        ctx.rainCover = true;
        RenderCollectContext collectCtx{registry, frustum, clip_state_, pool, list, ctx,
                                        computeCameraView(cover_view_projection_)};
        collectCtx.screen_ui = screen_domain_;
        collectCtx.ui_tree_layers = ui_tree_layers_;
        collectCtx.casters = split;
        for (auto& plugin : plugins_) {
            if (plugin->castsShadows()) plugin->collect(collectCtx);
        }
        list.finalize(pool);
    };

    const bool heldStands = heldVouched && cover_held_valid_ && heldInputs == cover_held_inputs_;
    if (heldStands && !audit) {
        ES_PROFILE_COUNTER("render.cover.collectMode", 2u);
    } else {
        collectInto(heldVouched ? CasterSplit::Held : CasterSplit::All, cover_pool_, cover_list_);
        cover_held_uploaded_ = false;
        ++cover_builds_;
        ES_PROFILE_COUNTER("render.cover.collectMode", heldVouched ? 3u : 4u);
        bool trusted = true;
        for (u32 layout = 0; layout < LAYOUT_COUNT; ++layout) {
            if (cover_pool_.indicesUsed(static_cast<LayoutId>(layout)) > 0) trusted = false;
        }
        cover_held_hash_ = cover_list_.contentHashOfRecords(hash::kFnv64Offset, cover_pool_, trusted);
        cover_held_trusted_ = trusted;
        cover_held_inputs_ = heldInputs;
        cover_held_valid_ = heldVouched;
    }
    if (cover_held_valid_) {
        collectInto(CasterSplit::Movers, cover_mover_pool_, cover_mover_list_);
        ++cover_mover_collects_;
    } else {
        cover_mover_pool_.beginFrame();
        cover_mover_list_.clear();
    }
    cover_movers_uploaded_ = false;

    u64 h = hash::combine(hash::kFnv64Offset, device_.deviceGeneration());
    h = hash::combine(h, device_.geometryWrites());
    h = hash::combineWords(h, &cover_view_projection_, sizeof(glm::mat4));
    h = hash::combine(h, cover_held_hash_);
    bool trusted = cover_held_trusted_;
    for (u32 layout = 0; layout < LAYOUT_COUNT; ++layout) {
        if (cover_mover_pool_.indicesUsed(static_cast<LayoutId>(layout)) > 0) trusted = false;
    }
    h = cover_mover_list_.contentHashOfRecords(h, cover_mover_pool_, trusted);
    const MaterialStore& materials = context_.materials();
    for (const DrawList* list : {&cover_list_, &cover_mover_list_}) {
        for (u32 c = 0; c < list->commandCount(); ++c) {
            const DrawCommand& cmd = list->command(c);
            if (cmd.material_id == 0) continue;
            if (materials.hasVertexHook(cmd.material_id)) { trusted = false; continue; }
            if (const MaterialRecord* m = materials.find(cmd.material_id)) {
                h = hash::combineWords(h, m->uboBytes.data(), m->uboBytes.size());
                for (const auto& binding : m->textures) h = hash::combine(h, binding.texture.id());
            }
        }
    }
    cover_key_ = h;
    cover_trusted_ = trusted;
    cover_lists_inputs_ = inputs;
    cover_lists_valid_ = vouched && !audit;
#else
    (void)registry;
#endif
}

void RenderFrame::executeCoverPass() {
    if (coverCommandCount() == 0) return;
    ES_PROFILE_SCOPE("render.cover");
    if (cover_list_.commandCount() > 0 && !cover_held_uploaded_) {
        cover_pool_.upload();
        cover_held_uploaded_ = true;
    }
    if (cover_mover_list_.commandCount() > 0 && !cover_movers_uploaded_) {
        cover_mover_pool_.upload();
        cover_movers_uploaded_ = true;
    }
    if (cover_frame_ubo_ == BufferHandle::Invalid) {
        cover_frame_ubo_ = device_.createBuffer({GfxBufferUsage::Uniform, RenderContext::frameConstantsSize(), /*dynamic=*/true},
                                                GfxContent::transient(), nullptr);
    }
    if (cover_frame_ubo_ == BufferHandle::Invalid) return;
    device_.setViewport(0, 0, 1024, 1024);
    context_.useFrameConstants(cover_frame_ubo_, cover_view_projection_);
    context_.lights().uploadAndBind();
    if (cover_list_.commandCount() > 0) {
        cover_list_.execute(device_, cover_pool_, context_.materials(), context_.getWhiteTextureId(), nullptr,
                            context_.perDrawBlocks());
    }
    if (cover_mover_list_.commandCount() > 0) {
        cover_mover_list_.execute(device_, cover_mover_pool_, context_.materials(), context_.getWhiteTextureId(), nullptr,
                                  context_.perDrawBlocks());
    }
    ++cover_draws_total_;
    ES_PROFILE_COUNTER("render.cover.draws", cover_list_.mergedDrawCallCount() + cover_mover_list_.mergedDrawCallCount());
#ifdef ES_ENABLE_POSTPROCESS
    cover_drawn_key_ = cover_key_;
    cover_drawn_valid_ = cover_trusted_ && cover_list_.skippedForProgram() == 0 && cover_mover_list_.skippedForProgram() == 0;
    cover_drawn_target_ = post_process_ ? post_process_->coverTargetId() : 0;
#endif
    context_.updateCameraConstants(view_projection_, scene_jitter_, scene_raster_, {}, perspective_clip_planes_);
    device_.invalidatePipelineCache();
}

void RenderFrame::executeMotionPass() {
    if (velocity_list_.commandCount() == 0) return;
    ES_PROFILE_SCOPE("render.motion");
    velocity_pool_.upload();
    // Through the camera the scene was drawn with, jitter included: a surface's depth here has to be the
    // scene's, since that is what the reader compares it with.
    context_.updateCameraConstants(view_projection_, velocity_jitter_, glm::vec4(0.0f), {}, perspective_clip_planes_);
    // The program is still a Lit shader and still declares the light block (see executeShadowPass).
    context_.lights().uploadAndBind();
    velocity_list_.execute(device_, velocity_pool_, context_.materials(), context_.getWhiteTextureId(),
                           nullptr, context_.perDrawBlocks());
    ES_PROFILE_COUNTER("render.motion.draws", velocity_list_.mergedDrawCallCount());
    device_.invalidatePipelineCache();
}

glm::vec3 srgbToLinearCpu(const glm::vec3& c) {
    auto conv = [](f32 v) {
        return v <= 0.04045f ? v / 12.92f : std::pow((v + 0.055f) / 1.055f, 2.4f);
    };
    return {conv(c.r), conv(c.g), conv(c.b)};
}

void RenderFrame::setColorSpace(bool linear) {
    linear_color_ = linear;
    resource::ShaderParser::setLinearColorSpace(linear);
#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) post_process_->setLinearOutput(linear);
#endif
}

u32 RenderFrame::initBatchShader() {
    return batchProgram(BatchVariant::Plain);
}

namespace {

const std::vector<std::string>& batchVariantFeatures(BatchVariant variant) {
    static const std::vector<std::string> kPlain{};
    static const std::vector<std::string> kLit{"LIT"};
    static const std::vector<std::string> kAlphaClip{"ALPHA_CLIP"};
    static const std::vector<std::string> kPremultipliedColor{"PREMULTIPLIED_COLOR"};
    static const std::vector<std::string> kDisplayOutput{"DISPLAY_OUTPUT"};
    switch (variant) {
        case BatchVariant::Plain: return kPlain;
        case BatchVariant::Lit: return kLit;
        case BatchVariant::AlphaClip: return kAlphaClip;
        case BatchVariant::PremultipliedColor: return kPremultipliedColor;
        case BatchVariant::DisplayOutput: return kDisplayOutput;
        case BatchVariant::Count: break;
    }
    return kPlain;
}

}  // namespace

const resource::ShaderHandle& RenderFrame::batchVariantHandle(const std::vector<std::string>& features) {
    const std::string key = resource::ShaderParser::variantKey(features);
    auto it = batch_variants_.find(key);
    if (it == batch_variants_.end()) {
        it = batch_variants_.emplace(key, compileBatchVariant(features)).first;
    }
    return it->second;
}

u32 RenderFrame::batchProgram(BatchVariant variant) {
    const resource::ShaderHandle*& handle = batch_variant_handles_[static_cast<usize>(variant)];
    if (!handle) handle = &batchVariantHandle(batchVariantFeatures(variant));
    Shader* shader = resource_manager_.getShader(*handle);
    return shader ? shader->getProgramId() : 0;
}

u32 RenderFrame::batchProgram(const std::vector<std::string>& features) {
    Shader* shader = resource_manager_.getShader(batchVariantHandle(features));
    return shader ? shader->getProgramId() : 0;
}

bool RenderFrame::batchProgramFeatures(u32 program, std::vector<std::string>& features) const {
    for (const auto& [key, handle] : batch_variants_) {
        const Shader* shader = resource_manager_.getShader(handle);
        if (!shader || shader->getProgramId() != program) continue;
        for (size_t from = 0; from < key.size();) {
            const size_t bar = key.find('|', from);
            const size_t to = bar == std::string::npos ? key.size() : bar;
            features.push_back(key.substr(from, to - from));
            from = to + 1;
        }
        return true;
    }
    return false;
}

u32 RenderFrame::displayProgram(u32 program) {
    static const std::string kDisplay = "DISPLAY_OUTPUT";
    std::vector<std::string> features;
    if (!batchProgramFeatures(program, features) || std::ranges::find(features, kDisplay) != features.end()) return program;
    features.push_back(kDisplay);
    return batchProgram(features);
}

u32 RenderFrame::logarithmicBatchProgram(u32 program) {
    if (const auto it = logarithmic_batch_programs_.find(program); it != logarithmic_batch_programs_.end()) return it->second;
    std::vector<std::string> features;
    u32 variant = program;
    if (program != 0 && batchProgramFeatures(program, features)) {
        features.emplace_back("ES_LOG_SCENE_DEPTH");
        variant = batchProgram(features);
    }
    logarithmic_batch_programs_.emplace(program, variant);
    return variant;
}

u32 RenderFrame::premultipliedOutputProgram(u32 program) {
    static const std::string kOut = "PREMULTIPLY_OUTPUT", kPremultiplied = "PREMULTIPLIED_COLOR";
    if (auto it = premultiplied_programs_.find(program); it != premultiplied_programs_.end()) return it->second;
    std::vector<std::string> features;
    const bool found = batchProgramFeatures(program, features);
    // Not a batch variant (a material's own program, a plugin's), or one premultiplied already (a premultiplied-alpha source such
    // as a Spine page): drawn as it is.
    const auto has = [&](const std::string& f) { return std::find(features.begin(), features.end(), f) != features.end(); };
    u32 out = program;
    if (found && !has(kOut) && !has(kPremultiplied)) {
        features.push_back(kOut);
        out = batchProgram(features);
        if (out == 0) out = program;
    }
    premultiplied_programs_.emplace(program, out);
    return out;
}

resource::ShaderHandle RenderFrame::compileBatchVariant(const std::vector<std::string>& features) {
    // The batch shader is authored as a single .esshader with its WGSL twin,
    // embedded for the web build. Parse it and assemble the two stages for the
    // preferred target (single source of truth), injecting the requested
    // feature permutation — GLSL as #defines, WGSL through the assembly-time
    // preprocessor.
    const auto target = resource_manager_.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::BATCH);
    // LIT is a Lit-domain variant: the domain drives the lighting injection,
    // same path as Lit material shaders.
    if (std::find(features.begin(), features.end(), "LIT") != features.end()) {
        parsed.domain = "Lit";
    }
    resource::ShaderHandle handle = resource_manager_.createShaderWithBindings(
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", features, target),
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", features, target),
        {{0, "a_position"}, {1, "a_color"}, {2, "a_texCoord"}},
        resource_manager_.preferredShaderLanguage(), resource_manager_.deferLinks());

    Shader* shader = resource_manager_.getShader(handle);
    if (shader && shader->isValid()) {
        // After it links: at once, or (where shaders are not waited for) when a draw first needs it.
        // Sampler seeding is a GLSL concept; on WGSL the textures ride the bind group.
        if (shader->language() == GfxShaderLanguage::GLSL_ES300) shader->whenLinked([](Shader& s) {
            s.bind();
            // Bind the 8 multi-texture samplers to units 0..7 (per-program, set once).
            for (i32 i = 0; i < 8; ++i) {
                const std::string name = "u_textures[" + std::to_string(i) + "]";
                s.setUniform(name, i);
            }
            s.unbind();
        });
        return handle;
    }

    const std::string vk = resource::ShaderParser::variantKey(features);
    ES_LOG_ERROR("Failed to create batch shader variant '{}'", vk.empty() ? "default" : vk.c_str());
    return {};
}

}  // namespace esengine
