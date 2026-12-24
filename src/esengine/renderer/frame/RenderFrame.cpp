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
#include "../../math/Math.hpp"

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
    if (!placement_cull_) {
        placement_cull_ = makeUnique<PlacementCull>(device_, resident_records_);
        scene_placements_ = makeUnique<PlacementSchedule>(*placement_cull_);
        shadow_placements_ = makeUnique<PlacementSchedule>(*placement_cull_);
        light_grid_ = makeUnique<LightGrid>(device_);
    }
    pool_.init();
    shadow_pool_.init();
    velocity_pool_.init();
    selection_pool_.init();
    cover_pool_.init();
    shadow_mover_pool_.init();
    cover_mover_pool_.init();
    planar_pool_.init();
    probe_pool_.init();
    for (TransientBufferPool* pool : {&pool_, &shadow_pool_, &velocity_pool_, &selection_pool_, &cover_pool_, &shadow_mover_pool_,
                                      &cover_mover_pool_, &planar_pool_, &probe_pool_}) {
        pool->setResident(&resident_records_);
    }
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
    resident_records_.shutdown();
    texel_tables_.shutdown();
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
    context_.setSceneHeightFog(scene_height_fog_);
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

    // Uploaded here, after the shadow pass has assigned atlas tiles. Views and paused redraws may use the last
    // completed simulation step, with its window rebased for this draw.
    WaterSunField field = water_sun_;
    if (cloud_sun_slot_ < 0 || glm::dot(-cloud_sun_aim_, field.sunDirection) < 0.99999f) field = {};
    const auto origin = renderOrigin();
    field.rect.x -= origin.x;
    field.rect.y -= origin.z;
    field.depth.x = static_cast<f32>(field.level - origin.y);
    field.sun.z = static_cast<f32>(cloud_sun_slot_);
    glm::vec4 patternPhase(0.0f);
    if (field.rect.z > 0.0 && field.sun.w != 0.0f) {
        // The pattern past the window moves by the clock in whatever lit program is drawn (WaterSunShader.hpp).
        device_.noteClockRead();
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
        draw_list_.setSceneDistanceFog(scene_distance_fog_.range.z > 0.0f, scene_distance_fog_.range.w > 0.5f);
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

void RenderFrame::forgetView(u32 view) {
    view_shading_.forget(view);
    view_selection_.erase(view);
    if (const auto it = depth_occlusion_.find(view); it != depth_occlusion_.end()) {
        if (it->second.readback != ReadbackHandle::Invalid) device_.discardReadback(it->second.readback);
        depth_occlusion_.erase(it);
    }
    radiance_2d_history_.erase(view);
    if (scene_placements_) {
        scene_placements_->forget(view);
        shadow_placements_->forget(view);
    }
#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) post_process_->forgetCamera(view);
#endif
}

void RenderFrame::beginFrame() {
    device_.beginFrame();
    drawn_views_.drain([this](u32 view) { forgetView(view); });
    // A view shared by the cameras of one frame (a headset's eyes) is that frame's alone, and so is its collect.
    shadow_view_set_ = false;
    collect_view_set_ = false;
    replay_ready_ = false;
    if (ui_data_) setUIRenderData(nullptr);
    ++planar_frame_;
    resident_records_.beginFrame();
    texel_tables_.beginFrame();
#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) {
        post_process_->setRenderFrame(planar_frame_);
        if (frame_collected_) post_process_->ageViews();
    }
#endif
    if (skin_cache_) skin_cache_->beginFrame(planar_frame_);
    if (placement_cull_) {
        placement_cull_->beginFrame(planar_frame_);
        scene_placements_->poll();
        shadow_placements_->poll();
    }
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
    full_list_.clear();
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
    // An engaged chain captures at the camera rect's size and applies the offset only at present, so the rect starts
    // at the capture's origin.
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
    scene_height_fog_ = {};
    scene_height_fog_.heightFogClear = scene_clear_;
    fog_backdrop_drawn_ = false;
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
        ? math::srgbToLinear({clear.colorValue.r, clear.colorValue.g, clear.colorValue.b})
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
        post_process_->settleSceneFormat(pass.clearColorValue[3] >= 1.0f);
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
        // multiply is what stops the number meaning two things on the two paths. One the GPU chose counts what it last answered.
        if (cmd.gpu_slot != 0 && scene_placements_ && scene_placements_->drawn(view_id_)) continue;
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

    // finalize() sorts, coalesces and rewrites texIndex, so it runs before upload(); the counters below read it.
    {
        ES_PROFILE_SCOPE("render.finalize");
        // Around the CALLS, which are synchronous: what the device does with an
        // upload afterwards is its own clock and cannot be read off this one.
        {
            ES_PROFILE_SCOPE("render.finalize.drawList");
            draw_list_.finalize(pool_);
            if (full_list_.commandCount() > 0) full_list_.finalize(pool_);
        }
        {
            ES_PROFILE_SCOPE("render.finalize.upload");
            pool_.upload(/*meshStagingSealed=*/true);
        }
    }

    accumulateStats(draw_list_);
    if (scene_placements_ && !draw_list_.gpuDraws().empty()) {
        scene_placements_->resolve({&draw_list_, 1});
        if (const PlacementCullDrawn* drawn = scene_placements_->drawn(view_id_)) stats_.triangles += static_cast<u32>(drawn->triangles);
    }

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
    // The shadow atlas is kept rather than pooled but counted with the pool: a colour and a depth texel each.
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
    // What the tiles and slices together leave a 3D surface to work out: (tile, slice, light) triples.
    ES_PROFILE_COUNTER("render.lights3d.cellBits", context_.lights().cellBits());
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
    // Before the chain is declared: what it remembers is named there, and the last view selected is another camera's.
    if (usePostProcess) {
        post_process_->setCamera(view_id_);
        post_process_->selectView(temporalKey());
    }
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
        declarePlacementCull(scene);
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
        // Blended draws write no depth, so with water the scene is layered: opaque, blended (for refraction), opaque
        // restored, water, then blended again depth-tested against the water.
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
            SceneHeightFog air;
            if (fog.range.z <= 0.0f && post_process_->sceneHeightFogPossible()) {
                std::tie(fog, air) = post_process_->sceneHeightFog(context_.lights().data(), cameraFromViewProjection(view_projection_),
                                                                   renderOrigin(), linear_color_, fog_backdrop_drawn_);
            }
            if (fog.range.z > 0.0f && draw_list_.supportsSceneDistanceFog(device_, context_.materials(), fog.range.w > 0.5f)) {
                const auto width = scene_viewport_.w > 0 ? scene_viewport_.w : width_;
                const auto height = scene_viewport_.h > 0 ? scene_viewport_.h : height_;
                if (width > 0 && height > 0) {
                    fog.rasterRect = {static_cast<f32>(scene.viewportX), static_cast<f32>(scene.viewportY),
                                      1.0f / static_cast<f32>(width), 1.0f / static_cast<f32>(height)};
                    scene_distance_fog_ = fog;
                    air.heightFogClear = scene_clear_;
                    scene_height_fog_ = air;
                    post_process_->setSceneDistanceFogApplied(true);
                }
            }
        }
