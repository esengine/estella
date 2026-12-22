// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MaterialStore.hpp
 * @brief   Engine material registry: the resolved render state and std140 params by handle, uploaded per draw.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Revision.hpp"
#include "../../resource/Handle.hpp"
#include "../draw/BlendMode.hpp"
#include "../rhi/GfxEnums.hpp"

#include <glm/vec4.hpp>

#include <algorithm>
#include <array>
#include <bit>
#include <functional>
#include <cstring>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace esengine {
namespace resource { struct ParsedShader; }

namespace resource { class ResourceManager; }


class GfxDevice;

/** @brief Triangle culling mode baked into a material's pipeline. */
enum class CullMode : u8 {
    None = 0,
    Back = 1,
    Front = 2,
};

/** @brief One scalar/vector param's slot in a shader's std140 MaterialConstants block. */
struct MaterialParamSlot {
    std::string name;
    u32 offset = 0;  ///< std140 byte offset within the block.
    u32 arity = 1;   ///< Float component count (1..4); textures are not slots.
    f32 defaults[4] = {0, 0, 0, 0};  ///< Shader-declared default(...); the block's initial value.
    i8 worldUnits = 0;  ///< 1 a length, -1 a rate per length: the default is at 100 units a metre (ShaderProperty::worldUnits).
};

/** @brief Which built-in texture a param falls back to when a material leaves it unset. */
enum class MaterialDefaultTexture : u8 { White, Black, FlatNormal, Ripples };

/** @brief Maps a shader's declared `default(<name>)` to the built-in it names. */
inline MaterialDefaultTexture materialDefaultByName(const std::string& name) {
    if (name == "black") return MaterialDefaultTexture::Black;
    if (name == "flatnormal" || name == "normal") return MaterialDefaultTexture::FlatNormal;
    if (name == "ripples") return MaterialDefaultTexture::Ripples;
    return MaterialDefaultTexture::White;  // "white" / empty / unknown
}

/** @brief A texture param's sampler unit (>= MATERIAL_TEXTURE_UNIT_BASE, above the batch's 0..7). */
struct MaterialTextureSlot {
    enum class FrameInput : u8 { None, SceneColor, SceneDepth, ScreenColor };

    std::string name;
    u32 unit = 0;
    /// The shader's declared `default(white|black|flatnormal)`, kept as the CHOICE
    /// rather than the resolved id: the built-ins are re-created when the device
    /// is, and an id resolved at registration would outlive the texture it names.
    MaterialDefaultTexture defaultTexture = MaterialDefaultTexture::White;
    /// Declared `textureArray` (a `sampler2DArray`): left unset, it binds layers of its default's colour (setBuiltinDefaultArrays),
    /// as a 2D default under an array sampler reads black on WebGL.
    bool layered = false;
    /// A live capture can replace the declared default at bind time.
    FrameInput frameInput = FrameInput::None;
};

/** @brief A material's bound texture at a sampler unit. */
struct MaterialTextureBinding {
    u32 unit = 0;
    /// The resource handle, NOT a resolved GPU id. Resolving at bind time is what
    /// lets the texture behind it be re-uploaded — by a hot update, or by a device
    /// loss — without every material that references it having to be re-bound.
    resource::TextureHandle texture;
};

/// Only explicit bindings occupy storage. The sampler mask indexes the sorted
/// entries in the range addressable by a draw's sampled-unit mask.
class MaterialTextureBindings {
    template<class Bindings>
    static auto lowerBound(Bindings& bindings, u32 unit) {
        return std::lower_bound(bindings.begin(), bindings.end(), unit,
            [](const MaterialTextureBinding& binding, u32 value) { return binding.unit < value; });
    }

public:
    auto begin() const { return bindings_.begin(); }
    auto end() const { return bindings_.end(); }
    bool empty() const { return bindings_.empty(); }

    void clear() {
        bindings_.clear();
        units_ = 0;
    }

    const MaterialTextureBinding* find(u32 unit) const {
        if (bindings_.empty()) return nullptr;
        if (unit < 32) {
            const u32 bit = 1u << unit;
            return (units_ & bit) ? &bindings_[std::popcount(units_ & (bit - 1))] : nullptr;
        }
        auto it = lowerBound(bindings_, unit);
        return it != bindings_.end() && it->unit == unit ? &*it : nullptr;
    }

    void set(u32 unit, resource::TextureHandle texture) {
        if (bindings_.empty()) units_ = 0;
        auto it = lowerBound(bindings_, unit);
        if (it != bindings_.end() && it->unit == unit) {
            it->texture = texture;
            return;
        }
        bindings_.insert(it, {unit, texture});
        if (unit < 32) units_ |= 1u << unit;
    }

private:
    std::vector<MaterialTextureBinding> bindings_;
    u32 units_ = 0;
};

/** @brief A shader's layout: std140 block (scalar/vector params) + texture sampler slots. */
struct MaterialUniformLayout {
    u32 blockSize = 0;
    /// The param whose value above zero makes output alpha coverage (see
    /// ParsedShader::coverageParam); empty when the shader declares none.
    std::string coverageParam;
    /// The float param that turns the shader's blended tip pass on (see ParsedShader::tipParam).
    std::string tipParam;
    /// The float param that turns the shader's outline pass on (see ParsedShader::outlineParam).
    std::string outlineParam;
    /// The float param that says whether the scene's distances are read (see ParsedShader::sceneDepthParam).
    std::string sceneDepthParam;
    /// The float param that makes the shader's meshes hair for shadows (see ParsedShader::hairShadowParam).
    std::string hairShadowParam;
    /// The shader reads the scene's surface record (ParsedShader::usesGBuffer).
    bool usesGBuffer = false;
    bool readsSceneDepth = false;
    bool readsLogarithmicSceneDepth = false;
    /// The shader reads the frame's light block and shadow atlas (ParsedShader::usesLights).
    bool usesLights = false;
    /// The shader writes a measurement and wants a float target (ParsedShader::highPrecision).
    bool highPrecision = false;
    /// The shader writes light alone (ParsedShader::lightOnly).
    bool lightOnly = false;
    /// The shader's own name (`#pragma shader "<name>"`), for what a profiler calls a draw by.
    std::string name;
    /// What the shader's vertex hook can move a vertex by (ParsedShader::vertexBounds), and whether it
    /// has a hook at all — culling grows a mesh's box by the first, and the shadow pass builds a
    /// program of its own for the second.
    float vertexBounds = 0.0f;
    bool vertexHook = false;
    bool depthUsesFrameState = false;  ///< The vertex hook reads changing frame inputs such as time.
    std::vector<u32> depthInputUnits;  ///< Tracked vertex samplers.
    i32 shadowCoverageUnit = -1;  ///< An extra coverage texture read by the shadow program.
    bool depthReadsRainCover = false;  ///< The mesh's silhouette depends on the overhead cover capture.
    /// Neither lit nor reading the light block (an Unlit shader without `#pragma lights`): no light reaches what it draws, so no shadow does.
    bool unlit = false;
    std::vector<MaterialParamSlot> params;
    std::vector<MaterialTextureSlot> textures;

