// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    BatchPlugin.hpp
 * @brief   Base class for render-type plugins that emit textured quads into the Batch stream.
 * @details Sprite and UI rendering build the same rotated/unrotated quad and the same 3x3
 *          nine-slice grid; only their pivot convention, border source type, and RenderType
 *          differ. This base owns the shared geometry construction (parameterized over those
 *          differences) and the batch shader id, leaving each plugin only its ECS query and
 *          per-entity attribute resolution. Submission goes through BatchBuilder, so there is
 *          one quad-emitting path for the renderer keystone to target.
 *
 * @author  ESEngine Team
 * @date    2026
 *
 * @copyright Copyright (c) 2026 ESEngine Team
 *            Licensed under the Apache License, Version 2.0.
 */
#pragma once

#include "../RenderTypePlugin.hpp"
#include "../draw/BatchBuilder.hpp"
#include "../draw/BatchVertex.hpp"
#include "../../resource/TextureMetadata.hpp"

#include <glm/glm.hpp>
#include <cmath>

namespace esengine {

/**
 * @brief A material's render state on a batched draw: its program (or @p fallbackShader), blend and depth state.
 * @return Whether the material keeps the built-in unlit program, whose texture slots the engine fills.
 * @details The one reading of a material for every batched draw, sprites and tilemap layers alike. An unknown handle
 *          leaves @p key as it was and returns false.
 */
bool applyBatchMaterial(const RenderFrameContext& ctx, u32 material, u32 fallbackShader, BatchDrawKey& key);

class BatchPlugin : public RenderTypePlugin {
public:
    void init(RenderFrameContext& ctx) override { batch_shader_id_ = ctx.batch_shader_id; }
    void shutdown() override {}

protected:
    struct BatchTexture {
        u32 id = 0;
        glm::vec2 size{0.0f};
        resource::SliceBorder slice{};
        /// The outline a whole-picture sprite of it is drawn as (TextureMetadata::outline); null draws the rectangle.
        const std::vector<glm::vec2>* outline = nullptr;
    };

    // The resolved values live only for one collect. The next pass sees resource
    // uploads, sidecar edits and device recovery through their normal lookups.
    class BatchTextures {
    public:
        explicit BatchTextures(const RenderFrameContext& ctx) : ctx_(ctx), fallback_{ctx.white_texture_id} {}

        const BatchTexture& get(resource::TextureHandle handle) {
            if (!handle.isValid()) return fallback_;
            auto& entry = entries_[handle.index() % entries_.size()];
            if (entry.handle != handle) {
                entry.handle = handle;
                entry.texture = resolve(handle);
            }
            return entry.texture;
        }

    private:
        struct Entry {
            resource::TextureHandle handle;
            BatchTexture texture{};
        };
        BatchTexture resolve(resource::TextureHandle handle) const;

        const RenderFrameContext& ctx_;
        const BatchTexture fallback_;
        std::array<Entry, MAX_CMD_TEXTURE_SLOTS> entries_{};
    };

    /// Applies render state and reports whether the material keeps the built-in unlit shader.
    bool applyMaterial(const RenderFrameContext& ctx, u32 material, BatchDrawKey& key) const {
        return applyBatchMaterial(ctx, material, batch_shader_id_, key);
    }

    /**
     * @brief Emits a sprite as the convex @p outline of its picture (0..1, v up) rather than its whole quad: what the
     *        quad would draw there, the same vertices' worth of position and uv, as a fan; nothing outside it.
     * @details Only for a draw that samples the whole picture, mirrored or not (|uvScale| = 1): the outline is in the
     *          picture's own 0..1, so a part of a picture would place it wrong.
     */
    void emitOutline(TransientBufferPool& buffers, DrawList& draw_list, const ClipState& clips,
                     const glm::vec3& position, const glm::vec2& size, const glm::vec2& pivotNorm,
                     const glm::vec2& turn, const glm::vec2& uvOffset, const glm::vec2& uvScale,
                     const std::vector<glm::vec2>& outline, const glm::vec4& color, const BatchDrawKey& key);

    static bool rotatesQuad(const glm::vec2& turn) {
        // Match the quad's 0.001 radian cutoff around the identity turn.
        return turn.x < 0.0f || std::abs(turn.y) > 0.0009999998f;
    }

    /**
     * @brief Emits a single rotated/unrotated textured quad.
     * @param pivotNorm Pivot in [0,1] within the quad; (0.5,0.5) keeps it centered on @p position.
     * @param turn The cosine and sine of the Z rotation.
     * @param key Non-geometry attributes (stage/layer/shader/blend/texture/depth/entity/type).
     */
    void emitQuad(TransientBufferPool& buffers, DrawList& draw_list, const ClipState& clips,
                  const glm::vec3& position, const glm::vec2& size, const glm::vec2& pivotNorm,
                  const glm::vec2& turn, const glm::vec2& uvOffset, const glm::vec2& uvScale,
                  const glm::vec4& color, const BatchDrawKey& key);

    /**
     * @brief Emits a 3x3 nine-slice grid of quads sharing one BatchDrawKey.
     * @param border Slice insets as (left, right, top, bottom) in pixels.
     * @param texSize Texture dimensions; if either axis is <= 0 the slice UVs collapse to the outer rect.
     */
    void emitNineSlice(TransientBufferPool& buffers, DrawList& draw_list, const ClipState& clips,
                       const glm::vec3& position, const glm::vec2& size, const glm::vec2& pivotNorm,
                       const glm::vec2& turn, const glm::vec2& texSize, const glm::vec4& border,
                       const glm::vec2& uvOffset, const glm::vec2& uvScale,
                       const glm::vec4& color, const BatchDrawKey& key);

    /**
     * @brief Emits a centered angular wedge (Radial Filled): a triangle fan from
     *        the box center out to its perimeter, swept clockwise from @p startAngle
     *        over @p sweep radians.
     * @details The wedge boundary follows the rectangle exactly — box corners
     *          crossed by the sweep become fan vertices, so edges stay straight
     *          and corners sharp (≤5 triangles, no per-frame tessellation).
     *          One BatchVertex stream, same shader as emitQuad — a radial gauge
     *          batches with every other UI quad. Radial90/180/360 differ only in
     *          the caller's @p sweep (fillAmount times the mode arc); the geometry
     *          is identical.
     * @param startAngle Sweep start in radians, box-local (before @p turn rotation).
     * @param sweep Total swept angle in radians, [0, 2π].
     */
    void emitRadialFill(TransientBufferPool& buffers, DrawList& draw_list, const ClipState& clips,
                        const glm::vec3& center, const glm::vec2& size, const glm::vec2& turn,
                        f32 startAngle, f32 sweep,
                        const glm::vec2& uvOffset, const glm::vec2& uvScale,
                        const glm::vec4& color, const BatchDrawKey& key);

    u32 batch_shader_id_ = 0;
};

}  // namespace esengine
