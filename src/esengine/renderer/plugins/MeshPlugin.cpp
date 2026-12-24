// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MeshPlugin.cpp
 * @brief   Collect mesh geometry for scene, shadow, depth and motion passes.
 */
#include "MeshPlugin.hpp"
#include "PlacementFade.hpp"
#include "../draw/BatchBuilder.hpp"
#include "../store/MaterialStore.hpp"
#include "../store/MorphConstants.hpp"
#include "../store/ProbeConstants.hpp"
#include "../frame/RenderFrame.hpp"
#include "../frame/PlacementCull.hpp"
#include "../frame/SkinCache.hpp"
#include "../frame/RenderContext.hpp"
#include "../rhi/Texture.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/MeshRenderer.hpp"
#include "../../ecs/components/PathRiders.hpp"
#include "../../ecs/components/LODGroup.hpp"
#include "../../ecs/components/LODMember.hpp"
#include "../../ecs/components/Billboard.hpp"
#include "../draw/BillboardFacing.hpp"
#include "../draw/ImpostorFrames.hpp"
#include "../draw/PlacementBounds.hpp"
#include "../draw/MeshGeometry.hpp"
#include "../draw/BatchTint.hpp"
#include "../../ecs/components/Impostor.hpp"
#include "../../resource/Mesh.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../../core/Log.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../../core/Hash.hpp"

#include <glm/gtc/matrix_transform.hpp>
#include <glm/gtc/matrix_inverse.hpp>
#include <glm/gtc/matrix_access.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <string>
#include <vector>

#include <cmath>
#include <cstring>

namespace esengine {

namespace {
// Per-channel RGBA8 multiply, for tinting per-vertex colors.
u32 mulColor(u32 a, u32 b, const mip::MipSrgbTables* srgb) {
    const u32 alpha = ((a >> 24) * (b >> 24) / 255u) << 24;
    if (srgb) return linearTintRgb(a, b, *srgb) | alpha;
    u32 r = (((a >> 0)  & 0xFF) * ((b >> 0)  & 0xFF)) / 255u;
    u32 g = (((a >> 8)  & 0xFF) * ((b >> 8)  & 0xFF)) / 255u;
    u32 bl = (((a >> 16) & 0xFF) * ((b >> 16) & 0xFF)) / 255u;
    return r | (g << 8) | (bl << 16) | alpha;
}
/// Which program a draw needs: what the GEOMETRY carries and what the DRAW asked
/// for are separate questions, so they are separate bits.
/**
 * This entity's pose: joint world placement times the mesh's own bind matrix,
 * one per joint. Returns 0 — draw it static — when the two disagree about how
 * many joints there are, since an index resolved against the wrong matrix moves
 * the vertex somewhere arbitrary.
 */
/**
 * @brief How many joints this entity would be posed by; 0 when it draws unskinned.
 *        Separated from posing: the key needs the ANSWER, not the matrices, and a
 *        re-derived one would disagree with the predicate that draws.
 */
/**
 * @brief Whether a mesh posed by @p joints joints draws skinned.
 *
 * @details Takes the joint count from wherever the caller found it: a live
 *          `MeshSkin`, or a prepared document with no entities yet.
 */
u32 skinnedBy(const Mesh& mesh, usize joints, bool& warnedBones) {
    if (!mesh.isSkinned() || joints != mesh.inverseBind.size()) return 0;
    // Over MESH_MAX_BONES would index unuploaded matrices, so reject; chunked skins stay within it per chunk.
    if (joints > MESH_MAX_BONES && !mesh.isChunked()) {
        if (!warnedBones) {
            warnedBones = true;
            ES_LOG_WARN("MeshSkin: {} joints exceeds the {} one draw can be posed by; drawing the"
                        " bind pose", joints, MESH_MAX_BONES);
        }
        return 0;
    }
    return static_cast<u32>(joints);
}

u32 skinJointCount(ecs::Registry& registry, Entity entity, const Mesh& mesh, bool& warnedBones) {
    const auto* skin = registry.tryGet<ecs::MeshSkin>(entity);
    return skin ? skinnedBy(mesh, skin->joints.size(), warnedBones) : 0;
}

/** @brief The facts a PREPARED cell answers with: its document's fields, and the
 *         assets its preparation already decoded. No entity is consulted. */
MeshProgramFacts meshFactsFromDocument(RenderFrameContext& ctx, const MeshDocumentRecord& row,
                                       bool& warnedBones) {
    MeshProgramFacts facts;
    const Mesh* resident = row.meshHandle != 0
        ? ctx.resources.getMesh(resource::MeshHandle(row.meshHandle)) : nullptr;
    facts.hasNormals = resident && resident->hasNormals;
    facts.lit = row.lit != 0;
    facts.materialId = row.materialId;
    if (row.normalMapHandle != 0 && facts.lit && facts.hasNormals) {
        if (Texture* tex = ctx.resources.getTexture(resource::TextureHandle(row.normalMapHandle))) {
            facts.normalTextureId = tex->getId();
        }
    }
    facts.skinned = resident && skinnedBy(*resident, row.jointCount, warnedBones) > 0;
    facts.lightmapped = resident && resident->hasLightmapUV;
    facts.uv1 = resident && resident->hasUv1;
    facts.tangents = resident && resident->hasTangents;
    return facts;
}

u32 skinPose(ecs::Registry& registry, Entity entity, const Mesh& mesh,
             std::vector<glm::mat4>& out, bool& warnedBones) {
    const u32 count = skinJointCount(registry, entity, mesh, warnedBones);
    if (count == 0) return 0;
    const auto* skin = registry.tryGet<ecs::MeshSkin>(entity);

    out.resize(count);
    for (u32 i = 0; i < count; ++i) {
        auto* joint = registry.tryGet<ecs::Transform>(skin->joints[i]);
        // A joint that is not there leaves the bind pose, which is the mesh as
        // authored rather than a vertex collapsed onto the origin.
        if (!joint) { out[i] = glm::mat4(1.0f); continue; }
        // Built from the decomposed world fields, the same three every other
        // draw is placed by — the cached matrix is the transform system's own
        // and is not guaranteed current for an entity nothing parents.
        joint->ensureDecomposed();
        const glm::mat4 world = glm::translate(glm::mat4(1.0f), rebased(*joint))
                              * glm::mat4_cast(joint->worldRotation)
                              * glm::scale(glm::mat4(1.0f), joint->worldScale);
        out[i] = world * mesh.inverseBind[i];
    }
    return count;
}

/** @brief Cull bounds of a skinned mesh around its joints. @return False if unskinned. */
bool skinnedWorldBounds(ecs::Registry& registry, Entity entity, const Mesh& mesh, bool& warnedBones,
                        glm::vec3& centre, glm::vec3& half) {
    const u32 count = skinJointCount(registry, entity, mesh, warnedBones);
    if (count == 0) return false;
    const auto* skin = registry.tryGet<ecs::MeshSkin>(entity);
    const glm::vec3 bindCentre = (mesh.localMin + mesh.localMax) * 0.5f;
    const f32 bindRadius = glm::length(mesh.localMax - mesh.localMin) * 0.5f;
    glm::vec3 lo(std::numeric_limits<f32>::max()), hi(std::numeric_limits<f32>::lowest());
    for (u32 i = 0; i < count; ++i) {
        auto* joint = registry.tryGet<ecs::Transform>(skin->joints[i]);
        if (!joint) continue;
        joint->ensureDecomposed();
        const glm::vec3 scale = glm::abs(joint->worldScale);
        const f32 reach = (glm::length(glm::vec3(mesh.inverseBind[i] * glm::vec4(bindCentre, 1.0f))) + bindRadius)
                        * std::max({scale.x, scale.y, scale.z});
        const glm::vec3 at = rebased(*joint);
        lo = glm::min(lo, at - reach);
        hi = glm::max(hi, at + reach);
    }
    if (lo.x > hi.x) return false;
    centre = (lo + hi) * 0.5f;
    half = (hi - lo) * 0.5f;
    return true;
}

/**
 * @brief The morph block of a draw: the heaviest nonzero MESH_MAX_ACTIVE_MORPHS.
 * @return False when in the authored shape.
 */
bool morphShapes(ecs::Registry& registry, Entity entity, const Mesh& mesh,
                 MorphConstants& out) {
    const auto* morph = registry.tryGet<ecs::MeshMorph>(entity);
    if (!morph) return false;

    // Weight i addresses target i, so a list longer than the mesh names shapes
    // it does not have — those entries are not read rather than shifting the rest.
    const u32 count = std::min(static_cast<u32>(morph->weights.size()), mesh.morphTargetCount);
    u32 live = 0;
    for (u32 t = 0; t < count; ++t) {
        const f32 weight = morph->weights[t];
        if (weight == 0.0f) continue;
        if (live < MESH_MAX_ACTIVE_MORPHS) {
            out.shape[live++] = glm::vec4(static_cast<f32>(t), weight, 0.0f, 0.0f);
            continue;
        }
        // Full: the smallest of what is held loses its place, and only to
        // something heavier — so what survives is the heaviest set, whatever
        // order the weights arrived in.
        u32 lightest = 0;
        for (u32 i = 1; i < MESH_MAX_ACTIVE_MORPHS; ++i) {
            if (std::abs(out.shape[i].y) < std::abs(out.shape[lightest].y)) lightest = i;
        }
        if (std::abs(weight) > std::abs(out.shape[lightest].y)) {
            out.shape[lightest] = glm::vec4(static_cast<f32>(t), weight, 0.0f, 0.0f);
        }
    }
    if (live == 0) return false;
    out.info = glm::vec4(static_cast<f32>(live), static_cast<f32>(mesh.vertexCount),
                         mesh.morphHasNormals ? 2.0f : 1.0f,
                         static_cast<f32>(MORPH_TEXTURE_WIDTH));
    return true;
}

/** @brief Says once what a group declares that nothing will ever use. */
void reportLodAuthoring(const LodLevels& levels, bool& warned) {
    if (warned || !(levels.gap || levels.disordered || levels.skinMismatch)) return;
    warned = true;
    if (levels.gap) {
        ES_LOG_WARN("LODGroup: a stand-in slot is empty, so every slot after it is unreachable —"
                    " fill lod1, then lod2, then lod3");
    }
    if (levels.disordered) {
        ES_LOG_WARN("LODGroup: the screen sizes do not descend, so a level is handed over to"
                    " before the one before it");
    }
    if (levels.skinMismatch) {
        ES_LOG_WARN("LODGroup: a stand-in has a different joint count from level 0; every level of"
                    " a skinned group must share the skeleton");
    }
}

u32 meshVariant(bool normals, bool lit, bool normalMapped, bool skinned, bool depthOnly,
                bool envMapped, bool lightmapped, bool weightHeat = false, bool gbuffer = false,
                bool motion = false, bool tangents = false, bool direct = false, bool mobile = false) {
    return (normals ? 1u : 0u) | (lit ? 2u : 0u) | (normalMapped ? 4u : 0u)
         | (skinned ? 8u : 0u) | (depthOnly ? 16u : 0u) | (envMapped ? 32u : 0u)
         | (lightmapped ? 64u : 0u) | (weightHeat ? 128u : 0u) | (gbuffer ? 256u : 0u)
         | (motion ? 512u : 0u) | (tangents ? 1024u : 0u) | (direct ? 2048u : 0u)
         | (mobile ? MESH_VARIANT_MOBILE : 0u);
}

/** @brief The one derivation of a renderable's variant, returning the resolved normal map. */
/// The surface of a wireframe view and the ink of its edges. Neutral, so a wireframe says
/// nothing about anyone's colours.
constexpr glm::vec4 kWireFill{0.075f, 0.075f, 0.08f, 1.0f};
constexpr glm::vec4 kWireInk{0.9f, 0.9f, 0.9f, 1.0f};
/// How far behind the edges the surface is pushed, in depth units (positive is away). Level with
/// them it would win every pixel and the wireframe would be a handful of dashes.
constexpr i16 kWireFillBias = 4;

/** @brief View look overrides (clay, wireframe) applied once, so variant, key and record agree. */
void applyShading(ecs::MeshRenderer& mesh, ShadingMode mode) {
    mesh.material = 0;
    mesh.normalMap = {};
    if (mode == ShadingMode::Wireframe) {
        // The surface the edges stand on: dark, unlit, opaque so it hides what is behind it.
        mesh.texture = {};
        mesh.color = kWireFill;
        mesh.lit = false;
        mesh.opaque = true;
    } else if (shadesAsClay(mode) || mode == ShadingMode::Clusters) {
        mesh.texture = {};
        mesh.color = glm::vec4(0.74f, 0.74f, 0.76f, 1.0f);
        mesh.lit = true;
    } else {
        mesh.lit = false;
    }
}

/**
 * @brief The colour the cluster view gives cluster @p id: a hue from its number, so neighbours differ and a cluster keeps
 *        its colour from frame to frame.
 */
glm::vec4 clusterInk(u32 id) {
    u32 h = id * 0x9E3779B1u;
    h ^= h >> 15;
    const f32 hue = static_cast<f32>(h & 0xFFFFu) / 65536.0f * 6.0f;
    const f32 rise = hue - std::floor(hue);
    const f32 low = 0.28f, high = 0.95f;
    const f32 up = low + (high - low) * rise, down = high - (high - low) * rise;
    switch (static_cast<u32>(hue) % 6u) {
        case 0: return {high, up, low, 1.0f};
        case 1: return {down, high, low, 1.0f};
        case 2: return {low, high, up, 1.0f};
        case 3: return {low, down, high, 1.0f};
        case 4: return {up, low, high, 1.0f};
        default: return {high, low, down, 1.0f};
    }
}

struct MeshDrawKeys {
    u32 variant = 0;
    u32 normalTextureId = 0;
};

u32 meshVariantFrom(const MeshProgramFacts& facts, bool envMapped, bool shadowDepth, bool direct, bool weightHeat = false,
                    bool gbuffer = false, bool mobile = false) {
    // `lightmapped` and `tangents` survive the shadow pass, unlike the three describing shading: each declares a vertex attribute.
    // Weights are read off the surface of a skinned draw and nothing else's: the colour is
    // the shade, so it asks for no light, no normal map and no depth pass of its own.
    const bool heat = weightHeat && facts.skinned && !shadowDepth;
    const bool lit = facts.lit && !shadowDepth && !heat;
    // The surface record is for what takes light: an unlit surface has no normal worth recording.
    return meshVariant(facts.hasNormals, lit,
                       facts.normalTextureId != 0 && !shadowDepth && !heat, facts.skinned, shadowDepth,
                       envMapped, facts.lightmapped, heat, gbuffer && lit, false, facts.tangents, direct && lit,
                       mobile && direct && lit);
}

/** @brief The normal map's current GPU id. Kept mesh facts do not retain GPU texture ids. */
u32 normalTextureOf(RenderFrameContext& ctx, const ecs::MeshRenderer& mesh, const MeshProgramFacts& facts) {
    if (!mesh.normalMap.isValid() || !facts.lit || !facts.hasNormals) return 0;
    Texture* tex = ctx.resources.getTexture(mesh.normalMap);
    return tex ? tex->getId() : 0;
}

/** @brief The facts a LIVE entity answers with: its components and its mesh. */
MeshProgramFacts meshFactsFromEntity(RenderFrameContext& ctx, ecs::Registry& registry,
                                     Entity entity, const ecs::MeshRenderer& mesh,
                                     const Mesh* resident, bool& warnedBones, bool readNormal = true) {
    MeshProgramFacts facts;
    facts.hasNormals = resident && resident->hasNormals;
    facts.lit = mesh.lit;
    facts.opaque = mesh.opaque;
    facts.materialId = mesh.material;
    if (readNormal) facts.normalTextureId = normalTextureOf(ctx, mesh, facts);
    facts.skinned = resident && skinJointCount(registry, entity, *resident, warnedBones) > 0;
    facts.lightmapped = resident && resident->hasLightmapUV;
    facts.uv1 = resident && resident->hasUv1;
    facts.tangents = resident && resident->hasTangents;
    return facts;
}

/** @brief The program a draw with these facts is asked for in this frame and pass: the frame's half of meshDrawFor. */
MeshDrawKeys meshDrawFrom(RenderFrameContext& ctx, Entity entity, const MeshProgramFacts& facts, bool shadowDepth,
                          bool weightHeat = false) {
    return { meshVariantFrom(facts, ctx.environment_texture_id != 0
                || (!shadowDepth && ctx.frame && ctx.frame->planarTextureFor(entity) != 0), shadowDepth, ctx.lighting_direct, weightHeat,
                ctx.gbuffer && !shadowDepth, ctx.lighting_mobile),
             facts.normalTextureId };
}

MeshDrawKeys meshDrawFor(RenderFrameContext& ctx, ecs::Registry& registry, Entity entity,
                         const ecs::MeshRenderer& mesh, const Mesh* resident, bool shadowDepth,
                         bool& warnedBones, bool weightHeat = false, bool readNormal = true) {
    return meshDrawFrom(ctx, entity, meshFactsFromEntity(ctx, registry, entity, mesh, resident, warnedBones, readNormal), shadowDepth,
                        weightHeat);
}

/** @brief The levels an LODGroup names by its screen sizes alone: one per size above zero, descending, for a group whose levels
 *         are whole entities (LODMember) and not stand-in meshes. */
lod::LevelSet memberLevelSet(const ecs::LODGroup& group) {
    const f32 sizes[lod::kMaxStandIns] = {group.lod1Size, group.lod2Size, group.lod3Size};
    return lod::levelsFromSizes(sizes, group.cullSize, group.hysteresis);
}

/** @brief The level a member's LOD group draws in this view, decided once and shared by the group. */
template <class Collect, class Context>
u8 memberGroupLevel(ecs::Registry& registry, Collect& collect_ctx, const Context& ctx, const ecs::LODMember& member) {
    const Entity g = Entity::fromRaw(member.group);
    if (!registry.valid(g)) return 0;
    const auto* group = registry.tryGet<ecs::LODGroup>(g);
    auto* placed = registry.tryGet<ecs::Transform>(g);
    if (!group || !group->enabled || !placed) return 0;
    if (!collect_ctx.lod.state) return 0;
    const lod::LevelSet set = memberLevelSet(*group);
    auto& state = *collect_ctx.lod.state;
    const u32 view = collect_ctx.lod.view;
    u8 level = 0;
    if (collect_ctx.lod.follow) {
        if (!state.recent(view, g, 2, level)) level = 0;
        return level == lod::kCulled ? level : state.drawn(view, g, level, set.count);
    }
    if (state.recent(view, g, 0, level)) return level == lod::kCulled ? level : state.drawn(view, g, level, set.count);
    placed->ensureDecomposed();
    const glm::vec3 scale = placed->worldScale;
    const glm::vec3 centre = rebased(*placed) + glm::mat3_cast(placed->worldRotation) * (member.boundsCentre * scale);
    const f32 radius = member.boundsRadius * std::max(std::abs(scale.x), std::max(std::abs(scale.y), std::abs(scale.z)));
    const f32 size = lod::screenRelativeSize(ctx.view_projection, centre, radius) * (ctx.frame ? ctx.frame->lodDistanceScale() : 1.0f);
    level = lod::selectLevel(set, size, state.lastLevel(view, g));
    state.remember(view, g, level, lod::selectLevel(set, size, 0), set.count, size);
    if (collect_ctx.lod.counts) collect_ctx.lod.counts->record(level);
    return level == lod::kCulled ? level : state.drawn(view, g, level, set.count);
}

/**
 * @brief The components whose presence keeps a draw from being kept (MeshPlugin::MeshProxy), one bit each: each turns, picks
 *        or poses the mesh per view or per frame. Read where the walk reads them.
 */
u8 ruledOut(ecs::Registry& registry, Entity entity) {
    return (registry.has<ecs::Billboard>(entity) ? 1u : 0u)
         | (registry.has<ecs::MeshInstances>(entity) ? 2u : 0u)
         | (registry.has<ecs::LODGroup>(entity) ? 4u : 0u)
         | (registry.has<ecs::Impostor>(entity) ? 8u : 0u)
         | (registry.has<ecs::MeshSkin>(entity) ? 16u : 0u)
         | (registry.has<ecs::MeshMorph>(entity) ? 32u : 0u)
         | (registry.has<ecs::LODMember>(entity) ? 64u : 0u)
         | (registry.has<ecs::PathRiders>(entity) ? 128u : 0u);
}

/**
 * @brief The latest tick any of ruledOut's components was written, added or removed at.
 * @details Not PathRiders: they are written for as long as anything runs, and every kept draw would be asked again every frame. Who gives
 *          a mesh a set marks its MeshRenderer.
 */
u32 ruledOutChangedAt(const ecs::Registry& registry) {
    u32 latest = 0;
    for (const u32 t : {registry.lastChangedTick<ecs::Billboard>(), registry.lastChangedTick<ecs::MeshInstances>(),
                        registry.lastChangedTick<ecs::LODGroup>(), registry.lastChangedTick<ecs::Impostor>(),
                        registry.lastChangedTick<ecs::MeshSkin>(), registry.lastChangedTick<ecs::MeshMorph>(),
                        registry.lastChangedTick<ecs::LODMember>()}) {
        if (latest == 0 || (t != 0 && ecs::tickAfter(t, latest))) latest = t;
    }
    return latest;
}
}  // namespace

void MeshPlugin::scheduleSkins(RenderFrameContext& ctx, ecs::Registry& registry, SkinCache& cache) {
    // Every skinned mesh the cache is asked for: a mesh not drawn this frame costs one dispatch, which is cheaper than finding
    // which views will draw it.
    for (const Entity entity : registry.view<ecs::MeshRenderer, ecs::MeshSkin>()) {
        const auto& skin = registry.get<ecs::MeshSkin>(entity);
        const auto usage = static_cast<SkinCacheUsage>(std::clamp(skin.skinCache, 0, 2));
        if (!cache.wants(usage)) continue;
        const auto& renderer = registry.get<ecs::MeshRenderer>(entity);
        if (!renderer.enabled || !renderer.mesh.isValid()) continue;
        const Mesh* resident = ctx.resources.getMesh(renderer.mesh);
        if (!resident || !resident->isDrawable()) continue;
        // A mesh being reshaped by its morph targets is posed in the vertex stage, where the shapes are applied first.
        if (registry.has<ecs::MeshMorph>(entity) && resident->morphTexture != TextureHandle::Invalid) continue;
        const u32 joints = skinPose(registry, entity, *resident, pose_scratch_, warned_bones_);
        if (joints == 0) continue;
        cache.schedule(entity, *resident, pose_scratch_.data(), joints);
    }
}

void MeshPlugin::init(RenderFrameContext& ctx) {
    // A renderer initialized again runs this on a cache that compiled before. The
    // RESOURCES are released, not just forgotten: a shader nobody holds still
    // sits in the pool and keeps its program alive for good.
    for (auto& shader : mesh_shaders_) {
        if (shader.isValid()) ctx.resources.releaseShader(shader);
        shader = {};
    }
    // Only when something WAS ready: a first boot has no readiness to invalidate,
    // and an epoch that moves on it would age every stamp taken before the first
    // frame. What this call means is "what was ready is not any more".
    if (std::any_of(mesh_compiled_.begin(), mesh_compiled_.end(), [](bool c) { return c; })) {
        ctx.render_context.advanceProgramEpoch();
    }
    mesh_compiled_.fill(false);
    mesh_programs_.fill(0);
    for (const auto& [variant, shader] : logarithmic_shaders_) {
        if (shader.isValid()) ctx.resources.releaseShader(shader);
    }
    logarithmic_shaders_.clear();
    for (const auto& [key, shader] : asked_shaders_) {
        if (shader.isValid()) ctx.resources.releaseShader(shader);
    }
    asked_shaders_.clear();
    variant_by_program_.clear();
    // A renderer rebuilt has resources rebuilt under it: nothing derived before is kept.
    proxies_.clear();
    proxy_slot_.clear();
    ++proxy_epoch_;
    forgetResting();
    ++cast_serial_;
    // The base variant now, so a broken shader is a boot-time failure rather than
    // one that waits for the first mesh; the rest compile when a draw asks.
    meshProgram(ctx, 0);
}

/**
 * One permutation of the resident-mesh program, compiled on demand.
 *
 * A vertex layout may only declare attributes its shader consumes, so the
 * geometry's own channels pick half of it; the draw's `lit` picks the other half,
 * and unlit geometry carrying normals still has to declare them.
 */
u32 MeshPlugin::logarithmicDepthProgram(RenderFrameContext& ctx, u32 program) {
    const auto original = variant_by_program_.find(program);
    return original != variant_by_program_.end() ? meshProgram(ctx, original->second, true) : 0;
}

u32 MeshPlugin::meshProgram(RenderFrameContext& ctx, u32 variant, bool logarithmic, const MeshDrawAsk& ask) {
    const bool normals = (variant & 1u) != 0, lit = (variant & 2u) != 0;
    const bool normalMapped = (variant & 4u) != 0, skinned = (variant & 8u) != 0;
    const bool depthOnly = (variant & 16u) != 0, envMapped = (variant & 32u) != 0;
    const bool lightmapped = (variant & 64u) != 0, weightHeat = (variant & 128u) != 0;
    const bool gbuffer = (variant & 256u) != 0, motion = (variant & 512u) != 0;
    const bool tangents = (variant & 1024u) != 0, direct = (variant & 2048u) != 0;
    const bool mobile = (variant & MESH_VARIANT_MOBILE) != 0;
    const bool scenePrepass = (variant & MESH_VARIANT_PREPASS) == MESH_VARIANT_PREPASS;
    const bool surfaceOnly = !scenePrepass && (variant & MESH_VARIANT_SURFACE) != 0;
    const bool colour = !logarithmic && !depthOnly && !motion && !surfaceOnly;
    const auto language = ctx.resources.preferredShaderLanguage();
    const bool heightFog = colour && (ask.fog == SceneFogDraw::HeightVertex || ask.fog == SceneFogDraw::HeightPixel);
    const bool unlit = colour && mobile && lit && !ask.directLight;
    const bool simpleBaked = unlit && ask.simpleBaked && lightmapped && normals && !gbuffer;
    const bool asked = heightFog || unlit;
    const u64 askedKey = variant | (heightFog ? static_cast<u64>(ask.fog) << 32 : 0ull) | (unlit ? 1ull << 40 : 0ull) | (simpleBaked ? 1ull << 41 : 0ull)
        | (heightFog && language == GfxShaderLanguage::WGSL ? static_cast<u64>(ask.fogCovers) << 42 : 0ull);
    if (logarithmic) {
        if (depthOnly && !scenePrepass) return 0;
        const auto existing = logarithmic_shaders_.find(variant);
        if (existing != logarithmic_shaders_.end()) {
            const Shader* shader = ctx.resources.getShader(existing->second);
            return shader && shader->isValid() ? shader->getProgramId() : 0;
        }
    } else if (asked) {
        const auto existing = asked_shaders_.find(askedKey);
        if (existing != asked_shaders_.end()) {
            const Shader* shader = ctx.resources.getShader(existing->second);
            return shader && shader->isValid() ? shader->getProgramId() : 0;
        }
    } else {
        if (mesh_compiled_[variant]) return mesh_programs_[variant];
        mesh_compiled_[variant] = true;
    }
    // Record which variant needed a late compile so a missed prewarm can be traced to its key.
    ++compiled_this_frame_;
    ++programs_built_;
    last_compiled_variant_ = variant;

    std::vector<std::string> features;
    if (normals) features.emplace_back("MESH_NORMALS");
    if (lit) features.emplace_back("LIT");
    if (normalMapped) features.emplace_back("NORMAL_MAP");
    if (skinned) features.emplace_back("SKINNED");
    if (lightmapped) features.emplace_back("MESH_LIGHTMAP");
    // Only where its vertex stage writes the tangent varying (lit, and not a depth pass): a fragment that declares one it lacks fails to link.
    if (tangents && normals && lit && !depthOnly) features.emplace_back("MESH_TANGENTS");
    if (weightHeat) features.emplace_back("WEIGHT_HEAT");
    if (depthOnly) features.emplace_back(scenePrepass ? "ES_SCENE_DEPTH" : "SHADOW_DEPTH");
    if (motion) features.emplace_back("ES_VELOCITY");
    // Resident geometry owns its texture slots, so it is the vertex source that can
    // carry a shadow map and a reflection — the batch stream's are a per-vertex
    // merge product, and a sampler pinned there would read someone's sprite.
    else if (lit) {
        features.emplace_back("ES_RECEIVE_SHADOW");
        if (envMapped) features.emplace_back("ES_ENV_MAP");
        // Resident geometry's world position is the real one whether or not it
        // carries normals: two separate facts, and reading a light's distance in
        // the plane on a surface that HAS depth is the 2D convention misapplied.
        features.emplace_back("ES_SURFACE_3D");
    }
    // After the receiving features, not between them and the `else` they hang from: a lit draw that writes the
    // surface record still receives shadows and reflections.
    if (gbuffer) features.emplace_back("ES_GBUFFER");
    if (logarithmic) features.emplace_back("ES_LOG_SCENE_DEPTH");
    // The surface pass's program: the G-buffer's outputs, the lighting taken out (see MaterialStore::meshProgram).
    if (surfaceOnly) features.emplace_back("ES_SURFACE_ONLY");
    if (direct) features.emplace_back("ES_LIGHT_DIRECT");
    if (mobile && lit && !surfaceOnly) features.emplace_back("ES_LIGHT_MOBILE");
    if (unlit) features.emplace_back("ES_NO_DIRECT_LIGHT");
    if (simpleBaked) features.emplace_back("ES_BAKED_SIMPLE");
    if (heightFog) pushHeightFogFeatures(features, ask.fog, ask.fogCovers, language);

    // Authored as mesh.esshader, WGSL twin included. Its vertex stage is the one
    // that reads a model matrix, which is what lets the vertices stay local.
    const auto target = ctx.resources.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::MESH);
    auto compile = [&](std::vector<std::string> features) -> u32 {
        const bool normalMapped = std::find(features.begin(), features.end(), "NORMAL_MAP")
                                != features.end();
        resource::ShaderHandle& handle = logarithmic ? logarithmic_shaders_[variant]
            : asked ? asked_shaders_[askedKey] : mesh_shaders_[variant];
        handle = ctx.resources.createShaderWithBindings(
            resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", features, target),
            resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", features, target),
            {}, ctx.resources.preferredShaderLanguage(), ctx.resources.deferLinks() && !compile_in_place_);
        Shader* shader = ctx.resources.getShader(handle);
        if (!shader || !shader->isValid()) return 0;
        if (shader->language() == GfxShaderLanguage::GLSL_ES300) {
            // After it links: at once, or (where shaders are not waited for) when a draw first needs it.
            shader->whenLinked([normalMapped](Shader& s) {
                s.bind();
                // A depth-only variant has no colour texture to seed.
                if (s.hasUniform("u_texture")) s.setUniform("u_texture", 0);
                // Slot 1 is where a draw's own second texture is bound (see pushBatchDraw).
                if (normalMapped) s.setUniform("u_normalMap", 1);
                s.unbind();
            });
        }
        return shader->getProgramId();
    };
    const u32 program = compile(features);
    if (asked) {
        if (program != 0) variant_by_program_.emplace(program, variant);
        if (program != 0 && heightFog && ctx.materials && language == GfxShaderLanguage::WGSL) ctx.materials->markHeightFogProgram(program);
    } else if (!logarithmic) {
        mesh_programs_[variant] = program;
        if (program != 0) variant_by_program_.emplace(program, variant);
    }
    // Said to the store the draw list asks, so the pipeline of a draw on this program declares the second output.
    if (gbuffer && program != 0 && ctx.materials) ctx.materials->markGBufferProgram(program, /*albedo=*/true);
    return program;
}