    /// What the per-draw questions ask of a layout by name, answered once when it is registered (MaterialStore::registerLayout):
    /// an index into params or textures, -1 for none. Asked by name, each was a string search per mesh per view per frame.
    struct Named {
        i32 sceneColor = -1, sceneDepth = -1, screenColor = -1;
        i32 transmission = -1, blendDistance = -1;          // params
        i32 coverage = -1, tip = -1, hairShadow = -1;       // params
        i32 nearFade = -1;
        i32 detailSize = -1, wetness = -1;                  // params whose zero leaves a part of Model out (materialSwitches)
        i32 outline = -1;                                   // param
        i32 sceneDepthGate = -1;                            // param
        i32 surfaceDepth = -1;                              // param
        i32 vertexReach = -1;                               // param
        bool coverageIsCutoff = false;
        bool requiresSceneDepth = false;
        std::array<i32, 6> modelExtensions{-1, -1, -1, -1, -1, -1};
        i32 modelSheenColor = -1;
        i32 tint = -1;
    } named;

    /** Resolves {@link named} from the names; called whenever params, textures or the special names change. */
    void resolveNamed() {
        const auto param = [this](const std::string& n) -> i32 {
            if (n.empty()) return -1;
            for (usize i = 0; i < params.size(); ++i) if (params[i].name == n) return static_cast<i32>(i);
            return -1;
        };
        named.sceneColor = named.sceneDepth = named.screenColor = -1;
        using FrameInput = MaterialTextureSlot::FrameInput;
        for (usize i = 0; i < textures.size(); ++i) {
            auto& slot = textures[i];
            slot.frameInput = FrameInput::None;
            if (slot.name == "u_sceneColor") {
                slot.frameInput = FrameInput::SceneColor;
                if (named.sceneColor < 0) named.sceneColor = static_cast<i32>(i);
            } else if (slot.name == "u_sceneDepthMap") {
                slot.frameInput = FrameInput::SceneDepth;
                if (named.sceneDepth < 0) named.sceneDepth = static_cast<i32>(i);
            } else if (slot.name == "u_screenColor") {
                slot.frameInput = FrameInput::ScreenColor;
                if (named.screenColor < 0) named.screenColor = static_cast<i32>(i);
            }
        }
        named.transmission = param("u_transmission");
        named.blendDistance = param("u_blendDistance");
        named.vertexReach = param("u_vertexReach");
        named.requiresSceneDepth = named.sceneDepth >= 0 && param("u_requiresSceneDepth") >= 0;
        named.coverage = param(coverageParam);
        named.tip = param(tipParam);
        named.outline = param(outlineParam);
        named.sceneDepthGate = param(sceneDepthParam);
        named.surfaceDepth = param("u_surfaceDepth");
        named.hairShadow = param(hairShadowParam);
        named.coverageIsCutoff = coverageParam == "u_alphaCutoff";
        named.nearFade = param("u_nearFade");
        named.detailSize = param("u_detailSize");
        named.wetness = param("u_wetness");
        named.modelExtensions = {param("u_ior"), param("u_clearcoat"), param("u_anisotropy"),
                                 param("u_translucency"), param("u_iridescence"), param("u_transmission")};
        named.modelSheenColor = param("u_sheenColor");
        named.tint = param("u_tint");
    }

    bool needsScenePicture(bool canCaptureDepth) const {
        return named.blendDistance >= 0 || (canCaptureDepth && (named.requiresSceneDepth || named.sceneDepthGate >= 0));
    }

    const MaterialParamSlot* find(const std::string& name) const {
        for (const auto& p : params) {
            if (p.name == name) return &p;
        }
        return nullptr;
    }
    const MaterialTextureSlot* findTexture(const std::string& name) const {
        for (const auto& t : textures) {
            if (t.name == name) return &t;
        }
        return nullptr;
    }
};

/** @brief A material's render state and packed constants. */
struct MaterialRecord {
    /// The identity: what the layout is filed under, and what survives the
    /// program being rebuilt. `shader` below caches what it currently resolves
    /// to, because the collect path reads that per entity.
    resource::ShaderHandle shaderRef;
    u32 shader = 0;  ///< Program id; 0 means "use the path's default batch shader".
    BlendMode blend = BlendMode::Normal;
    bool depthTest = false;
    bool depthWrite = true;
    CullMode cull = CullMode::None;
    /// Depth-buffer units toward the eye — what a surface laid ON another one
    /// says so it wins. @see PipelineDesc::depthBias.
    i16 depthBias = 0;

    /// Packed std140 MaterialConstants payload (sized to the shader's blockSize), the GPU
    /// UBO it uploads to (lazy), and whether the bytes changed since the last upload.
    std::vector<u8> uboBytes;
    /// Number of explicitly written components for a world-unit slot, indexed by its float offset.
    std::vector<u8> authoredWorldComponents;
    BufferHandle ubo = BufferHandle::Invalid;
    bool uboDirty = false;

    /// Texture params bound to sampler units, by handle (see MaterialTextureBinding).
    MaterialTextureBindings textures;

    /// Changes whenever anything above does, or its shader's layout: see core/Revision.hpp and MaterialStore::revisionOf.
    u64 revision = 0;

    /// Whether the material's current parameters allow the standard Model program.
    mutable u64 standardModelRevision = 0;
    mutable bool standardModel = false;
    /// What its current parameters leave out of its programs (MaterialStore::materialSwitches), as of `switchesRevision`.
    mutable u64 switchesRevision = 0;
    mutable u32 switches = 0;
};

