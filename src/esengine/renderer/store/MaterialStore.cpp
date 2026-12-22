// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MaterialStore.cpp
 * @brief   GPU-touching parts of MaterialStore (per-material UBO lifecycle + binding).
 */
#include "./MaterialStore.hpp"

#include "../../resource/ResourceManager.hpp"
#include "../rhi/GfxDevice.hpp"
#include "../rhi/GfxEnums.hpp"
#include "../rhi/Texture.hpp"
#include "./MaterialConstants.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../rhi/Shader.hpp"
#include "../../core/Log.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"

#include <algorithm>
#include <cstdlib>

namespace esengine {

MaterialStore::~MaterialStore() {
    clear();
    if (resources_) resources_->clearShaderRetiredCallback(this);
}

void MaterialStore::setResourceManager(resource::ResourceManager* resources) {
    if (resources_ == resources) return;
    if (resources_) { clear(); resources_->clearShaderRetiredCallback(this); }
    resources_ = resources;
    if (resources_) resources_->setShaderRetiredCallback(this, [](void* owner, resource::ShaderHandle shader) {
        static_cast<MaterialStore*>(owner)->forgetShader(shader);
    });
}

void MaterialStore::forgetShader(resource::ShaderHandle shader) {
    forgetLookups();
    reviseMaterialsOf(shader);
    layouts_.erase(shader.id());
    layout_uses_.reset();
    sources_.erase(shader.id());
    auto found = mesh_programs_.find(shader.id());
    if (found == mesh_programs_.end()) return;
    auto variants = std::move(found->second);
    mesh_programs_.erase(found);
    variant_sources_.erase(shader.id());
    releaseVariants(variants);
}

void MaterialStore::undefine(u32 materialId) {
    auto it = materials_.find(materialId);
    if (it == materials_.end()) return;
    if (it->second.ubo != BufferHandle::Invalid && device_) device_->deleteBuffer(it->second.ubo);
    forgetLookups();
    materials_.erase(it);
}

void MaterialStore::clear() {
    if (device_) {
        for (auto& [id, rec] : materials_) {
            if (rec.ubo != BufferHandle::Invalid) device_->deleteBuffer(rec.ubo);
        }
    }
    if (device_) for (const auto& [ubo, bytes] : through_ubos_) if (ubo != BufferHandle::Invalid) device_->deleteBuffer(ubo);
    through_ubos_.clear();
    forgetLookups();
    materials_.clear();
    layouts_.clear();
    layout_uses_.reset();
    sources_.clear();
    auto variants = std::move(mesh_programs_);
    mesh_programs_.clear();
    variant_sources_.clear();
    for (const auto& [source, programs] : variants) releaseVariants(programs);
}

bool MaterialStore::hasLayoutUse(LayoutUse use) const {
    if (!layout_uses_) {
        u8 uses = 0;
        for (const auto& entry : layouts_) {
            const auto& named = entry.second.named;
            if (named.sceneColor >= 0) uses |= static_cast<u8>(LayoutUse::SceneColor);
            if (named.screenColor >= 0) uses |= static_cast<u8>(LayoutUse::ScreenColor);
            if (entry.second.needsScenePicture(true)) uses |= static_cast<u8>(LayoutUse::ScenePicture);
            if (named.surfaceDepth >= 0) uses |= static_cast<u8>(LayoutUse::SurfaceDepth);
        }
        layout_uses_ = uses;
    }
    return (*layout_uses_ & static_cast<u8>(use)) != 0;
}

bool MaterialStore::hasSceneColorMaterial() const {
    if (!hasLayoutUse(LayoutUse::SceneColor)) return false;
    return std::any_of(materials_.begin(), materials_.end(), [this](const auto& item) {
        return usesSceneColor(item.first);
    });
}

bool MaterialStore::needsScenePicture(u32 materialId) const {
    const MaterialRecord* material = find(materialId);
    const MaterialUniformLayout* layout = material ? layoutFor(material->shaderRef) : nullptr;
    if (!layout) return false;
    const bool gated = layout->named.sceneDepthGate >= 0;
    const bool asked = gated ? usesSceneDepth(materialId) : layout->named.requiresSceneDepth;
    const bool canCaptureDepth = asked && device_ && device_->supportsFloatTargets();
    return layout->needsScenePicture(canCaptureDepth);
}

void MaterialStore::releaseVariants(const std::unordered_map<u64, resource::ShaderHandle>& variants) {
    if (!resources_) return;
    std::unordered_set<u32> released;
    for (const auto& [shape, handle] : variants) {
        if (released.insert(handle.id()).second) resources_->releaseShader(handle);
    }
}

u64 MaterialStore::sourceDigest(const std::string& vertex, const std::string& fragment) {
    u64 h = 1469598103934665603ull;
    const auto mix = [&h](const std::string& text) {
        for (const char c : text) { h ^= static_cast<unsigned char>(c); h *= 1099511628211ull; }
        h ^= 0xFFull; h *= 1099511628211ull;
    };
    mix(vertex);
    mix(fragment);
    return h;
}

namespace {
// A material that moves where its maps are read (the Model shader's Tiling, Offset and Rotation) has its cut-out read
// there too, by the depth programs that reproduce its coverage — or a tiled fence casts the shadow of an untiled one.
bool declaresUvTransform(const resource::ParsedShader& material) {
    for (const auto& p : material.properties) if (p.name == "u_uvTiling") return true;
    return false;
}

bool usesStrandShadowCoverage(const resource::ParsedShader& material) {
    if (std::ranges::find(material.features, "SHADOW_STRAND_COVERAGE") == material.features.end()) return false;
    using Type = resource::ShaderPropertyType;
    const auto declares = [&](const char* name, Type type) {
        return std::ranges::any_of(material.properties, [&](const auto& param) {
            return param.fromParam && param.name == name && param.type == type;
        });
    };
    return declares("u_coverageMap", Type::Texture) && declares("u_sharpen", Type::Float);
}

bool usesAlbedoShadowCoverage(const resource::ParsedShader& material) {
    return std::ranges::find(material.features, "SHADOW_ALBEDO_COVERAGE") != material.features.end();
}
}  // namespace

bool MaterialStore::hasStandardModelInputs(const MaterialRecord& material) const {
    if (material.standardModelRevision == material.revision) return material.standardModel;
    material.standardModelRevision = material.revision;
    material.standardModel = false;

    const auto* layout = layoutFor(material.shaderRef);
    if (!layout) return false;
    const auto& extensions = layout->named.modelExtensions;
    for (usize i = 0; i < extensions.size(); ++i) {
        const i32 index = extensions[i];
        if (index < 0 || layout->params[index].worldUnits != 0 ||
            paramValue(material, *layout, index) != (i == 0 ? 1.5f : 0.0f)) return false;
    }
    const i32 sheen = layout->named.modelSheenColor;
    if (sheen < 0 || layout->params[sheen].arity < 3 || layout->params[sheen].worldUnits != 0) return false;
    for (u32 component = 0; component < 3; ++component) {
        if (paramValue(material, *layout, sheen, component) != 0.0f) return false;
    }
    material.standardModel = true;
    return true;
}

/// Where a shape says what its draws cover (FogCovers), below the shape bits meshProgram starts at.
static constexpr u64 fogCoversBits(FogCovers covers) { return static_cast<u64>(covers) << 20; }

/// Whether a Model material shades as its base colour, its roughness and a dielectric's reflection alone: no metal, glow or occlusion, no
/// roughness from a map, and rough enough that the normal map it may have would show in nothing but that reflection, which is faint.
bool MaterialStore::plainRoughDielectric(const MaterialRecord& material, const MaterialUniformLayout& layout) const {
    const auto value = [&](const char* name, u32 component = 0) -> std::optional<f32> {
        for (usize i = 0; i < layout.params.size(); ++i) {
            if (layout.params[i].name == name) return paramValue(material, layout, static_cast<i32>(i), component);
        }
        return std::nullopt;
    };
    const auto mapped = [&](const char* name) {
        const auto* slot = layout.findTexture(name);
        const auto* bound = slot ? material.textures.find(slot->unit) : nullptr;
        return bound && bound->texture.isValid();
    };
    constexpr f32 kRough = 0.6f;
    if (value("u_metallic") != 0.0f || value("u_subsurface") != 0.0f || mapped("u_metallicRoughnessMap")) return false;
    if (mapped("u_normalMap") && value("u_normalScale") != 0.0f && value("u_roughness").value_or(0.0f) < kRough) return false;
    if (mapped("u_occlusionMap") && value("u_occlusionStrength") != 0.0f) return false;
    for (u32 k = 0; k < 3; ++k) {
        if (value("u_emissive", k) != 0.0f) return false;
    }
    return value("u_roughness").has_value();
}

u32 MaterialStore::materialSwitches(const MaterialRecord& material) const {
    if (material.switchesRevision == material.revision) return material.switches;
    material.switchesRevision = material.revision;
    u32 out = 0;
    if (const auto* layout = layoutFor(material.shaderRef)) {
        const auto zero = [&](i32 param) { return param >= 0 && paramValue(material, *layout, param) <= 0.0f; };
        if ((layout->named.coverage < 0 || zero(layout->named.coverage)) && (layout->named.nearFade < 0 || zero(layout->named.nearFade))) {
            out |= SolidCoverage;
        }
        if (zero(layout->named.detailSize)) out |= NoDetail;
        if (zero(layout->named.wetness)) out |= NoWetness;
        if ((out & (SolidCoverage | NoDetail | NoWetness)) == (SolidCoverage | NoDetail | NoWetness) && hasStandardModelInputs(material)
            && plainRoughDielectric(material, *layout)) out |= BakedSimple;
    }
    material.switches = out;
    return out;
}

bool MaterialStore::hasSolidCoverage(const MaterialRecord& material) const {
    return (materialSwitches(material) & SolidCoverage) != 0;
}

u32 MaterialStore::meshProgram(u32 materialId, resource::ResourceManager& resources,
                               bool withNormals, bool skinned, bool envMapped,
                               bool lightmapped, bool gbuffer, bool tangents, bool tipPass, bool opaque, bool surfaceOnly,
                               bool build, bool outlinePass, MeshSceneLighting lighting, bool uv1) const {
    const MaterialRecord* rec = find(materialId);
    if (!rec || !rec->shaderRef.isValid()) return 0;
    const u32 shaderId = rec->shaderRef.id();
    // The surface pass's program writes the G-buffer and nothing lit: one for a shader that writes no G-buffer would write nothing.
    if (surfaceOnly) gbuffer = true;
    // Only for a shader that has something to write: one that never mentions the feature would
    // compile the same program twice and then be declared to write an output it does not have.
    bool albedo = false;
    bool direct = false;
    const auto src = sources_.find(shaderId);
    if (gbuffer || lighting_direct_ || opaque) {
        gbuffer = gbuffer && src != sources_.end() && src->second.mentionsGbuffer;
        albedo = gbuffer && src->second.writesAlbedo;
        if (surfaceOnly && !gbuffer) return 0;
        direct = lighting_direct_ && src != sources_.end() && src->second.takesLight;
        // An unblended draw writes its alpha straight into the frame, where the sky reads it as coverage: a shader that
        // says what an opaque surface's alpha is gets a program for it, and one that does not keeps sharing the blended one.
        opaque = opaque && src != sources_.end() && src->second.mentionsOpaque;
    }
    // Keyed by shader AND vertex shape: a layout may not declare an attribute its
    // shader ignores, so geometry with normals — or posed by bones — needs its own.
    u64 shape = (withNormals ? (1ull << 32) : 0ull)
                    | (skinned ? (1ull << 33) : 0ull)
                    | (envMapped ? (1ull << 34) : 0ull)
                    | (lightmapped ? (1ull << 36) : 0ull)
                    | (gbuffer ? (1ull << 38) : 0ull)
                    | (tangents && withNormals ? (1ull << 39) : 0ull)
                    | (tipPass ? (1ull << 40) : 0ull)
                    | (direct ? (1ull << 42) : 0ull)
                    | (opaque ? (1ull << 43) : 0ull)
                    | (surfaceOnly ? (1ull << 44) : 0ull)
                    | (outlinePass ? (1ull << 45) : 0ull);
    // A second uv the mesh carries but reads no bake through (a skinned mesh's), for a vertex hook that reads it.
    constexpr u64 uv1Bit = 1ull << 46;
    if (uv1 && !lightmapped && src != sources_.end() && src->second.readsUv1) shape |= uv1Bit;
    constexpr u64 noAtlasBit = 1ull << 51;
    constexpr u64 noWaterSunBit = 1ull << 52;
    constexpr u64 directionalOnlyBit = 1ull << 53;
    constexpr u64 mobileBit = 1ull << 54;
    constexpr u64 noDistanceFogBit = 1ull << 55;
    // An opaque draw of a material that cuts and fades nothing: its program has no discard (hasSolidCoverage).
    constexpr u64 solidBit = 1ull << 56;
    if (opaque && !surfaceOnly && src != sources_.end() && src->second.mentionsSolid && hasSolidCoverage(*rec)) shape |= solidBit;
    // A part of the surface its parameters turn off, out of the program (materialSwitches). Not for the G-buffer's surface pass,
    // which draws what the colour pass shades.
    constexpr u64 noDetailBit = 1ull << 57;
    constexpr u64 noWetnessBit = 1ull << 58;
    if (!surfaceOnly && src != sources_.end()) {
        const u32 switches = materialSwitches(*rec);
        if (src->second.mentionsNoDetail && (switches & NoDetail)) shape |= noDetailBit;
        if (src->second.mentionsNoWetness && (switches & NoWetness)) shape |= noWetnessBit;
    }
    // Both lighting headers have the small-GPU composition.
    const bool mobile = !surfaceOnly && direct && lighting_mobile_ && src != sources_.end() && src->second.takesLight;
    if (mobile) shape |= mobileBit;
    if (!surfaceOnly && src != sources_.end() && src->second.takesLight
        && resources.preferredShaderLanguage() == GfxShaderLanguage::GLSL_ES300) {
        // Chosen by this frame's lights, every frame: both programs stay made once made, so a light that comes and goes
        // links each once. (Only GLSL's lighting header has these switches.)
        if (!lighting.waterSun) shape |= noWaterSunBit;
        if (!lighting.positionalLights) shape |= directionalOnlyBit;
        if (lighting.fog == SceneFogDraw::None) shape |= noDistanceFogBit;
        // The full program already handles an empty atlas. Keep using it once compiled,
        // so switching off the last shadow caster never starts a second link.
        if (!lighting.shadowAtlas) {
            const auto bucket = mesh_programs_.find(shaderId);
            if (bucket == mesh_programs_.end() || !bucket->second.contains(shape)) shape |= noAtlasBit;
        }
    }
    constexpr u64 heightFogVertexBit = 1ull << 48;
    constexpr u64 heightFogPixelBit = 1ull << 60;
    const auto language = resources.preferredShaderLanguage();
    const bool heightFog = !surfaceOnly && (lighting.fog == SceneFogDraw::HeightVertex || lighting.fog == SceneFogDraw::HeightPixel);
    if (heightFog) {
        shape |= lighting.fog == SceneFogDraw::HeightVertex ? heightFogVertexBit : heightFogPixelBit;
        if (language == GfxShaderLanguage::WGSL) shape |= fogCoversBits(lighting.fogCovers);
    }
    constexpr u64 noDirectLightBit = 1ull << 59;
    constexpr u64 bakedSimpleBit = 1ull << 49;
    constexpr u64 standardBit = 1ull << 47;
    const auto programForShape = [&](u64 programShape, bool create) -> u32 {
        // The feature strings are only assembled on a cache miss.
        if (const auto bucket = mesh_programs_.find(shaderId); bucket != mesh_programs_.end()) {
            if (const auto hit = bucket->second.find(programShape); hit != bucket->second.end()) {
                const Shader* shader = resources.getShader(hit->second);
                const u32 cached = shader ? shader->getProgramId() : 0;
                if (gbuffer && cached != 0) markGBufferProgram(cached, albedo);
                return cached;
            }
        }
        if (!create) return 0;
        std::vector<std::string> features{ "MESH" };
        if (withNormals) features.push_back("MESH_NORMALS");
        if (skinned) features.push_back("SKINNED");
        if (lightmapped) features.push_back("MESH_LIGHTMAP");
        if (programShape & uv1Bit) features.push_back("MESH_UV1");
        if (tangents && withNormals) features.push_back("MESH_TANGENTS");
        // Resident meshes carry the shadow atlas and reflection on units 2 and 3.
        // Their world position also lets the positional lights measure in space.
        features.push_back("ES_RECEIVE_SHADOW");
        if (envMapped) features.push_back("ES_ENV_MAP");
        features.push_back("ES_SURFACE_3D");
        if (gbuffer) features.push_back("ES_GBUFFER");
        if (surfaceOnly) features.push_back("ES_SURFACE_ONLY");
        if (tipPass) features.push_back("ES_TIP_PASS");
        if (outlinePass) features.push_back("ES_OUTLINE_PASS");
        if (direct) features.push_back("ES_LIGHT_DIRECT");
        if (opaque) features.push_back("ES_OPAQUE");
        if (programShape & noAtlasBit) features.push_back("ES_NO_SHADOW_ATLAS");
        if (programShape & noWaterSunBit) features.push_back("ES_NO_WATER_SUN");
        if (programShape & directionalOnlyBit) features.push_back("ES_DIRECTIONAL_LIGHTS_ONLY");
        if (programShape & noDistanceFogBit) features.push_back("ES_NO_DISTANCE_FOG");
        if (heightFog) pushHeightFogFeatures(features, lighting.fog, lighting.fogCovers, language);
        if (programShape & mobileBit) features.push_back("ES_LIGHT_MOBILE");
        if (programShape & noDirectLightBit) features.push_back("ES_NO_DIRECT_LIGHT");
        if (programShape & bakedSimpleBit) features.push_back("ES_BAKED_SIMPLE");
        if (programShape & solidBit) features.push_back("ES_SOLID");
        if (programShape & noDetailBit) features.push_back("ES_NO_DETAIL");
        if (programShape & noWetnessBit) features.push_back("ES_NO_WETNESS");
        if (programShape & standardBit) features.push_back("ES_MODEL_STANDARD");
        const u32 program = variantForShader(shaderId, resources, programShape, std::move(features), "resident geometry", 0);
        if (gbuffer && program != 0) markGBufferProgram(program, albedo);
        return program;
    };

    if (mobile && !lighting.directLight) {
        const u64 unlit = shape | noDirectLightBit;
        // Its colour and its bake; until that has linked, whichever of the fuller two is made draws the same picture but for the normal map.
        const bool simple = lighting.simpleBaked && lightmapped && withNormals && opaque && !gbuffer && !tipPass && !outlinePass
            && src->second.mentionsBakedSimple && (materialSwitches(*rec) & BakedSimple);
        const u32 made = programForShape(simple ? unlit | bakedSimpleBit : unlit, build);
        if (!device_ || (made != 0 && device_->programReady(ShaderHandle{made}))) return made;
        if (simple) {
            const u32 whole = programForShape(unlit, false);
            if (whole != 0 && device_->programReady(ShaderHandle{whole})) return whole;
        }
        const u32 full = programForShape(shape, false);
        return full != 0 && device_->programReady(ShaderHandle{full}) ? full : made;
    }
    if (!device_ || surfaceOnly || src == sources_.end() || !src->second.standardModel || !hasStandardModelInputs(*rec)) {
        return programForShape(shape, build);
    }
    const u64 standardShape = shape | standardBit;
    const u32 standard = programForShape(standardShape, false);
    if (standard != 0 && device_->programReady(ShaderHandle{standard})) return standard;

    // Start the optional variant only once the general program can draw while it links.
    const u32 general = programForShape(shape, build);
    if (standard == 0 && general != 0 && build && device_->programReady(ShaderHandle{general})) {
        const u32 warming = programForShape(standardShape, true);
        if (warming != 0 && device_->programReady(ShaderHandle{warming})) return warming;
    }
    return general;
}

u32 MaterialStore::depthProgram(u32 materialId, resource::ResourceManager& resources,
                                 bool withNormals, bool skinned, bool tangents, bool withUv1, bool scenePrepass) const {
    const MaterialRecord* rec = find(materialId);
    if (!rec || !rec->shaderRef.isValid()) return 0;
    const u64 shape = (1ull << 37) | (withNormals ? (1ull << 32) : 0ull) | (skinned ? (1ull << 33) : 0ull)
                    | (withUv1 ? (1ull << 36) : 0ull)
                    | (tangents && withNormals ? (1ull << 39) : 0ull) | (scenePrepass ? (1ull << 49) : 0ull);
    auto& variants = mesh_programs_[rec->shaderRef.id()];
    auto cached = variants.find(shape);
    if (cached != variants.end()) {
        const Shader* shader = resources.getShader(cached->second);
        return shader ? shader->getProgramId() : 0;
    }
    auto src = sources_.find(rec->shaderRef.id());
    if (src == sources_.end()) {
        variants[shape] = {};
        return 0;
    }

    // The engine's mesh depth shader, handed the material's hook and the block it reads. The
    // material's own fragment is not used: a shadow map wants depth, not colour.
    const resource::ParsedShader material = resource::ShaderParser::parse(src->second.source);
    resource::ParsedShader depth = resource::ShaderParser::parse(ShaderEmbeds::MESH);
    const bool hooked = !material.vertexHook.empty();
    const bool cutout = material.coverageParam == "u_alphaCutoff";
    if (!material.valid || !depth.valid || (!hooked && !cutout)) {
        variants[shape] = {};
        return 0;
    }
    depth.properties = material.properties;
    depth.materialBlockSize = material.materialBlockSize;
    depth.vertexHook = material.vertexHook;
    depth.wgslVertexHook = material.wgslVertexHook;
    if (std::ranges::find(material.features, "ES_VERTEX_WORLD_POSITION") != material.features.end()) {
        depth.features.emplace_back("ES_VERTEX_WORLD_POSITION");
    }

    std::vector<std::string> features;
    if (withNormals) features.emplace_back("MESH_NORMALS");
    // A depth pass has no use for a tangent frame, and the vertex stage of SHADOW_DEPTH does not write the varying the fragment prelude would then read.
    // The variant is still keyed by `tangents` so a mesh with and without them keeps its own program.
    if (skinned) features.emplace_back("SKINNED");
    features.emplace_back(scenePrepass ? "ES_SCENE_DEPTH" : "SHADOW_DEPTH");
    // A material that thins out close to the eye leaves the same pixels out of the scene's depth; a shadow map keeps them.
    if (scenePrepass && std::ranges::find(material.features, "ES_NEAR_FADE") != material.features.end()) {
        features.emplace_back("ES_NEAR_FADE");
    }
    if (hooked) {
        features.emplace_back("ES_MATERIAL_VERTEX");
        if (withUv1) features.emplace_back("MESH_UV1");
        // The hook places the same vertices in the color, scene depth and shadow passes.
        // Keep the material switches enabled for that hook while the depth pass selects its own engine features.
        const auto enabled = resource::ShaderParser::splitFeatures(src->second.features);
        for (const auto& toggle : material.switches) {
            if (std::ranges::find(enabled, toggle.name) != enabled.end()) features.push_back(toggle.name);
        }
    }
    if (cutout) {
        features.emplace_back("SHADOW_ALPHA");
        if (usesAlbedoShadowCoverage(material)) {
            features.emplace_back("SHADOW_ALBEDO_COVERAGE");
        }
        if (declaresUvTransform(material)) features.emplace_back("ES_UV_TRANSFORM");
        // An authored feature declares that this shader multiplies coverage by its tint.
        // Keep the implicit rule for older copies of Model.
        const bool tintedCutout = material.name == "Model"
            || std::ranges::find(material.features, "SHADOW_TINT_ALPHA") != material.features.end();
        if (tintedCutout && std::ranges::any_of(material.properties, [](const auto& param) {
            using Type = resource::ShaderPropertyType;
            return param.fromParam && param.name == "u_tint" && (param.type == Type::Color || param.type == Type::Vec4);
        })) features.emplace_back("SHADOW_TINT_ALPHA");
        if (usesStrandShadowCoverage(material)) features.emplace_back("SHADOW_STRAND_COVERAGE");
    }
    const auto target = resources.preferredShaderTarget();
    const std::string vert = resource::ShaderParser::assembleStage(depth, resource::ShaderStage::Vertex, "", features, target);
    const std::string frag = resource::ShaderParser::assembleStage(depth, resource::ShaderStage::Fragment, "", features, target);
    if (vert.empty() || frag.empty()) {
        ES_LOG_WARN("MaterialStore: no depth program for material {} (stage assembly failed)", materialId);
        variants[shape] = {};
        return 0;
    }
    // Deferred: the program is waited for by the first draw that uses it, so the programs a frame asks for together compile together.
    resource::ShaderHandle handle = resources.createShaderWithBindings(vert, frag, {}, resources.preferredShaderLanguage(), /*deferLink=*/true);
    Shader* shader = resources.getShader(handle);
    if (!shader || !shader->isValid()) {
        resources.releaseShader(handle);
        variants[shape] = {};
        return 0;
    }
    // The samplers the hook reads (the terrain's height pages) sit on the units the material declares them on; a program left unseeded reads unit 0.
    seedSamplers(*shader, material);
    const u32 program = shader->getProgramId();
    variants[shape] = handle;
    return program;
}

u32 MaterialStore::prepassCoverageProgram(u32 materialId, resource::ResourceManager& resources,
                                          bool withNormals, bool skinned, bool tangents) const {
    const MaterialRecord* rec = find(materialId);
    if (!rec || !rec->shaderRef.isValid()) return 0;
    const u64 shape = (1ull << 41) | (withNormals ? (1ull << 32) : 0ull) | (skinned ? (1ull << 33) : 0ull)
                    | (tangents && withNormals ? (1ull << 39) : 0ull);
    return prepassCoverageVariant(rec->shaderRef.id(), resources, shape, false);
}

u32 MaterialStore::prepassCoverageVariant(u32 shaderId, resource::ResourceManager& resources, u64 shape, bool sampleMask) const {
    auto& variants = mesh_programs_[shaderId];
    auto cached = variants.find(shape);
    if (cached != variants.end()) {
        const Shader* shader = resources.getShader(cached->second);
        return shader ? shader->getProgramId() : 0;
    }
    auto src = sources_.find(shaderId);
    if (src == sources_.end()) {
        variants[shape] = {};
        return 0;
    }
    const resource::ParsedShader material = resource::ShaderParser::parse(src->second.source);
    resource::ParsedShader depth = resource::ShaderParser::parse(ShaderEmbeds::MESH);
    // The Model shader's coverage is what the depth fragment reproduces, and a hook would move vertices the colour pass moves its own way.
    if (!material.valid || !depth.valid || material.name != "Model" || material.coverageParam != "u_alphaCutoff" || !material.vertexHook.empty()) {
        variants[shape] = {};
        return 0;
    }
    depth.properties = material.properties;
    depth.materialBlockSize = material.materialBlockSize;

    std::vector<std::string> features;
    if (shape & (1ull << 32)) features.emplace_back("MESH_NORMALS");
    if (shape & (1ull << 33)) features.emplace_back("SKINNED");
    features.emplace_back("ES_SCENE_DEPTH");
    features.emplace_back("PREPASS_COVERAGE");
    if (std::ranges::find(material.features, "ES_NEAR_FADE") != material.features.end()) features.emplace_back("ES_NEAR_FADE");
    if (declaresUvTransform(material)) features.emplace_back("ES_UV_TRANSFORM");
    const auto target = resources.preferredShaderTarget();
    const std::string vert = resource::ShaderParser::assembleStage(depth, resource::ShaderStage::Vertex, "", features, target);
    std::string frag = resource::ShaderParser::assembleStage(depth, resource::ShaderStage::Fragment, "", features, target);
    if (sampleMask && !frag.empty()) {
        frag = resource::ShaderParser::wrapFragmentOutput(frag, target, false, false, device_->maxSamples());
    }
    if (vert.empty() || frag.empty()) {
        ES_LOG_WARN("MaterialStore: no prepass program for shader {} (stage assembly failed)", shaderId);
        variants[shape] = {};
        return 0;
    }
    resource::ShaderHandle handle = resources.createShaderWithBindings(vert, frag, {}, resources.preferredShaderLanguage(), /*deferLink=*/true);
    Shader* shader = resources.getShader(handle);
    if (!shader || !shader->isValid()) {
        resources.releaseShader(handle);
        variants[shape] = {};
        return 0;
    }
    const u32 program = shader->getProgramId();
    variants[shape] = handle;
    if (!sampleMask) program_origins_[program] = ProgramOrigin{shaderId, shape, {}};
    return program;
}

u32 MaterialStore::logarithmicDepthProgram(u32 program) const {
    const auto found = program_origins_.find(program);
    if (!resources_ || found == program_origins_.end()) return 0;
    ProgramOrigin origin = found->second;
    // These depth-only programs were generated from the mesh template, not from the material fragment.
    if (origin.shape & ((1ull << 37) | (1ull << 41))) return 0;
    const auto source = sources_.find(origin.shaderId);
    if (source == sources_.end() || !source->second.optionalSceneDepth) return 0;
    if (std::ranges::find(origin.extra, "ES_LOG_SCENE_DEPTH") == origin.extra.end()) {
        origin.extra.emplace_back("ES_LOG_SCENE_DEPTH");
    }
    constexpr u64 logarithmicShape = 1ull << 50;
    const u32 alternate = variantForShader(origin.shaderId, *resources_, origin.shape | logarithmicShape,
                                           std::move(origin.extra), "logarithmic scene depth", 0);
    const auto variant = program_origins_.find(alternate);
    if (variant == program_origins_.end() || !variant->second.fragmentDepth.value_or(false)) return 0;
    if (programWritesGBuffer(program)) markGBufferProgram(alternate, programWritesAlbedo(program));
    return alternate;
}

u32 MaterialStore::particleProgram(u32 materialId, resource::ResourceManager& resources, SceneFogDraw fog, FogCovers covers) const {
    std::vector<std::string> features{ "PARTICLE" };
    u64 shape = 1ull << 35;
    // A GLSL one always can (ShaderParser's sceneFogOf), so it is one program with a fog and without.
    if (fog == SceneFogDraw::HeightVertex && resources.preferredShaderLanguage() == GfxShaderLanguage::WGSL) {
        pushHeightFogFeatures(features, fog, covers, GfxShaderLanguage::WGSL);
        shape |= (1ull << 48) | fogCoversBits(covers);
    }
    return variantProgram(materialId, resources, shape, std::move(features), "particles");
}

u32 MaterialStore::variantProgram(u32 materialId, resource::ResourceManager& resources,
                                  u64 shape, std::vector<std::string> extraFeatures,
                                  const char* what) const {
    const MaterialRecord* rec = find(materialId);
    if (!rec || !rec->shaderRef.isValid()) return 0;
    return variantForShader(rec->shaderRef.id(), resources, shape, std::move(extraFeatures), what, 0);
}

u32 MaterialStore::wrappedMaterialProgram(u32 programId, u32 wrap) const {
    if (programId == 0 || !resources_ || wrap == 0) return programId;
    const u64 key = (static_cast<u64>(programId) << 3) | wrap;
    if (const auto hit = wrapped_programs_.find(key); hit != wrapped_programs_.end()) return hit->second;
    // Which material shader it is: a variant this store made, or a shader's own program.
    ProgramOrigin origin{ 0, 0, {} };
    if (const auto known = program_origins_.find(programId); known != program_origins_.end()) {
        origin = known->second;
    } else {
        for (const auto& [id, source] : sources_) {
            const Shader* shader = resources_->getShader(resource::ShaderHandle(id));
            if (shader && shader->getProgramId() == programId) { origin.shaderId = id; break; }
        }
    }
    u32 out = programId;
    if (origin.shaderId != 0) {
        // Output transforms take bits 61–63, above every program shape bit (meshProgram's reach 60): sharing a bit made a
        // wrapped variant's key the plain program's, so a directional-only cut-out was drawn without its sample coverage.
        // A transform adds to the original shape, including when the source is an outline.
        constexpr u32 outputTransformShift = 61;
        const bool sampleMask = (wrap & WRAP_SAMPLE_COVERAGE) != 0;
        const u64 shape = origin.shape | (static_cast<u64>(wrap) << outputTransformShift);
        const u32 twin = sampleMask && (origin.shape & (1ull << 41))
            ? prepassCoverageVariant(origin.shaderId, *resources_, shape, true)
            : variantForShader(origin.shaderId, *resources_, shape, origin.extra,
                               sampleMask ? "sample coverage" : wrap & WRAP_SOFT_CLIP ? "soft-clipped" : "premultiplied", wrap);
        if (twin != 0) out = twin;
    }
    wrapped_programs_[key] = out;
    return out;
}

u32 MaterialStore::variantForShader(u32 shaderId, resource::ResourceManager& resources, u64 shape,
                                    std::vector<std::string> extraFeatures, const char* what, u32 wrap) const {
    const bool premultiply = wrap != 0;
    const std::vector<std::string> extraAsked = extraFeatures;
    auto& variants = mesh_programs_[shaderId];
    auto cached = variants.find(shape);
    if (cached != variants.end()) {
        const Shader* shader = resources.getShader(cached->second);
        const u32 program = shader ? shader->getProgramId() : 0;
        if (program != 0 && !premultiply) program_origins_.try_emplace(program, ProgramOrigin{ shaderId, shape, extraAsked });
        return program;
    }

    auto src = sources_.find(shaderId);
    if (src == sources_.end()) {
        variants[shape] = {};
        return 0;
    }

    // The SAME source and features plus this vertex source's: the author's
    // fragment is untouched and only the engine's vertex stage changes, which is
    // what makes this one material rather than two that must be kept in step.
    resource::ParsedShader parsed = resource::ShaderParser::parse(src->second.source);
    std::vector<std::string> features = resource::ShaderParser::splitFeatures(src->second.features);
    // A particle shader that declares PARTICLE_WORLD is lit as a thing in the world: its particle variant carries a world position and
    // a normal (the way to the eye), which is what the lit path of a fragment stage reads under MESH_NORMALS. One that does not is the
    // flat quad a 2D scene lights by its layer, as it always was.
    const bool particle = std::find(extraFeatures.begin(), extraFeatures.end(), "PARTICLE") != extraFeatures.end();
    if (particle && std::find(parsed.features.begin(), parsed.features.end(), "PARTICLE_WORLD") != parsed.features.end()
        && std::find(features.begin(), features.end(), "MESH_NORMALS") == features.end()) {
        features.push_back("MESH_NORMALS");
    }
    for (auto& f : extraFeatures) features.push_back(std::move(f));
    const auto target = resources.preferredShaderTarget();
    features = resource::ShaderParser::featuresRead(parsed, features, target);
    const std::string vert = resource::ShaderParser::assembleStage(
        parsed, resource::ShaderStage::Vertex, "", features, target);
    std::string frag = resource::ShaderParser::assembleStage(
        parsed, resource::ShaderStage::Fragment, "", features, target);
    if (wrap != 0 && !frag.empty()) {
        const u32 coverageSamples = (wrap & WRAP_SAMPLE_COVERAGE) ? device_->maxSamples() : 0;
        frag = resource::ShaderParser::wrapFragmentOutput(
            frag, target, (wrap & WRAP_PREMULTIPLY) != 0, (wrap & WRAP_SOFT_CLIP) != 0, coverageSamples);
        if (frag.empty()) {
            if (wrap & WRAP_SOFT_CLIP) {
                ES_LOG_WARN("MaterialStore: shader {} has no fragment entry and colour output to wrap; under a soft UI mask it is cut "
                            "at the mask's box, not faded", shaderId);
            } else if (coverageSamples == 0) {
                ES_LOG_WARN("MaterialStore: shader {} has no fragment entry and colour output to premultiply; drawn under Multiply or "
                            "Screen it must put out rgb * a itself", shaderId);
            }
            variants[shape] = {};
            return 0;
        }
    }
    // Only a shader whose vertex stage is the ENGINE's can be retargeted: one that
    // writes its own decides how a vertex reaches clip space, and adding MESH to it
    // would compile a program that still ignores the per-object transform. A premultiplied twin retargets nothing.
    if (!parsed.vertexIsCanonical && !(premultiply && extraAsked.empty())) {
        ES_LOG_WARN("MaterialStore: shader {} writes its own vertex stage, so it cannot draw "
                    "{} (only a shader on the engine's vertex stage can)", shaderId, what);
        variants[shape] = {};
        return 0;
    }
    // A full WGSL vertex twin is a translation of the BATCH vertex stage, frozen
    // into the file: compiled for this source it reads attributes the layout does
    // not have, and the device rejects the pipeline.
    const auto fullVertex = parsed.wgslStageFull.find(resource::ShaderStage::Vertex);
    if (target == resource::ShaderTargetLanguage::WGSL
        && fullVertex != parsed.wgslStageFull.end() && fullVertex->second && !(premultiply && extraAsked.empty())) {
        ES_LOG_WARN("MaterialStore: shader {} carries a generated WGSL vertex stage, so it "
                    "cannot draw {} — regenerate its twin", shaderId, what);
        variants[shape] = {};
        return 0;
    }
    if (!parsed.valid || vert.empty() || frag.empty()) {
        ES_LOG_WARN("MaterialStore: no {} variant for shader {} ({})",
                    what, shaderId, parsed.valid ? "stage assembly failed" : parsed.errorMessage);
        variants[shape] = {};
        return 0;
    }

    const u64 text = sourceDigest(vert, frag);
    auto& same = variant_sources_[shaderId];
    if (const auto twin = same.find(text); twin != same.end()) {
        if (const Shader* shader = resources.getShader(twin->second)) {
            variants[shape] = twin->second;
            return shader->getProgramId();
        }
    }
    resource::ShaderHandle handle = resources.createShader(vert, frag, /*rewriteLoose=*/false,
                                                           resources.preferredShaderLanguage(), /*deferLink=*/true);
    Shader* shader = resources.getShader(handle);
    if (!shader || !shader->isValid()) {
        resources.releaseShader(handle);
        variants[shape] = {};
        return 0;
    }
    seedSamplers(*shader, parsed);
    const u32 program = shader->getProgramId();
    if (target == resource::ShaderTargetLanguage::WGSL && frag.find("fn es_sceneMaterialFragment(") != std::string::npos) markHeightFogProgram(program);
    variants[shape] = handle;
    same[text] = handle;
    if (!premultiply) {
        const auto fragmentDepth = src->second.optionalSceneDepth
            ? std::optional{resource::ShaderParser::fragmentWritesDepth(frag, target, features)} : std::nullopt;
        program_origins_[program] = ProgramOrigin{ shaderId, shape, extraAsked, fragmentDepth };
    }
    return program;
}

namespace {

/// Float component count for a std140 param type (textures have no block slot).
u32 paramArity(resource::ShaderPropertyType t) {
    using PT = resource::ShaderPropertyType;
    switch (t) {
        case PT::Float: case PT::Int: return 1;
        case PT::Vec2: return 2;
        case PT::Vec3: return 3;
        case PT::Vec4: case PT::Color: return 4;
        default: return 0;
    }
}

}  // namespace

MaterialUniformLayout MaterialStore::layoutOf(const resource::ParsedShader& parsed) {
    MaterialUniformLayout layout;
    layout.blockSize = parsed.materialBlockSize;
    layout.coverageParam = parsed.coverageParam;
    layout.tipParam = parsed.tipParam;
    layout.outlineParam = parsed.outlineParam;
    layout.sceneDepthParam = parsed.sceneDepthParam;
    layout.hairShadowParam = parsed.hairShadowParam;
    layout.usesGBuffer = parsed.usesGBuffer;
    if (parsed.domain == "PostProcess") {
        const auto glsl = parsed.stages.find(resource::ShaderStage::Fragment);
        const auto wgsl = parsed.wgslStages.find(resource::ShaderStage::Fragment);
        // Injected WGSL calls a texture by its unit. Full shaders can declare
        // the depth texture with an authored name.
        static const std::string wgslDepthName = "t" + std::to_string(kSceneDepthUnit);
        layout.readsSceneDepth = (glsl != parsed.stages.end() && glsl->second.find("u_sceneDepth") != std::string::npos) ||
            (wgsl != parsed.wgslStages.end() && (wgsl->second.find("texture_depth_2d") != std::string::npos ||
                                               wgsl->second.find(wgslDepthName) != std::string::npos));
        layout.readsLogarithmicSceneDepth = std::ranges::find(parsed.features, "ES_LOG_SCENE_DEPTH") != parsed.features.end();
    }
    layout.usesLights = parsed.usesLights;
    layout.unlit = parsed.domain == "Unlit" && !parsed.usesLights;
    layout.highPrecision = parsed.highPrecision;
    layout.lightOnly = parsed.lightOnly;
    layout.name = parsed.name;
    layout.vertexBounds = parsed.vertexBounds;
    layout.depthUsesFrameState = std::ranges::find(parsed.features, "ES_DEPTH_USES_FRAME_STATE") != parsed.features.end();
    layout.vertexHook = !parsed.vertexHook.empty();
    for (const auto& p : parsed.properties) {
        if (!p.fromParam) continue;
        if (p.type == resource::ShaderPropertyType::Texture) {
            if (p.textureUnit >= 0) {
                // Resolve the param's `default(<name>)` to a built-in default texture, bound when
                // a material leaves the param unset.
                layout.textures.push_back({ p.name, static_cast<u32>(p.textureUnit),
                                            materialDefaultByName(p.defaultValue), p.layered });
            }
        } else if (p.std140Offset >= 0) {
            MaterialParamSlot slot{ p.name, static_cast<u32>(p.std140Offset), paramArity(p.type) };
            slot.worldUnits = p.worldUnits;
            // default(a,b,c,d) csv -> the slot's initial block value.
            // A trailing comma ends the list, as a stream's getline would: no empty last field.
            usize at = 0;
            for (u32 i = 0; i < slot.arity && at < p.defaultValue.size(); ++i) {
                usize comma = p.defaultValue.find(',', at);
                if (comma == std::string::npos) comma = p.defaultValue.size();
                slot.defaults[i] = std::strtof(p.defaultValue.substr(at, comma - at).c_str(), nullptr);
                at = comma + 1;
            }
            layout.params.push_back(slot);
        }
    }
    for (const auto& name : parsed.depthInputs) {
        const auto* input = layout.findTexture(name);
        if (!input) {
            layout.depthInputUnits.clear();
            break;
        }
        layout.depthInputUnits.push_back(input->unit);
        layout.depthReadsRainCover |= layout.vertexHook && input->name == "u_rainCover";
    }
    // Match the fragment's sampler precedence when tracking cached depth.
    const char* name = usesAlbedoShadowCoverage(parsed) ? "u_albedo"
        : usesStrandShadowCoverage(parsed) ? "u_coverageMap" : nullptr;
    if (name) {
        if (const auto* coverage = layout.findTexture(name)) {
            layout.shadowCoverageUnit = static_cast<i32>(coverage->unit);
        }
    }
    return layout;
}


void MaterialStore::seedSamplers(Shader& shader, const resource::ParsedShader& parsed) {
    if (shader.language() != GfxShaderLanguage::GLSL_ES300) return;
    std::vector<std::pair<std::string, i32>> seeds;
    for (const auto& p : parsed.properties) {
        if (p.fromParam && p.type == resource::ShaderPropertyType::Texture && p.textureUnit >= 0) {
            seeds.emplace_back(p.name, static_cast<i32>(p.textureUnit));
        }
    }
    // After the program links, which for one made with deferLink is when something first needs it. Every variant gets the material's
    // whole list, and one that does not read a texture (a depth program, most of all) has had it optimized out: that is not a typo.
    shader.whenLinked([seeds = std::move(seeds)](Shader& s) {
        s.bind();
        for (const auto& [name, unit] : seeds) {
            if (s.hasUniform(name)) s.setUniform(name, unit);
        }
        s.unbind();
    });
}

void MaterialStore::setWorldUnitsPerMeter(f32 unitsPerMeter) {
    const f32 scale = (unitsPerMeter > 0.0f ? unitsPerMeter : 100.0f) / 100.0f;
    if (scale == world_unit_scale_) return;
    const f32 was = world_unit_scale_;
    world_unit_scale_ = scale;
    for (auto& [id, rec] : materials_) {
        auto lit = layouts_.find(rec.shaderRef.id());
        if (lit == layouts_.end()) continue;
        const bool packed = rec.uboBytes.size() >= lit->second.blockSize;
        bool changed = false;
        for (const auto& p : lit->second.params) {
            if (p.worldUnits == 0) continue;
            f32 now[4];
            defaultInUnits(p, scale, now);
            if (!packed) {
                // Pass selection can already have read a default from a lazy block.
                f32 before[4];
                defaultInUnits(p, was, before);
                changed |= std::memcmp(before, now, p.arity * sizeof(f32)) != 0;
                continue;
            }
            const auto index = p.offset / sizeof(f32);
            const auto& authored = rec.authoredWorldComponents;
            const u32 first = index < authored.size() ? authored[index] : 0;
            if (first >= p.arity) continue;
            auto* bytes = rec.uboBytes.data() + p.offset + first * sizeof(f32);
            const auto size = (p.arity - first) * sizeof(f32);
            if (std::memcmp(bytes, now + first, size) == 0) continue;
            std::memcpy(bytes, now + first, size);
            changed = true;
            rec.uboDirty = true;
        }
        if (changed) rec.revision = revise();
    }
}

void MaterialStore::bindForDraw(u32 materialId, u32 samplerUnits) {
    if (!device_) return;
    // The coverage and pass decisions often just looked up this same record.
    auto* material = const_cast<MaterialRecord*>(find(materialId));
    if (!material) return;
    MaterialRecord& rec = *material;

    const auto* layout = layoutFor(rec.shaderRef);
    if (layout) ensureDefaults(rec, *layout);

    // Per-material constants UBO (binding 1) — present only when the shader declares params.
    if (!rec.uboBytes.empty()) {
        const u32 byteSize = static_cast<u32>(rec.uboBytes.size());
        if (rec.ubo == BufferHandle::Invalid) {
            rec.ubo = device_->createBuffer({GfxBufferUsage::Uniform, byteSize, /*dynamic=*/true},
                                            GfxContent::retained(), rec.uboBytes.data());
            rec.uboDirty = false;
        } else if (rec.uboDirty) {
            // Full re-spec (not a sub-update): orphans the old store so a draw still
            // reading it does not stall the upload.
            device_->resizeBuffer(rec.ubo, byteSize, rec.uboBytes.data());
            rec.uboDirty = false;
        }
        device_->setUniformBuffer(MATERIAL_CONSTANTS_BINDING, rec.ubo);
    }

    // Bind every declared texture param (defaults for unset), up from the base and in unread units below it.
    if (layout) {
        for (const auto& slot : layout->textures) {
            if (slot.unit < 32 && !((samplerUnits >> slot.unit) & 1u)) continue;
            // Resolve the current GPU texture behind the material's resource handle.
            const auto* binding = rec.textures.find(slot.unit);
            const auto* texture = binding && resources_ ? resources_->getTexture(binding->texture) : nullptr;
            TextureHandle gpu = TextureHandle::Invalid;
            if (texture) {
                gpu = texture->handle();
            } else {
                using FrameInput = MaterialTextureSlot::FrameInput;
                switch (slot.frameInput) {
                    case FrameInput::SceneColor: gpu = sceneColor_; break;
                    case FrameInput::SceneDepth: gpu = sceneDepth_; break;
                    case FrameInput::ScreenColor: gpu = screenColor_; break;
                    case FrameInput::None: break;
                }
                if (gpu == TextureHandle::Invalid) gpu = builtinDefault(slot);
            }
            if (gpu != TextureHandle::Invalid) device_->bindTexture(slot.unit, gpu);
        }
    }
}

bool MaterialStore::bindThrough(u32 materialId, resource::ShaderHandle shader,
                                const std::vector<std::pair<std::string, glm::vec4>>& overrides, u32 scratch) {
    if (!device_) return false;
    auto it = materials_.find(materialId);
    auto through = layouts_.find(shader.id());
    if (it == materials_.end() || through == layouts_.end()) return false;
    MaterialRecord& rec = it->second;
    const MaterialUniformLayout* own = nullptr;
    if (auto lit = layouts_.find(rec.shaderRef.id()); lit != layouts_.end()) {
        ensureDefaults(rec, lit->second);
        own = &lit->second;
    }
    const MaterialUniformLayout& layout = through->second;
    if (layout.blockSize > 0) {
        std::vector<u8> bytes(layout.blockSize, 0);
        for (const auto& p : layout.params) {
            f32 value[4];
            defaultInUnits(p, world_unit_scale_, value);
            std::memcpy(bytes.data() + p.offset, value, p.arity * sizeof(f32));
            const MaterialParamSlot* mine = own ? own->find(p.name) : nullptr;
            if (mine && mine->arity == p.arity && mine->offset + p.arity * sizeof(f32) <= rec.uboBytes.size()) {
                std::memcpy(bytes.data() + p.offset, rec.uboBytes.data() + mine->offset, p.arity * sizeof(f32));
            }
        }
        for (const auto& [name, v] : overrides) {
            if (const MaterialParamSlot* p = layout.find(name)) std::memcpy(bytes.data() + p->offset, &v.x, std::min(p->arity, 4u) * sizeof(f32));
        }
        if (through_ubos_.size() <= scratch) through_ubos_.resize(scratch + 1, {BufferHandle::Invalid, 0});
        auto& [ubo, size] = through_ubos_[scratch];
        if (ubo == BufferHandle::Invalid || size != layout.blockSize) {
            if (ubo != BufferHandle::Invalid) device_->deleteBuffer(ubo);
            ubo = device_->createBuffer({GfxBufferUsage::Uniform, layout.blockSize, /*dynamic=*/true}, GfxContent::transient(), bytes.data());
            size = layout.blockSize;
        } else {
            device_->resizeBuffer(ubo, layout.blockSize, bytes.data());
        }
        if (ubo == BufferHandle::Invalid) return false;
        device_->setUniformBuffer(MATERIAL_CONSTANTS_BINDING, ubo);
    }
    for (const auto& slot : layout.textures) {
        const MaterialTextureSlot* mine = own ? own->findTexture(slot.name) : nullptr;
        const auto* binding = mine ? rec.textures.find(mine->unit) : nullptr;
        const auto* texture = binding && resources_ ? resources_->getTexture(binding->texture) : nullptr;
        const TextureHandle gpu = texture ? texture->handle() : builtinDefault(slot);
        if (gpu != TextureHandle::Invalid) device_->bindTexture(slot.unit, gpu);
    }
    return true;
}

TextureHandle MaterialStore::builtinDefault(MaterialDefaultTexture which) const {
    switch (which) {
    case MaterialDefaultTexture::Black:      return defaultBlack_;
    case MaterialDefaultTexture::FlatNormal: return defaultFlatNormal_;
    case MaterialDefaultTexture::Ripples:    return defaultRipples_;
    case MaterialDefaultTexture::White:      break;
    }
    return defaultWhite_;
}

}  // namespace esengine
