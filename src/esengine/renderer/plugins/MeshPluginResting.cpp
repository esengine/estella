// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MeshPluginResting.cpp
 * @brief   Meshes that stay where they are, drawn from blocks of records kept in video memory.
 *
 * @details A walk is one visit a mesh, whether or not the mesh did anything since the last one. A mesh that has stood still for a
 *          few frames, beside enough others that look the same, is laid in a block (RestingPieces) and is no longer visited: the
 *          walk takes the block as one draw, through the code every other draw takes. What it would have written is what the block
 *          holds, so the picture is the walk's.
 *
 *          followResting finds what changed by the registry's change stamps and the stores' revisions, which is also all a kept
 *          proxy goes by. Anything that changed is loose from the walk that sees it on, and may come to rest again.
 */
#include "MeshPlugin.hpp"

#include "../draw/MeshGeometry.hpp"
#include "../frame/RenderContext.hpp"
#include "../frame/RenderFrame.hpp"
#include "../lod/LodSelection.hpp"
#include "../RenderOrigin.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../../core/Hash.hpp"
#include "../../core/Log.hpp"
#include "../../ecs/components/Billboard.hpp"
#include "../../ecs/components/Hierarchy.hpp"
#include "../../ecs/components/Impostor.hpp"
#include "../../ecs/components/LODGroup.hpp"
#include "../../ecs/components/LODMember.hpp"
#include "../../ecs/components/SortingGroup.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../resource/Mesh.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace esengine {

namespace {

/// Frames a mesh stands still for before it is laid, and the most it is made to wait after moving off again and again.
constexpr u32 kStillFrames = 8;
constexpr u32 kStillFramesMost = 240;
/// Frames until one that may not be laid is asked about again: what kept it out need not have been a change of its own.
constexpr u32 kAskAgainFrames = 64;
/// The fewest that look the same a set is made for: below it a block costs what its pieces' own draws do.
constexpr usize kFewest = 8;
/// A walk asks about this share of the loose meshes, and no fewer than this many.
constexpr usize kAskedShare = 8;
constexpr usize kAskedFewest = 64;
/// Indices from which a mesh costs more to draw out of view than to ask about: a run of such ones is asked about piece by piece.
constexpr u32 kWorthAsking = 1500;
/// Records left for the draw lists' entries, which have nowhere else to go.
constexpr u32 kSpareRecords = 8192;

/// Everything of a MeshRenderer but its colour, which each piece's record carries. A field added to the component has to be named
/// here before this builds again.
template <typename Visit>
bool eachLookField(const ecs::MeshRenderer& a, const ecs::MeshRenderer& b, Visit&& same) {
    const auto& [texture, normalMap, color, layer, opaque, cullBackfaces, lit, castShadows, parallax, material, enabled, mesh,
                 vertices, indices, localMin, localMax] = a;
    static_cast<void>(color);
    return same(texture, b.texture) && same(normalMap, b.normalMap) && same(layer, b.layer) && same(opaque, b.opaque)
        && same(cullBackfaces, b.cullBackfaces) && same(lit, b.lit) && same(castShadows, b.castShadows)
        && same(parallax, b.parallax) && same(material, b.material) && same(enabled, b.enabled) && same(mesh, b.mesh)
        && same(vertices, b.vertices) && same(indices, b.indices) && same(localMin, b.localMin) && same(localMax, b.localMax);
}

bool sameLook(const ecs::MeshRenderer& a, const ecs::MeshRenderer& b) {
    return eachLookField(a, b, [](const auto& x, const auto& y) { return x == y; });
}

/// Of the fields that tell looks apart; two looks with one key are told apart by sameLook. Never 0.
u64 lookKey(const ecs::MeshRenderer& mesh, resource::TextureHandle lightmap) {
    u64 h = hash::kFnv64Offset;
    h = hash::combine(h, (static_cast<u64>(mesh.mesh.id()) << 32) | mesh.material);
    h = hash::combine(h, (static_cast<u64>(mesh.texture.id()) << 32) | mesh.normalMap.id());
    h = hash::combine(h, (static_cast<u64>(lightmap.id()) << 32) | static_cast<u32>(mesh.layer));
    h = hash::combine(h, (mesh.cullBackfaces ? 1u : 0u) | (mesh.lit ? 2u : 0u) | (mesh.castShadows ? 4u : 0u));
    return h | 1u;
}

/// Whether the opaque draws of a layer may be drawn in any order: under the others the order is stated, piece by piece.
bool drawsInAnyOrder(const DrawList& list, i32 layer) {
    const auto order = list.layerOrder(layer);
    return order == DrawList::LayerOrder::Painter || order == DrawList::LayerOrder::Depth;
}

/// A member of a sorting group takes the group's place in the order and not its layer's.
bool sortsInGroup(ecs::Registry& registry, Entity entity) {
    for (Entity at = entity; at != INVALID_ENTITY;) {
        const auto* group = registry.tryGet<ecs::SortingGroup>(at);
        if (group && group->enabled) return true;
        const auto* parent = registry.tryGet<ecs::Parent>(at);
        at = parent ? parent->entity : INVALID_ENTITY;
    }
    return false;
}

template <typename T>
bool sameBits(const T& a, const T& b) {
    return std::memcmp(&a, &b, sizeof(T)) == 0;
}

}  // namespace

