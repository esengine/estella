// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Unified submission face: BatchBuilder is the ONLY DrawCommand producer, and every
// stream (Batch quads, shape vertices, particle instances) routes through it. Drives
// pushBatchDraw / appendIndexedDraw / appendQuad against a real TransientBufferPool +
// DrawList over the MockGfxDevice and asserts the per-stream baseVertex math, the
// texture-slot rules, instanced command assembly, sort/merge behavior, clip stamping,
// and execute() dispatch — the invariants the per-plugin hand-rolled paths used to own.
#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <algorithm>
#include <cmath>
#include <doctest.h>

#include "MockGfxDevice.hpp"
#include "esengine/renderer/draw/BatchBuilder.hpp"
#include "esengine/renderer/draw/BatchTint.hpp"
#include "esengine/renderer/draw/ImmediateDraw.hpp"
#include "esengine/renderer/draw/DrawList.hpp"
#include "esengine/renderer/store/InstanceConstants.hpp"
#include "esengine/renderer/store/MaterialStore.hpp"
#include "esengine/renderer/rhi/TransientBufferPool.hpp"
#include "esengine/renderer/rhi/ParticleInstanceData.hpp"
#include "esengine/renderer/frame/PlacementCull.hpp"
#include "esengine/renderer/frame/RenderFrame.hpp"
#include "esengine/renderer/frame/RenderContext.hpp"
#include "esengine/renderer/LightPulse.hpp"
#include "esengine/resource/ResourceManager.hpp"
#include "esengine/resource/ShaderParser.hpp"
#include "esengine/renderer/plugins/UIElementPlugin.hpp"
#include "esengine/renderer/plugins/TextPlugin.hpp"
#include "esengine/renderer/plugins/SpritePlugin.hpp"
#include "esengine/renderer/plugins/TilemapRenderPlugin.hpp"
#ifdef ES_ENABLE_PARTICLES
#include "esengine/renderer/plugins/ParticlePlugin.hpp"
#include "esengine/particle/ParticleWorlds.hpp"
#endif
#include "esengine/tilemap/TilemapWorlds.hpp"
#include "esengine/ecs/components/TilemapLayer.hpp"
#include "esengine/ecs/components/Sprite.hpp"
#include "esengine/ecs/components/BitmapText.hpp"
#include "esengine/ecs/components/GroupOpacity.hpp"
#include "esengine/ecs/components/UINode.hpp"
#include "esengine/ecs/components/UIVisual.hpp"
#include "esengine/ecs/components/UIMask.hpp"
#include "esengine/ecs/components/ContentRect.hpp"
#include "esengine/ecs/components/Interactable.hpp"
#include "esengine/ui/UISystem.hpp"
#include "esengine/ecs/FlatGeometry.hpp"
#include "esengine/ecs/TransformSystem.hpp"
#include "esengine/ecs/components/Hierarchy.hpp"

#include <functional>
#include <limits>
#include <utility>
#include <vector>

using namespace esengine;

TEST_CASE("linear batch tint matches the sRGB product for every byte pair without touching coverage") {
    const auto& tables = mip::mipSrgbTables();
    for (u32 a = 0; a < 256; ++a) {
        for (u32 b = 0; b < 256; ++b) {
            const double product = mip::srgbToLinear(a / 255.0) * mip::srgbToLinear(b / 255.0);
            const double encoded = product <= 0.0031308 ? 12.92 * product : 1.055 * std::pow(product, 1.0 / 2.4) - 0.055;
            const u32 expected = static_cast<u32>(std::round(encoded * 255));
            // Red is tinted, green sees white, blue sees black. The caller owns alpha.
            const u32 color = 0x81000000u | (a * 0x010101u);
            const u32 tint = 0x7200FF00u | b;
            REQUIRE(linearTintRgb(color, tint, tables) == (expected | (a << 8)));
        }
    }
}

TEST_CASE("presented primitives retain depth state and order until the scene pass") {
    MockGfxDevice device;
    std::vector<PipelineDesc> states;
    std::vector<u32> offsets;
    device.observeDrawElements = [&](const PipelineDesc& state, u32 offset) {
        states.push_back(state);
        offsets.push_back(offset);
    };
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    ImmediateDraw draw(device, context, resources);
    draw.init();
    draw.begin(glm::mat4(1.0f), 800, 600);
    draw.deferBegin();
    const int uploads = device.updateBufferCalls;
    const auto line = [&] { draw.line({0, 0}, {10, 0}, {1, 0, 0, 1}, 2); };
    line();
    draw.setDepthState(false, false);
    line();
    draw.setDepthState(true, false);
    line();
    draw.setDepthState(false, true);
    CHECK(device.drawElementsCalls == 0);
    CHECK(device.updateBufferCalls == uploads);
    draw.deferEnd();
    CHECK(device.drawElementsCalls == 0);
    draw.flushDeferred();
    REQUIRE(states.size() == 3);
    CHECK_FALSE(states[0].depthTest);
    CHECK(states[0].depthWrite);
    CHECK_FALSE(states[1].depthTest);
    CHECK_FALSE(states[1].depthWrite);
    CHECK(states[2].depthTest);
    CHECK_FALSE(states[2].depthWrite);
    CHECK((offsets == std::vector<u32>{0, 6 * sizeof(u32), 12 * sizeof(u32)}));
    draw.flushDeferred();
    CHECK(device.drawElementsCalls == 3);
    draw.begin(glm::mat4(1.0f), 800, 600);
    line();
    draw.end();
    CHECK(device.drawElementsCalls == 4);
    CHECK(offsets.back() == 0);
    draw.shutdown();
    resources.shutdown();
}

namespace {

struct Harness {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    DrawList list;
    ClipState clips;

    Harness() {
        pool.init(64 * 1024, 16 * 1024);
        pool.beginFrame();
    }
    ~Harness() { pool.shutdown(); }
};

struct NineSlicePlugin : UIElementPlugin {
    using BatchPlugin::emitNineSlice;
    using BatchPlugin::emitRadialFill;
};

BatchDrawKey quadKey(u32 textureId, i32 layer = 0) {
    BatchDrawKey key{};
    key.stage = RenderStage::Transparent;
    key.layer = layer;
    key.shaderId = 7;
    key.blend = BlendMode::Normal;
    key.textureId = textureId;
    key.type = RenderType::Sprite;
    return key;
}

// The 48-byte record the Shape stream is laid out for (mirrors ShapePlugin's format).
struct TestShapeVertex {
    f32 px, py, ux, uy;
    f32 cr, cg, cb, ca;
    f32 shapeType, halfW, halfH, cornerRadius;
};
static_assert(sizeof(TestShapeVertex) == 48, "shape record must match the Shape stream stride");

}  // namespace

TEST_CASE("scene input queries follow the live layouts of submitted materials") {
    Harness h;
    MaterialStore materials;
    const resource::ShaderHandle shader{1};
    const resource::ShaderHandle unused{2};
    MaterialRecord material;
    material.shaderRef = shader;
    materials.define(7, material);
    auto key = quadKey(1);
    key.materialId = 7;
    pushBatchDraw(h.list, h.clips, 0, 0, 0, 6, key);
    h.list.finalize(h.pool);

    const auto expectInputs = [&](bool expected) {
        CHECK(h.list.anyNeedsScenePicture(materials) == expected);
        CHECK(h.list.anyUsesSceneColor(materials) == expected);
        CHECK(h.list.anyUsesScreenColor(materials) == expected);
    };
    expectInputs(false);

    MaterialUniformLayout layout;
    layout.textures = {{"u_sceneColor", 8}, {"u_screenColor", 9}};
    layout.params.push_back(MaterialParamSlot{"u_blendDistance", 0, 1});
    materials.registerLayout(unused, layout);
    expectInputs(false);

    materials.registerLayout(shader, layout);
    expectInputs(true);
    materials.registerLayout(shader, {});
    expectInputs(false);

    materials.forgetShader(unused);
    materials.registerLayout(shader, layout);
    expectInputs(true);
    materials.forgetShader(shader);
    expectInputs(false);
    CHECK_FALSE(materials.hasLayoutUse(MaterialStore::LayoutUse::ScenePicture));
    CHECK_FALSE(materials.hasLayoutUse(MaterialStore::LayoutUse::SceneColor));
    CHECK_FALSE(materials.hasLayoutUse(MaterialStore::LayoutUse::ScreenColor));

    materials.registerLayout(shader, layout);
    expectInputs(true);
    materials.clear();
    expectInputs(false);
}

TEST_CASE("mesh previews follow the material tint without replacing instance coverage") {
    MaterialStore materials;
    MaterialRecord record;
    record.shaderRef = resource::ShaderHandle{42};
    materials.define(1, record);
    const auto tint = [&] { return materials.previewTint(*materials.find(1)); };
    CHECK(tint() == glm::vec4(1.0f));
    MaterialUniformLayout layout;
    layout.blockSize = 32;
    layout.params.push_back({"u_other", 0, 4, {1, 0, 0, 0}});
    layout.params.push_back({"u_tint", 16, 4, {0.25f, 0.5f, 0.75f, 0.0f}});
    materials.registerLayout(record.shaderRef, layout);
    CHECK(tint() == glm::vec4(0.25f, 0.5f, 0.75f, 1.0f));
    const f32 changed[] = {0.5f, 0.25f, 1.0f, 0.5f};
    materials.setUniform(1, "u_tint", changed, 4);
    CHECK(tint() == glm::vec4(0.5f, 0.25f, 1.0f, 1.0f));
    layout.params.back().arity = 1;
    materials.registerLayout(record.shaderRef, layout);
    CHECK(tint() == glm::vec4(1.0f));
}

TEST_CASE("lit meshes skip the GL atlas filter until shadows are requested") {
    struct Capture : MockGfxDevice {
        std::string fragment;
        bool backendCreateProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* binds,
                                  u32 count, std::string* log, GfxShaderStage* stage) override {
            fragment = source.fragmentSrc;
            return MockGfxDevice::backendCreateProgram(id, source, binds, count, log, stage);
        }
    } device;
    resource::ResourceManager resources;
    resources.init(device);
    MaterialStore materials;
    materials.setDevice(&device);
    materials.setResourceManager(&resources);
    const auto shader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(shader, R"(#pragma shader "Lit ground"
#pragma version 300 es
#pragma domain Lit
#pragma fragment
out vec4 fragColor;
void main() {
    fragColor = vec4(applyLightingPBR(vec3(1.0), vec3(0,1,0), vec3(0.0), vec3(0,1,0), 0.0, 0.5, 0.5, 1.0), 1.0);
}
#pragma end
)", "");
    MaterialRecord record;
    record.shaderRef = shader;
    materials.define(1, record);
    const auto withoutAtlas = [&] {
        MaterialStore::MeshSceneLighting lighting;
        lighting.shadowAtlas = false;
        return materials.meshProgram(1, resources, true, false, false, false, false, false, false, false, false,
                                     true, false, lighting);
    };
    const u32 light = withoutAtlas();
    REQUIRE(light != 0);
    CHECK(device.fragment.find("#define ES_NO_SHADOW_ATLAS") != std::string::npos);
    CHECK(device.fragment.find("#define ES_RECEIVE_SHADOW") != std::string::npos);
    CHECK(withoutAtlas() == light);
    const u32 full = materials.meshProgram(1, resources, true);
    REQUIRE(full != 0);
    CHECK(full != light);
    CHECK(device.fragment.find("#define ES_NO_SHADOW_ATLAS") == std::string::npos);
    CHECK(withoutAtlas() == full);
    CHECK(materials.builtVariantCount() == 2);
}

TEST_CASE("lit meshes leave out the underwater sun and the positional lights the frame does not have") {
    struct Capture : MockGfxDevice {
        std::string fragment;
        bool backendCreateProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* binds,
                                  u32 count, std::string* log, GfxShaderStage* stage) override {
            fragment = source.fragmentSrc;
            return MockGfxDevice::backendCreateProgram(id, source, binds, count, log, stage);
        }
    } device;
    resource::ResourceManager resources;
    resources.init(device);
    MaterialStore materials;
    materials.setDevice(&device);
    materials.setResourceManager(&resources);
    const auto shader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(shader, R"(#pragma shader "Lit ground"
#pragma version 300 es
#pragma domain Lit
#pragma fragment
out vec4 fragColor;
void main() {
    fragColor = vec4(applyLightingPBR(vec3(1.0), vec3(0,1,0), vec3(0.0), vec3(0,1,0), 0.0, 0.5, 0.5, 1.0), 1.0);
}
#pragma end
)", "");
    MaterialRecord record;
    record.shaderRef = shader;
    materials.define(1, record);
    const auto programFor = [&](bool waterSun, bool positionalLights) {
        MaterialStore::MeshSceneLighting lighting;
        lighting.waterSun = waterSun;
        lighting.positionalLights = positionalLights;
        return materials.meshProgram(1, resources, true, false, false, false, false, false, false, false, false,
                                     true, false, lighting);
    };
    const auto defines = [&](const char* name) { return device.fragment.find(std::string("#define ") + name) != std::string::npos; };

    const u32 sunOnly = programFor(false, false);
    REQUIRE(sunOnly != 0);
    CHECK(defines("ES_NO_WATER_SUN"));
    CHECK(defines("ES_DIRECTIONAL_LIGHTS_ONLY"));
    CHECK(programFor(false, false) == sunOnly);

    // A point light comes in: its own program, without the directional-only switch, made once.
    const u32 withLamp = programFor(false, true);
    REQUIRE(withLamp != 0);
    CHECK(withLamp != sunOnly);
    CHECK(defines("ES_NO_WATER_SUN"));
    CHECK_FALSE(defines("ES_DIRECTIONAL_LIGHTS_ONLY"));

    // Water comes in: the full program. Each answer keeps its program, so the light going again links nothing new.
    const u32 full = programFor(true, true);
    REQUIRE(full != 0);
    CHECK_FALSE(defines("ES_NO_WATER_SUN"));
    CHECK_FALSE(defines("ES_DIRECTIONAL_LIGHTS_ONLY"));
    CHECK(full == materials.meshProgram(1, resources, true));
    CHECK(programFor(false, false) == sunOnly);
    CHECK(programFor(false, true) == withLamp);
    CHECK(materials.builtVariantCount() == 3);
}

TEST_CASE("the mobile lighting setting and a frame without distance fog give a lit mesh its own program") {
    struct Capture : MockGfxDevice {
        std::string fragment;
        bool backendCreateProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* binds,
                                  u32 count, std::string* log, GfxShaderStage* stage) override {
            fragment = source.fragmentSrc;
            return MockGfxDevice::backendCreateProgram(id, source, binds, count, log, stage);
        }
    } device;
    resource::ResourceManager resources;
    resources.init(device);
    MaterialStore materials;
    materials.setDevice(&device);
    materials.setResourceManager(&resources);
    const auto shader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(shader, R"(#pragma shader "Lit ground"
#pragma version 300 es
#pragma domain Lit
#pragma fragment
out vec4 fragColor;
void main() {
    fragColor = vec4(applyLightingPBR(vec3(1.0), vec3(0,1,0), vec3(0.0), vec3(0,1,0), 0.0, 0.5, 0.5, 1.0), 1.0);
}
#pragma end
)", "");
    MaterialRecord record;
    record.shaderRef = shader;
    materials.define(1, record);
    const auto programFor = [&](bool distanceFog) {
        MaterialStore::MeshSceneLighting lighting;
        lighting.fog = distanceFog ? SceneFogDraw::Distance : SceneFogDraw::None;
        return materials.meshProgram(1, resources, true, false, false, false, false, false, false, false, false,
                                     true, false, lighting);
    };
    const auto defines = [&](const char* name) { return device.fragment.find(std::string("#define ") + name) != std::string::npos; };

    materials.setLightingDirect(true);
    materials.setLightingMobile(true);
    const u32 mobile = programFor(true);
    REQUIRE(mobile != 0);
    CHECK(defines("ES_LIGHT_DIRECT"));
    CHECK(defines("ES_LIGHT_MOBILE"));
    CHECK_FALSE(defines("ES_NO_DISTANCE_FOG"));

    const u32 mobileNoFog = programFor(false);
    REQUIRE(mobileNoFog != 0);
    CHECK(mobileNoFog != mobile);
    CHECK(defines("ES_LIGHT_MOBILE"));
    CHECK(defines("ES_NO_DISTANCE_FOG"));

    // Mobile without direct is not a level of its own: the setting turns both on.
    materials.setLightingMobile(false);
    const u32 direct = programFor(true);
    REQUIRE(direct != 0);
    CHECK(direct != mobile);
    CHECK(defines("ES_LIGHT_DIRECT"));
    CHECK_FALSE(defines("ES_LIGHT_MOBILE"));
    materials.setLightingDirect(false);
    materials.setLightingMobile(true);
    programFor(true);
    CHECK_FALSE(defines("ES_LIGHT_MOBILE"));
}

TEST_CASE("an opaque draw of a material that cuts and fades nothing takes a program without its discards") {
    struct Capture : MockGfxDevice {
        std::string fragment;
        bool backendCreateProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* binds,
                                  u32 count, std::string* log, GfxShaderStage* stage) override {
            fragment = source.fragmentSrc;
            return MockGfxDevice::backendCreateProgram(id, source, binds, count, log, stage);
        }
    } device;
    resource::ResourceManager resources;
    resources.init(device);
    MaterialStore materials;
    materials.setDevice(&device);
    materials.setResourceManager(&resources);
    constexpr const char* source = R"(#pragma shader "Cut"
#pragma version 300 es
#pragma domain Unlit
#pragma param u_alphaCutoff float default(0) range(0,1)
#pragma coverage u_alphaCutoff
#pragma param u_nearFade float default(0)
#pragma fragment
out vec4 fragColor;
void main() {
    float alpha = 1.0;
#ifndef ES_SOLID
    if (u_alphaCutoff > 0.0) discard;
    if (u_nearFade > 0.0) discard;
#endif
#ifdef ES_OPAQUE
    alpha = 1.0;
#endif
    fragColor = vec4(1.0, 1.0, 1.0, alpha);
}
#pragma end
)";
    const auto shader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(shader, source, "");
    materials.registerLayout(shader, MaterialStore::layoutOf(resource::ShaderParser::parse(source)));
    MaterialRecord record;
    record.shaderRef = shader;
    materials.define(1, record);
    const auto opaqueProgram = [&] {
        return materials.meshProgram(1, resources, true, false, false, false, false, false, false, /*opaque=*/true);
    };
    const auto defines = [&](const char* name) { return device.fragment.find(std::string("#define ") + name) != std::string::npos; };

    const u32 solid = opaqueProgram();
    REQUIRE(solid != 0);
    CHECK(defines("ES_SOLID"));
    CHECK(defines("ES_OPAQUE"));
    const u64 solidFamily = materials.meshProgramFamily(*materials.find(1), false);

    // A cutoff, or a near fade, is a discard the program must keep, and a family of its own in the frame's cache.
    for (const char* name : {"u_alphaCutoff", "u_nearFade"}) {
        const f32 on = 0.5f;
        materials.setUniform(1, name, &on, 1);
        const u32 cutting = opaqueProgram();
        REQUIRE(cutting != 0);
        CHECK(cutting != solid);
        CHECK_FALSE(defines("ES_SOLID"));
        CHECK(materials.meshProgramFamily(*materials.find(1), false) != solidFamily);
        const f32 off = 0.0f;
        materials.setUniform(1, name, &off, 1);
        CHECK(opaqueProgram() == solid);
    }
    // A blended draw keeps the general program: its discards are its edges.
    materials.meshProgram(1, resources, true);
    CHECK_FALSE(defines("ES_SOLID"));
    materials.clear();
}

TEST_CASE("a rough dielectric its lightmap lights whole takes the simple baked program, and nothing else does") {
    struct Capture : MockGfxDevice {
        std::string fragment;
        bool backendCreateProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* binds,
                                  u32 count, std::string* log, GfxShaderStage* stage) override {
            fragment = source.fragmentSrc;
            return MockGfxDevice::backendCreateProgram(id, source, binds, count, log, stage);
        }
    } device;
    resource::ResourceManager resources;
    resources.init(device);
    MaterialStore materials;
    materials.setDevice(&device);
    materials.setResourceManager(&resources);
    constexpr const char* source = R"(#pragma shader "Baked"
#pragma version 300 es
#pragma domain Lit
#pragma param u_ior float default(1.5)
#pragma param u_clearcoat float default(0)
#pragma param u_anisotropy float default(0)
#pragma param u_translucency float default(0)
#pragma param u_iridescence float default(0)
#pragma param u_transmission float default(0)
#pragma param u_sheenColor color default(0,0,0,1)
#pragma param u_detailSize float default(0)
#pragma param u_wetness float default(0)
#pragma param u_metallic float default(0)
#pragma param u_roughness float default(1)
#pragma param u_subsurface float default(0)
#pragma param u_emissive color default(0,0,0,1)
#pragma param u_normalScale float default(1)
#pragma param u_occlusionStrength float default(1)
#pragma param u_normalMap texture default(flatnormal)
#pragma param u_occlusionMap texture default(white)
#pragma param u_metallicRoughnessMap texture default(white)
#pragma fragment
out vec4 fragColor;
void main() {
#ifdef ES_BAKED_SIMPLE
    fragColor = vec4(1.0);
#else
    fragColor = vec4(applyLightingPBR(vec3(1.0), vec3(0,1,0), vec3(0.0), vec3(0,1,0), 0.0, 0.5, 0.5, 1.0), 1.0);
#endif
#ifdef ES_OPAQUE
    fragColor.a = 1.0;
#endif
}
#pragma end
)";
    const auto shader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(shader, source, "");
    materials.registerLayout(shader, MaterialStore::layoutOf(resource::ShaderParser::parse(source)));
    materials.setLightingDirect(true);
    materials.setLightingMobile(true);
    u32 next = 1;
    const auto simple = [&](const std::function<void(u32)>& author, bool lightmapped = true, bool asked = true, bool lit = false) {
        const u32 id = next++;
        MaterialRecord record;
        record.shaderRef = shader;
        materials.define(id, record);
        author(id);
        MaterialStore::MeshSceneLighting lighting;
        lighting.directLight = lit;
        lighting.simpleBaked = asked;
        device.fragment.clear();
        const u32 program = materials.meshProgram(id, resources, true, false, false, lightmapped, false, false, false, /*opaque=*/true, false,
                                                  true, false, lighting);
        REQUIRE(program != 0);
        static std::unordered_map<u32, bool> made;
        if (!device.fragment.empty()) made[program] = device.fragment.find("#define ES_BAKED_SIMPLE") != std::string::npos;
        return made.at(program);
    };
    const auto set = [&](const char* name, std::vector<f32> v) {
        return [&materials, name, v](u32 id) { materials.setUniform(id, name, v.data(), static_cast<u32>(v.size())); };
    };
    const auto mapped = [&](const char* name, f32 roughness) {
        return [&materials, name, roughness](u32 id) {
            materials.setTexture(id, name, resource::TextureHandle(1));
            materials.setUniform(id, "u_roughness", &roughness, 1);
        };
    };
    const auto plain = [](u32) {};
    CHECK(simple(plain));
    CHECK_FALSE(simple(plain, /*lightmapped=*/false));
    CHECK_FALSE(simple(plain, true, /*asked=*/false));
    CHECK_FALSE(simple(plain, true, true, /*lit=*/true));
    CHECK_FALSE(simple(set("u_metallic", {0.5f})));
    CHECK_FALSE(simple(set("u_emissive", {0.0f, 0.2f, 0.0f, 1.0f})));
    CHECK_FALSE(simple(set("u_clearcoat", {1.0f})));
    CHECK_FALSE(simple(set("u_wetness", {1.0f})));
    CHECK_FALSE(simple(set("u_subsurface", {1.0f})));
    // Smooth is as good as rough until a normal map breaks its reflection up.
    CHECK(simple(set("u_roughness", {0.2f})));
    CHECK(simple(mapped("u_normalMap", 0.9f)));
    CHECK_FALSE(simple(mapped("u_normalMap", 0.2f)));
    CHECK_FALSE(simple(mapped("u_occlusionMap", 0.9f)));
    CHECK_FALSE(simple(mapped("u_metallicRoughnessMap", 0.9f)));
}

TEST_CASE("a material whose detail size or wetness is zero draws with a program that leaves that part out") {
    struct Capture : MockGfxDevice {
        std::string fragment;
        bool backendCreateProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* binds,
                                  u32 count, std::string* log, GfxShaderStage* stage) override {
            fragment = source.fragmentSrc;
            return MockGfxDevice::backendCreateProgram(id, source, binds, count, log, stage);
        }
    } device;
    resource::ResourceManager resources;
    resources.init(device);
    MaterialStore materials;
    materials.setDevice(&device);
    materials.setResourceManager(&resources);
    constexpr const char* source = R"(#pragma shader "Layers"
#pragma version 300 es
#pragma domain Unlit
#pragma param u_detailSize float default(0)
#pragma param u_wetness float default(0)
#pragma fragment
out vec4 fragColor;
void main() {
    vec3 c = vec3(0.5);
#ifndef ES_NO_DETAIL
    if (u_detailSize > 0.0) c *= 2.0;
#endif
#ifndef ES_NO_WETNESS
    if (u_wetness > 0.0) c *= 0.5;
#endif
    fragColor = vec4(c, 1.0);
}
#pragma end
)";
    const auto shader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(shader, source, "");
    materials.registerLayout(shader, MaterialStore::layoutOf(resource::ShaderParser::parse(source)));
    MaterialRecord record;
    record.shaderRef = shader;
    materials.define(1, record);
    const auto program = [&] { return materials.meshProgram(1, resources, true); };
    const auto defines = [&](const char* name) { return device.fragment.find(std::string("#define ") + name) != std::string::npos; };

    const u32 bare = program();
    REQUIRE(bare != 0);
    CHECK(defines("ES_NO_DETAIL"));
    CHECK(defines("ES_NO_WETNESS"));
    const u64 bareFamily = materials.meshProgramFamily(*materials.find(1), false);
    for (const char* name : {"u_detailSize", "u_wetness"}) {
        const f32 on = 1.0f;
        materials.setUniform(1, name, &on, 1);
        const u32 layered = program();
        REQUIRE(layered != 0);
        CHECK(layered != bare);
        CHECK(defines(name[2] == 'd' ? "ES_NO_WETNESS" : "ES_NO_DETAIL"));
        CHECK_FALSE(defines(name[2] == 'd' ? "ES_NO_DETAIL" : "ES_NO_WETNESS"));
        CHECK(materials.meshProgramFamily(*materials.find(1), false) != bareFamily);
        const f32 off = 0.0f;
        materials.setUniform(1, name, &off, 1);
        CHECK(program() == bare);
    }
    // The G-buffer's surface pass draws what the colour pass shades, so it never asks for a program without a part.
    device.fragment.clear();
    materials.meshProgram(1, resources, true, false, false, false, false, false, false, false, /*surfaceOnly=*/true);
    CHECK_FALSE(defines("ES_NO_DETAIL"));
    materials.clear();
}

TEST_CASE("standard Model draws keep the general program ready for live material edits") {
    MockGfxDevice device;
    resource::ResourceManager resources;
    resources.init(device);
    MaterialStore materials;
    materials.setDevice(&device);
    materials.setResourceManager(&resources);
    constexpr const char* source = R"(#pragma shader "Model"
#pragma version 300 es
#pragma domain Unlit
#pragma feature ES_MODEL_STANDARD
#pragma param u_ior float default(1.5)
#pragma param u_clearcoat float default(0)
#pragma param u_anisotropy float default(0)
#pragma param u_translucency float default(0)
#pragma param u_iridescence float default(0)
#pragma param u_transmission float default(0)
#pragma param u_sheenColor color default(0,0,0,1)
#pragma fragment
out vec4 fragColor;
void main() {
#ifdef ES_MODEL_STANDARD
    fragColor = vec4(0.25);
#else
    fragColor = vec4(1.0);
#endif
}
#pragma end
)";
    const auto shader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(shader, source, "");
    materials.registerLayout(shader, MaterialStore::layoutOf(resource::ShaderParser::parse(source)));
    MaterialRecord record;
    record.shaderRef = shader;
    materials.define(1, record);

    device.programsReady = false;
    const u32 general = materials.meshProgram(1, resources, true);
    REQUIRE(general != 0);
    CHECK(materials.builtVariantCount() == 1);
    device.checkProgramReady = [general](u32 id) { return id == general; };
    CHECK(materials.meshProgram(1, resources, true) == general);
    CHECK(materials.builtVariantCount() == 2);
    device.checkProgramReady = {};
    device.programsReady = true;
    const u32 standard = materials.meshProgram(1, resources, true);
    REQUIRE(standard != 0);
    CHECK(standard != general);

    for (const char* name : {"u_clearcoat", "u_anisotropy", "u_translucency", "u_iridescence", "u_transmission", "u_ior"}) {
        const f32 active = 0.7f;
        materials.setUniform(1, name, &active, 1);
        CHECK(materials.meshProgram(1, resources, true) == general);
        const f32 neutral = std::string_view(name) == "u_ior" ? 1.5f : 0.0f;
        materials.setUniform(1, name, &neutral, 1);
        CHECK(materials.meshProgram(1, resources, true) == standard);
    }
    const f32 sheen[] = {0.0f, 0.3f, 0.0f, 1.0f};
    materials.setUniform(1, "u_sheenColor", sheen, 4);
    CHECK(materials.meshProgram(1, resources, true) == general);
    CHECK(materials.builtVariantCount() == 2);

    // This record has no packed values, so replacing the layout changes its effective defaults.
    materials.define(2, record);
    CHECK(materials.meshProgram(2, resources, true) == standard);
    auto revised = MaterialStore::layoutOf(resource::ShaderParser::parse(source));
    REQUIRE(revised.params.front().name == "u_ior");
    revised.params.front().defaults[0] = 1.8f;
    materials.registerLayout(shader, revised);
    CHECK(materials.meshProgram(2, resources, true) == general);
    revised.params.front().defaults[0] = 1.5f;
    materials.registerLayout(shader, revised);
    CHECK(materials.meshProgram(2, resources, true) == standard);
    materials.clear();
}

TEST_CASE("large changing draw keys preserve exact order, ties and cached permutations") {
    Harness h;
    for (const u32 count : { 127u, 511u, 512u, 8193u, 1031u }) {
        for (u32 pass = 0; pass < 5; ++pass) {
            h.list.clear();
            std::vector<std::pair<u64, u32>> expected;
            u64 state = 0x791e32347f113b93ull;
            for (u32 i = 0; i < count; ++i) {
                state = state * 6364136223846793005ull + 1;
                DrawCommand cmd{};
                // Sparse high bits, a repeat with new payloads, every byte, ordered, then reverse.
                cmd.sort_key = pass < 2 ? (state & 0x810000ff00000f00ull)
                    : pass == 2 ? state : pass == 3 ? i : count - i;
                cmd.shader_id = count * pass + i + 1;
                cmd.index_count = 6;
                h.list.push(cmd);
                expected.emplace_back(cmd.sort_key, cmd.shader_id);
            }
            std::sort(expected.begin(), expected.end());
            h.list.finalize(h.pool);
            REQUIRE(h.list.commandCount() == count);
            u64 lo = 0, hi = 0;
            REQUIRE(h.list.finalizedSortKeyRange(lo, hi));
            CHECK(lo == expected.front().first);
            CHECK(hi == expected.back().first);
            for (u32 i = 0; i < count; ++i) {
                REQUIRE(h.list.command(i).sort_key == expected[i].first);
                REQUIRE(h.list.command(i).shader_id == expected[i].second);
            }
        }
    }
}

TEST_CASE("optional draw blocks bind zero once and restore it after a populated range") {
    Harness h;
    PerDrawBlocks clip, planar, probe;
    clip.init(h.device, sizeof(ClipConstants));
    planar.init(h.device, sizeof(PlanarConstants));
    probe.init(h.device, PROBE_BLOCK_BYTES);
    ClipConstants soft{};
    soft.edge = glm::vec4(1.0f);
    const u32 clipIndex = h.list.addClip(soft);
    for (u32 i = 0; i < 5; ++i) {
        DrawCommand cmd{};
        cmd.sort_key = i;
        cmd.shader_id = i + 1;
        cmd.index_count = 6;
        cmd.clip_index = i == 2 ? clipIndex : 0;
        h.list.push(cmd);
    }
    h.list.finalize(h.pool);

    std::vector<int> binds;
    std::vector<u32> clipSizes;
    h.device.observeDrawElements = [&](const PipelineDesc&, u32) {
        binds.push_back(h.device.setUniformBufferCalls);
        CHECK(h.device.lastUniformBufferSlot == CLIP_CONSTANTS_BINDING);
        clipSizes.push_back(h.device.lastUniformSize);
    };
    const auto submit = [&] {
        MaterialStore materials;
        h.list.execute(h.device, h.pool, materials, 0, nullptr, {.probe = &probe, .planar = &planar, .clip = &clip});
    };
    submit();
    CHECK(binds == std::vector<int>{3, 3, 4, 5, 5});
    CHECK(clipSizes == std::vector<u32>{0, 0, sizeof(ClipConstants), 0, 0});

    h.device.setUniformBuffer(CLIP_CONSTANTS_BINDING, BufferHandle{99}, 0, sizeof(ClipConstants));
    binds.clear();
    clipSizes.clear();
    submit();
    CHECK(binds == std::vector<int>{9, 9, 10, 11, 11});
    CHECK(clipSizes == std::vector<u32>{0, 0, sizeof(ClipConstants), 0, 0});
    clip.shutdown();
    planar.shutdown();
    probe.shutdown();
}

TEST_CASE("pool reports each stream's vertex stride (single source for baseVertex math)") {
    Harness h;
    CHECK(h.pool.vertexStride(LayoutId::Batch) == sizeof(BatchVertex));
    CHECK(h.pool.vertexStride(LayoutId::Shape) == sizeof(TestShapeVertex));
    CHECK(h.pool.vertexStride(LayoutId::ParticleInstance) == sizeof(ParticleInstanceData));
}

TEST_CASE("particle input layout matches the shared instance record") {
    Harness h;
    const auto* layout = h.device.vertexLayoutDesc(h.pool.layoutHandle(LayoutId::ParticleInstance));
    REQUIRE(layout != nullptr);
    REQUIRE(layout->attributeCount == 8);
    CHECK(layout->strides[1] == sizeof(ParticleInstanceData));
    CHECK(layout->instanceStep[1]);
    CHECK(layout->attributes[4].offset == offsetof(ParticleInstanceData, rotation));
    CHECK(layout->attributes[4].components == 2);
    CHECK(layout->attributes[5].offset == offsetof(ParticleInstanceData, color));
    CHECK(layout->attributes[5].type == GfxDataType::UnsignedByte);
    CHECK(layout->attributes[5].normalized);
    CHECK(layout->attributes[7].offset == offsetof(ParticleInstanceData, age));
}