u32 MeshPlugin::previewProgram(RenderFrameContext& ctx, u32 variant) {
    // What the vertex source needs, and nothing that shades: normals (1), skinning (8) and the bake (64) stay; lighting (2),
    // normal maps (4), reflections (32), tangents (1024) and direct light (2048) go, and so does the surface record (256): a
    // colour program never writes it, the surface pass does. A depth or motion variant is never previewed.
    const u32 preview = variant & (1u | 8u | 64u);
    if (mesh_compiled_[preview]) return mesh_programs_[preview];
    compile_in_place_ = true;
    const u32 program = meshProgram(ctx, preview);
    compile_in_place_ = false;
    return program;
}

/// Whether the entity's draw reads a lightmap: what its instance record says (v_lightmap.z).
static bool drawsLightmap(const RenderFrameContext& ctx, const ecs::Registry& registry, Entity entity) {
    const auto* baked = registry.tryGet<ecs::MeshLightmap>(entity);
    return baked && ctx.resources.getTexture(baked->lightmap) && baked->scaleOffset.x > 0.0f;
}

/// The Stationary lights a lightmapped draw follows, in the run such a draw reads no irradiance from (bakedLamps in the lit header).
static void bakedLampRun(const RenderFrame& frame, const ecs::MeshLightmap& baked, ProbeConstants& run) {
    constexpr usize kLamps = 6;
    const usize count = std::min({baked.lamps.size(), baked.lampPeaks.size(), kLamps});
    run.irradiance[0].y = static_cast<f32>((count + 2) / 3);
    for (usize i = 0; i < count; ++i) {
        run.irradiance[1 + i] = glm::vec4(frame.bakedLampLight(baked.lamps[i]) * baked.lampPeaks[i], 0.0f);
    }
    run.irradiance[7] = baked.lampPatches;
}

static MaterialStore::MeshSceneLighting meshSceneLightingFor(const RenderFrameContext& ctx) {
    MaterialStore::MeshSceneLighting lighting;
    if (!ctx.frame) return lighting;
    lighting.shadowAtlas = ctx.shadow_texture_id || ctx.frame->meshShadowsRequested();
    lighting.waterSun = ctx.frame->waterSunPossible();
    lighting.positionalLights = ctx.frame->positionalLightsPossible();
    lighting.fog = ctx.frame->sceneFogDraw();
    return lighting;
}

RenderPrewarmResult MeshPlugin::prewarmFacts(RenderFrameContext& ctx,
                                             const MeshProgramFacts* facts, u32 count,
                                             bool shadowPasses, bool residentGeometry) {
    RenderPrewarmResult out;
    const u32 materialsBefore = ctx.materials ? ctx.materials->builtVariantCount() : 0;
    const bool envMapped = ctx.environment_texture_id != 0;
    for (u32 i = 0; i < count; ++i) {
        // Match collection. A material can supply the colour program, but a shadow
        // map still needs its own depth variant.
        u32 materialProgram = 0;
        if (facts[i].materialId != 0 && ctx.materials) {
            MaterialStore::MeshSceneLighting lighting = meshSceneLightingFor(ctx);
            lighting.shadowAtlas |= shadowPasses;
            ++out.materialAsks;
            out.addMaterialKey(RenderPrewarmResult::materialKey(
                facts[i].materialId, facts[i].hasNormals, facts[i].skinned, envMapped,
                facts[i].lightmapped, facts[i].tangents));
            materialProgram = ctx.materials->meshProgram(facts[i].materialId, ctx.resources, facts[i].hasNormals,
                facts[i].skinned, envMapped, facts[i].lightmapped, false, facts[i].tangents, false, facts[i].opaque,
                false, true, false, lighting, facts[i].uv1);
        }
        const auto readyStock = [&](bool shadowDepth) {
            const u32 variant = meshVariantFrom(facts[i], envMapped, shadowDepth, ctx.lighting_direct, false, false, ctx.lighting_mobile);
            ++out.asks;
            if (out.addKey(variant)) ++out.uniqueKeys;
            if (!mesh_compiled_[variant]) ++out.compiles;
            meshProgram(ctx, variant, false, {.fog = shadowDepth || !ctx.frame ? SceneFogDraw::Distance : ctx.frame->sceneFogDraw()});
        };
        if (!materialProgram) readyStock(false);
        if (shadowPasses && residentGeometry) readyStock(true);
    }
    if (ctx.materials) {
        out.materialCompiles = ctx.materials->builtVariantCount() - materialsBefore;
    }
    compiled_this_frame_ = 0;
    return out;
}

RenderPrewarmResult MeshPlugin::prewarmDocument(RenderFrameContext& ctx,
                                                const MeshDocumentRecord* rows, u32 count,
                                                bool shadowPasses) {
    std::vector<MeshProgramFacts> facts;
    facts.reserve(count);
    bool anyResident = false;
    for (u32 i = 0; i < count; ++i) {
        if (rows[i].meshHandle == 0) continue;
        anyResident = anyResident
                   || ctx.resources.getMesh(resource::MeshHandle(rows[i].meshHandle)) != nullptr;
        facts.push_back(meshFactsFromDocument(ctx, rows[i], warned_bones_));
    }
    return prewarmFacts(ctx, facts.data(), static_cast<u32>(facts.size()), shadowPasses,
                        anyResident);
}

RenderPrewarmResult MeshPlugin::prewarm(RenderFrameContext& ctx, ecs::Registry& registry,
                                        const Entity* entities, u32 count, bool shadowPasses) {
    std::vector<MeshProgramFacts> facts;
    facts.reserve(count);
    bool anyResident = false;
    for (u32 i = 0; i < count; ++i) {
        const Entity entity = entities[i];
        const auto* mesh = registry.tryGet<ecs::MeshRenderer>(entity);
        if (!mesh || !mesh->enabled) continue;
        if (mesh->indices.empty() && !mesh->mesh.isValid()) continue;
        const Mesh* resident = mesh->mesh.isValid() ? ctx.resources.getMesh(mesh->mesh) : nullptr;
        anyResident = anyResident || resident != nullptr;
        facts.push_back(
            meshFactsFromEntity(ctx, registry, entity, *mesh, resident, warned_bones_));
    }
    return prewarmFacts(ctx, facts.data(), static_cast<u32>(facts.size()), shadowPasses,
                        anyResident);
}

MeshPlugin::Pose* MeshPlugin::poseOf(const RenderFrameContext& ctx, Entity entity, MeshProxy* kept, bool make) {
    const u64 key = poseKey(ctx, entity);
    if (kept && kept->pose && kept->poseKey == key && kept->poseGeneration == pose_generation_) return kept->pose;
    Pose* pose = nullptr;
    if (make) {
        pose = &poses_[key];
    } else {
        const auto found = poses_.find(key);
        if (found != poses_.end()) pose = &found->second;
    }
    if (kept && pose) {
        kept->pose = pose;
        kept->poseKey = key;
        kept->poseGeneration = pose_generation_;
    }
    return pose;
}

void MeshPlugin::trackPose(Pose& pose, const RenderFrameContext& ctx, const glm::mat4& model,
                           const std::vector<glm::mat4>* bones, const glm::mat4* rested, f64 clock) {
    // Last frame's, when the view drew this mesh last frame; otherwise it has no past worth following, and
    // standing where it stands says "did not move".
    const bool continued = pose.frame != 0 && pose.frame + 1 == ctx.motion_frame;
    if (continued) {
        // Where it was drawn from the origin of the frame before, as it is placed from the origin now.
        pose.previous = modelFromOrigin(pose.current, pose.origin);
        pose.bonesPrevious = pose.bonesCurrent;
        for (glm::mat4& bone : pose.bonesPrevious) bone = modelFromOrigin(bone, pose.origin);
        pose.clockPrevious = pose.clockCurrent;
    } else if (pose.frame != ctx.motion_frame) {
        pose.previous = rested ? *rested : model;
        if (bones) pose.bonesPrevious = *bones;
        else pose.bonesPrevious.clear();
        pose.clockPrevious = clock;
    }
    pose.current = model;
    pose.clockCurrent = clock;
    if (bones) pose.bonesCurrent = *bones;
    else pose.bonesCurrent.clear();
    pose.frame = ctx.motion_frame;
    pose.origin = renderOrigin();
}

void MeshPlugin::addMover(Entity entity) {
    const u32 index = entity.index();
    if (index >= mover_at_.size()) mover_at_.resize(static_cast<usize>(index) + 1, 0);
    movers_.push_back(entity);
    mover_at_[index] = static_cast<u32>(movers_.size());
    mover_view_dirty_ = true;
    ++movers_added_;
}

void MeshPlugin::clearMovers() {
    for (const Entity e : movers_) mover_at_[e.index()] = 0;
    movers_.clear();
    mover_view_dirty_ = true;
}

bool MeshPlugin::dropStillMovers() {
    constexpr u32 kStillLooks = 240;
    bool dropped = false;
    for (usize i = 0; i < movers_.size();) {
        const Entity e = movers_[i];
        const u32 index = e.index();
        const u64 seen = index < cast_changed_at_.size() ? cast_changed_at_[index] : 0;
        const bool same = static_cast<u32>(seen >> 32) == e.id();
        if (same && cast_look_ - static_cast<u32>(seen) < kStillLooks) { ++i; continue; }
        mover_at_[index] = 0;
        movers_[i] = movers_.back();
        movers_.pop_back();
        if (i < movers_.size()) mover_at_[movers_[i].index()] = static_cast<u32>(i + 1);
        dropped = true;
    }
    mover_view_dirty_ |= dropped;
    return dropped;
}

bool MeshPlugin::castHeldInputs(u64& key) const {
    key = cast_held_key_;
    return cast_held_vouched_;
}

bool MeshPlugin::castInputs(RenderFrameContext& ctx, ecs::Registry& registry, u64& key) {
    const u32 now = registry.beginChangeRead();
    if (++cast_look_ == 0) cast_look_ = 1;
    u32 why = 0;
    bool heldMoved = false;
    if (registry.entitySetId() != cast_registry_) {
        why |= 1u;
        clearMovers();
        cast_changed_at_.clear();
    }
    if (registry.activityEpoch() != cast_activity_) why |= 2u;
    if (why == 0) {
        const u32 since = cast_tick_;
        if (registry.anyChangedSince<ecs::MeshRenderer>(since)) why |= 4u;
        if (registry.anyChangedSince<ecs::MeshSkin>(since) || registry.anyChangedSince<ecs::MeshMorph>(since)) why |= 8u;
        if (registry.anyChangedSince<ecs::MeshInstances>(since) || registry.anyChangedSince<ecs::LODGroup>(since)
            || registry.anyChangedSince<ecs::Billboard>(since) || registry.anyChangedSince<ecs::Impostor>(since)
            || registry.anyChangedSince<ecs::MeshLightmap>(since) || registry.anyChangedSince<ecs::LODMember>(since)) {
            why |= 16u;
        }
        if (why == 0 && registry.countOf<ecs::MeshSkin>() > 0 && registry.anyChangedSince<ecs::Transform>(since)) {
            // Skinned meshes move by joints, so each is its own mover whenever anything moves; other casters stay held.
            auto skins = registry.view<ecs::MeshSkin, ecs::MeshRenderer>();
            for (Entity e : skins) {
                const auto& mesh = skins.get<ecs::MeshRenderer>(e);
                if (!mesh.castShadows && !ctx.rainCover && !ctx.causticReceivers) continue;
                why |= 64u;
                const u32 index = e.index();
                if (index >= cast_changed_at_.size()) cast_changed_at_.resize(static_cast<usize>(index) + 1, 0);
                cast_changed_at_[index] = (static_cast<u64>(e.id()) << 32) | cast_look_;
                if (!isMover(e)) {
                    addMover(e);
                    heldMoved = true;
                }
            }
        }
        if ((why == 0 || why == 64u) && registry.countOf<ecs::PathRiders>() > 0) {
            // Path traffic runs on for as long as its clock does, and nothing about it says whether it has just stopped.
            registry.anyChangedSinceWhere<ecs::PathRiders>(since, [&](Entity e) {
                const ecs::MeshRenderer* mesh = registry.tryGet<ecs::MeshRenderer>(e);
                if (!mesh || (!mesh->castShadows && !ctx.rainCover && !ctx.causticReceivers)) return false;
                why |= 64u;
                const u32 index = e.index();
                if (index >= cast_changed_at_.size()) cast_changed_at_.resize(static_cast<usize>(index) + 1, 0);
                cast_changed_at_[index] = (static_cast<u64>(e.id()) << 32) | cast_look_;
                if (!isMover(e)) {
                    addMover(e);
                    heldMoved = true;
                }
                return false;
            });
        }
        if (why == 0 || why == 64u) {
            constexpr u32 kRecentLooks = 8;
            registry.anyChangedSinceWhere<ecs::Transform>(since, [&](Entity e) {
                // A mesh that casts nothing moves no shadow: a field of drifting rocks beside one ship that casts left her
                // shadow drawn again every frame. Rain cover and the caustic receiver maps draw what does not cast too,
                // so there every mesh counts.
                const ecs::MeshRenderer* mesh = registry.tryGet<ecs::MeshRenderer>(e);
                if (!mesh || (!mesh->castShadows && !ctx.rainCover && !ctx.causticReceivers)) return false;
                why |= 64u;
                const u32 index = e.index();
                if (index >= cast_changed_at_.size()) cast_changed_at_.resize(static_cast<usize>(index) + 1, 0);
                const u64 seen = cast_changed_at_[index];
                const bool recent = static_cast<u32>(seen >> 32) == e.id() && cast_look_ - static_cast<u32>(seen) <= kRecentLooks;
                cast_changed_at_[index] = (static_cast<u64>(e.id()) << 32) | cast_look_;
                if (isMover(e)) return false;
                heldMoved = true;
                if (recent) addMover(e);
                return false;
            });
        }
    }
    if (why & 7u) {
        // Take the superset of possible casters. A material that makes a previously
        // culled mesh reach the frustum must invalidate the lists as well.
        cast_materials_.clear();
        auto meshes = registry.view<ecs::MeshRenderer>();
        for (Entity entity : meshes) {
            const auto& mesh = meshes.get(entity);
            if (mesh.castShadows && mesh.material != 0) cast_materials_.push_back(mesh.material);
        }
        std::sort(cast_materials_.begin(), cast_materials_.end());
        cast_materials_.erase(std::unique(cast_materials_.begin(), cast_materials_.end()), cast_materials_.end());
    }
    if ((why & 63u) || heldMoved) ++cast_held_serial_;
    if (!movers_.empty() && cast_look_ % 60 == 0 && dropStillMovers()) ++cast_held_serial_;
    if (registry.countOf<ecs::LODGroup>() > 0 || registry.countOf<ecs::LODMember>() > 0) why |= 128u;
    ES_PROFILE_COUNTER("render.mesh.castChanged", why);
    ES_PROFILE_COUNTER("render.mesh.castMovers", static_cast<u32>(movers_.size()));
    if (why & 127u) ++cast_serial_;
    cast_registry_ = registry.entitySetId();
    cast_activity_ = registry.activityEpoch();
    cast_tick_ = now;
    cast_held_vouched_ = false;
    if (registry.countOf<ecs::LODGroup>() > 0 || registry.countOf<ecs::LODMember>() > 0) return false;

    u64 h = hash::kFnv64Offset;
    const auto mix = [&h](u64 v) { h = hash::combine(h, v); };
    mix(registry.entitySetId());
    if (ctx.rainCover) {
        // Rain cover can draw transparent non-casters, subject to the material's own depth rules.
        mix(ctx.materials ? ctx.materials->revision() : 0);
    } else {
        mix(cast_materials_.size());
        if (ctx.materials) {
            for (u32 material : cast_materials_) {
                mix(material);
                mix(ctx.materials->revisionOf(material));
            }
        }
    }
    mix(ctx.materials ? ctx.materials->builtVariantCount() : 0);
    mix(ctx.resources.meshesRevision());
    mix(programs_built_);
    mix(ctx.render_context.programEpoch());
    mix(ctx.environment_texture_id != 0 ? 1u : 0u);
    mix(ctx.batch_shader_id);
    mix(ctx.white_texture_id);
    const glm::dvec3 origin = renderOrigin();
    u64 bits[3];
    std::memcpy(bits, &origin, sizeof(bits));
    mix(bits[0]); mix(bits[1]); mix(bits[2]);
    u32 eye[3];
    std::memcpy(eye, &ctx.view_eye, sizeof(eye));
    mix(ctx.has_view_eye ? (static_cast<u64>(eye[0]) << 32 | eye[1]) ^ (static_cast<u64>(eye[2]) << 16) : 0u);
    key = hash::combine(h, cast_serial_);
    cast_held_key_ = hash::combine(hash::combine(h, 0x48454c44ull), cast_held_serial_);
    cast_held_vouched_ = true;
    return true;
}