MeshPlugin::MoverViewStamp MeshPlugin::viewStamp(ecs::Registry& registry) {
    return {
        registry.entitySetId(), registry.activityEpoch(), registry.hasInactiveEntities() ? registry.childOf().epoch() : 0,
        registry.poolVersion<ecs::Transform>(),
        registry.poolVersion<ecs::MeshRenderer>(), registry.countOf<ecs::Transform>(), registry.countOf<ecs::MeshRenderer>(),
    };
}

void MeshPlugin::forgetResting() {
    resting_.clear();
    looks_.clear();
    look_by_key_.clear();
    waiting_.clear();
    waiting_count_ = 0;
    rest_states_.clear();
    loose_.clear();
    loose_stamp_ = {};
    loose_at_ = 0;
    left_rest_.clear();
}

void MeshPlugin::gatherLoose(ecs::Registry& registry, u32 frame) {
    ++loose_gathered_;
    loose_.clear();
    u32 atRest = 0;
    for (const Entity entity : registry.activeView<ecs::Transform, ecs::MeshRenderer>()) {
        const u32 index = entity.index();
        if (index >= rest_states_.size()) rest_states_.resize(static_cast<usize>(index) + 1);
        RestState& state = rest_states_[index];
        if (state.entity != entity) {
            if (state.entity != INVALID_ENTITY) resting_.remove(state.entity);
            state = {.entity = entity, .since = frame, .from = frame + kStillFrames, .need = kStillFrames};
        }
        state.gathered = loose_gathered_;
        if (resting_.blockOf(entity) == RestingPieces::NONE) loose_.push_back(entity);
        else ++atRest;
    }
    if (atRest != resting_.pieceCount()) {
        // Some at rest are gone from the view: destroyed, switched off, or a mesh no longer.
        rest_scratch_.clear();
        u32 at = 0;
        while (const RestingPieces::Block* block = resting_.next(at)) {
            for (const RestingPiece& piece : block->pieces) {
                if (rest_states_[piece.entity.index()].gathered != loose_gathered_) rest_scratch_.push_back(piece.entity);
            }
        }
        for (const Entity entity : rest_scratch_) {
            resting_.remove(entity);
            rest_states_[entity.index()] = {};
        }
    }
    for (u32 set = 0; set < looks_.size(); ++set) {
        if (looks_[set].key != 0 && resting_.setSize(set) == 0) dropLook(set);
    }
    if (waiting_count_ > loose_.size() + 256) {
        // Mostly ones that are gone. Those still here are asked about again.
        waiting_.clear();
        waiting_count_ = 0;
        for (const Entity entity : loose_) rest_states_[entity.index()].waiting = false;
    }
}

bool MeshPlugin::standsWhereKept(Entity entity, ecs::Transform& transform, const RestingPiece* laid) const {
    if (laid) {
        transform.ensureDecomposed();
        const glm::mat3x4 rows(glm::transpose(
            meshPlacementParent(rebased(transform, resting_origin_), transform.worldRotation, transform.worldScale)));
        return std::memcmp(&rows, laid->record.data() + MESH_INSTANCE_TEXEL_MODEL * 16, sizeof(rows)) == 0;
    }
    const u32 index = entity.index();
    if (index >= proxy_slot_.size() || proxy_slot_[index] == ~0u) return false;
    const MeshProxy& proxy = proxies_[proxy_slot_[index]];
    if (proxy.entity != entity || proxy.epoch != proxy_epoch_ || !proxy.kept || proxy.placements) return false;
    transform.ensureDecomposed();
    return sameBits(rebased(transform), proxy.position) && sameBits(transform.worldRotation, proxy.rotation)
        && sameBits(transform.worldScale, proxy.scale);
}

