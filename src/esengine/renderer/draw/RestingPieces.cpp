// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "./RestingPieces.hpp"

#include <algorithm>
#include <cstring>
#include <limits>
#include <utility>

namespace esengine {

namespace {
/// A leaf with fewer is joined to its sibling, where the two together leave room to grow.
constexpr u32 kSmall = RestingPieces::BLOCK / 4;
constexpr u32 kJoined = RestingPieces::BLOCK * 3 / 4;

struct Spread {
    u32 axis = 0;
    f32 low = 0.0f;
    f32 high = 0.0f;
};

/// The axis the centres reach furthest along.
Spread spreadOf(const RestingPiece* pieces, usize count) {
    glm::vec3 lo(std::numeric_limits<f32>::max()), hi(std::numeric_limits<f32>::lowest());
    for (usize i = 0; i < count; ++i) {
        lo = glm::min(lo, pieces[i].centre);
        hi = glm::max(hi, pieces[i].centre);
    }
    const glm::vec3 reach = hi - lo;
    const u32 axis = reach.x >= reach.y && reach.x >= reach.z ? 0u : reach.y >= reach.z ? 1u : 2u;
    return {axis, lo[axis], hi[axis]};
}

/// Ties go by entity, so the same pieces are always laid in the same order.
auto along(u32 axis) {
    return [axis](const RestingPiece& a, const RestingPiece& b) {
        return a.centre[axis] != b.centre[axis] ? a.centre[axis] < b.centre[axis] : a.entity.raw < b.entity.raw;
    };
}
}  // namespace

u32 RestingPieces::makeSet() {
    u32 index;
    if (!free_sets_.empty()) {
        index = free_sets_.back();
        free_sets_.pop_back();
    } else {
        index = static_cast<u32>(sets_.size());
        sets_.emplace_back();
    }
    sets_[index] = Set{.live = true};
    return index;
}

void RestingPieces::dropSet(u32 set) {
    if (set >= sets_.size() || !sets_[set].live) return;
    for (u32 i = 0; i < blocks_.size(); ++i) {
        if (blocks_[i].set != set) continue;
        for (const RestingPiece& piece : blocks_[i].pieces) places_[piece.entity.index()] = {};
        pieces_ -= static_cast<u32>(blocks_[i].pieces.size());
        freeBlock(i);
    }
    std::vector<u32> open;
    if (sets_[set].root != NONE) open.push_back(sets_[set].root);
    while (!open.empty()) {
        const u32 at = open.back();
        open.pop_back();
        if (nodes_[at].left != NONE) {
            open.push_back(nodes_[at].left);
            open.push_back(nodes_[at].right);
        }
        free_nodes_.push_back(at);
    }
    sets_[set] = {};
    free_sets_.push_back(set);
}

void RestingPieces::clear() {
    sets_.clear();
    free_sets_.clear();
    nodes_.clear();
    free_nodes_.clear();
    blocks_.clear();
    free_blocks_.clear();
    dirty_.clear();
    places_.clear();
    pieces_ = 0;
    live_blocks_ = 0;
}

u32 RestingPieces::makeNode(u32 parent) {
    u32 index;
    if (!free_nodes_.empty()) {
        index = free_nodes_.back();
        free_nodes_.pop_back();
    } else {
        index = static_cast<u32>(nodes_.size());
        nodes_.emplace_back();
    }
    nodes_[index] = Node{.parent = parent};
    return index;
}

u32 RestingPieces::makeBlock(u32 set, u32 node) {
    u32 index;
    if (!free_blocks_.empty()) {
        index = free_blocks_.back();
        free_blocks_.pop_back();
    } else {
        index = static_cast<u32>(blocks_.size());
        blocks_.emplace_back();
    }
    Block& block = blocks_[index];
    block.set = set;
    block.node = node;
    nodes_[node].block = index;
    ++live_blocks_;
    return index;
}

void RestingPieces::freeBlock(u32 index) {
    // A block made at this index later is another block, and starts with nothing of this one.
    blocks_[index] = {};
    free_blocks_.push_back(index);
    --live_blocks_;
}

void RestingPieces::markDirty(u32 block) {
    if (blocks_[block].dirty) return;
    blocks_[block].dirty = true;
    dirty_.push_back(block);
}

void RestingPieces::put(u32 block, RestingPiece&& piece) {
    const u32 index = piece.entity.index();
    if (index >= places_.size()) places_.resize(static_cast<usize>(index) + 1);
    places_[index] = {piece.entity, block, static_cast<u32>(blocks_[block].pieces.size())};
    blocks_[block].pieces.push_back(std::move(piece));
}

usize RestingPieces::placeIn(const Block& block, Entity entity) const {
    const usize at = places_[entity.index()].at;
    if (at < block.pieces.size() && block.pieces[at].entity == entity) return at;
    const auto found = std::find_if(block.pieces.begin(), block.pieces.end(), [&](const RestingPiece& p) { return p.entity == entity; });
    return static_cast<usize>(found - block.pieces.begin());
}

void RestingPieces::add(u32 set, const RestingPiece& piece) {
    remove(piece.entity);
    Set& owner = sets_[set];
    if (owner.root == NONE) owner.root = makeNode(NONE);
    u32 at = owner.root;
    while (nodes_[at].left != NONE) {
        const Node& node = nodes_[at];
        at = piece.centre[node.axis] < node.split ? node.left : node.right;
    }
    const u32 block = nodes_[at].block != NONE ? nodes_[at].block : makeBlock(set, at);
    put(block, RestingPiece(piece));
    markDirty(block);
    ++owner.pieces;
    ++pieces_;
    if (blocks_[block].pieces.size() > BLOCK) splitLeaf(at);
}

void RestingPieces::splitLeaf(u32 node) {
    const u32 block = nodes_[node].block;
    if (blocks_[block].pieces.size() <= BLOCK) return;
    auto& pieces = blocks_[block].pieces;
    const Spread spread = spreadOf(pieces.data(), pieces.size());
    if (!(spread.high > spread.low)) return;
    const auto middle = pieces.begin() + static_cast<std::ptrdiff_t>(pieces.size() / 2);
    std::nth_element(pieces.begin(), middle, pieces.end(), along(spread.axis));
    // Where half of them stand on the lowest line, the cut goes between that line and the rest.
    f32 split = middle->centre[spread.axis];
    if (!(split > spread.low)) {
        split = spread.high;
        for (const RestingPiece& piece : pieces) {
            const f32 at = piece.centre[spread.axis];
            if (at > spread.low) split = std::min(split, at);
        }
    }
    const auto upper = std::partition(pieces.begin(), pieces.end(),
                                      [&](const RestingPiece& piece) { return piece.centre[spread.axis] < split; });
    std::vector<RestingPiece> moved(std::make_move_iterator(upper), std::make_move_iterator(pieces.end()));
    pieces.erase(upper, pieces.end());

    const u32 left = makeNode(node);
    const u32 right = makeNode(node);
    nodes_[node].left = left;
    nodes_[node].right = right;
    nodes_[node].axis = spread.axis;
    nodes_[node].split = split;
    nodes_[node].block = NONE;
    nodes_[left].block = block;
    blocks_[block].node = left;
    markDirty(block);
    const u32 other = makeBlock(blocks_[block].set, right);
    for (RestingPiece& piece : moved) put(other, std::move(piece));
    markDirty(other);
    splitLeaf(left);
    splitLeaf(right);
}

void RestingPieces::dropLeaf(u32 node) {
    const u32 parent = nodes_[node].parent;
    if (parent == NONE) return;  // a set's only leaf stays, empty
    const u32 sibling = nodes_[parent].left == node ? nodes_[parent].right : nodes_[parent].left;
    const u32 above = nodes_[parent].parent;
    nodes_[parent] = nodes_[sibling];
    nodes_[parent].parent = above;
    if (nodes_[parent].block != NONE) blocks_[nodes_[parent].block].node = parent;
    if (nodes_[parent].left != NONE) {
        nodes_[nodes_[parent].left].parent = parent;
        nodes_[nodes_[parent].right].parent = parent;
    }
    free_nodes_.push_back(node);
    free_nodes_.push_back(sibling);
}

void RestingPieces::joinSmall(u32 block) {
    while (blocks_[block].pieces.size() < kSmall) {
        const u32 node = blocks_[block].node;
        const u32 parent = nodes_[node].parent;
        if (parent == NONE) return;
        const u32 sibling = nodes_[parent].left == node ? nodes_[parent].right : nodes_[parent].left;
        const u32 other = nodes_[sibling].block;
        if (other == NONE || blocks_[block].pieces.size() + blocks_[other].pieces.size() > kJoined) return;
        for (RestingPiece& piece : blocks_[other].pieces) put(block, std::move(piece));
        freeBlock(other);
        nodes_[sibling].block = NONE;
        dropLeaf(sibling);
    }
}

bool RestingPieces::remove(Entity entity) {
    const u32 index = blockOf(entity);
    if (index == NONE) return false;
    Block& block = blocks_[index];
    const usize at = placeIn(block, entity);
    if (at + 1 != block.pieces.size()) block.pieces[at] = std::move(block.pieces.back());
    block.pieces.pop_back();
    places_[entity.index()] = {};
    --sets_[block.set].pieces;
    --pieces_;
    if (block.pieces.empty()) {
        const u32 node = block.node;
        nodes_[node].block = NONE;
        freeBlock(index);
        dropLeaf(node);
    } else {
        markDirty(index);
    }
    return true;
}

const RestingPiece* RestingPieces::find(Entity entity) const {
    const u32 index = blockOf(entity);
    return index == NONE ? nullptr : &blocks_[index].pieces[placeIn(blocks_[index], entity)];
}

Entity RestingPieces::anyOf(u32 set) const {
    u32 at = sets_[set].root;
    if (at == NONE) return INVALID_ENTITY;
    while (nodes_[at].left != NONE) at = nodes_[at].left;
    return nodes_[at].block == NONE ? INVALID_ENTITY : blocks_[nodes_[at].block].pieces.front().entity;
}

void RestingPieces::order(std::vector<RestingPiece>& pieces, usize begin, usize end) {
    const usize count = end - begin;
    if (count <= RUN) {
        // By entity, a run being too short to sort any other way than one by one.
        for (usize i = begin + 1; i < end; ++i) {
            for (usize j = i; j > begin && pieces[j].entity.raw < pieces[j - 1].entity.raw; --j) std::swap(pieces[j], pieces[j - 1]);
        }
        return;
    }
    // Cut at a whole run, so only the last run of a block is short.
    const usize middle = begin + (count / 2 + RUN - 1) / RUN * RUN;
    const Spread spread = spreadOf(pieces.data() + begin, count);
    const auto at = [&](usize i) { return pieces.begin() + static_cast<std::ptrdiff_t>(i); };
    std::nth_element(at(begin), at(middle), at(end), along(spread.axis));
    order(pieces, begin, middle);
    order(pieces, middle, end);
}

void RestingPieces::measure(Block& block) {
    constexpr f32 kFar = std::numeric_limits<f32>::max();
    glm::vec3 blockLo(kFar), blockHi(-kFar);
    block.longest = 0.0f;
    block.entities.clear();
    block.runs.clear();
    for (usize first = 0; first < block.pieces.size(); first += RUN) {
        const usize end = std::min<usize>(first + RUN, block.pieces.size());
        glm::vec3 lo(kFar), hi(-kFar), middle(0.0f);
        Run run;
        for (usize i = first; i < end; ++i) {
            const RestingPiece& piece = block.pieces[i];
            lo = glm::min(lo, piece.centre - piece.half);
            hi = glm::max(hi, piece.centre + piece.half);
            middle += glm::vec3(piece.sphere);
            run.grow = std::max(run.grow, piece.grow);
            block.longest = std::max(block.longest, glm::length(piece.half));
            block.entities.push_back(piece.entity);
        }
        middle /= static_cast<f32>(end - first);
        f32 radius = 0.0f;
        for (usize i = first; i < end; ++i) {
            const glm::vec4& sphere = block.pieces[i].sphere;
            radius = std::max(radius, glm::length(glm::vec3(sphere) - middle) + sphere.w);
        }
        run.centre = (lo + hi) * 0.5f;
        run.half = (hi - lo) * 0.5f;
        run.sphere = glm::vec4(middle, radius);
        block.runs.push_back(run);
        blockLo = glm::min(blockLo, lo);
        blockHi = glm::max(blockHi, hi);
    }
    block.centre = (blockLo + blockHi) * 0.5f;
    block.half = (blockHi - blockLo) * 0.5f;
}

u32 RestingPieces::lay(ResidentRecords& records, u32 spare, std::vector<Entity>& refused) {
    u32 laid = 0;
    for (usize i = 0; i < dirty_.size(); ++i) {
        const u32 index = dirty_[i];
        // Freed since it was marked, or joined into one marked earlier.
        if (blocks_[index].set == NONE || !blocks_[index].dirty) continue;
        joinSmall(index);
        Block& block = blocks_[index];
        block.dirty = false;
        order(block.pieces, 0, block.pieces.size());
        measure(block);
        block.light.clear();
        block.light_from = 0;
        staged_.resize(block.pieces.size() * MESH_INSTANCE_STRIDE);
        for (usize p = 0; p < block.pieces.size(); ++p) {
            places_[block.pieces[p].entity.index()].at = static_cast<u32>(p);
            std::memcpy(staged_.data() + p * MESH_INSTANCE_STRIDE, block.pieces[p].record.data(), MESH_INSTANCE_STRIDE);
        }
        block.span = records.take(staged_.data(), static_cast<u32>(staged_.size()), spare);
        if (block.span) {
            ++laid;
            continue;
        }
        const std::vector<Entity> turnedAway = block.entities;
        for (const Entity entity : turnedAway) remove(entity);
        refused.insert(refused.end(), turnedAway.begin(), turnedAway.end());
    }
    dirty_.clear();
    return laid;
}

}  // namespace esengine
