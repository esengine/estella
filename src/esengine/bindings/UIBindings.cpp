// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    UIBindings.cpp
 * @brief   Implements the UI entry points (see UIBindings.hpp).
 */
#include "UIBindings.hpp"
#include "../renderer/plugins/UIElementPlugin.hpp"

#include "ActiveContext.hpp"
#include "../core/EstellaContext.hpp"
#include "../core/World.hpp"
#include "../ecs/GroupOpacityLookup.hpp"
#include "../ecs/Registry.hpp"
#include "../ui/UISystem.hpp"
#include "../resource/ResourceManager.hpp"
#include "../ecs/TransformSystem.hpp"
#include "../ecs/components/Transform.hpp"
#include "../ecs/components/UINode.hpp"
#include "../ecs/components/UIVisual.hpp"
#include "../ecs/FlatGeometry.hpp"
#include <cstring>

namespace esengine {

static EstellaContext& ctx() { return activeCtx(); }


bool uiLayout_update(ecs::Registry& registry, f32 boxLeft, f32 boxBottom, f32 boxRight, f32 boxTop,
                     bool propertyDirty) {
    return ctx().require<ecs::UISystem>().layoutUpdate(registry, boxLeft, boxBottom, boxRight, boxTop, propertyDirty);
}

bool uiHitTest_inputsChanged(ecs::Registry& registry) {
    return ctx().require<ecs::UISystem>().hitInputsChanged(registry, ctx().tryGet<resource::ResourceManager>());
}

void uiHitTest_update(ecs::Registry& registry,
                      f64 originX, f64 originY, f64 originZ,
                      f32 dirX, f32 dirY, f32 dirZ) {
    const ecs::PickRay ray{{originX, originY, originZ}, {dirX, dirY, dirZ}};
    ctx().require<ecs::UISystem>().hitTestUpdate(registry, ray,
                                                 ctx().tryGet<resource::ResourceManager>());
}

void uiHitTest_updateDomains(ecs::Registry& registry,
                             f64 worldOriginX, f64 worldOriginY, f64 worldOriginZ,
                             f32 worldDirX, f32 worldDirY, f32 worldDirZ,
                             f64 screenOriginX, f64 screenOriginY, f64 screenOriginZ,
                             f32 screenDirX, f32 screenDirY, f32 screenDirZ) {
    const ecs::PickRay world{{worldOriginX, worldOriginY, worldOriginZ},
                             {worldDirX, worldDirY, worldDirZ}};
    const ecs::PickRay screen{{screenOriginX, screenOriginY, screenOriginZ},
                              {screenDirX, screenDirY, screenDirZ}};
    ctx().require<ecs::UISystem>().hitTestUpdate(registry, world, screen,
                                                 ctx().tryGet<resource::ResourceManager>());
}

void uiHitTest_updateClippedDomains(ecs::Registry& registry,
                                    f64 worldOriginX, f64 worldOriginY, f64 worldOriginZ,
                                    f32 worldDirX, f32 worldDirY, f32 worldDirZ, f64 worldMaxDistance,
                                    f64 screenOriginX, f64 screenOriginY, f64 screenOriginZ,
                                    f32 screenDirX, f32 screenDirY, f32 screenDirZ, f64 screenMaxDistance) {
    ecs::PickRay world{{worldOriginX, worldOriginY, worldOriginZ}, {worldDirX, worldDirY, worldDirZ}};
    ecs::PickRay screen{{screenOriginX, screenOriginY, screenOriginZ}, {screenDirX, screenDirY, screenDirZ}};
    if (worldMaxDistance >= 0.0) world.maxDistance = worldMaxDistance;
    if (screenMaxDistance >= 0.0) screen.maxDistance = screenMaxDistance;
    ctx().require<ecs::UISystem>().hitTestUpdate(registry, world, screen,
                                                 ctx().tryGet<resource::ResourceManager>());
}

u32 uiHitTest_getHitEntity() {
    return ctx().require<ecs::UISystem>().getHitEntity();
}

u32 uiHitTest_getHitEntityInWorld(ecs::Registry& registry) {
    return ctx().require<ecs::UISystem>().getHitEntity(registry);
}

u32 uiHitTest_pick(ecs::Registry& registry, f64 worldX, f64 worldY) {
    return ctx().require<ecs::UISystem>().pick(registry, worldX, worldY);
}

u32 uiHitTest_pickAll(ecs::Registry& registry, f64 worldX, f64 worldY) {
    return ctx().require<ecs::UISystem>().pickAll(registry, worldX, worldY);
}

u32 uiHitTest_pickAllRay(ecs::Registry& registry, bool screen,
                        f64 originX, f64 originY, f64 originZ, f32 dirX, f32 dirY, f32 dirZ, f64 maxDistance) {
    ecs::PickRay ray{{originX, originY, originZ}, {dirX, dirY, dirZ}};
    if (maxDistance >= 0.0) ray.maxDistance = maxDistance;
    return ctx().require<ecs::UISystem>().pickAllAlongRay(registry, ray, screen);
}

u32 uiHitTest_pickResult(u32 index) {
    return ctx().require<ecs::UISystem>().pickResult(index);
}

u32 uiHitTest_pickResultInWorld(ecs::Registry& registry, u32 index) {
    return ctx().require<ecs::UISystem>().pickResult(registry, index);
}

f32 uiNode_computedWidth(ecs::Registry& r, u32 e) {
    auto* n = r.tryGet<ecs::UINode>(Entity::fromRaw(e));
    return n ? n->computed_size_.x : 0.0f;
}
f32 uiNode_computedHeight(ecs::Registry& r, u32 e) {
    auto* n = r.tryGet<ecs::UINode>(Entity::fromRaw(e));
    return n ? n->computed_size_.y : 0.0f;
}

const std::unordered_map<u32, i32>* uiTreeLayers(const ecs::Registry& registry) {
    auto data = ctx().require<ecs::UISystem>().renderData(registry);
    return data && data->order.entitySet == registry.entitySetId() ? &data->order.layers : nullptr;
}

void uiRenderOrder_update(ecs::Registry& registry) {
    ctx().require<ecs::UISystem>().updateRenderOrder(registry, UIElementPlugin::UI_BASE_LAYER);
}

// Text nodes carry a visualType=None UIVisual only so they get a uiOrder.
i32 ui_getRenderOrder(ecs::Registry& registry, u32 entity) {
    auto* ui = registry.tryGet<ecs::UIVisual>(Entity::fromRaw(entity));
    return ui ? ui->uiOrder : -1;
}

// The text path submits its own draws, so it carries the Canvas' culling bit itself.
u32 ui_getCullBit(ecs::Registry& registry, u32 entity) {
    auto* ui = registry.tryGet<ecs::UIVisual>(Entity::fromRaw(entity));
    return ui ? ui->uiCullBit : 0u;
}

bool ui_isScreenDomain(ecs::Registry& registry, u32 entity) {
    auto* ui = ctx().tryGet<ecs::UISystem>();
    return ui && ui->isScreenDomain(registry, entity);
}

bool getUINodeHiddenInTree(ecs::Registry& registry, u32 entity) {
    auto* node = registry.tryGet<ecs::UINode>(Entity::fromRaw(entity));
    return node && node->hidden_in_tree_;
}

f32 getUINodeAlphaInTree(ecs::Registry& registry, u32 entity) {
    auto* node = registry.tryGet<ecs::UINode>(Entity::fromRaw(entity));
    return (node ? node->alpha_in_tree_ : 1.0f) * ecs::GroupOpacityLookup(registry).of(Entity::fromRaw(entity));
}

void ui_setContentSize(ecs::Registry& registry, u32 entity, f32 width, f32 height) {
    ctx().require<ecs::UISystem>().setContentSize(registry, entity, width, height);
}

f32 getUINodeComputedWidth(ecs::Registry& registry, u32 entity) {
    auto* node = registry.tryGet<ecs::UINode>(Entity::fromRaw(entity));
    if (!node) return 0.0f;
    return node->computed_size_.x;
}

f32 getUINodeComputedHeight(ecs::Registry& registry, u32 entity) {
    auto* node = registry.tryGet<ecs::UINode>(Entity::fromRaw(entity));
    if (!node) return 0.0f;
    return node->computed_size_.y;
}

bool transform_copyFlatRenderMatrix(ecs::Registry& registry, u32 entity, uintptr_t outputPtr) {
    glm::mat4 matrix;
    if (!outputPtr || !ecs::copyFlatRenderMatrix(registry, Entity::fromRaw(entity), matrix)) return false;
    std::memcpy(reinterpret_cast<void*>(outputPtr), glm::value_ptr(matrix), sizeof(glm::mat4));
    return true;
}

void transform_update(ecs::Registry& registry) {
    esengine::World world{registry, ctx().services(), 0.0f};
    if (auto* ts = ctx().tryGet<ecs::TransformSystem>()) {
        ts->update(world);
    } else {
        ecs::TransformSystem fallback;
        fallback.update(world);
    }
}

}  // namespace esengine