void MeshPlugin::noteRestChange(Entity entity, u32 frame, bool moved) {
    const u32 index = entity.index();
    if (index >= rest_states_.size() || rest_states_[index].entity != entity) return;
    if (resting_.blockOf(entity) != RestingPieces::NONE) {
        leaveRest(entity, frame, moved);
        return;
    }
    RestState& state = rest_states_[index];
    state.since = frame;
    state.from = frame + state.need;
    state.waiting = false;
}

void MeshPlugin::leaveRest(Entity entity, u32 frame, bool moved) {
    RestState& state = rest_states_[entity.index()];
    state.need = frame - state.since < kStillFramesMost ? std::min(state.need * 2, kStillFramesMost) : kStillFrames;
    state.since = frame;
    state.from = frame + state.need;
    if (const RestingPiece* piece = moved ? resting_.find(entity) : nullptr) {
        glm::mat3x4 rows;
        std::memcpy(&rows, piece->record.data() + MESH_INSTANCE_TEXEL_MODEL * 16, sizeof(rows));
        left_rest_[entity.id()] = modelFromOrigin(glm::transpose(glm::mat4(rows)), resting_origin_);
    }
    const u32 set = resting_.block(resting_.blockOf(entity)).set;
    resting_.remove(entity);
    loose_.push_back(entity);
    if (resting_.setSize(set) == 0) dropLook(set);
}

void MeshPlugin::leaveRestIf(u32 frame, const std::function<bool(u32 set, Entity entity)>& leaves) {
    rest_scratch_.clear();
    u32 at = 0;
    while (const RestingPieces::Block* block = resting_.next(at)) {
        for (const RestingPiece& piece : block->pieces) {
            if (leaves(block->set, piece.entity)) rest_scratch_.push_back(piece.entity);
        }
    }
    for (const Entity entity : rest_scratch_) leaveRest(entity, frame, false);
}

void MeshPlugin::breakSet(u32 set, u32 frame) {
    u32 at = 0;
    while (const RestingPieces::Block* block = resting_.next(at)) {
        if (block->set != set) continue;
        for (const RestingPiece& piece : block->pieces) {
            RestState& state = rest_states_[piece.entity.index()];
            state.need = std::min(state.need * 2, kStillFramesMost);
            state.since = frame;
            state.from = frame + state.need;
            loose_.push_back(piece.entity);
        }
    }
    dropLook(set);
}

void MeshPlugin::dropLook(u32 set) {
    const auto [first, last] = look_by_key_.equal_range(looks_[set].key);
    for (auto it = first; it != last; ++it) {
        if (it->second != set) continue;
        look_by_key_.erase(it);
        break;
    }
    looks_[set] = {};
    resting_.dropSet(set);
}

u32 MeshPlugin::findLook(u64 key, const ecs::MeshRenderer& mesh, resource::TextureHandle lightmap) const {
    const auto [first, last] = look_by_key_.equal_range(key);
    for (auto it = first; it != last; ++it) {
        const RestingLook& look = looks_[it->second];
        if (look.lightmap == lightmap && sameLook(look.mesh, mesh)) return it->second;
    }
    return RestingPieces::NONE;
}

namespace {
/// What a set's draws read of one piece's kept draw: everything in it that is the look's and not the piece's.
template <typename Proxy>
void readLook(Proxy& look, const Proxy& piece) {
    look.kept = true;
    look.depthTested = piece.depthTested;
    look.bend = piece.bend;
    look.meshRevision = piece.meshRevision;
    look.materialRevision = piece.materialRevision;
    look.resident = piece.resident;
    look.material = piece.material;
    look.facts = piece.facts;
}
}  // namespace

u32 MeshPlugin::makeLook(u64 key, const ecs::MeshRenderer& mesh, resource::TextureHandle lightmap, const MeshProxy& proxy) {
    const u32 set = resting_.makeSet();
    if (set >= looks_.size()) looks_.resize(static_cast<usize>(set) + 1);
    RestingLook& look = looks_[set];
    look.key = key;
    look.mesh = mesh;
    look.lightmap = lightmap;
    readLook(look.proxy, proxy);
    look_by_key_.emplace(key, set);
    return set;
}