/// The camera fog the scene's own shaders draw this frame (ShaderParser's SceneFog), and for a height fog where a draw works it out.
enum class SceneFogDraw : u8 { None, Distance, HeightVertex, HeightPixel };

/// What a draw covers of its pixel, which is how much of a fog's own colour lies on it: whole, or its alpha where it is an unblended edge
/// (Surface); All where its blend multiplies by alpha itself; Alpha where its colour has been; None where it only adds light.
enum class FogCovers : u8 { Surface, All, Alpha, None };

/// std::nullopt: a blend with no fogged form.
inline std::optional<FogCovers> fogCoversOf(BlendMode blend) {
    switch (blend) {
        case BlendMode::None: return FogCovers::Surface;
        case BlendMode::Normal: return FogCovers::All;
        case BlendMode::PremultipliedAlpha: return FogCovers::Alpha;
        case BlendMode::Additive:
        case BlendMode::PmaAdditive: return FogCovers::None;
        default: return std::nullopt;
    }
}

/// The features that give a program the height fog @p fog. WGSL has the covering in the program; GLSL is told it at each draw (u_esHeightFog).
inline void pushHeightFogFeatures(std::vector<std::string>& features, SceneFogDraw fog, FogCovers covers, GfxShaderLanguage language) {
    if (fog != SceneFogDraw::HeightVertex && fog != SceneFogDraw::HeightPixel) return;
    features.emplace_back(fog == SceneFogDraw::HeightVertex ? "ES_FOG_HEIGHT_VERTEX" : "ES_FOG_HEIGHT_PIXEL");
    if (language != GfxShaderLanguage::WGSL || covers == FogCovers::Surface) return;
    features.emplace_back(covers == FogCovers::All ? "ES_FOG_COVERS_ALL" : covers == FogCovers::Alpha ? "ES_FOG_COVERS_ALPHA" : "ES_FOG_COVERS_NONE");
}

/// What the frame's lighting can ask of a lit mesh program. Each false leaves code out of a GLSL program (a variant of its
/// own): on a GPU with few registers, a branch no draw takes still holds registers for its values. The default is all of it.
struct MeshSceneLighting {
    bool shadowAtlas = true;       ///< false: ES_NO_SHADOW_ATLAS, unless the full program is already made.
    bool waterSun = true;          ///< false: ES_NO_WATER_SUN, no underwater sun.
    bool positionalLights = true;  ///< false: ES_DIRECTIONAL_LIGHTS_ONLY, no point or spot light.
    /// None: ES_NO_DISTANCE_FOG, the post chain folds no fog into the scene. A height fog's two are a draw's own.
    SceneFogDraw fog = SceneFogDraw::Distance;
    FogCovers fogCovers = FogCovers::Surface;
    /// false: ES_NO_DIRECT_LIGHT, no light reaches the draw (LightStore::reachesBox). A draw's own, not the frame's, and only under the
    /// mobile lighting. While that program links, the full one draws the same picture if it is already made.
    bool directLight = true;
    /// true: ES_BAKED_SIMPLE where the material takes it (BakedSimple). A draw's own: its lightmap is its whole light (@ref directLight is false).
    bool simpleBaked = false;
};

/**
 * @brief Maps a material handle to its resolved record. Owned by RenderContext so it is
 *        reachable from both the SDK binding (push) and the render collect path (read).
 */
class MaterialStore {
public:
    MaterialStore() = default;
    ~MaterialStore();
    MaterialStore(const MaterialStore&) = delete;
    MaterialStore& operator=(const MaterialStore&) = delete;
    /// The render path uses this device to create/upload/delete per-material UBOs.
    void setDevice(GfxDevice* device) { device_ = device; }

    /// Resolves texture handles at bind time; without one, texture params bind nothing.
    void setResourceManager(resource::ResourceManager* resources);
    void forgetShader(resource::ShaderHandle shader);

    /// The context's built-in fallbacks.
    void setBuiltinDefaults(TextureHandle white, TextureHandle black, TextureHandle flatNormal, TextureHandle ripples) {
        defaultWhite_ = white;
        defaultBlack_ = black;
        defaultFlatNormal_ = flatNormal;
        defaultRipples_ = ripples;
    }

    /// The context's current fallback for a declared `default(...)`. One authority,
    /// so the post-process pipeline's params fall back to the same textures.
    TextureHandle builtinDefault(MaterialDefaultTexture which) const;
    /// The context's layers of white, black and a flat normal: what an unset `textureArray` param binds.
    void setBuiltinDefaultArrays(TextureHandle white, TextureHandle black, TextureHandle flatNormal) {
        defaultWhiteArray_ = white;
        defaultBlackArray_ = black;
        defaultFlatNormalArray_ = flatNormal;
    }
    /// What an unset param of `slot` binds: its declared default, as layers for an array (ripples are white there).
    TextureHandle builtinDefault(const MaterialTextureSlot& slot) const {
        if (!slot.layered) return builtinDefault(slot.defaultTexture);
        if (slot.defaultTexture == MaterialDefaultTexture::Black) return defaultBlackArray_;
        if (slot.defaultTexture == MaterialDefaultTexture::FlatNormal) return defaultFlatNormalArray_;
        return defaultWhiteArray_;
    }

    /**
     * @brief Point each of @p shader's texture params at its unit.
     *
     * @details GLSL ES 300 has no `layout(binding=)`, so a program carries this
     *          as uniform state.
     */
    static void seedSamplers(Shader& shader, const resource::ParsedShader& parsed);

    /// The layout a parsed shader's `#pragma param` reflection describes: the std140 block for the scalar and vector params (declared order
    /// is offset order) and a sampler slot for each texture param, at the unit the parser gave it. Material shaders and the chain's own
    /// last pass read their parameters through the same one.
    static MaterialUniformLayout layoutOf(const resource::ParsedShader& parsed);

