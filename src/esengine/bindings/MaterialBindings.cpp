// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MaterialBindings.cpp
 * @brief   The material and `.esshader` entry points.
 */

#include "MaterialBindings.hpp"
#include "ActiveContext.hpp"

#include "../core/Log.hpp"
#include "../renderer/store/MaterialStore.hpp"
#include "../renderer/frame/RenderContext.hpp"
#include "../renderer/rhi/Shader.hpp"
#include "../renderer/rhi/Texture.hpp"
#include "../resource/ResourceManager.hpp"
#include "../resource/ShaderParser.hpp"

#include <algorithm>
#include <cstdlib>

namespace esengine {

static EstellaContext& ctx() { return activeCtx(); }

#define g_renderContext (ctx().tryGet<RenderContext>())
#define g_resourceManager (ctx().tryGet<resource::ResourceManager>())

u32 material_compileEsshader(const std::string& source, const std::string& featuresCsv) {
    auto* rm = g_resourceManager;
    if (!rm) return 0;
    resource::ParsedShader parsed = resource::ShaderParser::parse(source);
    if (!parsed.valid) {
        ES_LOG_ERROR("material_compileEsshader: parse failed: {}", parsed.errorMessage);
        return 0;
    }
    const std::vector<std::string> features = resource::ShaderParser::splitFeatures(featuresCsv);
    // A missing WGSL twin fails here as an assembly error, not a backend compile failure.
    const auto target = rm->preferredShaderTarget();
    const std::string vert = resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", features, target);
    const std::string frag = resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", features, target);
    if (vert.empty() || frag.empty()) {
        ES_LOG_ERROR("material_compileEsshader: stage assembly failed for '{}'", parsed.name);
        return 0;
    }
    // No DrawParams rewrite: params already live in MaterialConstants. A shipped
    // shader is known to compile, so under the async policy it is queued, not waited for.
    // A mesh-first material's batch program skips the driver; the renderer queues its mesh permutations.
    const bool meshFirst = std::ranges::find(parsed.features, "ES_MESH_FIRST") != parsed.features.end();
    resource::ShaderHandle handle = rm->createShader(vert, frag, /*rewriteLoose=*/false,
                                                     rm->preferredShaderLanguage(), rm->deferLinks(), meshFirst);
    if (!handle.isValid()) return 0;
    if (auto* rc = g_renderContext) {
        if (Shader* s = rm->getShader(handle)) {
            rc->materials().registerLayout(handle, MaterialStore::layoutOf(parsed));
            // Lets the material compile for another vertex source without rereading the file.
            rc->materials().rememberSource(handle, source, featuresCsv);
            // The store's own seeding, which device recovery repeats; a second copy would drift.
            MaterialStore::seedSamplers(*s, parsed);
        }
    }
    return handle.id();
}

void material_define(u32 materialId, u32 shaderHandle, u32 blendMode, u32 flags,
                     i32 depthBias) {
    auto* rc = g_renderContext;
    if (!rc) return;
    // The program id caches what the handle resolves to; refreshShaderPrograms renews it.
    MaterialRecord rec;
    rec.shaderRef = resource::ShaderHandle(shaderHandle);
    if (auto* rm = g_resourceManager) {
        if (Shader* s = rm->getShader(rec.shaderRef)) rec.shader = s->getProgramId();
    }
    rec.blend = static_cast<BlendMode>(blendMode);
    rec.depthTest = (flags & 0x1u) != 0;
    rec.depthWrite = (flags & 0x2u) != 0;
    rec.cull = static_cast<CullMode>((flags >> 2) & 0x3u);
    rec.depthBias = static_cast<i16>(std::clamp(depthBias, -32768, 32767));
    rc->materials().define(materialId, rec);
}

void material_setUniform(u32 materialId, const std::string& name, u32 arity,
                         f32 v0, f32 v1, f32 v2, f32 v3) {
    auto* rc = g_renderContext;
    if (!rc) return;
    const f32 vals[4] = { v0, v1, v2, v3 };
    rc->materials().setUniform(materialId, name, vals, arity);
}

void material_setTexture(u32 materialId, const std::string& name, u32 textureHandle) {
    auto* rc = g_renderContext;
    if (!rc) return;
    // Stored unresolved, so a re-upload behind the handle reaches the material.
    rc->materials().setTexture(materialId, name, resource::TextureHandle(textureHandle));
}

void material_undefine(u32 materialId) {
    if (auto* rc = g_renderContext) rc->materials().undefine(materialId);
}

}  // namespace esengine