#endif
        ES_PROFILE_COUNTER("render.fog.inScene", scene_distance_fog_.range.z > 0.0f ? 1 : 0);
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
        // Without a chain, water draws between opaque and blended and writes depth, so panes order against its surface
        // per pixel rather than by object distance.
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
        // Split off for a chain that is no longer there: drawn with the scene, which is then already at the screen's size.
        const bool fullInScene = !usePostProcess && full_list_.commandCount() > 0;
        scene.execute = [this, glass, layered, ordered, depthFade, screen, aoLit, fullInScene](const rg::PassContext&) {
            if (aoLit) prepass_split_ = PrepassSplit::ColorOnly;
            if (ordered) {
                drawScene(DrawList::Phase::OpaqueOnly);
                drawScene(DrawList::Phase::SceneColorOnly);
                drawScene(DrawList::Phase::BlendedOnly);
            } else {
                drawScene(layered || depthFade ? DrawList::Phase::OpaqueOnly : glass ? DrawList::Phase::WithoutSceneColor : DrawList::Phase::All);
            }
            prepass_split_ = PrepassSplit::Both;
            if (fullInScene) drawFullResolutionList();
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
        if (full_list_.commandCount() > 0) {
            std::vector<rg::ResourceId> reads;
            if (shadow_resource_ != rg::kNoResource) reads.push_back(shadow_resource_);
            // The camera's own view, without the shift a temporal effect gave the scene: the layers are not resolved by it.
            post_process_->setFullResolutionDraw(
                [this]() { context_.updateCameraConstants(view_projection_, glm::vec2(0.0f), glm::vec4(0.0f), {}, perspective_clip_planes_); },
                [this]() { drawFullResolutionList(); }, std::move(reads));
        }
        post_process_->declareChain(sceneAlphaIsCoverage);
#endif
    }

    {
        ES_PROFILE_SCOPE("render.graph");
        // The whole frame is timed as one query (or summed per pass when profiling): opened by the first graph and closed
        // in endFrame(). One query per graph overran the timer's four in flight.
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
        uploadShadowRecords();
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

    // End the frame's pass now: WebGPU submits here, and a surface texture must not outlive its task.
    device_.endRenderPass();
    device_.endColorCheckpoint(scene_fbo_);
    // Outside any pass, which a WebGPU copy out needs.
    requestDepthOcclusionReadback();
    runPendingReplay(view_projection_, scene_viewport_.w, scene_viewport_.h);

    in_frame_ = false;
    flushed_ = false;

}

