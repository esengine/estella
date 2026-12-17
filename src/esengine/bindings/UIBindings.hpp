// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    UIBindings.hpp
 * @brief   The UI entry points the SDK drives: the Yoga layout pass, hit testing,
 *          draw order, and the computed-box queries.
 */
#pragma once

#include <unordered_map>
#include "../core/Types.hpp"

namespace esengine {

namespace ecs {
    class Registry;
}

/** Solve the UI layout in the world-space box: its size is the available area,
 *  its center places screen roots. `propertyDirty` says an authored UINode or
 *  FlexContainer field changed. */
bool uiLayout_update(ecs::Registry& registry, f32 boxLeft, f32 boxBottom, f32 boxRight, f32 boxTop,
                     bool propertyDirty);

/** The runtime raycast. The pointer is a ray so content away from z = 0 can be
 *  hit; `pick`/`pickAll` stay a point for the editor's flat design surface. */
void uiHitTest_update(ecs::Registry& registry,
                      f64 originX, f64 originY, f64 originZ,
                      f32 dirX, f32 dirY, f32 dirZ);
/**
 * @brief The hit test with a ray per domain: world content and world-space UI
 *        answer the first, screen UI the second.
 * @details A new name, not more parameters: a widened signature makes an older core throw.
 */
void uiHitTest_updateDomains(ecs::Registry& registry,
                             f64 worldOriginX, f64 worldOriginY, f64 worldOriginZ,
                             f32 worldDirX, f32 worldDirY, f32 worldDirZ,
                             f64 screenOriginX, f64 screenOriginY, f64 screenOriginZ,
                             f32 screenDirX, f32 screenDirY, f32 screenDirZ);
/** A negative distance leaves that domain unbounded. A zero direction disables it. */
void uiHitTest_updateClippedDomains(ecs::Registry& registry,
                                    f64 worldOriginX, f64 worldOriginY, f64 worldOriginZ,
                                    f32 worldDirX, f32 worldDirY, f32 worldDirZ, f64 worldMaxDistance,
                                    f64 screenOriginX, f64 screenOriginY, f64 screenOriginZ,
                                    f32 screenDirX, f32 screenDirY, f32 screenDirZ, f64 screenMaxDistance);
bool uiHitTest_inputsChanged(ecs::Registry& registry);
u32 uiHitTest_getHitEntity();
u32 uiHitTest_getHitEntityInWorld(ecs::Registry& registry);
u32 uiHitTest_pick(ecs::Registry& registry, f64 worldX, f64 worldY);
u32 uiHitTest_pickAll(ecs::Registry& registry, f64 worldX, f64 worldY);
u32 uiHitTest_pickAllRay(ecs::Registry& registry, bool screen,
                        f64 originX, f64 originY, f64 originZ, f32 dirX, f32 dirY, f32 dirZ, f64 maxDistance);
u32 uiHitTest_pickResult(u32 index);
u32 uiHitTest_pickResultInWorld(ecs::Registry& registry, u32 index);

/** Resolved (Yoga-pass) pixel size of a UI node, for the editor's selection
 *  outline. The node's world box is this size, pivot-centered on its Transform. */
f32 uiNode_computedWidth(ecs::Registry& registry, u32 entity);
f32 uiNode_computedHeight(ecs::Registry& registry, u32 entity);

void uiRenderOrder_update(ecs::Registry& registry);
/** The layers of what the Canvases hold with no uiOrder of its own, by entity id. */
const std::unordered_map<u32, i32>* uiTreeLayers(const ecs::Registry& registry);

/** An entity's UI draw order, so the SDF text path can interleave glyph quads
 *  with UI quads. -1 = not a UI node. */
i32 ui_getRenderOrder(ecs::Registry& registry, u32 entity);
/** Mask bit of the owning Canvas' layer, for Camera.cullingMask. 0 = not a UI node. */
u32 ui_getCullBit(ecs::Registry& registry, u32 entity);
/**
 * @brief Whether @p entity belongs to the screen rather than to the world.
 * @details The renderer's own partition; the SDK needs it for the glyph quads it submits.
 */
bool ui_isScreenDomain(ecs::Registry& registry, u32 entity);

/**
 * @brief The natural size of @p entity's text, measured by the SDK, for layout.
 * @details A UINode leaf left auto on an axis takes it. A negative @p width forgets it.
 */
void ui_setContentSize(ecs::Registry& registry, u32 entity, f32 width, f32 height);


/** UINode computed state that is not embind-readable off the component. */
bool getUINodeHiddenInTree(ecs::Registry& registry, u32 entity);
/** Subtree opacity resolved by the layout pass (UINode.opacity multiplied down). */
f32 getUINodeAlphaInTree(ecs::Registry& registry, u32 entity);
f32 getUINodeComputedWidth(ecs::Registry& registry, u32 entity);
f32 getUINodeComputedHeight(ecs::Registry& registry, u32 entity);

/** Compose world transforms now (the UI layout pass reads them). */
void transform_update(ecs::Registry& registry);

/** Copy a drawable entity's complete world matrix to 16 caller-owned floats.
 *  False for missing or collapsed geometry; leaves the output unchanged. */
bool transform_copyFlatRenderMatrix(ecs::Registry& registry, u32 entity, uintptr_t outputPtr);

}  // namespace esengine