    /// Keeps a material shader's SOURCE beside its handle, so the same material can
    /// be compiled for another vertex source later. Without it the store holds only
    /// the assembled program and a variant would need the author's file again.
    void rememberSource(resource::ShaderHandle shader, std::string source, std::string features) {
        if (shader.isValid()) {
            const bool mentionsGbuffer = source.find("ES_GBUFFER") != std::string::npos;
            const bool writesAlbedo = mentionsGbuffer && source.find("fragAlbedo") != std::string::npos;
            const bool takesLight = source.find("applyLighting") != std::string::npos;
            const bool mentionsOpaque = source.find("ES_OPAQUE") != std::string::npos;
            const bool standardModel = source.find("#pragma feature ES_MODEL_STANDARD") != std::string::npos;
            const bool optionalSceneDepth = source.find("#pragma feature ES_LOG_SCENE_DEPTH") != std::string::npos;
            const bool writesFragmentDepth = source.find("gl_FragDepth") != std::string::npos ||
                                             source.find("frag_depth") != std::string::npos;
            const bool readsUv1 = source.find("es_vertexUv1") != std::string::npos;
            const bool mentionsSolid = source.find("ES_SOLID") != std::string::npos;
            const bool mentionsNoDetail = source.find("ES_NO_DETAIL") != std::string::npos;
            const bool mentionsNoWetness = source.find("ES_NO_WETNESS") != std::string::npos;
            const bool mentionsBakedSimple = source.find("ES_BAKED_SIMPLE") != std::string::npos
                && features.find("ES_SPECULAR_GLOSSINESS") == std::string::npos;
            sources_[shader.id()] = { std::move(source), std::move(features), mentionsGbuffer, writesAlbedo,
                                     takesLight, mentionsOpaque, standardModel, writesFragmentDepth, optionalSceneDepth, readsUv1,
                                     mentionsSolid, mentionsNoDetail, mentionsNoWetness, mentionsBakedSimple };
        }
    }

    using MeshSceneLighting = esengine::MeshSceneLighting;

    /// The program drawing `materialId` on resident geometry of this shape, cached; 0 if it fails, so callers fall
    /// back. surfaceOnly: the G-buffer pass. build false: only if made.
    u32 meshProgram(u32 materialId, resource::ResourceManager& resources,
                    bool withNormals = false, bool skinned = false,
                    bool envMapped = false, bool lightmapped = false, bool gbuffer = false,
                    bool tangents = false, bool tipPass = false, bool opaque = false, bool surfaceOnly = false,
                    bool build = true, bool outlinePass = false, MeshSceneLighting lighting = {},
                    bool uv1 = false) const;
    /// Materials in the same family ask for the same program for a given vertex shape and pass.
    u64 meshProgramFamily(const MaterialRecord& material, bool surfaceOnly) const {
        const bool standard = !surfaceOnly && device_ && (material.standardModelRevision == material.revision
            ? material.standardModel : hasStandardModelInputs(material));
        return (static_cast<u64>(material.shaderRef.id()) << 5) | (u64{materialSwitches(material)} << 1) | u64{standard};
    }
    /// What a material's current parameters leave out of its programs, a bit each (MaterialSwitch): what it cuts and fades
    /// (none: ES_SOLID), its detail layer (size zero: ES_NO_DETAIL), its wetness (zero: ES_NO_WETNESS). A part a parameter turns
    /// off by a branch still holds registers on a small GPU, and on a Mali-G51 the Model program drew 9% faster without these two.
    enum MaterialSwitch : u32 { SolidCoverage = 1, NoDetail = 2, NoWetness = 4, BakedSimple = 8 };
    u32 materialSwitches(const MaterialRecord& material) const;
    /// Whether @p material cuts nothing (its shader's coverage param, if it has one, is zero) and fades nothing near the eye (u_nearFade
    /// zero, if it has one). Its opaque draws may then use a program without the discards (ES_SOLID): a discard keeps a tiled GPU from
    /// dropping the fragments a later opaque one covers (Mali's forward pixel kill), so every layer is shaded.
    bool hasSolidCoverage(const MaterialRecord& material) const;
    bool plainRoughDielectric(const MaterialRecord& material, const MaterialUniformLayout& layout) const;
    u32 logarithmicDepthProgram(u32 program) const;

    void setLightingDirect(bool on) { lighting_direct_ = on; }
    bool lightingDirect() const { return lighting_direct_; }
    /// The quality setting lighting: mobile. With direct lighting, a lit program is compiled with ES_LIGHT_MOBILE.
    void setLightingMobile(bool on) { lighting_mobile_ = on; }
    bool lightingMobile() const { return lighting_mobile_; }

    /// Whether @p programId is a variant that writes the surface record's second output — set when
    /// it was compiled for a pass that has one AND the material's shader has something to write
    /// (it mentions ES_GBUFFER). The draw list asks per command, so a pipeline says what its shader does.
    bool programWritesGBuffer(u32 programId) const {
        return gbuffer_programs_.count(programId) != 0;
    }
    /// Of those, the ones that also write the surface's diffuse colour (location 2, `fragAlbedo`).
    bool programWritesAlbedo(u32 programId) const {
        return albedo_programs_.count(programId) != 0;
    }
    /// A program that is not a material's — the engine's own mesh shader — says it writes the record.
    /// A program that fogs what it draws with the frame's height fog. GLSL's say so by the uniform they take; WebGPU has none to ask for.
    void markHeightFogProgram(u32 programId) const { height_fog_programs_.insert(programId); }
    bool programDrawsHeightFog(u32 programId) const { return height_fog_programs_.contains(programId); }
    void markGBufferProgram(u32 programId, bool albedo) const {
        gbuffer_programs_.insert(programId);
        if (albedo) albedo_programs_.insert(programId);
    }

