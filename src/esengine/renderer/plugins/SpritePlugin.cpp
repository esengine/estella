// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "SpritePlugin.hpp"
#include "../frame/RenderContext.hpp"
#include "../frame/RenderFrame.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/Hierarchy.hpp"
#include "../../ecs/FlatGeometry.hpp"
#include "../../ecs/components/Sprite.hpp"
#include "../../ecs/components/SpriteMask.hpp"
#include "../../ecs/components/UINode.hpp"
#include "../../ecs/GroupOpacityLookup.hpp"
#include "../../ecs/components/GroupOpacity.hpp"
#include "../RenderOrigin.hpp"
#include "../../ecs/components/SortingGroup.hpp"
#include "../../core/Log.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../draw/SpriteDrawResolve.hpp"
#include "../store/LightConstants.hpp"

#include "../store/LightStore.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstring>

namespace esengine {

namespace {

/// A picture's outline drawn as a fan from its first corner, as emitOutline indexes it.
constexpr u32 kFanIndices[] = {0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7, 0, 7, 8, 0, 8, 9, 0, 9, 10, 0, 10, 11,
                               0, 11, 12, 0, 12, 13, 0, 13, 14, 0, 14, 15};

/// What the lights a lane is worked out from are this walk: what lightReachMask2D reads of each (where it is and how far it
/// reaches, and whether it gives any light at all), folded. A lamp that only flickers leaves it as it was.
u64 lightsSignature(const GpuLight* lights, u32 count) {
    u64 hash = 1469598103934665603ull ^ count;
    const auto fold = [&](const void* data, usize size) {
        const auto* bytes = static_cast<const u8*>(data);
        for (usize i = 0; i < size; ++i) hash = (hash ^ bytes[i]) * 1099511628211ull;
    };
    for (u32 i = 0, n = std::min(count, SPRITE_LIGHT_REACH_BITS); i < n; ++i) {
        fold(&lights[i].posDir, sizeof(lights[i].posDir));
        const u8 dark = lights[i].color.a == 0.0f ? 1 : 0;
        fold(&dark, 1);
    }
    return hash;
}

}  // namespace

void SpritePlugin::collect(RenderCollectContext& collect_ctx) {
    auto& registry = collect_ctx.registry;
    auto& clips = collect_ctx.clip_state;
    auto& buffers = collect_ctx.buffer_pool;
    auto& draw_list = collect_ctx.draw_list;
    auto& ctx = collect_ctx.frame_context;
    auto spriteView = registry.activeView<ecs::Transform, ecs::Sprite>();
    const auto nodes = registry.viewIfPresent<ecs::UINode>();
    const auto parents = registry.viewIfPresent<ecs::Parent>();
    const auto collapsed = registry.viewIfPresent<ecs::FlatGeometryCollapsed>();
    const auto masks = registry.viewIfPresent<ecs::SpriteMask>();
    BatchTextures textures(ctx);
    const auto& lights = ctx.render_context.lights();
    const GpuLight* lightSlots = lights.data().lights;
    const u32 lightCount = lights.count();
    const u32 lightMaskCount = std::min(lightCount, SPRITE_LIGHT_REACH_BITS);

    u32 litProgram = 0;
    u32 clipProgram = 0;
    const ecs::GroupOpacityLookup groupOpacity(registry);

    // The lane a lit sprite's vertices carry, over [first, end): its layer and, quad by quad, which of the frame's lights reach it.
    // Answers how many light slots it spared (counted in render.lights2d.spared).
    const auto writeLightLanes = [&](BatchVertex* vertices, u32 count, bool outlined, i32 layer) -> u32 {
        if (lightCount == 0) {
            const f32 lane = packSpriteLightLane(layer, 0);
            for (u32 i = 0; i < count; ++i) vertices[i].sdfBias = lane;
            return 0;
        }
        u32 spared = 0;
        const u32 step = !outlined && count % 4 == 0 ? 4 : std::max(count, 1u);
        for (u32 q = 0; q < count; q += step) {
            glm::vec2 lo{vertices[q].position};
            glm::vec2 hi = lo;
            for (u32 i = q + 1; i < q + step; ++i) {
                lo = glm::min(lo, glm::vec2{vertices[i].position});
                hi = glm::max(hi, glm::vec2{vertices[i].position});
            }
            const u32 reach = lightReachMask2D(lightSlots, lightCount, lo, hi);
            spared += lightMaskCount - static_cast<u32>(std::popcount(reach));
            const f32 lane = packSpriteLightLane(layer, reach);
            for (u32 i = q; i < q + step; ++i) vertices[i].sdfBias = lane;
        }
        collect_ctx.lightsSpared += spared;
        return spared;
    };

    // Kept draws (SpriteProxy). Everything every proxy was derived from moves the epoch; what each one was derived from is asked by
    // its change stamps, before anything of its Transform is read: a kept sprite is not looked at past its stamps. The components
    // that reach a sprite's draw from elsewhere (a parent, a group's opacity, a mask, a UI node, a collapsed plane) are asked as a
    // whole: any change to one of them rebuilds every proxy. Under the change audit every proxy is derived afresh and compared.
    const u32 now = registry.beginChangeRead();
    const bool auditing = registry.changeAuditEnabled();
    {
        // A texture's metadata (its nine-slice borders) decides how its sprites are cut: part of what every proxy was derived from.
        const u64 materials = (ctx.materials ? ctx.materials->revision() : 0) ^ (ctx.resources.textureMetadataRevision() * 0x9E3779B97F4A7C15ull);
        if (registry.entitySetId() != proxy_registry_) {
            proxies_.clear();
            proxy_slot_.clear();
            proxy_registry_ = registry.entitySetId();
            ++proxy_epoch_;
        }
        if (renderOrigin() != proxy_origin_ || materials != proxy_materials_) {
            proxy_origin_ = renderOrigin();
            proxy_materials_ = materials;
            ++proxy_epoch_;
        }
    }
    const u32 transformsAt = registry.lastChangedTick<ecs::Transform>();
    const u32 spritesAt = registry.lastChangedTick<ecs::Sprite>();
    u32 elsewhereAt = registry.lastChangedTick<ecs::Parent>();
    for (const u32 t : {registry.lastChangedTick<ecs::GroupOpacity>(), registry.lastChangedTick<ecs::SpriteMask>(),
                        registry.lastChangedTick<ecs::UINode>(), registry.lastChangedTick<ecs::FlatGeometryCollapsed>()}) {
        if (ecs::tickAfter(t, elsewhereAt)) elsewhereAt = t;
    }
    const u64 lightsSeen = lightCount == 0 ? 0 : lightsSignature(lightSlots, lightCount);
    const auto programOf = [&](u8 variant) -> u32 {
        if (!ctx.frame || variant == 0) return 0;
        u32& id = variant == 1 ? litProgram : clipProgram;
        if (id == 0) id = ctx.frame->batchProgram(variant == 1 ? BatchVariant::Lit : BatchVariant::AlphaClip);
        return id;
    };
    proxies_kept_ = proxies_built_ = runs_pushed_ = 0;

    // Kept sprites the merge would join anyway - consecutive, one key, on a layer drawn in painter's order, with no clip and no
    // sorting group, all quads or all outlines - are gathered and pushed as one command standing for each of them, so their
    // draws are not pushed, sorted and merged one by one. The sort keeps equal keys in the order they came, and nothing else is
    // pushed between them, so the run is drawn exactly as its members' draws would have been. A sprite that cannot join pushes
    // the run first, keeping the order every draw came in.
    run_verts_.clear();
    run_indices_.clear();
    run_members_.clear();
    BatchDrawKey runKey{};
    bool runFans = false;
    // The run's textures, each vertex naming its own by slot, as the merge lays several textures into one draw.
    u32 runTextures[MAX_CMD_TEXTURE_SLOTS];
    u32 runTextureCount = 0;
    const auto sameRun = [](const BatchDrawKey& a, const BatchDrawKey& b) {
        return a.stage == b.stage && a.layer == b.layer && a.order == b.order && a.shaderId == b.shaderId
            && a.depthShaderId == b.depthShaderId && a.surfaceShaderId == b.surfaceShaderId && a.blend == b.blend
            && a.depth == b.depth && a.cullBit == b.cullBit && a.type == b.type
            && a.materialId == b.materialId && a.batchTextureSlots == b.batchTextureSlots && a.depthTest == b.depthTest
            && a.depthWrite == b.depthWrite && a.cull == b.cull && a.depthBias == b.depthBias && a.layoutId == b.layoutId;
    };
    const auto flushRun = [&]() {
        if (run_members_.empty()) return;
        const u32 count = static_cast<u32>(run_verts_.size());
        const u32 stride = buffers.vertexStride(LayoutId::Batch);
        const u32 vertexByteOffset = buffers.appendVertices(LayoutId::Batch, run_verts_.data(), count * stride);
        const u32 baseVertex = vertexByteOffset / stride;
        u32 indexOffset = 0;
        u32 indexCount = 0;
        if (runFans) {
            for (u32& index : run_indices_) index += baseVertex;
            indexCount = static_cast<u32>(run_indices_.size());
            indexOffset = buffers.appendIndices(LayoutId::Batch, run_indices_.data(), indexCount);
        } else {
            indexCount = count / 4 * 6;
            indexOffset = buffers.appendQuadIndices(LayoutId::Batch, baseVertex, count / 4);
        }
        BatchDrawKey key = runKey;
        key.entity = run_members_.front();
        pushBatchDraw(draw_list, clips, vertexByteOffset, count, indexOffset, indexCount, key, run_members_,
                      std::span<const u32>(runTextures, runTextureCount));
        runTextureCount = 0;
        ++runs_pushed_;
        run_verts_.clear();
        run_indices_.clear();
        run_members_.clear();
    };

    // While a chunk is laid down (see below): its sprites are drawn whole, without the frustum, and what they reach and read is
    // gathered for it. Outside one, a sprite is culled and drawn as it always was.
    bool cullEach = true;
    SpriteChunk* building = nullptr;
    u8 variantsUsed = 0;
    const auto gather = [&](const glm::vec3& centre, const glm::vec3& half, resource::TextureHandle handle, u32 id, const void* outline) {
        if (!building) return;
        if (building->drawn == 0) {
            building->lo = centre - half;
            building->hi = centre + half;
        } else {
            building->lo = glm::min(building->lo, centre - half);
            building->hi = glm::max(building->hi, centre + half);
        }
        ++building->drawn;
        for (const auto& picture : building->pictures) {
            if (picture.handle == handle) return;
        }
        building->pictures.push_back({handle, id, outline});
    };

    const auto walk = [&](Entity entity, ecs::Transform& transform, const ecs::Sprite& sprite) {
        if (!collect_ctx.accepts(entity) || !sprite.enabled) return;
        if (nodes.contains(entity)) return;  // UI sprites are drawn by UIElementPlugin

        // A sprite that moves with the camera (a parallax other than 1) is placed from where the camera is: never kept.
        SpriteProxy* proxy = nullptr;
        if (sprite.parallax == glm::vec2(1.0f)) {
            const u32 index = entity.index();
            if (index >= proxy_slot_.size()) proxy_slot_.resize(index + 1, ~0u);
            u32& slot = proxy_slot_[index];
            if (slot == ~0u) {
                slot = static_cast<u32>(proxies_.size());
                proxies_.emplace_back();
            }
            proxy = &proxies_[slot];
        }
        bool held = false;
        if (proxy && proxy->kept && proxy->entity == entity && proxy->epoch == proxy_epoch_
            && !ecs::tickAfter(elsewhereAt, proxy->readAt)
            && !(ecs::tickAfter(transformsAt, proxy->readAt) && registry.changedSince<ecs::Transform>(entity, proxy->readAt))
            && !(ecs::tickAfter(spritesAt, proxy->readAt) && registry.changedSince<ecs::Sprite>(entity, proxy->readAt))) {
            const auto& texture = textures.get(sprite.texture);
            held = texture.id == proxy->textureId && static_cast<const void*>(texture.outline) == proxy->outline
                && (proxy->variant == 0 || programOf(proxy->variant) == proxy->key.shaderId);
        }
        if (held && !auditing) {
            proxy->readAt = now;
            if (cullEach && !collect_ctx.visible(proxy->boxCentre, proxy->boxHalf, false)) {
                ++collect_ctx.culled;
                return;
            }
            if (building) {
                gather(proxy->boxCentre, proxy->boxHalf, sprite.texture, proxy->textureId, proxy->outline);
                if (collect_ctx.treeLayer(entity, sprite.layer) != sprite.layer) building->cacheable = false;
            }
            variantsUsed |= static_cast<u8>(1u << proxy->variant);
            if (proxy->lit && proxy->lights != lightsSeen) {
                proxy->spared = writeLightLanes(proxy->verts, proxy->count, proxy->fan, sprite.layer);
                proxy->lights = lightsSeen;
            } else if (proxy->lit) {
                collect_ctx.lightsSpared += proxy->spared;
            }
            BatchDrawKey key = proxy->key;
            key.stage = ctx.current_stage;
            key.layer = collect_ctx.treeLayer(entity, sprite.layer);
            key.depth = collect_ctx.sortDepth(proxy->position);
            ++proxies_kept_;
            // What appendQuads would draw nothing for draws nothing here either, and the run goes on past it as the merge would.
            if (!batchEntityVisible(draw_list, clips, entity, key.layer, key.cullBit)) return;
            const bool joinable = clips.getEntry(entity.id()) == nullptr && draw_list.sortingGroupOf(entity.id()) == nullptr
                && draw_list.layerOrder(key.layer) == DrawList::LayerOrder::Painter;
            if (!joinable) {
                flushRun();
                if (proxy->fan) {
                    appendIndexedBatch(buffers, draw_list, clips, proxy->verts, proxy->count, kFanIndices, (proxy->count - 2u) * 3u, key);
                } else {
                    appendQuads(buffers, draw_list, clips, proxy->verts, 1, key);
                }
                return;
            }
            if (!run_members_.empty() && (runFans != proxy->fan || !sameRun(runKey, key))) flushRun();
            // Its texture's slot in the run, as the merge would give it one: a run that has used every slot it may takes no more.
            const u32 budget = key.materialId != 0 && !key.batchTextureSlots ? 1u : MAX_CMD_TEXTURE_SLOTS;
            u32 slot = 0;
            while (slot < runTextureCount && runTextures[slot] != key.textureId) ++slot;
            if (slot == runTextureCount && runTextureCount >= budget) {
                flushRun();
                slot = 0;
            }
            if (run_members_.empty()) {
                runKey = key;
                runFans = proxy->fan;
            }
            if (slot == runTextureCount) runTextures[runTextureCount++] = key.textureId;
            if (proxy->fan) {
                const u32 at = static_cast<u32>(run_verts_.size());
                for (u32 i = 0; i < (proxy->count - 2u) * 3u; ++i) run_indices_.push_back(at + kFanIndices[i]);
            }
            const usize at = run_verts_.size();
            run_verts_.insert(run_verts_.end(), proxy->verts, proxy->verts + proxy->count);
            if (slot != 0) {
                for (usize i = at; i < run_verts_.size(); ++i) run_verts_[i].texIndex = withTextureSlot(run_verts_[i].texIndex, static_cast<i32>(slot));
            }
            run_members_.push_back(entity);
            return;
        }
        // Derived afresh below, and pushed in the order it comes: the run before it goes first.
        flushRun();

        glm::vec3 position = parallaxedWorldPosition(transform, sprite.parallax, collect_ctx.camera);
        const auto& rotation = transform.worldRotation;
        const auto& scale = transform.worldScale;

        const bool parented = parents.contains(entity);
        if (scale.x == 0 || scale.y == 0 || collapsed.contains(entity) || !ecs::hasFlatGeometryArea(transform, parented)
            || sprite.size.x == 0.0f || sprite.size.y == 0.0f) return;

        glm::vec2 finalSize = sprite.size * glm::vec2(scale);
        // The quad turns about `position`, so its pivot offset turns with it and its
        // extents grow. Bounding the unturned box instead loses a turned sprite while
        // part of it is still on screen — at 45 degrees the box is 41% short.
        const glm::vec2 turn = parented ? glm::vec2(1.0f, 0.0f) : flatTurnZ(rotation);
        const glm::vec3 axisX = parented ? glm::vec3(transform.cachedMatrix_[0])
            : glm::vec3(turn.x, turn.y, 0.0f) * scale.x;
        const glm::vec3 axisY = parented ? glm::vec3(transform.cachedMatrix_[1])
            : glm::vec3(-turn.y, turn.x, 0.0f) * scale.y;
        const glm::vec2 pivotOffset = (glm::vec2(.5f) - sprite.pivot) * sprite.size;
        const glm::vec3 aabbCenter = position + axisX * pivotOffset.x + axisY * pivotOffset.y;
        const glm::vec3 halfExtents = glm::abs(axisX) * std::abs(sprite.size.x) * .5f
                                   + glm::abs(axisY) * std::abs(sprite.size.y) * .5f;
        // Never depth-tested unless a material says so, and that is resolved
        // below — so a sprite is judged by the view alone, and an occluder in
        // front of it does not get to speak.
        if (cullEach && !collect_ctx.visible(aabbCenter, halfExtents, false)) {
            ++collect_ctx.culled;
            return;
        }

        const auto& texture = textures.get(sprite.texture);
        if (building) {
            gather(aabbCenter, halfExtents, sprite.texture, texture.id, texture.outline);
            // Placed from where the camera is, or ordered by a UI tree each frame: not what a kept chunk can replay.
            if (sprite.parallax != glm::vec2(1.0f) || collect_ctx.treeLayer(entity, sprite.layer) != sprite.layer) building->cacheable = false;
        }

        glm::vec2 uvOff = sprite.uvOffset;
        glm::vec2 uvSc = sprite.uvScale;
        if (sprite.flipX) {
            uvOff.x += uvSc.x;
            uvSc.x = -uvSc.x;
        }
        if (sprite.flipY) {
            uvOff.y += uvSc.y;
            uvSc.y = -uvSc.y;
        }

        const SpriteDrawChoice draw = resolveSpriteDraw(
            sprite.drawMode,
            sprite.tileSize.x > 0.0f && sprite.tileSize.y > 0.0f,
            texture.slice.hasSlicing());
        const bool hasTiling = draw.tiled;

        // Emit into the existing batch stream, then map just this sprite's new
        // vertices through its full basis. Parent matrices may contain shear;
        // tiled grids also need positive steps before applying signed axes.
        const bool mapBasis = parented || hasTiling;
        const glm::vec2 drawTurn = mapBasis ? glm::vec2(1.0f, 0.0f) : turn;
        const u32 vertexStart = buffers.vertexBytesUsed(LayoutId::Batch);
        // Drawn as its picture's outline (a fan), not as quads: its vertices are one shape, whatever their count.
        bool outlined = false;

        BatchDrawKey key{
            .stage = ctx.current_stage,
            .layer = collect_ctx.treeLayer(entity, sprite.layer),
            .order = sprite.order,
            .shaderId = batch_shader_id_,
            .blend = BlendMode::Normal,
            .textureId = texture.id,
            .depth = collect_ctx.sortDepth(position),
            .y = position.y,
            .entity = entity,
            .type = RenderType::Sprite,
        };

        // Resolve the material handle to its engine-side render state. An unregistered
        // handle falls back to the default batch shader (treated as no material), so a
        // dangling reference renders plainly instead of binding a bogus program.
        bool writeLightLane = sprite.lit;
        u8 variant = 0;
        if (sprite.material != 0) {
            // The material owns shading, including when it selects the built-in
            // unlit program by supplying only blend or depth state.
            writeLightLane = !applyMaterial(ctx, sprite.material, key);
        } else if (sprite.lit && ctx.frame) {
            // A material owns shading fully, so it takes precedence over the toggle.
            if (programOf(1) != 0) {
                key.shaderId = litProgram;
                variant = 1;
            }
        }

        // A mask with a cutoff cuts to the SHAPE it draws, not its box: this same draw runs
        // with colour writes off to fill the stencil, so it needs the variant that discards
        // transparent fragments or a round mask cuts a rectangle. Same resolution as UIMask.
        if (ctx.frame) {
            if (const auto* mask = masks.tryGet(entity);
                mask && mask->enabled && mask->alphaCutoff > 0.0f) {
                key.shaderId = programOf(2);
                variant = 2;
            }
        }

        variantsUsed |= static_cast<u8>(1u << variant);
        glm::vec4 color = sprite.color;
        color.a *= groupOpacity.of(entity);
        if (color.a <= 0.0f) return;

        if (hasTiling) {
            emitTiledQuads(buffers, draw_list, clips,
                position, finalSize, sprite.pivot,
                color, uvOff, uvSc,
                sprite.tileSize * glm::abs(glm::vec2(scale)),
                sprite.tileSpacing * glm::abs(glm::vec2(scale)),
                key);
        } else if (draw.nineSlice) {
            const auto& slice = texture.slice;
            emitNineSlice(buffers, draw_list, clips,
                position, finalSize, sprite.pivot,
                drawTurn, texture.size,
                glm::vec4(slice.left, slice.right, slice.top, slice.bottom),
                uvOff, uvSc, color, key);
        } else {
            // An image packed without its empty border covers a part of the sprite's box (imageOffset, imageScale): the quad is
            // that part, anchored where the whole box is, so it stands where it stood in the whole picture. Flipped, the part is
            // the mirror of itself in the box. A tiled or sliced sprite is never packed that way.
            glm::vec2 quadSize = finalSize;
            glm::vec2 quadPivot = sprite.pivot;
            if ((sprite.imageScale != glm::vec2(1.0f) || sprite.imageOffset != glm::vec2(0.0f))
                && sprite.imageScale.x > 0.0f && sprite.imageScale.y > 0.0f) {
                glm::vec2 from = sprite.imageOffset;
                if (sprite.flipX) from.x = 1.0f - from.x - sprite.imageScale.x;
                if (sprite.flipY) from.y = 1.0f - from.y - sprite.imageScale.y;
                quadSize = finalSize * sprite.imageScale;
                quadPivot = (sprite.pivot - from) / sprite.imageScale;
            }
            // A picture drawn whole, by the built-in program, is drawn as its outline: its clear corners are left out rather than
            // shaded to nothing. A material may draw past the picture's alpha (an outline, a sway), so it keeps the quad.
            const bool wholePicture = std::abs(uvSc.x) == 1.0f && std::abs(uvSc.y) == 1.0f && quadSize == finalSize;
            if (texture.outline && wholePicture && sprite.material == 0) {
                outlined = true;
                emitOutline(buffers, draw_list, clips, position, quadSize, quadPivot, drawTurn, uvOff, uvSc, *texture.outline, color, key);
            } else {
                emitQuad(buffers, draw_list, clips,
                    position, quadSize, quadPivot,
                    drawTurn, uvOff, uvSc, color, key);
            }
        }
        if (mapBasis) {
            const glm::vec2 divisor = hasTiling ? glm::abs(finalSize) / sprite.size
                                               : glm::vec2(scale);
            const glm::vec3 basisX = axisX / divisor.x;
            const glm::vec3 basisY = axisY / divisor.y;
            const u32 vertexEnd = buffers.vertexBytesUsed(LayoutId::Batch);
            // appendQuad can grow the pool, so retrieve its pointer after emission.
            auto* vertices = reinterpret_cast<BatchVertex*>(buffers.vertexData(LayoutId::Batch));
            for (u32 i = vertexStart / sizeof(BatchVertex); i < vertexEnd / sizeof(BatchVertex); ++i) {
                const glm::vec3 delta = vertices[i].position - position;
                vertices[i].position = position + basisX * delta.x + basisY * delta.y;
            }
        }
        // A lit sprite hands its layer to the fragment stage in the batch layout's last lane (text spends it on an outline, and a sprite
        // is never SDF text), where a light's range of layers is tested against it. See SPRITE_LAYER_BIAS in LightConstants.hpp.
        // ...and with it, which of the frame's lights can reach each quad, so a pixel works out the lamps near it and not every
        // lamp in the level (packSpriteLightLane). Quad by quad: a tiled floor is one sprite and hundreds of quads, and it is
        // the floor that is lit. The lights were collected before any plugin ran, so the slots are the ones the loop reads.
        const u32 vertexEnd = buffers.vertexBytesUsed(LayoutId::Batch);
        auto* vertices = reinterpret_cast<BatchVertex*>(buffers.vertexData(LayoutId::Batch));
        const u32 first = vertexStart / sizeof(BatchVertex);
        const u32 count = vertexEnd / sizeof(BatchVertex) - first;
        const u32 spared = writeLightLane ? writeLightLanes(vertices + first, count, outlined, sprite.layer) : 0;

        // What it drew is kept for the walks after this one, as written: a quad, or the fan of its picture's outline.
        if (!proxy) return;
        const bool fits = !hasTiling && !draw.nineSlice && count <= kKeptVertices && (outlined ? count >= 3 : count == 4);
        if (held && fits) {
            // Under the audit: what is kept must be what the components derive now, bit for bit.
            const bool same = proxy->count == count && proxy->fan == outlined
                && std::memcmp(proxy->verts, vertices + first, count * sizeof(BatchVertex)) == 0
                && proxy->key.shaderId == key.shaderId && proxy->key.blend == key.blend && proxy->key.textureId == key.textureId
                && proxy->key.order == key.order && proxy->key.materialId == key.materialId
                && std::memcmp(&proxy->position, &position, sizeof(position)) == 0;
            if (!same) {
                ++proxies_stale_total_;
                if (!warned_stale_) {
                    warned_stale_ = true;
                    ES_LOG_WARN("change audit: a kept sprite draw (entity {}) is not what its components derive now - something it"
                                " is derived from changed without a stamp or a revision", entity.index());
                }
            }
        }
        proxy->kept = fits;
        if (!fits) return;
        proxy->entity = entity;
        proxy->readAt = now;
        proxy->epoch = proxy_epoch_;
        proxy->fan = outlined;
        proxy->lit = writeLightLane;
        proxy->lights = lightsSeen;
        proxy->spared = spared;
        proxy->variant = variant;
        proxy->count = static_cast<u8>(count);
        proxy->textureId = texture.id;
        proxy->outline = texture.outline;
        proxy->position = position;
        proxy->boxCentre = aabbCenter;
        proxy->boxHalf = halfExtents;
        proxy->key = key;
        std::memcpy(proxy->verts, vertices + first, count * sizeof(BatchVertex));
        ++proxies_built_;
    };

    // Chunks (SpriteChunk): the sprites in the Sprite pool's order - the order the walk meets them - laid out in stretches, each
    // one's draws kept and replayed while none of its sprites changed, so a frame does not walk what it drew last frame.
    // Only for a camera that looks one way at every sprite (orthographic: depth is a sprite's position along the view, wherever
    // the camera stands) and for a collect of the world as a camera sees it: an overlay, a selection or a shadow face walks
    // every sprite as before (a sprite is never asked of an occluder, so a view that has one keeps its chunks). Under the change
    // audit a chunk that would be replayed is laid down again instead, and what it draws now is compared with what was kept.
    chunks_replayed_ = chunks_built_ = 0;
    const auto spriteOrder = registry.entitiesWith<ecs::Sprite>();
    // Why a collect is walked whole, one bit each (render.sprite.chunks.why): 2 overlay, 4 perspective, 8 selection or an
    // excluded entity, 16 a shadow's collect, 32 more Sprites than Transforms.
    const u32 why = (collect_ctx.isOverlay() ? 2u : 0u) | (collect_ctx.camera.eye.w >= 0.5f ? 4u : 0u)
        | (collect_ctx.selection != nullptr || collect_ctx.excluded != INVALID_ENTITY ? 8u : 0u)
        | (collect_ctx.casters != CasterSplit::All || collect_ctx.shadowReceivers != nullptr ? 16u : 0u)
        | (registry.countOf<ecs::Sprite>() > registry.countOf<ecs::Transform>() ? 32u : 0u);
    const bool chunked = why == 0;
    if (!chunked) {
        // The chunks stay for the collect they were laid down for: an overlay's walk between two of the camera's leaves them be.
        spriteView.eachLive(walk);
        flushRun();
    } else {
        // What every kept draw was drawn under. Anything here moving lays every chunk down again.
        u64 signature = 1469598103934665603ull;
        const auto fold = [&](const void* data, usize size) {
            const auto* bytes = static_cast<const u8*>(data);
            for (usize i = 0; i < size; ++i) signature = (signature ^ bytes[i]) * 1099511628211ull;
        };
        const u64 world = registry.entitySetId();
        const u32 activity = registry.activityEpoch();
        const glm::vec3 eye{collect_ctx.camera.eye};
        const u32 stage = static_cast<u32>(ctx.current_stage);
        const u32 mask = draw_list.cullingMask();
        const u8 layerless = draw_list.layerlessVisible() ? 1 : 0;
        u64 orders = 0;
        for (i32 layer = 0; layer < 32; ++layer) orders |= static_cast<u64>(draw_list.layerOrder(layer)) << (layer * 2);
        const u64 generation = ctx.resources.device() ? ctx.resources.device()->deviceGeneration() : 0;
        const u64 metadata = ctx.resources.textureMetadataRevision();
        const u32 programs[2] = {(variantsUsedBefore_ & 2) ? programOf(1) : 0u, (variantsUsedBefore_ & 4) ? programOf(2) : 0u};
        fold(&world, sizeof(world));
        fold(&proxy_epoch_, sizeof(proxy_epoch_));
        fold(&activity, sizeof(activity));
        fold(&eye, sizeof(eye));
        fold(&stage, sizeof(stage));
        fold(&mask, sizeof(mask));
        fold(&layerless, sizeof(layerless));
        fold(&orders, sizeof(orders));
        fold(&lightsSeen, sizeof(lightsSeen));
        fold(&generation, sizeof(generation));
        fold(&metadata, sizeof(metadata));
        fold(programs, sizeof(programs));
        const u32 groupsAt = registry.lastChangedTick<ecs::SortingGroup>();

        const bool sameOrder = spriteOrder.size() == chunk_order_.size()
            && std::equal(spriteOrder.begin(), spriteOrder.end(), chunk_order_.begin());
        if (signature != chunk_signature_ || !sameOrder || ecs::tickAfter(elsewhereAt, chunk_read_) || ecs::tickAfter(groupsAt, chunk_read_)) {
            chunk_order_.assign(spriteOrder.begin(), spriteOrder.end());
            chunks_.assign((chunk_order_.size() + kChunkSprites - 1) / kChunkSprites, SpriteChunk{});
            for (u32 c = 0; c < chunks_.size(); ++c) {
                chunks_[c].first = c * kChunkSprites;
                chunks_[c].count = std::min<u32>(kChunkSprites, static_cast<u32>(chunk_order_.size()) - chunks_[c].first);
            }
            chunk_of_.assign(chunk_of_.size(), ~0u);
            for (u32 i = 0; i < chunk_order_.size(); ++i) {
                const u32 index = chunk_order_[i].index();
                if (index >= chunk_of_.size()) chunk_of_.resize(index + 1, ~0u);
                chunk_of_[index] = i / kChunkSprites;
            }
            chunk_signature_ = signature;
        } else {
            // What changed since the chunks were last looked at: each sprite whose Transform or Sprite was written dirties its chunk.
            const auto dirty = [&](Entity entity) {
                const u32 index = entity.index();
                if (index < chunk_of_.size() && chunk_of_[index] != ~0u) {
                    chunks_[chunk_of_[index]].dirty = true;
                }
                return false;
            };
            if (ecs::tickAfter(transformsAt, chunk_read_)) registry.anyChangedSinceWhere<ecs::Transform>(chunk_read_, dirty);
            if (ecs::tickAfter(spritesAt, chunk_read_)) registry.anyChangedSinceWhere<ecs::Sprite>(chunk_read_, dirty);
        }
        chunk_read_ = now;

        const u32 stride = buffers.vertexStride(LayoutId::Batch);
        std::vector<u32>& shifted = run_indices_;
        for (SpriteChunk& chunk : chunks_) {
            if (!chunk.dirty && chunk.cacheable) {
                bool holds = true;
                for (const auto& picture : chunk.pictures) {
                    const auto& texture = textures.get(picture.handle);
                    if (texture.id != picture.id || static_cast<const void*>(texture.outline) != picture.outline) { holds = false; break; }
                }
                if (holds && auditing) {
                    chunk.dirty = true;
                    chunk.audit = true;
                } else if (holds) {
                    ++chunks_replayed_;
                    if (chunk.drawn == 0) continue;
                    if (!collect_ctx.visible((chunk.lo + chunk.hi) * 0.5f, (chunk.hi - chunk.lo) * 0.5f, false)) {
                        collect_ctx.culled += chunk.drawn;
                        continue;
                    }
                    // Copied in where the streams stand now, every offset moved by how far that is from where they stood.
                    const u32 vertexAt = buffers.appendVertices(LayoutId::Batch, chunk.vertices.data(), static_cast<u32>(chunk.vertices.size()));
                    const i64 shift = (static_cast<i64>(vertexAt) - static_cast<i64>(chunk.vertexAt)) / static_cast<i64>(stride);
                    shifted.resize(chunk.indices.size());
                    for (usize i = 0; i < chunk.indices.size(); ++i) shifted[i] = static_cast<u32>(static_cast<i64>(chunk.indices[i]) + shift);
                    const u32 indexAt = shifted.empty() ? buffers.indicesUsed(LayoutId::Batch)
                                                        : buffers.appendIndices(LayoutId::Batch, shifted.data(), static_cast<u32>(shifted.size()));
                    for (DrawCommand draw : chunk.draws) {
                        draw.vertex_byte_offset = draw.vertex_byte_offset - chunk.vertexAt + vertexAt;
                        draw.index_offset = draw.index_offset - chunk.indexAt + indexAt;
                        if (draw.members_at != ~0u) {
                            const std::span<const Entity> members(chunk.members.data() + draw.members_at, draw.entity_count);
                            draw.members_at = ~0u;
                            draw_list.pushRun(draw, members);
                        } else {
                            draw_list.push(draw);
                        }
                    }
                    shifted.clear();
                    collect_ctx.lightsSpared += chunk.spared;
                    continue;
                }
            }
            const bool lay = chunk.dirty || chunk.cacheable;
            const u32 vertexAt = buffers.vertexBytesUsed(LayoutId::Batch);
            const u32 indexAt = buffers.indicesUsed(LayoutId::Batch);
            const u32 drawAt = draw_list.commandCount();
            const u32 sparedAt = collect_ctx.lightsSpared;
            const u32 derivedAt = proxies_built_;
            if (lay) {
                building = &chunk;
                cullEach = false;
                chunk.cacheable = true;
                chunk.drawn = 0;
                chunk.pictures.clear();
            }
            for (u32 i = chunk.first; i < chunk.first + chunk.count; ++i) {
                const Entity entity = chunk_order_[i];
                if (!registry.isEntityActive(entity)) continue;
                ecs::Transform* transform = registry.tryGet<ecs::Transform>(entity);
                if (!transform) continue;
                walk(entity, *transform, registry.get<ecs::Sprite>(entity));
            }
            flushRun();
            building = nullptr;
            cullEach = true;
            if (!lay) continue;
            chunk.dirty = false;
            ++chunks_built_;
            // Kept only if every draw it pushed is one a copy can stand for: the batch stream, no clip, no tree order.
            const u32 drawEnd = draw_list.commandCount();
            for (u32 d = drawAt; d < drawEnd && chunk.cacheable; ++d) {
                const DrawCommand& draw = draw_list.commandAt(d);
                chunk.cacheable = draw.layout_id == LayoutId::Batch && draw.clip_index == 0 && draw.state_flags == 0
                    && draw.instance_count == 0 && draw.vertex_byte_offset >= vertexAt && draw.index_offset >= indexAt
                    && draw_list.layerOrder(draw.layer) != DrawList::LayerOrder::Tree;
            }
            if (!chunk.cacheable) {
                chunk.audit = false;
                chunk.vertices.clear();
                chunk.indices.clear();
                chunk.draws.clear();
                chunk.members.clear();
                continue;
            }
            const u32 vertexEnd = buffers.vertexBytesUsed(LayoutId::Batch);
            const u32 indexEnd = buffers.indicesUsed(LayoutId::Batch);
            // Compared only with what was kept under the audit too: outside it, kept sprites join runs (one draw for several), and
            // under it each is derived afresh and draws alone - the same pixels, as the merge joins them, but not the same draws.
            if (chunk.audit && chunk.underAudit) {
                // What was kept must be what its sprites draw now: the same bytes, the same draws, at the same places in the chunk.
                chunk.audit = false;
                const u8* vertices = buffers.vertexData(LayoutId::Batch) + vertexAt;
                const u32* indices = buffers.indexData(LayoutId::Batch) + indexAt;
                const i64 shift = (static_cast<i64>(vertexAt) - static_cast<i64>(chunk.vertexAt)) / static_cast<i64>(stride);
                bool same = chunk.vertices.size() == vertexEnd - vertexAt && chunk.indices.size() == indexEnd - indexAt
                    && chunk.draws.size() == drawEnd - drawAt
                    && std::memcmp(chunk.vertices.data(), vertices, chunk.vertices.size()) == 0;
                for (usize i = 0; same && i < chunk.indices.size(); ++i) same = static_cast<i64>(chunk.indices[i]) + shift == indices[i];
                for (u32 d = 0; same && d < chunk.draws.size(); ++d) {
                    const DrawCommand& kept = chunk.draws[d];
                    const DrawCommand& now = draw_list.commandAt(drawAt + d);
                    same = kept.sort_key == now.sort_key && kept.shader_id == now.shader_id && kept.blend_mode == now.blend_mode
                        && kept.layer == now.layer && kept.stage == now.stage && kept.entity == now.entity
                        && kept.entity_count == now.entity_count && kept.vertex_count == now.vertex_count
                        && kept.index_count == now.index_count && kept.material_id == now.material_id
                        && kept.texture_count == now.texture_count
                        && std::equal(kept.texture_ids, kept.texture_ids + kept.texture_count, now.texture_ids)
                        && kept.vertex_byte_offset - chunk.vertexAt == now.vertex_byte_offset - vertexAt
                        && kept.index_offset - chunk.indexAt == now.index_offset - indexAt;
                    if (same && kept.members_at != ~0u) {
                        const auto members = draw_list.runMembersOf(now);
                        same = members.size() == kept.entity_count
                            && std::equal(members.begin(), members.end(), chunk.members.begin() + kept.members_at);
                    }
                }
                if (!same) {
                    ++chunks_stale_total_;
                    if (!warned_chunk_stale_) {
                        warned_chunk_stale_ = true;
                        ES_LOG_WARN("change audit: a kept chunk of sprite draws (from entity {}) is not what its sprites draw now -"
                                    " something they are drawn from changed without a stamp, a revision or a signature",
                                    chunk_order_[chunk.first].index());
                    }
                }
            }
            chunk.audit = false;
            chunk.underAudit = auditing;
            chunk.vertexAt = vertexAt;
            chunk.indexAt = indexAt;
            chunk.vertices.assign(buffers.vertexData(LayoutId::Batch) + vertexAt, buffers.vertexData(LayoutId::Batch) + vertexEnd);
            chunk.indices.assign(buffers.indexData(LayoutId::Batch) + indexAt, buffers.indexData(LayoutId::Batch) + indexEnd);
            chunk.draws.clear();
            chunk.members.clear();
            for (u32 d = drawAt; d < drawEnd; ++d) {
                DrawCommand draw = draw_list.commandAt(d);
                const auto members = draw_list.runMembersOf(draw);
                if (!members.empty()) {
                    draw.members_at = static_cast<u32>(chunk.members.size());
                    chunk.members.insert(chunk.members.end(), members.begin(), members.end());
                }
                chunk.draws.push_back(draw);
            }
            chunk.spared = collect_ctx.lightsSpared - sparedAt;
            // Sprites derived afresh in this walk drew one draw each; laid down again next frame, kept, they join runs, and that is
            // what is worth keeping.
            if (proxies_built_ != derivedAt) chunk.dirty = true;
        }
    }
    variantsUsedBefore_ |= variantsUsed;


    ES_PROFILE_COUNTER("render.sprite.proxy.kept", proxies_kept_);
    ES_PROFILE_COUNTER("render.sprite.runs", runs_pushed_);
    ES_PROFILE_COUNTER("render.sprite.chunks.replayed", chunks_replayed_);
    ES_PROFILE_COUNTER("render.sprite.chunks.built", chunks_built_);
    ES_PROFILE_COUNTER("render.sprite.chunks.why", why);
    ES_PROFILE_COUNTER("render.sprite.chunks.stale", chunks_stale_total_);
    ES_PROFILE_COUNTER("render.sprite.proxy.built", proxies_built_);
    ES_PROFILE_COUNTER("render.sprite.proxy.stale", proxies_stale_total_);
}

void SpritePlugin::emitTiledQuads(
    TransientBufferPool& buffers, DrawList& draw_list, const ClipState& clips,
    const glm::vec3& position, const glm::vec2& size, const glm::vec2& pivot,
    const glm::vec4& color,
    const glm::vec2& uvOffset, const glm::vec2& uvScale,
    const glm::vec2& tileSize, const glm::vec2& tileSpacing,
    const BatchDrawKey& key
) {
    glm::vec2 step = tileSize + tileSpacing;
    if (step.x <= 0.0f || step.y <= 0.0f
        || !std::isfinite(step.x) || !std::isfinite(step.y)
        || !std::isfinite(tileSize.x) || !std::isfinite(tileSize.y)) return;

    glm::vec2 absSize = glm::vec2(std::abs(size.x), std::abs(size.y));
    if (!std::isfinite(absSize.x) || !std::isfinite(absSize.y)) return;

    f32 baseX = position.x - absSize.x * pivot.x;
    f32 baseY = position.y - absSize.y * pivot.y;

    u32 pc = packColor(color);

    const f64 countY = std::ceil(static_cast<f64>(absSize.y) / step.y);
    const f64 countX = std::ceil(static_cast<f64>(absSize.x) / step.x);

    // Bound counts before integer conversion, which can turn overflowing native
    // counts negative. Grids above the cap use one stretched quad.
    constexpr f64 kMaxTiledQuads = 16384;
    if (countX > kMaxTiledQuads || countY > kMaxTiledQuads
        || countX * countY > kMaxTiledQuads) {
        const BatchVertex verts[4] = {
            { { baseX, baseY, position.z }, pc, { uvOffset.x, uvOffset.y } },
            { { baseX + absSize.x, baseY, position.z }, pc, { uvOffset.x + uvScale.x, uvOffset.y } },
            { { baseX + absSize.x, baseY + absSize.y, position.z }, pc, { uvOffset.x + uvScale.x, uvOffset.y + uvScale.y } },
            { { baseX, baseY + absSize.y, position.z }, pc, { uvOffset.x, uvOffset.y + uvScale.y } },
        };
        appendQuad(buffers, draw_list, clips, verts, key);
        return;
    }

    const i32 tilesX = static_cast<i32>(countX);
    const i32 tilesY = static_cast<i32>(countY);

    tile_scratch_.clear();
    for (i32 iy = 0; iy < tilesY; ++iy) {
        f32 ty = static_cast<f32>(iy) * step.y;
        f32 th = glm::min(tileSize.y, absSize.y - ty);
        if (th <= 0.0f) break;
        f32 vFrac = th / tileSize.y;

        for (i32 ix = 0; ix < tilesX; ++ix) {
            f32 tx = static_cast<f32>(ix) * step.x;
            f32 tw = glm::min(tileSize.x, absSize.x - tx);
            if (tw <= 0.0f) break;
            f32 uFrac = tw / tileSize.x;

            f32 x0 = baseX + tx;
            f32 y0 = baseY + ty;
            f32 x1 = x0 + tw;
            f32 y1 = y0 + th;

            glm::vec2 tileUvScale = { uvScale.x * uFrac, uvScale.y * vFrac };

            tile_scratch_.push_back({ { x0, y0, position.z }, pc, { uvOffset.x,                 uvOffset.y } });
            tile_scratch_.push_back({ { x1, y0, position.z }, pc, { uvOffset.x + tileUvScale.x, uvOffset.y } });
            tile_scratch_.push_back({ { x1, y1, position.z }, pc, { uvOffset.x + tileUvScale.x, uvOffset.y + tileUvScale.y } });
            tile_scratch_.push_back({ { x0, y1, position.z }, pc, { uvOffset.x,                 uvOffset.y + tileUvScale.y } });
        }
    }
    appendQuads(buffers, draw_list, clips, tile_scratch_.data(), static_cast<u32>(tile_scratch_.size() / 4), key);
}

}  // namespace esengine