namespace {

void writePlacementRecord(u8* dst, const glm::mat3& linear, const glm::vec3& origin, const glm::vec4& tint, bool hasNormals) {
    for (u32 row = 0; row < 3; ++row) {
        const glm::vec4 m{linear[0][row], linear[1][row], linear[2][row], origin[row]};
        std::memcpy(dst + (MESH_INSTANCE_TEXEL_MODEL + row) * 16, &m, 16);
    }
    std::memcpy(dst + MESH_INSTANCE_TEXEL_TINT * 16, &tint, 16);
    if (hasNormals) {
        const glm::mat3 nrm = glm::transpose(glm::inverse(linear));
        for (u32 row = 0; row < 3; ++row) std::memcpy(dst + (MESH_INSTANCE_TEXEL_NORMAL + row) * 16, &nrm[row][0], 12);
    }
}

}  // namespace

void MeshPlugin::resetPlacementBounds(MeshProxy& proxy, const ecs::MeshInstances& set,
                                      glm::vec3& localCentre, glm::vec3& localHalf) {
    auto& group = *proxy.placements;
    glm::vec3 lo, hi;
    meshLocalBounds(group.meshes, proxy.bend, lo, hi);
    localCentre = (lo + hi) * 0.5f;
    localHalf = (hi - lo) * 0.5f;
    meshPlacementLocalBounds(set, lo, hi);
    orientedWorldAabb(proxy.position, proxy.rotation, proxy.scale, lo, hi, proxy.boxCentre, proxy.boxHalf);
    const f32 limit = std::numeric_limits<f32>::max();
    group.placementMin = glm::vec3(limit);
    group.placementMax = glm::vec3(-limit);
    group.placementReach = 0.0f;
    group.placementBoundsValid = !group.instances.empty();
}

void MeshPlugin::includePlacementBounds(MeshProxy& proxy, const PlacedInstance& inst) {
    auto& group = *proxy.placements;
    const glm::vec3 minimum = inst.centre - inst.half;
    const glm::vec3 maximum = inst.centre + inst.half;
    group.placementBoundsValid = group.placementBoundsValid && glm::all(glm::lessThanEqual(minimum, maximum));
    group.placementMin = glm::min(group.placementMin, minimum);
    group.placementMax = glm::max(group.placementMax, maximum);
    group.placementReach = std::max(group.placementReach, glm::distance(inst.centre, inst.at) + glm::length(inst.half));
}

bool MeshPlugin::cachedPlacementBounds(const ecs::Registry& registry, Entity entity,
                                      const PlacementMeshes& meshes, f32 bend, glm::vec3& lo, glm::vec3& hi) const {
    const u32 index = entity.index();
    if (registry.changeAuditEnabled() || registry.entitySetId() != proxy_registry_ || renderOrigin() != proxy_origin_
        || index >= proxy_slot_.size() || proxy_slot_[index] == ~0u) return false;
    const MeshProxy& proxy = proxies_[proxy_slot_[index]];
    if (proxy.entity != entity || proxy.epoch != proxy_epoch_ || !proxy.placements || !proxy.placements->placementBoundsValid
        || proxy.placements->meshes != meshes || meshes.levels[0]->revision != proxy.meshRevision || proxy.bend != bend
        || registry.changedSince<ecs::MeshInstances>(entity, proxy.readAt)
        || registry.changedSince<ecs::Transform>(entity, proxy.readAt)) return false;
    for (u32 i = 1; i < 3; ++i) {
        const Mesh* mesh = meshes.levels[i];
        if (mesh && mesh->revision != proxy.placements->standInRevisions[i - 1]) return false;
    }
    lo = proxy.placements->placementMin;
    hi = proxy.placements->placementMax;
    return true;
}

bool MeshPlugin::translatePlacements(MeshProxy& proxy, const ecs::MeshInstances& set, ecs::Transform& transform, u32 now) {
    transform.ensureDecomposed();
    auto& group = *proxy.placements;
    if (!group.placementBoundsValid || group.instances.size() != set.transforms.size() / 16
        || proxy.rotation != transform.worldRotation || proxy.scale != transform.worldScale) return false;
    const glm::vec3 position = rebased(transform);
    const glm::mat4 model = meshPlacementParent(position, proxy.rotation, proxy.scale);
    const glm::mat4 previous = proxy.model();
    if (std::memcmp(&model[0], &previous[0], 3 * sizeof(glm::vec4)) != 0) return false;

    proxy.readAt = now;
    if (std::memcmp(&position, &proxy.position, sizeof(position)) == 0) return true;
    proxy.position = position;
    proxy.modelRows = glm::mat3x4(glm::transpose(model));
    proxy.causticCullView = 0;
    group.recordVersion = TransientBufferPool::newMeshRecordVersion();
    glm::vec3 localCentre, localHalf;
    resetPlacementBounds(proxy, set, localCentre, localHalf);
    const bool centred = localCentre == glm::vec3(0.0f);
    const glm::mat3 parentLinear(model);
    const glm::vec3 parentOrigin(model[3]);
    for (usize i = 0; i < group.instances.size(); ++i) {
        const f32* r = set.transforms.data() + i * 16;
        const glm::vec3 translation(r[3], r[7], r[11]);
        PlacedInstance& inst = group.instances[i];
        inst.at = parentLinear * translation + parentOrigin;
        inst.centre = centred ? inst.at : placement_bounds::placementCentre(
            placement_bounds::placementLinear(parentLinear, r), inst.at, localCentre);
        includePlacementBounds(proxy, inst);
        u8* dst = group.records.data() + i * MESH_INSTANCE_STRIDE;
        for (u32 row = 0; row < 3; ++row) {
            std::memcpy(dst + (MESH_INSTANCE_TEXEL_MODEL + row) * 16 + 12, &inst.at[row], sizeof(f32));
        }
    }
    return true;
}

void MeshPlugin::deriveProxy(RenderCollectContext& collect, MeshProxy& proxy, Entity entity, const ecs::MeshRenderer& mesh,
                             ecs::Transform& transform, u8 present, u32 now) {
    auto& ctx = collect.frame_context;
    proxy = MeshProxy{};
    proxy.entity = entity;
    proxy.readAt = now;
    proxy.presentAt = now;
    proxy.epoch = proxy_epoch_;
    proxy.present = present;
    proxy.resident = mesh.mesh.isValid() ? ctx.resources.getMesh(mesh.mesh) : nullptr;
    proxy.meshStore = ctx.resources.meshesRevision();
    proxy.meshRevision = proxy.resident ? proxy.resident->revision : 0;
    proxy.materialStore = ctx.materials ? ctx.materials->revision() : 0;
    proxy.material = mesh.material != 0 && ctx.materials ? ctx.materials->find(mesh.material) : nullptr;
    proxy.materialRevision = proxy.material ? proxy.material->revision : 0;
    const ecs::MeshInstances* set = present == 2u ? collect.registry.tryGet<ecs::MeshInstances>(entity) : nullptr;
    proxy.kept = (present == 0 || set != nullptr) && proxy.resident != nullptr && mesh.parallax == glm::vec2(1.0f);
    if (!proxy.kept) return;
    transform.ensureDecomposed();
    proxy.position = rebased(transform);
    proxy.rotation = transform.worldRotation;
    proxy.scale = transform.worldScale;
    proxy.bend = proxy.material ? ctx.materials->vertexBounds(mesh.material) : 0.0f;
    proxy.depthTested = mesh.opaque || (proxy.material && proxy.material->depthTest);
    const glm::mat4 entityModel = meshPlacementParent(proxy.position, proxy.rotation, proxy.scale);
    proxy.modelRows = glm::mat3x4(glm::transpose(entityModel));
    if (!set && proxy.resident->hasNormals) {
        proxy.normalRows = glm::mat3x4(glm::transpose(glm::inverse(glm::mat3(entityModel))));
    }
    proxy.facts = meshFactsFromEntity(ctx, collect.registry, entity, mesh, proxy.resident, warned_bones_, false);
    if (!set) {
        const glm::vec3 padding(proxy.bend);
        orientedWorldAabb(proxy.position, proxy.rotation, proxy.scale, proxy.resident->localMin - padding,
                          proxy.resident->localMax + padding, proxy.boxCentre, proxy.boxHalf);
        return;
    }
    proxy.placements = std::make_unique<MeshProxy::Placements>();
    auto& group = *proxy.placements;
    group.meshes = placementMeshes(ctx.resources, *proxy.resident, *set);
    for (u32 i = 1; i < 3; ++i) {
        if (const Mesh* mesh = group.meshes.levels[i]) group.standInRevisions[i - 1] = mesh->revision;
    }
    const glm::mat3 entityLinear(entityModel);
    const u32 count = static_cast<u32>(set->transforms.size() / 16);
    group.instances.resize(count);
    group.placementGrow = 0.0f;
    group.records.assign(static_cast<usize>(count) * MESH_INSTANCE_STRIDE, 0);
    group.recordVersion = TransientBufferPool::newMeshRecordVersion();
    group.key = group.recordVersion;
    glm::vec3 localCentre, localHalf;
    resetPlacementBounds(proxy, *set, localCentre, localHalf);
    const bool centred = localCentre == glm::vec3(0.0f);
    const glm::vec3 parentOrigin(entityModel[3]);
    for (u32 i = 0; i < count; ++i) {
        const f32* r = set->transforms.data() + static_cast<usize>(i) * 16;
        PlacedInstance& inst = group.instances[i];
        const glm::vec3 translation(r[3], r[7], r[11]);
        const glm::mat3 linear = placement_bounds::placementLinear(entityLinear, r);
        inst.at = entityLinear * translation + parentOrigin;
        inst.centre = centred ? inst.at : placement_bounds::placementCentre(linear, inst.at, localCentre);
        inst.half = placement_bounds::placementHalf(linear, localHalf);
        includePlacementBounds(proxy, inst);
        inst.radius = glm::length(inst.half);
        inst.grow = std::sqrt(std::max({r[0] * r[0] + r[4] * r[4] + r[8] * r[8], r[1] * r[1] + r[5] * r[5] + r[9] * r[9],
                                        r[2] * r[2] + r[6] * r[6] + r[10] * r[10]}));
        group.placementGrow = std::max(group.placementGrow, inst.grow);
        u8* dst = group.records.data() + static_cast<usize>(i) * MESH_INSTANCE_STRIDE;
        const glm::vec4 tint = mesh.color * glm::vec4(r[12], r[13], r[14], r[15]);
        writePlacementRecord(dst, linear, inst.at, tint, proxy.resident->hasNormals);
    }
}

MeshPlugin::MeshProxy* MeshPlugin::retain(RenderCollectContext& collect, Entity entity, const ecs::MeshRenderer& mesh,
                                        ecs::Transform& transform, const ProxyRead& read) {
    auto& registry = collect.registry;
    auto& ctx = collect.frame_context;
    const u32 index = entity.index();
    if (index >= proxy_slot_.size()) proxy_slot_.resize(static_cast<usize>(index) + 1, ~0u);
    u32& slot = proxy_slot_[index];
    if (slot == ~0u) {
        slot = static_cast<u32>(proxies_.size());
        proxies_.emplace_back();
    }
    MeshProxy& proxy = proxies_[slot];

    const u32 seen = proxy.readAt;
    // When the whole pool is as the proxy last saw it, there is no per-entity stamp to look up.
    bool stale = proxy.entity != entity || proxy.epoch != proxy_epoch_
              || (ecs::tickAfter(read.meshChangedAt, seen) && registry.changedSince<ecs::MeshRenderer>(entity, seen))
              || (proxy.placements && ecs::tickAfter(read.placementsChangedAt, seen)
                  && registry.changedSince<ecs::MeshInstances>(entity, seen));
    const ecs::MeshInstances* set = nullptr;
    const u64 meshes = ctx.resources.meshesRevision();
    if (!stale && meshes != proxy.meshStore) {
        // ResourceManager stamps creation, modification and removal of meshes.
        const Mesh* resident = mesh.mesh.isValid() ? ctx.resources.getMesh(mesh.mesh) : nullptr;
        stale = resident != proxy.resident || (resident && resident->revision != proxy.meshRevision);
        if (!stale && proxy.placements) {
            set = registry.tryGet<ecs::MeshInstances>(entity);
            stale = !set;
            if (set) {
                const PlacementMeshes levels = placementMeshes(ctx.resources, *resident, *set);
                stale = levels != proxy.placements->meshes;
                for (u32 i = 1; !stale && i < 3; ++i) {
                    const Mesh* mesh = levels.levels[i];
                    stale = mesh && mesh->revision != proxy.placements->standInRevisions[i - 1];
                }
            }
        }
        if (!stale) proxy.meshStore = meshes;
    }
    const u64 store = ctx.materials ? ctx.materials->revision() : 0;
    if (!stale && store != proxy.materialStore) {
        const MaterialRecord* material = mesh.material != 0 && ctx.materials ? ctx.materials->find(mesh.material) : nullptr;
        stale = material != proxy.material || (material && material->revision != proxy.materialRevision);
        if (!stale) proxy.materialStore = store;
    }
    // The presence bits cover placement additions and removals too. Stable proxies do not need to look up the placement component.
    u8 present = proxy.present;
    bool looked = false;
    if (!stale && read.rulesChangedAt != 0 && ecs::tickAfter(read.rulesChangedAt, proxy.presentAt)) {
        present = ruledOut(registry, entity);
        looked = true;
        stale = present != proxy.present;
        proxy.presentAt = read.now;
    }
    const bool moved = !stale && ecs::tickAfter(read.transformChangedAt, seen)
        && registry.changedSince<ecs::Transform>(entity, seen);
    if (moved && proxy.placements && !set) set = registry.tryGet<ecs::MeshInstances>(entity);
    if (moved && set && translatePlacements(proxy, *set, transform, read.now)) {
        ++proxies_built_;
    } else if (stale || moved) {
        deriveProxy(collect, proxy, entity, mesh, transform, looked ? present : ruledOut(registry, entity), read.now);
        ++proxies_built_;
    } else if (proxy.kept) {
        proxy.readAt = read.now;
        ++proxies_kept_;
        // With the change audit on, what is kept is checked against what the components derive now: a difference is a write
        // that nothing stamped, and a draw that stands where the entity no longer does.
        if (registry.changeAuditEnabled()) {
            MeshProxy fresh;
            deriveProxy(collect, fresh, entity, mesh, transform, ruledOut(registry, entity), read.now);
            // By bits: a mesh scaled to nothing has a normal matrix of NaN, which equals nothing, itself included, though
            // the same inputs give the same bits.
            const auto bits = [](const auto& a, const auto& b) { return std::memcmp(&a, &b, sizeof(a)) == 0; };
            const auto samePlacements = [&](const MeshProxy::Placements* a, const MeshProxy::Placements* b) {
                if (!a || !b) return a == b;
                return a->meshes == b->meshes && a->records == b->records
                    && a->placementBoundsValid == b->placementBoundsValid
                    && bits(a->placementMin, b->placementMin) && bits(a->placementMax, b->placementMax)
                    && a->instances.size() == b->instances.size()
                    && (a->instances.empty()
                        || std::memcmp(a->instances.data(), b->instances.data(), a->instances.size() * sizeof(PlacedInstance)) == 0);
            };
            const bool same = fresh.kept && fresh.resident == proxy.resident && fresh.material == proxy.material
                && bits(fresh.position, proxy.position) && bits(fresh.rotation, proxy.rotation) && bits(fresh.scale, proxy.scale)
                && bits(fresh.boxCentre, proxy.boxCentre) && bits(fresh.boxHalf, proxy.boxHalf) && bits(fresh.modelRows, proxy.modelRows)
                && bits(fresh.normalRows, proxy.normalRows) && bits(fresh.bend, proxy.bend) && fresh.depthTested == proxy.depthTested
                && fresh.facts.hasNormals == proxy.facts.hasNormals && fresh.facts.lit == proxy.facts.lit
                && fresh.facts.skinned == proxy.facts.skinned && fresh.facts.lightmapped == proxy.facts.lightmapped
                && fresh.facts.tangents == proxy.facts.tangents && fresh.facts.opaque == proxy.facts.opaque
                && fresh.facts.materialId == proxy.facts.materialId
                && samePlacements(fresh.placements.get(), proxy.placements.get());
            if (!same) {
                ++proxies_stale_total_;
                if (!warned_stale_) {
                    warned_stale_ = true;
                    ES_LOG_WARN("change audit: a kept mesh draw (entity {}) is not what its components derive now - something it"
                                " is derived from changed without a stamp or a revision", entity.index());
                }
                proxy = std::move(fresh);
            }
        }
    }
    return proxy.kept ? &proxy : nullptr;
}