#ifdef ES_ENABLE_PARTICLES
TEST_CASE("particle trail heads share the particle's render origin in world and local space") {
    struct RestoreOrigin { ~RestoreOrigin() { setRenderOrigin(glm::dvec3(0.0)); } } restore;
    const glm::vec3 origin{100000.0f, -20000.0f, 90.0f};
    setRenderOrigin(glm::dvec3(origin));
    for (const auto space : {ecs::SimulationSpace::World, ecs::SimulationSpace::Local}) {
        CAPTURE(static_cast<i32>(space));
        Harness h;
        RenderContext context(h.device);
        resource::ResourceManager resources;
        resources.init(h.device);
        ecs::Registry registry;
        const auto entity = registry.create();
        auto& transform = registry.emplace<ecs::Transform>(entity);
        transform.worldPosition = origin + glm::vec3(24, -10, 6);
        transform.worldRotation = glm::angleAxis(glm::half_pi<f32>(), glm::vec3(0, 0, 1));
        transform.worldScale = {2, 3, 1};
        transform.decomposed_ = true;
        auto& emitter = registry.emplace<ecs::ParticleEmitter>(entity);
        emitter.simulationSpace = static_cast<i32>(space);
        emitter.rate = emitter.speedMin = emitter.speedMax = 0;
        emitter.trailEnabled = true;
        emitter.trailMinDistance = 0.1f;
        particle::ParticleWorlds worlds(RandomSource{41});
        const auto simulation = worlds.forRegistry(registry);
        simulation->update(registry, 0.0f);
        REQUIRE(simulation->emitAt(registry, entity, 1, transform.worldPosition, {0, 1, 0}, {30, 20, 8}) == 1);
        for (int step = 0; step < 4; ++step) simulation->update(registry, 1.0f / 60.0f);

        ParticlePlugin plugin;
        plugin.setWorlds(&worlds);
        RenderFrameContext frame{context, resources};
        plugin.init(frame);
        Frustum frustum;
        RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frame, {}};
        collect.camera = computeCameraView(glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f));
        plugin.collect(collect);

        REQUIRE(h.pool.vertexBytesUsed(LayoutId::ParticleInstance) == sizeof(ParticleInstanceData));
        const auto& particle = *reinterpret_cast<const ParticleInstanceData*>(h.pool.vertexData(LayoutId::ParticleInstance));
        const auto count = h.pool.vertexBytesUsed(LayoutId::Batch) / sizeof(BatchVertex);
        REQUIRE(count >= 4);
        const auto* trail = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
        const auto head = (trail[count - 2].position + trail[count - 1].position) * 0.5f;
        CHECK(head.x == doctest::Approx(particle.px));
        CHECK(head.y == doctest::Approx(particle.py));
        CHECK(head.z == doctest::Approx(particle.pz));
        resources.shutdown();
    }
}
#endif

TEST_CASE("tilemaps: rotation places cached quads and inverts distant chunk culling") {
    for (auto grid : {tilemap::GridType::Orthogonal, tilemap::GridType::Isometric,
                      tilemap::GridType::StaggeredIsometric, tilemap::GridType::Hexagonal}) {
        for (bool infinite : {false, true}) for (bool lazy : {false, true}) {
            Harness h;
            RenderContext context(h.device);
            resource::ResourceManager resources;
            resources.init(h.device);
            const u8 pixels[16 * 24 * 4] = {};
            const auto texture = resources.createTexture(resource::ResourceContent::Retained,
                16, 24, pixels, TextureFormat::RGBA8);
            ecs::Registry registry;
            const auto entity = registry.create();
            auto& transform = registry.emplace<ecs::Transform>(entity);
            auto& component = registry.emplace<ecs::TilemapLayer>(entity);
            component.tileset = texture; component.tilesetColumns = 1;
            component.cellSize = {16, 24}; component.originOffset = {3, -2};
            tilemap::TilemapWorlds worlds;
            auto& system = *worlds.select(registry);
            if (infinite) system.initInfiniteLayer(entity, 16, 24);
            else system.initLayer(entity, 96, 16, 16, 24);
            system.setGridType(entity, grid); system.setHexParams(entity, 6, true, false);
            const i32 tx = infinite ? -33 : 64, ty = 2;
            system.setTile(entity, tx, ty, 1);
            f32 lx = 0, ly = 0;
            system.tileToWorld(entity, tx, ty, 0, 0, lx, ly);
            if (grid != tilemap::GridType::Isometric) { lx += 8; ly -= 12; }
            const glm::vec3 localCenter{lx + 3, ly - 2, 0}, origin{20, 30, 0};
            Frustum frustum;
            RenderFrameContext frameContext{context, resources};
            RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
            const auto revision = system.getLayerData(entity)->edit_revision;
            for (f32 angle : {0.0f, .37f, glm::half_pi<f32>(), glm::pi<f32>(), -glm::half_pi<f32>()}) {
                // A plugin per angle: a layer placed anew from one collect to the next is treated as moving and built per frame, which is
                // another test's subject; here each angle is the first time the layer is seen at it.
                TilemapRenderPlugin plugin; plugin.setTilemapWorlds(&worlds); plugin.init(frameContext);
                const auto rotation = glm::angleAxis(angle, glm::vec3{0, 0, 1});
                transform.worldPosition = origin; transform.worldRotation = rotation;
                transform.cachedMatrix_ = glm::translate(glm::mat4{1}, origin) * glm::mat4_cast(rotation);
                transform.decomposed_ = !lazy;
                const auto center = origin + rotation * localCenter;
                const auto projection = glm::ortho(center.x - 4, center.x + 4, center.y - 4, center.y + 4);
                frustum.extractFromMatrix(projection); collect.camera = computeCameraView(projection);
                h.pool.beginFrame(); h.list.clear(); h.device.createdBuffers.clear(); plugin.collect(collect);
                // The layer draws from a strip the GPU holds, so the quad is in the buffer made for it, not in the frame's pool: a draw that names
                // that buffer, for the one tile's six indices.
                REQUIRE(h.list.commandCount() == 1);
                REQUIRE(h.list.command(0).hasPersistentGeometry());
                CHECK(h.list.command(0).index_count == 6);
                REQUIRE(h.pool.vertexBytesUsed(LayoutId::Batch) == 0);
                const MockGfxDevice::CreatedBuffer* vertexBuffer = nullptr;
                for (const auto& made : h.device.createdBuffers) if (made.desc.usage == GfxBufferUsage::Vertex) vertexBuffer = &made;
                REQUIRE(vertexBuffer != nullptr);
                REQUIRE(vertexBuffer->bytes.size() == 4 * sizeof(BatchVertex));
                const auto* vertices = reinterpret_cast<const BatchVertex*>(vertexBuffer->bytes.data());
                const glm::vec3 offsets[] = {{-8, -12, 0}, {8, -12, 0}, {8, 12, 0}, {-8, 12, 0}};
                for (u32 i = 0; i < 4; ++i) {
                    const auto expected = origin + rotation * (localCenter + offsets[i]);
                    CHECK(std::abs(vertices[i].position.x - expected.x) < .002f);
                    CHECK(std::abs(vertices[i].position.y - expected.y) < .002f);
                }
                CHECK(system.getLayerData(entity)->edit_revision == revision);
            }
            resources.shutdown();
        }
    }
}

TEST_CASE("tilemaps: matching layers in queued worlds own different strips until the pass finishes") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    const u8 pixels[16 * 16 * 4] = {};
    const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16, pixels, TextureFormat::RGBA8);
    RenderFrameContext frameContext{context, resources};
    tilemap::TilemapWorlds worlds;
    TilemapRenderPlugin plugin;
    plugin.setTilemapWorlds(&worlds);
    plugin.init(frameContext);
    const auto makeLayer = [&](ecs::Registry& registry, i32 x) {
        const auto e = registry.create();
        auto& layer = registry.emplace<ecs::TilemapLayer>(e);
        layer.tileset = texture; layer.tilesetColumns = 1; layer.cellSize = {16, 16};
        auto tiles = worlds.select(registry);
        tiles->initLayer(e, 16, 16, 16, 16);
        tiles->setTile(e, x, 2, 1);
        return e;
    };
    const auto projection = glm::ortho(0.0f, 256.0f, -256.0f, 0.0f);
    Frustum frustum;
    frustum.extractFromMatrix(projection);
    const auto collect = [&](ecs::Registry& registry) {
        RenderCollectContext pass{registry, frustum, h.clips, h.pool, h.list, frameContext, computeCameraView(projection)};
        plugin.collect(pass);
    };
    ecs::Registry main;
    auto preview = makeUnique<ecs::Registry>();
    const auto a = makeLayer(main, 2);
    REQUIRE(makeLayer(*preview, 9) == a);
    h.pool.beginFrame();
    collect(*preview);
    REQUIRE(h.list.commandCount() == 1);
    const auto previewBuffer = h.list.command(0).vertex_buffer;
    const auto deleted = h.device.deleteBufferCalls;
    preview.reset();
    collect(main);
    REQUIRE(h.list.commandCount() == 2);
    const auto mainBuffer = h.list.command(1).vertex_buffer;
    CHECK(mainBuffer != previewBuffer);
    CHECK(h.device.deleteBufferCalls == deleted);

    h.list.clear();
    plugin.beginPass();
    CHECK(h.device.deleteBufferCalls == deleted + 2);
    collect(main);
    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).vertex_buffer == mainBuffer);
    main.destroy(a);
    REQUIRE_FALSE(worlds.select(main)->hasLayer(a));
    collect(main);
    CHECK(h.list.commandCount() == 1);
    CHECK(h.device.deleteBufferCalls == deleted + 2);
    h.list.clear();
    plugin.beginPass();
    CHECK(h.device.deleteBufferCalls == deleted + 4);
    plugin.shutdown();
    resources.shutdown();
}

TEST_CASE("tilemaps: a layer that has not changed draws again without making or filling a buffer") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    const u8 pixels[16 * 16 * 4] = {};
    const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16, pixels, TextureFormat::RGBA8);
    ecs::Registry registry;
    const auto entity = registry.create();
    auto& transform = registry.emplace<ecs::Transform>(entity);
    auto& component = registry.emplace<ecs::TilemapLayer>(entity);
    component.tileset = texture; component.tilesetColumns = 1; component.cellSize = {16, 16};
    tilemap::TilemapWorlds worlds;
    auto& system = *worlds.select(registry);
    system.initLayer(entity, 64, 64, 16, 16);
    system.setTile(entity, 3, 3, 1);
    Frustum frustum;
    RenderFrameContext frameContext{context, resources};
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
    TilemapRenderPlugin plugin; plugin.setTilemapWorlds(&worlds); plugin.init(frameContext);
    const auto projection = glm::ortho(0.0f, 200.0f, -200.0f, 0.0f);
    frustum.extractFromMatrix(projection); collect.camera = computeCameraView(projection);
    transform.worldPosition = {0, 0, 0}; transform.worldRotation = glm::quat{1, 0, 0, 0};
    transform.cachedMatrix_ = glm::mat4{1}; transform.decomposed_ = true;
    const auto frame = [&] { h.pool.beginFrame(); h.list.clear(); plugin.collect(collect); };

    frame();
    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).hasPersistentGeometry());
    const int made = h.device.createBufferCalls;
    CHECK(made >= 2);  // a vertex and an index buffer

    // The same layer, drawn again: the same two buffers, nothing created and nothing uploaded through the frame's pool.
    for (int i = 0; i < 3; ++i) {
        frame();
        REQUIRE(h.list.commandCount() == 1);
        CHECK(h.device.createBufferCalls == made);
        CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == 0);
    }

    // A tile edited: the strip it is in is made again, once.
    system.setTile(entity, 4, 3, 1);
    frame();
    CHECK(h.device.createBufferCalls > made);
    const int afterEdit = h.device.createBufferCalls;
    frame();
    CHECK(h.device.createBufferCalls == afterEdit);

    // The layer moved: its tiles are somewhere else in the world, so the strip is made again.
    transform.worldPosition = {40, 0, 0};
    transform.cachedMatrix_ = glm::translate(glm::mat4{1}, glm::vec3{40, 0, 0});
    frame();
    CHECK(h.device.createBufferCalls > afterEdit);
    resources.shutdown();
}

TEST_CASE("tilemaps: IDs outside a known tileset range do not draw spare atlas cells") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    const u8 pixels[64 * 16 * 4] = {};
    const auto texture = resources.createTexture(resource::ResourceContent::Retained, 64, 16, pixels, TextureFormat::RGBA8);
    ecs::Registry registry;
    const auto entity = registry.create();
    registry.emplace<ecs::Transform>(entity);
    registry.emplace<ecs::TilemapLayer>(entity).cellSize = {16, 16};
    tilemap::TilemapWorlds worlds;
    auto& system = *worlds.select(registry);
    system.initLayer(entity, 16, 16, 16, 16);
    tilemap::TilesetSlot slot{1, texture.id(), 4};
    slot.tile_count = 2;
    system.setTilesets(entity, {slot});
    system.setTile(entity, 3, 3, 2);
    system.setTile(entity, 4, 3, 3);

    Frustum frustum;
    RenderFrameContext frameContext{context, resources};
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
    TilemapRenderPlugin plugin; plugin.setTilemapWorlds(&worlds); plugin.init(frameContext);
    const auto projection = glm::ortho(0.0f, 200.0f, -200.0f, 0.0f);
    frustum.extractFromMatrix(projection); collect.camera = computeCameraView(projection);
    const auto frame = [&] { h.pool.beginFrame(); h.list.clear(); plugin.collect(collect); };

    frame();
    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).index_count == 6);

    slot.tile_count = 3;
    system.setTilesets(entity, {slot});
    frame();
    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).index_count == 12);

    // A direct single-atlas import retains both the bound and live atlas edits.
    auto& layer = registry.get<ecs::TilemapLayer>(entity);
    layer.tileset = texture;
    layer.tilesetColumns = 4;
    slot.tile_count = 2;
    slot.use_layer_atlas = true;
    system.setTilesets(entity, {slot});
    frame();
    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).index_count == 6);
    layer.tileset = {};
    frame();
    CHECK(h.list.commandCount() == 0);
    resources.shutdown();
}

TEST_CASE("tilemaps: a layer placed anew every frame is built per frame, and goes back to held geometry once it stands still") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    const u8 pixels[16 * 16 * 4] = {};
    const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16, pixels, TextureFormat::RGBA8);
    ecs::Registry registry;
    const auto entity = registry.create();
    auto& transform = registry.emplace<ecs::Transform>(entity);
    auto& component = registry.emplace<ecs::TilemapLayer>(entity);
    component.tileset = texture; component.tilesetColumns = 1; component.cellSize = {16, 16};
    tilemap::TilemapWorlds worlds;
    auto& system = *worlds.select(registry);
    system.initLayer(entity, 64, 64, 16, 16);
    system.setTile(entity, 3, 3, 1);
    Frustum frustum;
    RenderFrameContext frameContext{context, resources};
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
    TilemapRenderPlugin plugin; plugin.setTilemapWorlds(&worlds); plugin.init(frameContext);
    const auto projection = glm::ortho(0.0f, 200.0f, -200.0f, 0.0f);
    frustum.extractFromMatrix(projection); collect.camera = computeCameraView(projection);
    transform.worldPosition = {0, 0, 0}; transform.worldRotation = glm::quat{1, 0, 0, 0};
    transform.cachedMatrix_ = glm::mat4{1}; transform.decomposed_ = true;
    const auto frame = [&] { h.pool.beginFrame(); h.list.clear(); plugin.collect(collect); };

    frame();
    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).hasPersistentGeometry());

    // Faded a little more each frame: its tint is part of where it is placed, so it is placed anew every frame, and a strip is every chunk of a
    // row of them. It is built for the visible chunks into the frame's pool, as before, and makes no buffer of its own.
    frame();
    // Counted by what was made WITH contents: a strip's buffers are, and the frame's own streams (made when the pool is first written) are not.
    const usize made = h.device.createdBuffers.size();
    for (int i = 1; i <= 6; ++i) {
        component.opacity = 1.0f - 0.1f * static_cast<f32>(i);
        frame();
        REQUIRE(h.list.commandCount() == 1);
        CHECK(!h.list.command(0).hasPersistentGeometry());
        CHECK(h.device.createdBuffers.size() == made);
    }

    // Standing still for a while, it is held on the GPU again.
    for (int i = 0; i < 40; ++i) frame();
    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).hasPersistentGeometry());
    resources.shutdown();
}

TEST_CASE("tilemaps: rows of chunks are drawn from the top row down, each a draw of its own") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    const u8 pixels[16 * 16 * 4] = {};
    const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16, pixels, TextureFormat::RGBA8);
    ecs::Registry registry;
    const auto entity = registry.create();
    auto& transform = registry.emplace<ecs::Transform>(entity);
    auto& component = registry.emplace<ecs::TilemapLayer>(entity);
    component.tileset = texture; component.tilesetColumns = 1; component.cellSize = {16, 16};
    tilemap::TilemapWorlds worlds;
    auto& system = *worlds.select(registry);
    system.initLayer(entity, 64, 64, 16, 16);
    // One tile in each of three chunk rows (a chunk is sixteen tiles tall), set last row first.
    system.setTile(entity, 1, 40, 1);
    system.setTile(entity, 1, 20, 1);
    system.setTile(entity, 1, 2, 1);
    Frustum frustum;
    RenderFrameContext frameContext{context, resources};
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
    TilemapRenderPlugin plugin; plugin.setTilemapWorlds(&worlds); plugin.init(frameContext);
    const auto projection = glm::ortho(0.0f, 1100.0f, -1100.0f, 0.0f);
    frustum.extractFromMatrix(projection); collect.camera = computeCameraView(projection);
    transform.worldPosition = {0, 0, 0}; transform.worldRotation = glm::quat{1, 0, 0, 0};
    transform.cachedMatrix_ = glm::mat4{1}; transform.decomposed_ = true;
    h.pool.beginFrame(); h.list.clear(); h.device.createdBuffers.clear(); plugin.collect(collect);

    REQUIRE(h.list.commandCount() == 3);
    // The tile of chunk row 0 is the one nearest y = 0, and its draw is first: what the merged draw's order was.
    std::vector<f32> firstY;
    for (u32 i = 0; i < 3; ++i) {
        const u32 id = static_cast<u32>(h.list.command(i).vertex_buffer);
        const MockGfxDevice::CreatedBuffer* found = nullptr;
        for (const auto& made : h.device.createdBuffers) if (made.id == id) found = &made;
        REQUIRE(found != nullptr);
        firstY.push_back(reinterpret_cast<const BatchVertex*>(found->bytes.data())[0].position.y);
    }
    CHECK(firstY[0] > firstY[1]);
    CHECK(firstY[1] > firstY[2]);
    resources.shutdown();
}

TEST_CASE("tilemaps: a row being dug uploads the piece that changed, keeps its draw order, and is one strip again once it rests") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    const u8 pixels[16 * 16 * 4] = {};
    const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16, pixels, TextureFormat::RGBA8);
    ecs::Registry registry;
    const auto entity = registry.create();
    auto& transform = registry.emplace<ecs::Transform>(entity);
    auto& component = registry.emplace<ecs::TilemapLayer>(entity);
    component.tileset = texture; component.tilesetColumns = 1; component.cellSize = {16, 16};
    tilemap::TilemapWorlds worlds;
    auto& system = *worlds.select(registry);
    constexpr u32 ROW_TILES = 32 * 16 * 16;
    system.initLayer(entity, 32 * 16, 16, 16, 16);
    system.fillRect(entity, 0, 0, 32 * 16, 16, 1);
    Frustum frustum;
    RenderFrameContext frameContext{context, resources};
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
    TilemapRenderPlugin plugin; plugin.setTilemapWorlds(&worlds); plugin.init(frameContext);
    const auto projection = glm::ortho(0.0f, 8300.0f, -300.0f, 0.0f);
    frustum.extractFromMatrix(projection); collect.camera = computeCameraView(projection);
    transform.worldPosition = {0, 0, 0}; transform.worldRotation = glm::quat{1, 0, 0, 0};
    transform.cachedMatrix_ = glm::mat4{1}; transform.decomposed_ = true;
    const auto frame = [&] { h.pool.beginFrame(); h.list.clear(); h.device.createdBuffers.clear(); plugin.collect(collect); };
    const auto indices = [&] {
        u32 total = 0;
        for (u32 i = 0; i < h.list.commandCount(); ++i) total += h.list.command(i).index_count;
        return total;
    };
    const auto vertexBytes = [&] {
        usize total = 0;
        for (const auto& made : h.device.createdBuffers) if (made.desc.usage == GfxBufferUsage::Vertex) total += made.bytes.size();
        return total;
    };

    frame();
    REQUIRE(h.list.commandCount() == 1);
    const usize wholeRow = vertexBytes();
    CHECK(indices() == ROW_TILES * 6);

    // The first tile dug cuts the row, so that one uploads all of it, and every piece is drawn left to right.
    system.setTile(entity, 5 * 16 + 3, 3, 0);
    frame();
    REQUIRE(h.list.commandCount() == 8);
    CHECK(indices() == (ROW_TILES - 1) * 6);
    std::vector<f32> firstX;
    for (u32 i = 0; i < 8; ++i) {
        const u32 id = static_cast<u32>(h.list.command(i).vertex_buffer);
        const MockGfxDevice::CreatedBuffer* found = nullptr;
        for (const auto& made : h.device.createdBuffers) if (made.id == id) found = &made;
        REQUIRE(found != nullptr);
        firstX.push_back(reinterpret_cast<const BatchVertex*>(found->bytes.data())[0].position.x);
    }
    CHECK(std::is_sorted(firstX.begin(), firstX.end()));

    // Every tile after it uploads one piece: an eighth of the row, a vertex and an index buffer.
    system.setTile(entity, 5 * 16 + 4, 3, 0);
    frame();
    CHECK(h.device.createdBuffers.size() == 2);
    CHECK(vertexBytes() < wholeRow / 8);
    CHECK(vertexBytes() > wholeRow / 16);
    CHECK(indices() == (ROW_TILES - 2) * 6);

    // A frame with no change uploads nothing, pieces or not.
    frame();
    CHECK(h.device.createdBuffers.empty());
    CHECK(h.list.commandCount() == 8);

    // At rest the row goes back to one draw, once, and holds still.
    bool rejoined = false;
    for (int i = 0; i < 4000 && !rejoined; ++i) { frame(); rejoined = h.list.commandCount() == 1; }
    REQUIRE(rejoined);
    CHECK(indices() == (ROW_TILES - 2) * 6);
    frame();
    CHECK(h.device.createdBuffers.empty());
    resources.shutdown();
}

TEST_CASE("appendQuad: Batch command with baseVertex-offset indices and one texture slot") {
    Harness h;
    BatchVertex quad[4] = {
        { {0, 0, 0}, 0xFFFFFFFFu, {0, 0} },
        { {1, 0, 0}, 0xFFFFFFFFu, {1, 0} },
        { {1, 1, 0}, 0xFFFFFFFFu, {1, 1} },
        { {0, 1, 0}, 0xFFFFFFFFu, {0, 1} },
    };
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(42));
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(42));

    REQUIRE(h.list.commandCount() == 2);
    const DrawCommand& first = h.list.command(0);
    const DrawCommand& second = h.list.command(1);
    CHECK(first.layout_id == LayoutId::Batch);
    CHECK(first.index_count == 6);
    CHECK(first.vertex_count == 4);
    CHECK(first.texture_count == 1);
    CHECK(first.texture_ids[0] == 42);
    CHECK(first.instance_count == 0);
    // Second quad's vertices start at record 4, so its indices must be rebased there.
    CHECK(second.vertex_byte_offset == 4 * sizeof(BatchVertex));
    CHECK(second.index_offset == 6);
}

TEST_CASE("empty scissor regions allocate no quad geometry or draw command") {
    for (const auto size : {std::pair{0, 20}, std::pair{20, 0}, std::pair{-1, 20}}) {
        Harness h;
        BatchVertex quad[4] = {};
        auto blocked = quadKey(42); blocked.entity = Entity(91);
        h.clips.setScissor(91, 10, 20, size.first, size.second);
        h.clips.setStencilTestOutside(91, 3);
        appendQuad(h.pool, h.list, h.clips, quad, blocked);
        auto visible = quadKey(42); visible.entity = Entity(92);
        appendQuad(h.pool, h.list, h.clips, quad, visible);
        REQUIRE(h.list.commandCount() == 1);
        CHECK(h.list.command(0).entity == Entity(92));
        CHECK(h.list.command(0).vertex_byte_offset == 0);
        CHECK(h.list.command(0).index_offset == 0);
    }
}

TEST_CASE("empty scissors suppress direct and prebuilt-vertex submissions") {
    Harness h;
    auto blocked = quadKey(42); blocked.entity = Entity(91);
    h.clips.setScissor(91, 0, 0, 0, 0);
    pushBatchDraw(h.list, h.clips, 0, 4, 0, 6, blocked);
    const u32 indices[] = {0, 1, 2, 2, 3, 0};
    pushBatchCommand(h.pool, h.list, h.clips, 0, 4, indices, 6, blocked);
    CHECK(h.list.commandCount() == 0);
    BatchVertex quad[4] = {};
    auto visible = quadKey(42); visible.entity = Entity(92);
    appendQuad(h.pool, h.list, h.clips, quad, visible);
    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).index_offset == 0);
}

// A soft-edged mask (UIMask.softness) is a block per draw: the draws under one mask still share a draw call, those under another or
// under none are their own, and the clip a draw reads is the one its mask set.
TEST_CASE("soft clips: draws under one soft mask share a clip and a call, others do not") {
    Harness h;
    ClipConstants a;
    a.rect = {10.0f, 20.0f, 410.0f, 120.0f};
    a.edge = {100.0f, 0.0f, 100.0f, 0.0f};
    ClipConstants b = a;
    b.edge = {40.0f, 0.0f, 40.0f, 0.0f};
    for (u32 e : {91u, 92u, 93u}) h.clips.setScissor(e, 10, 20, 400, 100);
    h.clips.setSoftClip(91, a);
    h.clips.setSoftClip(92, a);
    h.clips.setSoftClip(93, b);
    BatchVertex quad[4] = {};
    for (u32 e : {91u, 92u, 93u, 94u}) {
        auto key = quadKey(42); key.entity = Entity(e);
        appendQuad(h.pool, h.list, h.clips, quad, key);
    }
    REQUIRE(h.list.commandCount() == 4);
    CHECK(h.list.command(0).clip_index == 1);
    CHECK(h.list.command(1).clip_index == 1);
    CHECK(h.list.command(2).clip_index == 2);
    CHECK(h.list.command(3).clip_index == 0);
    h.list.finalize(h.pool);
    CHECK(h.list.mergedDrawCallCount() == 3);
}

TEST_CASE("stencil-only entries and nonempty scissors still draw") {
    Harness h;
    BatchVertex quad[4] = {};
    auto stencil = quadKey(42); stencil.entity = Entity(91);
    h.clips.setStencilMask(91, 1);
    appendQuad(h.pool, h.list, h.clips, quad, stencil);
    auto clipped = quadKey(42); clipped.entity = Entity(92);
    h.clips.setScissor(92, 10, 20, 1, 1);
    appendQuad(h.pool, h.list, h.clips, quad, clipped);
    CHECK(h.list.commandCount() == 2);
}

TEST_CASE("appendIndexedDraw: non-Batch stream uses its own stride for baseVertex") {
    Harness h;
    TestShapeVertex verts[4] = {};
    BatchDrawKey key = quadKey(0);
    key.type = RenderType::Shape;
    key.layoutId = LayoutId::Shape;

    appendIndexedDraw(h.pool, h.list, h.clips, verts, 4, BATCH_QUAD_INDICES, 6, key);
    appendIndexedDraw(h.pool, h.list, h.clips, verts, 4, BATCH_QUAD_INDICES, 6, key);

    REQUIRE(h.list.commandCount() == 2);
    CHECK(h.list.command(0).layout_id == LayoutId::Shape);
    // A textureless draw must not claim a sampler slot: texture_count is what
    // execute() binds, and zero of them is what "declares no sampler" looks like.
    CHECK(h.list.command(0).texture_count == 0);
    CHECK(h.list.command(1).vertex_byte_offset == 4 * sizeof(TestShapeVertex));
    // Indices rebased by the SHAPE stride (4 records), not the Batch stride.
    CHECK(h.list.command(1).index_offset == 6);
    CHECK(h.pool.vertexBytesUsed(LayoutId::Shape) == 8 * sizeof(TestShapeVertex));
    CHECK(h.pool.indicesUsed(LayoutId::Shape) == 12);
}

TEST_CASE("pushBatchDraw: instanced key assembles an instanced command over static indices") {
    Harness h;
    u32 instOffset = h.pool.allocVertices(LayoutId::ParticleInstance, 3 * sizeof(ParticleInstanceData));
    BatchDrawKey key = quadKey(42);  // type tag irrelevant here (stats/capture only)
    key.layoutId = LayoutId::ParticleInstance;
    key.instanceCount = 3;

    pushBatchDraw(h.list, h.clips, instOffset, 0, 0, 6, key);

    REQUIRE(h.list.commandCount() == 1);
    const DrawCommand& cmd = h.list.command(0);
    CHECK(cmd.layout_id == LayoutId::ParticleInstance);
    CHECK(cmd.instance_count == 3);
    CHECK(cmd.index_offset == 0);
    CHECK(cmd.index_count == 6);
    CHECK(cmd.texture_count == 1);
    CHECK(cmd.texture_ids[0] == 42);
}

TEST_CASE("contentHashOfRecords: the records a list reads, wherever in the pool they lie") {
    Harness h;
    constexpr u32 stride = sizeof(ParticleInstanceData);
    const auto append = [&](u32 count, u8 value) {
        const u32 offset = h.pool.allocVertices(LayoutId::ParticleInstance, count * stride);
        std::fill_n(h.pool.vertexData(LayoutId::ParticleInstance) + offset, count * stride, value);
        return offset;
    };
    // Another list's records first, so the two copies below lie at different offsets.
    append(2, 100);
    const u32 first = append(3, 1);
    const u32 second = append(3, 1);
    BatchDrawKey key = quadKey(42);
    key.layoutId = LayoutId::ParticleInstance;
    key.instanceCount = 3;
    key.instanceStride = stride;
    DrawList a, b;
    pushBatchDraw(a, h.clips, first, 0, 0, 6, key);
    pushBatchDraw(b, h.clips, second, 0, 0, 6, key);
    a.finalize(h.pool);
    b.finalize(h.pool);
    bool trustA = true, trustB = true;
    const u64 ha = a.contentHashOfRecords(7, h.pool, trustA);
    CHECK(trustA);
    CHECK(ha == b.contentHashOfRecords(7, h.pool, trustB));
    CHECK(trustB);
    CHECK(a.contentHash(7) != b.contentHash(7));  // the plain hash says where they lie

    h.pool.vertexData(LayoutId::ParticleInstance)[second + 3 * stride - 1] = 2;
    bool trust = true;
    CHECK(ha != b.contentHashOfRecords(7, h.pool, trust));

    DrawList unmeasured;
    BatchDrawKey noStride = key;
    noStride.instanceStride = 0;
    pushBatchDraw(unmeasured, h.clips, first, 0, 0, 6, noStride);
    unmeasured.finalize(h.pool);
    bool measured = true;
    unmeasured.contentHashOfRecords(7, h.pool, measured);
    CHECK(!measured);  // records with no stride cannot be read, and are not vouched for
}

TEST_CASE("finalize: adjacent same-key Batch draws with different textures merge multi-texture") {
    Harness h;
    BatchVertex quad[4] = {
        { {0, 0, 0}, 0xFFFFFFFFu, {0, 0} },
        { {1, 0, 0}, 0xFFFFFFFFu, {1, 0} },
        { {1, 1, 0}, 0xFFFFFFFFu, {1, 1} },
        { {0, 1, 0}, 0xFFFFFFFFu, {0, 1} },
    };
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(42));
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(43));

    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 1);
    const DrawCommand& merged = h.list.command(0);
    CHECK(merged.index_count == 12);
    CHECK(merged.texture_count == 2);
    CHECK(merged.texture_ids[0] == 42);
    CHECK(merged.texture_ids[1] == 43);
    // The second quad's staged vertices got their sampler slot stamped to 1.
    const auto* verts = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
    CHECK(verts[3].texIndex == 0.0f);
    CHECK(verts[4].texIndex == 1.0f);
    CHECK(verts[7].texIndex == 1.0f);
}

// A caller that knows its draws would merge pushes them as one (DrawList::pushRun): it counts as each of them, merged.
TEST_CASE("pushRun: one command stands for its members, counted and listed as the merge would have them") {
    Harness h;
    BatchVertex quads[8] = {
        { {0, 0, 0}, 0xFFFFFFFFu, {0, 0} }, { {1, 0, 0}, 0xFFFFFFFFu, {1, 0} },
        { {1, 1, 0}, 0xFFFFFFFFu, {1, 1} }, { {0, 1, 0}, 0xFFFFFFFFu, {0, 1} },
        { {2, 0, 0}, 0xFFFFFFFFu, {0, 0} }, { {3, 0, 0}, 0xFFFFFFFFu, {1, 0} },
        { {3, 1, 0}, 0xFFFFFFFFu, {1, 1} }, { {2, 1, 0}, 0xFFFFFFFFu, {0, 1} },
    };
    const u32 vertexAt = h.pool.appendVertices(LayoutId::Batch, quads, sizeof(quads));
    const u32 indexAt = h.pool.appendQuadIndices(LayoutId::Batch, vertexAt / sizeof(BatchVertex), 2);
    const Entity members[2] = {Entity(11), Entity(12)};
    BatchDrawKey key = quadKey(42);
    key.entity = members[0];
    pushBatchDraw(h.list, h.clips, vertexAt, 8, indexAt, 12, key, members);
    BatchDrawKey after = quadKey(42);
    after.entity = Entity(13);
    appendQuad(h.pool, h.list, h.clips, quads, after);

    REQUIRE(h.list.commandCount() == 2);
    CHECK(h.list.sourceEntityCount(RenderType::Sprite) == 3);
    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 1);
    CHECK(h.list.mergedAwayCount() == 2);
    CHECK(h.list.command(0).index_count == 18);
    const auto listed = h.list.runEntities(0);
    REQUIRE(listed.size() == 3);
    CHECK(listed[0] == Entity(11));
    CHECK(listed[1] == Entity(12));
    CHECK(listed[2] == Entity(13));
}

// A run of several textures names each vertex's slot in its own set; joining a head, each moves to its texture's slot there.
TEST_CASE("finalize: a run of several textures joins a head with every vertex moved to its texture's slot") {
    Harness h;
    BatchVertex quad[4] = {
        { {0, 0, 0}, 0xFFFFFFFFu, {0, 0} }, { {1, 0, 0}, 0xFFFFFFFFu, {1, 0} },
        { {1, 1, 0}, 0xFFFFFFFFu, {1, 1} }, { {0, 1, 0}, 0xFFFFFFFFu, {0, 1} },
    };
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(42));
    // The run: a quad of texture 43 (its slot 0), then one of 42 (its slot 1).
    BatchVertex run[8];
    for (u32 i = 0; i < 8; ++i) {
        run[i] = quad[i % 4];
        run[i].texIndex = i < 4 ? 0.0f : 1.0f;
    }
    const u32 vertexAt = h.pool.appendVertices(LayoutId::Batch, run, sizeof(run));
    const u32 indexAt = h.pool.appendQuadIndices(LayoutId::Batch, vertexAt / sizeof(BatchVertex), 2);
    const Entity members[2] = {Entity(21), Entity(22)};
    const u32 textures[2] = {43, 42};
    BatchDrawKey key = quadKey(43);
    key.entity = members[0];
    pushBatchDraw(h.list, h.clips, vertexAt, 8, indexAt, 12, key, members, textures);
    CHECK(h.list.command(1).texture_count == 2);

    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 1);
    const DrawCommand& merged = h.list.command(0);
    CHECK(merged.index_count == 18);
    REQUIRE(merged.texture_count == 2);
    CHECK(merged.texture_ids[0] == 42);
    CHECK(merged.texture_ids[1] == 43);
    const auto* verts = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
    CHECK(verts[3].texIndex == 0.0f);
    CHECK(verts[4].texIndex == 1.0f);
    CHECK(verts[7].texIndex == 1.0f);
    CHECK(verts[8].texIndex == 0.0f);
    CHECK(verts[11].texIndex == 0.0f);
}