void RenderFrame::drawFullResolutionList() {
    ES_PROFILE_SCOPE("render.submit.fullResolution");
    ES_PROFILE_COUNTER("render.fullResolution.draws", full_list_.mergedDrawCallCount());
    full_list_.execute(device_, pool_, context_.materials(), context_.getWhiteTextureId(), nullptr, context_.perDrawBlocks());
    device_.invalidatePipelineCache();
    device_.setScissorTest(false);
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
        litEnvironmentTextureId()
    };
    ctx.depth_prepass = depth_prepass_;
    ctx.exact_programs = exact_programs_;
    ctx.lighting_direct = lighting_direct_;
    ctx.lighting_mobile = lighting_mobile_;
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

static_assert(qualityCap(QualityValue::LoopLights) == static_cast<f32>(MAX_LIGHTS), "the loop's cap is the light block's array");
static_assert(qualityCap(QualityValue::TiledLights) == static_cast<f32>(MAX_GRID_LIGHTS), "the tiled cap is the tiled array");
static_assert(qualityCap(QualityValue::ShadowTiles) == static_cast<f32>(MAX_SHADOW_TILES), "the tile cap is the shadow arrays");

bool RenderFrame::setQualityValue(const std::string& name, f32 value) {
    auto& quality = context_.qualityValues();
    if (!quality.set(name, value)) return false;
    if (quality.count(QualityValue::TextureStreaming) == 0) texture_wants_.clear();
    return true;
}

/**
 * The background an environment is, as a quad covering the screen. Not a plugin
 * and not an entity: a sky belongs to no transform and is culled by nothing. Its
 * corners are unprojected screen corners, so a fragment's direction is the one
 * from the eye through it — which viewDirection() already answers.
 */
