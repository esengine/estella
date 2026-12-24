// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderFrameShadow.cpp
 * @brief   The shadow plan, caster lists, cloud strips and the shadow pass.
 */
#include "./RenderFrame.hpp"
#include "../rhi/Shader.hpp"
#include "../store/LightStore.hpp"
#include "../store/ShadowFilterOffsets.hpp"
#include "../draw/MeshGeometry.hpp"
#include "../draw/PlacementBounds.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/MeshRenderer.hpp"
#include "../../core/Log.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../../core/Hash.hpp"
#include <glm/gtc/matrix_access.hpp>
#include <glm/gtc/matrix_transform.hpp>
#include "../RenderOrigin.hpp"
#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>
#include <vector>

#include <array>

namespace esengine {

namespace {

constexpr f32 DEFAULT_SHADOW_REACH_METERS = 200.0f;

}  // namespace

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
    const auto materialOf = [&](const ecs::MeshRenderer& mesh) -> const MaterialBounds& {
        auto& material = materialBounds[mesh.material % materialBounds.size()];
        if (material.id != mesh.material) {
            material = {mesh.material, materials.vertexBounds(mesh.material),
                        includeHair && materials.hairShadowDensity(mesh.material) > 0.0f,
                        materials.receivesShadows(mesh.material)};
        }
        return material;
    };
    // What neither blocks the light nor shows a shadow has no say in where a map reaches. An effect drawn round the eye (the rain's
    // drops) keeps bounds that hold the world so it is never culled; counted here, it stretched a sun's depth over a billion units
    // and left 24 bits of it a stair of acne across every floor.
    const auto counts = [](const ecs::MeshRenderer& mesh, const MaterialBounds& material) {
        return mesh.castShadows || (mesh.material != 0 ? material.receives : mesh.lit);
    };
    ShadowBounds bounds;
    const auto includeIn = [&bounds](const ecs::MeshRenderer& mesh, const MaterialBounds& material, const glm::vec3& lo, const glm::vec3& hi) {
        bounds.all.includeBounds(lo, hi);
        if (mesh.castShadows) bounds.casters.includeBounds(lo, hi);
        if (material.hair) bounds.hair.includeBounds(lo, hi);
    };
    u32 reused = 0, asked = 0;
    const auto ask = [&](Entity entity) {
        const auto& mesh = meshes.get<ecs::MeshRenderer>(entity);
        if (!mesh.enabled || !mesh.mesh.isValid()) return;
        const Mesh* resident = resource_manager_.getMesh(mesh.mesh);
        if (!resident) return;
        const auto* placements = registry.tryGet<ecs::MeshInstances>(entity);
        const auto* riders = registry.tryGet<ecs::PathRiders>(entity);
        if (riders ? !riders->set || riders->set->boxes.empty() : placements && placements->transforms.empty()) return;
        const MaterialBounds& material = materialOf(mesh);
        if (!counts(mesh, material)) return;
        ++asked;
        const f32 bend = material.bend;
        const auto include = [&](const glm::vec3& lo, const glm::vec3& hi) { includeIn(mesh, material, lo, hi); };
        const PlacementMeshes geometry = placements ? placementMeshes(resource_manager_, *resident, *placements)
                                                    : PlacementMeshes{{resident}};
        glm::vec3 lo, hi;
        if (riders) {
            // Every item there is or will be, wherever the clock has it.
            meshLocalBounds(geometry, bend, lo, hi);
            const glm::vec3 reach(riderReach(*riders, lo, hi));
            auto& transform = meshes.get<ecs::Transform>(entity);
            transform.ensureDecomposed();
            glm::vec3 centre, half;
            orientedWorldAabb(rebased(transform), transform.worldRotation, transform.worldScale,
                              riders->set->bounds.lo - reach, riders->set->bounds.hi + reach, centre, half);
            include(centre - half, centre + half);
            return;
        }
        if (placements && std::any_of(plugins_.begin(), plugins_.end(), [&](const auto& plugin) {
                return plugin->cachedPlacementBounds(registry, entity, geometry, bend, lo, hi);
            })) {
            include(lo, hi);
            ++reused;
            return;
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
    };

    // The meshes that stand still are answered for a block at a time, and only the others are asked.
    auto ctx = makeShadowContext();
    ctx.purpose = RenderPurpose::ShadowDepth;
    RenderCollectContext collectCtx{registry, frustum_, clip_state_, pool_, draw_list_, ctx, computeCameraView(ctx.view_projection)};
    const std::vector<Entity>* loose = nullptr;
    for (auto& plugin : plugins_) {
        if (loose || !plugin->castsShadows()) continue;
        loose = plugin->restingBounds(collectCtx, [&](const ecs::MeshRenderer& mesh, const glm::vec3& lo, const glm::vec3& hi) {
            const MaterialBounds& material = materialOf(mesh);
            if (counts(mesh, material)) includeIn(mesh, material, lo, hi);
        });
    }
    if (loose) {
        for (const Entity entity : *loose) ask(entity);
    } else {
        for (const Entity entity : meshes) ask(entity);
    }
    ES_PROFILE_COUNTER("render.shadow.boundsAsked", asked);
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
                                             const glm::dvec3& renderOrigin, f32 texel, f32* packedPhase = nullptr) {
    glm::vec3 local = lightRotation * centre;
    const glm::dvec3 originInLight = glm::dmat3(lightRotation) * renderOrigin;
    // Keep the phase of the world-space texel grid while the render origin moves.
    // Only add this small remainder to the local centre to keep sub-texel precision far from zero.
    for (int axis = 0; axis < 2; ++axis) {
        const double phase = std::fmod(originInLight[axis], static_cast<double>(texel));
        const double texels = (static_cast<double>(local[axis]) + phase) / texel;
        const double cell = std::floor(texels);
        if (packedPhase) {
            // Two 12-bit fractions plus a presence flag (offset by one) fit exactly in a float.
            const f32 fraction = static_cast<f32>(std::round((texels - cell) * 4095.0));
            if (axis == 0) *packedPhase = 1.0f + fraction;
            else *packedPhase += 4096.0f * fraction;
        }
        local[axis] = static_cast<f32>(cell * texel - phase);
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

void RenderFrame::setLightingMobile(bool on) {
    lighting_mobile_ = on;
    context_.materials().setLightingMobile(on);
}

SceneFogDraw RenderFrame::sceneFogDraw() const {
#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_ && post_process_->sceneHeightFogPossible()) return SceneFogDraw::HeightVertex;
    if (post_process_ && post_process_->sceneDistanceFog().range.z > 0.0f) return SceneFogDraw::Distance;
#endif
    return SceneFogDraw::None;
}

glm::dvec3 RenderFrame::sceneHeightFogAir() const {
#ifdef ES_ENABLE_POSTPROCESS
    if (post_process_) return post_process_->sceneHeightFogAir();
#endif
    return glm::dvec3(0.0);
}

bool RenderFrame::heightFogAtVertices(const glm::dvec3& air, f32 edge, f32 lowY) {
    // How far a distance strays from a straight line between two corners is half the edge at most, with the eye against its middle; what
    // that much air takes out is the most the fog on it can be wrong by.
    constexpr f64 kStray = 0.08;
    const f64 height = renderOrigin().y + static_cast<f64>(lowY) - air.z;
    return 0.5 * edge * air.x * std::exp(std::clamp(-air.y * height, -60.0, 60.0)) <= kStray;
}

bool RenderFrame::fogWantsBackdrop() const {
#ifdef ES_ENABLE_POSTPROCESS
    return post_process_ && post_process_->sceneHeightFogPossible() && post_process_->sceneHeightFogOnSky();
#else
    return false;
#endif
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
        // Spread the cascades only to the farthest geometry (capped at DEFAULT_SHADOW_REACH_METERS when unset), rounded
        // up by quarter octaves so shadow edges do not swim.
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
        // Report denied casters every frame, but log only new denials.
        if (g.denied() && !previous_shadow_plan_.hasSameDenial(g)) {
            ES_LOG_WARN("shadow atlas: light {} asked for {} tile(s) and got none ({})",
                        g.light.raw, g.requested, refusalName(g.refusal));
        }
    }

    const u32 atlasSize = shadow_atlas_.occupiedSize();
    glm::mat4 matrices[MAX_SHADOW_TILES];
    glm::vec4 tiles[MAX_SHADOW_TILES];
    f32 snapPhases[MAX_SHADOW_TILES]{};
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
        // The map stays until the eye moves an eighth of its reach; a map that must move is staged a strip per frame
        // while the old one still covers the view.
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
                    centre = snapDirectionalShadowCentre(centre, lightRotation, renderOrigin(), texel, &snapPhases[tileIndex]);
                }

                // The near plane reaches back to the casters between the slice and the light; receivers are not counted, since
                // extra reach costs depth precision.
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
                const f32 search = context_.qualityConstants().w > 0.0f ? context_.qualityConstants().w : kShadowSearchTexels;
                const f32 perUnit = 0.5f * static_cast<f32>(tile.size) * glm::length(glm::vec3(glm::row(projection, 0)));
                view.blur = (search + kShadowTentTexels) / perUnit;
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
        glm::vec4(1.0f, 1.0f / static_cast<f32>(atlasSize), 0.0f, 0.0f), snapPhases);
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
    // Unchanged squares are reused; only squares whose key changed are redrawn. A layout change clears and redraws
    // the whole atlas.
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
        const rg::ResourceId placements = kept == viewCount ? rg::kNoResource : declareShadowPlacements();
        const auto square = [placements](rg::PassDesc& pass) {
            if (placements != rg::kNoResource) pass.dependencies.push_back(placements);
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
    if (shadow_placements_ && FrameProfiler::get().enabled()) {
        // What the kernels chose among for the lists that stand, and drew from them when they last answered.
        const PlacementCullDrawn* drawn = shadow_placements_->drawn(view_id_);
        u64 instances = drawn ? drawn->instances : 0;
        for (const std::vector<DrawList>* lists : {&shadow_view_lists_, &shadow_mover_lists_}) {
            for (usize vi = 0; vi < std::min(lists->size(), shadow_views_.size()); ++vi) {
                const DrawList& list = (*lists)[vi];
                for (u32 i = 0; i < list.mergedDrawCallCount(); ++i) {
                    if (list.command(i).gpu_slot == 0) instances += list.command(i).instance_count;
                }
            }
        }
        // Every instance the maps hold, a map at a time, whoever chose it.
        ES_PROFILE_COUNTER("render.shadow.instances", instances);
        ES_PROFILE_COUNTER("render.shadow.gpuSets", shadow_placements_->sets());
        ES_PROFILE_COUNTER("render.shadow.gpuSeen", shadow_placements_->instances());
        ES_PROFILE_COUNTER("render.shadow.gpuReserved", shadow_placements_->reserved());
        ES_PROFILE_COUNTER("render.shadow.gpuDrawn", drawn ? drawn->instances : 0);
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
    shape.generation = device_.deviceSource().revision();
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
    // Each strip's input drift as a share of half a texel: cloud motion, eye height, sun angle, and its age so an
    // unmoving map still refreshes.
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
    mix(device_.deviceSource().revision());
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
        words(&view.blur, sizeof(view.blur));
    }
    words(&shadowViewProjection(), sizeof(glm::mat4));
    mix(shadow_receiver_cull_ ? 1u : 0u);
    mix(view_id_);
    // Who chooses the placed casters: the two leave the same picture, but not lists that hash alike.
    mix(shadow_placements_ && shadow_placements_->wouldChoose(view_id_, gpuPlacementMinimum()) ? 1u : 0u);
    key = h;
    heldKey = held;
    heldVouched = heldVouched && vouched;
    return vouched;
}

u32 RenderFrame::gpuPlacementMinimum() const {
    // Not for a preview, nor a pass that draws data: both draw their lists with no graph for the kernels to run in.
#ifdef ES_ENABLE_POSTPROCESS
    if (data_pass_) return 0;
#endif
    return view_id_ == kPreviewViewId ? 0u : static_cast<u32>(context_.qualityValues().get(QualityValue::GpuPlacementInstances));
}

void RenderFrame::collectShadowLists(ecs::Registry& registry, CasterSplit split, TransientBufferPool& pool,
                                     std::vector<DrawList>& lists, u32& culled, PlacementSchedule* placements) {
    const usize viewCount = shadow_views_.size();
    pool.beginFrame();
    if (placements) placements->open(view_id_, gpuPlacementMinimum());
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
            collectCtx.shadowBlur = view.blur;
        }
        collectCtx.screen_ui = screen_domain_;
        collectCtx.ui_tree_layers = ui_tree_layers_;
        collectCtx.lod = {view_id_, &lod_worlds_.collect(registry), nullptr, true};
        collectCtx.casters = split;
        if (placements) {
            placements->addView({.frustum = viewFrustum, .eye = ctx.has_view_eye ? std::optional(ctx.view_eye) : std::nullopt,
                                 .receivers = collectCtx.shadowReceivers, .ray = view.ray, .floor = view.floorY, .reachCap = view.reachCap,
                                 .blur = view.blur});
            // A sun's maps follow the camera, so what they hold is chosen again whenever it moves. A lamp's map stands while the camera
            // walks, for the few instances it holds seldom change level - which only a CPU that looked at them can tell.
            if (view.sun) ctx.placement_schedule = placements;
        }
        for (auto& plugin : plugins_) {
            if (plugin->castsShadows()) plugin->collect(collectCtx);
        }
        culled += collectCtx.shadowCulled;
        list.merge(pool);
    }
    const auto collected = std::span(lists).first(viewCount);
    DrawList::settle(collected, pool);
    if (!placements) return;
    placements->close();
    placements->resolve(collected);
    shadow_placements_frame_ = planar_frame_;
}

