// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderFrameBatchShader.cpp
 * @brief   The batch shader and its feature variants.
 */
#include "./RenderFrame.hpp"
#include "../rhi/Shader.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"
#include "../draw/BatchBuilder.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../../core/Log.hpp"
#include <algorithm>
#include <vector>

#include <string>

namespace esengine {

u32 RenderFrame::initBatchShader() {
    return batchProgram(BatchVariant::Plain);
}

namespace {

const std::vector<std::string>& batchVariantFeatures(BatchVariant variant) {
    static const std::vector<std::string> kPlain{};
    static const std::vector<std::string> kLit{"LIT"};
    static const std::vector<std::string> kAlphaClip{"ALPHA_CLIP"};
    static const std::vector<std::string> kImpostorCutout{"ALPHA_CLIP", "IMPOSTOR_CUTOUT"};
    static const std::vector<std::string> kPremultipliedColor{"PREMULTIPLIED_COLOR"};
    static const std::vector<std::string> kDisplayOutput{"DISPLAY_OUTPUT"};
    switch (variant) {
        case BatchVariant::Plain: return kPlain;
        case BatchVariant::Lit: return kLit;
        case BatchVariant::AlphaClip: return kAlphaClip;
        case BatchVariant::PremultipliedColor: return kPremultipliedColor;
        case BatchVariant::DisplayOutput: return kDisplayOutput;
        case BatchVariant::ImpostorCutout: return kImpostorCutout;
        case BatchVariant::Count: break;
    }
    return kPlain;
}

}  // namespace

const resource::ShaderHandle& RenderFrame::batchVariantHandle(const std::vector<std::string>& features) {
    const std::string key = resource::ShaderParser::variantKey(features);
    auto it = batch_variants_.find(key);
    if (it == batch_variants_.end()) {
        it = batch_variants_.emplace(key, compileBatchVariant(features)).first;
    }
    return it->second;
}

u32 RenderFrame::batchProgram(BatchVariant variant) {
    const resource::ShaderHandle*& handle = batch_variant_handles_[static_cast<usize>(variant)];
    if (!handle) handle = &batchVariantHandle(batchVariantFeatures(variant));
    Shader* shader = resource_manager_.getShader(*handle);
    return shader ? shader->getProgramId() : 0;
}

u32 RenderFrame::batchProgram(const std::vector<std::string>& features) {
    Shader* shader = resource_manager_.getShader(batchVariantHandle(features));
    return shader ? shader->getProgramId() : 0;
}

bool RenderFrame::batchProgramFeatures(u32 program, std::vector<std::string>& features) const {
    for (const auto& [key, handle] : batch_variants_) {
        const Shader* shader = resource_manager_.getShader(handle);
        if (!shader || shader->getProgramId() != program) continue;
        for (size_t from = 0; from < key.size();) {
            const size_t bar = key.find('|', from);
            const size_t to = bar == std::string::npos ? key.size() : bar;
            features.push_back(key.substr(from, to - from));
            from = to + 1;
        }
        return true;
    }
    return false;
}

u32 RenderFrame::displayProgram(u32 program) {
    static const std::string kDisplay = "DISPLAY_OUTPUT";
    std::vector<std::string> features;
    if (!batchProgramFeatures(program, features) || std::ranges::find(features, kDisplay) != features.end()) return program;
    features.push_back(kDisplay);
    return batchProgram(features);
}

u32 RenderFrame::logarithmicBatchProgram(u32 program) {
    if (const auto it = logarithmic_batch_programs_.find(program); it != logarithmic_batch_programs_.end()) return it->second;
    std::vector<std::string> features;
    u32 variant = program;
    if (program != 0 && batchProgramFeatures(program, features)) {
        features.emplace_back("ES_LOG_SCENE_DEPTH");
        variant = batchProgram(features);
    }
    logarithmic_batch_programs_.emplace(program, variant);
    return variant;
}

u32 RenderFrame::premultipliedOutputProgram(u32 program) {
    static const std::string kOut = "PREMULTIPLY_OUTPUT", kPremultiplied = "PREMULTIPLIED_COLOR";
    if (auto it = premultiplied_programs_.find(program); it != premultiplied_programs_.end()) return it->second;
    std::vector<std::string> features;
    const bool found = batchProgramFeatures(program, features);
    // Not a batch variant (a material's own program, a plugin's), or one premultiplied already (a premultiplied-alpha source such
    // as a Spine page): drawn as it is.
    const auto has = [&](const std::string& f) { return std::find(features.begin(), features.end(), f) != features.end(); };
    u32 out = program;
    if (found && !has(kOut) && !has(kPremultiplied)) {
        features.push_back(kOut);
        out = batchProgram(features);
        if (out == 0) out = program;
    }
    premultiplied_programs_.emplace(program, out);
    return out;
}

resource::ShaderHandle RenderFrame::compileBatchVariant(const std::vector<std::string>& features) {
    // Assemble both stages of the batch `.esshader` for the preferred target with the requested features.
    const auto target = resource_manager_.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::BATCH);
    // LIT is a Lit-domain variant: the domain drives the lighting injection,
    // same path as Lit material shaders.
    if (std::find(features.begin(), features.end(), "LIT") != features.end()) {
        parsed.domain = "Lit";
    }
    resource::ShaderHandle handle = resource_manager_.createShaderWithBindings(
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", features, target),
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", features, target),
        {{0, "a_position"}, {1, "a_color"}, {2, "a_texCoord"}},
        resource_manager_.preferredShaderLanguage(), resource_manager_.deferLinks());

    Shader* shader = resource_manager_.getShader(handle);
    if (shader && shader->isValid()) {
        // After it links: at once, or (where shaders are not waited for) when a draw first needs it.
        // Sampler seeding is a GLSL concept; on WGSL the textures ride the bind group.
        if (shader->language() == GfxShaderLanguage::GLSL_ES300) shader->whenLinked([](Shader& s) {
            s.bind();
            // Bind the 8 multi-texture samplers to units 0..7 (per-program, set once).
            for (i32 i = 0; i < 8; ++i) {
                const std::string name = "u_textures[" + std::to_string(i) + "]";
                s.setUniform(name, i);
            }
            s.unbind();
        });
        return handle;
    }

    const std::string vk = resource::ShaderParser::variantKey(features);
    ES_LOG_ERROR("Failed to create batch shader variant '{}'", vk.empty() ? "default" : vk.c_str());
    return {};
}

}  // namespace esengine
