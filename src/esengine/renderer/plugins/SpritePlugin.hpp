// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "BatchPlugin.hpp"
#include "../../resource/TextureMetadata.hpp"

#include <vector>

namespace esengine {

class SpritePlugin : public BatchPlugin {
public:
    // A Sprite parented into a UI tree is laid out and ordered by that tree
    // (UIRenderOrderSystem assigns it a layer), so it is screen content when the
    // tree is — and has to be drawn by the pass that owns those coordinates.
    bool drawsScreenUI() const override { return true; }
    void collect(RenderCollectContext& ctx) override;
    const char* collectScope() const override { return "render.collect.sprite"; }

private:
    void emitTiledQuads(
        TransientBufferPool& buffers, DrawList& draw_list, const ClipState& clips,
        const glm::vec3& position, const glm::vec2& size, const glm::vec2& pivot,
        const glm::vec4& color,
        const glm::vec2& uvOffset, const glm::vec2& uvScale,
        const glm::vec2& tileSize, const glm::vec2& tileSpacing,
        const BatchDrawKey& key
    );

    std::vector<BatchVertex> tile_scratch_;

    /// The most vertices a kept draw holds: a quad's four, or a picture's outline (emitOutline draws up to sixteen).
    static constexpr u32 kKeptVertices = 16;

    /**
     * @brief What a sprite drew last, kept between walks while nothing it was derived from has changed.
     * @details Its vertices as the walk wrote them (placed, coloured, with their light lane) and its draw key as the material
     *          left it. A walk that finds it still holding replays them: the view's own answers (culling, stage, layer, sort
     *          depth) are still asked each walk, and the lane is worked out again when the lights move.
     */
    struct SpriteProxy {
        Entity entity = INVALID_ENTITY;
        /// The registry tick at which it was derived or last checked against its inputs.
        u32 readAt = 0;
        u32 epoch = 0;
        bool kept = false;
        /// Drawn as its picture's outline (a fan) rather than a quad.
        bool fan = false;
        /// Its vertices carry the light lane, worked out for the lights `lights` names.
        bool lit = false;
        /// The built-in program it draws with when no material names one: 0 the plain batch, 1 lit, 2 alpha clip.
        u8 variant = 0;
        u8 count = 0;
        u64 lights = 0;
        /// The light slots its lane spared, counted again each walk it is replayed.
        u32 spared = 0;
        u32 textureId = 0;
        const void* outline = nullptr;
        glm::vec3 position{0.0f};
        glm::vec3 boxCentre{0.0f};
        glm::vec3 boxHalf{0.0f};
        BatchDrawKey key{};
        BatchVertex verts[kKeptVertices];
    };
    /// Indexed by entity index: where in proxies_ that entity's proxy is, or ~0u.
    std::vector<u32> proxy_slot_;
    std::vector<SpriteProxy> proxies_;
    /// Moves when something every proxy was derived from changes: the render origin, the materials, or the registry.
    u32 proxy_epoch_ = 1;
    u64 proxy_registry_ = 0;
    u64 proxy_materials_ = 0;
    glm::dvec3 proxy_origin_{0.0};
    /// Sprites per chunk: what a chunk's draws are kept and replayed for, together.
    static constexpr u32 kChunkSprites = 256;

    /**
     * @brief A stretch of the sprites in the order they are walked, and what the walk drew for them, kept while none of them
     *        changed: its vertices, indices and draws as they were pushed, replayed by copying them in.
     * @details Drawn whole and culled whole: its draws are worked out without the view's frustum, so the camera can move
     *          over them, and a chunk the view does not reach is left out. One that held something a draw cannot be kept
     *          for (a clip, a tree-ordered layer, a sprite placed by the camera) is walked each frame instead.
     */
    struct SpriteChunk {
        u32 first = 0;
        u32 count = 0;
        bool dirty = true;
        bool cacheable = false;
        bool clipped = false;
        bool clippedInView = false;
        /// Laid down again under the change audit though it held: what it draws now is compared with what it kept.
        bool audit = false;
        /// Kept under the change audit, when its sprites are each derived afresh (no runs): what an audit compares with.
        bool underAudit = false;
        /// Where its vertices and indices stood in the frame's streams when they were kept.
        u32 vertexAt = 0;
        u32 indexAt = 0;
        std::vector<u8> vertices;
        std::vector<u32> indices;
        std::vector<DrawCommand> draws;
        /// The members of its draws that stand for several sprites (DrawList::pushRun), each draw's at its members_at.
        std::vector<Entity> members;
        /// The pictures its sprites read and what each resolved to, asked again before a replay.
        struct Picture {
            resource::TextureHandle handle;
            u32 id = 0;
            const void* outline = nullptr;
        };
        std::vector<Picture> pictures;
        glm::vec3 lo{0.0f};
        glm::vec3 hi{0.0f};
        /// How many of its sprites drew, counted as culled when the chunk is left out, and the light slots their lanes spared.
        u32 drawn = 0;
        u32 spared = 0;
    };
    std::vector<SpriteChunk> chunks_;
    /// The sprites in the order the walk meets them (the Sprite pool's), as when the chunks were laid out.
    std::vector<Entity> chunk_order_;
    /// Indexed by entity index: which chunk the entity is in, or ~0u.
    std::vector<u32> chunk_of_;
    /// What every chunk was drawn under: a different answer lays them all out again.
    u64 chunk_signature_ = 0;
    u32 chunk_read_ = 0;
    u32 chunks_replayed_ = 0;
    u32 chunks_built_ = 0;
    u32 chunks_stale_total_ = 0;
    bool warned_chunk_stale_ = false;
    /// Which built-in programs (bit 1 lit, 2 alpha clip) a walk has drawn with: their ids are part of what the chunks were drawn under.
    u8 variantsUsedBefore_ = 0;

    /// A run of kept sprites that the merge would join, gathered to be pushed as one command (see collect).
    std::vector<BatchVertex> run_verts_;
    std::vector<u32> run_indices_;
    std::vector<Entity> run_members_;
    u32 proxies_kept_ = 0;
    u32 runs_pushed_ = 0;
    u32 proxies_built_ = 0;
    u32 proxies_stale_total_ = 0;
    bool warned_stale_ = false;
};

}  // namespace esengine