TEST_CASE("finalize: material draws with different textures stay apart, the same texture still merges") {
    // A material's shader samples the sprite at slot 0 alone, so a merged run that
    // gave the second sprite slot 1 drew it with the first sprite's picture.
    Harness h;
    BatchVertex quad[4] = {
        { {0, 0, 0}, 0xFFFFFFFFu, {0, 0} },
        { {1, 0, 0}, 0xFFFFFFFFu, {1, 0} },
        { {1, 1, 0}, 0xFFFFFFFFu, {1, 1} },
        { {0, 1, 0}, 0xFFFFFFFFu, {0, 1} },
    };
    BatchDrawKey a = quadKey(42);
    a.materialId = 7;
    BatchDrawKey b = quadKey(43);
    b.materialId = 7;
    appendQuad(h.pool, h.list, h.clips, quad, a);
    appendQuad(h.pool, h.list, h.clips, quad, a);
    appendQuad(h.pool, h.list, h.clips, quad, b);

    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_count == 1);
    CHECK(h.list.command(0).texture_ids[0] == 42);
    CHECK(h.list.command(0).index_count == 12);
    CHECK(h.list.command(1).texture_ids[0] == 43);
    CHECK(h.list.command(1).break_reason == BatchBreak::TextureSlots);
    const auto* verts = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
    CHECK(verts[8].texIndex == 0.0f);
}

TEST_CASE("sprites: state-only materials batch alternating textures in painter order") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    const u8 pixel[] = {255, 255, 255, 255};
    const auto first = resources.createTexture(resource::ResourceContent::Retained, 1, 1, pixel, TextureFormat::RGBA8);
    const auto other = resources.createTexture(resource::ResourceContent::Retained, 1, 1, pixel, TextureFormat::RGBA8);
    REQUIRE(first != other);
    ecs::Registry registry;
    for (auto texture : {first, other, first}) {
        const auto entity = registry.create();
        registry.emplace<ecs::Transform>(entity);
        auto& sprite = registry.emplace<ecs::Sprite>(entity);
        sprite.size = {8, 8};
        sprite.texture = texture;
        sprite.material = 7;
    }
    Frustum frustum;
    frustum.extractFromMatrix(glm::ortho(-40.0f, 40.0f, -40.0f, 40.0f));
    RenderFrameContext frame{context, resources};
    frame.materials = &context.materials();
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frame, {}};
    SpritePlugin plugin;
    plugin.init(frame);
    const auto collectFrame = [&](const MaterialRecord& material) {
        context.materials().define(7, material);
        h.pool.beginFrame();
        h.list.clear();
        plugin.collect(collect);
        h.list.finalize(h.pool);
    };
    MaterialRecord material;
    material.blend = BlendMode::Additive;
    collectFrame(material);
    REQUIRE(h.list.mergedDrawCallCount() == 1);
    const auto& command = h.list.command(0);
    CHECK(command.material_id == 7);
    CHECK(command.blend_mode == BlendMode::Additive);
    CHECK(command.index_count == 18);
    CHECK(command.texture_count == 2);
    const auto* verts = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
    CHECK(verts[0].texIndex == 0.0f);
    CHECK(verts[4].texIndex == 1.0f);
    CHECK(verts[8].texIndex == 0.0f);

    material.shaderRef = resource::ShaderHandle::fromParts(4, 1);
    collectFrame(material);
    CHECK(h.list.mergedDrawCallCount() == 3);
    resources.shutdown();
}

TEST_CASE("finalize: a frame with the same keys as the last takes its order, a frame with other keys is sorted again") {
    Harness h;
    BatchVertex quad[4] = {};
    // Layers say the order, textures say which draw is which: what a frame draws is read back from the merged draw's slots.
    const auto frame = [&](const i32 (&layers)[3], const u32 (&textures)[3]) {
        h.list.clear();
        h.pool.beginFrame();
        for (int i = 0; i < 3; ++i) appendQuad(h.pool, h.list, h.clips, quad, quadKey(textures[i], layers[i]));
        h.list.finalize(h.pool);
        REQUIRE(h.list.mergedDrawCallCount() == 1);
        return h.list.command(0);
    };
    const DrawCommand first = frame({3, 1, 2}, {10, 11, 12});
    CHECK((std::vector<u32>{first.texture_ids[0], first.texture_ids[1], first.texture_ids[2]} == std::vector<u32>{11, 12, 10}));
    // The same layers, so the same order, over other draws.
    const DrawCommand same = frame({3, 1, 2}, {20, 21, 22});
    CHECK((std::vector<u32>{same.texture_ids[0], same.texture_ids[1], same.texture_ids[2]} == std::vector<u32>{21, 22, 20}));
    // Other layers: the order of the frame before is not the order of this one.
    const DrawCommand other = frame({1, 3, 2}, {30, 31, 32});
    CHECK((std::vector<u32>{other.texture_ids[0], other.texture_ids[1], other.texture_ids[2]} == std::vector<u32>{30, 32, 31}));
    // And back to the first keys again, from a list that last sorted something else.
    const DrawCommand back = frame({3, 1, 2}, {40, 41, 42});
    CHECK((std::vector<u32>{back.texture_ids[0], back.texture_ids[1], back.texture_ids[2]} == std::vector<u32>{41, 42, 40}));
}

TEST_CASE("finalize: sorted Batch index gaps merge in painter order with their texture slots") {
    Harness h;
    BatchVertex quad[4] = {};
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(10, 3));
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(11, 1));
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(12, 2));
    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 1);
    const auto& cmd = h.list.command(0);
    REQUIRE(cmd.index_count == 18);
    const u32 expected[] = {4,5,6,6,7,4, 8,9,10,10,11,8, 0,1,2,2,3,0};
    const auto* indices = h.pool.indexData(LayoutId::Batch) + cmd.index_offset;
    for (u32 i = 0; i < 18; i++) CHECK(indices[i] == expected[i]);
    REQUIRE(cmd.texture_count == 3);
    CHECK(cmd.texture_ids[0] == 11);
    CHECK(cmd.texture_ids[1] == 12);
    CHECK(cmd.texture_ids[2] == 10);
    const auto* verts = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
    CHECK(verts[0].texIndex == 2);
    CHECK(verts[4].texIndex == 0);
    CHECK(verts[8].texIndex == 1);
}

TEST_CASE("finalize: a glyph keeps its mode in the slot the merge gives it") {
    Harness h;
    BatchVertex sprite[4] = {};
    BatchVertex glyph[4] = {};
    for (auto& v : glyph) v.texIndex = static_cast<f32>(batchGlyphModeBits(TextGlyphMode::Sdf));
    appendQuad(h.pool, h.list, h.clips, sprite, quadKey(10, 0));
    appendQuad(h.pool, h.list, h.clips, glyph, quadKey(11, 1));
    appendQuad(h.pool, h.list, h.clips, glyph, quadKey(10, 2));
    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 1);
    const auto* verts = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
    CHECK(verts[0].texIndex == 0.0f);
    CHECK(verts[4].texIndex == 9.0f);
    CHECK(verts[8].texIndex == 8.0f);
}

TEST_CASE("text in every glyph mode joins the quads around it in one draw of the default batch program") {
    MockGfxDevice device;
    std::vector<BatchVertex> uploaded;
    device.observeUpdateBuffer = [&](const void* data, u32 size) {
        if (size != 20 * sizeof(BatchVertex)) return;
        const auto* first = static_cast<const BatchVertex*>(data);
        uploaded.assign(first, first + 20);
    };
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.init(64, 64);
    const glm::mat4 transform(1.0f);
    const f32 glyph[36] = {};
    const u16 indices[] = {0, 1, 2, 2, 3, 0};
    frame.begin(transform);
    frame.submitTileQuad({0, 0}, {8, 8}, {0, 0}, {1, 1}, glm::vec4(1.0f), 1, Entity(1), 0, 0);
    frame.submitTextBatch(glyph, 4, indices, 6, 2, &transform[0][0], Entity(2), 1, 0, TextGlyphMode::Sdf);
    frame.submitTileQuad({0, 0}, {8, 8}, {0, 0}, {1, 1}, glm::vec4(1.0f), 1, Entity(3), 2, 0);
    frame.submitTextBatch(glyph, 4, indices, 6, 3, &transform[0][0], Entity(4), 3, 0, TextGlyphMode::Mask);
    frame.submitTextBatch(glyph, 4, indices, 6, 3, &transform[0][0], Entity(4), 4, 0, TextGlyphMode::Fill);
    frame.flush();
    CHECK(frame.stats().draw_calls == 1);
    REQUIRE(uploaded.size() == 20);
    const f32 expected[5] = {0.0f, 9.0f, 0.0f, 18.0f, 26.0f};
    for (u32 quad = 0; quad < 5; ++quad) {
        for (u32 corner = 0; corner < 4; ++corner) CHECK(uploaded[quad * 4 + corner].texIndex == expected[quad]);
    }
    frame.end();
    resources.shutdown();
}

TEST_CASE("camera mask: hidden text and skeletal submissions upload no geometry") {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    RenderFrame frame(device, context, resources);
    frame.init(64, 64);
    const glm::mat4 transform(1.0f);
    const f32 text[36] = {};
    const f32 skeletal[32] = {};
    const u16 indices[] = {0, 1, 2, 2, 3, 0};
    frame.begin(transform);
    frame.setCullingMask(1u << 6);
    const int uploads = device.updateBufferCalls;
    for (u32 i = 0; i < 1000; ++i) {
        frame.submitTextBatch(text, 4, indices, 6, 1, &transform[0][0], Entity(1), 4, 0, TextGlyphMode::Color);
        frame.submitSkeletalBatch(skeletal, 4, indices, 6, 1, 0, &transform[0][0], Entity(2), 4, 0, 0, false);
    }
    frame.flush();
    CHECK(frame.stats().draw_calls == 0);
    CHECK(device.updateBufferCalls == uploads);
    frame.end();
    frame.begin(transform);
    frame.setCullingMask(1u << 6);
    frame.submitTextBatch(text, 4, indices, 6, 1, &transform[0][0], Entity(1), 4, 0, TextGlyphMode::Color, 1u << 6);
    frame.submitSkeletalBatch(skeletal, 4, indices, 6, 1, 0, &transform[0][0], Entity(2), 6, 0, 0, false);
    frame.flush();
    CHECK(frame.stats().sprites == 0);
    CHECK(frame.stats().text == 1);
    CHECK(frame.stats().skeletal == 1);
    CHECK(frame.stats().triangles == 4);
}

TEST_CASE("batch textures: shared sidecars refresh between collects and stale handles fall back") {
    for (const bool ui : {false, true}) {
        Harness h;
        RenderContext context(h.device);
        resource::ResourceManager resources;
        resources.init(h.device);
        const u8 pixels[16 * 16 * 4] = {};
        const auto texture = resources.createTexture(resource::ResourceContent::Retained,
                                                     16, 16, pixels, TextureFormat::RGBA8);
        const auto stale = resource::TextureHandle::fromParts(texture.index(), texture.generation() + 1);
        ecs::Registry registry;
        for (const auto handle : {texture, stale, texture}) {
            const auto entity = registry.create();
            registry.emplace<ecs::Transform>(entity);
            if (ui) {
                registry.emplace<ecs::UINode>(entity).computed_size_ = {20, 30};
                auto& visual = registry.emplace<ecs::UIVisual>(entity);
                visual.visualType = ecs::UIVisualType::Image;
                visual.texture = handle;
            } else {
                auto& sprite = registry.emplace<ecs::Sprite>(entity);
                sprite.size = {20, 30};
                sprite.texture = handle;
            }
        }
        Frustum frustum;
        frustum.extractFromMatrix(glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f));
        RenderFrameContext frameContext{context, resources};
        RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
        UIElementPlugin uiPlugin;
        SpritePlugin spritePlugin;
        BatchPlugin& plugin = ui ? static_cast<BatchPlugin&>(uiPlugin) : static_cast<BatchPlugin&>(spritePlugin);
        plugin.init(frameContext);
        const auto quads = [&] {
            h.pool.beginFrame();
            h.list.clear();
            plugin.collect(collect);
            return h.pool.vertexBytesUsed(LayoutId::Batch) / (4 * sizeof(BatchVertex));
        };
        CHECK(quads() == 3);
        resource::TextureMetadata metadata;
        metadata.sliceBorder = {2, 2, 2, 2};
        resources.setTextureMetadata(texture, metadata);
        CHECK(quads() == 19);
        resources.removeTextureMetadata(texture);
        CHECK(quads() == 3);
        resources.shutdown();
    }
}

TEST_CASE("sprites: collection observes changes to optional components and activity") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    ecs::Registry registry;
    const auto parent = registry.create(), sprite = registry.create();
    registry.emplace<ecs::Transform>(parent);
    registry.emplace<ecs::Transform>(sprite);
    registry.emplace<ecs::Sprite>(sprite).size = {20, 20};

    Frustum frustum;
    frustum.extractFromMatrix(glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f));
    RenderFrameContext frameContext{context, resources};
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
    SpritePlugin plugin;
    plugin.init(frameContext);
    const auto vertices = [&] {
        h.pool.beginFrame();
        h.list.clear();
        plugin.collect(collect);
        return h.pool.vertexBytesUsed(LayoutId::Batch) / sizeof(BatchVertex);
    };

    CHECK(vertices() == 4);
    registry.emplace<ecs::UINode>(sprite);
    CHECK(vertices() == 0);
    registry.remove<ecs::UINode>(sprite);
    CHECK(vertices() == 4);
    REQUIRE(ecs::setParent(registry, sprite, parent));
    ecs::TransformSystem transforms;
    transforms.ensureComposed(registry);
    CHECK(vertices() == 4);
    // Written as the engine's writers do: with the component's change stamp, which is what a kept draw is asked by.
    auto& opacity = registry.emplace<ecs::GroupOpacity>(parent);
    opacity.opacity = 0.0f;
    CHECK(vertices() == 0);
    opacity.enabled = false;
    registry.markChanged<ecs::GroupOpacity>(parent);
    CHECK(vertices() == 4);
    registry.setEntityEnabled(parent, false);
    CHECK(vertices() == 0);
    registry.setEntityEnabled(parent, true);
    CHECK(vertices() == 4);
    resources.shutdown();
}

TEST_CASE("sprites: tiled lighting keeps the layer lane with and without loop lights") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    ecs::Registry registry;
    const auto entity = registry.create();
    registry.emplace<ecs::Transform>(entity);
    auto& sprite = registry.emplace<ecs::Sprite>(entity);
    sprite.size = {20, 10};
    sprite.tileSize = {10, 10};
    sprite.drawMode = ecs::SpriteDrawMode::Tiled;
    sprite.layer = 12;
    sprite.lit = true;
    Frustum frustum;
    frustum.extractFromMatrix(glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f));
    RenderFrameContext frameContext{context, resources};
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
    SpritePlugin plugin;
    plugin.init(frameContext);

    const auto checkLanes = [&](u32 firstMask, u32 spared) {
        h.pool.beginFrame();
        h.list.clear();
        collect.lightsSpared = 0;
        plugin.collect(collect);
        REQUIRE(h.pool.vertexBytesUsed(LayoutId::Batch) == 8 * sizeof(BatchVertex));
        const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
        for (u32 i = 0; i < 8; ++i) {
            CHECK(vertices[i].sdfBias == packSpriteLightLane(sprite.layer, i < 4 ? firstMask : 0u));
        }
        CHECK(collect.lightsSpared == spared);
    };
    checkLanes(0, 0);
    GpuLight light;
    light.posDir = {-8, 0, 0, 1};
    light.color = {1, 1, 1, 1};
    context.lights().addLight(light);
    checkLanes(1, 1);
    context.lights().clear();
    checkLanes(0, 0);

    frameContext.materials = &context.materials();
    context.materials().define(7, MaterialRecord{});
    sprite.material = 7;
    // An explicit material takes precedence over Sprite.lit.
    context.lights().addLight(light);
    h.pool.beginFrame();
    h.list.clear();
    collect.lightsSpared = 0;
    plugin.collect(collect);
    REQUIRE(h.pool.vertexBytesUsed(LayoutId::Batch) == 8 * sizeof(BatchVertex));
    const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
    for (u32 i = 0; i < 8; ++i) CHECK(vertices[i].sdfBias == 0.0f);
    CHECK(collect.lightsSpared == 0);
}

TEST_CASE("sprites: affine parents preserve every draw mode and mirrored tile grid") {
    for (auto mode : {ecs::SpriteDrawMode::Simple, ecs::SpriteDrawMode::NineSlice, ecs::SpriteDrawMode::Tiled}) {
        for (bool parented : {false, true}) for (bool mirror : {false, true}) for (bool capped : {false, true}) {
            if (capped && mode != ecs::SpriteDrawMode::Tiled) continue;
            Harness h;
            RenderContext context(h.device);
            resource::ResourceManager resources;
            resources.init(h.device);
            const u8 pixels[16 * 16 * 4] = {};
            const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16,
                                                         pixels, TextureFormat::RGBA8);
            resource::TextureMetadata metadata;
            metadata.sliceBorder = {2, 2, 2, 2};
            resources.setTextureMetadata(texture, metadata);
            ecs::Registry registry;
            const auto parent = registry.create(), entity = registry.create();
            if (parented) registry.emplace<ecs::Parent>(entity).entity = parent;
            auto& transform = registry.emplace<ecs::Transform>(entity);
            const auto matrix = glm::scale(glm::mat4(1), glm::vec3(parented ? 2 : 1, 1, 1))
                                    * glm::translate(glm::mat4(1), glm::vec3(4, -7, 0))
                                    * glm::mat4_cast(glm::angleAxis(.7f, glm::vec3(0, 0, 1)))
                                    * glm::scale(glm::mat4(1), glm::vec3(mirror ? -3 : 3, 2, 1));
            if (parented) {
                transform.cachedMatrix_ = matrix;
                transform.decomposed_ = false;
            } else {
                // Childless roots intentionally leave cachedMatrix_ untouched.
                transform.worldPosition = {4, -7, 0};
                transform.worldRotation = glm::angleAxis(.7f, glm::vec3(0, 0, 1));
                transform.worldScale = {mirror ? -3 : 3, 2, 1};
                transform.decomposed_ = true;
            }
            auto& sprite = registry.emplace<ecs::Sprite>(entity);
            sprite.texture = texture;
            sprite.size = {20, 30};
            sprite.pivot = {.25f, .75f};
            sprite.tileSize = capped ? glm::vec2(.01f) : glm::vec2(4, 5);
            sprite.drawMode = mode;
            Frustum frustum;
            frustum.extractFromMatrix(glm::ortho(-500.0f, 500.0f, -500.0f, 500.0f));
            RenderFrameContext frameContext{context, resources};
            RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
            SpritePlugin plugin;
            plugin.init(frameContext);
            plugin.collect(collect);
            const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
            const u32 count = h.pool.vertexBytesUsed(LayoutId::Batch) / sizeof(BatchVertex);
            CHECK(count > 0);
            const auto inverse = glm::inverse(matrix);
            f32 area = 0;
            for (u32 i = 0; i < count; ++i) {
                const auto local = glm::vec3(inverse * glm::vec4(vertices[i].position, 1));
                CHECK(local.x >= -5.001f);
                CHECK(local.x <= 15.001f);
                CHECK(local.y >= -22.501f);
                CHECK(local.y <= 7.501f);
                if (i % 4 == 0) {
                    const auto a = vertices[i+1].position - vertices[i].position;
                    const auto b = vertices[i+3].position - vertices[i].position;
                    area += std::abs(a.x * b.y - a.y * b.x);
                }
            }
            CHECK(area == doctest::Approx(parented ? 7200 : 3600).epsilon(.0001));
            // A camera touching the actual transformed corner must not cull it.
            const auto corner = glm::vec3(matrix * glm::vec4(-5, -22.5f, 0, 1));
            frustum.extractFromMatrix(glm::ortho(corner.x - .1f, corner.x + .1f,
                                                corner.y - .1f, corner.y + .1f));
            h.pool.beginFrame();
            h.list.clear();
            plugin.collect(collect);
            CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) > 0);
            for (auto zeroAxis : {0, 1}) {
                sprite.size[zeroAxis] = 0;
                registry.markChanged<ecs::Sprite>(entity);
                h.pool.beginFrame();
                h.list.clear();
                plugin.collect(collect);
                CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == 0);
                sprite.size = {20, 30};
                registry.markChanged<ecs::Sprite>(entity);
            }
            resources.shutdown();
        }
    }
}

TEST_CASE("the flat turn preserves the ratio of the Z quaternion projection") {
    const glm::vec2 turn = flatTurnZ(glm::quat(1.0e-9f, 1.0f, 0.0f, 2.0e-9f));
    CHECK(turn.x == doctest::Approx(-0.6f));
    CHECK(turn.y == doctest::Approx(0.8f));
    CHECK(flatTurnZ(glm::quat(0.0f, 1.0f, 0.0f, 0.0f)) == glm::vec2(1.0f, 0.0f));
    CHECK(flatTurnZ(glm::quat(-1.0f, 0.0f, 0.0f, 0.0f)) == glm::vec2(1.0f, 0.0f));
}

TEST_CASE("sprites: a pivot outside 0..1 puts the box where the pivot says, in every draw mode") {
    // Pivot (-0.5, -0.25) puts the origin half a width left of, and a quarter-height below, the box: the box spans
    // [-pivot*size, (1-pivot)*size] about the origin, i.e. x in [10, 30], y in [7.5, 37.5] for a 20x30 sprite.
    const glm::vec2 pivots[] = {{-.5f, -.25f}, {1.5f, 1.25f}, {-1.f, 2.f}};
    for (auto mode : {ecs::SpriteDrawMode::Simple, ecs::SpriteDrawMode::NineSlice, ecs::SpriteDrawMode::Tiled}) {
        for (f32 angle : {0.0f, .7f}) for (const auto pivot : pivots) {
            Harness h;
            RenderContext context(h.device);
            resource::ResourceManager resources;
            resources.init(h.device);
            const u8 pixels[16 * 16 * 4] = {};
            const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16,
                                                         pixels, TextureFormat::RGBA8);
            resource::TextureMetadata metadata;
            metadata.sliceBorder = {2, 2, 2, 2};
            resources.setTextureMetadata(texture, metadata);
            ecs::Registry registry;
            const auto entity = registry.create();
            auto& transform = registry.emplace<ecs::Transform>(entity);
            transform.worldPosition = {40, -60, 0};
            transform.worldRotation = glm::angleAxis(angle, glm::vec3(0, 0, 1));
            transform.worldScale = {1, 1, 1};
            transform.decomposed_ = true;
            auto& sprite = registry.emplace<ecs::Sprite>(entity);
            sprite.texture = texture;
            sprite.size = {20, 30};
            sprite.pivot = pivot;
            sprite.tileSize = {4, 5};
            sprite.drawMode = mode;
            Frustum frustum;
            frustum.extractFromMatrix(glm::ortho(-500.0f, 500.0f, -500.0f, 500.0f));
            RenderFrameContext frameContext{context, resources};
            RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
            SpritePlugin plugin;
            plugin.init(frameContext);
            plugin.collect(collect);
            const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
            const u32 count = h.pool.vertexBytesUsed(LayoutId::Batch) / sizeof(BatchVertex);
            REQUIRE(count > 0);
            const auto inverse = glm::inverse(glm::translate(glm::mat4(1), glm::vec3(40, -60, 0))
                                              * glm::mat4_cast(transform.worldRotation));
            glm::vec2 low{1e9f}, high{-1e9f};
            for (u32 i = 0; i < count; ++i) {
                const auto local = glm::vec2(inverse * glm::vec4(vertices[i].position, 1));
                low = glm::min(low, local);
                high = glm::max(high, local);
            }
            INFO("mode ", int(mode), " angle ", angle, " pivot ", pivot.x, ",", pivot.y);
            CHECK(low.x == doctest::Approx(-pivot.x * 20).epsilon(.0001));
            CHECK(low.y == doctest::Approx(-pivot.y * 30).epsilon(.0001));
            CHECK(high.x == doctest::Approx((1 - pivot.x) * 20).epsilon(.0001));
            CHECK(high.y == doctest::Approx((1 - pivot.y) * 30).epsilon(.0001));
            resources.shutdown();
        }
    }
}

TEST_CASE("UI visuals: affine parents preserve box-local geometry and fill edges") {
    for (auto type : {ecs::UIVisualType::SolidColor, ecs::UIVisualType::Image,
                      ecs::UIVisualType::NineSlice, ecs::UIVisualType::Tiled, ecs::UIVisualType::Filled}) {
        for (bool mirror : {false, true}) for (bool radial : {false, true}) {
            if (radial && type != ecs::UIVisualType::Filled) continue;
            Harness h;
            RenderContext context(h.device);
            resource::ResourceManager resources;
            resources.init(h.device);
            const u8 pixels[16 * 16 * 4] = {};
            const auto texture = resources.createTexture(resource::ResourceContent::Retained,
                                                         16, 16, pixels, TextureFormat::RGBA8);
            ecs::Registry registry;
            const auto parent = registry.create(), entity = registry.create();
            registry.emplace<ecs::Parent>(entity).entity = parent;
            auto& transform = registry.emplace<ecs::Transform>(entity);
            transform.cachedMatrix_ = glm::scale(glm::mat4(1), glm::vec3(2, 1, 1))
                                    * glm::translate(glm::mat4(1), glm::vec3(4, -7, 0))
                                    * glm::mat4_cast(glm::angleAxis(.7f, glm::vec3(0, 0, 1)))
                                    * glm::scale(glm::mat4(1), glm::vec3(mirror ? -3 : 3, 2, 1));
            transform.decomposed_ = false;
            registry.emplace<ecs::UINode>(entity).computed_size_ = {20, 30};
            auto& visual = registry.emplace<ecs::UIVisual>(entity);
            visual.texture = texture;
            visual.visualType = type;
            visual.sliceBorder = {2, 2, 2, 2};
            visual.fillAmount = .5f;
            visual.fillMethod = radial ? ecs::UIFillMethod::Radial360 : ecs::UIFillMethod::Horizontal;
            visual.fillOrigin = radial ? ecs::UIFillOrigin::Top : ecs::UIFillOrigin::Left;
            Frustum frustum;
            frustum.extractFromMatrix(glm::ortho(-500.0f, 500.0f, -500.0f, 500.0f));
            RenderFrameContext frameContext{context, resources};
            RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
            UIElementPlugin plugin;
            plugin.init(frameContext);
            plugin.collect(collect);
            const u32 count = h.pool.vertexBytesUsed(LayoutId::Batch) / sizeof(BatchVertex);
            CHECK(count > 0);
            const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
            const auto inverse = glm::inverse(transform.cachedMatrix_);
            for (u32 i = 0; i < count; ++i) {
                const auto local = glm::vec3(inverse * glm::vec4(vertices[i].position, 1));
                CHECK(local.x >= -10.001f);
                CHECK(local.x <= 10.001f);
                CHECK(local.y >= -15.001f);
                CHECK(local.y <= 15.001f);
                if (type == ecs::UIVisualType::Filled) {
                    if (radial) CHECK(local.x >= -.001f);
                    else CHECK(local.x <= .001f);
                }
            }
            const auto corner = glm::vec3(transform.cachedMatrix_ * glm::vec4(-10, 15, 0, 1));
            frustum.extractFromMatrix(glm::ortho(corner.x-.1f, corner.x+.1f, corner.y-.1f, corner.y+.1f));
            h.pool.beginFrame();
            h.list.clear();
            plugin.collect(collect);
            CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) > 0);
            resources.shutdown();
        }
    }
}

TEST_CASE("radial fills: signed boxes mirror positions while retaining sampled UVs") {
    for (f32 x : {1.0f, -1.0f}) for (f32 y : {1.0f, -1.0f}) {
        Harness original, reflected;
        NineSlicePlugin plugin;
        const glm::vec3 center{13, 17, 0};
        plugin.emitRadialFill(original.pool, original.list, original.clips,
                             center, {20, 30}, {1, 0}, 1.5707963f, 3.1415927f,
                             {.2f, .3f}, {.4f, .5f}, {1, 1, 1, 1}, quadKey(1));
        plugin.emitRadialFill(reflected.pool, reflected.list, reflected.clips,
                             center, {20*x, 30*y}, {1, 0}, 1.5707963f, 3.1415927f,
                             {.2f, .3f}, {.4f, .5f}, {1, 1, 1, 1}, quadKey(1));
        REQUIRE(original.pool.vertexBytesUsed(LayoutId::Batch) > 0);
        REQUIRE(reflected.pool.vertexBytesUsed(LayoutId::Batch) == original.pool.vertexBytesUsed(LayoutId::Batch));
        const auto* a = reinterpret_cast<const BatchVertex*>(original.pool.vertexData(LayoutId::Batch));
        const auto* b = reinterpret_cast<const BatchVertex*>(reflected.pool.vertexData(LayoutId::Batch));
        for (u32 i = 0; i < original.pool.vertexBytesUsed(LayoutId::Batch) / sizeof(BatchVertex); ++i) {
            CHECK(b[i].position.x == doctest::Approx(center.x + (a[i].position.x-center.x)*x));
            CHECK(b[i].position.y == doctest::Approx(center.y + (a[i].position.y-center.y)*y));
            CHECK(b[i].texCoord == a[i].texCoord);
        }
    }
}

TEST_CASE("UI and sprite picking: parent shear follows authored local bounds") {
    for (bool uiNode : {false, true}) for (bool mirror : {false, true}) {
        ecs::Registry registry;
        const auto parent = registry.create(), entity = registry.create();
        registry.emplace<ecs::Canvas>(parent);
        registry.emplace<ecs::Transform>(parent);
        registry.emplace<ecs::UINode>(parent).computed_size_ = {200, 200};
        registry.emplace<ecs::Children>(parent).entities.push_back(entity);
        registry.emplace<ecs::Parent>(entity).entity = parent;
        auto& transform = registry.emplace<ecs::Transform>(entity);
        transform.cachedMatrix_ = glm::scale(glm::mat4(1), glm::vec3(2, 1, 1))
                                * glm::translate(glm::mat4(1), glm::vec3(4, -7, 0))
                                * glm::mat4_cast(glm::angleAxis(.7f, glm::vec3(0, 0, 1)))
                                * glm::scale(glm::mat4(1), glm::vec3(mirror ? -3 : 3, 2, 1));
        transform.decomposed_ = false;
        registry.emplace<ecs::Interactable>(entity);
        if (uiNode) registry.emplace<ecs::UINode>(entity).computed_size_ = {20, 30};
        else registry.emplace<ecs::Sprite>(entity).size = {20, 30};
        ecs::UISystem ui;
        ui.tree.rebuild(registry);
        for (const glm::vec2 local : {glm::vec2(9, 14), {-9, -14}, {11, 0}, {0, 16}}) {
            const auto point = glm::vec3(transform.cachedMatrix_ * glm::vec4(local, 0, 1));
            const bool inside = std::abs(local.x) < 10 && std::abs(local.y) < 15;
            ui.hitTestUpdate(registry, ecs::PickRay{{point.x, point.y, 100}, {0, 0, -1}}, nullptr);
            CHECK((ui.hitResult.hit_entity == entity) == inside);
            if (uiNode) CHECK((ui.pick(registry, point.x, point.y) == entity.id()) == inside);
        }
        const auto child = registry.create();
        registry.emplace<ecs::Parent>(child).entity = entity;
        if (!uiNode) registry.emplace<ecs::UINode>(entity).computed_size_ = {20, 30};
        registry.emplace<ecs::UIMask>(entity);
        for (const glm::vec2 local : {glm::vec2(9, 14), {-9, -14}, {11, 0}, {0, 16}}) {
            const auto point = glm::vec3(transform.cachedMatrix_ * glm::vec4(local, 0, 1));
            CHECK((ecs::pickAncestorDepth(registry, child, point.x, point.y, true) < 0)
                  == (std::abs(local.x) > 10 || std::abs(local.y) > 15));
        }
    }
}

TEST_CASE("UI scissor: affine corners determine the projected clip rectangle") {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    RenderFrame frame(device, context, resources);
    frame.init(200, 200);
    const auto parent = registry.create(), mask = registry.create(), child = registry.create();
    registry.emplace<ecs::Parent>(mask).entity = parent;
    registry.emplace<ecs::Children>(mask).entities.push_back(child);
    registry.emplace<ecs::Parent>(child).entity = mask;
    auto& transform = registry.emplace<ecs::Transform>(mask);
    transform.cachedMatrix_ = glm::scale(glm::mat4(1), glm::vec3(2, 1, 1))
                            * glm::mat4_cast(glm::angleAxis(.7f, glm::vec3(0, 0, 1)));
    transform.decomposed_ = false;
    registry.emplace<ecs::UINode>(mask).computed_size_ = {20, 30};
    registry.emplace<ecs::UIMask>(mask).mode = ecs::MaskMode::Scissor;
    const auto half = glm::abs(glm::vec3(transform.cachedMatrix_[0])) * 10.0f
                    + glm::abs(glm::vec3(transform.cachedMatrix_[1])) * 15.0f;
    const i32 left = static_cast<i32>(std::round(100 - half.x));
    const i32 bottom = static_cast<i32>(std::round(100 - half.y));
    const std::array<i32, 4> expected{left, bottom, 200 - 2 * left, 200 - 2 * bottom};
    const f32 vertices[36] = {};
    const u16 indices[] = {0, 1, 2, 2, 3, 0};
    const glm::mat4 identity(1);
    frame.beginFrame();
    frame.begin(glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f));
    frame.processMasks(registry, 0, 0, 200, 200);
    frame.collectAll(registry);
    frame.submitTextBatch(vertices, 4, indices, 6, 1, &identity[0][0], child, 0, 0, TextGlyphMode::Color);
    frame.flush();
    frame.end();
    CHECK(std::find(device.scissorRectangles.begin(), device.scissorRectangles.end(), expected)
          != device.scissorRectangles.end());
    frame.endFrame();
}