bool MeshPlugin::readLookAgain(RenderCollectContext& collect, const ProxyRead& read, u32 set) {
    auto& registry = collect.registry;
    const Entity entity = resting_.anyOf(set);
    const MeshProxy* proxy = retain(collect, entity, registry.get<ecs::MeshRenderer>(entity), registry.get<ecs::Transform>(entity), read);
    RestingLook& look = looks_[set];
    // A bend is in the boxes the pieces were laid by.
    if (!proxy || proxy->bend != look.proxy.bend || proxy->depthTested != look.proxy.depthTested) return false;
    readLook(look.proxy, *proxy);
    const auto* materials = collect.frame_context.materials;
    return look.mesh.material == 0 || !materials || !materials->hasTipPass(look.mesh.material);
}

void MeshPlugin::followLooks(RenderCollectContext& collect, const ProxyRead& read, u32 frame) {
    auto& ctx = collect.frame_context;
    const u64 meshes = ctx.resources.meshesRevision();
    const u64 materials = ctx.materials ? ctx.materials->revision() : 0;
    const bool stores = meshes != resting_meshes_ || materials != resting_materials_;
    resting_meshes_ = meshes;
    resting_materials_ = materials;
    for (u32 set = 0; set < looks_.size(); ++set) {
        const RestingLook& look = looks_[set];
        if (look.key == 0) continue;
        bool stands = !look.lightmap.isValid() || ctx.resources.getTexture(look.lightmap) != nullptr;
        // Only the scene's own list knows how its layers are ordered.
        if (ctx.purpose == RenderPurpose::Scene) stands = stands && drawsInAnyOrder(collect.draw_list, look.mesh.layer);
        if (stands && stores) {
            const Mesh* resident = ctx.resources.getMesh(look.mesh.mesh);
            const MaterialRecord* material = look.mesh.material != 0 && ctx.materials ? ctx.materials->find(look.mesh.material) : nullptr;
            if (resident != look.proxy.resident || resident->revision != look.proxy.meshRevision) {
                stands = false;
            } else if (material != look.proxy.material || (material && material->revision != look.proxy.materialRevision)) {
                stands = readLookAgain(collect, read, set);
            }
        }
        if (!stands) breakSet(set, frame);
    }
}

MeshPlugin::MeshProxy* MeshPlugin::mayRest(RenderCollectContext& collect, const ProxyRead& read, Entity entity,
                                           resource::TextureHandle& lightmap) {
    auto& ctx = collect.frame_context;
    auto& registry = collect.registry;
    lightmap = {};
    const auto& mesh = registry.get<ecs::MeshRenderer>(entity);
    if (!mesh.enabled || !mesh.opaque || !mesh.mesh.isValid() || !mesh.vertices.empty() || !mesh.indices.empty()) return nullptr;
    if (isMover(entity) || collect.clip_state.hasEntry(entity.id()) || entity == ctx.frame->planarReceiver()) return nullptr;
    if (!drawsInAnyOrder(collect.draw_list, mesh.layer)) return nullptr;
    if (registry.countOf<ecs::SortingGroup>() > 0 && sortsInGroup(registry, entity)) return nullptr;
    // A second pass blended over the surface is composited in order of depth, piece by piece.
    if (mesh.material != 0 && ctx.materials && ctx.materials->hasTipPass(mesh.material)) return nullptr;
    MeshProxy* proxy = retain(collect, entity, mesh, registry.get<ecs::Transform>(entity), read);
    if (!proxy || proxy->placements || proxy->facts.skinned) return nullptr;
    if (!proxy->resident->isDrawable() || proxy->resident->clusters) return nullptr;
    const glm::vec3 reach = glm::abs(proxy->boxCentre) + proxy->boxHalf;
    if (!(reach.x + reach.y + reach.z < 1e30f)) return nullptr;
    // A flat shape facing down z lies on one depth with others like it, where the one drawn last is the one seen.
    if (!(proxy->boxHalf.z > 0.0f)) return nullptr;
    if (!proxy->resident->hasLightmapUV) return proxy;
    const auto* baked = registry.tryGet<ecs::MeshLightmap>(entity);
    if (!baked || !baked->lightmap.isValid()) return proxy;
    if (!baked->lamps.empty() || !(baked->scaleOffset.x > 0.0f) || !ctx.resources.getTexture(baked->lightmap)) return nullptr;
    lightmap = baked->lightmap;
    return proxy;
}