namespace {
/**
 * @brief The card an impostor draws: the picture taken nearest this view's direction to the object, on a square facing that way.
 *
 * @details The card is turned as its picture was taken, in the object's own space: from the frame's direction, with that picture's
 *          up. A view between two frames sees the card a few degrees off square, which is the price of not blending two pictures.
 *          Every impostor sharing an atlas shares this key but for its depth, so a crowd of them merges into a few draws.
 */
void emitImpostorCard(RenderCollectContext& collect, const RenderFrame::ImpostorAtlas& atlas, const ecs::MeshRenderer& mesh,
                      Entity entity, const glm::vec3& centre, f32 localRadius, const glm::quat& rotation,
                      const glm::vec3& scale, u32 program) {
    const glm::vec4 eye = collect.camera.eye;
    glm::vec3 toward = eye.w > 0.5f ? glm::vec3(eye) - centre : glm::vec3(eye);
    if (glm::dot(toward, toward) < 1e-12f) return;
    const auto [frame, right, up] = impostor::cardFrame(toward, rotation, scale, localRadius, atlas.frames);
    const f32 n = static_cast<f32>(atlas.frames);
    const f32 u0 = static_cast<f32>(frame.x) / n, u1 = static_cast<f32>(frame.x + 1u) / n;
    const f32 v0 = static_cast<f32>(frame.y) / n, v1 = static_cast<f32>(frame.y + 1u) / n;
    const BatchVertex quad[4] = {
        {centre - right - up, 0xFFFFFFFFu, {u0, v0}},
        {centre + right - up, 0xFFFFFFFFu, {u1, v0}},
        {centre + right + up, 0xFFFFFFFFu, {u1, v1}},
        {centre - right + up, 0xFFFFFFFFu, {u0, v1}},
    };
    // An opaque mesh still owns scene depth at distance: clip the empty atlas corners before writing it, so
    // fog and other depth readers see the surface behind the silhouette. A translucent mesh was baked over
    // transparent black, so its atlas already holds RGB times coverage.
    const bool cutout = mesh.opaque && program != 0;
    BatchDrawKey key{
        .stage = cutout ? RenderStage::Opaque : RenderStage::Transparent,
        .layer = mesh.layer,
        .shaderId = program ? program : collect.frame_context.batch_shader_id,
        .blend = cutout ? BlendMode::None : BlendMode::PremultipliedAlpha,
        .textureId = atlas.texture,
        .depth = collect.camera.viewDepth(centre),
        .y = centre.y,
        .entity = entity,
        .type = RenderType::Mesh,
    };
    key.depthTest = true;
    key.depthWrite = cutout;
    appendQuad(collect.buffer_pool, collect.draw_list, collect.clip_state, quad, key);
}

/**
 * @brief MeshInstances placements as one instanced draw per level, culled by distance from the scene camera
 * (also for shadows) and frustum.
 */
/**
 * @brief How close the nearest drawn placement of a MeshInstances came, as its size over its distance.
 *
 * @details What the texture streamer needs to know of a set of placements is the one that asks the most texture: the
 *          largest of (how big it is) / (how far the nearest point of it is), over the placements a view drew, kept
 *          apart for each mesh since each holds its own texture density. Zero where none was drawn or no eye is known.
 */
using PlacementReach = std::array<f32, 3>;

/** @brief A side no texture reaches: what a surface asks for when it cannot say how much it needs. */
constexpr f32 kWholeTexture = 1.0e9f;

/**
 * @brief The texels across a texture needs where a surface of `uvDensity` is seen at `sizeOverDistance`: a texel about a pixel.
 *
 * @details One sum for a single mesh and for each set of placements, using the view's shared projection scale.
 *          Orthographic projection uses size alone, with the distance term set to one.
 */
f32 textureSideFor(f32 pixelsPerUnit, f32 sizeOverDistance, f32 uvDensity) {
    if (!(sizeOverDistance > 0.0f)) return 0.0f;
    // Drawn, but with no density to say how much of a texture it holds: it asks for the whole file. Asking for nothing left a
    // texture that started small at its start size for as long as it was on screen.
    if (!(uvDensity > 0.0f)) return kWholeTexture;
    return pixelsPerUnit * sizeOverDistance / uvDensity;
}

/** @brief Ask for a side for every texture `mesh` draws with: its own, its normal map and its material's. */
void wantTexturesOf(const RenderFrameContext& ctx, const ecs::MeshRenderer& mesh, const MaterialRecord* material, f32 side) {
    if (!(side > 0.0f) || !ctx.frame) return;
    if (mesh.texture.isValid()) ctx.frame->wantTextureSide(mesh.texture.id(), side);
    if (mesh.normalMap.isValid()) ctx.frame->wantTextureSide(mesh.normalMap.id(), side);
    if (material) for (const auto& b : material->textures) if (b.texture.isValid()) ctx.frame->wantTextureSide(b.texture.id(), side);
}

bool placementPastDrawDistance(const ecs::MeshInstances& set, f32 centreDistance, f32 radius, f32 originDistance, u32 index) {
    if (set.drawDistance <= 0.0f) return false;
    if (set.distanceRange == ecs::MeshInstanceRange::NearBand || set.distanceRange == ecs::MeshInstanceRange::MiddleBand) {
        return originDistance >= set.drawDistance;
    }
    // Thinned toward the draw distance only where nothing takes over there: a near band thinned would leave holes before its far one.
    return centreDistance - radius > set.drawDistance
        || placement_fade::placementFadedOut(set.fadeShare, set.drawDistance, centreDistance, index);
}

bool placementBeforeMinDistance(const ecs::MeshInstances& set, f32 centreDistance, f32 radius, f32 originDistance) {
    if (set.distanceRange == ecs::MeshInstanceRange::FarBand || set.distanceRange == ecs::MeshInstanceRange::MiddleBand) {
        return originDistance < set.minDistance;
    }
    return centreDistance + radius < set.minDistance;
}

/**
 * @brief The mesh a set of path traffic is drawn with here, null where it is too near or too far for it.
 * @details One answer for the set, by where its box is nearest: the CPU does not know where each item is.
 */
const Mesh* riderLevel(const RenderFrameContext& ctx, const PlacementMeshes& meshes, const ecs::MeshInstances* levels,
                       const glm::vec3& centre, const glm::vec3& half) {
    if (!levels || !ctx.has_view_eye) return meshes.levels[0];
    const glm::vec3 to = glm::abs(ctx.view_eye - centre);
    const f32 nearest = glm::length(glm::max(to - half, glm::vec3(0.0f)));
    if (levels->drawDistance > 0.0f && nearest > levels->drawDistance) return nullptr;
    if (glm::length(to + half) < levels->minDistance) return nullptr;
    if (ctx.purpose == RenderPurpose::ShadowDepth && levels->shadowDistance > 0.0f && nearest > levels->shadowDistance) return nullptr;
    return meshes.levels[meshes.levelAt(nearest, levels->lodDistance > 0.0f ? levels->lodDistance : INFINITY,
                                        levels->lod2Distance > 0.0f ? levels->lod2Distance : INFINITY)];
}

glm::vec4 clockHalves(f64 now, f64 before) {
    const f64 whole = std::floor(now), wholeBefore = std::floor(before);
    return {static_cast<f32>(whole), static_cast<f32>(now - whole), static_cast<f32>(wholeBefore), static_cast<f32>(before - wholeBefore)};
}

template <usize ROWS>
void writeRows(glm::vec4 (&rows)[ROWS], const glm::mat4& m) {
    for (usize row = 0; row < ROWS; ++row) rows[row] = {m[0][row], m[1][row], m[2][row], m[3][row]};
}

template <typename Emit>
void emitPlacements(const RenderFrameContext& ctx, RenderCollectContext& collect, const ecs::MeshInstances& set,
                    const ecs::MeshRenderer& mesh, const glm::vec3& position, const glm::quat& rotation,
                    const glm::vec3& scale, const PlacementMeshes& geometry,
                    const glm::vec3& localCentre, const glm::vec3& localHalf, u32& records, bool wantsTextures, PlacementReach& reach,
                    Emit&& emit) {
    static thread_local std::array<std::vector<u32>, 3> lists;
    for (auto& list : lists) list.clear();
    const glm::mat4 entityModel = meshPlacementParent(position, rotation, scale);
    const glm::mat3 entityLinear(entityModel);
    const glm::vec3 parentOrigin(entityModel[3]);
    const bool eyeKnown = ctx.has_view_eye;
    const u32 count = static_cast<u32>(set.transforms.size() / 16);
    u32 tooFar = 0, outside = 0;
    const bool measuring = wantsTextures;
    const f32 lod1 = geometry.levels[1] && set.lodDistance > 0.0f ? set.lodDistance : INFINITY;
    const f32 lod2 = geometry.levels[2] ? set.lod2Distance : INFINITY;
    const bool choosesLod = eyeKnown && (std::isfinite(lod1) || std::isfinite(lod2));
    const bool shadowDepth = ctx.purpose == RenderPurpose::ShadowDepth;
    const bool readsCentreDistance = eyeKnown && (measuring || set.drawDistance > 0.0f
        || set.minDistance > 0.0f || (shadowDepth && set.shadowDistance > 0.0f));
    const bool readsBandOrigin = readsCentreDistance && set.distanceRange != ecs::MeshInstanceRange::MeshBounds;
    const bool needsRadius = readsCentreDistance || shadowDepth;
    const f32 entityGrow = measuring ? std::max({std::abs(scale.x), std::abs(scale.y), std::abs(scale.z)}) : 0.0f;
    reach = {};
    for (u32 i = 0; i < count; ++i) {
        const f32* r = set.transforms.data() + static_cast<usize>(i) * 16;
        const glm::vec3 at = glm::vec3(entityModel * glm::vec4(r[3], r[7], r[11], 1.0f));
        glm::vec3 centre, half;
        placement_bounds::transformedBox(entityLinear, r, at, localCentre, localHalf, centre, half);
        const f32 radius = needsRadius ? glm::length(half) : 0.0f;
        const f32 originDistance = readsBandOrigin ? glm::distance(at, ctx.view_eye) : 0.0f;
        f32 centreDistance = 0.0f;
        if (readsCentreDistance) {
            centreDistance = glm::distance(centre, ctx.view_eye);
            if (placementPastDrawDistance(set, centreDistance, radius, originDistance, i)) { ++tooFar; continue; }
            if (placementBeforeMinDistance(set, centreDistance, radius, originDistance)) continue;
            if (shadowDepth && set.shadowDistance > 0.0f && centreDistance - radius > set.shadowDistance) continue;
        }
        if (!collect.visible(centre, half, false)) { ++outside; continue; }
        if (shadowDepth && !collect.castsIntoView(centre, radius)) { ++outside; continue; }
        const u32 level = choosesLod
            ? geometry.levelAt(readsBandOrigin ? originDistance : glm::distance(at, ctx.view_eye), lod1, lod2) : 0;
        lists[level].push_back(i);
        if (measuring) {
            // The placement's own scale is the longest column of its 3x3, read as the record is written below.
            const f32 placedGrow = std::sqrt(std::max({r[0] * r[0] + r[4] * r[4] + r[8] * r[8],
                                                       r[1] * r[1] + r[5] * r[5] + r[9] * r[9],
                                                       r[2] * r[2] + r[6] * r[6] + r[10] * r[10]}));
            const f32 gap = eyeKnown ? std::max(centreDistance - radius, 1e-3f) : 1.0f;
            f32& best = reach[level];
            best = std::max(best, entityGrow * placedGrow / gap);
        }
    }
    ES_PROFILE_COUNTER("render.placements.seen", count);
    ES_PROFILE_COUNTER("render.placements.tooFar", tooFar);
    ES_PROFILE_COUNTER("render.placements.outside", outside);
    ES_PROFILE_COUNTER("render.placements.coarse", lists[1].size());
    ES_PROFILE_COUNTER("render.placements.lod2", lists[2].size());
    ES_PROFILE_COUNTER("render.placements.eye", eyeKnown ? 1 : 0);
    // The frame's record texture holds so many; past it the tail would draw unplaced, which is worse than not at all.
    auto& buffers = collect.buffer_pool;
    const auto write = [&](const std::vector<u32>& list, const Mesh& geo, u32 level) {
        if (list.empty()) return;
        const u32 bytes = MESH_INSTANCE_STRIDE * static_cast<u32>(list.size());
        u32 offset = 0;
        auto* dst = buffers.allocMeshRecords(bytes, offset);
        std::memset(dst, 0, bytes);
        for (const u32 i : list) {
            const f32* r = set.transforms.data() + static_cast<usize>(i) * 16;
            const glm::vec3 translation(r[3], r[7], r[11]);
            const glm::mat3 linear = placement_bounds::placementLinear(entityLinear, r);
            const glm::vec4 tint = mesh.color * glm::vec4(r[12], r[13], r[14], r[15]);
            writePlacementRecord(dst, linear, entityLinear * translation + parentOrigin, tint, geo.hasNormals);
            dst += MESH_INSTANCE_STRIDE;
        }
        emit(geo, offset, static_cast<u32>(list.size()), level);
    };
    for (u32 i = 0; i < 3; ++i) {
        if (!geometry.levels[i] || records >= MESH_INSTANCE_MAX_RECORDS) continue;
        auto& list = lists[i];
        if (list.size() > MESH_INSTANCE_MAX_RECORDS - records) list.resize(MESH_INSTANCE_MAX_RECORDS - records);
        records += static_cast<u32>(list.size());
        write(list, *geometry.levels[i], i);
    }
}

/// Null denotes an entirely visible set whose records can be copied in bulk.
template <typename Proxy>
const typename Proxy::PlacementSelection* selectKeptPlacements(const RenderFrameContext& ctx, RenderCollectContext& collect,
                        const ecs::MeshInstances& set, Proxy& proxy,
                        const PlacementMeshes& geometry, bool wantsTextures, PlacementReach& reach) {
    using Selection = typename Proxy::PlacementSelection;
    static thread_local Selection scratch;
    const bool eyeKnown = ctx.has_view_eye;
    auto& group = *proxy.placements;
    const u32 count = static_cast<u32>(group.instances.size());
    const bool measuring = wantsTextures;
    const f32 lod1 = geometry.levels[1] && set.lodDistance > 0.0f ? set.lodDistance : INFINITY;
    const f32 lod2 = geometry.levels[2] ? set.lod2Distance : INFINITY;
    const bool choosesLod = eyeKnown && (std::isfinite(lod1) || std::isfinite(lod2));
    const bool shadowDepth = ctx.purpose == RenderPurpose::ShadowDepth;
    const bool readsCentreDistance = eyeKnown && (measuring || set.drawDistance > 0.0f
        || set.minDistance > 0.0f || (shadowDepth && set.shadowDistance > 0.0f));
    const bool readsBandOrigin = readsCentreDistance && set.distanceRange != ecs::MeshInstanceRange::MeshBounds;
    reach = {};
    // The union encloses the exact boxes used by the per-instance frustum tests.
    // Group occlusion has already been tested, and individual placements only test the frustum.
    const bool copyAll = !readsCentreDistance && !choosesLod && (!shadowDepth || !collect.shadowReceivers)
        && (collect.isOverlay() || (group.placementBoundsValid && collect.frustum.containsAABB(group.placementMin, group.placementMax)));
    // The caustic capture has its own projection, which stays snapped in place as the camera moves.
    // Keep its selection apart from the scene's. Ordinary shadow casters can also depend on the receiving view and shadow ray.
    const bool caustics = ctx.causticReceivers && !collect.shadowReceivers;
    constexpr u32 minMemoizedPlacements = 64;
    const bool memoize = !copyAll && (ctx.purpose == RenderPurpose::Scene || caustics) && count >= minMemoizedPlacements;
    auto& cachedSelection = caustics ? group.causticSelection : group.selection;
    if (memoize && !cachedSelection) cachedSelection = std::make_unique<Selection>();
    Selection& selection = memoize ? *cachedSelection : scratch;
    bool reused = false;
    if (memoize) {
        const typename Selection::Inputs inputs{
            .recordVersion = group.recordVersion,
            .frustum = collect.frustum,
            .eye = readsCentreDistance || choosesLod ? ctx.view_eye : glm::vec3(0.0f),
            .drawDistance = set.drawDistance,
            .minDistance = set.minDistance,
            .shadowDistance = shadowDepth ? set.shadowDistance : 0.0f,
            .lodDistance = lod1,
            .lod2Distance = lod2,
            .distanceRange = static_cast<u8>(set.distanceRange),
            .eyeKnown = eyeKnown,
            .measuring = measuring,
        };
        reused = selection.inputs == inputs;
        if (!reused) selection.inputs = inputs;
    }
    if (copyAll) {
        // An orthographic view sees the whole set at a fixed scale. Reuse the largest placement's scale with the bulk draw.
        if (measuring) reach[0] = std::max({std::abs(proxy.scale.x), std::abs(proxy.scale.y), std::abs(proxy.scale.z)}) * group.placementGrow;
    } else if (!reused) {
        for (auto& list : selection.lists) list.clear();
        selection.tooFar = 0;
        selection.outside = 0;
        const u32 planesToCheck = collect.isOverlay() ? 0u
            : group.placementBoundsValid ? collect.frustum.remainingAABBPlanes(group.placementMin, group.placementMax)
                                         : Frustum::kAllPlanes;
        const auto& scale = proxy.scale;
        const f32 entityGrow = measuring ? std::max({std::abs(scale.x), std::abs(scale.y), std::abs(scale.z)}) : 0.0f;
        for (u32 i = 0; i < count; ++i) {
            const auto& inst = group.instances[i];
            const f32 originDistance = readsBandOrigin ? glm::distance(inst.at, ctx.view_eye) : 0.0f;
            f32 centreDistance = 0.0f;
            if (readsCentreDistance) {
                centreDistance = glm::distance(inst.centre, ctx.view_eye);
                if (placementPastDrawDistance(set, centreDistance, inst.radius, originDistance, i)) { ++selection.tooFar; continue; }
                if (placementBeforeMinDistance(set, centreDistance, inst.radius, originDistance)) continue;
                if (shadowDepth && set.shadowDistance > 0.0f && centreDistance - inst.radius > set.shadowDistance) continue;
            }
            if (planesToCheck && !collect.visible(inst.centre, inst.half, false, planesToCheck)) {
                ++selection.outside;
                continue;
            }
            if (shadowDepth && !collect.castsIntoView(inst.centre, inst.radius)) { ++selection.outside; continue; }
            const u32 level = choosesLod
                ? geometry.levelAt(readsBandOrigin ? originDistance : glm::distance(inst.at, ctx.view_eye), lod1, lod2) : 0;
            selection.lists[level].push_back(i);
            if (measuring) {
                const f32 gap = eyeKnown ? std::max(centreDistance - inst.radius, 1e-3f) : 1.0f;
                f32& best = reach[level];
                best = std::max(best, entityGrow * inst.grow / gap);
            }
        }
        selection.reach = reach;
    } else if (reused) {
        reach = selection.reach;
        if (FrameProfiler::get().enabled()) FrameProfiler::get().add(
            caustics ? "render.placements.causticSelectionReused" : "render.placements.selectionReused", 1u);
    }
    ES_PROFILE_COUNTER("render.placements.seen", count);
    ES_PROFILE_COUNTER("render.placements.tooFar", copyAll ? 0u : selection.tooFar);
    ES_PROFILE_COUNTER("render.placements.outside", copyAll ? 0u : selection.outside);
    ES_PROFILE_COUNTER("render.placements.coarse", copyAll ? 0 : selection.lists[1].size());
    ES_PROFILE_COUNTER("render.placements.lod2", copyAll ? 0 : selection.lists[2].size());
    ES_PROFILE_COUNTER("render.placements.eye", eyeKnown ? 1 : 0);
    return copyAll ? nullptr : &selection;
}

/// How far the nearest instance's sphere is from the eye, or a little less: looked for again only once the eye has moved a tenth of it.
template <typename Group>
f32 nearestPlacement(Group& group, const glm::vec3& eye) {
    auto& kept = group.nearest;
    if (kept.recordVersion == group.recordVersion) {
        const f32 moved = glm::distance(kept.eye, eye);
        if (moved <= kept.gap * 0.1f) return kept.gap - moved;
    }
    f32 gap = INFINITY;
    for (const auto& inst : group.instances) gap = std::min(gap, glm::distance(inst.centre, eye) - inst.radius);
    kept = {group.recordVersion, eye, gap};
    return gap;
}

/// Whether a collect has a schedule the GPU may choose its instances by: a camera's own, and a sun's maps.
bool hasSchedule(const RenderFrameContext& ctx) {
    return ctx.placement_schedule && (ctx.purpose == RenderPurpose::Scene || ctx.purpose == RenderPurpose::ShadowDepth);
}

/** @brief What the GPU is asked to choose among a set, and what the CPU can say of the answer without looking at an instance. */
struct GpuPlacementPlan {
    PlacementCullSet set;
    /// Whether the kernel takes the set, and whether any of its instances can be drawn in this view.
    bool taken = false;
    bool any = false;
    bool levels[3]{};
};

/**
 * @brief Whether a set's instances are left to the GPU this view, by the same reading of the set selectKeptPlacements makes.
 * @details A set drawn whole wherever the eye stands (no distance, no level, all of it in the frustum, and in a sun's map nothing asked
 *          of where its shadow falls) stays with the CPU, which copies its records once and sends nothing after. The levels, and the
 *          texture reach, come from the set's own box: a level is ruled
 *          out only where no instance can be at it, and the reach is never less than selectKeptPlacements would find.
 */
template <typename Proxy>
GpuPlacementPlan planGpuPlacements(const RenderFrameContext& ctx, RenderCollectContext& collect, const ecs::MeshInstances& set, Proxy& proxy,
                                   const PlacementMeshes& geometry, bool wantsTextures, PlacementReach& reach) {
    GpuPlacementPlan plan;
    auto& group = *proxy.placements;
    const u32 count = static_cast<u32>(group.instances.size());
    const bool shadowDepth = ctx.purpose == RenderPurpose::ShadowDepth;
    if (!hasSchedule(ctx) || !group.placementBoundsValid || count > MESH_INSTANCE_MAX_RECORDS) return plan;
    const f32 lod1 = geometry.levels[1] && set.lodDistance > 0.0f ? set.lodDistance : INFINITY;
    const f32 lod2 = geometry.levels[2] ? set.lod2Distance : INFINITY;
    const bool eyeKnown = ctx.has_view_eye;
    const f32 shadowDistance = shadowDepth ? set.shadowDistance : 0.0f;
    const bool measured = eyeKnown && (wantsTextures || set.drawDistance > 0.0f || set.minDistance > 0.0f || shadowDistance > 0.0f
                                       || std::isfinite(lod1) || std::isfinite(lod2));
    const bool mayHide = proxy.depthTested && collect.occlusion && !collect.occlusion->empty();
    if (!measured && !mayHide && !collect.shadowReceivers && collect.frustum.containsAABB(group.placementMin, group.placementMax)) return plan;
    plan.any = true;
    plan.set = {.key = group.key, .version = group.recordVersion, .count = count, .records = group.records.data(),
                .lod1Distance = lod1, .lod2Distance = lod2, .drawDistance = set.drawDistance, .minDistance = set.minDistance,
                .fadeShare = set.fadeShare, .shadowDistance = shadowDistance, .distanceRange = static_cast<u8>(set.distanceRange),
                .depthTested = proxy.depthTested};
    plan.levels[0] = true;
    f32 gap = 1.0f;
    if (measured) {
        // Every box stands inside the set's, so nothing is nearer than it less an instance's reach, nor farther than its far corner and that.
        const glm::vec3 inside = glm::clamp(ctx.view_eye, group.placementMin, group.placementMax);
        const glm::vec3 corner = glm::max(glm::abs(ctx.view_eye - group.placementMin), glm::abs(ctx.view_eye - group.placementMax));
        const f32 slack = group.placementReach + 1e-3f * (1.0f + glm::length(corner));
        const f32 nearest = glm::distance(ctx.view_eye, inside) - slack;
        const f32 farthest = glm::length(corner) + slack;
        if ((set.drawDistance > 0.0f && nearest > set.drawDistance + slack)
            || (shadowDistance > 0.0f && nearest > shadowDistance + slack) || farthest + slack < set.minDistance) {
            plan.taken = true;
            plan.any = false;
            return plan;
        }
        plan.taken = ctx.placement_schedule->takes(count);
        if (!plan.taken) return plan;
        plan.levels[0] = nearest <= std::min(lod1, lod2);
        plan.levels[1] = farthest > lod1 && nearest <= lod2;
        plan.levels[2] = farthest > lod2;
        if (wantsTextures) {
            // Near enough for one instance to stand much closer than the box does, look for it.
            gap = nearest > glm::distance(group.placementMin, group.placementMax) ? nearest : nearestPlacement(group, ctx.view_eye);
            gap = std::max(gap, set.minDistance - 2.0f * slack);
        }
    } else {
        plan.taken = ctx.placement_schedule->takes(count);
        if (!plan.taken) return plan;
    }
    if (wantsTextures) {
        const f32 grow = std::max({std::abs(proxy.scale.x), std::abs(proxy.scale.y), std::abs(proxy.scale.z)}) * group.placementGrow;
        const f32 begins[3]{0.0f, std::isfinite(lod1) ? lod1 : 0.0f, std::isfinite(lod2) ? lod2 : 0.0f};
        for (u32 i = 0; i < 3; ++i) {
            if (plan.levels[i]) reach[i] = grow / std::max({gap, begins[i] - 2.0f * group.placementReach, 1e-3f});
        }
    }
    return plan;
}

/// Schedules a planned set and pushes a draw a level for the GPU to fill; false, with nothing pushed, where the GPU has no room for it.
template <typename Proxy>
bool emitGpuPlacements(const RenderFrameContext& ctx, RenderCollectContext& collect, const Proxy& proxy, const PlacementMeshes& geometry,
                       GpuPlacementPlan& plan, const BatchDrawKey& key) {
    const auto& group = *proxy.placements;
    const u32 levels = static_cast<u32>(plan.levels[0]) + plan.levels[1] + plan.levels[2];
    if (!ctx.placement_schedule->reserve(static_cast<u64>(plan.set.count) * levels)) return false;
    for (u32 i = 0; i < 3; ++i) {
        plan.set.slots[i] = plan.levels[i] ? collect.draw_list.addGpuInstances() : PlacementCullSet::kNoSlot;
    }
    const bool scheduled = ctx.placement_schedule->schedule(plan.set, [&](std::span<PlacementBounds> bounds) {
        for (usize i = 0; i < bounds.size(); ++i) {
            const auto& inst = group.instances[i];
            bounds[i] = {glm::vec4(inst.centre, inst.radius), glm::vec4(inst.half, 0.0f), glm::vec4(inst.at, 0.0f)};
        }
    });
    if (!scheduled) return false;
    for (u32 i = 0; i < 3; ++i) {
        if (!plan.levels[i]) continue;
        const Mesh& geo = *geometry.levels[i];
        BatchDrawKey drawn = key;
        drawn.instanceCount = plan.set.count;
        drawn.gpuSlot = plan.set.slots[i] + 1;
        drawn.vertexBuffer = geo.vertexBuffer;
        drawn.indexBuffer = geo.indexBuffer;
        drawn.vertexLayout = geo.layout;
        pushBatchDraw(collect.draw_list, collect.clip_state, 0, 0, geo.firstIndex, geo.indexCount, drawn);
    }
    return true;
}

/// Schedules a block of pieces at rest and pushes one draw for the GPU to fill; false, with nothing pushed, where it has no room for them.
bool emitGpuBlock(const RenderFrameContext& ctx, RenderCollectContext& collect, const RestingPieces::Block& block, bool depthTested,
                  const Mesh& geo, const BatchDrawKey& key) {
    const u32 count = static_cast<u32>(block.pieces.size());
    if (!ctx.placement_schedule->reserve(count)) return false;
    // A span's serial names what it holds and nothing else ever, so it is the set and its version both.
    PlacementCullSet set{.key = block.span->serial, .version = block.span->serial, .count = count, .resident = block.span->first,
                         .lod1Distance = INFINITY, .lod2Distance = INFINITY, .depthTested = depthTested};
    set.slots[0] = collect.draw_list.addGpuInstances();
    const bool scheduled = ctx.placement_schedule->schedule(set, [&](std::span<PlacementBounds> bounds) {
        for (usize i = 0; i < bounds.size(); ++i) {
            const RestingPiece& piece = block.pieces[i];
            bounds[i] = {glm::vec4(piece.centre, glm::length(piece.half)), glm::vec4(piece.half, 0.0f), glm::vec4(piece.centre, 0.0f)};
        }
    });
    if (!scheduled) return false;
    collect.draw_list.hold(block.span);
    BatchDrawKey drawn = key;
    drawn.entity = block.entities.front();
    drawn.instanceCount = count;
    drawn.gpuSlot = set.slots[0] + 1;
    drawn.vertexBuffer = geo.vertexBuffer;
    drawn.indexBuffer = geo.indexBuffer;
    drawn.vertexLayout = geo.layout;
    pushBatchDraw(collect.draw_list, collect.clip_state, 0, 0, geo.firstIndex, geo.indexCount, drawn, block.entities);
    return true;
}

template <typename Proxy, typename Emit>
void emitKeptPlacements(TransientBufferPool& buffers, const Proxy& proxy, const PlacementMeshes& geometry,
                        const typename Proxy::PlacementSelection* selection, u32& records, Emit&& emit) {
    const u32 levels = selection ? 3 : 1;
    const auto& group = *proxy.placements;
    for (u32 i = 0; i < levels; ++i) {
        if (!geometry.levels[i] || records >= MESH_INSTANCE_MAX_RECORDS) continue;
        const u32 size = static_cast<u32>(selection ? selection->lists[i].size() : group.instances.size());
        const u32 drawn = std::min(size, MESH_INSTANCE_MAX_RECORDS - records);
        if (drawn == 0) continue;
        const u32 offset = selection
            ? buffers.appendSelectedMeshRecords(group.records.data(), {selection->lists[i].data(), drawn}, group.recordVersion)
            : buffers.appendCachedMeshRecords(group.records.data(), MESH_INSTANCE_STRIDE * drawn, group.recordVersion);
        records += drawn;
        emit(*geometry.levels[i], offset, drawn, i);
    }
}
}  // namespace