TEST_CASE("UI scissor: a ContentRect gives world content a clip box, about its pivot") {
    struct Case { glm::vec2 pivot; std::array<i32, 4> expected; glm::vec2 size{20, 30}; };
    // The entity stands at the world origin, which the orthographic view puts at pixel (100, 100). A 20 x 30 rectangle hangs from its
    // pivot: pivot (0,0) reaches right and up from the origin; pivot (0.5,0.5) is centred on it; pivot (1,1) reaches left and down.
    const Case cases[] = {
        {{0.0f, 0.0f}, {100, 100, 20, 30}},
        {{0.5f, 0.5f}, {90, 85, 20, 30}},
        {{1.0f, 1.0f}, {80, 70, 20, 30}},
        // The projected corners are (92.3, 95.7) and (107.7, 104.3).
        // Rounding the size separately loses a column and adds a row.
        {{0.5f, 0.5f}, {92, 96, 16, 8}, {15.4f, 8.6f}},
        {{0.5f, 0.5f}, {0, 85, 200, 30}, {1.0e10f, 30}},
    };
    for (const auto& c : cases) {
        MockGfxDevice device;
        RenderContext context(device);
        resource::ResourceManager resources;
        ecs::Registry registry;
        RenderFrame frame(device, context, resources);
        frame.init(200, 200);
        const auto mask = registry.create(), child = registry.create();
        registry.emplace<ecs::Children>(mask).entities.push_back(child);
        registry.emplace<ecs::Parent>(child).entity = mask;
        registry.emplace<ecs::Transform>(mask);
        auto& rect = registry.emplace<ecs::ContentRect>(mask);
        rect.size = c.size;
        rect.pivot = c.pivot;
        registry.emplace<ecs::UIMask>(mask).mode = ecs::MaskMode::Scissor;
        const f32 vertices[36] = {};
        const u16 indices[] = {0, 1, 2, 2, 3, 0};
        const glm::mat4 identity(1);
        frame.beginFrame();
        frame.begin(glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f));
        frame.processMasks(registry, 0, 0, 200, 200);
        frame.collectAll(registry);
        frame.submitTextBatch(vertices, 4, indices, 6, 1, &identity[0][0], child, 0, 0, TextGlyphMode::Color);
        frame.flush();
        frame.end();
        CHECK(std::find(device.scissorRectangles.begin(), device.scissorRectangles.end(), c.expected)
              != device.scissorRectangles.end());
        frame.endFrame();
    }
}

TEST_CASE("flat geometry: collapsed parent bases skip uploads and recover") {
    for (bool ui : {false, true}) {
        for (u32 mode = 0; mode < (ui ? 5u : 3u); ++mode) {
            Harness h;
            RenderContext context(h.device);
            resource::ResourceManager resources;
            resources.init(h.device);
            const u8 pixels[16 * 16 * 4] = {};
            const auto texture = resources.createTexture(resource::ResourceContent::Retained,
                                                         16, 16, pixels, TextureFormat::RGBA8);
            resource::TextureMetadata metadata;
            metadata.sliceBorder = {2, 2, 2, 2};
            resources.setTextureMetadata(texture, metadata);
            ecs::Registry registry;
            const auto parent = registry.create(), entity = registry.create();
            registry.emplace<ecs::Parent>(entity).entity = parent;
            auto& transform = registry.emplace<ecs::Transform>(entity);
            transform.cachedMatrix_[0] = {1, 1, 0, 0};
            transform.cachedMatrix_[1] = {.5f, .5f, 0, 0};
            if (ui) {
                registry.emplace<ecs::UINode>(entity).computed_size_ = {20, 30};
                auto& visual = registry.emplace<ecs::UIVisual>(entity);
                visual.texture = texture;
                visual.visualType = static_cast<ecs::UIVisualType>(mode + 1);
                visual.fillMethod = ecs::UIFillMethod::Radial360;
            } else {
                auto& sprite = registry.emplace<ecs::Sprite>(entity);
                sprite.size = {20, 30};
                sprite.tileSize = {10, 10};
                sprite.texture = texture;
                const ecs::SpriteDrawMode modes[] = {ecs::SpriteDrawMode::Simple,
                    ecs::SpriteDrawMode::NineSlice, ecs::SpriteDrawMode::Tiled};
                sprite.drawMode = modes[mode];
            }
            Frustum frustum;
            frustum.extractFromMatrix(glm::ortho(-500.0f, 500.0f, -500.0f, 500.0f));
            RenderFrameContext frameContext{context, resources};
            RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
            UIElementPlugin uiPlugin;
            SpritePlugin spritePlugin;
            uiPlugin.init(frameContext);
            spritePlugin.init(frameContext);
            for (bool collapsed : {true, false, true}) {
                transform.cachedMatrix_[1] = collapsed ? glm::vec4(.5f, .5f, 0, 0) : glm::vec4(.5f, -.5f, 0, 0);
                transform.decomposed_ = false;
                registry.markChanged<ecs::Transform>(entity);
                h.pool.beginFrame();
                h.list.clear();
                if (ui) uiPlugin.collect(collect);
                else spritePlugin.collect(collect);
                CHECK((h.pool.vertexBytesUsed(LayoutId::Batch) == 0) == collapsed);
                CHECK((h.pool.indicesUsed(LayoutId::Batch) == 0) == collapsed);
            }
            resources.shutdown();
        }
    }
}

TEST_CASE("UI masks: collapsed parent bases clip the complete subtree") {
    for (auto mode : {ecs::MaskMode::Scissor, ecs::MaskMode::Stencil}) {
        MockGfxDevice device;
        RenderContext context(device);
        resource::ResourceManager resources;
        ecs::Registry registry;
        RenderFrame frame(device, context, resources);
        frame.init(64, 64);
        const auto parent = registry.create(), mask = registry.create(), child = registry.create();
        registry.emplace<ecs::Parent>(mask).entity = parent;
        registry.emplace<ecs::Children>(mask).entities.push_back(child);
        registry.emplace<ecs::Parent>(child).entity = mask;
        auto& transform = registry.emplace<ecs::Transform>(mask);
        transform.cachedMatrix_[0] = {1, 1, 0, 0};
        registry.emplace<ecs::UINode>(mask).computed_size_ = {20, 20};
        registry.emplace<ecs::UIMask>(mask).mode = mode;
        const f32 vertices[36] = {};
        const u16 indices[] = {0, 1, 2, 2, 3, 0};
        const glm::mat4 identity(1);
        for (bool collapsed : {true, false, true}) {
            transform.cachedMatrix_[1] = collapsed ? glm::vec4(.5f, .5f, 0, 0) : glm::vec4(.5f, -.5f, 0, 0);
            transform.decomposed_ = false;
            frame.beginFrame();
            frame.begin(glm::ortho(-32.0f, 32.0f, -32.0f, 32.0f));
            frame.processMasks(registry, 0, 0, 64, 64);
            frame.collectAll(registry);
            const auto uploads = device.updateBufferCalls;
            frame.submitTextBatch(vertices, 4, indices, 6, 1, &identity[0][0], child, 0, 0, TextGlyphMode::Color);
            frame.flush();
            frame.end();
            CHECK(frame.stats().text == (collapsed ? 0 : 1));
            if (collapsed) CHECK(device.updateBufferCalls == uploads);
            frame.endFrame();
        }
    }
}

TEST_CASE("flat geometry: tiny finite and tilted spans retain their area") {
    ecs::Transform transform;
    transform.cachedMatrix_[0] = {1, 1, 0, 0};
    transform.cachedMatrix_[1] = {.5f, .5f, 0, 0};
    CHECK_FALSE(ecs::hasFlatGeometryArea(transform, true));
    CHECK(ecs::hasFlatGeometryArea(transform, false));
    transform.cachedMatrix_[1].z = 1;
    CHECK(ecs::hasFlatGeometryArea(transform, true));
    transform.cachedMatrix_[0] = {1e-30f, 0, 0, 0};
    transform.cachedMatrix_[1] = {0, 1e-30f, 0, 0};
    CHECK(ecs::hasFlatGeometryArea(transform, true));
    transform.cachedMatrix_[1].y = std::numeric_limits<f32>::infinity();
    CHECK_FALSE(ecs::hasFlatGeometryArea(transform, true));
}

TEST_CASE("flat geometry: authored planar zero scales remain collapsed through rotation") {
    for (f32 angle : {0.0f, .4f, .7f}) {
        ecs::Registry registry;
        ecs::TransformSystem system;
        const auto parent = registry.create(), group = registry.create(), child = registry.create();
        auto& root = registry.emplace<ecs::Transform>(parent);
        root.scale.x = 0;
        root.rotation = glm::angleAxis(.7f, glm::vec3(0, 0, 1));
        auto& transform = registry.emplace<ecs::Transform>(child);
        transform.rotation = glm::angleAxis(angle, glm::vec3(0, 0, 1));
        ecs::setParent(registry, group, parent);
        ecs::setParent(registry, child, group);
        system.ensureComposed(registry);
        CHECK_FALSE(ecs::hasFlatGeometryArea(registry, child, transform));
        CHECK_FALSE(ecs::pointInTransformedBox(registry, child, transform, 0, 0, 20, 30, .5f, .5f));
        // Written as every producer writes, stamped: composition recomposes what the stamps name.
        registry.patch<ecs::Transform>(parent).scale.x = 1;
        ecs::invalidateTransformComposition();
        system.ensureComposed(registry);
        CHECK(ecs::hasFlatGeometryArea(registry, child, transform));
        CHECK(ecs::pointInTransformedBox(registry, child, transform, 0, 0, 20, 30, .5f, .5f));
        registry.patch<ecs::Transform>(parent).scale.x = 0;
        registry.patch<ecs::Transform>(child).rotation = glm::angleAxis(.5f, glm::vec3(0, 1, 0));
        ecs::invalidateTransformComposition();
        system.ensureComposed(registry);
        CHECK(ecs::hasFlatGeometryArea(registry, child, transform));
        ecs::setParent(registry, child, INVALID_ENTITY);
        system.ensureComposed(registry);
        CHECK(ecs::hasFlatGeometryArea(registry, child, transform));
    }
}

TEST_CASE("flat geometry: deep collapsed groups propagate and recover in one traversal") {
    ecs::Registry registry;
    ecs::TransformSystem system;
    const auto root = registry.create();
    registry.emplace<ecs::Transform>(root).scale.x = 0;
    auto parent = root;
    for (u32 i = 0; i < 50000; ++i) {
        const auto child = registry.create();
        registry.childOf().link(child, parent);
        parent = child;
    }
    auto& transform = registry.emplace<ecs::Transform>(parent);
    transform.rotation = glm::angleAxis(.4f, glm::vec3(0, 0, 1));
    system.ensureComposed(registry);
    CHECK_FALSE(ecs::hasFlatGeometryArea(registry, parent, transform));
    registry.patch<ecs::Transform>(root).scale.x = 1;
    ecs::invalidateTransformComposition();
    system.ensureComposed(registry);
    CHECK(ecs::hasFlatGeometryArea(registry, parent, transform));
    CHECK(registry.entitiesWith<ecs::FlatGeometryCollapsed>().empty());
}

TEST_CASE("bitmap text: collapsed parent bases skip long glyph runs and recover") {
    Harness h;
    RenderContext context(h.device);
    resource::ResourceManager resources;
    resources.init(h.device);
    const u8 pixels[16 * 16 * 4] = {};
    const auto texture = resources.createTexture(resource::ResourceContent::Retained,
                                                 16, 16, pixels, TextureFormat::RGBA8);
    const auto font = resources.createBitmapFont(
        "common lineHeight=16 base=12 scaleW=16 scaleH=16 pages=1\n"
        "char id=65 x=0 y=0 width=8 height=16 xoffset=0 yoffset=0 xadvance=10 page=0 chnl=15\n",
        texture, 16, 16);
    REQUIRE(font.isValid());
    ecs::Registry registry;
    const auto parent = registry.create(), entity = registry.create();
    registry.emplace<ecs::Parent>(entity).entity = parent;
    auto& transform = registry.emplace<ecs::Transform>(entity);
    transform.cachedMatrix_[0] = {1, 1, 0, 0};
    auto& text = registry.emplace<ecs::BitmapText>(entity);
    text.font = font;
    text.text = std::string(65536, 'A');
    Frustum frustum;
    frustum.extractFromMatrix(glm::ortho(-1e7f, 1e7f, -1e7f, 1e7f));
    RenderFrameContext frameContext{context, resources};
    RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
    TextPlugin plugin;
    plugin.init(frameContext);
    for (bool collapsed : {true, false, true}) {
        transform.cachedMatrix_[1] = collapsed ? glm::vec4(.5f, .5f, 0, 0) : glm::vec4(.5f, -.5f, 0, 0);
        transform.decomposed_ = false;
        h.pool.beginFrame();
        h.list.clear();
        plugin.collect(collect);
        CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == (collapsed ? 0 : 65536 * 4 * sizeof(BatchVertex)));
        CHECK(h.pool.indicesUsed(LayoutId::Batch) == (collapsed ? 0 : 65536 * 6));
    }
    resources.shutdown();
}

TEST_CASE("text transform bridge: full parent basis and childless root TRS reach the caller") {
    ecs::Registry registry;
    const auto parent = registry.create(), child = registry.create();
    registry.emplace<ecs::Parent>(child).entity = parent;
    auto& transform = registry.emplace<ecs::Transform>(child);
    transform.cachedMatrix_ = glm::mat4(1);
    transform.cachedMatrix_[0] = {2, 1, 0, 0};
    transform.cachedMatrix_[1] = {3, 4, 0, 0};
    transform.cachedMatrix_[3] = {13, 17, 0, 1};
    transform.decomposed_ = false;
    glm::mat4 output(9);
    CHECK(ecs::copyFlatRenderMatrix(registry, child, output));
    CHECK(output == transform.cachedMatrix_);
    registry.emplace<ecs::FlatGeometryCollapsed>(child);
    const auto retained = output;
    CHECK_FALSE(ecs::copyFlatRenderMatrix(registry, child, output));
    CHECK(output == retained);
    CHECK_FALSE(ecs::copyFlatRenderMatrix(registry, INVALID_ENTITY, output));
    const auto root = registry.create();
    auto& rootTransform = registry.emplace<ecs::Transform>(root);
    rootTransform.worldPosition = {4, 7, 2};
    rootTransform.worldScale = {-2, 3, 4};
    rootTransform.worldRotation = glm::angleAxis(.7f, glm::vec3(0, 1, 0));
    CHECK(ecs::copyFlatRenderMatrix(registry, root, output));
    CHECK(output == math::compose(rootTransform.worldPosition, rootTransform.worldRotation, rootTransform.worldScale));
    CHECK(std::isnan(rootTransform.cachedMatrix_[0][0]));
}

TEST_CASE("sprites: tile budget applies before integer conversion") {
    struct Case { glm::vec2 tile, spacing; u32 quads; };
    const Case cases[] = {
        {{1e-20f, 1}, {}, 1},
        {{1, 1e-20f}, {}, 1},
        {{std::numeric_limits<f32>::denorm_min(), 1}, {}, 1},
        {{1e-20f, 1e-20f}, {}, 1},
        {{1, 1}, {}, 16384},
        {{.5f, 1}, {}, 1},
        {{1, 1}, {-1, 0}, 0},
        {{1, 1}, {std::numeric_limits<f32>::quiet_NaN(), 0}, 0},
        {{1, 1}, {std::numeric_limits<f32>::infinity(), 0}, 0},
    };
    for (const auto& item : cases) {
        Harness h;
        RenderContext context(h.device);
        resource::ResourceManager resources;
        resources.init(h.device);
        ecs::Registry registry;
        const auto entity = registry.create();
        auto& transform = registry.emplace<ecs::Transform>(entity);
        transform.worldScale = {1, 1, 1};
        transform.decomposed_ = true;
        auto& sprite = registry.emplace<ecs::Sprite>(entity);
        sprite.size = {128, 128};
        sprite.tileSize = item.tile;
        sprite.tileSpacing = item.spacing;
        sprite.drawMode = ecs::SpriteDrawMode::Tiled;
        Frustum frustum;
        frustum.extractFromMatrix(glm::ortho(-500.0f, 500.0f, -500.0f, 500.0f));
        RenderFrameContext frameContext{context, resources};
        RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
        SpritePlugin plugin;
        plugin.init(frameContext);
        plugin.collect(collect);
        CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == item.quads * 4 * sizeof(BatchVertex));
        const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
        bool finite = true;
        for (u32 i = 0; i < h.pool.vertexBytesUsed(LayoutId::Batch) / sizeof(BatchVertex); ++i) {
            finite = finite && std::isfinite(vertices[i].position.x) && std::isfinite(vertices[i].position.y);
        }
        CHECK(finite);
        resources.shutdown();
    }
}

TEST_CASE("bitmap text: world geometry follows affine transforms and parallax") {
    for (u32 kind : {0u, 1u, 2u}) {
        const bool alignedEdge = kind == 1, rootWithoutMatrix = kind == 2;
        Harness h;
        RenderContext context(h.device);
        resource::ResourceManager resources;
        resources.init(h.device);
        const u8 pixels[16 * 16 * 4] = {};
        const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16,
                                                     pixels, TextureFormat::RGBA8);
        REQUIRE(texture.isValid());
        const auto font = resources.createBitmapFont(
            "common lineHeight=16 base=12 scaleW=16 scaleH=16 pages=1\n"
            "char id=65 x=0 y=0 width=8 height=16 xoffset=2 yoffset=1 xadvance=10 page=0 chnl=15\n",
            texture, 16, 16);
        REQUIRE(font.isValid());
        ecs::Registry registry;
        const auto entity = registry.create();
        auto& transform = registry.emplace<ecs::Transform>(entity);
        auto& text = registry.emplace<ecs::BitmapText>(entity);
        text.font = font;
        text.text = "A";
        glm::mat4 projection;
        if (alignedEdge) {
            text.align = ecs::TextAlign::Right;
            transform.cachedMatrix_ = glm::translate(glm::mat4(1), glm::vec3(7, 0, 0));
            projection = glm::ortho(-1.0f, 1.0f, -20.0f, 20.0f);
        } else if (rootWithoutMatrix) {
            transform.worldPosition = {4, -7, 0};
            transform.worldRotation = glm::angleAxis(.7f, glm::vec3(0, 0, 1));
            transform.worldScale = {-2, 3, 1};
            text.parallax = {.5f, .25f};
            projection = glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f);
        } else {
            const auto parent = registry.create();
            registry.emplace<ecs::Parent>(entity).entity = parent;
            registry.emplace<ecs::Children>(parent).entities.push_back(entity);
            transform.cachedMatrix_ = glm::scale(glm::mat4(1), glm::vec3(2, 1, 1))
                                    * glm::translate(glm::mat4(1), glm::vec3(4, -7, 0))
                                    * glm::mat4_cast(glm::angleAxis(.7f, glm::vec3(0, 0, 1)))
                                    * glm::scale(glm::mat4(1), glm::vec3(-2, 3, 1));
            text.parallax = {.5f, .25f};
            projection = glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f);
        }
        transform.decomposed_ = rootWithoutMatrix;
        Frustum frustum;
        frustum.extractFromMatrix(projection);
        RenderFrameContext frameContext{context, resources};
        RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
        collect.camera.center = collect.camera.parallaxCenter = {10, 20};
        TextPlugin plugin;
        plugin.init(frameContext);
        plugin.collect(collect);
        REQUIRE(h.pool.vertexBytesUsed(LayoutId::Batch) == 4 * sizeof(BatchVertex));
        CHECK(h.pool.indicesUsed(LayoutId::Batch) == 6);
        const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
        const glm::vec2 local[] = {{2, -5}, {10, -5}, {10, 11}, {2, 11}};
        for (u32 i = 0; i < 4; ++i) {
            const auto matrix = rootWithoutMatrix
                ? glm::translate(glm::mat4(1), transform.worldPosition) * glm::mat4_cast(transform.worldRotation)
                  * glm::scale(glm::mat4(1), transform.worldScale)
                : transform.cachedMatrix_;
            const glm::vec3 origin = glm::vec3(matrix * glm::vec4(local[i].x - (alignedEdge ? 10 : 0), local[i].y, 0, 1));
            const auto expected = origin + glm::vec3(collect.camera.center * (glm::vec2(1) - text.parallax), 0);
            CHECK(vertices[i].position.x == doctest::Approx(expected.x));
            CHECK(vertices[i].position.y == doctest::Approx(expected.y));
        }
        resources.shutdown();
    }
}

TEST_CASE("parallax: measured from the drawing camera, or from the anchor the editor's view sets") {
    // The editor's eye looks at (300, -40) through a 200 x 100 box; the game camera stands at (50, 10).
    const glm::mat4 editorEye = glm::ortho(200.0f, 400.0f, -90.0f, 10.0f);
    struct Restore { ~Restore() { parallaxAnchor() = {}; setRenderOrigin(glm::dvec3(0.0)); } } restore;

    // A game sets no anchor: parallax follows the camera drawing the frame.
    CameraView view = computeCameraView(editorEye);
    CHECK(view.parallaxCenter.x == doctest::Approx(300.0f));
    CHECK(view.parallaxCenter.y == doctest::Approx(-40.0f));

    // The editor anchors it to the game camera: panning or zooming its own eye no longer moves a layer.
    parallaxAnchor() = ParallaxAnchor{true, glm::dvec2(50.0, 10.0)};
    for (const glm::mat4& eye : {editorEye, glm::ortho(-1000.0f, 1000.0f, -500.0f, 500.0f)}) {
        view = computeCameraView(eye);
        CHECK(view.parallaxCenter.x == doctest::Approx(50.0f));
        CHECK(view.parallaxCenter.y == doctest::Approx(10.0f));
    }
    ecs::Transform transform;
    transform.worldPosition = {100, 0, 0};
    transform.decomposed_ = true;
    const glm::vec3 placed = parallaxedWorldPosition(transform, {0.5f, 0.5f}, view);
    CHECK(placed.x == doctest::Approx(125.0f));
    CHECK(placed.y == doctest::Approx(5.0f));

    // Positions reach the GPU from the render origin; the anchor, a world point, is taken from it the same way.
    setRenderOrigin(glm::dvec3(1000.0, 0.0, 0.0));
    view = computeCameraView(editorEye);
    CHECK(view.parallaxCenter.x == doctest::Approx(-950.0f));
    CHECK(view.parallaxCenter.y == doctest::Approx(10.0f));
}

TEST_CASE("bitmap text: UTF-8 strings retain every glyph beyond 64 KiB") {
    for (u32 length : {65535u, 65536u, 65537u, 65539u}) {
        Harness h;
        RenderContext context(h.device);
        resource::ResourceManager resources;
        resources.init(h.device);
        const u8 pixels[16 * 16 * 4] = {};
        const auto texture = resources.createTexture(resource::ResourceContent::Retained, 16, 16,
                                                     pixels, TextureFormat::RGBA8);
        const auto font = resources.createBitmapFont(
            "common lineHeight=16 base=16 scaleW=16 scaleH=16 pages=1\n"
            "char id=65 x=0 y=0 width=8 height=16 xoffset=0 yoffset=0 xadvance=8 page=0 chnl=15\n"
            "char id=128512 x=8 y=0 width=8 height=16 xoffset=0 yoffset=0 xadvance=8 page=0 chnl=15\n",
            texture, 16, 16);
        REQUIRE(font.isValid());
        ecs::Registry registry;
        const auto entity = registry.create();
        registry.emplace<ecs::Transform>(entity);
        auto& text = registry.emplace<ecs::BitmapText>(entity);
        text.font = font;
        text.align = ecs::TextAlign::Right;
        text.text = length == 65539 ? std::string(65534, 'A') + "\xf0\x9f\x98\x80" + "A" : std::string(length, 'A');
        const u32 glyphs = length == 65539 ? 65536 : length;
        Frustum frustum;
        frustum.extractFromMatrix(glm::ortho(-1000000.0f, 1000000.0f, -32.0f, 32.0f));
        RenderFrameContext frameContext{context, resources};
        RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
        TextPlugin plugin;
        plugin.init(frameContext);
        plugin.collect(collect);
        CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == glyphs * 4 * sizeof(BatchVertex));
        CHECK(h.pool.indicesUsed(LayoutId::Batch) == glyphs * 6);
        if (h.pool.vertexBytesUsed(LayoutId::Batch) == glyphs * 4 * sizeof(BatchVertex)) {
            const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
            CHECK(vertices[0].position.x == doctest::Approx(-8.0f * glyphs));
            CHECK(vertices[glyphs * 4 - 2].position.x == doctest::Approx(0));
            CHECK(h.pool.indexData(LayoutId::Batch)[glyphs * 6 - 2] == glyphs * 4 - 1);
        }
        h.pool.beginFrame();
        h.list.clear();
        frustum.extractFromMatrix(glm::ortho(-16.0f, 0.0f, -32.0f, 32.0f));
        plugin.collect(collect);
        CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == 3 * 4 * sizeof(BatchVertex));
        CHECK(h.pool.indicesUsed(LayoutId::Batch) == 18);
        if (h.pool.vertexBytesUsed(LayoutId::Batch) == 3 * 4 * sizeof(BatchVertex)) {
            const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
            CHECK(vertices[10].position.x == doctest::Approx(0));
            CHECK(h.pool.indexData(LayoutId::Batch)[16] == 11);
        }
        h.pool.beginFrame();
        h.list.clear();
        frustum.extractFromMatrix(glm::ortho(-520.0f, -504.0f, -32.0f, 32.0f));
        plugin.collect(collect);
        CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == 4 * 4 * sizeof(BatchVertex));
        CHECK(h.pool.indicesUsed(LayoutId::Batch) == 24);
        if (h.pool.vertexBytesUsed(LayoutId::Batch) == 4 * 4 * sizeof(BatchVertex)) {
            const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
            CHECK(vertices[0].position.x == doctest::Approx(-528));
            CHECK(vertices[14].position.x == doctest::Approx(-496));
        }
        resources.shutdown();
    }
}

#ifdef ES_ENABLE_POSTPROCESS
TEST_CASE("a dark optical bake completes without waiting for the caustic projection program") {
    MockGfxDevice device;
    RenderContext context(device);
    context.init();
    resource::ResourceManager resources;
    resources.init(device);
    ecs::Registry registry;
    RenderFrame frame(device, context, resources);
    frame.init(64, 64);
    const auto source = resources.createShader("vertex", "fragment", false);
    const auto projection = resources.createShader("vertex", "fragment", false);
    auto& materials = context.materials();
    materials.registerLayout(source, {});
    MaterialUniformLayout projectedLayout;
    projectedLayout.textures.push_back({"u_bakeReceiverDepth", 0});
    materials.registerLayout(projection, std::move(projectedLayout));
    MaterialRecord sourceMaterial, projectedMaterial;
    sourceMaterial.shaderRef = source;
    projectedMaterial.shaderRef = projection;
    materials.define(1, sourceMaterial);
    materials.define(2, projectedMaterial);
    const u32 surface = frame.targetManager().create(16, 16, false);
    const u32 receiver = frame.targetManager().create(48, 16, false);
    const auto projectorProgram = resources.getShader(projection)->handle();
    bool projectorReady = false;
    device.checkProgramReady = [&](u32 handle) {
        return ShaderHandle{handle} != projectorProgram || projectorReady;
    };
    const auto queue = [&]() {
        const u32 ticket = frame.queueMaterialBake(1, source.id(), surface, 0, 0, 16, 16,
                                                  glm::vec4(0, 0, 64, 0), glm::vec4(0, 1, 0, 80));
        REQUIRE(frame.projectMaterialBake(ticket, 2, receiver, 1));
        return ticket;
    };
    const auto render = [&]() {
        frame.beginFrame();
        frame.begin(glm::ortho(-32.0f, 32.0f, -32.0f, 32.0f));
        frame.collectAll(registry);
        frame.flush();
        frame.end();
        frame.endFrame();
    };
    const u32 dark = queue();
    render();
    CHECK(frame.materialBakeState(dark) == 1);
    const auto atlas = frame.targetManager().get(receiver)->getFramebuffer();
    CHECK(std::any_of(device.passLog.begin(), device.passLog.end(), [atlas](const RenderPassDesc& pass) {
        return pass.target == atlas && pass.clearColor && pass.clearColorValue[3] == 0.0f;
    }));
    frame.setViewLighting({.studio = true});
    const u32 lit = queue();
    render();
    CHECK(frame.materialBakeState(lit) == 0);
    projectorReady = true;
    render();
    CHECK(frame.materialBakeState(lit) == 1);
}

TEST_CASE("a bake nobody asks about is not remembered for good") {
    MockGfxDevice device;
    RenderContext context(device);
    context.init();
    resource::ResourceManager resources;
    resources.init(device);
    ecs::Registry registry;
    RenderFrame frame(device, context, resources);
    frame.init(64, 64);
    const auto shader = resources.createShader("vertex", "fragment", false);
    context.materials().registerLayout(shader, {});
    MaterialRecord material;
    material.shaderRef = shader;
    context.materials().define(1, material);
    const u32 surface = frame.targetManager().create(16, 16, false);
    const auto queue = [&](u32 target) {
        return frame.queueMaterialBake(1, shader.id(), target, 0, 0, 16, 16, glm::vec4(0), glm::vec4(0));
    };
    const auto render = [&]() {
        frame.beginFrame();
        frame.begin(glm::ortho(-32.0f, 32.0f, -32.0f, 32.0f));
        frame.collectAll(registry);
        frame.flush();
        frame.end();
        frame.endFrame();
    };

    const u32 forgotten = queue(surface);
    const u32 waited = queue(surface);
    render();
    // No such target, so each is answered without a pass.
    for (int i = 0; i < 4095; ++i) queue(9999);
    render();
    CHECK(frame.materialBakeState(forgotten) == -1);
    CHECK(frame.materialBakeState(waited) == 1);
    CHECK(frame.materialBakeState(waited) == -1);
}
#endif

TEST_CASE("a fully dimmed directional light gives its shadow tiles to the next active caster") {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    ecs::Registry registry;
    RenderFrame frame(device, context, resources);
    frame.init(64, 64);

    const auto addSun = [&]() {
        const Entity entity = registry.create();
        auto& light = registry.emplace<ecs::Light>(entity);
        light.type = static_cast<i32>(ecs::LightType::Directional);
        light.meshShadows = true;
        light.shadowExtent = 100.0f;
        return entity;
    };
    const Entity first = addSun();
    const Entity second = addSun();
    auto& pulsing = registry.get<ecs::Light>(first);
    pulsing.pulse = static_cast<i32>(ecs::LightPulse::Sine);
    pulsing.pulseRate = 1.0f;
    pulsing.pulseDepth = 1.0f;
    const f32 trough = 1.5f - light_pulse_detail::hashUnit(first.raw);
    REQUIRE(lightPulseFactor(pulsing, trough, first.raw) == 0.0f);

    const auto checkFrame = [&](f32 time, Entity caster, Entity other, i32 primary) {
        frame.setElapsed(time);
        frame.beginFrame();
        frame.begin(glm::ortho(-32.0f, 32.0f, -32.0f, 32.0f));
        frame.collectAll(registry);
        CHECK(context.lights().primarySunSlot() == primary);
        const auto* grant = frame.shadowPlan().grantFor(caster);
        CHECK(grant != nullptr);
        if (grant) CHECK(grant->granted == 1);
        CHECK(frame.shadowPlan().grantFor(other) == nullptr);
        frame.flush();
        frame.end();
        frame.endFrame();
    };
    checkFrame(trough, second, first, 1);
    checkFrame(trough + 0.5f, first, second, 0);
}

TEST_CASE("UI masks: deep grouping hierarchies reach their leaf without call-stack recursion") {
    for (auto mode : {ecs::MaskMode::Scissor, ecs::MaskMode::Stencil}) {
        MockGfxDevice device;
        RenderContext context(device);
        resource::ResourceManager resources;
        ecs::Registry registry;
        RenderFrame frame(device, context, resources);
        frame.init(64, 64);
        const auto root = registry.create();
        registry.emplace<ecs::Transform>(root);
        registry.get<ecs::Transform>(root).worldRotation = glm::angleAxis(.7f, glm::vec3(0, 0, 1));
        registry.get<ecs::Transform>(root).worldScale.y = -1;
        auto& node = registry.emplace<ecs::UINode>(root);
        node.computed_size_ = {20, 20};
        registry.emplace<ecs::UIMask>(root).mode = mode;
        Entity leaf = root;
        for (u32 i = 0; i < 50000; ++i) {
            const auto child = registry.create();
            registry.emplace<ecs::Parent>(child).entity = leaf;
            registry.emplace<ecs::Children>(leaf).entities.push_back(child);
            leaf = child;
        }
        const glm::mat4 projection = glm::ortho(-32.0f, 32.0f, -32.0f, 32.0f);
        const glm::mat4 transform(1);
        const f32 text[36] = {};
        const u16 indices[] = {0, 1, 2, 2, 3, 0};
        for (bool empty : {true, false}) {
            node.computed_size_.x = empty ? 0 : 20;
            frame.beginFrame();
            frame.begin(projection);
            frame.processMasks(registry, 0, 0, 64, 64);
            frame.collectAll(registry);
            const int uploads = device.updateBufferCalls;
            frame.submitTextBatch(text, 4, indices, 6, 1, &transform[0][0], leaf, 0, 0, TextGlyphMode::Color);
            frame.flush();
            if (empty) {
                CHECK(frame.stats().text == 0);
                CHECK(device.updateBufferCalls == uploads);
            } else {
                CHECK(frame.stats().text == 1);
                CHECK(device.updateBufferCalls > uploads);
            }
            frame.end();
            frame.endFrame();
        }
    }
}

TEST_CASE("UI stencil traversal keeps nested and sibling references in authored order") {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    RenderFrame frame(device, context, resources);
    frame.init(64, 64);
    const auto child = [&](Entity parent, bool mask) {
        const Entity entity = registry.create();
        if (parent != INVALID_ENTITY) {
            registry.emplace<ecs::Parent>(entity).entity = parent;
            if (!registry.has<ecs::Children>(parent)) registry.emplace<ecs::Children>(parent);
            registry.get<ecs::Children>(parent).entities.push_back(entity);
        }
        if (mask) registry.emplace<ecs::UIMask>(entity).mode = ecs::MaskMode::Stencil;
        return entity;
    };
    const Entity root = child(INVALID_ENTITY, true), a = child(root, false), nested = child(root, true);
    const Entity b = child(nested, false), deep = child(nested, true), c = child(deep, false);
    const Entity group = child(root, false), d = child(group, false), e = child(root, false);
    registry.emplace<ecs::Transform>(deep).cachedMatrix_ = glm::mat4(1);
    auto& nestedBox = registry.emplace<ecs::UINode>(deep);
    nestedBox.computed_size_ = {20, 20};
    const glm::mat4 transform(1);
    const f32 text[36] = {};
    const u16 indices[] = {0, 1, 2, 2, 3, 0};
    for (u32 repeat = 0; repeat < 4; ++repeat) {
        const bool empty = repeat == 2;
        nestedBox.computed_size_.y = empty ? 0 : 20;
        device.stencilReferences.clear();
        frame.beginFrame();
        frame.begin(transform);
        frame.processMasks(registry, 0, 0, 64, 64);
        frame.collectAll(registry);
        i32 layer = 0;
        for (Entity entity : {root, a, nested, b, deep, c, d, e}) {
            frame.submitTextBatch(text, 4, indices, 6, 1, &transform[0][0], entity, layer++, 0, TextGlyphMode::Color);
        }
        frame.flush();
        frame.end();
        CHECK(frame.stats().text == (empty ? 6 : 8));
        const std::vector<i32> expected = empty
            ? std::vector<i32>{1, 1, 1, 2, 2, 1, 1}
            : std::vector<i32>{1, 1, 1, 2, 2, 3, 3, 2, 1, 1};
        CHECK(device.stencilReferences.size() == expected.size());
        for (u32 i = 0; i < std::min(device.stencilReferences.size(), expected.size()); ++i) {
            CHECK(device.stencilReferences[i] == expected[i]);
        }
        frame.endFrame();
    }
}

TEST_CASE("flat bounds: reflected extents enclose the same rotated box") {
    for (f32 x : {1.0f, -1.0f}) for (f32 y : {1.0f, -1.0f}) {
        for (f32 angle : {0.0f, .7f}) {
            const auto extent = flatHalfExtents({std::cos(angle), std::sin(angle)}, {3*x, 5*y, -2});
            CHECK(extent.x == doctest::Approx(std::abs(std::cos(angle))*3 + std::abs(std::sin(angle))*5));
            CHECK(extent.y == doctest::Approx(std::abs(std::sin(angle))*3 + std::abs(std::cos(angle))*5));
            CHECK(extent.z == 2);
        }
    }
}