RestingPiece MeshPlugin::restingPiece(const MeshProxy& proxy, const ecs::MeshRenderer& mesh, const glm::vec4& lightmapRect) {
    RestingPiece piece;
    piece.entity = proxy.entity;
    piece.centre = proxy.boxCentre;
    piece.half = proxy.boxHalf;
    glm::vec3 centre(0.0f);
    f32 radius = 0.0f;
    lod::boundingSphere(proxy.position, proxy.rotation, proxy.scale, proxy.resident->localMin, proxy.resident->localMax, centre, radius);
    piece.sphere = glm::vec4(centre, radius);
    piece.grow = std::max({std::abs(proxy.scale.x), std::abs(proxy.scale.y), std::abs(proxy.scale.z)});
    u8* dst = piece.record.data();
    std::memcpy(dst + MESH_INSTANCE_TEXEL_MODEL * 16, &proxy.modelRows, sizeof(proxy.modelRows));
    std::memcpy(dst + MESH_INSTANCE_TEXEL_TINT * 16, &mesh.color, 16);
    std::memcpy(dst + MESH_INSTANCE_TEXEL_NORMAL * 16, &proxy.normalRows, sizeof(proxy.normalRows));
    std::memcpy(dst + MESH_INSTANCE_TEXEL_LIGHTMAP * 16, &lightmapRect, 16);
    return piece;
}

void MeshPlugin::layAgain(RenderCollectContext& collect, const ProxyRead& read, u32 frame) {
    auto& registry = collect.registry;
    rest_scratch_.clear();
    resting_.replace(glm::vec3(resting_origin_ - renderOrigin()), [&](u32 set, RestingPiece& piece) {
        const auto& mesh = registry.get<ecs::MeshRenderer>(piece.entity);
        const MeshProxy* proxy = retain(collect, piece.entity, mesh, registry.get<ecs::Transform>(piece.entity), read);
        if (proxy) piece = restingPiece(*proxy, mesh, lightmapRect(registry, set, piece.entity));
        else rest_scratch_.push_back(piece.entity);
    });
    const std::vector<Entity> gone = rest_scratch_;
    for (const Entity entity : gone) leaveRest(entity, frame, false);
}

glm::vec4 MeshPlugin::lightmapRect(ecs::Registry& registry, u32 set, Entity entity) const {
    return looks_[set].lightmap.isValid() ? registry.get<ecs::MeshLightmap>(entity).scaleOffset : glm::vec4(0.0f);
}

void MeshPlugin::layToRest(RenderCollectContext& collect, const ProxyRead& read, u32 frame) {
    auto& registry = collect.registry;
    const usize count = loose_.size();
    if (count == 0) return;
    const auto pieceOf = [&](Entity entity, const MeshProxy& proxy, resource::TextureHandle lightmap) {
        const glm::vec4 rect = lightmap.isValid() ? registry.get<ecs::MeshLightmap>(entity).scaleOffset : glm::vec4(0.0f);
        return restingPiece(proxy, registry.get<ecs::MeshRenderer>(entity), rect);
    };
    std::vector<RestingPiece> alike;
    bool laid = false;
    for (usize asked = std::min(count, std::max(count / kAskedShare + 1, kAskedFewest)); asked > 0; --asked) {
        if (loose_at_ >= count) loose_at_ = 0;
        const Entity entity = loose_[loose_at_++];
        RestState& state = rest_states_[entity.index()];
        if (state.waiting || frame < state.from) continue;
        resource::TextureHandle lightmap;
        const MeshProxy* proxy = mayRest(collect, read, entity, lightmap);
        if (!proxy) {
            state.from = frame + kAskAgainFrames;
            continue;
        }
        const auto& mesh = registry.get<ecs::MeshRenderer>(entity);
        const u64 key = lookKey(mesh, lightmap);
        if (const u32 set = findLook(key, mesh, lightmap); set != RestingPieces::NONE) {
            resting_.add(set, pieceOf(entity, *proxy, lightmap));
            laid = true;
            continue;
        }
        auto& waiting = waiting_[key];
        waiting.push_back(entity);
        ++waiting_count_;
        state.waiting = true;
        if (waiting.size() < kFewest) continue;

        // Enough of them, if those that came to wait are here still, unchanged, and look the same and not only hash the same.
        alike.clear();
        rest_scratch_.clear();
        for (const Entity other : waiting) {
            RestState& theirs = rest_states_[other.index()];
            if (theirs.entity != other || theirs.gathered != loose_gathered_ || !theirs.waiting) continue;
            theirs.waiting = false;
            resource::TextureHandle atlas;
            const MeshProxy* kept = mayRest(collect, read, other, atlas);
            if (!kept) {
                theirs.from = frame + kAskAgainFrames;
                continue;
            }
            rest_scratch_.push_back(other);
            if (atlas == lightmap && sameLook(registry.get<ecs::MeshRenderer>(other), mesh)) alike.push_back(pieceOf(other, *kept, atlas));
        }
        waiting_count_ -= waiting.size();
        if (alike.size() >= kFewest) {
            const u32 set = makeLook(key, mesh, lightmap, *retain(collect, entity, mesh, registry.get<ecs::Transform>(entity), read));
            for (const RestingPiece& piece : alike) resting_.add(set, piece);
            laid = true;
            waiting_.erase(key);
            continue;
        }
        waiting = rest_scratch_;
        waiting_count_ += waiting.size();
        for (const Entity other : waiting) rest_states_[other.index()].waiting = true;
    }
    if (laid) std::erase_if(loose_, [&](Entity entity) { return resting_.blockOf(entity) != RestingPieces::NONE; });
}