/** @brief The error a clustered mesh may show, in pixels of the scene view, before a finer cluster is drawn. */
constexpr f32 kClusterPixelError = 1.0f;
/** @brief Collects a cut may go undrawn before its buffer is given back. A frame has several: the scene's, each shadow map's. */
constexpr u64 kClusterCutIdleCollects = 2048;
/// How many collects back a cut still says what an entity is drawn with: a few frames of every pass. Older, it was not
/// drawn lately (off screen, hidden), and its count would describe a view that is gone.
constexpr u64 kClusterCutFreshCollects = 64;

bool MeshPlugin::clusterInspect(u32 entityId, u32& triangles, u32& clusters) const {
    const auto it = cluster_cuts_.find(entityId);
    if (it == cluster_cuts_.end() || !it->second.picked || it->second.usedAt + kClusterCutFreshCollects < cluster_serial_) {
        return false;
    }
    triangles = it->second.indexCount / 3;
    clusters = it->second.clusters;
    return true;
}

const MeshPlugin::ClusterCut* MeshPlugin::clusterCut(RenderCollectContext& collect, Entity entity, const Mesh& mesh,
                                                     const glm::vec3& position, const glm::quat& rotation, const glm::vec3& scale) {
    const RenderFrameContext& ctx = collect.frame_context;
    GfxDevice& device = collect.buffer_pool.device();
    const lod::ClusterHierarchy& hierarchy = *mesh.clusters;
    ClusterCut& cut = cluster_cuts_[entity.id()];
    cut.usedAt = cluster_serial_;

    // The eye in the mesh's own space, where the bounds are stored. An error over a distance is the same ratio in either
    // space under one scale for every axis; under three, the largest is the one that shows the most.
    const glm::vec3 grow = glm::max(glm::abs(scale), glm::vec3(1e-12f));
    const f32 largest = std::max({grow.x, grow.y, grow.z});
    lod::ClusterEye eye;
    eye.flat = cluster_flat_;
    eye.scale = cluster_flat_ ? cluster_scale_ * largest : cluster_scale_;
    eye.threshold = kClusterPixelError / std::max(ctx.frame ? ctx.frame->lodDistanceScale() : 1.0f, 1e-3f);
    if (ctx.has_view_eye) {
        const glm::vec3 offset = glm::inverse(rotation) * (ctx.view_eye - position);
        eye.position = glm::vec3(scale.x < 0.0f ? -offset.x : offset.x, scale.y < 0.0f ? -offset.y : offset.y,
                                 scale.z < 0.0f ? -offset.z : offset.z) / grow;
    } else {
        // No eye to measure from: as if it stood on the surface, which asks for the mesh's own triangles.
        eye.flat = true;
        eye.scale = std::numeric_limits<f32>::max();
    }

    const bool stored = cut.buffer != BufferHandle::Invalid && cut.mesh == &mesh && cut.meshRevision == mesh.revision
        && cut.written.current();
    if (stored && cut.picked && cut.eye.position == eye.position && cut.eye.scale == eye.scale
        && cut.eye.threshold == eye.threshold && cut.eye.flat == eye.flat) {
        return &cut;
    }

    const u32 indexCount = lod::selectClusters(hierarchy, eye, cluster_picked_);
    const u64 signature = lod::cutSignature(cluster_picked_);
    if (!stored || signature != cut.signature || indexCount != cut.indexCount) {
        lod::assembleCut(hierarchy, cluster_picked_, mesh.arenaFirstVertex, cluster_indices_);
        const u32 bytes = indexCount * static_cast<u32>(sizeof(u32));
        const bool current = cut.buffer != BufferHandle::Invalid && cut.written.current() && indexCount <= cut.capacity;
        bool made = true;
        cut.written.take([&] {
            if (current) {
                device.updateBuffer(cut.buffer, 0, cluster_indices_.data(), bytes);
            } else {
                // Room to spare: an eye that walks toward a mesh asks for a little more each time, and a buffer made to fit
                // would be made again at every step.
                const u32 capacity = std::min(indexCount + indexCount / 2 + 3 * 128, static_cast<u32>(hierarchy.indices.size()));
                cluster_indices_.resize(capacity, 0);
                BufferDesc desc;
                desc.usage = GfxBufferUsage::Index;
                desc.size = capacity * static_cast<u32>(sizeof(u32));
                desc.dynamic = true;
                if (cut.buffer != BufferHandle::Invalid) {
                    device.resizeBuffer(cut.buffer, desc.size, cluster_indices_.data());
                } else {
                    // Rewritten whenever the pick changes, and again from here after a device loss: nothing has to keep its bytes.
                    cut.buffer = device.createBuffer(desc, GfxContent::transient(), cluster_indices_.data());
                }
                if (cut.buffer == BufferHandle::Invalid) {
                    made = false;
                    return;
                }
                cut.capacity = capacity;
            }
        });
        if (!made) {
            cut = ClusterCut{};
            return nullptr;
        }
        cut.signature = signature;
        cut.indexCount = indexCount;
        cut.clusters = static_cast<u32>(cluster_picked_.size());
        cut.ids = cluster_picked_;
        ++cluster_rebuilt_;
    }
    cut.mesh = &mesh;
    cut.meshRevision = mesh.revision;
    cut.eye = eye;
    cut.picked = true;
    return &cut;
}

void MeshPlugin::collect(RenderCollectContext& ctx) {
    collectMeshes(ctx, nullptr);
}

void MeshPlugin::collectCausticReceivers(RenderCollectContext& fixed, RenderCollectContext& moving) {
    collectMeshes(fixed, &moving);
}

MeshPlugin::ProxyRead MeshPlugin::openRead(ecs::Registry& registry, const MaterialStore* materials) {
    if (renderOrigin() != proxy_origin_ || materials != proxy_materials_ || registry.entitySetId() != proxy_registry_) {
        if (registry.entitySetId() != proxy_registry_) {
            proxies_.clear();
            proxy_slot_.clear();
        }
        ++proxy_epoch_;
        proxy_origin_ = renderOrigin();
        proxy_materials_ = materials;
        proxy_registry_ = registry.entitySetId();
    }
    return {
        .now = registry.beginChangeRead(),
        .meshChangedAt = registry.lastChangedTick<ecs::MeshRenderer>(),
        .placementsChangedAt = registry.lastChangedTick<ecs::MeshInstances>(),
        .transformChangedAt = registry.lastChangedTick<ecs::Transform>(),
        .rulesChangedAt = ruledOutChangedAt(registry),
    };
}

