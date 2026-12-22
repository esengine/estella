// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RestingPieces.hpp
 * @brief   Pieces that stay where they are, their instance records laid in video memory in blocks of ones that stand together.
 *
 * @details A set of pieces drawn alike is a k-d tree whose leaves are blocks of up to BLOCK pieces. A frame that draws the set
 *          asks about its blocks and not about each piece, and names the block's records instead of writing them. Inside a block
 *          the records lie in runs of RUN that stand together, so a view that sees part of a block draws the runs in it.
 *
 *          A piece added or taken lays its own block again and no other: what a change costs is one block, whatever the set holds.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../rhi/ResidentRecords.hpp"
#include "../store/ProbeConstants.hpp"

#include <glm/glm.hpp>

#include <array>
#include <vector>

namespace esengine {

/** One piece at rest: its record, and what a view asks of where it stands. Places are from the render origin. */
struct RestingPiece {
    Entity entity = INVALID_ENTITY;
    /// Its world box.
    glm::vec3 centre{0.0f};
    glm::vec3 half{0.0f};
    /// The sphere its mesh turns in: centre and radius.
    glm::vec4 sphere{0.0f};
    /// The largest of its scales.
    f32 grow = 0.0f;
    std::array<u8, MESH_INSTANCE_STRIDE> record{};
};

class RestingPieces {
public:
    static constexpr u32 NONE = ~0u;
    static constexpr u32 BLOCK = 128;
    static constexpr u32 RUN = 16;

    /** Records one after another whose pieces stand together. */
    struct Run {
        glm::vec3 centre{0.0f};
        glm::vec3 half{0.0f};
        glm::vec4 sphere{0.0f};
        f32 grow = 0.0f;
    };

    struct Block {
        u32 set = NONE;
        glm::vec3 centre{0.0f};
        glm::vec3 half{0.0f};
        /// The longest half diagonal of any of its pieces.
        f32 longest = 0.0f;
        /// In the order of their records, once laid.
        std::vector<RestingPiece> pieces;
        std::vector<Entity> entities;
        std::vector<Run> runs;
        ResidentRecords::Lease span;
        /// The indirect light each piece stands in, kept by whoever draws the block while light_from says what it was read from.
        std::vector<ProbeConstants> light;
        u64 light_from = 0;
        bool lit = false;
        bool light_per_pixel = false;

    private:
        friend class RestingPieces;
        u32 node = NONE;
        bool dirty = false;
    };

    u32 makeSet();
    /** Forgets a set and every piece in it. */
    void dropSet(u32 set);
    u32 setSize(u32 set) const { return sets_[set].pieces; }
    void clear();

    /** Adds a piece no set holds yet. It is drawn from the next lay() on. */
    void add(u32 set, const RestingPiece& piece);
    /** Takes a piece out; false when it was in none. */
    bool remove(Entity entity);
    u32 blockOf(Entity entity) const {
        const u32 index = entity.index();
        return index < places_.size() && places_[index].entity == entity ? places_[index].block : NONE;
    }

    /**
     * @brief Lets @p write put every piece again, all of them moved by @p step (a new origin): write(set, piece). The entity stays.
     */
    template <typename Write>
    void replace(const glm::vec3& step, Write&& write) {
        for (Node& node : nodes_) node.split += step[static_cast<glm::length_t>(node.axis)];
        for (u32 i = 0; i < blocks_.size(); ++i) {
            if (blocks_[i].set == NONE) continue;
            for (RestingPiece& piece : blocks_[i].pieces) write(blocks_[i].set, piece);
            markDirty(i);
        }
    }

    /** The piece an entity is at rest as, or null. */
    const RestingPiece* find(Entity entity) const;

    /**
     * @brief Lays every block changed since the last call: its pieces in order, their boxes, and their records in @p records.
     * @param spare Records left free for others (ResidentRecords::take).
     * @param refused Told each piece of a block there was no room for; those are in no set any more.
     * @return How many blocks were laid.
     */
    u32 lay(ResidentRecords& records, u32 spare, std::vector<Entity>& refused);

    /** Walks the blocks: the first at or after @p at, which moves past it; null after the last. */
    Block* next(u32& at) {
        while (at < blocks_.size()) {
            Block& block = blocks_[at++];
            if (block.set != NONE) return &block;
        }
        return nullptr;
    }
    Block& block(u32 index) { return blocks_[index]; }
    /** A piece of @p set, or INVALID_ENTITY of an empty one. */
    Entity anyOf(u32 set) const;
    u32 pieceCount() const { return pieces_; }
    u32 blockCount() const { return live_blocks_; }

private:
    /// A leaf holds a block; any other node sends what is below `split` on `axis` left and the rest right.
    struct Node {
        u32 parent = NONE;
        u32 left = NONE;
        u32 right = NONE;
        u32 block = NONE;
        u32 axis = 0;
        f32 split = 0.0f;
    };
    struct Set {
        u32 root = NONE;
        u32 pieces = 0;
        bool live = false;
    };
    struct Place {
        Entity entity = INVALID_ENTITY;
        u32 block = NONE;
        /// Where in the block it was when that was last laid: looked at first, and searched for where it is not there any more.
        u32 at = 0;
    };

    u32 makeNode(u32 parent);
    u32 makeBlock(u32 set, u32 node);
    void freeBlock(u32 index);
    void markDirty(u32 block);
    void put(u32 block, RestingPiece&& piece);
    usize placeIn(const Block& block, Entity entity) const;
    /** Halves an overfull leaf until none is; one whose pieces all stand on one point stays as it is. */
    void splitLeaf(u32 node);
    /** Takes a leaf whose block is gone out of the tree: its sibling stands where their parent did. */
    void dropLeaf(u32 node);
    /** Joins a leaf a removal left nearly empty with its sibling. */
    void joinSmall(u32 block);
    static void order(std::vector<RestingPiece>& pieces, usize begin, usize end);
    static void measure(Block& block);

    std::vector<Set> sets_;
    std::vector<u32> free_sets_;
    std::vector<Node> nodes_;
    std::vector<u32> free_nodes_;
    std::vector<Block> blocks_;
    std::vector<u32> free_blocks_;
    std::vector<u32> dirty_;
    std::vector<Place> places_;  ///< by entity index
    std::vector<u8> staged_;
    u32 pieces_ = 0;
    u32 live_blocks_ = 0;
};

}  // namespace esengine
