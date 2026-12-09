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
#include "../draw/SpriteDrawResolve.hpp"
#include "../store/LightConstants.hpp"

#include "../store/LightStore.hpp"

#include <algorithm>
#include <bit>
#include <cmath>

namespace esengine {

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
    const ecs::GroupOpacityLookup groupOpacity(registry);

    spriteView.eachLive([&](Entity entity, ecs::Transform& transform, const ecs::Sprite& sprite) {
        if (!collect_ctx.accepts(entity) || !sprite.enabled) return;
        if (nodes.contains(entity)) return;  // UI sprites are drawn by UIElementPlugin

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
        if (!collect_ctx.visible(aabbCenter, halfExtents, false)) {
            ++collect_ctx.culled;
            return;
        }

        const auto& texture = textures.get(sprite.texture);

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
        if (sprite.material != 0) {
            // The material owns shading, including when it selects the built-in
            // unlit program by supplying only blend or depth state.
            writeLightLane = !applyMaterial(ctx, sprite.material, key);
        } else if (sprite.lit && ctx.frame) {
            // A material owns shading fully, so it takes precedence over the toggle.
            if (litProgram == 0) litProgram = ctx.frame->batchProgram(BatchVariant::Lit);
            if (litProgram != 0) key.shaderId = litProgram;
        }

        // A mask with a cutoff cuts to the SHAPE it draws, not its box: this same draw runs
        // with colour writes off to fill the stencil, so it needs the variant that discards
        // transparent fragments or a round mask cuts a rectangle. Same resolution as UIMask.
        if (ctx.frame) {
            if (const auto* mask = masks.tryGet(entity);
                mask && mask->enabled && mask->alphaCutoff > 0.0f) {
                key.shaderId = ctx.frame->batchProgram(BatchVariant::AlphaClip);
            }
        }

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
        if (writeLightLane) {
            const u32 vertexEnd = buffers.vertexBytesUsed(LayoutId::Batch);
            auto* vertices = reinterpret_cast<BatchVertex*>(buffers.vertexData(LayoutId::Batch));
            // ...and with it, which of the frame's lights can reach each quad, so a pixel works out the lamps near it and not every
            // lamp in the level (packSpriteLightLane). Quad by quad: a tiled floor is one sprite and hundreds of quads, and it is
            // the floor that is lit. The lights were collected before any plugin ran, so the slots are the ones the loop reads.
            const u32 first = vertexStart / sizeof(BatchVertex);
            const u32 end = vertexEnd / sizeof(BatchVertex);
            if (lightCount == 0) {
                const f32 lane = packSpriteLightLane(sprite.layer, 0);
                for (u32 i = first; i < end; ++i) vertices[i].sdfBias = lane;
                return;
            }
            const u32 step = !outlined && (end - first) % 4 == 0 ? 4 : std::max(end - first, 1u);
            for (u32 q = first; q < end; q += step) {
                glm::vec2 lo{vertices[q].position};
                glm::vec2 hi = lo;
                for (u32 i = q + 1; i < q + step; ++i) {
                    lo = glm::min(lo, glm::vec2{vertices[i].position});
                    hi = glm::max(hi, glm::vec2{vertices[i].position});
                }
                const u32 reach = lightReachMask2D(lightSlots, lightCount, lo, hi);
                collect_ctx.lightsSpared += lightMaskCount - static_cast<u32>(std::popcount(reach));
                const f32 lane = packSpriteLightLane(sprite.layer, reach);
                for (u32 i = q; i < q + step; ++i) vertices[i].sdfBias = lane;
            }
        }
    });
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
