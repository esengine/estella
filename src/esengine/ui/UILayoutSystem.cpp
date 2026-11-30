// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "../ecs/TransformSystem.hpp"
#include "./UILayoutSystem.hpp"
#include "./UISystem.hpp"

#include "../ecs/components/Transform.hpp"
#include "../ecs/components/Canvas.hpp"
#include "../ecs/components/FlexContainer.hpp"
#include "../ecs/components/Hierarchy.hpp"
#include "../ecs/components/UINode.hpp"   // UINode + AlignSelf

#include <yoga/Yoga.h>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#include <algorithm>

namespace esengine::ecs {

// Reused across frames so the per-frame inherited walk allocates nothing.
static std::vector<f32> inherited_alpha_stack_;
static std::vector<u8> inherited_block_stack_;

// A leaf that sizes to its content is measured by what the SDK reported for it, which its YGNode's context points at.
static YGSize measureContent(YGNodeConstRef node, float width, YGMeasureMode widthMode, float height, YGMeasureMode heightMode) {
    const auto* content = static_cast<const UIContentSize*>(YGNodeGetContext(node));
    const auto fit = [](f32 wanted, float available, YGMeasureMode mode) {
        if (mode == YGMeasureModeExactly) return available;
        if (mode == YGMeasureModeAtMost) return std::min(wanted, available);
        return wanted;
    };
    return { fit(content ? content->width : 0.0f, width, widthMode), fit(content ? content->height : 0.0f, height, heightMode) };
}

// Retained Yoga node cache: one YGNode per UI entity, kept alive across frames.
// A stable UI tree reuses its allocations instead of YGNodeNew/FreeRecursive
// every solve. Styles are updated on dirty passes, and child lists are rebuilt
// only when the layout topology changes.
struct LayoutCache {
    std::unordered_map<Entity, YGNodeRef> nodes;
    // The same DFS order as UITree. Rebuild this lookup only with the Yoga hierarchy.
    std::vector<YGNodeRef> orderedNodes;
    std::vector<u8> resized;
    // Per ordered node, which insets and size limits its retained style may hold (applyUINodeStyle).
    std::vector<u8> constrained;
    // The content size each measured leaf's YGNode was last solved with; its context points at the entry (a node's address in
    // an unordered_map stays put while other entries come and go).
    std::unordered_map<Entity, UIContentSize> measured;
    std::vector<std::pair<Entity, u8>> positionOverrides;

    ~LayoutCache() {
        for (auto& [entity, node] : nodes) YGNodeFree(node);
    }

    YGNodeRef getOrCreate(Entity entity) {
        auto it = nodes.find(entity);
        if (it != nodes.end()) return it->second;
        YGNodeRef node = YGNodeNew();
        nodes.emplace(entity, node);
        return node;
    }

    void rebuildOrder(const UITree& tree) {
        // Release every old parent before any subtree binds its new children.
        for (const auto& [entity, node] : nodes) YGNodeRemoveAllChildren(node);
        orderedNodes.clear();
        orderedNodes.reserve(tree.nodes_.size());
        for (const auto& node : tree.nodes_) orderedNodes.push_back(getOrCreate(node.entity));
        resized.resize(orderedNodes.size());
        constrained.assign(orderedNodes.size(), 0xFF);   // a reused node may hold any of them
    }

    // Free the YGNodes of entities no longer in the tree. YGNodeFree disconnects
    // each from its owner/children, so order is irrelevant (live nodes hold only
    // live children after the pass, so none point at a reaped node).
    void reap(const std::unordered_set<Entity>& live) {
        for (auto it = nodes.begin(); it != nodes.end();) {
            if (live.find(it->first) == live.end()) {
                YGNodeFree(it->second);
                measured.erase(it->first);
                it = nodes.erase(it);
            } else {
                ++it;
            }
        }
    }

    /** Stop measuring @p entity's node: before it gains children (Yoga refuses a measured node any), or when its content went. */
    void unmeasure(Entity entity, YGNodeRef node) {
        auto it = measured.find(entity);
        if (it == measured.end()) return;
        YGNodeMarkDirty(node);  // while it still has a measure function: Yoga dirties only those by hand
        YGNodeSetMeasureFunc(node, nullptr);
        YGNodeSetContext(node, nullptr);
        measured.erase(it);
    }

