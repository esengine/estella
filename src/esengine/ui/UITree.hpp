// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../ecs/Registry.hpp"
#include "../core/Hash.hpp"
#include "../ecs/components/Hierarchy.hpp"
#include "../ecs/components/UINode.hpp"
#include "../ecs/components/Canvas.hpp"
#include "../ecs/components/Transform.hpp"
#include "CanvasRoots.hpp"

#include <vector>
#include <algorithm>

namespace esengine::ecs {

/**
 * The DFS view of the UI hierarchy, rebuilt each pass.
 *
 * It carries no dirty state of its own. It used to — a per-node LAYOUT_DIRTY
 * with a HAS_DIRTY_CHILD walk up to the root — but nothing ever produced those
 * marks except the rebuild itself, which set every node dirty every frame, so
 * the gate reading them was always open. What is actually dirty is now Yoga's
 * own answer, tracked per style field on the retained nodes it already owns
 * (UILayoutSystem.cpp); a second set of marks beside it would only be a second
 * thing to keep true.
 */
struct UITree {
    struct Node {
        Entity entity;
        i32 parentIndex;  // Nearest UINode ancestor in nodes_, or -1 at a layout root.
        u32 depth;
        u32 subtree_size;
    };

    std::vector<Node> nodes_;
    // FNV-1a hash of the (entity, parent index) pairs in DFS order — a compact
    // fingerprint of the tree's shape. It changes on any spawn/despawn/reparent,
    // sibling reorder, or UINode/Canvas add-remove, which is how a pass knows to
    // rebuild the retained Yoga hierarchy rather than reuse it.
    u64 structure_sig_{0};

    bool builtFor(const Registry& registry) const { return entity_set_ == registry.entitySetId(); }

    void rebuild(Registry& reg) {
        entity_set_ = reg.entitySetId();
        nodes_.clear();
        structure_sig_ = hash::kFnv64Offset;
        for (Entity entity : canvasRoots(reg, true)) {
            buildDFS(reg, entity);
        }
    }

private:
    u64 entity_set_{0};
    struct Frame {
        const Children* children;
        i32 layoutParentIndex;
        u32 depth;
        i32 nodeIndex;
        usize nextChild;
    };
    std::vector<Frame> pending_;
    std::vector<u32> visit_stamps_;
    u32 visit_stamp_{0};

    void buildDFS(Registry& reg, Entity entity) {
        if (++visit_stamp_ == 0) {
            std::fill(visit_stamps_.begin(), visit_stamps_.end(), 0);
            ++visit_stamp_;
        }
        pending_.clear();
        const auto enter = [&](Entity current, i32 parentIndex, u32 currentDepth) {
            const auto index = current.index();
            if (index >= visit_stamps_.size()) visit_stamps_.resize(index + 1, 0);
            if (visit_stamps_[index] == visit_stamp_) return;
            visit_stamps_[index] = visit_stamp_;
            i32 nodeIndex = -1;
            if (reg.has<UINode>(current)) {
                nodeIndex = static_cast<i32>(nodes_.size());
                nodes_.push_back({current, parentIndex, currentDepth, 1});
                structure_sig_ = hash::fnv1aWord(hash::fnv1aWord(structure_sig_, current.id()), static_cast<u32>(parentIndex));
                parentIndex = nodeIndex;
                ++currentDepth;
            }
            // The registry is read-only during the walk, so the component stays
            // valid while this frame visits each of its children.
            pending_.push_back({reg.tryGet<Children>(current), parentIndex, currentDepth, nodeIndex, 0});
        };
        enter(entity, -1, 0);
        while (!pending_.empty()) {
            auto& frame = pending_.back();
            if (frame.children && frame.nextChild < frame.children->entities.size()) {
                Entity child = frame.children->entities[frame.nextChild++];
                if (reg.valid(child)) enter(child, frame.layoutParentIndex, frame.depth);
                continue;
            }
            if (frame.nodeIndex >= 0) {
                const auto index = static_cast<usize>(frame.nodeIndex);
                nodes_[index].subtree_size = static_cast<u32>(nodes_.size() - index);
            }
            pending_.pop_back();
        }
    }
};

}  // namespace esengine::ecs