rg::ResourceId RenderFrame::declareShadowPlacements() {
    if (!shadow_placements_ || !shadow_placements_->owed()) return rg::kNoResource;
    return declareCompute("shadow-cull", [this] {
        ES_PROFILE_SCOPE("render.shadow.gpuDispatch");
        const auto lists = std::span(shadow_view_lists_).first(shadow_views_.size());
        // The lists are new, so the choice is made whatever stood before them.
        if (!shadow_placements_->needsRun(lists, shadow_pool_.instanceTexture(), /*kept=*/false) || !shadow_placements_->run(lists)) {
            // The device refused, and these maps are drawn without what it was to choose: nothing of them may stand.
            shadow_held_valid_ = shadow_lists_valid_ = false;
            shadow_pending_trusted_ = shadow_pending_inputs_valid_ = false;
            std::fill(shadow_view_trusted_.begin(), shadow_view_trusted_.end(), u8{0});
        }
        ES_PROFILE_COUNTER("render.shadow.gpuDispatches", shadow_placements_->dispatches());
    });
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
    mix(device_.deviceSource().revision());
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
    // Lists still owed a kernel's choice name records of the frame they were collected in, which may have been given away since.
    const bool sameBindings = textureChange != ShadowTextureChange::Binding
        && !(shadow_placements_ && shadow_placements_->owed() && shadow_placements_frame_ != planar_frame_);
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
        const auto drawn = [&] {
            std::vector<u64> hashes;
            for (usize vi = 0; vi < viewCount; ++vi) {
                // What a kernel chose cannot be read back here, so what it chooses by stands for it.
                const u64 chosen = shadow_placements_ ? shadow_placements_->contentOf(static_cast<u32>(vi)) : 0;
                hashes.push_back(hash::combine(shadow_view_lists_[vi].instanceHash(shadow_pool_), chosen));
            }
            return hashes;
        };
        const std::vector<u64> held = heldStands ? drawn() : std::vector<u64>{};
        collectShadowLists(registry, heldVouched ? CasterSplit::Held : CasterSplit::All, shadow_pool_, shadow_view_lists_,
                           shadow_held_culled_, shadow_placements_.get());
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
            shadow_held_hash_[vi] = shadow_view_lists_[vi].contentHashOfRecords(
                hash::kFnv64Offset, shadow_pool_, viewTrusted,
                shadow_placements_ ? std::optional(shadow_placements_->contentOf(static_cast<u32>(vi))) : std::nullopt);
            shadow_held_trusted_[vi] = viewTrusted ? 1 : 0;
        }
        if (heldStands && held != drawn()) {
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
            collectShadowLists(registry, CasterSplit::Movers, shadow_mover_pool_, shadow_mover_lists_, moverCulled, nullptr);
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

void RenderFrame::uploadShadowRecords() {
    if (shadow_reused_) return;
    const auto drawnFrom = [&](const std::vector<DrawList>& lists) {
        for (usize vi = 0; vi < std::min(lists.size(), shadow_views_.size()); ++vi) {
            if (shadow_view_redraw_[vi] && lists[vi].commandCount() > 0) return true;
        }
        return false;
    };
    if (!shadow_held_uploaded_ && drawnFrom(shadow_view_lists_)) {
        shadow_pool_.upload();
        shadow_held_uploaded_ = true;
    }
    if (!shadow_pool_uploaded_ && drawnFrom(shadow_mover_lists_)) {
        shadow_mover_pool_.upload();
        shadow_pool_uploaded_ = true;
    }
}

void RenderFrame::drawShadowView(usize vi) {
    const ShadowView& view = shadow_views_[vi];
    DrawList& held = shadow_view_lists_[vi];
    DrawList* movers = vi < shadow_mover_lists_.size() ? &shadow_mover_lists_[vi] : nullptr;
    const bool anyHeld = held.commandCount() > 0;
    const bool anyMovers = movers && movers->commandCount() > 0;
    if (!anyHeld && !anyMovers) return;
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

}  // namespace esengine
