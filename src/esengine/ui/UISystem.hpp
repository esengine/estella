// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    UISystem.hpp
 * @brief   UI subsystem owning the layout tree and hit-test state.
 */
#pragma once

#include "../core/Types.hpp"
#include "../ecs/Entity.hpp"
#include "../ecs/Registry.hpp"
#include "./UITree.hpp"
#include "./UIRenderData.hpp"
#include "./UIHitTestSystem.hpp"

#include <memory>
#include <unordered_set>
#include <unordered_map>
#include <vector>

namespace esengine::resource { class ResourceManager; }

namespace esengine::ecs {

// Retained YGNodes, so a stable UI tree is not reallocated every solve. Defined
// in UILayoutSystem.cpp to keep Yoga types out of this header.
struct LayoutCache;

/** The natural size of a leaf node's content (a Text's lines), as the SDK measured it. */
struct UIContentSize {
    f32 width;
    f32 height;
};

struct UIHitTestResult {
    Entity hit_entity{INVALID_ENTITY};
    Entity prev_hit_entity{INVALID_ENTITY};
};

/** Retained UI data for one registry. UISystem exposes the active registry's;
 *  inactive registries keep their own. */
class UIWorldState {
public:
    UITree tree;
    UIHitTestResult hitResult;
    std::unique_ptr<LayoutCache> layoutCache_;

private:
    friend class UISystem;
    UIWorldState();
    ~UIWorldState();
    UIWorldState& operator=(UIWorldState&&) noexcept;
    UIWorldState(const UIWorldState&) = delete;
    UIWorldState& operator=(const UIWorldState&) = delete;

    struct InheritedState {
        bool hidden = false;
        f32 alpha = 1.0f;
        bool blocked = false;
    };
    struct InheritedMemo {
        u64 stamp = 0;
        bool resolving = false;
        InheritedState state;
    };
    std::unordered_map<Entity, InheritedMemo> inherited_cache_;
    std::vector<Entity> inherited_path_;
    u64 inherited_stamp_ = 0;
    std::vector<Entity> pickResults_;

    bool hit_inputs_read_{false};
    u32 hit_activity_{0};
    u32 hit_tick_{0};
    u64 hit_meshes_{0};

    // Snapshot of the last solved frame; a pass whose inputs match all of these
    // (and no tween activity) reuses the retained YGNodes and computed output.
    u64 lastSig_{0};
    // A resized box needs a new solve; a moved box only replaces the screen roots.
    f32 lastBoxW_{0}, lastBoxH_{0}, lastBoxCX_{0}, lastBoxCY_{0};
    bool lastAnimActive_{false};
    bool layoutPrimed_{false};
    std::vector<u32> screenMembers_, nextScreenMembers_;
    std::vector<Entity> screenPending_;
    Shared<UIRenderData> render_;
    // A change re-solves the next pass.
    std::unordered_map<Entity, UIContentSize> contentSizes_;
    bool contentSizesChanged_{false};
};

/** UI layout and hit-test service, registered on EstellaContext. */
class UISystem : public UIWorldState {
public:
    UISystem();
    ~UISystem();

    UISystem(const UISystem&) = delete;
    UISystem& operator=(const UISystem&) = delete;

    // Defined in UILayoutSystem.cpp.

    /** @brief The four bounds are the world-space box UI is laid out in: Yoga solves
     *  against its size, and screen roots are placed at its center.
     *  @param tsPropertyDirty  Any UINode/FlexContainer changed since the last pass;
     *         with no structure, box or animation change either, the solve is skipped. */
    bool layoutUpdate(Registry& registry,
                      f32 boxLeft, f32 boxBottom, f32 boxRight, f32 boxTop,
                      bool tsPropertyDirty);

    /** @brief The natural size of @p entity's content: a Text's lines, measured by the SDK, which lays the glyphs out.
     *  A UINode leaf whose width or height is auto takes it on that axis, as a CSS box takes its text's size, so a
     *  label in a flex row or column holds its place instead of collapsing to nothing. A negative width forgets it. */
    void setContentSize(Registry& registry, u32 entity, f32 width, f32 height);