TEST_CASE("UI stencil reference budget follows depth rather than sibling count") {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    RenderFrame frame(device, context, resources);
    frame.init(64, 64);
    const Entity root = registry.create();
    registry.emplace<ecs::UIMask>(root).mode = ecs::MaskMode::Stencil;
    registry.emplace<ecs::Children>(root);
    std::vector<Entity> ordered{root};
    for (u32 i = 0; i < 300; ++i) {
        const Entity mask = registry.create(), content = registry.create();
        registry.emplace<ecs::Parent>(mask).entity = root;
        registry.emplace<ecs::Parent>(content).entity = mask;
        registry.get<ecs::Children>(root).entities.push_back(mask);
        registry.emplace<ecs::Children>(mask).entities.push_back(content);
        registry.emplace<ecs::UIMask>(mask).mode = ecs::MaskMode::Stencil;
        ordered.push_back(mask);
        ordered.push_back(content);
    }
    const glm::mat4 transform(1);
    const f32 text[36] = {};
    const u16 indices[] = {0, 1, 2, 2, 3, 0};
    frame.beginFrame();
    frame.begin(transform);
    frame.processMasks(registry, 0, 0, 64, 64);
    frame.collectAll(registry);
    i32 layer = 0;
    for (Entity entity : ordered) {
        frame.submitTextBatch(text, 4, indices, 6, 1, &transform[0][0], entity, layer++, 0, TextGlyphMode::Color);
    }
    frame.flush();
    frame.end();
    CHECK(frame.stats().text == 601);
    REQUIRE(device.stencilReferences.size() == 902);
    for (u32 i = 0; i < 300; ++i) {
        CHECK(device.stencilReferences[1 + i * 3] == 1);
        CHECK(device.stencilReferences[2 + i * 3] == 2);
        CHECK(device.stencilReferences[3 + i * 3] == 2);
    }
    frame.endFrame();
}

TEST_CASE("detached UI refreshes inherited state without relocating its geometry") {
    ecs::Registry registry;
    ecs::UISystem ui;
    const auto child = [&](Entity parent, bool node) {
        const Entity entity = registry.create();
        registry.emplace<ecs::Transform>(entity);
        if (node) registry.emplace<ecs::UINode>(entity);
        if (parent != INVALID_ENTITY) {
            registry.emplace<ecs::Parent>(entity).entity = parent;
            if (!registry.has<ecs::Children>(parent)) registry.emplace<ecs::Children>(parent);
            registry.get<ecs::Children>(parent).entities.push_back(entity);
        }
        return entity;
    };
    const Entity root = child(INVALID_ENTITY, true);
    registry.emplace<ecs::Canvas>(root);
    const Entity group = child(root, false), leaf = child(group, true);
    registry.get<ecs::UINode>(root).opacity = .5f;
    registry.get<ecs::UINode>(leaf).opacity = .5f;
    ui.layoutUpdate(registry, -100, -100, 100, 100, true);
    CHECK(registry.get<ecs::UINode>(leaf).alpha_in_tree_ == doctest::Approx(.25f));
    const auto position = registry.get<ecs::Transform>(leaf).position;
    const auto size = registry.get<ecs::UINode>(leaf).computed_size_;
    registry.remove<ecs::Canvas>(root);
    auto& parent = registry.get<ecs::UINode>(root);
    parent.display = ecs::UIDisplay::None;
    parent.pointerEvents = ecs::UIPointerEvents::None;
    ui.layoutUpdate(registry, -200, -200, 200, 200, true);
    CHECK(ui.tree.nodes_.empty());
    CHECK(parent.hidden_in_tree_);
    CHECK(registry.get<ecs::UINode>(leaf).hidden_in_tree_);
    CHECK(registry.get<ecs::UINode>(leaf).pointer_blocked_in_tree_);
    CHECK(registry.get<ecs::Transform>(leaf).position == position);
    CHECK(registry.get<ecs::UINode>(leaf).computed_size_ == size);
    parent.display = ecs::UIDisplay::Flex;
    parent.pointerEvents = ecs::UIPointerEvents::Auto;
    parent.opacity = .8f;
    ui.layoutUpdate(registry, -200, -200, 200, 200, false);
    CHECK_FALSE(registry.get<ecs::UINode>(leaf).hidden_in_tree_);
    CHECK_FALSE(registry.get<ecs::UINode>(leaf).pointer_blocked_in_tree_);
    CHECK(registry.get<ecs::UINode>(leaf).alpha_in_tree_ == doctest::Approx(.4f));
    registry.emplace<ecs::Canvas>(root);
    ui.layoutUpdate(registry, -100, -100, 100, 100, false);
    CHECK(ui.tree.nodes_.size() == 2);
    CHECK(registry.get<ecs::UINode>(leaf).alpha_in_tree_ == doctest::Approx(.4f));
}

TEST_CASE("a rebuilt canvas solves again and its reused ID has no screen membership before layout") {
    ecs::Registry registry;
    ecs::UISystem ui;
    const ecs::PickRay outside{{400, 400, 100}, {0, 0, -1}};
    const ecs::PickRay inside{{0, 0, 100}, {0, 0, -1}};
    const auto addCanvas = [&] {
        const auto root = registry.create();
        registry.emplace<ecs::Transform>(root);
        registry.emplace<ecs::UINode>(root).computed_size_ = {20, 20};
        registry.emplace<ecs::Canvas>(root);
        registry.emplace<ecs::Interactable>(root);
        return root;
    };
    const auto root = addCanvas();
    REQUIRE(ui.layoutUpdate(registry, -100, -100, 100, 100, true));
    REQUIRE(ui.isScreenDomain(registry, root.raw));
    ui.hitTestUpdate(registry, outside, inside, nullptr);
    REQUIRE(ui.getHitEntity() == root.id());
    registry.clear();
    REQUIRE(addCanvas().raw == root.raw);
    CHECK_FALSE(ui.isScreenDomain(registry, root.raw));
    CHECK(ui.pickAll(registry, 0, 0) == 0);
    ui.tree.rebuild(registry);
    CHECK(ui.pick(registry, 0, 0) == root.id());
    ui.hitTestUpdate(registry, outside, inside, nullptr);
    CHECK(ui.getHitEntity() == INVALID_ENTITY.id());
    CHECK(ui.getPrevHitEntity() == INVALID_ENTITY.id());
    CHECK(ui.layoutUpdate(registry, -100, -100, 100, 100, false));
    CHECK(ui.isScreenDomain(registry, root.raw));
}

TEST_CASE("UI order and layout survive another world's pass and stay alive for the frame that collected them") {
    ecs::Registry scene, preview;
    ecs::UISystem ui;
    const auto populate = [](ecs::Registry& registry, bool underCanvas) {
        const auto root = registry.create(), sprite = registry.create();
        registry.emplace<ecs::Transform>(root);
        registry.emplace<ecs::UINode>(root);
        registry.emplace<ecs::Canvas>(root);
        registry.emplace<ecs::Transform>(sprite);
        registry.emplace<ecs::Sprite>(sprite);
        if (underCanvas) REQUIRE(ecs::setParent(registry, sprite, root));
        return sprite;
    };
    const auto sprite = populate(scene, true), other = populate(preview, false);
    REQUIRE(sprite == other);
    REQUIRE(ui.layoutUpdate(scene, -20, -20, 20, 20, true));
    ui.updateRenderOrder(scene, 200);
    REQUIRE(ui.layoutUpdate(preview, -80, -80, 80, 80, true));
    ui.updateRenderOrder(preview, 300);
    REQUIRE(ui.isScreenDomain(scene, sprite.id()));
    CHECK_FALSE(ui.isScreenDomain(preview, other.id()));
    CHECK_FALSE(ui.layoutUpdate(scene, -20, -20, 20, 20, false));
    CHECK_FALSE(ui.layoutUpdate(preview, -80, -80, 80, 80, false));
    REQUIRE(ui.renderData(scene)->order.layers.at(sprite.id()) == 200);
    REQUIRE(ui.renderData(preview)->order.layers.empty());

    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.init(40, 40);
    frame.beginFrame();
    Weak<const ecs::UIRenderData> collected = ui.renderData(scene);
    frame.setUIRenderData(ui.renderData(scene));
    scene.clear();
    REQUIRE(populate(scene, false) == sprite);
    CHECK_FALSE(ui.renderData(scene));
    CHECK(frame.uiTreeHolds(sprite));
    CHECK_FALSE(collected.expired());
    frame.endFrame();
    CHECK(collected.expired());
    CHECK_FALSE(frame.uiTreeHolds(sprite));
    CHECK_FALSE(ui.layoutUpdate(preview, -80, -80, 80, 80, false));
    CHECK(ui.layoutUpdate(scene, -20, -20, 20, 20, false));
    frame.shutdown();
    resources.shutdown();
}

TEST_CASE("retained glyph batches, overlay invalidation and collection mode belong to the label's registry") {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.init(40, 40);
    ecs::Registry scene, preview;
    const auto label = scene.create(), other = preview.create();
    REQUIRE(label == other);
    // An older author can upload before the first collect supplies its registry.
    frame.retainedText().begin(label.id(), false, false, false, 3, 0, 0);
    frame.submitRetainedText(scene, false, nullptr);
    auto& first = frame.retainedText(scene);
    auto& second = frame.retainedText(preview);
    REQUIRE(first.size() == 1);
    REQUIRE(second.size() == 0);
    frame.setRetainedTextCollected(scene, true);
    CHECK(frame.retainedTextCollected(scene));
    CHECK_FALSE(frame.retainedTextCollected(preview));
    second.begin(other.id(), true, true, true, 8, 24, 12);
    const std::vector<f32> quad(RETAINED_TEXT_QUAD_FLOATS, 0);
    const u16 indices[] = {0, 1, 2, 2, 3, 0};
    REQUIRE(first.add(label.id(), quad.data(), 4, indices, 6, 11));
    REQUIRE(second.add(other.id(), quad.data(), 4, indices, 6, 22));
    CHECK(first.entries().at(label.id()).batches.front().pageId == 11);
    CHECK(second.entries().at(other.id()).batches.front().pageId == 22);
    const auto revision = second.revision();
    CHECK(second.takeChanged([](u32) {}));
    scene.destroy(label);
    CHECK(first.size() == 0);
    CHECK(second.revision() == revision);
    int changed = 0;
    CHECK(second.takeChanged([&](u32) { ++changed; }));
    CHECK(changed == 0);
    scene.clear();
    REQUIRE(scene.create() == label);
    CHECK(frame.retainedText(scene).size() == 0);
    CHECK(frame.retainedTextCollected(scene));
    CHECK(second.entries().at(other.id()).boxWidth == 24);
    frame.shutdown();
    resources.shutdown();
}

TEST_CASE("pointer events: Receive takes the pointer back under a None ancestor, in and out of the layout tree") {
    for (bool inTree : {true, false}) {
        ecs::Registry registry;
        ecs::UISystem ui;
        const auto node = [&](Entity parent, ecs::UIPointerEvents pe) {
            const Entity e = registry.create();
            registry.emplace<ecs::Transform>(e);
            registry.emplace<ecs::UINode>(e).pointerEvents = pe;
            if (parent != INVALID_ENTITY) {
                registry.emplace<ecs::Parent>(e).entity = parent;
                if (!registry.has<ecs::Children>(parent)) registry.emplace<ecs::Children>(parent);
                registry.get<ecs::Children>(parent).entities.push_back(e);
            }
            return e;
        };
        const Entity overlay = node(INVALID_ENTITY, ecs::UIPointerEvents::None);
        if (inTree) registry.emplace<ecs::Canvas>(overlay);
        const Entity label = node(overlay, ecs::UIPointerEvents::Auto);
        const Entity close = node(overlay, ecs::UIPointerEvents::Receive);
        const Entity icon = node(close, ecs::UIPointerEvents::Auto);
        const Entity quiet = node(close, ecs::UIPointerEvents::None);
        ui.layoutUpdate(registry, -100, -100, 100, 100, true);
        const auto blocked = [&](Entity e) { return registry.get<ecs::UINode>(e).pointer_blocked_in_tree_; };
        CAPTURE(inTree);
        CHECK(blocked(overlay));
        CHECK(blocked(label));
        CHECK_FALSE(blocked(close));
        CHECK_FALSE(blocked(icon));
        CHECK(blocked(quiet));
    }
}

TEST_CASE("detached UI state walks shared deep ancestry iteratively and recovers from reparenting") {
    ecs::Registry registry;
    ecs::UISystem ui;
    const Entity root = registry.create();
    auto& parent = registry.emplace<ecs::UINode>(root);
    parent.display = ecs::UIDisplay::None;
    parent.opacity = .5f;
    parent.pointerEvents = ecs::UIPointerEvents::None;
    Entity group = root;
    for (u32 i = 0; i < 50000; ++i) {
        const Entity next = registry.create();
        registry.emplace<ecs::Parent>(next).entity = group;
        group = next;
    }
    std::vector<Entity> leaves;
    for (u32 i = 0; i < 100; ++i) {
        const Entity leaf = registry.create();
        registry.emplace<ecs::Parent>(leaf).entity = group;
        registry.emplace<ecs::UINode>(leaf).opacity = .25f;
        leaves.push_back(leaf);
    }
    ui.layoutUpdate(registry, -100, -100, 100, 100, false);
    for (Entity leaf : leaves) {
        const auto& node = registry.get<ecs::UINode>(leaf);
        CHECK(node.hidden_in_tree_);
        CHECK(node.pointer_blocked_in_tree_);
        CHECK(node.alpha_in_tree_ == doctest::Approx(.125f));
    }
    const Entity visible = registry.create();
    registry.emplace<ecs::UINode>(visible).opacity = .8f;
    registry.get<ecs::Parent>(group).entity = visible;
    ui.layoutUpdate(registry, -100, -100, 100, 100, false);
    for (Entity leaf : leaves) {
        const auto& node = registry.get<ecs::UINode>(leaf);
        CHECK_FALSE(node.hidden_in_tree_);
        CHECK_FALSE(node.pointer_blocked_in_tree_);
        CHECK(node.alpha_in_tree_ == doctest::Approx(.2f));
    }
}

TEST_CASE("a Canvas inherits visibility and pointer policy from an ancestor outside its layout tree") {
    ecs::Registry registry;
    ecs::UISystem ui;
    ecs::TransformSystem transforms;
    const Entity parent = registry.create(), canvas = registry.create(), leaf = registry.create();
    registry.emplace<ecs::Transform>(parent).position = {13, 17, 0};
    registry.emplace<ecs::UINode>(parent).opacity = .5f;
    registry.get<ecs::UINode>(parent).pointerEvents = ecs::UIPointerEvents::None;
    ecs::setParent(registry, canvas, parent);
    registry.emplace<ecs::Transform>(canvas);
    registry.emplace<ecs::UINode>(canvas);
    registry.emplace<ecs::Canvas>(canvas);
    ecs::setParent(registry, leaf, canvas);
    registry.emplace<ecs::Transform>(leaf);
    auto& node = registry.emplace<ecs::UINode>(leaf);
    node.width = {40, 0};
    node.height = {30, 0};
    node.opacity = .5f;
    registry.emplace<ecs::Interactable>(leaf);
    ui.layoutUpdate(registry, -100, -100, 100, 100, true);
    transforms.ensureComposed(registry);
    REQUIRE(ui.tree.nodes_.size() == 2);
    CHECK(node.alpha_in_tree_ == doctest::Approx(.25f));
    auto& transform = registry.get<ecs::Transform>(leaf);
    transform.ensureDecomposed();
    const auto position = transform.worldPosition;
    const ecs::PickRay ray{{position.x, position.y, 100}, {0, 0, -1}};
    ui.hitTestUpdate(registry, ray, nullptr);
    CHECK(ui.hitResult.hit_entity == INVALID_ENTITY);
    registry.get<ecs::UINode>(parent).pointerEvents = ecs::UIPointerEvents::Auto;
    ui.layoutUpdate(registry, -100, -100, 100, 100, false);
    ui.hitTestUpdate(registry, ray, nullptr);
    CHECK(ui.hitResult.hit_entity == leaf);
    registry.get<ecs::UINode>(parent).display = ecs::UIDisplay::None;
    ui.layoutUpdate(registry, -100, -100, 100, 100, false);
    ui.hitTestUpdate(registry, ray, nullptr);
    CHECK(ui.hitResult.hit_entity == INVALID_ENTITY);
}

TEST_CASE("nine-slice: small boxes contain their borders and preserve source UVs") {
    for (const glm::vec2 size : {glm::vec2{40, 30}, {10, 6}, {10, 30}, {40, 6}, {0, 6}, {10, 0}}) {
        Harness h;
        NineSlicePlugin plugin;
        const glm::vec3 position{13, 17, 0};
        const glm::vec2 pivot{.25f, .75f};
        plugin.emitNineSlice(h.pool, h.list, h.clips, position, size, pivot,
                            {1, 0}, {100, 100}, {8, 12, 10, 6}, {0, 0}, {1, 1}, {1, 1, 1, 1}, quadKey(1));
        const u32 bytes = h.pool.vertexBytesUsed(LayoutId::Batch);
        if (size.x == 0 || size.y == 0) {
            CHECK(bytes == 0);
            CHECK(h.pool.indicesUsed(LayoutId::Batch) == 0);
            CHECK(h.list.commandCount() == 0);
            continue;
        }
        CHECK(h.list.commandCount() == 1);
        const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
        const u32 count = bytes / sizeof(BatchVertex);
        REQUIRE(count > 0);
        const glm::vec2 low = glm::vec2(position) - size * pivot;
        const glm::vec2 high = low + size;
        f32 area = 0;
        bool hasLeftUV = false, hasRightUV = false, hasBottomUV = false, hasTopUV = false;
        for (u32 i = 0; i < count; ++i) {
            CHECK(vertices[i].position.x >= low.x - .0001f);
            CHECK(vertices[i].position.x <= high.x + .0001f);
            CHECK(vertices[i].position.y >= low.y - .0001f);
            CHECK(vertices[i].position.y <= high.y + .0001f);
            hasLeftUV |= std::abs(vertices[i].texCoord.x - .08f) < .0001f;
            hasRightUV |= std::abs(vertices[i].texCoord.x - .88f) < .0001f;
            hasBottomUV |= std::abs(vertices[i].texCoord.y - .06f) < .0001f;
            hasTopUV |= std::abs(vertices[i].texCoord.y - .90f) < .0001f;
            if (i % 4 == 0) area += (vertices[i + 1].position.x - vertices[i].position.x)
                                  * (vertices[i + 3].position.y - vertices[i].position.y);
        }
        CHECK(area == doctest::Approx(size.x * size.y));
        CHECK(hasLeftUV);
        CHECK(hasRightUV);
        CHECK(hasBottomUV);
        CHECK(hasTopUV);
    }
}

TEST_CASE("nine-slice: signed transforms and UV flips preserve every cell") {
    NineSlicePlugin plugin;
    const glm::vec3 position{13, 17, 0};
    const glm::vec2 pivot{.25f, .75f}, uvOffset{.2f, .1f}, uvScale{.6f, .8f};
    for (const glm::vec2 size : {glm::vec2{40, 30}, {10, 6}}) {
        Harness reference;
        plugin.emitNineSlice(reference.pool, reference.list, reference.clips, position, size, pivot,
                            {1, 0}, {100, 100}, {8, 12, 10, 6}, uvOffset, uvScale, {1, 1, 1, 1}, quadKey(1));
        const u32 bytes = reference.pool.vertexBytesUsed(LayoutId::Batch);
        const auto* original = reinterpret_cast<const BatchVertex*>(reference.pool.vertexData(LayoutId::Batch));
        for (f32 signX : {1.0f, -1.0f}) for (f32 signY : {1.0f, -1.0f}) {
            for (f32 flipX : {1.0f, -1.0f}) for (f32 flipY : {1.0f, -1.0f}) {
                for (f32 angle : {0.0f, .4f}) {
                    Harness h;
                    const glm::vec2 offset = uvOffset + glm::vec2(flipX < 0 ? uvScale.x : 0, flipY < 0 ? uvScale.y : 0);
                    plugin.emitNineSlice(h.pool, h.list, h.clips, position, size * glm::vec2(signX, signY), pivot,
                                        {std::cos(angle), std::sin(angle)}, {100, 100}, {8, 12, 10, 6}, offset, uvScale * glm::vec2(flipX, flipY),
                                        {1, 1, 1, 1}, quadKey(1));
                    REQUIRE(h.pool.vertexBytesUsed(LayoutId::Batch) == bytes);
                    CHECK(h.pool.indicesUsed(LayoutId::Batch) == reference.pool.indicesUsed(LayoutId::Batch));
                    const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
                    for (u32 i = 0; i < bytes / sizeof(BatchVertex); ++i) {
                        glm::vec2 local = glm::vec2(original[i].position) - glm::vec2(position);
                        if (flipX < 0) local.x = size.x * (1 - 2 * pivot.x) - local.x;
                        if (flipY < 0) local.y = size.y * (1 - 2 * pivot.y) - local.y;
                        local *= glm::vec2(signX, signY);
                        const glm::vec2 expected{position.x + local.x * std::cos(angle) - local.y * std::sin(angle),
                                                 position.y + local.x * std::sin(angle) + local.y * std::cos(angle)};
                        bool found = false;
                        for (u32 j = 0; j < bytes / sizeof(BatchVertex); ++j) {
                            found |= glm::length(glm::vec2(vertices[j].position) - expected) < .0001f
                                  && glm::length(vertices[j].texCoord - original[i].texCoord) < .0001f;
                        }
                        CHECK(found);
                    }
                }
            }
        }
    }
}

TEST_CASE("UI visuals: invisible and collapsed boxes skip geometry and recover") {
    enum class Hidden { OwnAlpha, InheritedAlpha, Width, Height, ScaleX, ScaleY };
    for (auto mode : {ecs::UIVisualType::SolidColor, ecs::UIVisualType::Image,
                      ecs::UIVisualType::NineSlice, ecs::UIVisualType::Tiled,
                      ecs::UIVisualType::Filled}) {
        for (auto hidden : {Hidden::OwnAlpha, Hidden::InheritedAlpha, Hidden::Width,
                            Hidden::Height, Hidden::ScaleX, Hidden::ScaleY}) {
            Harness h;
            RenderContext context(h.device);
            resource::ResourceManager resources;
            ecs::Registry registry;
            const auto entity = registry.create();
            registry.emplace<ecs::Transform>(entity);
            auto& node = registry.emplace<ecs::UINode>(entity);
            node.computed_size_ = {20, 20};
            auto& visual = registry.emplace<ecs::UIVisual>(entity);
            visual.visualType = mode;
            visual.sliceBorder = {2, 2, 2, 2};
            visual.fillMethod = ecs::UIFillMethod::Radial360;
            visual.fillAmount = .5f;
            auto& scale = registry.get<ecs::Transform>(entity).worldScale;
            switch (hidden) {
                case Hidden::OwnAlpha: visual.color.a = 0; break;
                case Hidden::InheritedAlpha: node.alpha_in_tree_ = 0; break;
                case Hidden::Width: node.computed_size_.x = 0; break;
                case Hidden::Height: node.computed_size_.y = 0; break;
                case Hidden::ScaleX: scale.x = 0; break;
                case Hidden::ScaleY: scale.y = 0; break;
            }
            RenderFrameContext frameContext{context, resources};
            frameContext.purpose = RenderPurpose::ScreenOverlay;
            std::unordered_set<u32> screen{entity.id()};
            Frustum frustum;
            RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
            collect.screen_ui = &screen;
            UIElementPlugin plugin;
            plugin.init(frameContext);
            plugin.collect(collect);
            CHECK(h.list.commandCount() == 0);
            CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == 0);
            CHECK(h.pool.indicesUsed(LayoutId::Batch) == 0);
            node.alpha_in_tree_ = .5f;
            visual.color.a = 1;
            node.computed_size_ = {20, 20};
            scale = {1, 1, 1};
            plugin.collect(collect);
            CHECK(h.list.commandCount() > 0);
            CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) > 0);
            CHECK(h.pool.indicesUsed(LayoutId::Batch) > 0);
        }
    }
}

TEST_CASE("UI visuals: transparent stencil masks and custom materials retain geometry") {
    for (int kind : {0, 1, 2}) {
        Harness h;
        RenderContext context(h.device);
        resource::ResourceManager resources;
        ecs::Registry registry;
        const auto entity = registry.create();
        registry.emplace<ecs::Transform>(entity);
        auto& node = registry.emplace<ecs::UINode>(entity);
        node.computed_size_ = {20, 20};
        node.alpha_in_tree_ = 0;
        auto& visual = registry.emplace<ecs::UIVisual>(entity);
        visual.visualType = ecs::UIVisualType::SolidColor;
        if (kind == 0) visual.material = 42;
        if (kind == 1) registry.emplace<ecs::UIMask>(entity).mode = ecs::MaskMode::Stencil;
        if (kind == 2) h.clips.setStencilMask(entity.id(), 1);
        RenderFrameContext frameContext{context, resources};
        frameContext.purpose = RenderPurpose::ScreenOverlay;
        std::unordered_set<u32> screen{entity.id()};
        Frustum frustum;
        RenderCollectContext collect{registry, frustum, h.clips, h.pool, h.list, frameContext, {}};
        collect.screen_ui = &screen;
        UIElementPlugin plugin;
        plugin.init(frameContext);
        plugin.collect(collect);
        CHECK(h.list.commandCount() == 1);
        CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == 4 * sizeof(BatchVertex));
        CHECK(h.pool.indicesUsed(LayoutId::Batch) == 6);
    }
}

TEST_CASE("camera passes: empty text and skeletal clips recover on the next camera") {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    RenderFrame frame(device, context, resources);
    frame.init(64, 64);
    const glm::mat4 transform(1.0f);
    const f32 text[36] = {};
    const f32 skeletal[32] = {};
    const u16 indices[] = {0, 1, 2, 2, 3, 0};
    for (const auto& size : {std::pair{0, 10}, std::pair{10, 0}, std::pair{-1, 10}, std::pair{10, -1}}) {
        frame.beginFrame();
        frame.begin(transform);
        frame.setEntityClipRect(1, 0, 0, size.first, size.second);
        frame.setEntityClipRect(2, 0, 0, size.first, size.second);
        frame.collectAll(registry);
        const int uploads = device.updateBufferCalls;
        frame.submitTextBatch(text, 4, indices, 6, 1, &transform[0][0], Entity(1), 0, 0, TextGlyphMode::Color);
        frame.submitSkeletalBatch(skeletal, 4, indices, 6, 1, 0, &transform[0][0], Entity(2), 0, 0, 0, false);
        frame.flush();
        CHECK(device.updateBufferCalls == uploads);
        CHECK(frame.stats().draw_calls == 0);
        frame.end();

        frame.begin(transform);
        frame.clearAllClipRects();
        frame.collectAll(registry);
        frame.submitTextBatch(text, 4, indices, 6, 1, &transform[0][0], Entity(1), 0, 0, TextGlyphMode::Color);
        frame.submitSkeletalBatch(skeletal, 4, indices, 6, 1, 0, &transform[0][0], Entity(2), 0, 0, 0, false);
        frame.flush();
        CHECK(frame.stats().text == 1);
        CHECK(frame.stats().skeletal == 1);
        CHECK(frame.stats().triangles == 4);
        frame.end();
        frame.endFrame();
    }
}

TEST_CASE("camera mask: excluded bulk geometry does not enter transient streams") {
    for (LayoutId layout : {LayoutId::Batch, LayoutId::Shape}) {
        Harness h;
        h.list.setCullingMask(1u << 6);
        auto hidden = quadKey(1, 4);
        hidden.layoutId = layout;
        BatchVertex quad[4] = {};
        TestShapeVertex shape[4] = {};
        const void* verts = layout == LayoutId::Batch ? static_cast<const void*>(quad)
                                                     : static_cast<const void*>(shape);
        for (u32 i = 0; i < 10000; ++i) {
            appendIndexedDraw(h.pool, h.list, h.clips, verts, 4, BATCH_QUAD_INDICES, 6, hidden);
        }
        CHECK(h.list.commandCount() == 0);
        CHECK(h.pool.vertexBytesUsed(layout) == 0);
        CHECK(h.pool.indicesUsed(layout) == 0);

        h.list.setSortingGroup(31, {6, 0, false, 0});
        hidden.entity = Entity(31);
        appendIndexedDraw(h.pool, h.list, h.clips, verts, 4, BATCH_QUAD_INDICES, 6, hidden);
        CHECK(h.list.commandCount() == 1);
        CHECK(h.pool.vertexBytesUsed(layout) == 4 * h.pool.vertexStride(layout));
        CHECK(h.pool.indicesUsed(layout) == 6);
    }
}

TEST_CASE("camera mask: resident geometry skips excluded indices with both source widths") {
    Harness h;
    h.list.setCullingMask(1u << 6);
    BatchVertex quad[4] = {};
    const u32 offset = h.pool.appendVertices(LayoutId::Batch, quad, sizeof(quad));
    const u16 indices16[] = {0, 1, 2, 2, 3, 0};
    auto hidden = quadKey(1, 4);
    pushBatchCommand(h.pool, h.list, h.clips, offset, 4, BATCH_QUAD_INDICES, 6, hidden);
    pushBatchCommand(h.pool, h.list, h.clips, offset, 4, indices16, 6, hidden);
    CHECK(h.pool.indicesUsed(LayoutId::Batch) == 0);
    CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == sizeof(quad));
    CHECK(h.list.commandCount() == 0);
    hidden.cullBit = 1u << 6;
    pushBatchCommand(h.pool, h.list, h.clips, offset, 4, indices16, 6, hidden);
    CHECK(h.pool.indicesUsed(LayoutId::Batch) == 6);
    CHECK(h.list.commandCount() == 1);
    auto excludedGroup = quadKey(1, 6);
    excludedGroup.entity = Entity(32);
    h.list.setSortingGroup(32, {4, 0, false, 0});
    appendQuad(h.pool, h.list, h.clips, quad, excludedGroup);
    auto excludedBit = quadKey(1, 6);
    excludedBit.cullBit = 1u << 4;
    appendQuad(h.pool, h.list, h.clips, quad, excludedBit);
    CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == sizeof(quad));
    CHECK(h.pool.indicesUsed(LayoutId::Batch) == 6);
    CHECK(h.list.commandCount() == 1);
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(1, -1));
    CHECK(h.pool.indicesUsed(LayoutId::Batch) == 12);
    CHECK(h.list.commandCount() == 2);
}

TEST_CASE("finalize: full texture slots reject index copies but allow existing textures") {
    {
        for (bool reuse : {false, true}) {
            Harness h;
            const u32 budget = MAX_CMD_TEXTURE_SLOTS;
            BatchVertex quad[4] = {};
            appendQuad(h.pool, h.list, h.clips, quad, quadKey(reuse ? 1 : 99, 2));
            for (u32 texture = 1; texture <= budget; ++texture) {
                appendQuad(h.pool, h.list, h.clips, quad, quadKey(texture, 1));
            }
            const u32 emitted = h.pool.indicesUsed(LayoutId::Batch);
            h.list.finalize(h.pool);
            CHECK(h.list.mergedDrawCallCount() == (reuse ? 1 : 2));
            CHECK(h.pool.indicesUsed(LayoutId::Batch) == emitted + (reuse ? 6 : 0));
            CHECK(h.list.command(0).texture_count == budget);
            CHECK(h.list.command(0).index_count == (budget + (reuse ? 1 : 0)) * 6);
            if (!reuse) {
                CHECK(h.list.command(1).index_offset == 0);
                CHECK(h.list.command(1).break_reason == BatchBreak::TextureSlots);
            }
        }
    }
}

TEST_CASE("index range copies survive staging growth and reject unwritten sources") {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    pool.init(64, 2);
    const u32 values[] = {9,8,7,6,5,4};
    pool.appendIndices(LayoutId::Batch, values, 6);
    u32 at = 99;
    REQUIRE(pool.copyIndexRange(LayoutId::Batch, 0, 6, at));
    CHECK(at == 6);
    for (u32 i = 0; i < 6; i++) CHECK(pool.indexData(LayoutId::Batch)[at + i] == values[i]);
    CHECK_FALSE(pool.copyIndexRange(LayoutId::Batch, 12, 1, at));
    CHECK_FALSE(pool.copyIndexRange(LayoutId::Batch, 0, 13, at));
    CHECK(pool.indicesUsed(LayoutId::Batch) == 12);
    pool.shutdown();
}

TEST_CASE("finalize: mixed Sprite and Text runs preserve source type counts") {
    Harness h;
    BatchVertex quad[4] = {};
    auto sprite = quadKey(10, 2), text = quadKey(11, 1);
    text.type = RenderType::Text;
    appendQuad(h.pool, h.list, h.clips, quad, sprite);
    appendQuad(h.pool, h.list, h.clips, quad, text);
    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 1);
    CHECK(h.list.sourceEntityCount(RenderType::Sprite) == 1);
    CHECK(h.list.sourceEntityCount(RenderType::Text) == 1);
    h.list.clear();
    CHECK(h.list.sourceEntityCount(RenderType::Sprite) == 0);
    CHECK(h.list.sourceEntityCount(RenderType::Text) == 0);
}

TEST_CASE("finalize: external Batch buffers retain their separate index ranges") {
    Harness h;
    BatchVertex quad[4] = {};
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(10, 2));
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(10, 1));
    auto a = h.list.command(0), b = h.list.command(1);
    a.vertex_buffer = b.vertex_buffer = static_cast<BufferHandle>(123);
    h.list.clear(); h.list.push(a); h.list.push(b);
    h.list.finalize(h.pool);
    CHECK(h.list.mergedDrawCallCount() == 2);
    CHECK(h.pool.indicesUsed(LayoutId::Batch) == 12);
}

TEST_CASE("merge identity: depth bias and geometry bindings must agree") {
    DrawCommand a{}, b{};
    a.shader_id = b.shader_id = 7;
    a.index_count = b.index_count = 6;
    b.index_offset = 6;
    CHECK(a.canMergeWith(b));
    SUBCASE("depth bias") {
        b.depth_bias = 1;
        CHECK_FALSE(a.canMergeWith(b));
    }
    SUBCASE("vertex buffer") {
        a.vertex_buffer = static_cast<BufferHandle>(11);
        b.vertex_buffer = static_cast<BufferHandle>(12);
        CHECK_FALSE(a.canMergeWith(b));
    }
    SUBCASE("index buffer") {
        a.index_buffer = static_cast<BufferHandle>(11);
        b.index_buffer = static_cast<BufferHandle>(12);
        CHECK_FALSE(a.canMergeWith(b));
    }
    SUBCASE("vertex layout") {
        a.vertex_layout = static_cast<VertexLayoutHandle>(11);
        b.vertex_layout = static_cast<VertexLayoutHandle>(12);
        CHECK_FALSE(a.canMergeWith(b));
    }
}