void MeshPlugin::auditResting(RenderCollectContext& collect, const ProxyRead& read, u32 frame) {
    auto& registry = collect.registry;
    const ResidentRecords& records = collect.frame_context.frame->residentRecords();
    leaveRestIf(frame, [&](u32 set, Entity entity) {
        const RestingPieces::Block& block = resting_.block(resting_.blockOf(entity));
        const usize at = static_cast<usize>(std::find(block.entities.begin(), block.entities.end(), entity) - block.entities.begin());
        const auto& mesh = registry.get<ecs::MeshRenderer>(entity);
        MeshProxy fresh;
        deriveProxy(collect, fresh, entity, mesh, registry.get<ecs::Transform>(entity), 0, read.now);
        const RestingPiece now = fresh.kept ? restingPiece(fresh, mesh, lightmapRect(registry, set, entity)) : RestingPiece{};
        const RestingPiece& laid = block.pieces[at];
        const bool same = fresh.kept && fresh.resident == looks_[set].proxy.resident && fresh.material == looks_[set].proxy.material
            && sameLook(mesh, looks_[set].mesh) && sameBits(now.centre, laid.centre) && sameBits(now.half, laid.half)
            && std::memcmp(now.record.data(), records.record(block.span->first + static_cast<u32>(at)), MESH_INSTANCE_STRIDE) == 0;
        if (same) return false;
        ++proxies_stale_total_;
        if (!warned_stale_) {
            warned_stale_ = true;
            ES_LOG_WARN("change audit: a mesh at rest (entity {}) is not what its components derive now - something it is derived"
                        " from changed without a stamp or a revision", entity.index());
        }
        return true;
    });
}

