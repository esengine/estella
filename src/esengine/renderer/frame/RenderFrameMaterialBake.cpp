// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderFrameMaterialBake.cpp
 * @brief   Queued material bakes into render targets.
 */
#include "./RenderFrame.hpp"
#include "../rhi/Shader.hpp"
#include <algorithm>
#include <utility>
#include <vector>

#include <string>

namespace esengine {

u32 RenderFrame::queueMaterialBake(u32 material, u32 shader, u32 target, u32 x, u32 y, u32 w, u32 h,
                                   const glm::vec4& a, const glm::vec4& b) {
    const u32 ticket = next_material_bake_++;
    if (next_material_bake_ == 0) next_material_bake_ = 1;
#ifdef ES_ENABLE_POSTPROCESS
    material_bakes_.push_back({ticket, material, shader, target, x, y, w, h, a, b});
    material_bake_states_[ticket] = 0;
#else
    answerMaterialBake(ticket, -1);
#endif
    return ticket;
}

void RenderFrame::answerMaterialBake(u32 ticket, i32 state) {
    material_bake_states_[ticket] = state;
    if (answered_bakes_.size() < kBakeAnswersKept) {
        answered_bakes_.push_back(ticket);
        return;
    }
    u32& oldest = answered_bakes_[oldest_answer_];
    material_bake_states_.erase(oldest);
    oldest = ticket;
    oldest_answer_ = (oldest_answer_ + 1) % kBakeAnswersKept;
}

void RenderFrame::cancelMaterialBakesFor(u32 target) {
    if (!target) return;
#ifdef ES_ENABLE_POSTPROCESS
    if (water_sun_.target == target) water_sun_ = {};
    for (auto& capture : receiver_captures_) {
        if (capture && capture->bakeTarget == target) capture.reset();
    }
#endif
    material_bakes_.erase(std::remove_if(material_bakes_.begin(), material_bakes_.end(), [this, target](const MaterialBake& bake) {
        if (target != bake.target && target != bake.receiver) return false;
        material_bake_states_.erase(bake.ticket);
        return true;
    }), material_bakes_.end());
}

bool RenderFrame::projectMaterialBake(u32 ticket, u32 material, u32 target, u32 instances) {
    if (material_bakes_.empty() || !material || !target || !instances || instances > 4194304) return false;
    auto& bake = material_bakes_.back();
    if (bake.ticket != ticket || bake.target == target || bake.projection) return false;
    bake.projection = material;
    bake.receiver = target;
    bake.instances = instances;
    return true;
}

i32 RenderFrame::materialBakeState(u32 ticket) {
    auto it = material_bake_states_.find(ticket);
    if (it == material_bake_states_.end()) return -1;
    const i32 state = it->second;
    if (state != 0) material_bake_states_.erase(it);
    return state;
}

void RenderFrame::declareMaterialBakes(ecs::Registry& registry) {
#ifdef ES_ENABLE_POSTPROCESS
    // Once a frame, by the first view that collects: the passes write textures of their own, not any view's picture.
    if (material_bakes_.empty() || material_bakes_frame_ == planar_frame_ || !post_process_) return;
    material_bakes_frame_ = planar_frame_;
    std::vector<MaterialBake> waiting;
    u32 scratch = 0;
    usize captureIndex = 0;
    for (const MaterialBake& bake : material_bakes_) {
        RenderTarget* target = target_manager_.get(bake.target);
        Shader* shader = resource_manager_.getShader(resource::ShaderHandle(bake.shader));
        RenderTarget* receiver = bake.projection ? target_manager_.get(bake.receiver) : nullptr;
        const auto projectionShader = bake.projection ? context_.materials().shaderOf(bake.projection) : resource::ShaderHandle{};
        Shader* projector = projectionShader.isValid() ? resource_manager_.getShader(projectionShader) : nullptr;
        if (!target || !shader || bake.w == 0 || bake.h == 0 || (bake.projection && (!receiver || !projector))) {
            answerMaterialBake(bake.ticket, -1);
            continue;
        }
        const glm::vec4 sun = receiver ? context_.lights().primarySun() : glm::vec4(0.0f);
        const auto* layout = projector ? context_.materials().layoutFor(projectionShader) : nullptr;
        const bool caustics = layout && layout->findTexture("u_bakeReceiverDepth");
        const bool clearCaustics = caustics && !(sun.y > 0.0f);
        // The optical surface still locates the underwater lens. An empty receiver only needs a clear.
        if (!device_.programReady(shader->handle()) || (projector && !clearCaustics && !device_.programReady(projector->handle()))) {
            waiting.push_back(bake);
            continue;
        }
        ReceiverMaps maps;
        WaterSunField field;
        if (caustics && !clearCaustics) {
            f64 heightOrigin = 0.0;
            glm::dvec2 lowerCorner(bake.a);
            f32 strength = 1.0f, contrast = 1.24f;
            const auto& materials = context_.materials();
            if (const auto* record = materials.find(bake.projection)) {
                for (usize p = 0; p < layout->params.size(); ++p) {
                    const auto& name = layout->params[p].name;
                    if (name == "u_causticStrength") strength = materials.paramValue(*record, *layout, static_cast<i32>(p));
                    else if (name == "u_farContrast") contrast = materials.paramValue(*record, *layout, static_cast<i32>(p));
                    else if (name == "u_waterHeightOrigin") heightOrigin = materials.paramValue(*record, *layout, static_cast<i32>(p));
                    else if (name == "u_causticRectLow") {
                        const auto slot = static_cast<i32>(p);
                        lowerCorner += glm::dvec2(materials.paramValue(*record, *layout, slot, 0),
                                                  materials.paramValue(*record, *layout, slot, 1));
                    }
                }
            }
            maps = declareCausticReceivers(registry, bake, sun, lowerCorner, heightOrigin, captureIndex++);
            const glm::vec3 ray = -glm::refract(-glm::vec3(sun), glm::vec3(0,1,0), 1.0f / 1.333f);
            const f32 top = std::max(bake.b.x + bake.b.y - bake.b.z, 0.0f) + 0.01f * bake.b.w;
            field.texture = receiver->getColorTexture();
            field.target = bake.receiver;
            field.sunDirection = glm::vec3(sun);
            field.rect = {lowerCorner.x, lowerCorner.y, bake.a.z, bake.a.z / bake.w};
            field.level = heightOrigin + bake.b.z;
            field.depth = {0.0f, top, top + bake.b.w, bake.b.w / 15.0f};
            // w: how strongly the receivers past the measured window take the procedural pattern: the material's caustic strength
            // times the contrast the water module matched to the baked field's for these waves (u_farContrast).
            field.sun = {ray.x / ray.y, ray.z / ray.y, 0, strength * contrast};
        }
        rg::PassDesc pass;
        pass.name = "material-bake";
        pass.keep = true;
        pass.write = graph_.importTarget(target->getFramebuffer(), target->getWidth(), target->getHeight(), /*output=*/false,
                                         target->getColorTexture());
        pass.viewportX = bake.x;
        pass.viewportY = bake.y;
        pass.viewportW = bake.w;
        pass.viewportH = bake.h;
        const u32 slot = scratch++;
        pass.execute = [this, bake, slot](const rg::PassContext&) {
            const std::vector<std::pair<std::string, glm::vec4>> overrides{{"u_bakeA", bake.a}, {"u_bakeB", bake.b}};
            const bool drawn = post_process_ && post_process_->drawMaterialThrough(bake.material, bake.shader, overrides, slot);
            answerMaterialBake(bake.ticket, drawn ? 1 : -1);
            if (drawn) ++material_bakes_drawn_;
        };
        const auto source = pass.write;
        graph_.addPass(std::move(pass));
        if (receiver) {
            rg::PassDesc projection;
            projection.name = "material-forward-projection";
            projection.keep = true;
            projection.dependencies = {source};
            if (maps.fixed != rg::kNoResource) projection.dependencies.push_back(maps.fixed);
            if (maps.moving != rg::kNoResource) projection.dependencies.push_back(maps.moving);
            projection.write = graph_.importTarget(receiver->getFramebuffer(), receiver->getWidth(), receiver->getHeight(),
                                                   false, receiver->getColorTexture());
            projected_bake_resources_.push_back(projection.write);
            projection.clear = true;
            projection.clearColor[3] = 0.0f;
            if (clearCaustics) {
                projection.execute = [this, target = bake.receiver](const rg::PassContext&) {
                    if (water_sun_.target == target) water_sun_ = {};
                };
            } else {
                const u32 projectionSlot = scratch++;
                projection.execute = [this, bake, projectionSlot, sun, maps, field](const rg::PassContext&) {
                    if (material_bake_states_[bake.ticket] > 0)
                        material_bake_states_[bake.ticket] = post_process_->drawProjectedMaterial(bake.projection, bake.instances, projectionSlot, sun,
                            maps.window, graph_.textureOf(maps.fixed), graph_.textureOf(maps.moving)) ? 1 : -1;
                    if (field.target || water_sun_.target == bake.receiver)
                        water_sun_ = material_bake_states_[bake.ticket] > 0 ? field : WaterSunField{};
                };
            }
            graph_.addPass(std::move(projection));
        }
    }
    material_bakes_ = std::move(waiting);
#else
    (void)registry;
#endif
}

}  // namespace esengine