    /**
     * @brief Ray-vs-content hit test into hitResult. What a press or hover means
     *        belongs to the TS interaction system. UI wins any overlap, topmost
     *        first; world content ranks by ray distance, sorting layer breaking a
     *        flat scene's tie. Without @p resources only inline meshes can be hit.
     */
    void hitTestUpdate(Registry& registry, const PickRay& ray,
                       const resource::ResourceManager* resources = nullptr);

    /**
     * @brief The same with a ray per domain: screen UI answers @p screenRay and
     *        world content @p worldRay, each entity through the projection it is
     *        drawn with. One ray for both draws the HUD in one place and clicks
     *        it in another.
     */
    void hitTestUpdate(Registry& registry, const PickRay& worldRay, const PickRay& screenRay,
                       const resource::ResourceManager* resources);

    bool hitInputsChanged(Registry& registry, const resource::ResourceManager* resources);

    /** @brief Editor pick: the most specific UI entity under the point. Unlike
     *         hitTestUpdate it ignores Interactable and mutates no state. */
    u32 pick(Registry& registry, f64 worldX, f64 worldY);

    /** @brief All UI entities under the point, most specific first. Returns the
     *         count; read entries via pickResult. */
    u32 pickAll(Registry& registry, f64 worldX, f64 worldY);
    u32 pickAllAlongRay(Registry& registry, const PickRay& ray, bool screen);

    /** @brief INVALID_ENTITY past the end. */
    u32 pickResult(u32 index) const;
    u32 pickResult(const Registry& registry, u32 index) const;

    /** The most recent hit of the selected registry, or of the last hit test. */
    u32 getHitEntity(const Registry& registry) const;
    u32 getHitEntity() const;
    u32 getPrevHitEntity() const;

    /** Published tables remain alive for the render pass that selected them. */
    Shared<const UIRenderData> renderData(const Registry& registry) const;
    void updateRenderOrder(Registry& registry, i32 base);

    /**
     * @brief Every entity that belongs to the screen rather than the world. A
     *        Canvas with no Transform parent is the screen, and its whole
     *        Transform subtree inherits that, not just the laid-out nodes.
     *        Refreshed by every layout pass.
     */
    const std::unordered_set<u32>& screenDomain() const { return lastLayout().domain; }

    /** @brief The screen's root Canvases, in the order the UI tree draws them (each Canvas in its pool's order, as canvasRoots
     *         walks them). Rebuilt with the domain. */
    const std::vector<u32>& screenRoots() const { return lastLayout().roots; }
    /** @brief screenRootOf for every entity at once, by entity index, for a reader that asks of many. */
    const std::vector<u32>& screenRootByIndex() const { return lastLayout().rootByIndex; }

    /** @brief Which screen root @p entity (an id in screenDomain()) draws under; for one outside the domain, nothing it says. */
    u32 screenRootOf(u32 entity) const {
        const u32 index = Entity::fromRaw(entity).index();
        const auto& roots = screenRootByIndex();
        return index < roots.size() ? roots[index] : 0;
    }

    bool hasLayoutFor(const Registry& registry) const;
    bool isScreenDomain(const Registry& registry, u32 entity) const;

private:
    struct Slot;
    struct Worlds;
    Unique<Worlds> worlds_;
    Shared<Slot> select(Registry& registry);
    UIRenderData& selectLayout(Registry& registry);
    void selectHit(Registry& registry);
    void selectPick(Registry& registry);
    const UIRenderData& lastLayout() const;
    void propagateDetachedUIState(Registry& registry);
    u32 collectPicks(Registry& registry, f64 worldX, f64 worldY, const PickRay* ray, bool screen);
    void hitWorldContent(Registry& registry, const PickRay& ray,
                         const resource::ResourceManager* resources);
};

}  // namespace esengine::ecs
