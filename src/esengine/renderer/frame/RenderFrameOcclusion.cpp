// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderFrameOcclusion.cpp
 * @brief   Occluder collection and the depth occlusion view.
 */
#include "./RenderFrame.hpp"
#include "../draw/MeshGeometry.hpp"
#include "../draw/PlacementBounds.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/Occluder.hpp"
#include "../../ecs/components/MeshRenderer.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../RenderOrigin.hpp"
#include <algorithm>
#include <cmath>
#include <utility>
#include <vector>

namespace esengine {

/**
 * @brief Rasterises this camera's occluders, each declared box oriented as authored.
 *
 * @details Runs before the plugins, which all test against the whole set.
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

void RenderFrame::dropDepthOcclusion(u32 view) {
    const auto it = depth_occlusion_.find(view);
    if (it == depth_occlusion_.end()) return;
    if (it->second.readback != ReadbackHandle::Invalid) device_.discardReadback(it->second.readback);
    depth_occlusion_.erase(it);
    if (depth_occlusion_.empty()) depth_occlusion_target_.reset();
}

void RenderFrame::takeDepthOcclusion(ecs::Registry& registry) {
    depth_occlusion_texels_ = 0;
    depth_occlusion_age_ = 0;
    if (!depthOcclusionWanted()) {
        // This view's own: the flat view of a map beside a 3D one says nothing of the grid that one waits for.
        dropDepthOcclusion(view_id_);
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
        const auto* riders = registry.tryGet<ecs::PathRiders>(entity);
        if (riders ? !riders->set : placements && placements->transforms.empty()) return;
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
        if (placements && !riders) meshPlacementLocalBounds(*placements, lo, hi);
        transform->ensureDecomposed();
        const auto mark = [&](const glm::vec3& from, const glm::vec3& to) {
            glm::vec3 centre, half;
            orientedWorldAabb(rebased(*transform), transform->worldRotation, transform->worldScale, from, to, centre, half);
            depth_occlusion_mover_bounds_.emplace_back(centre - half, centre + half);
        };
        if (!riders) {
            mark(lo, hi);
            return;
        }
        // A box for each path: one round all of them would take in the walls beside them, which hide what they always did.
        const glm::vec3 reach(riderReach(*riders, lo, hi));
        for (const auto& box : riders->set->boxes) mark(box.lo - reach, box.hi + reach);
    };
    for (const auto& [index, mover] : depth_movers_) {
        if (registry.valid(mover.first)) markEntity(mover.first);
    }
    auto skins = registry.activeView<ecs::MeshSkin, ecs::MeshRenderer>();
    for (auto entity : skins) markEntity(entity);
    for (auto entity : registry.activeView<ecs::PathRiders, ecs::MeshRenderer>()) markEntity(entity);
    ES_PROFILE_COUNTER("render.cull.depthMovers", depth_occlusion_mover_bounds_.size());
}

}  // namespace esengine