TEST_CASE("finalize: different streams never coalesce; instanced draws stay one per emitter") {
    Harness h;
    BatchVertex quad[4] = {};
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(42));

    TestShapeVertex sverts[4] = {};
    BatchDrawKey shapeKey = quadKey(0);
    shapeKey.layoutId = LayoutId::Shape;
    appendIndexedDraw(h.pool, h.list, h.clips, sverts, 4, BATCH_QUAD_INDICES, 6, shapeKey);

    BatchDrawKey inst = quadKey(42);
    inst.layoutId = LayoutId::ParticleInstance;
    inst.instanceCount = 2;
    pushBatchDraw(h.list, h.clips, 0, 0, 0, 6, inst);
    pushBatchDraw(h.list, h.clips, 80, 0, 0, 6, inst);

    h.list.finalize(h.pool);
    // Batch quad + shape + two instanced draws: nothing merges across these.
    CHECK(h.list.mergedDrawCallCount() == 4);
}

/**
 * A resident-mesh draw as MeshPlugin submits one: the mesh's own buffers, one
 * per-object record in the frame's stream, opaque so its order does not matter.
 * `z` goes into the record so a test can see WHICH instances a merged draw holds.
 */
BatchDrawKey meshKey(u32 meshBuffer, u32 textureId = 0) {
    BatchDrawKey key{};
    key.stage = RenderStage::Opaque;
    key.shaderId = 11;
    key.blend = BlendMode::None;
    key.depthTest = true;
    key.depthWrite = true;
    key.textureId = textureId;
    key.type = RenderType::Mesh;
    key.layoutId = LayoutId::MeshInstance;
    key.instanceCount = 1;
    key.instanceStride = 68;
    key.vertexBuffer = BufferHandle{meshBuffer};
    key.indexBuffer = BufferHandle{meshBuffer + 100};
    // ONE layout for every mesh with these channels, which is what the resource
    // layer hands out: two meshes differ by their buffers, not by their shape.
    // A fixture giving each its own would let a missing buffer check pass.
    key.vertexLayout = VertexLayoutHandle{200};
    return key;
}

/** Submits one instance of `key`'s mesh, tagging its record with `mark`. */
u32 pushMeshInstance(Harness& h, const BatchDrawKey& key, f32 mark, f32 depth = 0.0f) {
    const u32 at = h.pool.allocVertices(LayoutId::MeshInstance, key.instanceStride);
    auto* rec = reinterpret_cast<f32*>(h.pool.vertexData(LayoutId::MeshInstance) + at);
    *rec = mark;
    BatchDrawKey k = key;
    k.depth = depth;
    pushBatchDraw(h.list, h.clips, at, 0, 0, 36, k);
    return at;
}

/** The mark each instance of a merged draw carries, read back from the stream. */
std::vector<f32> instanceMarks(Harness& h, const DrawCommand& cmd) {
    std::vector<f32> out;
    const u8* base = h.pool.vertexData(LayoutId::MeshInstance) + cmd.vertex_byte_offset;
    for (u32 i = 0; i < cmd.instance_count; ++i) {
        out.push_back(*reinterpret_cast<const f32*>(base + i * cmd.instance_stride));
    }
    return out;
}

TEST_CASE("finalize: the same mesh drawn three times is one instanced draw") {
    Harness h;
    BatchDrawKey key = meshKey(5);
    // Written 1,2,3, drawn nearest first (z=1000,10,1): marks 2,3,1. The adjacent pair 2,3
    // can stay in place, and record 1 must move. A mesh's run keeps only the top of the
    // depth's exponent, so these sit in three different steps of it (below 2, to 512, above).
    pushMeshInstance(h, key, 1.0f, 1.0f);
    pushMeshInstance(h, key, 2.0f, 1000.0f);
    pushMeshInstance(h, key, 3.0f, 10.0f);

    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 1);
    const DrawCommand& cmd = h.list.command(0);
    CHECK(cmd.instance_count == 3);
    CHECK(cmd.index_count == 36);  // one mesh's indices, not three meshes' worth
    CHECK(cmd.entity_count == 3);
    // Every instance is present, in the order the draw will read them.
    CHECK(instanceMarks(h, cmd) == std::vector<f32>{2.0f, 3.0f, 1.0f});
    CHECK(cmd.vertex_byte_offset == key.instanceStride);
}

/** Submits `count` instances of `key`'s mesh as ONE draw (a set of placements), the n-th record marked `mark + n`. */
void pushMeshInstances(Harness& h, BatchDrawKey key, u32 count, f32 mark, f32 depth) {
    const u32 at = h.pool.allocVertices(LayoutId::MeshInstance, key.instanceStride * count);
    for (u32 n = 0; n < count; ++n) {
        *reinterpret_cast<f32*>(h.pool.vertexData(LayoutId::MeshInstance) + at + n * key.instanceStride) = mark + static_cast<f32>(n);
    }
    key.instanceCount = count;
    key.depth = depth;
    pushBatchDraw(h.list, h.clips, at, 0, 0, 36, key);
}

/** Submits a draw of `key`'s mesh whose instances, at most `capacity`, a compute kernel is to choose. Returns its slot. */
u32 pushGpuInstances(Harness& h, BatchDrawKey key, u32 capacity) {
    const u32 slot = h.list.addGpuInstances();
    key.instanceCount = capacity;
    key.instanceStride = MESH_INSTANCE_STRIDE;
    key.gpuSlot = slot + 1;
    pushBatchDraw(h.list, h.clips, 0, 0, 0, 36, key);
    return slot;
}

TEST_CASE("finalize: draws a kernel fills merge into one, in slots that name each other, and never with the CPU's") {
    Harness h;
    h.device.computeSupported = true;
    BatchDrawKey key = meshKey(5);
    key.instanceStride = MESH_INSTANCE_STRIDE;
    const u32 a = pushGpuInstances(h, key, 300);
    const u32 other = pushGpuInstances(h, meshKey(6), 40);
    const u32 b = pushGpuInstances(h, key, 20);
    pushMeshInstance(h, key, 7.0f);
    const u32 c = pushGpuInstances(h, key, 1);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 3);
    const auto draws = h.list.gpuDraws();
    REQUIRE(draws.size() == 2);
    std::vector<std::vector<u32>> joined;
    u32 end = 0;
    for (const DrawList::GpuDraw& draw : draws) {
        auto& slots = joined.emplace_back();
        for (u32 s = draw.firstSlot; s != DrawList::kNoGpuSlot; s = h.list.nextGpuSlot(s)) slots.push_back(s);
        const DrawCommand& cmd = h.list.command(draw.command);
        // One region, each draw's part after the last one's, and past everything the CPU staged.
        CHECK(cmd.vertex_byte_offset >= h.pool.vertexBytesUsed(LayoutId::MeshInstance));
        if (end) CHECK(cmd.vertex_byte_offset == end);
        end = cmd.vertex_byte_offset + cmd.instance_count * MESH_INSTANCE_STRIDE;
        CHECK(cmd.instance_count == (slots.size() == 3 ? 321u : 40u));
    }
    std::ranges::sort(joined, {}, &std::vector<u32>::size);
    CHECK(joined[0] == std::vector<u32>{other});
    CHECK(joined[1] == std::vector<u32>{a, b, c});

    MaterialStore materials;
    h.pool.upload(true);
    // No kernel ran: what it would have chosen is unknown, so nothing of it is drawn.
    h.list.execute(h.device, h.pool, materials, 0, nullptr, {});
    CHECK(h.device.indirectDraws.empty());
    CHECK(h.device.drawElementsInstancedCalls == 1);
    h.list.setGpuArguments(BufferHandle{77});
    h.list.execute(h.device, h.pool, materials, 0, nullptr, {});
    CHECK(h.device.indirectDraws == std::vector<u32>{0, GPU_DRAW_ARGUMENT_BYTES});
}

TEST_CASE("settle: lists that share a pool share one region for what a kernel fills, past everything each of them stages") {
    MockGfxDevice device;
    device.computeSupported = true;
    TransientBufferPool pool(device);
    pool.init(64 * 1024, 1024);
    ClipState clips;
    std::vector<DrawList> lists(3);
    const auto gpuDraw = [&](DrawList& list, u32 capacity) {
        BatchDrawKey key = meshKey(5);
        key.instanceStride = MESH_INSTANCE_STRIDE;
        key.instanceCount = capacity;
        key.gpuSlot = list.addGpuInstances() + 1;
        pushBatchDraw(list, clips, 0, 0, 0, 36, key);
    };
    const auto cpuDraw = [&](DrawList& list, u32 count) {
        BatchDrawKey key = meshKey(6);
        key.instanceStride = MESH_INSTANCE_STRIDE;
        key.instanceCount = count;
        pushBatchDraw(list, clips, pool.allocVertices(LayoutId::MeshInstance, count * MESH_INSTANCE_STRIDE), 0, 0, 36, key);
    };
    pool.beginFrame();
    gpuDraw(lists[0], 300);
    cpuDraw(lists[0], 3);
    lists[0].merge(pool);
    cpuDraw(lists[1], 200);  // staged after the first list was merged, and no draw of a kernel's
    lists[1].merge(pool);
    gpuDraw(lists[2], 40);
    lists[2].merge(pool);
    DrawList::settle(lists, pool);

    const u32 staged = pool.vertexBytesUsed(LayoutId::MeshInstance);
    CHECK(staged <= 210 * MESH_INSTANCE_STRIDE);
    CHECK(lists[1].gpuDraws().empty());
    REQUIRE(lists[0].gpuDraws().size() == 1);
    REQUIRE(lists[2].gpuDraws().size() == 1);
    const DrawCommand& first = lists[0].command(lists[0].gpuDraws()[0].command);
    const DrawCommand& last = lists[2].command(lists[2].gpuDraws()[0].command);
    CHECK(first.vertex_byte_offset >= staged);
    CHECK(last.vertex_byte_offset == first.vertex_byte_offset + 300 * MESH_INSTANCE_STRIDE);

    // One buffer of arguments for all of them: a list's draws come after the lists' before it.
    MaterialStore materials;
    pool.upload();
    for (DrawList& list : lists) {
        list.setGpuArguments(BufferHandle{77});
        list.execute(device, pool, materials, 0, nullptr, {});
    }
    CHECK(device.indirectDraws == std::vector<u32>{0, GPU_DRAW_ARGUMENT_BYTES});
    pool.shutdown();
}

/** A field of @p count instances, and what a view of it schedules. */
struct ScheduleFixture {
    MockGfxDevice device;
    ResidentRecords table{device};
    std::unique_ptr<PlacementCull> sets;
    std::unique_ptr<PlacementSchedule> schedule;
    std::vector<u8> records;
    int boundsAsked = 0;

    explicit ScheduleFixture(u32 count) : records(static_cast<usize>(count) * MESH_INSTANCE_STRIDE) {
        device.computeSupported = true;
        sets = std::make_unique<PlacementCull>(device, table);
        schedule = std::make_unique<PlacementSchedule>(*sets);
    }
    static Frustum box(f32 half) {
        Frustum f;
        f.extractFromMatrix(glm::ortho(-half, half, -half, half, -half, half));
        return f;
    }
    PlacementCullSet set(u64 key, u64 version, u32 slot) const {
        PlacementCullSet s;
        s.key = key;
        s.version = version;
        s.count = static_cast<u32>(records.size() / MESH_INSTANCE_STRIDE);
        s.records = records.data();
        s.lod1Distance = s.lod2Distance = std::numeric_limits<f32>::infinity();
        s.slots[0] = slot;
        return s;
    }
    bool add(const PlacementCullSet& s) {
        return schedule->schedule(s, [&](std::span<PlacementBounds>) { ++boundsAsked; });
    }
};

TEST_CASE("settle: lists that draw kept records beside a kernel's keep both, and copies of the kept ones stay clear of the kernel's") {
    MockGfxDevice device;
    device.computeSupported = true;
    ResidentRecords kept(device);
    TransientBufferPool pool(device);
    pool.init(64 * 1024, 1024);
    pool.setResident(&kept);
    ClipState clips;
    // More than the rows a region leaves to spare.
    constexpr u32 KEPT = 600;
    const std::vector<u8> bytes(KEPT * MESH_INSTANCE_STRIDE, u8{7});
    std::vector<ResidentRecords::Lease> filling;
    // Once with room for the entries, and once with the table full, where what is kept is drawn from copies in the pool.
    for (const bool full : {false, true}) {
        CAPTURE(full);
        kept.beginFrame();
        pool.beginFrame();
        const ResidentRecords::Lease span = kept.take(bytes.data(), static_cast<u32>(bytes.size()));
        REQUIRE(span);
        if (full) {
            const std::vector<u8> block(4096 * MESH_INSTANCE_STRIDE, u8{1});
            for (usize size = block.size(); size >= ResidentRecords::GRAIN * MESH_INSTANCE_STRIDE; size /= 2) {
                while (ResidentRecords::Lease taken = kept.take(block.data(), static_cast<u32>(size))) filling.push_back(std::move(taken));
            }
        }
        std::vector<DrawList> lists(2);
        for (DrawList& list : lists) {
            BatchDrawKey resting = meshKey(5);
            resting.instanceStride = MESH_INSTANCE_STRIDE;
            resting.instanceCount = KEPT;
            resting.resident = 9;
            pushBatchDraw(list, clips, span->first * MESH_INSTANCE_STRIDE, 0, 0, 36, resting);
            BatchDrawKey chosen = meshKey(6);
            chosen.instanceStride = MESH_INSTANCE_STRIDE;
            chosen.instanceCount = 300;
            chosen.gpuSlot = list.addGpuInstances() + 1;
            pushBatchDraw(list, clips, 0, 0, 0, 36, chosen);
            list.merge(pool);
        }
        DrawList::settle(lists, pool);
        const u32 staged = pool.vertexBytesUsed(LayoutId::MeshInstance);
        CHECK((staged > 2 * KEPT * MESH_INSTANCE_STRIDE) == full);
        for (const DrawList& list : lists) {
            REQUIRE(list.mergedDrawCallCount() == 2);
            REQUIRE(list.gpuDraws().size() == 1);
            const u32 gpu = list.gpuDraws()[0].command;
            CHECK(list.command(gpu).vertex_byte_offset >= staged);
            CHECK((list.command(1 - gpu).resident != 0) == !full);
            CHECK(list.command(1 - gpu).instance_count == KEPT);
        }
    }
    filling.clear();
    pool.shutdown();
}

TEST_CASE("a placement schedule chooses only where its asker had enough to choose among, and sends a set's records once for every view") {
    ScheduleFixture f(100);
    REQUIRE(f.sets->available());
    f.schedule->open(1, 250);
    f.schedule->addView({.frustum = ScheduleFixture::box(1.0f)});
    CHECK_FALSE(f.schedule->takes(100));
    f.schedule->addView({.frustum = ScheduleFixture::box(2.0f)});
    CHECK_FALSE(f.schedule->takes(200));
    f.schedule->close();
    CHECK(f.schedule->wouldChoose(1, 300));
    CHECK_FALSE(f.schedule->wouldChoose(1, 301));
    CHECK_FALSE(f.schedule->wouldChoose(1, 0));
    CHECK_FALSE(f.schedule->wouldChoose(2, 300));  // another camera's count is its own

    f.schedule->open(1, 250);
    for (u32 view = 0; view < 4; ++view) {
        f.schedule->addView({.frustum = ScheduleFixture::box(1.0f + static_cast<f32>(view))});
        CHECK(f.schedule->takes(100));
        CHECK(f.add(f.set(7, 1, 0)));
    }
    CHECK(f.boundsAsked == 1);
    CHECK(f.schedule->sets() == 4);
    CHECK(f.schedule->instances() == 400);
    CHECK(f.add(f.set(7, 2, 1)));  // its records changed
    CHECK(f.boundsAsked == 2);
    CHECK(f.schedule->reserve(MESH_INSTANCE_MAX_RECORDS - 1));
    CHECK_FALSE(f.schedule->reserve(2));
    CHECK(f.schedule->reserve(1));
}

TEST_CASE("records of the resident table are chosen among where they lie: only their bounds are sent, once for every span") {
    ScheduleFixture f(100);
    const auto take = [&](u32 records) {
        const std::vector<u8> bytes(static_cast<usize>(records) * MESH_INSTANCE_STRIDE, 3);
        const ResidentRecords::Lease lease = f.table.take(bytes.data(), static_cast<u32>(bytes.size()));
        REQUIRE(lease);
        return lease;
    };
    const auto tabled = [&](const ResidentRecords::Lease& span, u32 count) {
        PlacementCullSet s = f.set(span->serial, span->serial, 0);
        s.records = nullptr;
        s.resident = span->first;
        s.count = count;
        return s;
    };
    const auto frame = [&](std::initializer_list<PlacementCullSet> sets, u32 views = 1) {
        f.boundsAsked = 0;
        f.schedule->open(1, 0);
        for (u32 v = 0; v < views; ++v) {
            f.schedule->addView({.frustum = ScheduleFixture::box(1.0f)});
            for (const PlacementCullSet& s : sets) CHECK(f.add(s));
        }
        f.schedule->close();
        return f.boundsAsked;
    };
    REQUIRE(f.sets->available());
    ResidentRecords::Lease a = take(100), b = take(40);
    CHECK(frame({tabled(a, 100), tabled(b, 40)}, 4) == 2);
    CHECK(frame({tabled(a, 100), tabled(b, 40)}) == 0);
    CHECK(f.sets->bytesUsed() == static_cast<u64>(f.table.capacity()) * sizeof(PlacementBounds));

    // A larger table leaves its spans where they were, and what their bounds are is known still.
    const u32 before = f.table.capacity();
    const ResidentRecords::Lease c = take(before);
    REQUIRE(f.table.capacity() > before);
    CHECK(frame({tabled(a, 100), tabled(b, 40), tabled(c, 500)}) == 1);
    CHECK(f.sets->bytesUsed() == static_cast<u64>(f.table.capacity()) * sizeof(PlacementBounds));

    // The place of a span let go, taken by another.
    const u32 place = a->first;
    a.reset();
    f.table.beginFrame();
    const ResidentRecords::Lease d = take(100);
    REQUIRE(d->first == place);
    CHECK(frame({tabled(d, 100), tabled(b, 40)}) == 1);

    // Nobody chose among them for long enough: the buffer goes, and what comes back is asked again.
    for (u64 n = 1; n <= 1000; ++n) f.sets->beginFrame(n);
    CHECK(f.sets->bytesUsed() == 0);
    CHECK(frame({tabled(d, 100), tabled(b, 40)}) <= 2);
    CHECK(f.sets->bytesUsed() == static_cast<u64>(f.table.capacity()) * sizeof(PlacementBounds));
}

TEST_CASE("what blocks a scheduled view is part of what it holds, wherever its cells came to lie") {
    ScheduleFixture f(100);
    const glm::mat4 through = glm::perspective(1.0f, 1.0f, 0.1f, 100.0f);
    const auto content = [&](std::optional<f32> boxAt, bool blockedBefore = false) {
        OcclusionView first, second;
        first.begin(through);
        second.begin(through);
        if (blockedBefore) CHECK(first.addBox({0.0f, 0.0f, -9.0f}, glm::quat(1.0f, 0.0f, 0.0f, 0.0f), glm::vec3(2.0f)));
        if (boxAt) CHECK(second.addBox({*boxAt, 0.0f, -5.0f}, glm::quat(1.0f, 0.0f, 0.0f, 0.0f), glm::vec3(1.0f)));
        first.finish();
        second.finish();
        f.schedule->open(1, 0);
        f.schedule->addView({.frustum = ScheduleFixture::box(1.0f), .occlusion = &first});
        f.schedule->addView({.frustum = ScheduleFixture::box(1.0f), .occlusion = &second});
        f.add(f.set(7, 1, 0));
        f.schedule->close();
        return f.schedule->contentOf(1);
    };
    const u64 open = content({}), blocked = content(0.0f);
    CHECK(blocked != open);
    CHECK(content(1.0f) != blocked);
    CHECK(content(0.0f, true) == blocked);
    CHECK(content({}, true) == open);
}

TEST_CASE("what a scheduled view holds is one number: all it is chosen by, and not an eye nothing is measured from") {
    ScheduleFixture f(100);
    struct Ask { f32 half = 1.0f; glm::vec3 eye{0.0f}; f32 reach = 0.0f; bool receivers = false; f32 floor = 0.0f; f32 blur = 0.0f; u64 version = 1; u32 slot = 0; f32 shadowDistance = 0.0f; };
    const Frustum seen = ScheduleFixture::box(9.0f);
    // The second of two views, so nothing the first one holds may show in it.
    const auto content = [&](const Ask& ask, f32 firstHalf = 1.0f) {
        f.schedule->open(1, 0);
        f.schedule->addView({.frustum = ScheduleFixture::box(firstHalf)});
        f.add(f.set(3, 1, 0));
        f.schedule->addView({.frustum = ScheduleFixture::box(ask.half), .eye = ask.eye, .receivers = ask.receivers ? &seen : nullptr,
                             .floor = ask.floor, .reachCap = ask.reach, .blur = ask.blur});
        PlacementCullSet s = f.set(7, ask.version, ask.slot);
        s.shadowDistance = ask.shadowDistance;
        f.add(s);
        f.schedule->close();
        return f.schedule->contentOf(1);
    };
    const u64 still = content({});
    CHECK(content({}) == still);
    CHECK(content({}, 5.0f) == still);
    CHECK(content({.eye = {4.0f, 0.0f, 0.0f}}) == still);
    CHECK(content({.half = 2.0f}) != still);
    CHECK(content({.version = 2}) != still);
    CHECK(content({.slot = 1}) != still);
    const u64 receiving = content({.receivers = true});
    CHECK(receiving != still);
    CHECK(content({.receivers = true, .floor = 1.0f}) != receiving);
    CHECK(content({.receivers = true, .blur = 1.0f}) != receiving);
    const u64 measured = content({.shadowDistance = 50.0f});
    CHECK(measured != still);
    CHECK(content({.eye = {4.0f, 0.0f, 0.0f}, .shadowDistance = 50.0f}) != measured);
}

TEST_CASE("contentHashOfRecords: a kernel's draws can be told apart by what they are chosen by, and not at all without it") {
    const auto hashOf = [](std::optional<u64> content, bool swapped, bool& trusted) {
        Harness h;
        BatchDrawKey a = meshKey(5), b = meshKey(6);
        const u32 first = h.list.addGpuInstances(), second = h.list.addGpuInstances();
        for (auto [key, slot] : {std::pair{&a, swapped ? second : first}, std::pair{&b, swapped ? first : second}}) {
            key->instanceStride = MESH_INSTANCE_STRIDE;
            key->instanceCount = 10;
            key->gpuSlot = slot + 1;
            pushBatchDraw(h.list, h.clips, 0, 0, 0, 36, *key);
        }
        h.list.finalize(h.pool);
        trusted = true;
        return h.list.contentHashOfRecords(1, h.pool, trusted, content);
    };
    bool trusted = true;
    hashOf({}, false, trusted);
    CHECK_FALSE(trusted);
    const u64 one = hashOf(11, false, trusted);
    CHECK(trusted);
    CHECK(hashOf(11, false, trusted) == one);
    CHECK(hashOf(12, false, trusted) != one);
    // The same two sets, each drawn as the other was.
    CHECK(hashOf(11, true, trusted) != one);
}

TEST_CASE("record rows a kernel wrote are sent again when the CPU stages them, though their bytes are what it sent before") {
    MockGfxDevice device;
    device.computeSupported = true;
    TransientBufferPool pool(device);
    pool.init(64 * 1024, 1024);
    constexpr u32 rowRecords = MESH_INSTANCE_TEXTURE_WIDTH / MESH_INSTANCE_TEXELS;
    const std::vector<u8> records(static_cast<usize>(8 * rowRecords) * MESH_INSTANCE_STRIDE, 9);
    const u64 version = TransientBufferPool::newMeshRecordVersion();
    const auto stage = [&](u32 rows, u32 gpuRows) {
        pool.beginFrame();
        pool.appendCachedMeshRecords(records.data(), rows * rowRecords * MESH_INSTANCE_STRIDE, version);
        u32 first = 0;
        if (gpuRows) first = pool.reserveGpuMeshRecords(gpuRows * rowRecords, 0) / (rowRecords * MESH_INSTANCE_STRIDE);
        const int before = device.updateTextureCalls;
        pool.upload(true);
        return std::pair{first, device.updateTextureCalls - before};
    };
    CHECK(stage(8, 0).second == 0);  // created whole
    CHECK(stage(8, 0).second == 0);
    const auto [first, sent] = stage(1, 4);
    CHECK(first >= 1);
    CHECK(first + 4 <= 8);
    CHECK(sent == 0);
    // Whether the kernel has to run again is whether its rows are as it left them.
    CHECK_FALSE(pool.gpuMeshRecordsKept());
    stage(1, 4);
    CHECK(pool.gpuMeshRecordsKept());
    CHECK(pool.vertexBytesUsed(LayoutId::MeshInstance) == rowRecords * MESH_INSTANCE_STRIDE);
    // A frame that stages fewer rows than the kernel wrote does not forget them.
    CHECK(stage(2, 0).second == 0);
    CHECK(stage(8, 0).second == 1);
    CHECK(device.lastTextureUpdate.y == static_cast<i32>(first));
    CHECK(stage(8, 0).second == 0);
    stage(1, 4);
    CHECK_FALSE(pool.gpuMeshRecordsKept());
    pool.shutdown();
}

TEST_CASE("probe staging: a non-instanced draw does not inherit the first mesh's light") {
    Harness h;
    auto lit = meshKey(5);
    lit.instanceStride = MESH_INSTANCE_STRIDE;
    ProbeConstants probe{};
    probe.irradiance[0] = {0.3f, 0.1f, 0.2f, 1.0f};
    lit.probeIndex = h.list.addProbe(probe);
    pushMeshInstance(h, lit, 1.0f);
    auto plain = meshKey(6);
    plain.instanceCount = 0;
    pushBatchDraw(h.list, h.clips, 0, 0, 0, 36, plain);
    h.list.finalize(h.pool);
    PerDrawBlocks blocks;
    blocks.init(h.device, PROBE_BLOCK_BYTES);
    MaterialStore materials;
    h.list.execute(h.device, h.pool, materials, 0, nullptr, {.probe = &blocks});
    CHECK(blocks.used() == 1);
    blocks.shutdown();
}

TEST_CASE("probe staging: a lit instance after unlit instances still bounds the merge") {
    Harness h;
    auto mesh = meshKey(5);
    mesh.instanceStride = MESH_INSTANCE_STRIDE;
    pushMeshInstances(h, mesh, 2, 1.0f, 0.0f);
    ProbeConstants probe{};
    probe.reflection.x = 3.0f;
    mesh.probeIndex = h.list.addProbe(probe);
    pushMeshInstance(h, mesh, 3.0f);
    mesh.probeIndex = 0;
    pushMeshInstances(h, mesh, PROBE_MAX_INSTANCES, 4.0f, 0.0f);
    h.list.finalize(h.pool);
    REQUIRE(h.list.commandCount() == 2);
    CHECK(h.list.command(0).instance_count == 3);
    CHECK(h.list.command(1).instance_count == PROBE_MAX_INSTANCES);
    PerDrawBlocks blocks;
    blocks.init(h.device, PROBE_BLOCK_BYTES);
    MaterialStore materials;
    h.list.execute(h.device, h.pool, materials, 0, nullptr, {.probe = &blocks});
    CHECK(blocks.used() == 1);
    REQUIRE(h.device.lastUpdateData.size() == 3 * sizeof(ProbeConstants));
    ProbeConstants rows[3]{};
    std::memcpy(rows, h.device.lastUpdateData.data(), sizeof(rows));
    CHECK(rows[0].reflection.x == 0.0f);
    CHECK(rows[1].reflection.x == 0.0f);
    CHECK(rows[2].reflection.x == 3.0f);
    blocks.shutdown();
}

TEST_CASE("probe staging: a multi-draw run preserves the order of lit and unlit ranges") {
    Harness h;
    h.device.multiDrawSupported = true;
    auto mesh = meshKey(5);
    mesh.instanceStride = MESH_INSTANCE_STRIDE;
    const u32 first = h.pool.allocVertices(LayoutId::MeshInstance, MESH_INSTANCE_STRIDE);
    pushBatchDraw(h.list, h.clips, first, 0, 0, 6, mesh);
    ProbeConstants probe{};
    probe.reflection.x = 5.0f;
    mesh.probeIndex = h.list.addProbe(probe);
    const u32 second = h.pool.allocVertices(LayoutId::MeshInstance, MESH_INSTANCE_STRIDE);
    pushBatchDraw(h.list, h.clips, second, 0, 6, 6, mesh);
    h.list.finalize(h.pool);
    REQUIRE(h.list.commandCount() == 2);
    PerDrawBlocks blocks;
    blocks.init(h.device, PROBE_BLOCK_BYTES);
    MaterialStore materials;
    h.list.execute(h.device, h.pool, materials, 0, nullptr, {.probe = &blocks});
    CHECK(blocks.used() == 1);
    REQUIRE(h.device.lastUpdateData.size() == 2 * sizeof(ProbeConstants));
    ProbeConstants rows[2]{};
    std::memcpy(rows, h.device.lastUpdateData.data(), sizeof(rows));
    CHECK(rows[0].reflection.x == (h.list.command(0).index_offset == 6 ? 5.0f : 0.0f));
    CHECK(rows[1].reflection.x == (h.list.command(1).index_offset == 6 ? 5.0f : 0.0f));
    blocks.shutdown();
}

TEST_CASE("finalize: sorted transparent entries preserve run offsets, shape addresses and zero padding") {
    for (bool multi : {false, true}) {
        Harness h;
        h.device.multiDrawSupported = multi;
        MorphConstants morph{};
        morph.info = {1, 40, 2, 128};
        morph.shape[0] = {7, 0.25f, 0, 0};
        const u32 shape = h.list.addMorphShapes(morph);
        // Two pairs with a non-record draw and a morphed mesh between them.
        for (u32 key : {5u, 4u, 3u, 2u, 1u, 0u}) {
            DrawCommand cmd{};
            cmd.sort_key = key;
            cmd.blend_mode = BlendMode::Normal;
            cmd.stage = RenderStage::Transparent;
            if (key != 2) {
                cmd.layout_id = LayoutId::MeshInstance;
                cmd.vertex_buffer = BufferHandle{5};
                cmd.index_buffer = BufferHandle{6};
                cmd.instance_count = 1;
                cmd.instance_stride = MESH_INSTANCE_STRIDE;
                cmd.vertex_byte_offset = h.pool.allocVertices(LayoutId::MeshInstance, MESH_INSTANCE_STRIDE);
                if (key == 3) cmd.morph_index = shape;
            }
            h.list.push(cmd);
        }
        const u32 offset = h.pool.vertexBytesUsed(LayoutId::MeshInstance);
        h.list.finalize(h.pool);
        REQUIRE(h.list.commandCount() == 6);
        REQUIRE(h.pool.vertexBytesUsed(LayoutId::MeshInstance) == offset + MESH_INSTANCE_STRIDE);
        const auto* entries = reinterpret_cast<const glm::vec4*>(h.pool.vertexData(LayoutId::MeshInstance) + offset);
        const f32 second = multi ? 1.0f : 0.0f;
        CHECK(entries[0] == glm::vec4(4, 0, 0, 0));
        CHECK(entries[1] == glm::vec4(3, second, 0, 0));
        CHECK(entries[2] == glm::vec4(2, 0, offset / 16 + 5, 0));
        CHECK(entries[3] == glm::vec4(1, 0, 0, 0));
        CHECK(entries[4] == glm::vec4(0, second, 0, 0));
        CHECK(entries[5] == morph.info);
        CHECK(entries[6] == morph.shape[0]);
        CHECK(entries[7] == glm::vec4(0));
    }
}

TEST_CASE("finalize: transparent run offsets restart at the draw and probe limits") {
    Harness h;
    h.device.multiDrawSupported = true;
    auto mesh = meshKey(5);
    mesh.instanceStride = MESH_INSTANCE_STRIDE;
    mesh.blend = BlendMode::Normal;
    mesh.stage = RenderStage::Transparent;
    mesh.depthWrite = false;
    for (u32 i = 0; i < MULTI_DRAW_MAX; ++i) pushMeshInstance(h, mesh, 1.0f);
    mesh.probeIndex = h.list.addProbe(ProbeConstants{});
    pushMeshInstance(h, mesh, 1.0f);
    mesh.probeIndex = 0;
    pushMeshInstances(h, mesh, PROBE_MAX_INSTANCES - 1, 1.0f, 0.0f);
    pushMeshInstance(h, mesh, 1.0f);
    const u32 offset = h.pool.vertexBytesUsed(LayoutId::MeshInstance);
    h.list.finalize(h.pool);
    REQUIRE(h.list.commandCount() == MULTI_DRAW_MAX + 3);
    const auto* entries = reinterpret_cast<const glm::vec4*>(h.pool.vertexData(LayoutId::MeshInstance) + offset);
    for (u32 i = 0; i < MULTI_DRAW_MAX; ++i) CHECK(entries[i].y == static_cast<f32>(i));
    CHECK(entries[MULTI_DRAW_MAX].y == 0);
    CHECK(entries[MULTI_DRAW_MAX + 1].y == 1);
    CHECK(entries[MULTI_DRAW_MAX + 2].y == 0);
}

TEST_CASE("finalize: contiguous mesh placements merge without copying records") {
    Harness h;
    BatchDrawKey key = meshKey(5);
    key.instanceStride = MESH_INSTANCE_STRIDE;
    pushMeshInstances(h, key, 2, 10.0f, 1000.0f);
    pushMeshInstances(h, key, 3, 20.0f, 10.0f);
    pushMeshInstances(h, key, 2, 30.0f, 1.0f);
    const u32 recordBytes = h.pool.vertexBytesUsed(LayoutId::MeshInstance);

    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 1);
    const DrawCommand& cmd = h.list.command(0);
    CHECK(cmd.instance_count == 7);
    CHECK(instanceMarks(h, cmd) == std::vector<f32>{10.0f, 11.0f, 20.0f, 21.0f, 22.0f, 30.0f, 31.0f});
    CHECK(cmd.vertex_byte_offset == 0);
    // The draw entry occupies one padded record after the original placements.
    CHECK(h.pool.vertexBytesUsed(LayoutId::MeshInstance) == recordBytes + MESH_INSTANCE_STRIDE);
}

TEST_CASE("finalize: draws that each place the mesh many times merge with every record carried") {
    Harness h;
    const BatchDrawKey key = meshKey(5);
    // Depths put the last two groups first, leaving the first group to be appended.
    pushMeshInstances(h, key, 3, 10.0f, 1.0f);
    pushMeshInstances(h, key, 2, 20.0f, 1000.0f);
    pushMeshInstances(h, key, 4, 30.0f, 10.0f);

    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 1);
    const DrawCommand& cmd = h.list.command(0);
    CHECK(cmd.instance_count == 9);
    // Nearest first: the draw at depth 1000 (marks 20, 21), then 10 (30..33), then 1 (10..12), each whole.
    CHECK(instanceMarks(h, cmd) == std::vector<f32>{20.0f, 21.0f, 30.0f, 31.0f, 32.0f, 33.0f, 10.0f, 11.0f, 12.0f});
}

/** Two mesh draws, the second differing only as `vary` says. How many draws survive. */
u32 drawsAfterMerge(const std::function<void(BatchDrawKey&, u32&)>& vary) {
    Harness h;
    const BatchDrawKey base = meshKey(5);
    BatchDrawKey second = base;
    u32 indexOffset = 0;
    vary(second, indexOffset);

    for (const auto& [key, at] : { std::pair{base, 0u}, std::pair{second, indexOffset} }) {
        const u32 rec = h.pool.allocVertices(LayoutId::MeshInstance, key.instanceStride);
        pushBatchDraw(h.list, h.clips, rec, 0, at, 36, key);
    }
    h.list.finalize(h.pool);
    return h.list.mergedDrawCallCount();
}