    /// The program to draw @p programId's colour with under a blend that takes the source's colour as it is (Multiply, Screen):
    /// its PREMULTIPLY_OUTPUT twin, so a clear texel is nothing there instead of white. @p programId itself when it has none (a
    /// material's own shader). The frame sets who answers; the draw list asks per command.
    u32 premultipliedOutputProgram(u32 programId) const {
        const u32 engine = premultiplied_output_ ? premultiplied_output_(programId) : programId;
        // Not one of the engine's own: a material's, whose author's entry is wrapped to premultiply (see wrappedMaterialProgram).
        return engine != programId || !resources_ ? engine : wrappedMaterialProgram(programId, WRAP_PREMULTIPLY);
    }
    /// The program a draw is made with: @p programId, its premultiplying twin under Multiply or Screen, and for a MATERIAL's program
    /// under a soft UI mask its twin that fades by the draw's ClipConstants (the engine's batch shader fades by itself).
    u32 outputProgram(u32 programId, bool premultiply, bool softClip) const {
        if (!softClip || !resources_) return premultiply ? premultipliedOutputProgram(programId) : programId;
        const u32 wrapped = wrappedMaterialProgram(programId, WRAP_SOFT_CLIP | (premultiply ? WRAP_PREMULTIPLY : 0u));
        return wrapped != programId ? wrapped : (premultiply ? premultipliedOutputProgram(programId) : programId);
    }
    /// What a wrapped twin does to the author's colour: premultiply it, fade it by the draw's soft clip, or both.
    static constexpr u32 WRAP_PREMULTIPLY = 1, WRAP_SOFT_CLIP = 2, WRAP_SAMPLE_COVERAGE = 4;
    u32 sampleCoverageProgram(u32 programId) const { return wrappedMaterialProgram(programId, WRAP_SAMPLE_COVERAGE); }
    /// A material program's twin with its fragment entry wrapped (ShaderParser::wrapFragmentOutput): the same source and features.
    /// @p programId itself when it is no material's program or the wrap cannot be made.
    u32 wrappedMaterialProgram(u32 programId, u32 wrap) const;
    void setPremultipliedOutputResolver(std::function<u32(u32)> resolver) { premultiplied_output_ = std::move(resolver); }

    /// The name of the shader @p materialId draws with, or "default" for the path's own batch shader.
    const std::string& shaderLabel(u32 materialId) const {
        static const std::string fallback = "default";
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        return layout && !layout->name.empty() ? layout->name : fallback;
    }

    /// How far @p materialId's vertex hook can move a vertex from the mesh's own bounds, in the
    /// mesh's local units; 0 for a material without one. The larger of the shader's `#pragma vertexbounds` and the material's
    /// own `u_vertexReach`, for a hook whose reach is the material's to say (a tree's sway is a share of its own height).
    float vertexBounds(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        if (!layout) return 0.0f;
        return std::max(layout->vertexBounds, paramValue(*m, *layout, layout->named.vertexReach));
    }

    /// Whether what @p materialId draws can show a shadow: false only for a shader known to be unlit. A material whose shader is not
    /// registered yet is taken to receive, which only ever keeps a mesh in the shadow fit.
    bool receivesShadows(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        return !layout || !layout->unlit;
    }

    /// Whether @p materialId bends its vertices (so its shadow has to bend too).
    bool hasVertexHook(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        return layout && layout->vertexHook;
    }

    /// An arbitrary vertex hook can depend on time or GPU state. Tracked samplers
    /// let a light-space capture cache the hook only when its other inputs are also stable.
    bool hasUntrackedDepthHook(u32 materialId) const {
        const auto* material = find(materialId);
        const auto* layout = material ? layoutFor(material->shaderRef) : nullptr;
        return layout && layout->vertexHook && (layout->depthUsesFrameState || layout->depthInputUnits.empty());
    }

    bool hasTextureDepthInput(u32 materialId) const {
        const auto* material = find(materialId);
        const auto* layout = material ? layoutFor(material->shaderRef) : nullptr;
        return layout && !layout->depthInputUnits.empty();
    }

    bool writesFragmentDepth(u32 materialId, u32 program) const {
        const auto* material = find(materialId);
        if (!material) return false;
        const auto source = sources_.find(material->shaderRef.id());
        if (source == sources_.end() || !source->second.writesFragmentDepth) return false;
        if (source->second.optionalSceneDepth) {
            const auto variant = program_origins_.find(program);
            if (variant != program_origins_.end() && variant->second.shaderId == material->shaderRef.id()) {
                return variant->second.fragmentDepth.value_or(true);
            }
        }
        return true;
    }

    bool depthReadsRainCover(u32 materialId) const {
        const auto* material = find(materialId);
        const auto* layout = material ? layoutFor(material->shaderRef) : nullptr;
        return layout && layout->depthReadsRainCover;
    }

    /// Whether @p materialId's caster has to be cut out by its alpha: its alpha is coverage now and the
    /// coverage param is the one the depth shader reads.
    bool castsCutoutShadow(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        return layout && layout->named.coverageIsCutoff && alphaIsCoverage(materialId);
    }

    /// The engine depth shader with the material's vertex hook and parameters. The camera prepass
    /// uses the same non-shadow hook path as the colour pass. Returns 0 if no program could be built.
    u32 depthProgram(u32 materialId, resource::ResourceManager& resources,
                     bool withNormals, bool skinned, bool tangents, bool withUv1, bool scenePrepass) const;

    /// The program that draws @p materialId's depth for the scene's prepass when its alpha is coverage: the engine's depth shader writing the coverage
    /// the material's own fragment writes, so under alpha-to-coverage the two pass draw the same samples. Only for the engine's Model shader, whose
    /// coverage it reproduces; 0 for anything else, for a bent vertex, and when the variant fails — the draw then takes no part in a prepass.
    u32 prepassCoverageProgram(u32 materialId, resource::ResourceManager& resources,
                               bool withNormals, bool skinned, bool tangents = false) const;

    /// The program that draws @p materialId on PARTICLE geometry — the instanced
    /// quad an emitter streams. Same source, same author's fragment, a different
    /// engine vertex stage; 0 on the same terms as {@link meshProgram}.
    u32 particleProgram(u32 materialId, resource::ResourceManager& resources, SceneFogDraw fog = SceneFogDraw::None,
                        FogCovers covers = FogCovers::Surface) const;

    /// Register a shader's param layout under its handle, which survives program rebuilds.
    void registerLayout(resource::ShaderHandle shader, MaterialUniformLayout layout) {
        if (!shader.isValid()) return;
        layout.resolveNamed();
        layouts_[shader.id()] = std::move(layout);
        layout_uses_.reset();
        // Every material on it now reads its params through another layout.
        reviseMaterialsOf(shader);
    }

    /**
     * @brief What @p materialId is, as a number that changes whenever it does: its state, a param, a texture, its shader's layout.
     * @return 0 for no material. A reader that derived something from a material keeps this beside it (see core/Revision.hpp).
     */
    u64 revisionOf(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        return m ? m->revision : 0;
    }