bool MeshPlugin::followResting(RenderCollectContext& collect, const ProxyRead& read) {
    auto& ctx = collect.frame_context;
    auto& registry = collect.registry;
    if (!ctx.frame) return false;
    ResidentRecords& records = ctx.frame->residentRecords();
    const u32 frame = records.frame();
    if (registry.entitySetId() != resting_registry_) {
        forgetResting();
        resting_registry_ = registry.entitySetId();
    }
    if (frame != resting_frame_) {
        left_rest_.clear();
        resting_laid_ = 0;
        resting_frame_ = frame;
    }
    if (const MoverViewStamp stamp = viewStamp(registry); stamp != loose_stamp_) {
        gatherLoose(registry, frame);
        loose_stamp_ = stamp;
    }

    const u32 since = resting_tick_;
    registry.eachChangedSince<ecs::Transform>(since, [&](Entity entity, ecs::Transform& transform) {
        const u32 index = entity.index();
        if (index >= rest_states_.size() || rest_states_[index].entity != entity) return;
        if (standsWhereKept(entity, transform, resting_.find(entity))) return;
        noteRestChange(entity, frame, /*moved=*/true);
    });
    // What a piece is laid from, and the components that keep a draw from being kept at all (ruledOut).
    registry.eachEntityChangedSince<ecs::MeshRenderer, ecs::MeshLightmap, ecs::Billboard, ecs::MeshInstances, ecs::LODGroup,
                                    ecs::Impostor, ecs::MeshSkin, ecs::MeshMorph, ecs::LODMember>(
        since, [&](Entity entity) { noteRestChange(entity, frame, /*moved=*/false); });
    resting_tick_ = read.now;

    if (resting_epoch_ != proxy_epoch_) {
        // Placed from another origin, or read from another store: the same pieces, written again where they lie.
        layAgain(collect, read, frame);
        resting_epoch_ = proxy_epoch_;
        resting_origin_ = renderOrigin();
    }
    if (resting_.pieceCount() > 0) {
        // A lightmap taken off leaves nothing to visit.
        if (const u32 version = registry.poolVersion<ecs::MeshLightmap>(); version != resting_lightmaps_) {
            leaveRestIf(frame, [&](u32 set, Entity entity) {
                return looks_[set].lightmap.isValid() && !registry.has<ecs::MeshLightmap>(entity);
            });
            resting_lightmaps_ = version;
        }
        if (registry.countOf<ecs::SortingGroup>() > 0) {
            const u32 groups = registry.lastChangedTick<ecs::SortingGroup>();
            const u32 hierarchy = registry.childOf().epoch();
            if (groups != resting_sorting_ || hierarchy != resting_hierarchy_) {
                leaveRestIf(frame, [&](u32, Entity entity) { return sortsInGroup(registry, entity); });
                resting_sorting_ = groups;
                resting_hierarchy_ = hierarchy;
            }
        }
        collect.clip_state.eachEntity([&](u32 id) {
            const Entity entity = Entity::fromRaw(id);
            if (resting_.blockOf(entity) != RestingPieces::NONE) leaveRest(entity, frame, false);
        });
        if (resting_movers_ != movers_added_) {
            for (const Entity mover : movers_) {
                if (resting_.blockOf(mover) != RestingPieces::NONE) leaveRest(mover, frame, false);
            }
        }
        const Entity mirror = ctx.frame->planarReceiver();
        if (mirror != INVALID_ENTITY && resting_.blockOf(mirror) != RestingPieces::NONE) leaveRest(mirror, frame, false);
        followLooks(collect, read, frame);
    }
    resting_movers_ = movers_added_;

    const bool first = ctx.purpose == RenderPurpose::Scene && rested_frame_ != frame;
    if (first) {
        rested_frame_ = frame;
        layToRest(collect, read, frame);
    }
    rest_scratch_.clear();
    u32 laid = resting_.lay(records, kSpareRecords, rest_scratch_);
    if (first && registry.changeAuditEnabled() && rest_scratch_.empty()) {
        auditResting(collect, read, frame);
        rest_scratch_.clear();
        laid += resting_.lay(records, kSpareRecords, rest_scratch_);
    }
    if (!rest_scratch_.empty()) {
        for (const Entity entity : rest_scratch_) {
            rest_states_[entity.index()].from = frame + kStillFramesMost;
            loose_.push_back(entity);
        }
        for (u32 set = 0; set < looks_.size(); ++set) {
            if (looks_[set].key != 0 && resting_.setSize(set) == 0) dropLook(set);
        }
    }
    resting_laid_ += laid;
    ES_PROFILE_COUNTER("render.resting.laid", resting_laid_);
    ES_PROFILE_COUNTER("render.resting.pieces", resting_.pieceCount());
    ES_PROFILE_COUNTER("render.resting.blocks", resting_.blockCount());
    return collect.buffer_pool.resident() == &records;
}

const std::vector<Entity>* MeshPlugin::restingBounds(RenderCollectContext& collect, const BoundsVisitor& visit) {
    // Audited, what is kept answers for nothing.
    if (collect.registry.changeAuditEnabled()) return nullptr;
    const ProxyRead read = openRead(collect.registry, collect.frame_context.materials);
    if (!followResting(collect, read)) return nullptr;
    u32 at = 0;
    while (const RestingPieces::Block* block = resting_.next(at)) {
        visit(looks_[block->set].mesh, block->centre - block->half, block->centre + block->half);
    }
    return &loose_;
}