TEST_CASE("finalize: two mesh draws alike but for one thing stay two draws") {
    // Each case varies ONE thing and leaves the pair adjacent in the sort, so
    // the check under test is the only thing that can separate them. A fixture
    // where something else also differs would pass with the check deleted.
    CHECK(drawsAfterMerge([](BatchDrawKey&, u32&) {}) == 1);  // the control

    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.vertexBuffer = BufferHandle{6};                     // another mesh
    }) == 2);
    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.indexBuffer = BufferHandle{106};
    }) == 2);
    CHECK(drawsAfterMerge([](BatchDrawKey&, u32& indexOffset) {
        indexOffset = 36;                                     // another range of it
    }) == 2);
    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.textureId = 42;                                     // samplers are per draw
    }) == 2);
    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.materialId = 9;
    }) == 2);
    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.cull = 1;
    }) == 2);
    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.shaderId = 12;
    }) == 2);

    // Order-dependence, one property at a time. Each of these alone makes the
    // second draw one whose result depends on when it happens, and the head is
    // the opaque one — so a check that asks only about ITSELF passes them all.
    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.blend = BlendMode::Normal;
    }) == 2);
    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.depthTest = false;
    }) == 2);
    CHECK(drawsAfterMerge([](BatchDrawKey& k, u32&) {
        k.depthWrite = false;
    }) == 2);
}

TEST_CASE("finalize: the HEAD's own order-dependence stops a merge too") {
    // A material can say `blend: none, depthWrite: false`: nothing reads what
    // is behind and nothing records what is in front, so the last draw wins.
    // Submitted first it is the head, which only a check on ITS state refuses.
    Harness h;
    BatchDrawKey unordered = meshKey(5);
    unordered.depthWrite = false;
    pushMeshInstance(h, unordered, 1.0f, 20.0f);
    pushMeshInstance(h, meshKey(5), 2.0f, 20.0f);

    h.list.finalize(h.pool);
    CHECK(h.list.mergedDrawCallCount() == 2);
}

TEST_CASE("finalize: a blended mesh keeps its own draw, because its order is the result") {
    Harness h;
    BatchDrawKey key = meshKey(5);
    key.stage = RenderStage::Transparent;
    key.blend = BlendMode::Normal;
    key.depthWrite = false;
    pushMeshInstance(h, key, 1.0f, 10.0f);
    pushMeshInstance(h, key, 2.0f, 20.0f);

    h.list.finalize(h.pool);
    CHECK(h.list.mergedDrawCallCount() == 2);
}

TEST_CASE("finalize: an opaque head does not swallow a blended draw of the same mesh") {
    // The asymmetric case, and the one a pixel gate caught: asking only whether
    // THIS draw is opaque lets an opaque head absorb a blended sibling and paint
    // it with the head's own state — the blended one then hides what is behind it.
    Harness h;
    pushMeshInstance(h, meshKey(5), 1.0f, 20.0f);

    // Same stage on purpose — what MeshPlugin submits when one of two meshes
    // has `opaque` off, and what puts the pair next to each other. Giving the
    // blended one its own stage would sort them apart and prove nothing.
    BatchDrawKey blended = meshKey(5);
    blended.blend = BlendMode::Normal;
    blended.depthTest = false;
    pushMeshInstance(h, blended, 2.0f, 10.0f);

    h.list.finalize(h.pool);
    CHECK(h.list.mergedDrawCallCount() == 2);
}

TEST_CASE("finalize: a skinned mesh keeps its own draw, because a pose is per draw") {
    Harness h;
    BatchDrawKey key = meshKey(5);
    key.instanceStride = 4;
    key.skinCount = 2;
    key.skinOffset = 0;
    pushMeshInstance(h, key, 1.0f);
    pushMeshInstance(h, key, 2.0f);

    h.list.finalize(h.pool);
    CHECK(h.list.mergedDrawCallCount() == 2);
}

TEST_CASE("execute: blended draws drawn under a surface that reads the picture leave depth to their second drawing") {
    // A scene with water draws its blended stages twice: under the water, for the copy it refracts, and again over it. A
    // translucent mesh whose material is unblended wrote its depth the first time and failed its own depth test the second,
    // so it vanished from every scene with water in it. Opaque draws are not drawn twice and keep writing.
    Harness h;
    BatchDrawKey blended = meshKey(5);
    blended.stage = RenderStage::Transparent;
    BatchDrawKey opaque = meshKey(6);
    pushMeshInstance(h, blended, 1.0f);
    pushMeshInstance(h, opaque, 2.0f);
    h.list.finalize(h.pool);
    h.pool.upload();
    MaterialStore materials;
    std::vector<PipelineDesc> states;
    h.device.observeDrawElementsInstanced = [&](const PipelineDesc& state) { states.push_back(state); };

    h.list.setBlendedDepthWrites(false);
    h.list.execute(h.device, h.pool, materials, 1, nullptr, {}, DrawList::Phase::BlendedOnly);
    REQUIRE(states.size() == 1);
    CHECK(states[0].depthTest);
    CHECK_FALSE(states[0].depthWrite);

    states.clear();
    h.list.execute(h.device, h.pool, materials, 1, nullptr, {}, DrawList::Phase::OpaqueOnly);
    REQUIRE(states.size() == 1);
    CHECK(states[0].depthWrite);

    states.clear();
    h.list.setBlendedDepthWrites(true);
    h.list.execute(h.device, h.pool, materials, 1, nullptr, {}, DrawList::Phase::BlendedOnly);
    REQUIRE(states.size() == 1);
    CHECK(states[0].depthWrite);
}

TEST_CASE("execute: a merged mesh draw asks the device for its instances in one call") {
    Harness h;
    BatchDrawKey key = meshKey(5);
    for (int i = 0; i < 4; ++i) pushMeshInstance(h, key, static_cast<f32>(i));

    h.list.finalize(h.pool);
    h.pool.upload();
    MaterialStore materials;
    h.list.execute(h.device, h.pool, materials, 1);

    CHECK(h.device.drawElementsInstancedCalls == 1);
    CHECK(h.device.lastDrawInstanceCount == 4);
    CHECK(h.device.lastDrawIndexCount == 36);
}

TEST_CASE("execute: a sampling draw pins every sampler unit it does not use") {
    // A unit a draw leaves alone keeps what the draw BEFORE it bound, across passes
    // and frames. So a draw states its whole sampler block or none of it: one that
    // leaves unit 2 alone samples the shadow atlas a shadow pass is drawing into.
    Harness h;
    MaterialStore materials;
    const u32 white = 99;

    BatchDrawKey key = meshKey(5, /*textureId=*/7);  // albedo only: texture_count == 1
    pushMeshInstance(h, key, 1.0f);
    h.list.finalize(h.pool);
    h.pool.upload();
    h.list.execute(h.device, h.pool, materials, white);

    u32 boundAt[MAX_CMD_TEXTURE_SLOTS] = {};
    bool seen[MAX_CMD_TEXTURE_SLOTS] = {};
    bool record = false;
    for (const auto& [unit, tex] : h.device.bindLog) {
        // The frame's per-object record rides its own unit above the draw's eight.
        if (unit == MESH_INSTANCE_TEXTURE_UNIT) {
            record = true;
            continue;
        }
        REQUIRE(unit < MAX_CMD_TEXTURE_SLOTS);
        boundAt[unit] = static_cast<u32>(tex);
        seen[unit] = true;
    }
    CHECK(record);
    for (u32 unit = 0; unit < MAX_CMD_TEXTURE_SLOTS; ++unit) {
        CHECK(seen[unit]);  // no unit left to whatever ran before
        CHECK(boundAt[unit] == (unit == 0 ? 7u : white));
    }
}

TEST_CASE("execute: a textureless stream declares no sampler and is left alone") {
    // The other half of the same rule: the shape stream samples nothing, so it
    // declares nothing, so there is no binding for stale state to land in.
    Harness h;
    MaterialStore materials;

    TestShapeVertex sverts[4] = {};
    BatchDrawKey key = quadKey(0);
    key.layoutId = LayoutId::Shape;
    appendIndexedDraw(h.pool, h.list, h.clips, sverts, 4, BATCH_QUAD_INDICES, 6, key);

    h.list.finalize(h.pool);
    h.pool.upload();
    h.list.execute(h.device, h.pool, materials, 99);

    CHECK(h.device.bindLog.empty());
}

TEST_CASE("clip state is stamped onto commands from every stream") {
    Harness h;
    Entity clipped{5};
    h.clips.setScissor(clipped.id(), 1, 2, 3, 4);
    h.clips.setStencilTest(clipped.id(), 7);
    ClipConstants soft{};
    soft.edge = glm::vec4(1.0f);
    h.clips.setSoftClip(clipped.id(), soft);

    TestShapeVertex sverts[4] = {};
    BatchDrawKey key = quadKey(0);
    key.layoutId = LayoutId::Shape;
    key.entity = clipped;
    appendIndexedDraw(h.pool, h.list, h.clips, sverts, 4, BATCH_QUAD_INDICES, 6, key);

    REQUIRE(h.list.commandCount() == 1);
    const DrawCommand& cmd = h.list.command(0);
    CHECK((cmd.state_flags & CMD_STATE_SCISSOR) != 0);
    CHECK((cmd.state_flags & CMD_STATE_STENCIL_TEST) != 0);
    CHECK(cmd.stencil_ref == 7);
    CHECK(cmd.scissor.x == 1);
    CHECK(cmd.scissor.h == 4);
    CHECK(cmd.clip_index != 0);

    // The same entry still rejects the draw once the hard clip collapses.
    h.clips.setScissor(clipped.id(), 1, 2, 0, 4);
    pushBatchDraw(h.list, h.clips, 0, 0, 0, 6, key);
    CHECK(h.list.commandCount() == 1);
}

TEST_CASE("execute: indexed and instanced commands dispatch through the device") {
    Harness h;
    MaterialStore materials;

    BatchVertex quad[4] = {};
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(42));

    BatchDrawKey inst = quadKey(42);
    inst.layoutId = LayoutId::ParticleInstance;
    inst.instanceCount = 5;
    pushBatchDraw(h.list, h.clips, 0, 0, 0, 6, inst);

    h.list.finalize(h.pool);
    h.pool.upload();
    h.list.execute(h.device, h.pool, materials);

    CHECK(h.device.drawElementsCalls == 1);
    CHECK(h.device.drawElementsInstancedCalls == 1);
    CHECK(h.device.lastDrawInstanceCount == 5);
    CHECK(h.device.setPipelineCalls == 2);
}

TEST_CASE("execute: a program can become ready during a run and the next execute binds again") {
    Harness h;
    MaterialStore materials;
    BatchVertex quad[4] = {};
    auto key = quadKey(42);
    for (i32 layer = 1; layer <= 4; ++layer) {
        key.layer = layer;
        // Each material keeps a draw separate, while the pipeline stays the same.
        key.materialId = static_cast<u32>(layer);
        appendQuad(h.pool, h.list, h.clips, quad, key);
    }
    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 4);
    h.device.setSkipPendingPrograms(true);
    int probes = 0;
    h.device.checkProgramReady = [&](u32 shader) {
        CHECK(shader == key.shaderId);
        return ++probes > 1;
    };
    std::vector<u32> offsets;
    h.device.observeDrawElements = [&](const PipelineDesc& pipe, u32 offset) {
        CHECK(pipe.program == ShaderHandle{key.shaderId});
        offsets.push_back(offset);
    };

    h.list.execute(h.device, h.pool, materials);
    const std::vector<u32> expected{24, 48, 72};
    CHECK(offsets == expected);
    CHECK(probes == 2);
    CHECK(h.device.setPipelineCalls == 1);
    h.device.invalidatePipelineCache();
    offsets.clear();
    h.list.execute(h.device, h.pool, materials);
    const std::vector<u32> all{0, 24, 48, 72};
    CHECK(offsets == all);
    CHECK(probes == 3);
    CHECK(h.device.setPipelineCalls == 2);

    for (u32 id : {1u, 2u}) {
        const auto shader = resource::ShaderHandle{id};
        MaterialUniformLayout layout;
        layout.name = id == 1 ? "First" : "Second";
        materials.registerLayout(shader, std::move(layout));
        MaterialRecord material;
        material.shaderRef = shader;
        materials.define(id * 2 - 1, material);
        materials.define(id * 2, material);
    }
    PipelineDesc other{};
    other.program = ShaderHandle{8};
    const auto override = h.device.createPipeline(other);
    h.list.setShaderRunSink([&](const char*) { h.device.setPipeline(override); });
    offsets.clear();
    h.list.execute(h.device, h.pool, materials);
    CHECK(offsets == all);
    CHECK(probes == 5);
    CHECK(h.device.setPipelineCalls == 6);
}

// The sort key ranks layer above stage, and both of these pin that down. Swapping the
// two fields back (stage on top, the classic 3D pipeline order) flips the first check
// and leaves the second passing — which is exactly the failure the old layout had:
// correct inside a layer, and silently wrong across layers. Every other case in this
// file submits Transparent only, so neither would have been caught here.
TEST_CASE("sort order: a lower sorting layer draws first even when a higher one is opaque") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey opaqueAbove = quadKey(50, /*layer=*/5);
    opaqueAbove.stage = RenderStage::Opaque;
    // A different shader only keeps the two from coalescing, so their order stays
    // observable; shader ranks below both fields under test.
    opaqueAbove.shaderId = 8;
    appendQuad(h.pool, h.list, h.clips, quad, opaqueAbove);
    appendQuad(h.pool, h.list, h.clips, quad, quadKey(51, /*layer=*/3));

    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 51);
    CHECK(h.list.command(1).texture_ids[0] == 50);
}

TEST_CASE("sort order: switching between ordered and reordered frames preserves ties") {
    Harness h;
    const auto frame = [&](bool ordered) {
        h.pool.beginFrame();
        h.list.clear();
        BatchVertex quad[4] = {};
        BatchDrawKey a = quadKey(1, /*layer=*/3);
        BatchDrawKey b = quadKey(2, /*layer=*/3);
        BatchDrawKey c = quadKey(3, /*layer=*/5);
        c.shaderId = 8;
        a.entity = Entity(11);
        b.entity = Entity(12);
        c.entity = Entity(13);
        appendQuad(h.pool, h.list, h.clips, quad, a);
        appendQuad(h.pool, h.list, h.clips, quad, ordered ? b : c);
        appendQuad(h.pool, h.list, h.clips, quad, ordered ? c : b);
        h.list.finalize(h.pool);
        REQUIRE(h.list.mergedDrawCallCount() == 2);
        const auto first = h.list.runEntities(0);
        REQUIRE(first.size() == 2);
        CHECK(first[0] == a.entity);
        CHECK(first[1] == b.entity);
        CHECK(h.list.command(1).entity == c.entity);
    };
    for (const bool ordered : {true, true, false, false, true, false}) frame(ordered);
}

TEST_CASE("sort order: inside one layer, opaque draws before blended") {
    Harness h;
    BatchVertex quad[4] = {};

    appendQuad(h.pool, h.list, h.clips, quad, quadKey(60, /*layer=*/4));
    BatchDrawKey opaque = quadKey(61, /*layer=*/4);
    opaque.stage = RenderStage::Opaque;
    opaque.shaderId = 8;
    appendQuad(h.pool, h.list, h.clips, quad, opaque);

    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 61);
    CHECK(h.list.command(1).texture_ids[0] == 60);
}

// Opaque is a blend MODE, not a switch beside one — so "no blending" has to survive
// the trip from the draw's blend field to the pipeline the device is handed. Without
// this the scene path hardcoded blendEnabled, and an opaque material silently kept
// reading the destination it was asking to replace.
TEST_CASE("execute: BlendMode::None turns blending off in the resolved pipeline") {
    Harness h;
    MaterialStore materials;
    BatchVertex quad[4] = {};

    BatchDrawKey key = quadKey(42);
    key.blend = BlendMode::None;
    appendQuad(h.pool, h.list, h.clips, quad, key);
    h.list.finalize(h.pool);
    h.pool.upload();
    h.list.execute(h.device, h.pool, materials);

    CHECK(h.device.lastPipelineDesc.blend == BlendMode::None);
    CHECK(h.device.lastPipelineDesc.blendEnabled == false);
}

TEST_CASE("execute: every other blend mode leaves blending on") {
    Harness h;
    MaterialStore materials;
    BatchVertex quad[4] = {};

    appendQuad(h.pool, h.list, h.clips, quad, quadKey(42));
    h.list.finalize(h.pool);
    h.pool.upload();
    h.list.execute(h.device, h.pool, materials);

    CHECK(h.device.lastPipelineDesc.blend == BlendMode::Normal);
    CHECK(h.device.lastPipelineDesc.blendEnabled == true);
}

// Two draws that agree on everything the merge used to look at, and disagree on
// whether they write depth. Before a layer could derive depth state from its stage,
// equal material_id implied equal depth state and this could not arise; now it can,
// and merging them would hand one of them the other's depth behaviour.
TEST_CASE("finalize: draws with different depth state never coalesce") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey writes = quadKey(42);
    writes.depthWrite = true;
    appendQuad(h.pool, h.list, h.clips, quad, writes);

    BatchDrawKey reads = quadKey(43);
    reads.depthWrite = false;
    appendQuad(h.pool, h.list, h.clips, quad, reads);

    h.list.finalize(h.pool);

    CHECK(h.list.mergedDrawCallCount() == 2);
}

TEST_CASE("execute: a material's coverage default applies to the first draw") {
    Harness h;
    MaterialStore materials;
    materials.setDevice(&h.device);
    MaterialUniformLayout layout;
    layout.blockSize = 16;
    layout.coverageParam = "u_alphaCutoff";
    layout.params.push_back(MaterialParamSlot{"u_alphaCutoff", 0, 1});
    layout.params.back().defaults[0] = 0.5f;
    MaterialRecord material;
    material.shaderRef = resource::ShaderHandle{7};
    materials.registerLayout(material.shaderRef, layout);
    materials.define(11, material);

    BatchVertex quad[4] = {};
    auto key = quadKey(42);
    key.materialId = 11;
    key.blend = BlendMode::None;
    appendQuad(h.pool, h.list, h.clips, quad, key);
    key.textureId = 43;
    appendQuad(h.pool, h.list, h.clips, quad, key);
    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 2);

    std::vector<bool> coverage;
    h.device.observeDrawElements = [&](const PipelineDesc& state, u32) { coverage.push_back(state.alphaToCoverage); };
    h.list.execute(h.device, h.pool, materials);
    const std::vector<bool> expected{true, true};
    CHECK(coverage == expected);
}

// A depth layer resolves its own stage and depth state from the one physical fact
// that decides them: whether the draw reads the destination. Nobody declares this
// per material, because getting it wrong is not a preference — a blended draw that
// writes depth clips its neighbours into black edges.
TEST_CASE("depth layer: an opaque draw writes depth and lands in the Opaque stage") {
    Harness h;
    h.list.setDepthMask(1u << 4);
    BatchVertex quad[4] = {};

    BatchDrawKey key = quadKey(42, /*layer=*/4);
    key.blend = BlendMode::None;
    appendQuad(h.pool, h.list, h.clips, quad, key);

    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).stage == RenderStage::Opaque);
    CHECK(h.list.command(0).depth_test == true);
    CHECK(h.list.command(0).depth_write == true);
}

TEST_CASE("depth layer: a blended draw tests depth but never writes it") {
    Harness h;
    h.list.setDepthMask(1u << 4);
    BatchVertex quad[4] = {};

    appendQuad(h.pool, h.list, h.clips, quad, quadKey(42, /*layer=*/4));

    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).stage == RenderStage::Transparent);
    CHECK(h.list.command(0).depth_test == true);
    CHECK(h.list.command(0).depth_write == false);
}

// The whole point of making it a layer property: a project that declares no depth
// layer must render exactly as it did, down to the pipeline state.
TEST_CASE("depth layer: a painter layer is untouched by the opt-in") {
    Harness h;
    h.list.setDepthMask(1u << 4);
    BatchVertex quad[4] = {};

    BatchDrawKey key = quadKey(42, /*layer=*/5);  // not the depth layer
    key.blend = BlendMode::None;
    appendQuad(h.pool, h.list, h.clips, quad, key);

    REQUIRE(h.list.commandCount() == 1);
    CHECK(h.list.command(0).stage == RenderStage::Transparent);
    CHECK(h.list.command(0).depth_test == false);
}

// Y-sort is a depth projected from world Y; real depth is the thing itself. A layer
// claiming both has said two contradictory things, and y-sort wins so that a project
// which had it keeps rendering as it did.
TEST_CASE("depth layer: y-sort wins when a layer declares both") {
    Harness h;
    h.list.setYSortMask(1u << 4);
    h.list.setDepthMask(1u << 4);

    CHECK(h.list.layerOrder(4) == DrawList::LayerOrder::YSort);
    CHECK(h.list.layerOrder(5) == DrawList::LayerOrder::Painter);
}

// A layer painted in tree order stacks its draws as their entities stand in the hierarchy walk, whatever they are drawn with: a label
// (one shader) of a panel underneath must land below the image (another) of the panel above, which shader order cannot give.
TEST_CASE("tree layer: draws stack by their entity's place in the walk, not by shader") {
    Harness h;
    h.list.setTreeMask(1u << 4);
    // entity index 1 stands later in the walk than index 2
    h.list.treeSequence() = {0u, 2u, 1u};
    BatchVertex quad[4] = {};

    BatchDrawKey later = quadKey(1, /*layer=*/4);
    later.entity = Entity::fromRaw(1);
    later.shaderId = 3;   // shader order alone would draw this one first
    BatchDrawKey earlier = quadKey(2, /*layer=*/4);
    earlier.entity = Entity::fromRaw(2);
    earlier.shaderId = 9;

    appendQuad(h.pool, h.list, h.clips, quad, later);
    appendQuad(h.pool, h.list, h.clips, quad, earlier);
    h.list.finalize(h.pool);

    CHECK(h.list.layerOrder(4) == DrawList::LayerOrder::Tree);
    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 2);
    CHECK(h.list.command(1).texture_ids[0] == 1);
}

// Y-sort is a stated order of its own; a layer asking for both keeps the one it had before tree order existed.
TEST_CASE("tree layer: y-sort wins when a layer declares both") {
    Harness h;
    h.list.setYSortMask(1u << 4);
    h.list.setTreeMask(1u << 4);
    CHECK(h.list.layerOrder(4) == DrawList::LayerOrder::YSort);
}

// ─── Order within a layer ────────────────────────────────────────────────────
// The author's explicit answer to "what is on top of what", inside one layer. Each case
// below is one the layer's own ordering gets wrong on purpose, so it measures an override.

// Each pair gets two shaders, which keeps them from coalescing into one multi-texture
// draw and leaves their order observable. Shader ranks below every field under test.

TEST_CASE("order: a higher order draws on top of a nearer sprite") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey nearer = quadKey(1, /*layer=*/3);
    nearer.depth = 50.0f;   // nearest — depth alone would put it last
    BatchDrawKey farther = quadKey(2, /*layer=*/3);
    farther.depth = -50.0f;
    farther.order = 1;
    farther.shaderId = 8;

    appendQuad(h.pool, h.list, h.clips, quad, nearer);
    appendQuad(h.pool, h.list, h.clips, quad, farther);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 1);
    CHECK(h.list.command(1).texture_ids[0] == 2);
}

// The gap this field was added for. A y-sorted layer drops z from the key entirely, so
// before this there was NO way to pin a draw inside one — a shadow that must stay under
// its owner had only the owner's own Y to argue with.
TEST_CASE("order: inside a y-sorted layer, a stated order beats world Y") {
    Harness h;
    h.list.setYSortMask(1u << 4);
    BatchVertex quad[4] = {};

    // Lower Y draws last under y-sort, so this one would land on top unaided.
    BatchDrawKey low = quadKey(1, /*layer=*/4);
    low.y = -100.0f;
    BatchDrawKey high = quadKey(2, /*layer=*/4);
    high.y = 100.0f;
    high.order = 1;
    high.shaderId = 8;

    appendQuad(h.pool, h.list, h.clips, quad, low);
    appendQuad(h.pool, h.list, h.clips, quad, high);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 1);
    CHECK(h.list.command(1).texture_ids[0] == 2);
}

// Y-sort still orders everything the author did not speak for. Without this, a field
// that simply disabled y-sort would pass every other case here.
TEST_CASE("order: equal orders leave y-sort to decide") {
    Harness h;
    h.list.setYSortMask(1u << 4);
    BatchVertex quad[4] = {};

    BatchDrawKey low = quadKey(1, /*layer=*/4);  low.y = -100.0f;
    BatchDrawKey high = quadKey(2, /*layer=*/4); high.y = 100.0f; high.shaderId = 8;
    low.order = high.order = 5;                  // stated, and stated the same

    appendQuad(h.pool, h.list, h.clips, quad, low);
    appendQuad(h.pool, h.list, h.clips, quad, high);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 2);  // higher Y is further back
    CHECK(h.list.command(1).texture_ids[0] == 1);
}

// An order is a promise about one layer's contents, never about the layer itself.
TEST_CASE("order: the largest order never escapes its own layer") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey shouted = quadKey(1, /*layer=*/3);
    shouted.order = 127;
    BatchDrawKey above = quadKey(2, /*layer=*/4);
    above.order = -128;
    above.shaderId = 8;

    appendQuad(h.pool, h.list, h.clips, quad, shouted);
    appendQuad(h.pool, h.list, h.clips, quad, above);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).layer == 3);
    CHECK(h.list.command(1).layer == 4);
}

// Biased, not masked: -1 has to land below 0 rather than wrapping to the top of the
// field, which is what a two's-complement cast into the key would have done.
TEST_CASE("order: a negative order sinks below an unstated one") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey plain = quadKey(1, /*layer=*/3);
    BatchDrawKey behind = quadKey(2, /*layer=*/3);
    behind.order = -1;
    behind.shaderId = 8;

    appendQuad(h.pool, h.list, h.clips, quad, plain);
    appendQuad(h.pool, h.list, h.clips, quad, behind);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 2);
    CHECK(h.list.command(1).texture_ids[0] == 1);
}

// Clamped, not wrapped. A project ported from an engine with a wider range keeps the
// SIGN of what it asked for: "far on top" degrades to "on top", never to "behind".
TEST_CASE("order: an order past the range pins to the end it ran past") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey huge = quadKey(1, /*layer=*/3);
    huge.order = 32000;
    BatchDrawKey tiny = quadKey(2, /*layer=*/3);
    tiny.order = -32000;
    tiny.shaderId = 8;

    appendQuad(h.pool, h.list, h.clips, quad, huge);
    appendQuad(h.pool, h.list, h.clips, quad, tiny);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 2);
    CHECK(h.list.command(1).texture_ids[0] == 1);
}

// Order outranks stage for the same reason layer does: it is a promise the author made,
// and a stage is only how a layer groups what it holds. An opaque draw the author put
// underneath must stay underneath, early-z or not.
TEST_CASE("order: a blended draw ordered below an opaque one still draws first") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey blended = quadKey(1, /*layer=*/3);
    blended.order = -1;
    BatchDrawKey opaque = quadKey(2, /*layer=*/3);
    opaque.stage = RenderStage::Opaque;
    opaque.shaderId = 8;

    appendQuad(h.pool, h.list, h.clips, quad, opaque);
    appendQuad(h.pool, h.list, h.clips, quad, blended);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 1);
    CHECK(h.list.command(1).texture_ids[0] == 2);
}

// BlendMode::None is 9 and the key's blend field is 3 bits, so unmasked it set a bit in
// the SHADER field above it. Painter-ordered on purpose: a depth layer routes a None
// blend to the Opaque stage, never reaching the blended packing where the spill showed.
TEST_CASE("sort key: an opaque blend mode cannot reach the shader field") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey none = quadKey(1, /*layer=*/3);
    none.blend = BlendMode::None;
    BatchDrawKey normal = quadKey(2, /*layer=*/3);

    // Same shader, same depth, same everything the key ranks above blend: whatever
    // separates them is the blend field, and it may not reach past its own 3 bits.
    CHECK((DrawCommand::buildSortKey(RenderStage::Transparent, 3, none.shaderId,
                                     BlendMode::None, 0, 0.0f) >> 10)
          == (DrawCommand::buildSortKey(RenderStage::Transparent, 3, normal.shaderId,
                                        BlendMode::Normal, 0, 0.0f) >> 10));

    appendQuad(h.pool, h.list, h.clips, quad, none);
    appendQuad(h.pool, h.list, h.clips, quad, normal);
    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 2);
}

// ─── Stencil mask ordering ───────────────────────────────────────────────────
// A stencil write must precede the draws that test it, and the sort key holds no
// clip state. The layer does it: UI pre-order puts a parent below its descendants.

TEST_CASE("stencil: the mask outranks its content even when material and depth fight it") {
    Harness h;
    BatchVertex quad[4] = {};
    Entity maskEntity{11};
    Entity contentEntity{12};

    // Worst case the UI tree can produce: the mask is the parent (lower uiOrder →
    // lower layer) but loses on every field below layer.
    BatchDrawKey mask = quadKey(1, /*layer=*/1000);
    mask.entity = maskEntity;
    mask.materialId = 90000;   // sorts after the content's material
    mask.depth = 100.0f;       // nearest — would sort last within a transparent layer
    h.clips.setStencilMask(maskEntity.id(), 1);

    BatchDrawKey content = quadKey(2, /*layer=*/1001);
    content.entity = contentEntity;
    content.materialId = 1;
    content.depth = -100.0f;
    h.clips.setStencilTest(contentEntity.id(), 1);

    // Submitted content-first, so only the sort can put them right.
    appendQuad(h.pool, h.list, h.clips, quad, content);
    appendQuad(h.pool, h.list, h.clips, quad, mask);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK((h.list.command(0).state_flags & CMD_STATE_STENCIL_WRITE) != 0);
    CHECK((h.list.command(1).state_flags & CMD_STATE_STENCIL_TEST) != 0);
}

TEST_CASE("stencil: a nested mask still writes before the content it clips") {
    Harness h;
    BatchVertex quad[4] = {};
    Entity outer{20}, inner{21}, leaf{22};

    // outer(layer 1000) → inner mask(1001) → leaf(1002), each on its own material.
    BatchDrawKey outerKey = quadKey(1, 1000);
    outerKey.entity = outer;
    outerKey.materialId = 7;
    h.clips.setStencilMask(outer.id(), 1);

    BatchDrawKey innerKey = quadKey(2, 1001);
    innerKey.entity = inner;
    innerKey.materialId = 300;
    h.clips.setStencilMask(inner.id(), 2);

    BatchDrawKey leafKey = quadKey(3, 1002);
    leafKey.entity = leaf;
    leafKey.materialId = 4;
    h.clips.setStencilTest(leaf.id(), 2);

    appendQuad(h.pool, h.list, h.clips, quad, leafKey);
    appendQuad(h.pool, h.list, h.clips, quad, innerKey);
    appendQuad(h.pool, h.list, h.clips, quad, outerKey);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 3);
    CHECK(h.list.command(0).stencil_ref == 1);
    CHECK((h.list.command(0).state_flags & CMD_STATE_STENCIL_WRITE) != 0);
    CHECK(h.list.command(1).stencil_ref == 2);
    CHECK((h.list.command(1).state_flags & CMD_STATE_STENCIL_WRITE) != 0);
    CHECK(h.list.command(2).stencil_ref == 2);
    CHECK((h.list.command(2).state_flags & CMD_STATE_STENCIL_TEST) != 0);
}

TEST_CASE("UI stencil restores parents between siblings without duplicating geometry") {
    Harness h;
    BatchVertex quad[4] = {};
    const Entity outer{201}, first{202}, second{203}, leafA{204}, leafB{205}, tail{206};
    h.clips.setUIStencilMask(outer.id(), 1);
    h.clips.setUIStencilMask(first.id(), 2);
    h.clips.setUIStencilMask(second.id(), 2);
    h.clips.setUIStencilTest(leafA.id(), 2);
    h.clips.setUIStencilTest(leafB.id(), 2);
    h.clips.setUIStencilTest(tail.id(), 1);
    // Sprite masks occupy the lower references; nested UI must never accept
    // their pixels outside its own root.
    h.clips.reserveSpriteStencilReferences(7);
    i32 layer = 0;
    for (Entity entity : {outer, first, leafA, second, leafB, tail}) {
        auto key = quadKey(1, layer++);
        key.entity = entity;
        appendQuad(h.pool, h.list, h.clips, quad, key);
    }
    const u32 vertexBytes = h.pool.vertexBytesUsed(LayoutId::Batch);
    const u32 indices = h.pool.indicesUsed(LayoutId::Batch);
    h.list.finalize(h.pool);
    REQUIRE(h.list.mergedDrawCallCount() == 9);
    const GfxStencilMode modes[] = {GfxStencilMode::Write, GfxStencilMode::Increment,
        GfxStencilMode::Test, GfxStencilMode::Decrement, GfxStencilMode::Increment,
        GfxStencilMode::Test, GfxStencilMode::Decrement, GfxStencilMode::Test, GfxStencilMode::Zero};
    const i32 refs[] = {8, 8, 9, 9, 8, 9, 9, 8, 8};
    for (u32 i = 0; i < 9; ++i) {
        const auto& command = h.list.command(i);
        CHECK(stencilModeOf(command.state_flags) == modes[i]);
        CHECK(command.stencil_ref == refs[i]);
        if (writesStencil(modes[i])) {
            CHECK_FALSE(command.depth_test);
            CHECK_FALSE(command.depth_write);
        }
    }
    CHECK(h.list.command(3).index_offset == h.list.command(1).index_offset);
    CHECK(h.list.command(6).index_offset == h.list.command(4).index_offset);
    CHECK(h.list.command(8).index_offset == h.list.command(0).index_offset);
    CHECK(h.pool.vertexBytesUsed(LayoutId::Batch) == vertexBytes);
    CHECK(h.pool.indicesUsed(LayoutId::Batch) == indices);
}