    /**
     * @brief Changes whenever any material does (revisionOf), or one is added or removed.
     * @details A reader that kept what it derived from many materials, or a pointer to a record, asks this once rather than
     *          revisionOf each: while it holds, every record kept is the one it was.
     */
    u64 revision() const { return store_revision_; }

    /// Pushes a material's resolved render state. Preserves any already-packed constants
    /// (an edit such as setBlendMode re-pushes state without clobbering uniforms); a shader
    /// change invalidates the old constants since the layout differs.
    void define(u32 materialId, const MaterialRecord& record) {
        if (materialId == 0) return;
        auto it = materials_.find(materialId);
        if (it == materials_.end()) {
            MaterialRecord& added = materials_[materialId];
            added = record;
            added.revision = revise();
            return;
        }
        MaterialRecord& rec = it->second;
        const bool shaderChanged = rec.shaderRef != record.shaderRef;
        const BufferHandle ubo = rec.ubo;
        std::vector<u8> bytes = std::move(rec.uboBytes);
        auto authored = std::move(rec.authoredWorldComponents);
        auto texs = std::move(rec.textures);
        rec = record;        // render state
        rec.ubo = ubo;       // keep the GPU buffer
        if (shaderChanged) {
            rec.uboBytes.clear();   // old layout invalid; re-packed on next set
            rec.authoredWorldComponents.clear();
            rec.textures.clear();
        } else {
            rec.uboBytes = std::move(bytes);
            rec.authoredWorldComponents = std::move(authored);
            rec.textures = std::move(texs);
        }
        rec.uboDirty = true; // re-upload on next bind
        rec.revision = revise();
    }

    /// Writes a named param's float components into the material's std140 buffer at the
    /// offset its shader's layout reflects. No-op if the material/layout/param is unknown.
    void setUniform(u32 materialId, const std::string& name, const f32* values, u32 arity) {
        auto it = materials_.find(materialId);
        if (it == materials_.end()) return;
        MaterialRecord& rec = it->second;
        auto lit = layouts_.find(rec.shaderRef.id());
        if (lit == layouts_.end()) return;
        const MaterialParamSlot* slot = lit->second.find(name);
        if (!slot) return;
        ensureDefaults(rec, lit->second);
        const u32 n = std::min(arity, slot->arity);
        if (slot->worldUnits != 0 && n > 0) {
            const auto index = slot->offset / sizeof(f32);
            auto& authored = rec.authoredWorldComponents;
            if (authored.size() <= index) authored.resize(index + 1);
            authored[index] = std::max(authored[index], static_cast<u8>(n));
        }
        // Set to what it holds, a material has not changed: whoever keeps what they drew from it keeps it.
        if (std::memcmp(rec.uboBytes.data() + slot->offset, values, n * sizeof(f32)) == 0) return;
        std::memcpy(rec.uboBytes.data() + slot->offset, values, n * sizeof(f32));
        rec.uboDirty = true;
        rec.revision = revise();
    }

    /// Binds a texture to a named texture param's sampler unit. No-op if the material,
    /// its layout, or the texture param is unknown. Render path resolves it in bindForDraw.
    void setTexture(u32 materialId, const std::string& name, resource::TextureHandle texture) {
        auto it = materials_.find(materialId);
        if (it == materials_.end()) return;
        auto lit = layouts_.find(it->second.shaderRef.id());
        if (lit == layouts_.end()) return;
        const MaterialTextureSlot* slot = lit->second.findTexture(name);
        if (!slot) return;
        it->second.revision = revise();
        it->second.textures.set(slot->unit, texture);
    }

    void undefine(u32 materialId);

    /// The record for @p materialId, or nullptr if the handle is 0 / unregistered.
    const MaterialRecord* find(u32 materialId) const {
        if (materialId == 0) return nullptr;
        // Every question about a draw's material asks for it again: the last answer is kept, as layoutFor keeps its own.
        if (materialId == last_material_id_ && last_material_) return last_material_;
        auto it = materials_.find(materialId);
        last_material_id_ = materialId;
        last_material_ = it != materials_.end() ? &it->second : nullptr;
        return last_material_;
    }

    /** A float param of @p m by its layout index, using its scaled default until the block is packed. */
    f32 paramValue(const MaterialRecord& m, const MaterialUniformLayout& layout, i32 index, u32 component = 0) const {
        if (index < 0) return 0.0f;
        const MaterialParamSlot& slot = layout.params[static_cast<usize>(index)];
        if (component >= slot.arity) return 0.0f;
        const u32 offset = slot.offset + component * sizeof(f32);
        // An undersized block is rebuilt from defaults by ensureDefaults on the next write or bind.
        if (m.uboBytes.size() < layout.blockSize || offset + sizeof(f32) > m.uboBytes.size()) {
            return slot.defaults[component] * defaultUnitScale(slot, world_unit_scale_);
        }
        f32 value = 0.0f;
        std::memcpy(&value, m.uboBytes.data() + offset, sizeof(f32));
        return value;
    }

    /// The stock preview has no material block. Its coverage still comes from the mesh.
    glm::vec4 previewTint(const MaterialRecord& material) const {
        const auto* layout = layoutFor(material.shaderRef);
        if (!layout || layout->named.tint < 0) return glm::vec4(1.0f);
        const i32 slot = layout->named.tint;
        if (layout->params[slot].arity != 4 || layout->params[slot].worldUnits != 0) return glm::vec4(1.0f);
        return {paramValue(material, *layout, slot, 0), paramValue(material, *layout, slot, 1),
                paramValue(material, *layout, slot, 2), 1.0f};
    }

    /// Whether @p materialId's shader reads the picture of what is behind it (declares `u_sceneColor`): refraction, a lens, anything
    /// that has to see the opaque scene as it stood before this draw. Such a draw is made after a copy of that picture is taken.
    bool usesSceneColor(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        if (!layout || layout->named.sceneColor < 0) return false;
        // A shader that has a `u_transmission` (the Model shader, whose material is mostly opaque) asks for the copy only while
        // the material holds it above zero; one that has none always does.
        if (layout->named.transmission < 0) return true;
        return paramValue(*m, *layout, layout->named.transmission) > 0.0f;
    }
    /// The copy of the opaque scene the frame took for the draws above, or invalid when it took none. Bound to a material's
    /// `u_sceneColor` unit unless the material was given a texture of its own there.
    void setSceneColor(TextureHandle texture) { sceneColor_ = texture; }