    /** Measure the leaf @p node by @p content, dirtying it only when the size it was solved with changed. */
    void measure(Entity entity, YGNodeRef node, const UIContentSize& content) {
        auto it = measured.find(entity);
        if (it == measured.end()) {
            it = measured.emplace(entity, content).first;
            YGNodeSetContext(node, &it->second);
            YGNodeSetMeasureFunc(node, measureContent);
            YGNodeMarkDirty(node);
        } else if (it->second.width != content.width || it->second.height != content.height) {
            it->second = content;
            YGNodeMarkDirty(node);
        }
    }
};

namespace {

// =============================================================================
// Flex enum → Yoga mappers (shared by the UINode container + item styling)
// =============================================================================

YGFlexDirection toYGFlexDirection(FlexDirection dir) {
    switch (dir) {
        case FlexDirection::Row:            return YGFlexDirectionRow;
        case FlexDirection::Column:         return YGFlexDirectionColumn;
        case FlexDirection::RowReverse:     return YGFlexDirectionRowReverse;
        case FlexDirection::ColumnReverse:  return YGFlexDirectionColumnReverse;
    }
    return YGFlexDirectionRow;
}

YGWrap toYGWrap(FlexWrap wrap) {
    switch (wrap) {
        case FlexWrap::NoWrap: return YGWrapNoWrap;
        case FlexWrap::Wrap:   return YGWrapWrap;
    }
    return YGWrapNoWrap;
}

YGJustify toYGJustify(JustifyContent jc) {
    switch (jc) {
        case JustifyContent::Start:        return YGJustifyFlexStart;
        case JustifyContent::Center:       return YGJustifyCenter;
        case JustifyContent::End:          return YGJustifyFlexEnd;
        case JustifyContent::SpaceBetween: return YGJustifySpaceBetween;
        case JustifyContent::SpaceAround:  return YGJustifySpaceAround;
        case JustifyContent::SpaceEvenly:  return YGJustifySpaceEvenly;
    }
    return YGJustifyFlexStart;
}

YGAlign toYGAlign(AlignItems ai) {
    switch (ai) {
        case AlignItems::Start:   return YGAlignFlexStart;
        case AlignItems::Center:  return YGAlignCenter;
        case AlignItems::End:     return YGAlignFlexEnd;
        case AlignItems::Stretch: return YGAlignStretch;
    }
    return YGAlignStretch;
}

YGAlign toYGAlignContent(AlignContent ac) {
    switch (ac) {
        case AlignContent::Start:        return YGAlignFlexStart;
        case AlignContent::Center:       return YGAlignCenter;
        case AlignContent::End:          return YGAlignFlexEnd;
        case AlignContent::Stretch:      return YGAlignStretch;
        case AlignContent::SpaceBetween: return YGAlignSpaceBetween;
        case AlignContent::SpaceAround:  return YGAlignSpaceAround;
    }
    return YGAlignFlexStart;
}

YGAlign toYGAlignSelf(AlignSelf as) {
    switch (as) {
        case AlignSelf::Auto:    return YGAlignAuto;
        case AlignSelf::Start:   return YGAlignFlexStart;
        case AlignSelf::Center:  return YGAlignCenter;
        case AlignSelf::End:     return YGAlignFlexEnd;
        case AlignSelf::Stretch: return YGAlignStretch;
    }
    return YGAlignAuto;
}

// =============================================================================
// UINode (CSS box) → single-pass Yoga (the single layout model)
// =============================================================================
//
// A UINode subtree is laid out by ONE Yoga solve: each entity becomes a YGNode,
// the hierarchy is mirrored, the root is sized to its available box, and one
// YGNodeCalculateLayout resolves the whole subtree. Output is written as the
// engine's center-based, y-up local Transform (implicit pivot 0.5, matching
// UIElementPlugin) plus UINode.computed_size_ (read by the renderer/hit-test).

// Dimension.unit codes — mirror the TS DimensionUnit enum.
constexpr u8 DIM_PX = 0, DIM_PERCENT = 1, DIM_AUTO = 2;

void applyWidth(YGNodeRef n, const Dimension& d) {
    if (d.unit == DIM_PERCENT) YGNodeStyleSetWidthPercent(n, d.value);
    else if (d.unit == DIM_AUTO) YGNodeStyleSetWidthAuto(n);
    else YGNodeStyleSetWidth(n, d.value);
}
void applyHeight(YGNodeRef n, const Dimension& d) {
    if (d.unit == DIM_PERCENT) YGNodeStyleSetHeightPercent(n, d.value);
    else if (d.unit == DIM_AUTO) YGNodeStyleSetHeightAuto(n);
    else YGNodeStyleSetHeight(n, d.value);
}
// Auto restores the fresh node's unset style, including on a retained node.
template<auto SetPoints, auto SetPercent>
void applySizeLimit(YGNodeRef n, const Dimension& d) {
    if (d.unit == DIM_PERCENT) SetPercent(n, d.value);
    else SetPoints(n, d.unit == DIM_PX ? d.value : YGUndefined);
}
void applyFlexBasis(YGNodeRef n, const Dimension& d) {
    if (d.unit == DIM_PERCENT) YGNodeStyleSetFlexBasisPercent(n, d.value);
    else if (d.unit == DIM_AUTO) YGNodeStyleSetFlexBasisAuto(n);
    else YGNodeStyleSetFlexBasis(n, d.value);
}
void applyMargin(YGNodeRef n, YGEdge edge, const Dimension& d) {
    if (d.unit == DIM_PERCENT) YGNodeStyleSetMarginPercent(n, edge, d.value);
    else if (d.unit == DIM_AUTO) YGNodeStyleSetMarginAuto(n, edge);
    else YGNodeStyleSetMargin(n, edge, d.value);
}
void applyInset(YGNodeRef n, YGEdge edge, const Dimension& d) {
    // Auto restores the unset edge so size and flow decide its position.
    if (d.unit == DIM_PERCENT) YGNodeStyleSetPositionPercent(n, edge, d.value);
    else YGNodeStyleSetPosition(n, edge, d.unit == DIM_PX ? d.value : YGUndefined);
}

// An auto inset or size limit is Yoga's unset style, so it only has to be written over one that was set: most nodes
// set none, and writing all eight on every node cost a fifth of a one-field relayout. `held` has a bit for each of
// the eight that may be set.
template<typename Apply>
void applyConstraint(u8& held, u8 bit, const Dimension& d, Apply apply) {
    const bool set = d.unit == DIM_PX || d.unit == DIM_PERCENT;
    if (set || (held & bit)) apply();
    held = static_cast<u8>(set ? held | bit : held & ~bit);
}

void applyUINodeStyle(Registry& registry, Entity entity, YGNodeRef yg, const glm::vec2* rootSize, u8& held) {
    auto& n = registry.get<UINode>(entity);
    YGNodeStyleSetDisplay(yg, n.display == UIDisplay::None
        ? YGDisplayNone : YGDisplayFlex);
    YGNodeStyleSetPositionType(yg, n.position == UIPositionType::Absolute
        ? YGPositionTypeAbsolute : YGPositionTypeRelative);
    applyConstraint(held, 1, n.insetLeft, [&] { applyInset(yg, YGEdgeLeft, n.insetLeft); });
    applyConstraint(held, 2, n.insetTop, [&] { applyInset(yg, YGEdgeTop, n.insetTop); });
    applyConstraint(held, 4, n.insetRight, [&] { applyInset(yg, YGEdgeRight, n.insetRight); });
    applyConstraint(held, 8, n.insetBottom, [&] { applyInset(yg, YGEdgeBottom, n.insetBottom); });
    // Resolve the root's automatic axes before writing Yoga styles. Switching
    // them to Auto and then back to the same size dirties its cached layout.
    applyWidth(yg, rootSize && n.width.unit == DIM_AUTO ? Dimension{rootSize->x, DIM_PX} : n.width);
    applyHeight(yg, rootSize && n.height.unit == DIM_AUTO ? Dimension{rootSize->y, DIM_PX} : n.height);
    applyConstraint(held, 16, n.minWidth, [&] { applySizeLimit<YGNodeStyleSetMinWidth, YGNodeStyleSetMinWidthPercent>(yg, n.minWidth); });
    applyConstraint(held, 32, n.minHeight, [&] { applySizeLimit<YGNodeStyleSetMinHeight, YGNodeStyleSetMinHeightPercent>(yg, n.minHeight); });
    applyConstraint(held, 64, n.maxWidth, [&] { applySizeLimit<YGNodeStyleSetMaxWidth, YGNodeStyleSetMaxWidthPercent>(yg, n.maxWidth); });
    applyConstraint(held, 128, n.maxHeight, [&] { applySizeLimit<YGNodeStyleSetMaxHeight, YGNodeStyleSetMaxHeightPercent>(yg, n.maxHeight); });
    YGNodeStyleSetFlexGrow(yg, n.flexGrow);
    YGNodeStyleSetFlexShrink(yg, n.flexShrink);
    applyFlexBasis(yg, n.flexBasis);
    YGNodeStyleSetAlignSelf(yg, toYGAlignSelf(n.alignSelf));
    applyMargin(yg, YGEdgeLeft, n.marginLeft);
    applyMargin(yg, YGEdgeTop, n.marginTop);
    applyMargin(yg, YGEdgeRight, n.marginRight);
    applyMargin(yg, YGEdgeBottom, n.marginBottom);

    // Container properties still come from FlexContainer (folded into UILayout in F4).
    //
    // The absent case is written out rather than skipped: this runs against a
    // node that KEEPS its style between frames, so "no FlexContainer" has to
    // actively say Yoga's defaults. Leaving them alone would let a removed
    // FlexContainer's padding and justify go on laying the node out forever —
    // the one thing a total style application must not do.
    if (auto* fc = registry.tryGet<FlexContainer>(entity)) {
        YGNodeStyleSetFlexDirection(yg, toYGFlexDirection(fc->direction));
        YGNodeStyleSetFlexWrap(yg, toYGWrap(fc->wrap));
        YGNodeStyleSetJustifyContent(yg, toYGJustify(fc->justifyContent));
        YGNodeStyleSetAlignItems(yg, toYGAlign(fc->alignItems));
        YGNodeStyleSetAlignContent(yg, toYGAlignContent(fc->alignContent));
        YGNodeStyleSetGap(yg, YGGutterColumn, fc->gap.x);
        YGNodeStyleSetGap(yg, YGGutterRow, fc->gap.y);
        YGNodeStyleSetPadding(yg, YGEdgeLeft, fc->padding.left);
        YGNodeStyleSetPadding(yg, YGEdgeTop, fc->padding.top);
        YGNodeStyleSetPadding(yg, YGEdgeRight, fc->padding.right);
        YGNodeStyleSetPadding(yg, YGEdgeBottom, fc->padding.bottom);
    } else {
        YGNodeStyleSetFlexDirection(yg, YGFlexDirectionColumn);
        YGNodeStyleSetFlexWrap(yg, YGWrapNoWrap);
        YGNodeStyleSetJustifyContent(yg, YGJustifyFlexStart);
        YGNodeStyleSetAlignItems(yg, YGAlignStretch);
        YGNodeStyleSetAlignContent(yg, YGAlignFlexStart);
        YGNodeStyleSetGap(yg, YGGutterColumn, 0.0f);
        YGNodeStyleSetGap(yg, YGGutterRow, 0.0f);
        YGNodeStyleSetPadding(yg, YGEdgeLeft, 0.0f);
        YGNodeStyleSetPadding(yg, YGEdgeTop, 0.0f);
        YGNodeStyleSetPadding(yg, YGEdgeRight, 0.0f);
        YGNodeStyleSetPadding(yg, YGEdgeBottom, 0.0f);
    }
}

// Lay out the UINode subtree rooted at tree index `begin` in one Yoga solve.
// `availW/H` + `parentPivot*` describe the available box the root sits in.
void layoutUINodeSubtree(
    Registry& registry, UITree& tree, LayoutCache& cache, usize begin,
    f32 availW, f32 availH, f32 parentPivotX, f32 parentPivotY,
    bool structureChanged, bool forceWriteback,
    const std::unordered_map<Entity, UIContentSize>& contents
) {
    const auto& nodes = tree.nodes_;
    const usize end = begin + nodes[begin].subtree_size;

    const auto& yg = cache.orderedNodes;
    const glm::vec2 available{availW, availH};
    // The retained YGNode KEEPS its style between frames, and re-applying it is
    // how Yoga is told what moved: every YGNodeStyleSet* is `if (old != new)
    // { set; markDirtyAndPropagate(); }`, so a field that did not change costs
    // one comparison and dirties nothing. Resetting first (as this used to) made
    // every field look changed, which dirtied every node and threw away the
    // incremental solve the retained nodes exist for.
    for (usize k = begin; k < end; ++k) {
        applyUINodeStyle(registry, nodes[k].entity, yg[k], k == begin ? &available : nullptr, cache.constrained[k]);
    }

    // Parenting is rebuilt only when the tree's shape actually changed. Yoga's
    // own child list is the retained hierarchy the rest of the time — and
    // re-inserting an unchanged child would dirty it for nothing.
    if (structureChanged) {
        for (usize k = begin; k < end; ++k) {
            YGNodeRef node = yg[k];
            if (nodes[k].subtree_size > 1) cache.unmeasure(nodes[k].entity, node);
            if (k == begin) continue;
            const auto parent = static_cast<usize>(nodes[k].parentIndex);
            YGNodeRef parentYG = yg[parent];
            YGNodeInsertChild(parentYG, node, YGNodeGetChildCount(parentYG));
        }
    }

    // A leaf with content takes that content's size on an axis it leaves auto (see UISystem::setContentSize). After the
    // parenting above, so a node that just lost its children can be measured and one that gained them no longer is.
    if (!contents.empty() || !cache.measured.empty()) {
        for (usize k = begin; k < end; ++k) {
            const Entity e = nodes[k].entity;
            const auto found = nodes[k].subtree_size == 1 ? contents.find(e) : contents.end();
            if (found != contents.end()) cache.measure(e, yg[k], found->second);
            else cache.unmeasure(e, yg[k]);
        }
    }

    YGNodeCalculateLayout(yg[begin], availW, availH, YGDirectionLTR);

    // Which nodes' own box changed, by DFS slot. A node whose PARENT resized
    // has to be written even when Yoga left its own box alone: the local
    // position below is expressed against the parent's computed size, so the
    // same Yoga offset inside a resized parent is a different world position.
    // DFS order guarantees a parent's entry is filled before its children read it.
    auto& resized = cache.resized;

    for (usize k = begin; k < end; ++k) {
        YGNodeRef node = yg[k];
        Entity e = nodes[k].entity;

        const auto parent = static_cast<usize>(nodes[k].parentIndex);
        const bool parentResized = k != begin && resized[parent] != 0;
        // Yoga tells us what it recomputed; everything else still holds the
        // output of the last solve, which is still correct.
        if (!forceWriteback && !YGNodeGetHasNewLayout(node) && !parentResized) {
            resized[k] = 0;
            continue;
        }
        YGNodeSetHasNewLayout(node, false);

        auto& un = registry.get<UINode>(e);
        f32 fw = YGNodeLayoutGetWidth(node);
        f32 fh = YGNodeLayoutGetHeight(node);
        resized[k] =
            (un.computed_size_.x != fw || un.computed_size_.y != fh) ? 1 : 0;
        un.computed_size_.x = fw;
        un.computed_size_.y = fh;

        // Position frame = the parent box (root's available box, else the parent
        // UINode whose computed_size_ is already set — DFS order guarantees it).
        f32 pw, ph, ppx, ppy;
        if (k == begin) {
            pw = availW; ph = availH; ppx = parentPivotX; ppy = parentPivotY;
        } else {
            auto& pn = registry.get<UINode>(nodes[parent].entity);
            pw = pn.computed_size_.x; ph = pn.computed_size_.y; ppx = 0.5f; ppy = 0.5f;
        }
        f32 yl = YGNodeLayoutGetLeft(node);
        f32 yt = YGNodeLayoutGetTop(node);

        // An absolute child centres an axis when both its insets AND both its
        // margins on that axis are `auto`. A pivot-less CSS box can't otherwise
        // centre an out-of-flow node: Yoga's abspos centring keys off the
        // parent's justifyContent, so it can't differ per sibling under one
        // Canvas. Overriding the Yoga offset makes centring a self-contained
        // per-node anchor, independent of the parent and of which axis is main.
        if (k != begin && un.position == UIPositionType::Absolute) {
            auto axisCentred = [](const Dimension& a, const Dimension& b,
                                  const Dimension& m0, const Dimension& m1) {
                return a.unit == DIM_AUTO && b.unit == DIM_AUTO &&
                       m0.unit == DIM_AUTO && m1.unit == DIM_AUTO;
            };
            if (axisCentred(un.insetLeft, un.insetRight, un.marginLeft, un.marginRight))
                yl = 0.5f * (pw - fw);
            if (axisCentred(un.insetTop, un.insetBottom, un.marginTop, un.marginBottom))
                yt = 0.5f * (ph - fh);
        }

        // Center-based, y-up local position (implicit pivot 0.5).
        f32 localX = -ppx * pw + yl + 0.5f * fw;
        f32 localY = (1.0f - ppy) * ph - yt - 0.5f * fh;

        if (auto* t = registry.tryGet<Transform>(e)) {
            // Leave tween-driven position axes alone (see TweenSystem anim_override_). Stamped where it moved: composition
            // recomposes the written entities, and a layout pass that places every node where it already was moves none.
            const glm::vec3 before = t->position;
            if (!(un.anim_override_ & UINode::ANIM_POS_X)) t->position.x = localX;
            if (!(un.anim_override_ & UINode::ANIM_POS_Y)) t->position.y = localY;
            if (t->position != before) registry.markChanged<Transform>(e);
        }
    }

    // Retained nodes are not freed here — layoutUpdate reaps entities that left
    // the tree and the LayoutCache frees the rest on teardown.
}

// Resolve display:none hierarchically over the DFS-ordered tree: a node with
// display None hides its whole subtree. Rendering, text and hit-testing read
// the resulting UINode.hidden_in_tree_ bit so they never need tree knowledge.
void propagateHiddenInTree(Registry& registry, UITree& tree) {
    auto& nodes = tree.nodes_;
    for (i32 i = 0; i < static_cast<i32>(nodes.size()); ) {
        auto* n = registry.tryGet<UINode>(nodes[i].entity);
        if (n && n->display == UIDisplay::None) {
            i32 end = i + nodes[i].subtree_size;
            for (i32 k = i; k < end; ++k) {
                if (auto* c = registry.tryGet<UINode>(nodes[k].entity)) c->hidden_in_tree_ = true;
            }
            i = end;
        } else {
            if (n) n->hidden_in_tree_ = false;
            ++i;
        }
    }
}

// Resolve opacity and pointer-events hierarchically over the same DFS-ordered
// tree: opacity multiplies down (CSS `opacity`), pointer-events latches off
// (CSS `pointer-events: none` on an ancestor is not overridable by a child).
// Rendering and hit-testing read the resulting UINode bits, so neither needs
// tree knowledge — the contract propagateHiddenInTree already established.
//
// `depth` is monotonic in DFS order, so one running stack indexed by depth
// carries each node's inherited value to its children without a second walk.
void propagateInheritedUIState(Registry& registry, UITree& tree) {
    auto& nodes = tree.nodes_;
    if (nodes.empty()) return;

    inherited_alpha_stack_.assign(nodes.size() + 1, 1.0f);
    inherited_block_stack_.assign(nodes.size() + 1, static_cast<u8>(0));

    for (usize i = 0; i < nodes.size(); ++i) {
        const u32 depth = nodes[i].depth;
        const f32 parentAlpha = depth == 0 ? 1.0f : inherited_alpha_stack_[depth - 1];
        const bool parentBlocked = depth == 0 ? false : inherited_block_stack_[depth - 1] != 0;

        auto* n = registry.tryGet<UINode>(nodes[i].entity);
        if (!n) {
            inherited_alpha_stack_[depth] = parentAlpha;
            inherited_block_stack_[depth] = static_cast<u8>(parentBlocked);
            continue;
        }
        const f32 alpha = parentAlpha * std::clamp(n->opacity, 0.0f, 1.0f);
        const bool blocked = n->pointerEvents == UIPointerEvents::None
            || (parentBlocked && n->pointerEvents != UIPointerEvents::Receive);
        n->alpha_in_tree_ = alpha;
        n->pointer_blocked_in_tree_ = blocked;
        inherited_alpha_stack_[depth] = alpha;
        inherited_block_stack_[depth] = static_cast<u8>(blocked);
    }
}

struct LayoutAnimationState {
    bool active = false;
    bool positionReleased = false;
};

// TweenSystem writes Transform fields outside the SDK's layout change signal.
// Compare the position axes with the last layout even if another tween remains active.
LayoutAnimationState refreshLayoutAnimation(Registry& registry, LayoutCache& cache) {
    LayoutAnimationState state;
    for (const auto& [entity, axes] : cache.positionOverrides) {
        const auto* n = registry.tryGet<UINode>(entity);
        if (n && (n->anim_override_ & axes) != axes) state.positionReleased = true;
    }
    cache.positionOverrides.clear();
    registry.eachLive<UINode>([&](Entity entity, UINode& n) {
        if (n.anim_override_ == 0) return;
        state.active = true;
        const u8 axes = n.anim_override_ & (UINode::ANIM_POS_X | UINode::ANIM_POS_Y);
        if (axes) cache.positionOverrides.emplace_back(entity, axes);
    });
    return state;
}

/** @brief Whether a subtree root IS the screen: no Transform parent, so the layout
 *         box places it. A parented root rides its parent and the box only sizes it. */
bool isScreenRoot(Registry& registry, Entity e) {
    auto* p = registry.tryGet<Parent>(e);
    return !p || p->entity == INVALID_ENTITY || !registry.valid(p->entity);
}

/** @brief Place every screen root at the box's world center — authoritative for those
 *         roots' position, and idempotent, so a move-only pass may call it alone. */
void placeScreenRoots(Registry& registry, UITree& tree, LayoutCache& cache,
                      const LayoutRect& box) {
    const f32 availW = box.width();
    const f32 availH = box.height();
    const f32 cx = box.centerX();
    const f32 cy = box.centerY();
    for (i32 i = 0; i < static_cast<i32>(tree.nodes_.size()); ) {
        auto& node = tree.nodes_[i];
        if (node.parentIndex < 0 && isScreenRoot(registry, node.entity)) {
            auto it = cache.nodes.find(node.entity);
            auto* t = registry.tryGet<Transform>(node.entity);
            auto* un = registry.tryGet<UINode>(node.entity);
            if (it != cache.nodes.end() && t && un) {
                const f32 fw = YGNodeLayoutGetWidth(it->second);
                const f32 fh = YGNodeLayoutGetHeight(it->second);
                const f32 localX = -0.5f * availW + YGNodeLayoutGetLeft(it->second) + 0.5f * fw;
                const f32 localY = 0.5f * availH - YGNodeLayoutGetTop(it->second) - 0.5f * fh;
                const glm::vec3 before = t->position;
                if (!(un->anim_override_ & UINode::ANIM_POS_X)) t->position.x = cx + localX;
                if (!(un->anim_override_ & UINode::ANIM_POS_Y)) t->position.y = cy + localY;
                if (t->position != before) registry.markChanged<Transform>(node.entity);
            }
        }
        i += node.subtree_size;
    }
}

/** @brief Record each entity and its screen root along the transform hierarchy. */
void addScreenSubtree(Registry& registry, Entity entity, std::vector<u32>& members,
                      std::vector<u32>& rootByIndex, std::vector<Entity>& pending) {
    pending.push_back(entity);
    while (!pending.empty()) {
        const Entity current = pending.back();
        pending.pop_back();
        if (!registry.valid(current)) continue;
        const u32 index = current.index();
        if (index >= rootByIndex.size()) rootByIndex.resize(index + 1, 0);
        if (rootByIndex[index] != 0) continue;
        rootByIndex[index] = entity.id();
        members.push_back(current.id());
        auto* children = registry.tryGet<Children>(current);
        if (!children) continue;
        for (Entity child : children->entities) pending.push_back(child);
    }
}

/**
 * @brief Which entities are the screen's rather than the world's.
 *
 * @details Decided at each Canvas and inherited downward, so one subtree has one
 *          answer. Walks the TRANSFORM hierarchy, not the layout tree: a plain
 *          Sprite parented into a HUD is not a layout node, yet its transform
 *          composes from a screen root all the same.
 */
void collectScreenDomain(Registry& registry, UIRenderData& tables, std::vector<u32>& members,
                         std::vector<u32>& next, std::vector<Entity>& pending) {
    for (const u32 id : members) tables.rootByIndex[Entity::fromRaw(id).index()] = 0;
    tables.roots.clear();
    next.clear();
    registry.each<Canvas>([&](Entity entity, Canvas&) {
        if (!registry.has<UINode>(entity) || !registry.has<Transform>(entity)) return;
        if (!isScreenRoot(registry, entity)) return;
        tables.roots.push_back(entity.id());
        addScreenSubtree(registry, entity, next, tables.rootByIndex, pending);
    });
    // Keep the renderer's membership set when the walk returns the same IDs.
    if (next != members) {
        tables.domain.clear();
        tables.domain.insert(next.begin(), next.end());
        members.swap(next);
    }
}

void unifiedLayoutPass(Registry& registry, UITree& tree, LayoutCache& cache,
                       const LayoutRect& box, bool structureChanged,
                       bool forceWriteback, const std::unordered_map<Entity, UIContentSize>& contents) {
    for (usize i = 0; i < tree.nodes_.size(); ) {
        auto& node = tree.nodes_[i];

        // A root has no UINode ancestor in this tree. Resolve its whole subtree
        // in one solve against the layout box, then skip past it. The box's
        // position is applied by placeScreenRoots.
        if (node.parentIndex < 0) {
            layoutUINodeSubtree(registry, tree, cache, i, box.width(), box.height(), 0.5f, 0.5f,
                                structureChanged, forceWriteback, contents);
        }
        i += node.subtree_size;
    }
}

}  // anonymous namespace

// =============================================================================
// UISystem layout entry (defined here to share the anon-namespace helpers)
// =============================================================================

void UISystem::propagateDetachedUIState(Registry& registry) {
    if (++inherited_stamp_ == 0) {
        inherited_cache_.clear();
        ++inherited_stamp_;
    }
    registry.each<UINode>([&](Entity entity, UINode&) {
        inherited_path_.clear();
        InheritedState state;
        Entity current = entity;
        while (registry.valid(current)) {
            auto& memo = inherited_cache_[current];
            if (memo.stamp == inherited_stamp_) {
                state = memo.resolving ? InheritedState{true, 0.0f, true} : memo.state;
                break;
            }
            memo.stamp = inherited_stamp_;
            memo.resolving = true;
            inherited_path_.push_back(current);
            const auto* parent = registry.tryGet<Parent>(current);
            current = parent ? parent->entity : INVALID_ENTITY;
        }
        for (auto it = inherited_path_.rbegin(); it != inherited_path_.rend(); ++it) {
            if (auto* node = registry.tryGet<UINode>(*it)) {
                state.hidden = state.hidden || node->display == UIDisplay::None;
                state.alpha *= std::clamp(node->opacity, 0.0f, 1.0f);
                state.blocked = node->pointerEvents == UIPointerEvents::None
                    || (state.blocked && node->pointerEvents != UIPointerEvents::Receive);
                node->hidden_in_tree_ = state.hidden;
                node->alpha_in_tree_ = state.alpha;
                node->pointer_blocked_in_tree_ = state.blocked;
            }
            auto& memo = inherited_cache_.at(*it);
            memo.state = state;
            memo.resolving = false;
        }
    });
    // Keep live ancestry entries for reuse, but do not retain removed trees.
    for (auto it = inherited_cache_.begin(); it != inherited_cache_.end();) {
        if (it->second.stamp != inherited_stamp_) it = inherited_cache_.erase(it);
        else ++it;
    }
}

bool UISystem::layoutUpdate(
    Registry& registry,
    f32 boxLeft, f32 boxBottom, f32 boxRight, f32 boxTop,
    bool tsPropertyDirty
) {
    auto& tables = selectLayout(registry);
    if (!layoutCache_) {
        layoutCache_ = std::make_unique<LayoutCache>();
        layoutPrimed_ = false;  // a fresh cache has no hierarchy to reuse
    }

    // Rebuild the DFS node list every pass: it is O(N) pointer-walking (no Yoga)
    // and yields the structure signature that detects spawn/despawn/reparent —
    // the reliable structural signal we don't otherwise have. The expensive part
    // (orphan + propagateHidden + Yoga solve + reap) is what the gate below skips.
    tree.rebuild(registry);
    // Beside the rebuild and never behind the skip gate below: a frame that needs
    // no re-solve can still have reparented something, and a renderer reading a
    // stale set would draw it in the wrong domain rather than in the wrong place.
    collectScreenDomain(registry, tables, screenMembers_, nextScreenMembers_, screenPending_);
    tables.laidOut = true;

    // Layout belongs to Canvas; visibility and input inheritance belong to the
    // whole UI hierarchy, including nodes that just left their Canvas.
    const bool detached = registry.view<UINode>().size() != tree.nodes_.size();
    if (detached) propagateDetachedUIState(registry);
    else if (!inherited_cache_.empty()) inherited_cache_.clear();

    LayoutRect box{ boxLeft, boxBottom, boxRight, boxTop };

    const auto animation = refreshLayoutAnimation(registry, *layoutCache_);
    bool sigChanged = tree.structure_sig_ != lastSig_;
    // A resized box invalidates the solve; a box that merely MOVED does not —
    // Yoga solves against the size alone, and only the screen roots' world
    // placement depends on where the box sits. Keeping these apart is what stops
    // a panning camera from rewriting the whole UI tree every frame.
    bool sizeChanged = box.width() != lastBoxW_ || box.height() != lastBoxH_;
    bool centerChanged = box.centerX() != lastBoxCX_ || box.centerY() != lastBoxCY_;
    bool wasAnimActive = lastAnimActive_;

    lastSig_ = tree.structure_sig_;
    lastBoxW_ = box.width(); lastBoxH_ = box.height();
    lastBoxCX_ = box.centerX(); lastBoxCY_ = box.centerY();
    lastAnimActive_ = animation.active;

    // A fully static frame — no structural, box-size, property, or tween change
    // since the last solve — leaves the retained YGNodes and every UINode's
    // computed output valid, so the whole solve is safely skipped. `wasAnimActive`
    // keeps that final frame in the layout pass too.
    bool first = !layoutPrimed_;
    bool dirty = first || sigChanged || sizeChanged || tsPropertyDirty
              || animation.active || wasAnimActive || contentSizesChanged_;
    layoutPrimed_ = true;
    contentSizesChanged_ = false;
    if (!dirty) {
        if (centerChanged) {
            invalidateTransformComposition();
            placeScreenRoots(registry, tree, *layoutCache_, box);
        }
        return centerChanged;
    }

    // Only a pass that may write local transforms invalidates their composition.
    invalidateTransformComposition();

    // Two signals, because they answer different questions. The hierarchy has to
    // be rebuilt when the tree's SHAPE changed. Output has to be written for
    // every node when the ROOT'S FRAME changed — a subtree root positions itself
    // against the box, so the same Yoga result inside a resized box is a
    // different world position, and Yoga would rightly report no new layout.
    bool structureChanged = first || sigChanged;
    // A released position axis must also be written if Yoga reused its result.
    bool forceWriteback = structureChanged || sizeChanged || animation.positionReleased;

    if (structureChanged) layoutCache_->rebuildOrder(tree);

    // The retained hierarchy is rebuilt only when the tree's shape changed —
    // which is exactly when an entity may still be owned by the parent it had
    // last frame. Orphaning unconditionally (as this used to) dirtied every
    // Yoga node on every pass, so no solve could ever be partial.
    if (!detached) {
        propagateHiddenInTree(registry, tree);
        propagateInheritedUIState(registry, tree);
    }
    unifiedLayoutPass(registry, tree, *layoutCache_, box, structureChanged, forceWriteback, contentSizes_);
    placeScreenRoots(registry, tree, *layoutCache_, box);

    // Reaping is likewise a structural concern: with the same set of entities in
    // the tree there is nothing to free, and building the live set is a hash
    // insert per node.
    if (structureChanged) {
        std::unordered_set<Entity> live;
        live.reserve(tree.nodes_.size());
        for (auto& node : tree.nodes_) live.insert(node.entity);
        layoutCache_->reap(live);
    }
    return true;
}

void UISystem::setContentSize(Registry& registry, u32 entity, f32 width, f32 height) {
    select(registry);
    const Entity e = Entity::fromRaw(entity);
    if (!(width >= 0.0f) || !registry.valid(e)) {
        contentSizesChanged_ = contentSizes_.erase(e) > 0 || contentSizesChanged_;
        return;
    }
    const UIContentSize next{ width, std::max(height, 0.0f) };
    auto [it, added] = contentSizes_.try_emplace(e, next);
    if (!added && it->second.width == next.width && it->second.height == next.height) return;
    it->second = next;
    contentSizesChanged_ = true;
}

// Out-of-line so LayoutCache is complete here (it holds Yoga types kept out of
// the header). Defaulted — the unique_ptr frees the cache, whose destructor
// frees the retained YGNodes.
UIWorldState::UIWorldState() = default;
UIWorldState::~UIWorldState() = default;
UIWorldState& UIWorldState::operator=(UIWorldState&&) noexcept = default;


}  // namespace esengine::ecs
