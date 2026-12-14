// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderFramePreview.cpp
 * @brief   Draw-call replay, offscreen previews and their readbacks.
 */
#include "./RenderFrame.hpp"
#include "../../ui/UIRenderData.hpp"
#include "../draw/BatchBuilder.hpp"
#include "../draw/MeshGeometry.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../RenderOrigin.hpp"
#include <span>
#include <cstring>
#include <utility>
#include <vector>

namespace esengine {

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

}  // namespace esengine