    bool usesScreenColor(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        return layout && layout->named.screenColor >= 0;
    }
    void setScreenColor(TextureHandle texture) { screenColor_ = texture; }
    resource::ShaderHandle shaderOf(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        return m ? m->shaderRef : resource::ShaderHandle{};
    }

    /// Whether @p materialId's shader reads how far the opaque scene behind it is (declares `u_sceneDepthMap`): water measuring its
    /// own depth, a fade where a surface meets what it lies on. Such a draw is also made after the scene's copy.
    bool usesSceneDepth(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        if (!layout || layout->named.sceneDepth < 0) return false;
        return layout->named.sceneDepthGate < 0 || paramValue(*m, *layout, layout->named.sceneDepthGate) > 0.0f;
    }
    /// Whether this material asks the renderer to capture the scene, including
    /// in views that have no post-process effects of their own.
    bool needsScenePicture(u32 materialId) const;
    /// The copy of the opaque scene's distances the frame took, or invalid when it took none. Bound to a material's `u_sceneDepthMap` unit.
    void setSceneDepth(TextureHandle texture) { sceneDepth_ = texture; }

    /// Which scene inputs registered layouts can ask the draw list to provide.
    enum class LayoutUse : u8 { SceneColor = 1, ScreenColor = 2, ScenePicture = 4, SurfaceDepth = 8 };
    bool hasLayoutUse(LayoutUse use) const;
    bool hasSceneColorMaterial() const;
    /// A blended material that writes depth and surface data after scene colour.
    bool usesSurfaceDepth(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        return layout && layout->named.surfaceDepth >= 0 && paramValue(*m, *layout, layout->named.surfaceDepth) > 0.0f;
    }

    /// Whether @p materialId's output alpha is coverage now: its shader names a
    /// coverage param and this material holds it above zero.
    bool alphaIsCoverage(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        if (!layout) return false;
        return paramValue(*m, *layout, layout->named.coverage) > 0.0f;
    }

    /// Whether @p materialId draws a blended pass over its opaque one: its shader names a tip param and this
    /// material holds it above zero.
    bool hasTipPass(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        if (!layout) return false;
        return paramValue(*m, *layout, layout->named.tip) > 0.0f;
    }

    /// Whether @p materialId draws an outline round its meshes: its shader names an outline param held above zero here.
    bool hasOutlinePass(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        if (!layout) return false;
        return paramValue(*m, *layout, layout->named.outline) > 0.0f;
    }

    /// The hair shadow density @p materialId holds (see ParsedShader::hairShadowParam), 0 when its shader has none or it is off.
    f32 hairShadowDensity(u32 materialId) const {
        const MaterialRecord* m = find(materialId);
        const MaterialUniformLayout* layout = m ? layoutFor(m->shaderRef) : nullptr;
        if (!layout) return 0.0f;
        const f32 value = paramValue(*m, *layout, layout->named.hairShadow);
        return value > 0.0f ? value : 0.0f;
    }

    /// The registered #pragma-param layout for a shader program, or nullptr.
    /// The post-process pipeline reads it to pack pass params through the same
    /// reflected MaterialConstants block a material would use.
    const MaterialUniformLayout* layoutFor(resource::ShaderHandle shader) const {
        // Asked for the same shader by every mesh on it, several times each: the last answer is kept. Node-based, so an answer
        // stays where it is while others are added; only an erase moves it, and forgets it (forgetLookups).
        const u32 id = shader.id();
        if (id == last_layout_id_ && last_layout_) return last_layout_;
        auto it = layouts_.find(id);
        last_layout_id_ = id;
        last_layout_ = it != layouts_.end() ? &it->second : nullptr;
        return last_layout_;
    }

    /// Uploads (when dirty) and binds the material's MaterialConstants UBO at binding 1.
    /// No-op for materials whose shader declares no params (uboBytes stays empty).
    /** Binds the material's block and its textures; a texture only where @p samplerUnits says the bound program reads its unit. */
    void bindForDraw(u32 materialId, u32 samplerUnits = 0xFFFFFFFFu);

    /**
     * @brief Bind a material's values through another shader, matched by name, with per-draw `overrides`, into a
     * per-draw scratch buffer. @return False if unknown.
     */
    bool bindThrough(u32 materialId, resource::ShaderHandle shader,
                     const std::vector<std::pair<std::string, glm::vec4>>& overrides, u32 scratch);

    /// Says what a world unit is (the project's units per metre). A param a material left at its default follows the change;
    /// every component it explicitly set stays in place, even if it matches the old default.
    void setWorldUnitsPerMeter(f32 unitsPerMeter);

    /// Frees every per-material GPU UBO and clears all records/layouts. Call while the
    /// device is still valid (RenderContext::shutdown).
    void clear();

private:
    bool hasStandardModelInputs(const MaterialRecord& material) const;

    /// Fills an unpacked block with the shader's param defaults, so a material that never
    /// sets a param still draws with the declared default(...) values (not zeros).
    void ensureDefaults(MaterialRecord& rec, const MaterialUniformLayout& layout) const {
        if (layout.blockSize == 0 || rec.uboBytes.size() >= layout.blockSize) return;
        rec.uboBytes.resize(layout.blockSize, 0);
        rec.authoredWorldComponents.clear();
        for (const auto& p : layout.params) {
            f32 value[4];
            defaultInUnits(p, world_unit_scale_, value);
            std::memcpy(rec.uboBytes.data() + p.offset, value, p.arity * sizeof(f32));
        }
        rec.uboDirty = true;
    }

    /// A slot's default at @p scale units to the reference: a length times it, a rate per length over it, any other as declared.
    static void defaultInUnits(const MaterialParamSlot& p, f32 scale, f32* out) {
        const f32 k = defaultUnitScale(p, scale);
        for (u32 i = 0; i < 4; ++i) out[i] = p.defaults[i] * k;
    }

    static f32 defaultUnitScale(const MaterialParamSlot& p, f32 scale) {
        return p.worldUnits > 0 ? scale : p.worldUnits < 0 ? 1.0f / scale : 1.0f;
    }

    /// The project's units per metre over the reference 100: what a world-unit default is scaled by.
    f32 world_unit_scale_ = 1.0f;