u32 MeshPlugin::restingRanges(RenderCollectContext& collect, const RestingPieces::Block& block, bool depthTested, bool casting,
                              u32 indexCount) {
    rest_ranges_.clear();
    rest_few_.clear();
    const u32 pieces = static_cast<u32>(block.pieces.size());
    u32 seen = 0;
    const auto sees = [&](const glm::vec3& centre, const glm::vec3& half) {
        return collect.visible(centre, half, depthTested) && (!casting || collect.castsIntoView(centre, glm::length(half)));
    };
    const auto whole = [&](u32 first, u32 count) {
        seen += count;
        if (!rest_ranges_.empty() && rest_ranges_.back().first + rest_ranges_.back().count == first) rest_ranges_.back().count += count;
        else rest_ranges_.push_back({first, count});
    };
    // A block of one run is a few pieces that may stand anywhere, and as many questions.
    const bool ask = indexCount >= kWorthAsking || block.runs.size() == 1;
    // With nothing to hide behind, all of a run that is wholly in view is in view.
    const bool boxTells = !casting && !(depthTested && collect.occlusion);
    for (u32 i = 0; i < block.runs.size(); ++i) {
        const RestingPieces::Run& run = block.runs[i];
        // The block's own box was asked already, which is its only run's.
        if (block.runs.size() > 1 && !sees(run.centre, run.half)) continue;
        const u32 first = i * RestingPieces::RUN;
        const u32 count = std::min(RestingPieces::RUN, pieces - first);
        if (!ask || (boxTells && collect.frustum.containsAABB(run.centre - run.half, run.centre + run.half))) {
            whole(first, count);
            continue;
        }
        const usize before = rest_few_.size();
        for (u32 p = first; p < first + count; ++p) {
            if (sees(block.pieces[p].centre, block.pieces[p].half)) rest_few_.push_back(p);
        }
        const u32 some = static_cast<u32>(rest_few_.size() - before);
        if (some == count) {
            rest_few_.resize(before);
            whole(first, count);
        } else {
            seen += some;
        }
    }
    return pieces - seen;
}

void MeshPlugin::lightResting(const RenderFrameContext& ctx, RestingPieces::Block& block, bool volumes, bool perPixel,
                              u64 lightRevision) {
    const u64 from = hash::combine(lightRevision, (volumes ? 1u : 0u) | (perPixel ? 2u : 0u)) | 1u;
    if (block.light_from == from) return;
    const auto& probes = ctx.render_context.probes();
    const auto& reflections = ctx.render_context.reflections();
    block.light_from = from;
    block.lit = false;
    block.light_per_pixel = false;
    block.light.assign(block.pieces.size(), ProbeConstants{});
    for (usize i = 0; i < block.pieces.size(); ++i) {
        const RestingPiece& piece = block.pieces[i];
        ProbeConstants& light = block.light[i];
        const bool volume = volumes && !probes.empty() && probes.sampleBox(piece.centre, piece.half, light, perPixel);
        const u32 slot = reflections.empty() ? 0 : reflections.slotForBox(piece.centre, piece.half);
        light.reflection.x = static_cast<f32>(slot);
        block.lit = block.lit || volume || slot != 0;
        block.light_per_pixel = block.light_per_pixel || (volume && light.irradiance[0].w > 1.5f);
    }
}

f32 MeshPlugin::restingReach(const RestingPieces::Block& block, const glm::vec4& eye) const {
    f32 reach = 0.0f;
    const auto ask = [&](const glm::vec4& sphere, f32 grow) {
        const f32 distance = eye.w > 0.5f ? std::max(glm::length(glm::vec3(eye) - glm::vec3(sphere)) - sphere.w, 1e-3f) : 1.0f;
        reach = std::max(reach, grow / distance);
    };
    for (const RestRange& range : rest_ranges_) {
        for (u32 first = range.first; first < range.first + range.count; first += RestingPieces::RUN) {
            const RestingPieces::Run& run = block.runs[first / RestingPieces::RUN];
            // A run far away is one answer, a little generous; near by, each piece says its own, as it would drawn alone.
            if (eye.w <= 0.5f || glm::length(glm::vec3(eye) - glm::vec3(run.sphere)) > run.sphere.w * 8.0f) {
                ask(run.sphere, run.grow);
                continue;
            }
            const u32 end = std::min(first + RestingPieces::RUN, range.first + range.count);
            for (u32 i = first; i < end; ++i) ask(block.pieces[i].sphere, block.pieces[i].grow);
        }
    }
    for (const u32 piece : rest_few_) ask(block.pieces[piece].sphere, block.pieces[piece].grow);
    return reach;
}

}  // namespace esengine