void MeshPlugin::collectMeshes(RenderCollectContext& primary, RenderCollectContext* movingReceivers) {
    auto& registry = primary.registry;
    auto& ctx = primary.frame_context;
    auto meshView = registry.activeView<ecs::Transform, ecs::MeshRenderer>();
    // Read once: the phase is the same for every mesh this collect walks.
    const bool shadowDepth = ctx.purpose == RenderPurpose::ShadowDepth;
    // The motion pass draws the same meshes a second time, only those that moved, with no material and no light
    // — what shadows and motion have in common is that neither is the surface's own look.
    const bool motion = ctx.purpose == RenderPurpose::Motion;
    const bool depthPass = shadowDepth || motion;
    const bool sceneView = ctx.purpose == RenderPurpose::Scene;
    const bool collectTextureDemand = sceneView && ctx.frame
        && ctx.render_context.qualityValues().count(QualityValue::TextureStreaming) != 0;
    const bool collectDepthPrepass = sceneView && ctx.depth_prepass;
    const auto& probes = ctx.render_context.probes();
    const auto& reflections = ctx.render_context.reflections();
    const bool sampleProbes = !depthPass && !probes.empty();
    const bool sampleReflections = !depthPass && !reflections.empty();
    const bool checkPrograms = !depthPass && primary.buffer_pool.device().skipPendingPrograms();
    struct ProgramStatus { u32 id = 0; bool ready = false; };
    std::array<ProgramStatus, 8> programStatuses{};
    // Material selection is constant for this collect. The store still owns the
    // compiled variants and resolves them again on the next collect.
    struct MaterialProgram { u32 material = 0; u32 shape = 0; u32 program = 0; };
    struct ShadingProgram { u64 family = 0; u32 shape = 0; u32 program = 0; };
    std::array<ShadingProgram, 128> shadingPrograms{};
    // For a given material, depth variants depend on the vertex layout and the depth fragment.
    // A zero program is also an answer for this collect.
    std::array<MaterialProgram, 128> materialDepthPrograms{};
    const auto materialDepthProgram = [&](u32 materialId, const Mesh& mesh, bool skinned, bool coverage) {
        const u32 shape = u32{mesh.hasNormals} | (u32{skinned} << 1)
            | (u32{mesh.hasTangents && mesh.hasNormals} << 2) | (u32{coverage} << 3)
            | (u32{!coverage && mesh.hasUv1} << 4);
        auto& selected = materialDepthPrograms[(materialId + shape * 17u) % materialDepthPrograms.size()];
        if (selected.material != materialId || selected.shape != shape) {
            const u32 program = coverage
                ? ctx.materials->prepassCoverageProgram(materialId, ctx.resources, mesh.hasNormals, skinned, mesh.hasTangents)
                : ctx.materials->depthProgram(materialId, ctx.resources, mesh.hasNormals, skinned,
                                              mesh.hasTangents, mesh.hasUv1, !shadowDepth);
            selected = {materialId, shape, program};
        }
        return selected.program;
    };
    // These answers depend on the material, not the mesh or its shader variant. Keep them for this walk so edits are read next time.
    struct MaterialPasses {
        u32 material = 0;
        bool refracts = false;
        bool coverage = false;
        bool customDepth = false;
        bool textureDepth = false;
        bool untrackedDepth = false;
        bool tips = false;
        bool outline = false;
    };
    std::array<MaterialPasses, 128> materialPasses{};
    const auto passesFor = [&](u32 materialId) -> MaterialPasses {
        if (materialId == 0 || !ctx.materials) return {};
        auto& passes = materialPasses[materialId % materialPasses.size()];
        if (passes.material == materialId) return passes;
        passes = {materialId};
        if (shadowDepth) {
            const bool vertexHook = ctx.materials->hasVertexHook(materialId);
            passes.customDepth = vertexHook || ctx.materials->castsCutoutShadow(materialId);
            if (ctx.causticReceivers) {
                passes.refracts = ctx.materials->usesSceneColor(materialId);
                passes.untrackedDepth = vertexHook && ctx.materials->hasUntrackedDepthHook(materialId);
            }
        } else {
            if (collectDepthPrepass) {
                passes.refracts = ctx.materials->usesSceneColor(materialId);
                passes.coverage = !passes.refracts && ctx.materials->alphaIsCoverage(materialId);
                passes.customDepth = !passes.refracts && !passes.coverage && ctx.materials->hasVertexHook(materialId);
                passes.textureDepth = passes.customDepth && ctx.materials->hasTextureDepthInput(materialId);
            }
            passes.tips = ctx.materials->hasTipPass(materialId);
            passes.outline = ctx.materials->hasOutlinePass(materialId);
        }
        return passes;
    };
    const glm::mat4& vp = ctx.view_projection;
    // The projection's second row gives NDC per world unit, and half the view's pixels span one NDC unit.
    const f32 scenePixelsPerUnit = sceneView
        ? glm::length(glm::vec3(vp[0][1], vp[1][1], vp[2][1])) * 0.5f * (ctx.frame ? ctx.frame->viewHeightPx() : 1080.0f)
        : 0.0f;
    ++cluster_serial_;
    if (sceneView) {
        cluster_scale_ = scenePixelsPerUnit;
        // An orthographic view's fourth row has no direction: nothing shrinks with distance.
        cluster_flat_ = glm::length(glm::vec3(vp[0][3], vp[1][3], vp[2][3])) < 1e-12f;
        cluster_meshes_ = cluster_triangles_ = cluster_source_triangles_ = cluster_rebuilt_ = cluster_drawn_ = 0;
        waiting_materials_ = 0;
        if (cluster_serial_ % 256 == 0 && !cluster_cuts_.empty()) {
            GfxDevice& device = primary.buffer_pool.device();
            for (auto it = cluster_cuts_.begin(); it != cluster_cuts_.end();) {
                if (it->second.usedAt + kClusterCutIdleCollects < cluster_serial_) {
                    if (it->second.buffer != BufferHandle::Invalid) device.deleteBuffer(it->second.buffer);
                    it = cluster_cuts_.erase(it);
                } else {
                    ++it;
                }
            }
        }
    }
    if (!motion && ctx.track_motion && ctx.motion_frame % 256 == 0) {
        for (auto it = poses_.begin(); it != poses_.end();) {
            if (it->second.frame + 8 < ctx.motion_frame) {
                it = poses_.erase(it);
                ++pose_generation_;
            } else {
                ++it;
            }
        }
    }

    u32 litProgram = 0, cutoutCard = 0, blendedCard = 0;
    // The mesh as this view's mode describes it; one object reused across the walk.
    const ShadingMode shading = depthPass ? ShadingMode::Shaded : primary.shading;
    ecs::MeshRenderer shaded;

    // What is kept between walks is the look as authored, which every view of it agrees on; a view that overrides it derives
    // afresh. The tick is this walk's look at the change stamps: a proxy derived now has seen every write stamped up to it.
    const bool keeping = shading == ShadingMode::Shaded;
    ProxyRead read;
    proxies_kept_ = proxies_built_ = 0;
    if (keeping) read = openRead(registry, ctx.materials);

    // Time the walk whole: per-phase clock reads dominated the profile (ES_PROFILE_COLLECT_PHASES splits).
    const bool timing = FrameProfiler::get().enabled();
#ifdef ES_PROFILE_COLLECT_PHASES
    constexpr bool phases = true;
#else
    constexpr bool phases = false;
#endif
    f64 phase[5] = {0, 0, 0, 0, 0};
    const f64 walkStart = timing ? es_profile_now_ms() : 0.0;
    f64 mark = timing && phases ? walkStart : 0.0;
    u32 walked = 0, coldDecompose = 0, lodGathers = 0, programAsks = 0, instanceRecords = 0;
    u32 emptyPlacementSets = 0;
    std::array<u64, 3> placementTriangles{};
    u32 eligibleReceivers = 0, causticCullReused = 0;
    u32 materialProgramLookups = 0;
    u32 directLit = 0, directSpared = 0, simpleBaked = 0;
    const bool simpleBakedSurfaces = ctx.render_context.qualityValues().get(QualityValue::SimpleBakedSurfaces) > 0.5f;
    const SceneFogDraw frameFog = ctx.frame ? ctx.frame->sceneFogDraw() : SceneFogDraw::Distance;
    const glm::dvec3 frameAir = frameFog == SceneFogDraw::HeightVertex ? ctx.frame->sceneHeightFogAir() : glm::dvec3(0.0);
    const auto resolveShadingProgram = [&](const MaterialRecord& material, u32 materialId, const Mesh& mesh,
                                           bool skinned, bool envMapped, bool opaque, bool surfaceOnly, const MeshDrawAsk& ask = {}) {
        const u32 shape = u32{mesh.hasNormals} | (u32{skinned} << 1) | (u32{envMapped} << 2)
            | (u32{mesh.hasLightmapUV} << 3) | (u32{mesh.hasTangents} << 5) | (u32{opaque} << 6) | (u32{surfaceOnly} << 7)
            | (u32{mesh.hasUv1} << 8) | (u32{!ask.directLight} << 9) | (static_cast<u32>(ask.fog) << 10) | (u32{ask.simpleBaked} << 12) | (static_cast<u32>(ask.fogCovers) << 13);
        const u64 family = ctx.materials->meshProgramFamily(material, surfaceOnly);
        const u64 hash = family + shape * 17u + (surfaceOnly ? 67u : 0u);
        auto& selected = shadingPrograms[hash % shadingPrograms.size()];
        if (selected.family != family || selected.shape != shape) {
            ++materialProgramLookups;
            MaterialStore::MeshSceneLighting lighting = meshSceneLightingFor(ctx);
            lighting.directLight = ask.directLight;
            lighting.fog = ask.fog;
            lighting.fogCovers = ask.fogCovers;
            lighting.simpleBaked = ask.simpleBaked;
            selected = {family, shape, ctx.materials->meshProgram(materialId, ctx.resources, mesh.hasNormals, skinned,
                envMapped, mesh.hasLightmapUV, false, mesh.hasTangents, false, opaque, surfaceOnly, true, false,
                lighting, mesh.hasUv1)};
        }
        return selected.program;
    };
    // Where the scene's opaque meshes went in the choice of a depth prepass: taken, left out for a cut-out or a bent vertex, or no program to be had.
    u32 prepassTaken = 0, prepassCutout = 0, prepassBent = 0, prepassNoProgram = 0;
    const auto tick = [&](int slot) {
        if (!phases || !timing) return;
        const f64 now = es_profile_now_ms();
        phase[slot] += now - mark;
        mark = now;
    };

    const bool split = primary.casters != CasterSplit::All;
    const bool wantMovers = primary.casters == CasterSplit::Movers;
    // The editor's selection mask (a motion collect with a selection): the selected meshes, as they stand.
    const bool selecting = motion && primary.selection != nullptr;
    const bool checkShadowCaster = shadowDepth && !ctx.causticReceivers;
    const bool useMoverView = checkShadowCaster && wantMovers;
    // The snapped receiver frustum normally holds for many frames. Visibility in this capture
    // depends only on that frustum and the retained bounds, provided neither occlusion test is in use.
    const bool reuseCausticCull = shadowDepth && ctx.causticReceivers && !primary.occlusion && !primary.shadowReceivers
        && (!movingReceivers || (!movingReceivers->occlusion && !movingReceivers->shadowReceivers
                                 && movingReceivers->frustum == primary.frustum));
    if (reuseCausticCull && (caustic_cull_view_ == 0 || !(caustic_frustum_ == primary.frustum))) {
        caustic_frustum_ = primary.frustum;
        ++caustic_cull_view_;
    }
    if (useMoverView) {
        const MoverViewStamp stamp = viewStamp(registry);
        if (mover_view_dirty_ || stamp != mover_view_stamp_) {
            active_movers_.clear();
            if (!movers_.empty()) {
                for (Entity entity : meshView) {
                    if (isMover(entity)) active_movers_.push_back(entity);
                }
            }
            mover_view_stamp_ = stamp;
            mover_view_dirty_ = false;
        }
    }
    // What stands still is drawn a block at a time, and only the rest is visited mesh by mesh. The motion pass has nothing to say of
    // it, and the views that pick entities out one by one visit them all.
    const bool resting = keeping && followResting(primary, read);
    const bool anyRiders = registry.countOf<ecs::PathRiders>() > 0;
    const bool looseView = resting && !useMoverView && !selecting && !ctx.causticReceivers
        && resting_.blockOf(primary.weights.entity) == RestingPieces::NONE;
    const u64 lightRevision = looseView && (sampleProbes || sampleReflections)
        ? hash::combine(probes.revision(), reflections.revision()) : 0;
    const bool wholeView = !useMoverView && !looseView;
    auto at = wholeView ? meshView.begin() : meshView.end();
    const auto end = meshView.end();
    const std::vector<Entity>& listed = useMoverView ? active_movers_ : loose_;
    usize nextListed = 0;
    u32 nextBlock = 0;
    while (true) {
        Entity entity;
        RestingPieces::Block* block = nullptr;
        if (wholeView) {
            if (at == end) break;
            entity = *at;
            ++at;
        } else if (nextListed < listed.size()) {
            entity = listed[nextListed++];
        } else {
            if (looseView && !motion) block = resting_.next(nextBlock);
            if (!block) break;
            entity = block->entities.front();
        }
        if (!useMoverView && split && !ctx.causticReceivers && isMover(entity) != wantMovers) continue;
        if (selecting && !primary.selection->count(entity.id())) continue;
        ++walked;
        const auto& authored = block ? looks_[block->set].mesh : meshView.get<ecs::MeshRenderer>(entity);
        if (checkShadowCaster) {
            // Translucent surfaces may keep rain off what is under them even without a light shadow.
            if (!authored.castShadows && !(ctx.rainCover && !authored.opaque)) continue;
            // The rain effect reads the cover map and cannot be part of that map's draw.
            if (ctx.rainCover && authored.material && ctx.materials && ctx.materials->depthReadsRainCover(authored.material)) continue;
        }
        const ecs::MeshRenderer* described = &authored;
        const bool heated = !depthPass && primary.weights.entity == entity;
        if (heated) {
            shaded = authored;
            applyShading(shaded, ShadingMode::Albedo);
            shaded.texture = {};
            shaded.color = glm::vec4(static_cast<f32>(primary.weights.joint), 0.0f, 0.0f, 1.0f);
            described = &shaded;
        } else if (shading != ShadingMode::Shaded) {
            shaded = authored;
            applyShading(shaded, shading);
            described = &shaded;
        }
        const auto& mesh = *described;
        // Empty indices no longer mean "nothing to draw": a resident mesh keeps
        // its geometry on the GPU and its inline payload deliberately empty.
        if (!mesh.enabled || (mesh.indices.empty() && !mesh.mesh.isValid())) continue;
        auto* target = &primary;
        if (ctx.causticReceivers) {
            // Choose the receiver list before deriving bounds or resolving a retained draw.
            if (!mesh.opaque) continue;
            const auto passes = passesFor(mesh.material);
            if (passes.refracts) continue;
            ++eligibleReceivers;
            if (split) {
                const bool moving = isMover(entity) || passes.untrackedDepth || registry.has<ecs::MeshSkin>(entity)
                    || registry.has<ecs::MeshMorph>(entity);
                if (movingReceivers) {
                    if (moving) target = movingReceivers;
                } else if (moving != wantMovers) continue;
            }
        }

        auto& collect_ctx = *target;
        auto& clips = collect_ctx.clip_state;
        auto& buffers = collect_ctx.buffer_pool;
        auto& draw_list = collect_ctx.draw_list;
        auto& transform = meshView.get<ecs::Transform>(entity);
        // Kept from an earlier walk when nothing it was derived from has changed (MeshProxy); null derives it here.
        MeshProxy* kept = block ? &looks_[block->set].proxy
            : keeping && !heated ? retain(collect_ctx, entity, mesh, transform, read) : nullptr;
        if (block) {
            // The look's draw, placed as one thing the size of the block.
            kept->position = kept->boxCentre = block->centre;
            kept->boxHalf = block->half;
        }
        // The mesh of everything on its way along paths: placed by the vertex stage, so there is a box round where they go and no record of
        // where they are.
        const ecs::PathRiders* riders = anyRiders && !kept ? registry.tryGet<ecs::PathRiders>(entity) : nullptr;
        if (riders && (!riders->set || riders->set->count == 0 || selecting || !ctx.frame)) continue;
        const bool causticCullKept = reuseCausticCull && kept && kept->causticCullView == caustic_cull_view_;
        causticCullReused += causticCullKept;
        glm::vec3 position, scale;
        glm::quat rotation;
        if (kept) {
            // The motion pass draws what moved since the view's last frame, and only what is opaque. A kept draw that did not
            // is passed over here rather than after its cull, which is all the work the walk would have done to reach the same answer.
            if (selecting && kept->placements) continue;
            if (motion && !selecting) {
                if (kept->placements) continue;
                const Pose* pose = poseOf(ctx, entity, kept, false);
                if (!mesh.opaque || !pose || pose->frame != ctx.motion_frame || pose->previous == pose->current) continue;
            }
            if (kept->placements && kept->placements->instances.empty()) continue;
            // A retained mesh already has its world bounds. Cull it before gathering its draw inputs.
            const bool visible = causticCullKept ? kept->causticVisible
                : collect_ctx.visible(kept->boxCentre, kept->boxHalf, kept->depthTested);
            if (reuseCausticCull && !causticCullKept) {
                kept->causticCullView = caustic_cull_view_;
                kept->causticVisible = visible;
            }
            if (!visible) {
                collect_ctx.culled += block ? static_cast<u32>(block->entities.size()) : 1u;
                tick(2);
                continue;
            }
            position = kept->position;
            rotation = kept->rotation;
            scale = kept->scale;
        } else {
            if (!transform.decomposed_) ++coldDecompose;
            // Parallax is a CAMERA trick — a renderable shifted toward the view centre to
            // scroll slower. A shadow pass looks from a light, whose centre means nothing to
            // it, and its map is fitted to unshifted bounds: a caster stands where it is.
            transform.ensureDecomposed();
            position = shadowDepth
                ? rebased(transform)
                : parallaxedWorldPosition(transform, mesh.parallax, collect_ctx.camera);
            // A card turns to THIS view, whichever it is: the Transform keeps what was authored. Placements are each turned by their own
            // record, so a set of them is left as it stands.
            const ecs::Billboard* card = registry.tryGet<ecs::Billboard>(entity);
            rotation = card && card->enabled && !riders && !registry.tryGet<ecs::MeshInstances>(entity)
                ? billboard::facing(card->mode, ctx.view_projection, collect_ctx.camera.eye, position)
                : transform.worldRotation;
            scale = transform.worldScale;
        }
        tick(0);

        // Bounds come from whichever geometry this is: a resident mesh keeps its
        // own, and the inline payload's are recomputed on upload. Reading the
        // component's for a resident mesh would cull it against an empty box.
        const Mesh* resident = kept ? kept->resident : mesh.mesh.isValid() ? ctx.resources.getMesh(mesh.mesh) : nullptr;
        // Only GPU-resident geometry casts: the inline payload takes the CPU path
        // below, which bakes world space into vertices for the BATCH shader — a
        // shader that writes colour, not the depth this pass is here to collect.
        if ((depthPass || riders) && !resident) continue;
        // Many placements of one mesh, drawn as instances of it. What is placed does not move on its own, so the motion pass has nothing to say.
        const ecs::MeshInstances* placements = resident && !riders && (!kept || kept->placements)
            ? registry.tryGet<ecs::MeshInstances>(entity) : nullptr;
        const ecs::MeshInstances* riderLevels = riders ? registry.tryGet<ecs::MeshInstances>(entity) : nullptr;
        if (placements && (placements->transforms.empty() || motion)) continue;
        // Only a surface that draws opaque and unblended has a motion worth writing: what is blended over
        // something has two, and the picture can follow one.
        if (motion && !selecting && !mesh.opaque) continue;

        // A collect with no LOD memory must not select: a shadow map's own screen
        // size means nothing to a player, and borrowing a camera's answer would
        // make the answer the entity's rather than each view's.
        LodLevels levels;
        const ecs::LODGroup* group = nullptr;
        if (collect_ctx.lod.state && resident && !placements && !riders && !kept) {
            const auto* declared = registry.tryGet<ecs::LODGroup>(entity);
            if (declared && declared->enabled) {
                ++lodGathers;
                if (gatherLodLevels(ctx.resources, *declared, *resident, levels)) {
                    group = declared;
                    reportLodAuthoring(levels, warned_lod_);
                }
            }
        }
        tick(1);
        // Small enough, and an impostor with its pictures taken: a card facing this view stands in for the mesh. Only the scene's own
        // views draw one: a card casts no shadow, and a picture has no motion to write.
        if (ctx.purpose == RenderPurpose::Scene && resident && !placements && !riders && !kept && ctx.frame) {
            const auto* stand = registry.tryGet<ecs::Impostor>(entity);
            const RenderFrame::ImpostorAtlas* atlas = stand && stand->enabled ? ctx.frame->impostorAtlas(entity) : nullptr;
            if (atlas && glm::all(glm::greaterThan(glm::abs(scale), glm::vec3(1e-8f)))) {
                glm::vec3 centre;
                f32 radius = 0.0f;
                lod::boundingSphere(position, rotation, scale, resident->localMin, resident->localMax, centre, radius);
                if (radius > 0.0f && lod::screenRelativeSize(ctx.view_projection, centre, radius) * ctx.frame->lodDistanceScale() < stand->screenSize) {
                    if (collect_ctx.frustum.intersectsAABB(centre, glm::vec3(radius))) {
                        u32& cardProgram = mesh.opaque ? cutoutCard : blendedCard;
                        if (!cardProgram) {
                            cardProgram = ctx.frame->batchProgram(mesh.opaque ? BatchVariant::ImpostorCutout
                                                                              : BatchVariant::PremultipliedColor);
                        }
                        const f32 localRadius = 0.5f * glm::length(resident->localMax - resident->localMin);
                        emitImpostorCard(collect_ctx, *atlas, mesh, entity, centre, localRadius, rotation, scale, cardProgram);
                    }
                    continue;
                }
            }
        }
        // A fresh mesh needs its material to decide whether it can be occluded.
        // Keep the answer for the draw key too.
        const MaterialRecord* material = kept ? kept->material
            : (mesh.material != 0 && ctx.materials) ? ctx.materials->find(mesh.material) : nullptr;
        const PlacementMeshes placementGeometry = riders ? riderMeshes(ctx.resources, *resident, riderLevels)
            : !placements ? PlacementMeshes{}
            : kept ? kept->placements->meshes : placementMeshes(ctx.resources, *resident, *placements);
        glm::vec3 placementCentre(0.0f), placementHalf(0.0f);
        glm::vec3 reach(0.0f), localMin(0.0f), localMax(0.0f);
        glm::vec3 aabbCenter(0.0f), halfExtents(0.0f);
        if (kept) {
            aabbCenter = kept->boxCentre;
            halfExtents = kept->boxHalf;
        } else {
            // A vertex hook can put geometry outside the mesh's own box.
            const f32 bend = material ? ctx.materials->vertexBounds(mesh.material) : 0.0f;
            if (placements) {
                glm::vec3 lo, hi;
                meshLocalBounds(placementGeometry, bend, lo, hi);
                // One origin-centred sphere encloses every LOD even when placements rotate or shear.
                reach = glm::vec3(placement_bounds::radius(lo, hi, 0.0f) * placements->maxScale);
                placementCentre = (lo + hi) * 0.5f;
                placementHalf = (hi - lo) * 0.5f;
            } else if (riders) {
                glm::vec3 lo, hi;
                meshLocalBounds(placementGeometry, bend, lo, hi);
                reach = glm::vec3(riderReach(*riders, lo, hi));
            }
            localMin = placements ? placements->originMin - reach : riders ? riders->set->bounds.lo - reach : group ? levels.localMin
                : resident ? resident->localMin : glm::vec3(mesh.localMin, 0.0f);
            localMax = placements ? placements->originMax + reach : riders ? riders->set->bounds.hi + reach : group ? levels.localMax
                : resident ? resident->localMax : glm::vec3(mesh.localMax, 0.0f);
            const glm::vec3 padding(placements || riders ? 0.0f : bend);
            orientedWorldAabb(position, rotation, scale, localMin - padding, localMax + padding,
                              aabbCenter, halfExtents);
            if (resident && !placements && !riders && !group) {
                skinnedWorldBounds(registry, entity, *resident, warned_bones_, aabbCenter, halfExtents);
            }
            const bool depthTested = mesh.opaque || (material && material->depthTest);
            if (!collect_ctx.visible(aabbCenter, halfExtents, depthTested)) {
                ++collect_ctx.culled;
                tick(2);
                continue;
            }
        }
        if (shadowDepth && !collect_ctx.castsIntoView(aabbCenter, glm::length(halfExtents))) {
            collect_ctx.culled += block ? static_cast<u32>(block->entities.size()) : 1u;
            tick(2);
            continue;
        }
        // The pieces of a block this view sees: asked piece by piece on the GPU where that chooses, else here and a run at a time.
        const auto seesOfBlock = [&] {
            collect_ctx.culled += restingRanges(collect_ctx, *block, kept->depthTested, shadowDepth, kept->resident->indexCount);
            return !rest_ranges_.empty() || !rest_few_.empty();
        };
        const bool gpuBlock = block && hasSchedule(ctx) && ctx.placement_schedule->takes(static_cast<u32>(block->pieces.size()));
        if (gpuBlock) {
            rest_ranges_.assign(1, {0, static_cast<u32>(block->pieces.size())});
            rest_few_.clear();
        } else if (block && !seesOfBlock()) {
            tick(2);
            continue;
        }

        if (riders) {
            resident = riderLevel(ctx, placementGeometry, riderLevels, aabbCenter, halfExtents);
            if (!resident) { ++collect_ctx.culled; tick(2); continue; }
        }
        // Nothing visible is worth measuring precisely, so the cull runs first; what
        // survives it is measured on the sphere the whole group shares.
        if (group && collect_ctx.lod.follow) {
            // Cast by what the view draws: the level it settled on last frame (this frame's camera collect comes after the
            // shadows), nothing where it culled, the finest where it has not looked lately.
            u8 settled = 0;
            const auto& state = *collect_ctx.lod.state;
            if (!state.recent(collect_ctx.lod.view, entity, 2, settled)) settled = 0;
            const u8 shown = settled == lod::kCulled ? settled : state.drawn(collect_ctx.lod.view, entity, settled, levels.set.count);
            if (shown == lod::kCulled) { ++collect_ctx.culled; tick(2); continue; }
            resident = levels.mesh[shown];
        } else if (group) {
            glm::vec3 centre(0.0f);
            f32 radius = 0.0f;
            lod::boundingSphere(position, rotation, scale, localMin, localMax, centre, radius);
            const f32 screenSize = lod::screenRelativeSize(ctx.view_projection, centre, radius) * (ctx.frame ? ctx.frame->lodDistanceScale() : 1.0f);
            auto& state = *collect_ctx.lod.state;
            const u32 view = collect_ctx.lod.view;
            const u8 level = lod::selectLevel(levels.set, screenSize, state.lastLevel(view, entity));
            // The same size with no memory behind it. Recorded rather than derived
            // later: the two differing IS hysteresis holding a level, and an editor
            // that recomputed it would be a second selector free to disagree.
            const u8 unbiased = lod::selectLevel(levels.set, screenSize, 0);
            state.remember(view, entity, level, unbiased, levels.set.count, screenSize);
            // The POLICY's answer, not the one a creator is holding up to look at:
            // a preview is an editor's question about this view, and counting it
            // would put it in a shipped frame's profile.
            if (collect_ctx.lod.counts) collect_ctx.lod.counts->record(level);
            const u8 shown = state.drawn(view, entity, level, levels.set.count);
            if (shown == lod::kCulled) { ++collect_ctx.culled; tick(2); continue; }
            resident = levels.mesh[shown];
        }
        // One level of a group whose levels are whole entities: drawn while its group, in this view, is at that level, and while it
        // fades from it or into it (lodFade, which the record's alpha carries: a material whose alpha is coverage dissolves with it).
        f32 lodFade = 1.0f;
        if (const auto* member = kept ? nullptr : registry.tryGet<ecs::LODMember>(entity)) {
            const u8 at = memberGroupLevel(registry, collect_ctx, ctx, *member);
            const u8 mine = static_cast<u8>(member->level);
            if (collect_ctx.lod.state && !collect_ctx.lod.follow && at != lod::kCulled) {
                lodFade = collect_ctx.lod.state->weight(collect_ctx.lod.view, Entity::fromRaw(member->group), mine, lod::kFadeSeconds);
            } else {
                lodFade = at == mine ? 1.0f : 0.0f;
            }
            if (!(lodFade > 0.0f)) { ++collect_ctx.culled; tick(2); continue; }
        }
        tick(2);

        // How big a texture this mesh needs here: a texel about a pixel at the nearest point of its sphere. The scene's own views
        // only — a shadow map's texels are not anyone's pixels — and only where the mesh says how much texture its surface holds.
        // Placements are measured one by one where they are walked (emitPlacements), and asked for below.
        const bool wantsTextures = collectTextureDemand && (mesh.texture.isValid() || mesh.normalMap.isValid()
            || (material && !material->textures.empty()));
        // A retained set can pass its shared bounds test without any placement surviving. Decide
        // that before resolving the program and other draw inputs, which only a surviving set uses.
        PlacementReach placementReach{};
        const bool choosing = kept && placements && mesh_programs_[0] != 0 && resident->isDrawable();
        GpuPlacementPlan gpuPlan;
        if (choosing) gpuPlan = planGpuPlacements(ctx, collect_ctx, *placements, *kept, placementGeometry, wantsTextures, placementReach);
        const auto* placementSelection = choosing && !gpuPlan.taken
            ? selectKeptPlacements(ctx, collect_ctx, *placements, *kept, placementGeometry, wantsTextures, placementReach)
            : nullptr;
        if ((gpuPlan.taken && !gpuPlan.any)
            || (placementSelection && std::ranges::all_of(placementSelection->lists, [](const auto& list) { return list.empty(); }))) {
            ++emptyPlacementSets;
            tick(4);
            continue;
        }
        if (block && wantsTextures) {
            wantTexturesOf(ctx, mesh, material,
                           textureSideFor(scenePixelsPerUnit, restingReach(*block, collect_ctx.camera.eye), resident->uvDensity));
        } else if (wantsTextures && riders) {
            const glm::vec4 eye = collect_ctx.camera.eye;
            const f32 nearest = glm::length(glm::max(glm::abs(glm::vec3(eye) - aabbCenter) - halfExtents, glm::vec3(0.0f)));
            const glm::mat3 linear(riders->local);
            const f32 grow = std::max({glm::length(linear[0]), glm::length(linear[1]), glm::length(linear[2])})
                * std::max({std::abs(scale.x), std::abs(scale.y), std::abs(scale.z)});
            wantTexturesOf(ctx, mesh, material,
                           textureSideFor(scenePixelsPerUnit, grow / (eye.w > 0.5f ? std::max(nearest, reach.x) : 1.0f), resident->uvDensity));
        } else if (wantsTextures && resident && !placements) {
            glm::vec3 centre(0.0f);
            f32 radius = 0.0f;
            lod::boundingSphere(position, rotation, scale, resident->localMin, resident->localMax, centre, radius);
            const glm::vec4 eye = collect_ctx.camera.eye;
            const f32 distance = eye.w > 0.5f ? std::max(glm::length(glm::vec3(eye) - centre) - radius, 1e-3f) : 1.0f;
            const f32 grow = std::max({std::abs(scale.x), std::abs(scale.y), std::abs(scale.z)});
            wantTexturesOf(ctx, mesh, material, textureSideFor(scenePixelsPerUnit, grow / distance, resident->uvDensity));
        }

        const auto casterPasses = shadowDepth && material ? passesFor(mesh.material) : MaterialPasses{};
        // The built-in depth shader needs neither the albedo nor the surface maps. Keep those inputs for cut-outs and vertex hooks.
        const bool plainShadow = shadowDepth && !casterPasses.customDepth;
        u32 textureId = plainShadow ? 0 : ctx.white_texture_id;
        if (!plainShadow && mesh.texture.isValid()) {
            if (Texture* tex = ctx.resources.getTexture(mesh.texture)) {
                textureId = tex->getId();
            }
        }
        MeshDrawKeys keys{};
        if (selecting) {
            // The mask's coverage, through the motion program with no movement in it. A skinned mesh is placed by bones
            // the motion records take from last frame's pose, which a still selection has none of: the editor outlines it itself.
            const MeshProgramFacts facts =
                kept ? kept->facts : meshFactsFromEntity(ctx, registry, entity, mesh, resident, warned_bones_);
            if (facts.skinned || !resident) continue;
            keys = { meshVariant(facts.hasNormals, false, false, false, false, false, false, false, false, true, facts.tangents), 0 };
        } else if (motion) {
            // What was drawn last frame and what is drawn now, for THIS view. Nothing known, or nothing changed,
            // means the camera's own motion says it all and the temporal pass already has that.
            const Pose* pose = poseOf(ctx, entity, kept, false);
            if (!pose || pose->frame != ctx.motion_frame
                || (pose->previous == pose->current && pose->bonesPrevious == pose->bonesCurrent
                    && pose->clockPrevious == pose->clockCurrent)) {
                continue;
            }
            const MeshProgramFacts facts =
                kept ? kept->facts : meshFactsFromEntity(ctx, registry, entity, mesh, resident, warned_bones_);
            // A palette of a different size than last frame's has no joint-for-joint past to follow.
            if (facts.skinned && pose->bonesPrevious.size() != pose->bonesCurrent.size()) continue;
            keys = { meshVariant(facts.hasNormals, false, false, facts.skinned, false, false, false, false, false, true, facts.tangents), 0 };
        } else if (kept) {
            MeshProgramFacts facts = kept->facts;
            if (!plainShadow) facts.normalTextureId = normalTextureOf(ctx, mesh, facts);
            keys = meshDrawFrom(ctx, entity, facts, shadowDepth);
        } else {
            keys = meshDrawFor(ctx, registry, entity, mesh, resident, shadowDepth, warned_bones_, heated, !plainShadow);
        }
        const u32 normalTextureId = keys.normalTextureId;

        BatchDrawKey key{
            .stage = ctx.current_stage,
            .layer = mesh.layer,
            .shaderId = ctx.batch_shader_id,
            .blend = BlendMode::Normal,
            .textureId = textureId,
            .normalTextureId = normalTextureId,
            .shadowTextureId = ctx.shadow_texture_id,
            .envTextureId = ctx.environment_texture_id,
            .depth = collect_ctx.camera.viewDepth(riders ? aabbCenter : position),
            .y = position.y,
            .entity = entity,
            .type = RenderType::Mesh,
        };

        if (!depthPass && ctx.frame) {
            const u32 reflection = ctx.frame->planarTextureFor(entity);
            if (reflection != 0) {
                key.envTextureId = reflection;
                key.planarIndex = draw_list.addPlanar(ctx.frame->planarConstants());
            }
        }

        // An opaque surface says so itself rather than waiting for a depth layer:
        // no blending, depth written AND tested — the only way one mesh hides
        // another. Opaque sorts ahead of blended within a layer, so 2D stays on top.
        if (mesh.opaque) {
            key.stage = RenderStage::Opaque;
            key.blend = BlendMode::None;
            key.depthTest = true;
            key.depthWrite = true;
        }
        if (mesh.cullBackfaces) key.cull = static_cast<u8>(CullMode::Back);

        // Material resolve mirrors SpritePlugin: an unregistered handle falls back to
        // the default batch shader; a material owns shading fully, so it takes
        // precedence over the lit toggle.
        if (mesh.material != 0) {
            if (const MaterialRecord* m = material) {
                key.shaderId = (m->shader != 0) ? m->shader : ctx.batch_shader_id;
                // An opaque mesh is drawn unblended whatever its material's blend says: the material's 0 is Normal, which
                // every material file names by default, and it left every opaque material surface blending — so it wrote
                // no surface record (screen-space reflections and rain read nothing) and a cut-out lost its alpha-to-coverage.
                key.blend = mesh.opaque ? BlendMode::None : m->blend;
                key.materialId = mesh.material;
                // Depth likewise, or a sphere's far side draws over its near side: a new material says depthTest false, and
                // the surface reads as the inside of a bowl, under light and shadow that look wrong for no reason a person can see.
                key.depthTest = mesh.opaque || m->depthTest;
                key.depthWrite = mesh.opaque || m->depthWrite;
                key.cull = static_cast<u8>(m->cull);
                key.depthBias = m->depthBias;
            }
        } else if (mesh.lit && ctx.frame) {
            if (litProgram == 0) litProgram = ctx.frame->batchProgram(BatchVariant::Lit);
            if (litProgram != 0) key.shaderId = litProgram;
        }

        // Casting into a shadow map: opaque and depth-tested whatever the camera's
        // pass makes it, and none of the three ways to describe a surface — lit, a
        // normal map, a material. LAST, so the pass outranks all three.
        if (depthPass) {
            key.stage = RenderStage::Opaque;
            key.blend = BlendMode::None;
            key.depthTest = true;
            key.depthWrite = true;
            key.materialId = 0;
            key.shadowTextureId = 0;
            key.envTextureId = 0;
        }

        // Resident geometry: only the transform is written for the frame. Its
        // vertices are local-space and untouched, so the CPU loop below — which
        // exists to bake world space into every vertex — is skipped entirely.
        if (resident && mesh_programs_[0] != 0) {
            if (!resident->isDrawable()) continue;
            // The pose, when this entity says what moves it. The bones are
            // world-space, so the entity's own transform is not read — which is
            // what glTF requires of a skinned mesh.
            const u32 poseSize = kept || riders ? 0u : skinPose(registry, entity, *resident, pose_scratch_, warned_bones_);
            // Posed already this frame by the skin cache: the draw reads the posed copy as unskinned geometry in world space,
            // through the program a static mesh has. The motion pass poses in its vertex stage still, with last frame's pose beside it,
            // and so does the weight view, which colours by the joints the posed copy no longer carries to the program.
            BufferHandle cachedSkin = BufferHandle::Invalid;
            if (poseSize > 0 && !motion && !heated && !placements && ctx.frame) {
                if (SkinCache* cache = ctx.frame->skinCache()) {
                    cachedSkin = cache->bufferFor(entity);
                    if (cachedSkin != BufferHandle::Invalid) cache->noteDraw();
                }
            }
            const bool cached = cachedSkin != BufferHandle::Invalid;
            const bool skinned = poseSize > 0 && !cached;
            const u32 drawVariant = cached ? (keys.variant & ~8u) : keys.variant;

            tick(4);
            ++programAsks;
            // Under the mobile lighting a draw no light reaches takes a program without the lights: a baked wall, a prop in the dark. Where its
            // lightmap is its light, the quality level may have it drawn as its colour and that light alone.
            MeshDrawAsk ask;
            if (ctx.lighting_mobile && !depthPass && !motion && ctx.frame && (key.materialId != 0 || (drawVariant & MESH_VARIANT_MOBILE) != 0)) {
                const bool lightmapped = resident->hasLightmapUV && !skinned && !cached && drawsLightmap(ctx, registry, entity);
                ask.directLight = ctx.frame->directLightReaches(aabbCenter, halfExtents, lightmapped);
                ask.simpleBaked = !ask.directLight && lightmapped && simpleBakedSurfaces;
                ++(ask.directLight ? directLit : directSpared);
                simpleBaked += ask.simpleBaked;
            }
            ask.fog = frameFog;
            ask.fogCovers = fogCoversOf(key.blend).value_or(FogCovers::Surface);
            if (frameFog == SceneFogDraw::HeightVertex && !depthPass && !motion) {
                // Its edges at the size it stands at: the world's box over its own.
                const f32 own = glm::length(resident->localMax - resident->localMin);
                const f32 stands = block ? block->longest
                    : riders ? reach.x * std::max({std::abs(scale.x), std::abs(scale.y), std::abs(scale.z)}) : glm::length(halfExtents);
                const f32 edge = own > 0.0f ? resident->longestEdge * 2.0f * stands / own : std::numeric_limits<f32>::max();
                if (!RenderFrame::heightFogAtVertices(frameAir, edge, aabbCenter.y - halfExtents.y)) ask.fog = SceneFogDraw::HeightPixel;
            }
            // The batch program uses a different vertex layout. A material with a mesh
            // program of its own can draw without linking the stock colour program.
            const u32 materialProgram = key.materialId != 0 && ctx.materials
                ? resolveShadingProgram(*material, key.materialId, *resident, skinned,
                                        key.envTextureId != 0, key.blend == BlendMode::None, false, ask)
                : 0;
            // The surface record (256) has its own pass after the colour draw.
            const u32 program = materialProgram != 0 ? materialProgram : meshProgram(ctx, drawVariant & ~256u, false, ask);
            tick(3);
            if (program != 0) {
                if (key.materialId != 0 && materialProgram == 0) {
                    if (!warned_material_) {
                        warned_material_ = true;
                        ES_LOG_WARN("MeshRenderer: material {} has no mesh variant; using the mesh shader",
                                    key.materialId);
                    }
                    key.materialId = 0;
                }
                key.shaderId = program;
                // The shape the mesh was REALIZED in, not a second derivation:
                // the record is read through that layout, so the fact that built
                // it must pack it. (It already excludes a skinned mesh.)
                const bool lightmapped = resident->hasLightmapUV && !motion;
                // A skinned motion draw carries last frame's palette in the records right behind its own: three
                // texels a bone from texel 8 on, which the shader reaches by index like any other texel.
                // A chunked skin writes each chunk's palette into a record of the chunk's own as it is drawn (below).
                const bool chunked = skinned && resident->isChunked();
                const u32 paletteRecords = motion && skinned && !chunked
                    ? (3 * poseSize + MESH_INSTANCE_TEXELS - 1) / MESH_INSTANCE_TEXELS : 0;
                u32 instOffset = 0;
                // A placement set emits its own records below. Its parent's record is never drawn. A block's are written already, and path
                // traffic has none.
                const u32 bytes = MESH_INSTANCE_STRIDE * (1 + paletteRecords);
                u8* dst = placements || block || riders ? nullptr : buffers.allocMeshRecords(bytes, instOffset);
                if (dst && kept) {
                    // Retained draws have no skin, placements with a parent record, or per-member fade.
                    // Fill the whole record, including padding and the empty bake rect, on every reuse.
                    static_assert(sizeof(glm::mat3x4) == 3 * 16);
                    std::memcpy(dst + MESH_INSTANCE_TEXEL_MODEL * 16, &kept->modelRows, sizeof(kept->modelRows));
                    std::memcpy(dst + MESH_INSTANCE_TEXEL_TINT * 16, &mesh.color, 16);
                    std::memcpy(dst + MESH_INSTANCE_TEXEL_NORMAL * 16, &kept->normalRows, sizeof(kept->normalRows));
                    std::memset(dst + MESH_INSTANCE_TEXEL_LIGHTMAP * 16, 0, 16);
                } else if (dst) {
                    // Every texel the variant does not write reads as absent.
                    std::memset(dst, 0, bytes);
                    const glm::vec4 tint{mesh.color.r, mesh.color.g, mesh.color.b, mesh.color.a * lodFade};
                    std::memcpy(dst + MESH_INSTANCE_TEXEL_TINT * 16, &tint, 16);
                }
                // The shapes, whether or not bones move it: the two deform the
                // same vertices, and a morph target is what the mesh is BEFORE a
                // pose is applied to it.
                if (!kept && !riders && resident->isMorphable()) {
                    MorphConstants shapes{};
                    if (morphShapes(registry, entity, *resident, shapes)) {
                        key.morphIndex = draw_list.addMorphShapes(shapes);
                        key.morphTextureId = static_cast<u32>(resident->morphTexture);
                    }
                }
                if (skinned) {
                    // A chunked skin uploads each chunk's bones with the chunk's draw instead (below).
                    if (!chunked) {
                        key.skinOffset = draw_list.addSkinMatrices(pose_scratch_.data(), poseSize);
                        key.skinCount = poseSize;
                    }
                } else if (dst && !kept) {
                    const glm::mat4 model = cached ? glm::mat4(1.0f)
                                          : glm::translate(glm::mat4(1.0f), position)
                                          * glm::mat4_cast(rotation)
                                          * glm::scale(glm::mat4(1.0f), scale);
                    // Three rows, not four columns: the row the shader rebuilds is
                    // the one an affine transform never varies.
                    for (u32 row = 0; row < 3; ++row) {
                        const glm::vec4 r{model[0][row], model[1][row], model[2][row], model[3][row]};
                        std::memcpy(dst + (MESH_INSTANCE_TEXEL_MODEL + row) * 16, &r, 16);
                    }
                    if (resident->hasNormals) {
                        // Written per object rather than derived per vertex: this is
                        // the transform a normal takes under a non-uniform scale.
                        const glm::mat3 nrm = cached ? glm::mat3(1.0f)
                                            : glm::transpose(glm::inverse(glm::mat3(model)));
                        for (u32 row = 0; row < 3; ++row) {
                            std::memcpy(dst + (MESH_INSTANCE_TEXEL_NORMAL + row) * 16, &nrm[row][0], 12);
                        }
                    }
                }
                const ecs::MeshLightmap* lampedBy = nullptr;
                if (!plainShadow && !skinned && lightmapped) {
                    // A zero scale where this object has no bake — the shader
                    // reads it as "none" rather than as an atlas of black, which
                    // an unlit surface would wear as darkness it never had.
                    glm::vec4 rect{0.0f};
                    if (const auto* baked = registry.tryGet<ecs::MeshLightmap>(entity)) {
                        if (Texture* atlas = ctx.resources.getTexture(baked->lightmap)) {
                            rect = baked->scaleOffset;
                            key.lightmapTextureId = atlas->getId();
                            lampedBy = baked;
                        }
                    }
                    if (dst) std::memcpy(dst + MESH_INSTANCE_TEXEL_LIGHTMAP * 16, &rect, 16);
                }
                if (selecting && dst) {
                    // No movement: "last frame" is this frame's camera times where the mesh stands now, so the program
                    // writes zero motion, the depth, and full coverage.
                    const glm::vec4 still{0.0f};
                    std::memcpy(dst + MESH_INSTANCE_TEXEL_TINT * 16, &still, 16);
                    const glm::mat4 model = kept ? kept->model()
                        : glm::translate(glm::mat4(1.0f), position) * glm::mat4_cast(rotation) * glm::scale(glm::mat4(1.0f), scale);
                    const glm::mat4 now = ctx.motion_prev_view_projection * model;
                    for (u32 row = 0; row < 4; ++row) {
                        const glm::vec4 r{now[0][row], now[1][row], now[2][row], now[3][row]};
                        std::memcpy(dst + (MESH_INSTANCE_TEXEL_NORMAL + row) * 16, &r, 16);
                    }
                } else if (motion && dst) {
                    // This record is the motion pass's own, so the texels a lit draw keeps its tint, normal
                    // matrix and bake in are free: last frame's shift in the tint's, and last frame's
                    // view-projection times last frame's model — as rows, so the shader dots them with the local position.
                    const Pose& pose = *poseOf(ctx, entity, kept, false);
                    const glm::vec4 jitter{ctx.motion_prev_jitter, 0.0f, 0.0f};
                    std::memcpy(dst + MESH_INSTANCE_TEXEL_TINT * 16, &jitter, 16);
                    // A rigid mesh's last place is its last model, so the matrix is the two together; a skinned
                    // one is placed by its bones, which the shader applies first, so only the camera goes here.
                    const glm::mat4 before = skinned ? ctx.motion_prev_view_projection
                                                     : ctx.motion_prev_view_projection * pose.previous;
                    for (u32 row = 0; row < 4; ++row) {
                        const glm::vec4 r{before[0][row], before[1][row], before[2][row], before[3][row]};
                        std::memcpy(dst + (MESH_INSTANCE_TEXEL_NORMAL + row) * 16, &r, 16);
                    }
                    if (skinned && !chunked) {
                        for (u32 bone = 0; bone < poseSize; ++bone) {
                            const glm::mat4& m = pose.bonesPrevious[bone];
                            for (u32 row = 0; row < 3; ++row) {
                                const glm::vec4 r{m[0][row], m[1][row], m[2][row], m[3][row]};
                                std::memcpy(dst + (MESH_INSTANCE_TEXELS + bone * 3 + row) * 16, &r, 16);
                            }
                        }
                    }
                } else if (!block && !selecting && !motion && ctx.track_motion && !shadowDepth) {
                    const auto left = left_rest_.empty() ? left_rest_.end() : left_rest_.find(entity.id());
                    trackPose(*poseOf(ctx, entity, kept, true), ctx,
                              poseSize > 0 ? glm::mat4(1.0f)
                              : kept  ? kept->model()
                                      : glm::translate(glm::mat4(1.0f), position)
                                            * glm::mat4_cast(rotation)
                                            * glm::scale(glm::mat4(1.0f), scale),
                              poseSize > 0 ? &pose_scratch_ : nullptr, left != left_rest_.end() ? &left->second : nullptr,
                              riders ? riders->set->table->clock : 0.0);
                }

                // A draw reading its own atlas does not ask for IRRADIANCE, and asks
                // for its reflection either way — a lightmapped wall mirrors the room
                // like anything else. At the ENTITY's position: bones place a skin.
                const bool lamped = !depthPass && ctx.frame && lampedBy && !lampedBy->lamps.empty();
                if (block && (sampleProbes || sampleReflections)) {
                    lightResting(ctx, *block, sampleProbes && key.lightmapTextureId == 0, !resident->hasLightmapUV, lightRevision);
                    if (block->light_per_pixel) key.probeGridTextureId = probes.atlasTexture();
                } else if (sampleProbes || sampleReflections || lamped) {
                    ProbeConstants probe;
                    if (lamped) bakedLampRun(*ctx.frame, *lampedBy, probe);
                    // Per pixel where the program can read the atlas: a mesh with lightmap UVs is compiled with
                    // the bake's sampler on that unit, so it keeps the one value its position reads.
                    // By the mesh's world box, not its origin: an imported level's origins are wherever the file put them.
                    const bool volume = sampleProbes && key.lightmapTextureId == 0
                        && probes.sampleBox(aabbCenter, halfExtents, probe, !resident->hasLightmapUV);
                    if (volume && probe.irradiance[0].w > 1.5f) key.probeGridTextureId = probes.atlasTexture();
                    if (volume) probes.noteDraw(probe.irradiance[0].w > 1.5f);
                    const u32 slot = sampleReflections ? reflections.slotForBox(aabbCenter, halfExtents) : 0;
                    probe.reflection.x = static_cast<f32>(slot);
                    if (volume || slot != 0 || lamped) key.probeIndex = draw_list.addProbe(probe);
                }

                // While a program compiles, draw with the preview program and skip the prepass, which would leave nothing.
                const MaterialRecord* previewMaterial = nullptr;
                bool readyForPrepass = true;
                if (checkPrograms && key.shaderId != 0) {
                    GfxDevice& device = buffers.device();
                    // Many meshes share a program. A pending one only needs another
                    // driver poll on a later collect. Slots remember the full handle.
                    auto& status = programStatuses[key.shaderId % programStatuses.size()];
                    if (status.id != key.shaderId) {
                        status = {key.shaderId, device.programReady(ShaderHandle{key.shaderId})};
                    }
                    readyForPrepass = status.ready;
                    // The preview has neither the material's vertex hook nor its alpha coverage.
                    // Wait for the real program when the preview would draw a different shape.
                    if (!status.ready && !ctx.exact_programs && (key.materialId == 0
                        || (!ctx.materials->hasVertexHook(key.materialId) && !ctx.materials->alphaIsCoverage(key.materialId)))) {
                        const u32 preview = previewProgram(ctx, drawVariant);
                        if (preview != 0 && device.programReady(ShaderHandle{preview})) {
                            if (key.materialId != 0) previewMaterial = material;
                            key.shaderId = preview;
                            key.materialId = 0;
                            ES_PROFILE_COUNTER("render.mesh.previewing", ++waiting_materials_);
                        }
                    }
                }
                // Tint the staged copy only. A skin can draw the same record for
                // several chunks, so apply this once before it splits into draws.
                const auto tintPreview = [&](u32 offset, u32 count) {
                    const auto multiplier = ctx.materials->previewTint(*previewMaterial);
                    if (multiplier == glm::vec4(1.0f) || count == 0) return;
                    auto* records = buffers.meshRecordData(offset, count * MESH_INSTANCE_STRIDE);
                    for (u32 i = 0; i < count; ++i) {
                        auto* colour = records + i * MESH_INSTANCE_STRIDE + MESH_INSTANCE_TEXEL_TINT * 16;
                        glm::vec4 tint;
                        std::memcpy(&tint, colour, sizeof(tint));
                        tint *= multiplier;
                        std::memcpy(colour, &tint, sizeof(tint));
                    }
                };
                if (previewMaterial && !placements && !block && !riders) tintPreview(instOffset, 1);
                // Where an effect reads the G-buffer, the surface pass's program writes this draw's surface into it, drawn right after the
                // colour (DrawList): the material's own surface with the lighting taken out, or the mesh shader's. Not a preview's: it
                // stands in for a shape still compiling, and the record waits for that shape's own.
                if (ctx.gbuffer && !shadowDepth) {
                    if (key.materialId != 0 && ctx.materials) {
                        key.surfaceShaderId = resolveShadingProgram(*material, key.materialId, *resident, skinned,
                            key.envTextureId != 0, key.blend == BlendMode::None, true);
                    } else if ((drawVariant & 256u) != 0 && key.shaderId == program) {
                        key.surfaceShaderId = meshProgram(ctx, drawVariant | MESH_VARIANT_SURFACE);
                    }
                }
                const auto passes = shadowDepth ? casterPasses : passesFor(key.materialId);
                // A caster whose material bends it casts the bent shape, and one whose alpha is coverage casts
                // only where it is opaque: the depth program gets the material's hook and cutoff, and the draw
                // keeps the material so its params are bound.
                if (shadowDepth && passes.customDepth) {
                    const u32 bentDepth = materialDepthProgram(mesh.material, *resident, skinned, false);
                    if (bentDepth != 0) {
                        key.shaderId = bentDepth;
                        key.materialId = mesh.material;
                    }
                }
                // The scene's depth prepass: an opaque, unblended, depth-writing surface has its depth drawn first by a program on its own vertex stage,
                // and is shaded only where that depth is the nearest. Not what reads the picture behind it, and not the views that change what a
                // surface is drawn as.
                if (collectDepthPrepass && readyForPrepass && mesh.opaque && key.stage == RenderStage::Opaque
                    && key.blend == BlendMode::None && key.depthTest && key.depthWrite && shading == ShadingMode::Shaded && !heated
                    && !passes.refracts) {
                    if (key.materialId != 0 && ctx.materials && ctx.materials->writesFragmentDepth(key.materialId, key.shaderId)) {
                        // Only the colour fragment has the authored depth. A vertex-only prepass would write a different value.
                        ++prepassNoProgram;
                    } else if (passes.coverage) {
                        // Its alpha is coverage: a program that writes the same coverage, under the alpha-to-coverage the colour pass draws with.
                        key.depthShaderId = materialDepthProgram(key.materialId, *resident, skinned, true);
                        if (key.depthShaderId != 0) ++prepassTaken; else ++prepassCutout;
                    } else if (passes.textureDepth) {
                        // Height pages can place neighboring terrain patches on the same samples.
                        // Let the color draw decide visibility with its ordinary depth test.
                        ++prepassBent;
                    } else if (passes.customDepth) {
                        // A material that bends its vertices: the depth program carries the same bend.
                        key.depthShaderId = materialDepthProgram(key.materialId, *resident, skinned, false);
                        if (key.depthShaderId != 0) ++prepassTaken; else ++prepassBent;
                    } else {
                        u32 depthVariant = kept ? meshDrawFrom(ctx, entity, kept->facts, true).variant
                                                : meshDrawFor(ctx, registry, entity, mesh, resident, true, warned_bones_, false, false).variant;
                        if (cached) depthVariant &= ~8u;
                        key.depthShaderId = meshProgram(ctx, depthVariant | MESH_VARIANT_PREPASS);
                        if (key.depthShaderId != 0) ++prepassTaken; else ++prepassNoProgram;
                    }
                }
                key.layoutId = LayoutId::MeshInstance;
                key.instanceCount = 1;
                key.instanceStride = MESH_INSTANCE_STRIDE;
                const bool wire = shading == ShadingMode::Wireframe;
                if (wire) key.depthBias = kWireFillBias;
                // One draw of `count` records; alpha-to-tip cutouts add a blended second draw without depth or surface.
                BufferHandle cutBuffer = BufferHandle::Invalid;
                u32 cutIndexCount = 0;
                // One draw of the run `firstIndex`, `indexCount` of what `emit` would draw: the whole of it, or a skin chunk.
                const auto emitRange = [&](const Mesh& geo, u32 offset, u32 count, u32 firstIndex, u32 indexCount,
                                           std::span<const Entity> members = {}) {
                    BatchDrawKey drawn = key;
                    drawn.instanceCount = count;
                    drawn.vertexBuffer = cached && &geo == resident ? cachedSkin : geo.vertexBuffer;
                    drawn.indexBuffer = cutBuffer != BufferHandle::Invalid ? cutBuffer : geo.indexBuffer;
                    drawn.vertexLayout = geo.layout;
                    pushBatchDraw(draw_list, clips, offset, 0, firstIndex, indexCount, drawn, members);
                    if (passes.tips && !wire) {
                        const u32 tipProgram = ctx.materials->meshProgram(key.materialId, ctx.resources, geo.hasNormals, skinned,
                                                                          key.envTextureId != 0, geo.hasLightmapUV, false,
                                                                          geo.hasTangents, true, false);
                        if (tipProgram != 0) {
                            BatchDrawKey tips = drawn;
                            tips.shaderId = tipProgram;
                            tips.stage = RenderStage::Transparent;
                            tips.blend = BlendMode::Normal;
                            tips.depthWrite = false;
                            // A pass that reads the scene behind it is drawn over its own surface, at that surface's depth: brought
                            // a hair nearer, or the depth test that keeps only what is nearer refuses all of it.
                            if (ctx.materials->usesSceneDepth(key.materialId)) tips.depthBias = static_cast<i16>(-kWireFillBias);
                            pushBatchDraw(draw_list, clips, offset, 0, firstIndex, indexCount, tips, members);
                        }
                    }
                    // The outline: the same instances grown along their normals and seen from inside, so only what reaches past
                    // the surface shows. Opaque surfaces only; it casts no shadow and writes no surface record.
                    if (passes.outline && !wire && key.stage == RenderStage::Opaque && key.blend == BlendMode::None) {
                        const u32 outlineProgram = ctx.materials->meshProgram(key.materialId, ctx.resources, geo.hasNormals, skinned,
                                                                              key.envTextureId != 0, geo.hasLightmapUV, false,
                                                                              geo.hasTangents, false, false, false, true, true);
                        if (outlineProgram != 0) {
                            BatchDrawKey outline = drawn;
                            outline.shaderId = outlineProgram;
                            outline.cull = static_cast<u8>(CullMode::Front);
                            outline.depthShaderId = 0;
                            outline.surfaceShaderId = 0;
                            pushBatchDraw(draw_list, clips, offset, 0, firstIndex, indexCount, outline, members);
                        }
                    }
                };
                const auto emit = [&](const Mesh& geo, u32 offset, u32 count, u32 level = 0) {
                    if (previewMaterial && placements) tintPreview(offset, count);
                    if (timing && sceneView && placements) {
                        placementTriangles[level] += static_cast<u64>(geo.indexCount / 3) * count;
                    }
                    emitRange(geo, offset, count, cutBuffer != BufferHandle::Invalid ? 0 : geo.firstIndex,
                              cutBuffer != BufferHandle::Invalid ? cutIndexCount : geo.indexCount);
                };
                if (block) {
                    const bool lit = block->lit && (sampleProbes || sampleReflections);
                    if (gpuBlock) {
                        // The records the GPU writes are the pieces' own, in no order known here: nothing to tint for a preview, no second
                        // draw to read them again, and no light to give each.
                        if (!previewMaterial && !passes.outline && !wire && !lit
                            && emitGpuBlock(ctx, collect_ctx, *block, kept->depthTested, *resident, key)) {
                            continue;
                        }
                        if (!seesOfBlock()) continue;
                    }
                    // Whole runs, as many as one draw has room for the light of.
                    constexpr u32 kLitMost = PROBE_MAX_INSTANCES / RestingPieces::RUN * RestingPieces::RUN;
                    const auto emitPieces = [&](u32 offset, std::span<const Entity> members, std::span<const ProbeConstants> light) {
                        key.entity = members.front();
                        if (lit) {
                            key.probeIndex = draw_list.addProbes(light);
                            key.probeEach = true;
                            if (sampleProbes) probes.noteDraw(block->light_per_pixel);
                        }
                        emitRange(*resident, offset, static_cast<u32>(members.size()), resident->firstIndex, resident->indexCount, members);
                    };
                    if (previewMaterial) {
                        // Tinted for the wait, and what is kept is not the preview's to colour: all of it is drawn from copies.
                        for (const RestRange& range : rest_ranges_) {
                            for (u32 i = 0; i < range.count; ++i) rest_few_.push_back(range.first + i);
                        }
                        rest_ranges_.clear();
                    }
                    if (!rest_ranges_.empty()) draw_list.hold(block->span);
                    for (const RestRange& range : rest_ranges_) {
                        for (u32 done = 0; done < range.count;) {
                            const u32 first = range.first + done;
                            const u32 count = lit ? std::min(range.count - done, kLitMost) : range.count;
                            done += count;
                            key.resident = hash::combine(block->span->serial, first) | 1u;
                            emitPieces((block->span->first + first) * MESH_INSTANCE_STRIDE, std::span<const Entity>(block->entities).subspan(first, count),
                                       lit ? std::span<const ProbeConstants>(block->light).subspan(first, count) : std::span<const ProbeConstants>{});
                        }
                    }
                    // The few seen of the other runs, copied side by side: a draw for each gap between them would cost more.
                    key.resident = 0;
                    for (usize done = 0; done < rest_few_.size();) {
                        const u32 left = static_cast<u32>(rest_few_.size() - done);
                        const u32 count = lit ? std::min(left, kLitMost) : left;
                        u32 offset = 0;
                        u8* copies = buffers.allocMeshRecords(count * MESH_INSTANCE_STRIDE, offset);
                        few_entities_.clear();
                        few_light_.clear();
                        for (u32 i = 0; i < count; ++i) {
                            const u32 piece = rest_few_[done + i];
                            std::memcpy(copies + i * MESH_INSTANCE_STRIDE,
                                        ctx.frame->residentRecords().record(block->span->first + piece), MESH_INSTANCE_STRIDE);
                            few_entities_.push_back(block->entities[piece]);
                            if (lit) few_light_.push_back(block->light[piece]);
                        }
                        done += count;
                        if (previewMaterial) tintPreview(offset, count);
                        emitPieces(offset, few_entities_, few_light_);
                    }
                    continue;
                }
                if (riders) {
                    const traffic::RiderSet& set = *riders->set;
                    key.morphTextureId = ctx.frame->texelTables().texture(set.table->texels);
                    if (key.morphTextureId == 0) continue;
                    const glm::mat4 parent = glm::translate(glm::mat4(1.0f), position) * glm::mat4_cast(rotation)
                        * glm::scale(glm::mat4(1.0f), scale);
                    traffic::TrafficConstants said;
                    said.clock = clockHalves(set.table->clock, set.table->clock);
                    writeRows(said.parent, parent);
                    writeRows(said.local, riders->local);
                    said.color = glm::vec4(glm::vec3(mesh.color), mesh.color.a * lodFade);
                    if (previewMaterial) said.color *= ctx.materials->previewTint(*previewMaterial);
                    if (motion) {
                        const Pose& pose = *poseOf(ctx, entity, nullptr, false);
                        said.clock = clockHalves(pose.clockCurrent, pose.clockPrevious);
                        writeRows(said.before, ctx.motion_prev_view_projection * pose.previous);
                        said.shift = glm::vec4(ctx.motion_prev_jitter, 0.0f, 0.0f);
                    }
                    key.trafficIndex = draw_list.addTraffic(said, set.table->texels->revision());
                    // As many as one draw has room for the light of.
                    const u32 most = key.probeIndex != 0 ? PROBE_MAX_INSTANCES : set.count;
                    for (u32 done = 0; done < set.count; done += most) {
                        emit(*resident, (set.first + done) * MESH_INSTANCE_STRIDE, std::min(most, set.count - done));
                    }
                    ES_PROFILE_COUNTER("render.mesh.riders", set.count);
                    continue;
                }
                if (placements) {
                    // The records the GPU writes are the set's own: nothing to tint for a preview, nor a second draw to read them again.
                    if (gpuPlan.taken && (previewMaterial || passes.tips || passes.outline || wire
                                          || !emitGpuPlacements(ctx, collect_ctx, *kept, placementGeometry, gpuPlan, key))) {
                        gpuPlan.taken = false;
                        placementSelection = selectKeptPlacements(ctx, collect_ctx, *placements, *kept, placementGeometry, wantsTextures,
                                                                  placementReach);
                    }
                    if (gpuPlan.taken) {
                        // Pushed above, for a kernel to fill.
                    } else if (kept) {
                        emitKeptPlacements(buffers, *kept, placementGeometry, placementSelection, instanceRecords, emit);
                    } else {
                        emitPlacements(ctx, collect_ctx, *placements, mesh, position, rotation, scale, placementGeometry,
                                       placementCentre, placementHalf, instanceRecords, wantsTextures, placementReach, emit);
                    }
                    if (wantsTextures) {
                        f32 side = 0.0f;
                        for (u32 i = 0; i < 3; ++i) {
                            if (const Mesh* geo = placementGeometry.levels[i]) {
                                side = std::max(side, textureSideFor(scenePixelsPerUnit, placementReach[i], geo->uvDensity));
                            }
                        }
                        wantTexturesOf(ctx, mesh, material, side);
                    }
                    continue;
                }
                key.vertexBuffer = cached ? cachedSkin : resident->vertexBuffer;
                key.indexBuffer = resident->indexBuffer;
                key.vertexLayout = resident->layout;
                // A clustered mesh, one entity's own: through the clusters the scene's eye picks. The wireframe view draws
                // the mesh's own edges, which are level 0's, over level 0.
                bool inked = false;
                if (resident->clusters && !wire) {
                    if (const ClusterCut* cut = clusterCut(collect_ctx, entity, *resident, position, rotation, scale)) {
                        cutBuffer = cut->buffer;
                        cutIndexCount = cut->indexCount;
                        if (ctx.purpose == RenderPurpose::Scene) {
                            ++cluster_meshes_;
                            cluster_drawn_ += cut->clusters;
                            cluster_triangles_ += cut->indexCount / 3;
                            cluster_source_triangles_ += resident->indexCount / 3;
                        }
                        if (shading == ShadingMode::Clusters) {
                            // One draw a cluster, each a copy of the entity's record with a colour of its own: a view for
                            // looking at the cut, where a draw a cluster is what is being shown.
                            const lod::ClusterHierarchy& hierarchy = *resident->clusters;
                            u32 first = 0;
                            for (const u32 id : cut->ids) {
                                const u32 count = hierarchy.clusters[id].indexCount;
                                u32 offset = 0;
                                auto* record = buffers.allocMeshRecords(MESH_INSTANCE_STRIDE, offset);
                                const auto* source = std::as_const(buffers).vertexData(LayoutId::MeshInstance) + instOffset;
                                std::memcpy(record, source, MESH_INSTANCE_STRIDE);
                                const glm::vec4 ink = clusterInk(id);
                                std::memcpy(record + MESH_INSTANCE_TEXEL_TINT * 16, &ink, 16);
                                BatchDrawKey drawn = key;
                                drawn.indexBuffer = cut->buffer;
                                pushBatchDraw(draw_list, clips, offset, 0, first, count, drawn);
                                first += count;
                            }
                            inked = true;
                        }
                    }
                }
                if (!inked && chunked && cutBuffer == BufferHandle::Invalid) {
                    // A skin past one draw's bones, a chunk at a time: each chunk's bones
                    // posed and uploaded alone, its vertices' joints indexing them. A motion draw's record carries last
                    // frame's palette, so each chunk gets a copy of the record with that chunk's bones behind it.
                    static thread_local std::vector<glm::mat4> chunkPose;
                    for (const MeshSkinChunk& chunk : resident->skinChunks) {
                        chunkPose.resize(chunk.boneCount);
                        for (u32 k = 0; k < chunk.boneCount; ++k) {
                            chunkPose[k] = pose_scratch_[resident->skinChunkBones[chunk.boneOffset + k]];
                        }
                        u32 record = instOffset;
                        if (motion) {
                            const u32 palette = (3 * chunk.boneCount + MESH_INSTANCE_TEXELS - 1) / MESH_INSTANCE_TEXELS;
                            const u32 bytes = MESH_INSTANCE_STRIDE * (1 + palette);
                            auto* dstRecord = buffers.allocMeshRecords(bytes, record);
                            const auto* source = std::as_const(buffers).vertexData(LayoutId::MeshInstance) + instOffset;
                            std::memcpy(dstRecord, source, MESH_INSTANCE_STRIDE);
                            std::memset(dstRecord + MESH_INSTANCE_STRIDE, 0, MESH_INSTANCE_STRIDE * palette);
                            const Pose& pose = *poseOf(ctx, entity, kept, false);
                            for (u32 k = 0; k < chunk.boneCount; ++k) {
                                const glm::mat4& m = pose.bonesPrevious[resident->skinChunkBones[chunk.boneOffset + k]];
                                for (u32 row = 0; row < 3; ++row) {
                                    const glm::vec4 r{m[0][row], m[1][row], m[2][row], m[3][row]};
                                    std::memcpy(dstRecord + (MESH_INSTANCE_TEXELS + k * 3 + row) * 16, &r, 16);
                                }
                            }
                        }
                        key.skinOffset = draw_list.addSkinMatrices(chunkPose.data(), chunk.boneCount);
                        key.skinCount = chunk.boneCount;
                        emitRange(*resident, record, 1, resident->firstIndex + chunk.firstIndex, chunk.indexCount);
                    }
                } else if (!inked) {
                    emit(*resident, instOffset, 1);
                }
                // The edges, as a second draw of the same instance with its own ink: same
                // vertices, the mesh's line list, tested against the surface just drawn.
                if (wire && resident->hasEdges()) {
                    u32 edgeOffset = 0;
                    auto* edgeRecord = buffers.allocMeshRecords(MESH_INSTANCE_STRIDE, edgeOffset);
                    const auto* source = std::as_const(buffers).vertexData(LayoutId::MeshInstance) + instOffset;
                    std::memcpy(edgeRecord, source, MESH_INSTANCE_STRIDE);
                    std::memcpy(edgeRecord + MESH_INSTANCE_TEXEL_TINT * 16, &kWireInk, 16);
                    BatchDrawKey edges = key;
                    edges.indexBuffer = resident->edgeIndexBuffer;
                    edges.topology = GfxTopology::Lines;
                    edges.depthBias = 0;
                    edges.depthTest = true;
                    edges.depthWrite = false;
                    // Blended at full alpha: what puts it in the stage AFTER the surface it
                    // is drawn on (a depth layer derives the stage from the blend, and an
                    // opaque line would sort among the surfaces and write depth).
                    edges.blend = BlendMode::Normal;
                    edges.stage = RenderStage::Transparent;
                    pushBatchDraw(draw_list, clips, edgeOffset, 0, 0, resident->edgeIndexCount, edges);
                }
            }
            continue;
        }

        // The inline vertices start in the local XY plane. Use the same full rotation as their bounds and resident meshes.
        const glm::mat3 basis = glm::mat3_cast(rotation);
        const glm::vec3 axisX = basis[0] * scale.x;
        const glm::vec3 axisY = basis[1] * scale.y;

        const u32 tint = packColor(mesh.color);
        const bool tinted = tint != 0xFFFFFFFFu;
        const auto* srgb = (tint & 0xFFFFFFu) != 0xFFFFFFu && resource::ShaderParser::linearColorSpace()
            ? &mip::mipSrgbTables() : nullptr;

        scratch_.resize(mesh.vertices.size());
        for (usize v = 0; v < mesh.vertices.size(); ++v) {
            const auto& in = mesh.vertices[v];
            const glm::vec3 world = position + axisX * in.position.x + axisY * in.position.y;
            scratch_[v] = { world, tinted ? mulColor(in.color, tint, srgb) : in.color, in.uv };
        }

        appendIndexedBatch(buffers, draw_list, clips,
                           scratch_.data(), static_cast<u32>(scratch_.size()),
                           mesh.indices.data(), static_cast<u32>(mesh.indices.size()), key);
    }
    tick(4);

    if (timing) {
        auto& profiler = FrameProfiler::get();
        if (ctx.causticReceivers) {
            profiler.add("render.water.receivers.eligible", static_cast<f64>(eligibleReceivers));
            profiler.add("render.water.receivers.cullReused", static_cast<f64>(causticCullReused));
        }
        if (phases) {
            profiler.add("render.collect.mesh.decompose", phase[0]);
            profiler.add("render.collect.mesh.lod", phase[1]);
            profiler.add("render.collect.mesh.bounds", phase[2]);
            profiler.add("render.collect.mesh.program", phase[3]);
            profiler.add("render.collect.mesh.emit", phase[4]);
        }
        // Which pass walked, how many times, and what the walk cost it: the same meshes are visited once per view of the frame, and the
        // total above cannot say which view the time belongs to.
        // The profiler keeps the name pointer, so these are literals, one set per purpose.
        const f64 spent = es_profile_now_ms() - walkStart;
        switch (ctx.purpose) {
            case RenderPurpose::Scene:
                profiler.add("render.collect.mesh.scene.walks", 1.0);
                profiler.add("render.collect.mesh.scene.visits", static_cast<f64>(walked));
                profiler.add("render.collect.mesh.scene.ms", spent);
                break;
            case RenderPurpose::ShadowDepth:
                profiler.add("render.collect.mesh.depth.walks", 1.0);
                profiler.add("render.collect.mesh.depth.visits", static_cast<f64>(walked));
                profiler.add("render.collect.mesh.depth.ms", spent);
                break;
            case RenderPurpose::Motion:
                profiler.add("render.collect.mesh.motion.walks", 1.0);
                profiler.add("render.collect.mesh.motion.visits", static_cast<f64>(walked));
                profiler.add("render.collect.mesh.motion.ms", spent);
                break;
            default:
                profiler.add("render.collect.mesh.other.walks", 1.0);
                profiler.add("render.collect.mesh.other.visits", static_cast<f64>(walked));
                profiler.add("render.collect.mesh.other.ms", spent);
                break;
        }
    }
    // The counts beside the time, because a phase that grew and one whose UNIT
    // cost grew are different problems and the milliseconds cannot tell them
    // apart. `coldDecompose` is the one that only a first look can be high.
    ES_PROFILE_COUNTER("render.mesh.walked", walked);
    ES_PROFILE_COUNTER("render.mesh.placements", instanceRecords);
    ES_PROFILE_COUNTER("render.mesh.emptyPlacementSets", emptyPlacementSets);
    ES_PROFILE_COUNTER("render.mesh.coldDecompose", coldDecompose);
    ES_PROFILE_COUNTER("render.mesh.lodGathers", lodGathers);
        ES_PROFILE_COUNTER("render.mesh.programAsks", programAsks);
        ES_PROFILE_COUNTER("render.mesh.materialProgramLookups", materialProgramLookups);
        // Draws under the mobile lighting a light reaches, and those that took the program without the lights.
        ES_PROFILE_COUNTER("render.mesh.directLit", directLit);
        ES_PROFILE_COUNTER("render.mesh.directSpared", directSpared);
        ES_PROFILE_COUNTER("render.mesh.simpleBaked", simpleBaked);
    if (ctx.purpose == RenderPurpose::Scene) {
        // Clustered meshes the scene drew, the clusters and triangles they were drawn with, the triangles they have at
        // level 0, and how many of them had their index buffer rewritten because the pick changed.
        ES_PROFILE_COUNTER("render.cluster.meshes", cluster_meshes_);
        ES_PROFILE_COUNTER("render.cluster.clusters", cluster_drawn_);
        ES_PROFILE_COUNTER("render.cluster.triangles", cluster_triangles_);
        ES_PROFILE_COUNTER("render.cluster.sourceTriangles", cluster_source_triangles_);
        ES_PROFILE_COUNTER("render.cluster.rebuilt", cluster_rebuilt_);
    }
    // The scene's own collect says it; a shadow map's, which comes after, would overwrite it with zeroes.
    if (ctx.purpose == RenderPurpose::Scene) {
        // Draws whose view-independent half was kept from an earlier walk, and those derived again because something changed.
        ES_PROFILE_COUNTER("render.mesh.proxy.kept", proxies_kept_);
        ES_PROFILE_COUNTER("render.mesh.proxy.built", proxies_built_);
        // Kept draws the change audit found differing from a fresh derivation, since the plugin started: anything but 0 is a bug.
        ES_PROFILE_COUNTER("render.mesh.proxy.stale", proxies_stale_total_);
        ES_PROFILE_COUNTER("render.prepass.taken", prepassTaken);
        ES_PROFILE_COUNTER("render.prepass.cutout", prepassCutout);
        ES_PROFILE_COUNTER("render.prepass.bent", prepassBent);
        ES_PROFILE_COUNTER("render.prepass.noProgram", prepassNoProgram);
        // Count the selected meshes once. Their prepass and shadow passes do not change the scene's LOD totals.
        ES_PROFILE_COUNTER("render.placements.lod0Triangles", placementTriangles[0]);
        ES_PROFILE_COUNTER("render.placements.lod1Triangles", placementTriangles[1]);
        ES_PROFILE_COUNTER("render.placements.lod2Triangles", placementTriangles[2]);
    }
    ES_PROFILE_COUNTER("render.mesh.programCompiles", compiled_this_frame_);
    // The stock programs built so far, CUMULATIVE: a variant built for a frame or two and then left behind still counts.
    ES_PROFILE_COUNTER("render.mesh.programsBuilt", programs_built_);
    // Material-owned programs built so far, CUMULATIVE. Read-only: an observer
    // that had to ask for readiness to see it would be the one paying, and the
    // frame it asked about would be clean because of the asking.
    if (ctx.materials != nullptr) {
        ES_PROFILE_COUNTER("render.mesh.materialPrograms", ctx.materials->builtVariantCount());
    }
    if (compiled_this_frame_ > 0) {
        ES_PROFILE_COUNTER("render.mesh.compiledKey", last_compiled_variant_);
    }
    compiled_this_frame_ = 0;
}

}  // namespace esengine