    std::unordered_map<u32, MaterialRecord> materials_;
    std::unordered_map<u32, MaterialUniformLayout> layouts_;
    mutable std::optional<u8> layout_uses_;
    /// The blocks bindThrough writes, one per draw of a frame, and their sizes.
    std::vector<std::pair<BufferHandle, u32>> through_ubos_;
    /// The last material and layout asked for (find, layoutFor); forgotten whenever either map erases (forgetLookups).
    mutable u32 last_material_id_ = 0;
    mutable const MaterialRecord* last_material_ = nullptr;
    mutable u32 last_layout_id_ = 0;
    mutable const MaterialUniformLayout* last_layout_ = nullptr;
    void forgetLookups() {
        last_material_ = nullptr; last_material_id_ = 0; last_layout_ = nullptr; last_layout_id_ = 0;
        // A record went: a pointer anyone kept to one may be to it.
        store_revision_ = nextRevision();
    }
    /// The revision a changed material takes, which the store as a whole takes too.
    u64 revise() { return store_revision_ = nextRevision(); }
    u64 store_revision_ = nextRevision();
    /** Every material on @p shader takes a new revision: its layout changed or went. */
    void reviseMaterialsOf(resource::ShaderHandle shader) {
        for (auto& [id, rec] : materials_) if (rec.shaderRef == shader) rec.revision = revise();
    }

    /// A material shader's authored source + features, filed under its handle for
    /// the same reason the layout is: a rebuilt program changes the id.
    struct ShaderSource {
        std::string source;
        std::string features;
        /// Whether the source mentions ES_GBUFFER, found once when it is stored: the mesh path asks it for every draw, and the answer was a
        /// substring search through the whole text each time.
        bool mentionsGbuffer = false;
        /// Whether its gbuffer variant also writes `fragAlbedo` (location 2): a shader written before the
        /// attachment existed writes two outputs, and its pipeline must leave the third alone.
        bool writesAlbedo = false;
        bool takesLight = false;
        /// Whether the source has an ES_OPAQUE branch: only then is an unblended draw worth a program of its own.
        bool mentionsOpaque = false;
        bool standardModel = false;
        bool writesFragmentDepth = false;
        bool optionalSceneDepth = false;
        /// Whether its vertex hook reads the second uv (es_vertexUv1): only then does geometry carrying one it reads no bake
        /// through (a skinned mesh's) want a program that declares it.
        bool readsUv1 = false;
        /// Whether its discards sit under `#ifndef ES_SOLID`: only then is a material that cuts nothing worth a program without them.
        bool mentionsSolid = false;
        bool mentionsNoDetail = false;
        bool mentionsNoWetness = false;
        /// Whether it has an ES_BAKED_SIMPLE branch, and is not the specular-glossiness permutation, whose colour maps are others.
        bool mentionsBakedSimple = false;
    };
    std::unordered_map<u32, ShaderSource> sources_;
    bool lighting_direct_ = false;
    bool lighting_mobile_ = false;
    mutable std::unordered_set<u32> height_fog_programs_;
    /// Per source shader, then (handle, vertex source) → program (0 failed); handles survive device recovery.
    mutable std::unordered_map<u32, std::unordered_map<u64, resource::ShaderHandle>> mesh_programs_;
    mutable std::unordered_map<u32, std::unordered_map<u64, resource::ShaderHandle>> variant_sources_;
    void releaseVariants(const std::unordered_map<u64, resource::ShaderHandle>& variants);
    static u64 sourceDigest(const std::string& vertex, const std::string& fragment);
    /// Programs compiled with ES_GBUFFER (see programWritesGBuffer).
    mutable std::unordered_set<u32> gbuffer_programs_;
    std::function<u32(u32)> premultiplied_output_;
    /// Of those, the ones that write `fragAlbedo` too (see programWritesAlbedo).
    mutable std::unordered_set<u32> albedo_programs_;
    TextureHandle sceneColor_ = TextureHandle::Invalid;
    TextureHandle screenColor_ = TextureHandle::Invalid;
    TextureHandle sceneDepth_ = TextureHandle::Invalid;

public:
    /** @brief How many material program variants have been built. A prewarm counts
     *         what it caused by the difference, rather than by asking again. */
    u32 builtVariantCount() const {
        u32 count = 0;
        for (const auto& [shader, variants] : mesh_programs_) count += static_cast<u32>(variants.size());
        return count;
    }

private:

    /// One material compiled for one vertex source: @p shape distinguishes the
    /// cache entries, @p extraFeatures the engine vertex stage, @p what the log.
    u32 variantProgram(u32 materialId, resource::ResourceManager& resources,
                       u64 shape, std::vector<std::string> extraFeatures,
                       const char* what) const;
    /// variantProgram for a shader by its handle id. @p wrap (WRAP_*) wraps the fragment's colour output, and then a shader that
    /// writes its own vertex stage is accepted: nothing is retargeted, the stage is the one it always had.
    u32 variantForShader(u32 shaderId, resource::ResourceManager& resources, u64 shape,
                         std::vector<std::string> extraFeatures, const char* what, u32 wrap) const;
    /// Where each variant program came from: its shader, its shape and the features added to the shader's own.
    struct ProgramOrigin {
        u32 shaderId;
        u64 shape;
        std::vector<std::string> extra;
        std::optional<bool> fragmentDepth = std::nullopt;
    };
    mutable std::unordered_map<u32, ProgramOrigin> program_origins_;
    u32 prepassCoverageVariant(u32 shaderId, resource::ResourceManager& resources, u64 shape, bool sampleMask) const;
    /// Wrapped twins by (program << 2 | wrap).
    mutable std::unordered_map<u64, u32> wrapped_programs_;
    GfxDevice* device_ = nullptr;
    resource::ResourceManager* resources_ = nullptr;
    TextureHandle defaultWhite_ = TextureHandle::Invalid;
    TextureHandle defaultBlack_ = TextureHandle::Invalid;
    TextureHandle defaultFlatNormal_ = TextureHandle::Invalid;
    TextureHandle defaultRipples_ = TextureHandle::Invalid;
    TextureHandle defaultWhiteArray_ = TextureHandle::Invalid;
    TextureHandle defaultBlackArray_ = TextureHandle::Invalid;
    TextureHandle defaultFlatNormalArray_ = TextureHandle::Invalid;
};

}  // namespace esengine