TEST_CASE("UI stencil keeps every piece of a mask and supports 255 nested levels") {
    SUBCASE("multiple commands contribute to one mask") {
        Harness h;
        BatchVertex quad[4] = {};
        h.clips.setUIStencilMask(301, 1);
        h.clips.setUIStencilTest(302, 1);
        for (u32 i = 0; i < 3; ++i) {
            auto key = quadKey(i + 1, static_cast<i32>(i));
            key.entity = Entity{i < 2 ? 301u : 302u};
            appendQuad(h.pool, h.list, h.clips, quad, key);
        }
        h.list.finalize(h.pool);
        REQUIRE(h.list.mergedDrawCallCount() == 5);
        CHECK(stencilModeOf(h.list.command(0).state_flags) == GfxStencilMode::Write);
        CHECK(stencilModeOf(h.list.command(1).state_flags) == GfxStencilMode::Write);
        CHECK(stencilModeOf(h.list.command(2).state_flags) == GfxStencilMode::Test);
        CHECK(stencilModeOf(h.list.command(3).state_flags) == GfxStencilMode::Zero);
        CHECK(stencilModeOf(h.list.command(4).state_flags) == GfxStencilMode::Zero);
        CHECK(h.list.command(0).texture_ids[0] == h.list.command(4).texture_ids[0]);
        CHECK(h.list.command(1).texture_ids[0] == h.list.command(3).texture_ids[0]);
        const auto* vertices = reinterpret_cast<const BatchVertex*>(h.pool.vertexData(LayoutId::Batch));
        for (u32 vertex = 0; vertex < 8; ++vertex) CHECK(vertices[vertex].texIndex == 0);
    }
    SUBCASE("all eight stencil planes remain available") {
        Harness h;
        BatchVertex quad[4] = {};
        for (u32 depth = 1; depth <= 255; ++depth) {
            h.clips.setUIStencilMask(depth, static_cast<i32>(depth));
            auto key = quadKey(1, static_cast<i32>(depth));
            key.entity = Entity{depth};
            appendQuad(h.pool, h.list, h.clips, quad, key);
        }
        h.clips.setUIStencilTest(256, 255);
        auto key = quadKey(1, 256);
        key.entity = Entity{256};
        appendQuad(h.pool, h.list, h.clips, quad, key);
        h.list.finalize(h.pool);
        REQUIRE(h.list.mergedDrawCallCount() == 511);
        CHECK(h.list.command(254).stencil_ref == 254);
        CHECK(h.list.command(255).stencil_ref == 255);
        CHECK(stencilModeOf(h.list.command(256).state_flags) == GfxStencilMode::Decrement);
        CHECK(h.list.command(256).stencil_ref == 255);
        CHECK(stencilModeOf(h.list.command(510).state_flags) == GfxStencilMode::Zero);
    }
    SUBCASE("missing mask geometry does not expose stale stencil values") {
        Harness h;
        BatchVertex quad[4] = {};
        h.clips.setUIStencilTest(401, 1);
        auto key = quadKey(1);
        key.entity = Entity{401};
        appendQuad(h.pool, h.list, h.clips, quad, key);
        h.list.finalize(h.pool);
        CHECK(h.list.mergedDrawCallCount() == 0);
    }
    SUBCASE("shared stencil capacity clips overflow instead of aliasing") {
        ClipState clips;
        clips.setUIStencilMask(501, 254);
        clips.setUIStencilTest(502, 255);
        clips.reserveSpriteStencilReferences(1);
        CHECK(clips.getEntry(501)->stencil_ref == 255);
        CHECK_FALSE(clips.isEmptyScissor(Entity{501}));
        CHECK(clips.isEmptyScissor(Entity{502}));
    }
}

// Where the guarantee stops. Nothing the engine emits puts a mask and its content
// on one layer; a caller reaching for renderer_setEntityStencilMask directly can.
TEST_CASE("stencil: on one layer, material — not submission or depth — decides") {
    Harness h;
    BatchVertex quad[4] = {};
    Entity a{31}, b{32};

    BatchDrawKey writer = quadKey(1, /*layer=*/1000);
    writer.entity = a;
    writer.materialId = 90000;
    h.clips.setStencilMask(a.id(), 1);

    BatchDrawKey tester = quadKey(2, /*layer=*/1000);
    tester.entity = b;
    tester.materialId = 1;
    h.clips.setStencilTest(b.id(), 1);

    appendQuad(h.pool, h.list, h.clips, quad, writer);
    appendQuad(h.pool, h.list, h.clips, quad, tester);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    // The lower material wins, so the test lands FIRST — the mask is written after
    // the thing it was supposed to clip.
    CHECK((h.list.command(0).state_flags & CMD_STATE_STENCIL_TEST) != 0);
    CHECK((h.list.command(1).state_flags & CMD_STATE_STENCIL_WRITE) != 0);
}

// ─── Blended depth ordering ──────────────────────────────────────────────────
// A blended draw composites onto what is already there, so back-to-front IS the
// result. Material may not outrank it — batching is the thing that yields.

TEST_CASE("transparent: back-to-front holds across materials") {
    Harness h;
    BatchVertex quad[4] = {};

    // Camera looks down -z, so larger z is nearer and must land last.
    BatchDrawKey nearer = quadKey(1, /*layer=*/3);
    nearer.materialId = 1;          // lowest material — would have sorted first
    nearer.depth = 50.0f;

    BatchDrawKey middle = quadKey(2, /*layer=*/3);
    middle.materialId = 90000;
    middle.depth = 0.0f;

    BatchDrawKey farther = quadKey(3, /*layer=*/3);
    farther.materialId = 500;
    farther.depth = -50.0f;

    appendQuad(h.pool, h.list, h.clips, quad, nearer);
    appendQuad(h.pool, h.list, h.clips, quad, middle);
    appendQuad(h.pool, h.list, h.clips, quad, farther);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 3);
    CHECK(h.list.command(0).texture_ids[0] == 3);  // far
    CHECK(h.list.command(1).texture_ids[0] == 2);  // middle
    CHECK(h.list.command(2).texture_ids[0] == 1);  // near
}

TEST_CASE("transparent: equal depth still groups by material for the merge") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey a1 = quadKey(1, 3); a1.materialId = 7; a1.depth = 0.0f;
    BatchDrawKey b = quadKey(2, 3);  b.materialId = 8;  b.depth = 0.0f;
    // The same texture as a1: a material run carries one texture (its shader reads
    // slot 0 alone), so this pins the grouping, not a cross-texture merge.
    BatchDrawKey a2 = quadKey(1, 3); a2.materialId = 7; a2.depth = 0.0f;

    // Submitted adjacent so their index ranges stay contiguous — the merge needs
    // that as well as adjacency after the sort.
    appendQuad(h.pool, h.list, h.clips, quad, a1);
    appendQuad(h.pool, h.list, h.clips, quad, a2);
    appendQuad(h.pool, h.list, h.clips, quad, b);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).material_id == 7);
    CHECK(h.list.command(1).material_id == 8);
}

TEST_CASE("opaque: material still outranks depth, since order cannot change the result") {
    Harness h;
    BatchVertex quad[4] = {};

    BatchDrawKey a1 = quadKey(1, 3); a1.stage = RenderStage::Opaque;
    a1.blend = BlendMode::None; a1.materialId = 7; a1.depth = 100.0f;
    BatchDrawKey b = quadKey(2, 3);  b.stage = RenderStage::Opaque;
    b.blend = BlendMode::None;  b.materialId = 8;  b.depth = 0.0f;
    BatchDrawKey a2 = quadKey(1, 3); a2.stage = RenderStage::Opaque;  // a1's texture: see above
    a2.blend = BlendMode::None; a2.materialId = 7; a2.depth = -100.0f;

    appendQuad(h.pool, h.list, h.clips, quad, a1);
    appendQuad(h.pool, h.list, h.clips, quad, a2);
    appendQuad(h.pool, h.list, h.clips, quad, b);
    h.list.finalize(h.pool);

    // Both material-7 draws coalesce despite straddling material 8 in depth.
    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).material_id == 7);
    CHECK(h.list.command(1).material_id == 8);
}

// 20 bits is sign + exponent + 11 mantissa bits, so the step is ~2^-11 of the
// exponent's range: about 0.004 around z=10. Closer than that shares a key and
// keeps submission order, which is the quantization talking, not a rule.
TEST_CASE("transparent: sorted index runs preserve distinct depth keys and quantized ties") {
    Harness h;
    BatchVertex quad[4] = {};
    // No material: the two textures are what tells the draws apart in the merged
    // run, and a material run keeps to one texture.

    BatchDrawKey nearer = quadKey(1, 3); nearer.depth = 10.01f;
    BatchDrawKey farther = quadKey(2, 3); farther.depth = 10.00f;
    appendQuad(h.pool, h.list, h.clips, quad, nearer);
    appendQuad(h.pool, h.list, h.clips, quad, farther);
    CHECK(h.list.command(1).sort_key < h.list.command(0).sort_key);
    const auto firstKey = h.list.command(1).sort_key;
    const auto lastKey = h.list.command(0).sort_key;
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 1);
    CHECK(h.list.command(0).texture_ids[0] == 2);
    CHECK(h.list.command(0).texture_ids[1] == 1);
    u64 lo = 0, hi = 0;
    REQUIRE(h.list.finalizedSortKeyRange(lo, hi));
    CHECK(lo == firstKey);
    CHECK(hi == lastKey);
    const auto* sorted = h.pool.indexData(LayoutId::Batch) + h.list.command(0).index_offset;
    CHECK(sorted[0] == 4);
    CHECK(sorted[6] == 0);

    Harness fine;
    BatchDrawKey a = quadKey(1, 3); a.depth = 10.001f;
    BatchDrawKey b = quadKey(2, 3); b.depth = 10.000f;
    appendQuad(fine.pool, fine.list, fine.clips, quad, a);
    appendQuad(fine.pool, fine.list, fine.clips, quad, b);
    CHECK(fine.list.command(0).sort_key == fine.list.command(1).sort_key);
    fine.list.finalize(fine.pool);
    CHECK(fine.list.mergedDrawCallCount() == 1);
    const auto* tied = fine.pool.indexData(LayoutId::Batch) + fine.list.command(0).index_offset;
    CHECK(tied[0] == 0);
    CHECK(tied[6] == 4);
}

// ─── Transient buffer growth ─────────────────────────────────────────────────
// A workload creeping upward each frame must not reallocate the GPU buffer every
// frame. The staging vectors double, and the GPU capacity follows them.

TEST_CASE("batch quads keep their indices through mixed geometry and device recovery") {
    Harness h;
    BatchVertex quads[8]{};
    const auto key = quadKey(42);
    const auto verifyQuads = [&](bool triangle, u32 firstUploadedIndex) {
        h.pool.beginFrame();
        h.list.clear();
        appendQuad(h.pool, h.list, h.clips, quads, key);
        const u32 indices[] = {2, 1, 0};
        if (triangle) appendIndexedBatch(h.pool, h.list, h.clips, quads, 3, indices, 3, key);
        appendQuads(h.pool, h.list, h.clips, quads, 2, key);

        std::vector<u32> expected{0, 1, 2, 2, 3, 0};
        if (triangle) expected.insert(expected.end(), {6, 5, 4});
        const u32 base = triangle ? 7 : 4;
        expected.insert(expected.end(), {base, base + 1, base + 2, base + 2, base + 3, base,
            base + 4, base + 5, base + 6, base + 6, base + 7, base + 4});
        const auto* data = h.pool.indexData(LayoutId::Batch);
        REQUIRE(h.pool.indicesUsed(LayoutId::Batch) == expected.size());
        CHECK(std::equal(expected.begin(), expected.end(), data));
        const int updates = h.device.updateBufferCalls;
        h.pool.upload();
        if (firstUploadedIndex == expected.size()) {
            CHECK(h.device.updateBufferCalls == updates + 1);   // vertices only
        } else {
            CHECK(h.device.updateBufferCalls == updates + 2);
            const usize bytes = (expected.size() - firstUploadedIndex) * sizeof(u32);
            CHECK(h.device.lastUpdateOffset == firstUploadedIndex * sizeof(u32));
            REQUIRE(h.device.lastUpdateData.size() == bytes);
            CHECK(std::memcmp(h.device.lastUpdateData.data(), expected.data() + firstUploadedIndex, bytes) == 0);
        }
    };
    verifyQuads(false, 0);
    verifyQuads(false, 18);
    verifyQuads(true, 6);
    verifyQuads(false, 6);
    h.device.notifyDeviceLost(GfxDeviceLostReason::ContextLost, "test");
    REQUIRE(h.device.recoverDevice());
    verifyQuads(false, 0);
}

TEST_CASE("storage: idle streams allocate nothing and used streams survive recovery") {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    pool.init(4096, 1024);
    CHECK(device.createBufferCalls == 0);
    CHECK(device.estimatedGpuBytes() == 0);
    for (auto layout : {LayoutId::Batch, LayoutId::Shape, LayoutId::Sky, LayoutId::ParticleInstance}) {
        CHECK(pool.layoutHandle(layout) != VertexLayoutHandle::Invalid);
        CHECK(pool.vertexStride(layout) > 0);
        CHECK(pool.vertexBuffer(layout) == BufferHandle::Invalid);
    }
    pool.allocVertices(LayoutId::Batch, 0);
    pool.allocIndices(LayoutId::Shape, 0);
    pool.upload();
    CHECK(device.createBufferCalls == 0);
    BatchVertex vertices[4] = {};
    const u32 indices[6] = {0, 1, 2, 2, 3, 0};
    pool.appendVertices(LayoutId::Batch, vertices, sizeof(vertices));
    pool.appendIndices(LayoutId::Batch, indices, 6);
    pool.upload();
    CHECK(device.createBufferCalls == 2);
    CHECK(device.estimatedGpuBytes() == 8192);
    const auto batch = pool.vertexBuffer(LayoutId::Batch);
    pool.beginFrame();
    pool.appendVertices(LayoutId::Batch, vertices, sizeof(vertices));
    pool.upload();
    CHECK(device.createBufferCalls == 2);
    CHECK(pool.vertexBuffer(LayoutId::Batch) == batch);
    std::vector<u8> particle(PARTICLE_INSTANCE_STRIDE);
    pool.appendVertices(LayoutId::ParticleInstance, particle.data(), PARTICLE_INSTANCE_STRIDE);
    pool.upload();
    CHECK(device.createBufferCalls == 5);
    CHECK(device.estimatedGpuBytes() == 8192 + 4096 + 64 + 24);
    CHECK(pool.vertexBuffer(LayoutId::Sky) == BufferHandle::Invalid);
    CHECK(pool.vertexBuffer(LayoutId::Shape) == BufferHandle::Invalid);
    const auto storage = device.estimatedGpuBytes();
    device.notifyDeviceLost(GfxDeviceLostReason::ContextLost, "test");
    CHECK(device.estimatedGpuBytes() == 0);
    REQUIRE(device.recoverDevice());
    CHECK(device.estimatedGpuBytes() == storage);
    CHECK(pool.vertexBuffer(LayoutId::Batch) == batch);
    pool.upload();
    pool.shutdown();
    CHECK(device.estimatedGpuBytes() == 0);
    pool.init(4096, 1024);
    CHECK(device.estimatedGpuBytes() == 0);
    pool.shutdown();
}

TEST_CASE("mesh instance rows upload changed bytes and resend them after recovery") {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    pool.init(4096, 1024);
    constexpr u32 rowBytes = MESH_INSTANCE_TEXTURE_WIDTH * 16;
    std::vector<u8> data(4 * rowBytes);
    const auto upload = [&](u32 rows) {
        pool.beginFrame();
        pool.appendVertices(LayoutId::MeshInstance, data.data(), rows * rowBytes);
        pool.upload();
    };

    upload(4);
    REQUIRE(pool.instanceTexture() != TextureHandle::Invalid);
    upload(4);
    CHECK(device.updateTextureCalls == 0);

    data[2 * rowBytes - 1] = 1;
    data[2 * rowBytes] = 2;
    upload(4);
    REQUIRE(device.updateTextureCalls == 1);
    CHECK(device.lastTextureUpdate.y == 1);
    CHECK(device.lastTextureUpdate.h == 2);
    upload(2);
    CHECK(device.updateTextureCalls == 1);

    data.back() = 3;
    upload(4);
    REQUIRE(device.updateTextureCalls == 2);
    CHECK(device.lastTextureUpdate.y == 3);
    CHECK(device.lastTextureUpdate.h == 1);

    device.notifyDeviceLost(GfxDeviceLostReason::ContextLost, "test");
    REQUIRE(device.recoverDevice());
    upload(4);
    CHECK(device.updateTextureCalls == 3);
    CHECK(device.lastTextureUpdate.y == 0);
    CHECK(device.lastTextureUpdate.h == 4);
    upload(4);
    CHECK(device.updateTextureCalls == 3);
}

TEST_CASE("mesh instance rows reuse cached records across frames without skipping edits or recovery") {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    pool.init(4096, 1024);
    constexpr u32 rowBytes = MESH_INSTANCE_TEXTURE_WIDTH * 16;
    constexpr u32 cachedRows = 16;
    std::vector<u8> middle(cachedRows * rowBytes);
    std::vector<u8> edge(rowBytes + MESH_INSTANCE_STRIDE);
    for (u32 row = 0; row < cachedRows; ++row) middle[row * rowBytes] = static_cast<u8>(row + 1);
    u64 version = pool.newMeshRecordVersion();
    const auto stage = [&](u32 prefixBytes) {
        pool.beginFrame();
        pool.appendVertices(LayoutId::MeshInstance, edge.data(), prefixBytes);
        const u32 offset = pool.appendCachedMeshRecords(middle.data(), static_cast<u32>(middle.size()), version);
        pool.appendVertices(LayoutId::MeshInstance, edge.data(), rowBytes);
        return offset;
    };
    const auto records = [&] { return std::as_const(pool).vertexData(LayoutId::MeshInstance); };

    stage(rowBytes);
    pool.upload();
    REQUIRE(pool.instanceTexture() != TextureHandle::Invalid);
    stage(rowBytes);
    pool.upload();
    CHECK(device.updateTextureCalls == 0);

    edge[0] = 90;
    stage(rowBytes);
    pool.upload();
    CHECK(device.updateTextureCalls == 2);
    CHECK(device.lastTextureUpdate.y == cachedRows + 1);
    CHECK(device.lastTextureUpdate.h == 1);

    const u32 offset = stage(rowBytes);
    *pool.meshRecordData(offset + rowBytes, 1) = 96;
    pool.upload();
    CHECK(device.updateTextureCalls == 3);
    CHECK(device.lastTextureUpdate.y == 2);
    stage(rowBytes);
    CHECK(records()[2 * rowBytes] == 2);
    pool.upload();
    CHECK(device.updateTextureCalls == 4);

    middle[rowBytes] = 99;
    version = pool.newMeshRecordVersion();
    stage(rowBytes);
    CHECK(records()[2 * rowBytes] == 99);
    pool.upload();
    CHECK(device.updateTextureCalls == 5);
    CHECK(device.lastTextureUpdate.y == 2);

    const u32 shifted = stage(rowBytes + MESH_INSTANCE_STRIDE);
    CHECK(std::memcmp(records() + shifted, middle.data(), middle.size()) == 0);
    const auto texture = pool.instanceTexture();
    pool.upload();
    CHECK(pool.instanceTexture() != texture);

    const int calls = device.updateTextureCalls;
    device.notifyDeviceLost(GfxDeviceLostReason::ContextLost, "test");
    REQUIRE(device.recoverDevice());
    stage(rowBytes + MESH_INSTANCE_STRIDE);
    pool.upload();
    CHECK(device.updateTextureCalls == calls + 1);
    CHECK(device.lastTextureUpdate.y == 0);
    CHECK(device.lastTextureUpdate.h == cachedRows + 3);
}

TEST_CASE("mesh instance full uploads preserve staging and detect subsequent edits") {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    pool.init(4096, 1024);
    constexpr u32 rowBytes = MESH_INSTANCE_TEXTURE_WIDTH * 16;
    std::vector<u8> records(3 * rowBytes, 1);
    const auto stage = [&](u8 value) {
        pool.beginFrame();
        std::fill(records.begin(), records.end(), value);
        u32 offset = 42;
        auto* dst = pool.allocMeshRecords(static_cast<u32>(records.size()), offset);
        CHECK(offset == 0);
        std::memcpy(dst, records.data(), records.size());
        pool.upload(/*meshStagingSealed=*/true);
    };
    stage(1);
    stage(2);
    const int full = device.updateTextureCalls;
    CHECK(device.lastTextureUpdate.y == 0);
    CHECK(device.lastTextureUpdate.h == 3);
    const auto* staging = std::as_const(pool).vertexData(LayoutId::MeshInstance);
    CHECK(std::memcmp(staging, records.data(), records.size()) == 0);
    pool.upload();
    CHECK(device.updateTextureCalls == full);

    *pool.meshRecordData(rowBytes, 1) = 3;
    pool.upload();
    CHECK(device.updateTextureCalls == full + 1);
    CHECK(device.lastTextureUpdate.y == 1);
    CHECK(device.lastTextureUpdate.h == 1);

    stage(4);
    const auto* uploaded = std::as_const(pool).vertexData(LayoutId::MeshInstance);
    stage(4);
    CHECK(std::as_const(pool).vertexData(LayoutId::MeshInstance) != uploaded);
    CHECK(device.updateTextureCalls == full + 2);
    stage(5);
    const int beforeRecovery = device.updateTextureCalls;
    device.notifyDeviceLost(GfxDeviceLostReason::ContextLost, "test");
    REQUIRE(device.recoverDevice());
    pool.upload();
    CHECK(device.updateTextureCalls == beforeRecovery + 1);
    CHECK(device.lastTextureUpdate.h == 3);

    auto* writable = pool.meshRecordData(0, 3 * rowBytes);
    std::memset(writable, 6, 3 * rowBytes);
    pool.upload();
    const int unsealed = device.updateTextureCalls;
    writable[rowBytes] = 7;
    pool.upload();
    CHECK(device.updateTextureCalls == unsealed + 1);
    CHECK(device.lastTextureUpdate.y == 1);
    CHECK(device.lastTextureUpdate.h == 1);

    pool.beginFrame();
    std::fill(records.begin(), records.end(), 6);
    std::fill_n(records.begin(), 2 * rowBytes, 8);
    pool.appendVertices(LayoutId::MeshInstance, records.data(), 2 * rowBytes);
    pool.upload(/*meshStagingSealed=*/true);
    const int smaller = device.updateTextureCalls;
    pool.beginFrame();
    pool.appendVertices(LayoutId::MeshInstance, records.data(), static_cast<u32>(records.size()));
    pool.upload(/*meshStagingSealed=*/true);
    CHECK(device.updateTextureCalls == smaller);

    pool.beginFrame();
    const u32 prefixBytes = static_cast<u32>(records.size()) - 1;
    u32 prefixOffset = 0;
    auto* prefix = pool.allocMeshRecords(prefixBytes, prefixOffset);
    std::memset(prefix, 9, prefixBytes);
    pool.upload(/*meshStagingSealed=*/true);
    const int beforeAppend = device.updateTextureCalls;
    u32 tailOffset = 0;
    auto* tail = pool.allocMeshRecords(1, tailOffset);
    CHECK(tailOffset == prefixBytes);
    *tail = 10;
    pool.upload();
    CHECK(device.updateTextureCalls == beforeAppend + 1);
    CHECK(device.lastTextureUpdate.y == 2);
    CHECK(device.lastTextureUpdate.h == 1);
    pool.shutdown();
}

TEST_CASE("selected mesh rows follow source edits, index order, and staging writes") {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    pool.init(4096, 1024);
    constexpr u32 rowBytes = MESH_INSTANCE_TEXTURE_WIDTH * 16;
    constexpr u32 rowRecords = rowBytes / MESH_INSTANCE_STRIDE;
    std::vector<u32> order(3 * rowRecords);
    std::vector<u8> source(order.size() * 2 * MESH_INSTANCE_STRIDE);
    for (u32 i = 0; i < order.size(); ++i) {
        order[i] = 2 * i;
        std::memcpy(source.data() + static_cast<usize>(order[i]) * MESH_INSTANCE_STRIDE, &i, sizeof(i));
    }
    auto version = pool.newMeshRecordVersion();
    const auto stage = [&](u32 prefix = 0) {
        pool.beginFrame();
        std::vector<u8> edge(prefix, 37);
        if (prefix) pool.appendVertices(LayoutId::MeshInstance, edge.data(), prefix);
        CHECK(pool.appendSelectedMeshRecords(source.data(), order, version) == prefix);
        const auto* bytes = std::as_const(pool).vertexData(LayoutId::MeshInstance);
        for (u32 i = 0; i < order.size(); ++i) {
            CHECK(std::memcmp(bytes + prefix + i * MESH_INSTANCE_STRIDE,
                              source.data() + order[i] * MESH_INSTANCE_STRIDE, MESH_INSTANCE_STRIDE) == 0);
        }
        pool.upload();
    };
    stage();
    const int initialUpdates = device.updateTextureCalls;
    stage();
    CHECK(device.updateTextureCalls == initialUpdates);

    order[rowRecords + 1] += 1;
    stage();
    CHECK(device.updateTextureCalls == initialUpdates + 1);
    CHECK(device.lastTextureUpdate.y == 1);
    CHECK(device.lastTextureUpdate.h == 1);

    source[order[2 * rowRecords] * MESH_INSTANCE_STRIDE] ^= 255;
    version = pool.newMeshRecordVersion();
    stage();
    CHECK(device.lastTextureUpdate.y == 2);
    CHECK(device.lastTextureUpdate.h == 1);

    *pool.meshRecordData(rowBytes, 1) ^= 255;
    pool.upload();
    const int overwritten = device.updateTextureCalls;
    stage();
    CHECK(device.updateTextureCalls == overwritten + 1);
    CHECK(device.lastTextureUpdate.y == 1);

    // A row shared across draw batches is copied with the other partial edges.
    stage(MESH_INSTANCE_STRIDE);
    stage(MESH_INSTANCE_STRIDE);
    const int beforeRecovery = device.updateTextureCalls;
    device.notifyDeviceLost(GfxDeviceLostReason::ContextLost, "test");
    REQUIRE(device.recoverDevice());
    stage(MESH_INSTANCE_STRIDE);
    CHECK(device.updateTextureCalls == beforeRecovery + 1);
    CHECK(device.lastTextureUpdate.y == 0);
    CHECK(device.lastTextureUpdate.h == 4);
    pool.shutdown();
}

TEST_CASE("growth: a slowly rising workload reallocates a handful of times, not per frame") {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    pool.init(/*initialVertexBytes=*/4096, /*initialIndexCount=*/1024);

    const int FRAMES = 200;
    for (int f = 0; f < FRAMES; ++f) {
        pool.beginFrame();
        // Each frame asks for a little more than the last.
        const u32 quads = 64 + static_cast<u32>(f) * 8;
        BatchVertex quad[4] = {};
        for (u32 i = 0; i < quads; ++i) {
            pool.appendVertices(LayoutId::Batch, quad, sizeof(quad));
        }
        pool.upload();
    }

    // Doubling from 4KB, the whole run needs a bounded number of reallocations —
    // one per doubling per stream, not one per frame.
    CHECK(device.resizeBufferCalls < 32);
    CHECK(device.resizeBufferCalls > 0);   // it did have to grow
}

TEST_CASE("growth: a steady workload inside capacity never reallocates") {
    MockGfxDevice device;
    TransientBufferPool pool{device};
    pool.init(/*initialVertexBytes=*/1024 * 1024, /*initialIndexCount=*/64 * 1024);
    const int before = device.resizeBufferCalls;

    BatchVertex quad[4] = {};
    for (int f = 0; f < 100; ++f) {
        pool.beginFrame();
        for (int i = 0; i < 100; ++i) pool.appendVertices(LayoutId::Batch, quad, sizeof(quad));
        pool.upload();
    }
    CHECK_EQ(device.resizeBufferCalls, before);
}

// ============================================================================
// SortingGroup — the resolution pushBatchDraw does, asserted through the frame.
// The key's own field layout is test_sort_key's; what these hold is that the draw
// path ASKS the group rather than the member, everywhere a layer is consulted.
// ============================================================================

// The promise a per-sprite order cannot make. Two members straddle an outsider's
// order, and the outsider still may not come between them.
TEST_CASE("group: an outsider cannot be drawn between two members") {
    Harness h;
    h.list.setSortingGroup(11, {/*layer=*/3, /*order=*/5, false, 0});
    h.list.setSortingGroup(12, {/*layer=*/3, /*order=*/5, false, 0});
    BatchVertex quad[4] = {};

    BatchDrawKey low = quadKey(1, /*layer=*/9);   // the member's own layer is ignored
    low.order = -100;
    low.entity = Entity(11);
    BatchDrawKey high = quadKey(3, /*layer=*/9);
    high.order = 100;
    high.entity = Entity(12);
    // Ungrouped, and stated BETWEEN what the two members state for themselves. Sorting
    // by the member's own order — the pre-group behaviour — puts it in the middle.
    BatchDrawKey outsider = quadKey(2, /*layer=*/3);
    outsider.order = 6;
    outsider.shaderId = 8;

    appendQuad(h.pool, h.list, h.clips, quad, low);
    appendQuad(h.pool, h.list, h.clips, quad, outsider);
    appendQuad(h.pool, h.list, h.clips, quad, high);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    // The two members adjacent and in their stated order, the outsider clear of both.
    CHECK(h.list.command(0).texture_ids[0] == 1);
    CHECK(h.list.command(0).texture_ids[1] == 3);
    CHECK(h.list.command(1).texture_ids[0] == 2);
    const auto* indices = h.pool.indexData(LayoutId::Batch) + h.list.command(0).index_offset;
    CHECK(indices[0] == 0);
    CHECK(indices[6] == 8);
    const auto members = h.list.runEntities(0);
    REQUIRE(members.size() == 2);
    CHECK(members[0] == Entity(11));
    CHECK(members[1] == Entity(12));
}

// Everything derived from a layer has to come from the GROUP's layer. A member whose
// own layer is y-sorted, in a group whose layer is not, must not y-sort.
TEST_CASE("group: the layer's rule is the group's, not the member's") {
    Harness h;
    h.list.setYSortMask(1u << 4);
    h.list.setSortingGroup(21, {/*layer=*/6, 0, false, 0});
    h.list.setSortingGroup(22, {/*layer=*/6, 0, false, 0});
    BatchVertex quad[4] = {};

    // The two rules must DISAGREE or this passes whichever ran. A stated order cannot make
    // them — it outranks both — so the orders are equal and depth and world Y are set to
    // opposite conclusions.
    BatchDrawKey backY = quadKey(1, /*layer=*/4);
    backY.y = -100.0f;      // y-sort: lower Y draws LAST
    backY.depth = -100.0f;  // painter: further draws FIRST
    backY.entity = Entity(21);
    BatchDrawKey frontY = quadKey(2, /*layer=*/4);
    frontY.y = 100.0f;
    frontY.depth = 100.0f;
    frontY.shaderId = 8;
    frontY.entity = Entity(22);

    appendQuad(h.pool, h.list, h.clips, quad, backY);
    appendQuad(h.pool, h.list, h.clips, quad, frontY);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    // The group's layer is painter-ordered, so depth decides: y-sort would have
    // reversed exactly this pair.
    CHECK(h.list.command(0).texture_ids[0] == 1);
    CHECK(h.list.command(1).texture_ids[0] == 2);
}

// A group's members answer the camera's culling mask on the group's layer too —
// otherwise half a character disappears when a camera drops the layer it was rigged in.
TEST_CASE("group: culling reads the group's layer") {
    Harness h;
    h.list.setCullingMask(1u << 6);  // the group's layer only
    h.list.setSortingGroup(31, {/*layer=*/6, 0, false, 0});
    BatchVertex quad[4] = {};

    BatchDrawKey member = quadKey(1, /*layer=*/4);  // a layer this camera does not draw
    member.entity = Entity(31);
    BatchDrawKey ungrouped = quadKey(2, /*layer=*/4);

    appendQuad(h.pool, h.list, h.clips, quad, member);
    appendQuad(h.pool, h.list, h.clips, quad, ungrouped);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 1);
    CHECK(h.list.command(0).texture_ids[0] == 1);
}

// A nested group is one block: its contents share the block's order and do not
// interleave with a sibling of the block, whatever they state for themselves.
TEST_CASE("group: a nested group's contents stay one block") {
    Harness h;
    h.list.setSortingGroup(41, {/*layer=*/3, 0, /*blockOrder=*/true, /*block=*/0});
    h.list.setSortingGroup(42, {/*layer=*/3, 0, /*blockOrder=*/true, /*block=*/0});
    h.list.setSortingGroup(43, {/*layer=*/3, 0, false, 0});
    BatchVertex quad[4] = {};

    // Two members of the inner block, stated far apart, and a sibling of the block
    // whose own order sits between those two statements.
    BatchDrawKey blockLow = quadKey(1, 3);
    blockLow.order = -50;
    blockLow.entity = Entity(41);
    BatchDrawKey sibling = quadKey(2, 3);
    sibling.order = 1;
    sibling.shaderId = 8;
    sibling.entity = Entity(43);
    BatchDrawKey blockHigh = quadKey(3, 3);
    blockHigh.order = 50;
    blockHigh.entity = Entity(42);

    appendQuad(h.pool, h.list, h.clips, quad, blockLow);
    appendQuad(h.pool, h.list, h.clips, quad, sibling);
    appendQuad(h.pool, h.list, h.clips, quad, blockHigh);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(1).texture_ids[0] == 2);  // the sibling is above the whole block
    const auto* indices = h.pool.indexData(LayoutId::Batch) + h.list.command(0).index_offset;
    CHECK(indices[0] == 0);
    CHECK(indices[6] == 8);
    const auto members = h.list.runEntities(0);
    REQUIRE(members.size() == 2);
    CHECK(members[0] == Entity(41));
    CHECK(members[1] == Entity(42));
}

// A group that is not there changes nothing — the field that decides is the table,
// not the presence of the component elsewhere in the scene.
TEST_CASE("group: an ungrouped draw is unaffected by another entity's group") {
    Harness h;
    h.list.setSortingGroup(51, {/*layer=*/0, /*order=*/100, false, 0});
    BatchVertex quad[4] = {};

    BatchDrawKey a = quadKey(1, /*layer=*/2);
    BatchDrawKey b = quadKey(2, /*layer=*/1);
    b.shaderId = 8;

    appendQuad(h.pool, h.list, h.clips, quad, a);
    appendQuad(h.pool, h.list, h.clips, quad, b);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK(h.list.command(0).texture_ids[0] == 2);
    CHECK(h.list.command(1).texture_ids[0] == 1);
}

// A sprite cut to the inside of a mask and one cut to the outside of the SAME mask differ
// only in a state flag. Merged, one of them would be drawn with the other's stencil compare
// — the hole and the window are the same picture then.
TEST_CASE("stencil: inside and outside of one mask are different draws") {
    Harness h;
    h.clips.setStencilTest(61, 1);
    h.clips.setStencilTestOutside(62, 1);
    BatchVertex quad[4] = {};

    BatchDrawKey inside = quadKey(1, /*layer=*/2);
    inside.entity = Entity(61);
    BatchDrawKey outside = quadKey(1, /*layer=*/2);
    outside.entity = Entity(62);

    appendQuad(h.pool, h.list, h.clips, quad, inside);
    appendQuad(h.pool, h.list, h.clips, quad, outside);
    h.list.finalize(h.pool);

    REQUIRE(h.list.mergedDrawCallCount() == 2);
    CHECK((h.list.command(0).state_flags & CMD_STATE_STENCIL_OUT) == 0);
    CHECK((h.list.command(1).state_flags & CMD_STATE_STENCIL_OUT) != 0);
}

// Setting one mode must clear the other, or a sprite switched from outside to inside keeps
// both flags and reads as outside forever.
TEST_CASE("stencil: the two test modes are exclusive on one entity") {
    ClipState clips;
    clips.setStencilTestOutside(70, 3);
    clips.setStencilTest(70, 3);
    DrawCommand cmd{};
    clips.applyTo(Entity(70), cmd);
    CHECK((cmd.state_flags & CMD_STATE_STENCIL_TEST) != 0);
    CHECK((cmd.state_flags & CMD_STATE_STENCIL_OUT) == 0);

    clips.setStencilTestOutside(70, 3);
    DrawCommand back{};
    clips.applyTo(Entity(70), back);
    CHECK((back.state_flags & CMD_STATE_STENCIL_OUT) != 0);
}