void RenderFrame::collectSky(RenderCollectContext& ctx) {
    // A fog the scene draws itself reaches what nothing was drawn on only through a draw, so an empty background gets one.
    const bool image = draw_sky_ && (sky_texture_id_ != 0 || environment_texture_id_ != 0);
    const bool backdrop = !image && fogWantsBackdrop();
    if (!image && !backdrop) return;
    // The panorama where the environment carries one; the atlas' mip 0 is a
    // reflection's resolution, too coarse to look at, and only the fallback.
    const bool panorama = sky_texture_id_ != 0;
    const usize kind = backdrop ? 2 : panorama ? 1 : 0;
    u32& program = sky_programs_[kind];
    bool& compiled = sky_compiled_[kind];
    if (!compiled) {
        compiled = true;
        auto parsed = resource::ShaderParser::parse(ShaderEmbeds::SKY);
        const auto target = resource_manager_.preferredShaderTarget();
        std::vector<std::string> features{"ES_FOG_HEIGHT_SKY"};
        features.push_back(backdrop ? "ES_SKY_CLEAR" : "ES_ENV_MAP");
        if (panorama) features.push_back("ES_SKY_PANORAMA");
        resource::ShaderHandle handle = resource_manager_.createShaderWithBindings(
            resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "",
                                                  features, target),
            resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "",
                                                  features, target),
            {}, resource_manager_.preferredShaderLanguage(), resource_manager_.deferLinks());
        if (auto* shader = resource_manager_.getShader(handle)) {
            program = shader->getProgramId();
            if (shader->language() == GfxShaderLanguage::WGSL) context_.materials().markHeightFogProgram(program);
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
        corners[i] = backdrop ? glm::vec3(ndc[i], 0.0f) : glm::vec3(p) / p.w;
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
    // The backdrop is tested, so after a depth prepass it is shaded only where nothing stands.
    key.depthTest = backdrop;
    key.depthWrite = false;
    appendIndexedDraw(ctx.buffer_pool, ctx.draw_list, ctx.clip_state, corners, 4,
                      BATCH_QUAD_INDICES, 6, key);
    if (backdrop) {
        fog_backdrop_drawn_ = true;
        return;
    }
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

void RenderFrame::declarePlacementCull(rg::PassDesc& scene) {
    if (!scene_placements_ || draw_list_.gpuDraws().empty()) return;
    if (!scene_placements_->needsRun({&draw_list_, 1}, pool_.instanceTexture(), pool_.gpuMeshRecordsKept())) return;
    scene.dependencies.push_back(declareCompute("placement-cull", [this] {
        ES_PROFILE_SCOPE("render.placements.dispatch");
        scene_placements_->run({&draw_list_, 1});
        ES_PROFILE_COUNTER("render.placements.gpuDispatches", scene_placements_->dispatches());
    }));
}

rg::ResourceId RenderFrame::declareCompute(const char* name, std::function<void()> run) {
    // What a kernel writes for the draws of a later pass is nothing the graph tracks, so that pass names this target instead.
    rg::TargetDesc token;
    token.width = 1;
    token.height = 1;
    token.format = GfxPixelFormat::RGBA8;
    token.storage = true;
    token.linearFilter = false;
    rg::PassDesc pass;
    pass.name = name;
    pass.compute = true;
    pass.keep = true;
    pass.write = graph_.createTarget(token);
    pass.execute = [run = std::move(run)](const rg::PassContext&) { run(); };
    const rg::ResourceId written = pass.write;
    graph_.addPass(std::move(pass));
    return written;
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
    // Nothing here may touch the device: the host draws between these calls, and an open pass would swallow that.
    // Skins are dispatched once, before the shadows.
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
    drawn_views_.drawn(registry, view_id_);
    collectCtx.shading = view_shading_.get(view_id_);
    collectCtx.weights = view_shading_.weights(view_id_);
    // Only the camera collect. The shadow collect above builds its own context and
    // leaves this null: what a player cannot see still casts, and a caster dropped
    // because the camera cannot see IT takes its shadow off the ground with it.
    collectCtx.occlusion = &occlusion_;
    if (!replay) {
        // Not for a view two eyes share: its list is drawn again by a camera the kernel did not choose for. Nor for a preview, which
        // draws its list with no graph for the kernel to run in.
        if (scene_placements_) {
            scene_placements_->open(view_id_, collect_view_set_ ? 0u : gpuPlacementMinimum());
            scene_placements_->addView({.frustum = collectCtx.frustum, .eye = ctx.has_view_eye ? std::optional(ctx.view_eye) : std::nullopt,
                                        .occlusion = collectCtx.occlusion});
            ctx.placement_schedule = scene_placements_.get();
        }
        // The full-resolution layers this camera draws (setFullResolutionLayers): left out of its scene and collected
        // again below into their own list. Only where a chain comes after the scene: without one the scene is already
        // drawn at the screen's size, straight onto it, and they stay in it.
        const u32 cameraMask = draw_list_.cullingMask();
        u32 fullMask = 0;
#ifdef ES_ENABLE_POSTPROCESS
        if (!data_pass_ && postEngaged()) fullMask = full_resolution_layers_ & cameraMask;
#endif
        if (fullMask != 0) draw_list_.setCullingMask(cameraMask & ~fullMask);
        { ES_PROFILE_SCOPE("render.collect.sky"); collectSky(collectCtx); }
        for (auto& plugin : plugins_) {
            ES_PROFILE_SCOPE(plugin->collectScope());
            plugin->collect(collectCtx);
        }
        if (scene_placements_) {
            scene_placements_->close();
            // Looked at by the kernels this frame, and drawn when they last answered.
            const PlacementCullDrawn* drawn = scene_placements_->drawn(view_id_);
            ES_PROFILE_COUNTER("render.placements.gpuSets", scene_placements_->sets());
            ES_PROFILE_COUNTER("render.placements.gpuSeen", scene_placements_->instances());
            ES_PROFILE_COUNTER("render.placements.gpuReserved", scene_placements_->reserved());
            ES_PROFILE_COUNTER("render.placements.gpuDrawn", drawn ? drawn->instances : 0);
        }
        // After every plugin, so a label draws over what shares its layer.
        if (retainedTextCollected(registry)) {
            ES_PROFILE_SCOPE("render.collect.text");
            submitRetainedText(registry, false, glm::value_ptr(ctx.view_projection));
        }
        if (fullMask != 0) {
            ES_PROFILE_SCOPE("render.collect.fullResolution");
            draw_list_.setCullingMask(cameraMask);
            // Collected through the frame's own list, swapped out, so every submit path writes where it always does. Drawn
            // into a picture with no second output, unoccluded by the scene's coarse depth and with no motion of its own.
            std::swap(draw_list_, full_list_);
            draw_list_.copySettingsFrom(full_list_);
            draw_list_.setCullingMask(fullMask);
            draw_list_.setLayerlessVisible(false);
            RenderFrameContext fullFrame = ctx;
            fullFrame.gbuffer = false;
            fullFrame.track_motion = false;
            fullFrame.placement_schedule = nullptr;
            RenderCollectContext fullCtx{registry, collectCtx.frustum, clip_state_, pool_, draw_list_, fullFrame, collectCtx.camera};
            fullCtx.screen_ui = collectCtx.screen_ui;
            fullCtx.ui_tree_layers = collectCtx.ui_tree_layers;
            fullCtx.lod = collectCtx.lod;
            fullCtx.shading = collectCtx.shading;
            fullCtx.weights = collectCtx.weights;
            for (auto& plugin : plugins_) {
                if (plugin->drawsAtFullResolution()) plugin->collect(fullCtx);
            }
            if (retainedTextCollected(registry)) submitRetainedText(registry, false, glm::value_ptr(ctx.view_projection));
            stats_.culled += fullCtx.culled;
            std::swap(draw_list_, full_list_);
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
    mix(device_.deviceSource().revision());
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

    u64 h = hash::combine(hash::kFnv64Offset, device_.deviceSource().revision());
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
    if (post_process_) post_process_->coverDrawn();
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

void RenderFrame::setColorSpace(bool linear) {
    linear_color_ = linear;
    resource::ShaderParser::setLinearColorSpace(linear);
#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) post_process_->setLinearOutput(linear);
#endif
}

}  // namespace esengine
