// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "../renderer/MockGfxDevice.hpp"
#include "esengine/resource/ResourceManager.hpp"
#include "esengine/renderer/store/MaterialStore.hpp"
#include "esengine/renderer/rhi/Shader.hpp"
#include "esengine/renderer/rhi/Texture.hpp"
#include "esengine/resource/ShaderParser.hpp"
#include "esengine/core/Log.hpp"
#include <cstdio>
using namespace esengine;
static int failures = 0;
#define CHECK(c, m) do { if (!(c)) { std::printf("FAIL: %s\n", m); ++failures; } else std::printf("ok: %s\n", m); } while (0)
static const char* source = R"(#pragma shader "Lifetime"
#pragma version 300 es
#pragma domain Unlit
#pragma fragment
precision mediump float;
in vec4 v_color;
out vec4 fragColor;
void main() { fragColor = v_color; }
#pragma end
)";
int main() {
    for (const bool outlineFirst : {true, false}) {
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        MaterialStore store; store.setDevice(&device); store.setResourceManager(&rm);
        const auto shader = rm.createShader("vertex", "fragment", false);
        const std::string outlineSource = R"(#pragma shader "Outline and blend"
#pragma version 300 es
#pragma domain Unlit
#pragma fragment
precision mediump float;
out vec4 fragColor;
void main() {
#ifdef ES_OUTLINE_PASS
    fragColor = vec4(1.0, 0.0, 0.0, 1.0);
#else
    fragColor = vec4(0.0, 0.0, 1.0, 0.5);
#endif
}
#pragma end
)";
        store.rememberSource(shader, outlineSource, "");
        MaterialRecord material; material.shaderRef = shader; store.define(1, material);

        const u32 main = store.meshProgram(1, rm, true);
        const auto buildOutline = [&] {
            return store.meshProgram(1, rm, true, false, false, false, false,
                                     false, false, false, false, true, true);
        };
        u32 outline = outlineFirst ? buildOutline() : 0;
        const u32 blended = store.premultipliedOutputProgram(main);
        if (!outlineFirst) outline = buildOutline();
        CHECK(main && outline && outline != main, "the outline has its own mesh program");
        CHECK(blended && blended != main && blended != outline, "multiply blending never reuses the outline program");
        CHECK(store.premultipliedOutputProgram(main) == blended, "subsequent blended draws reuse their own program");
        store.clear(); rm.releaseShader(shader); rm.shutdown();
    }
    {
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        MaterialStore store; store.setDevice(&device); store.setResourceManager(&rm);
        const std::string depthSource = R"(#pragma shader "Optional depth"
#pragma version 300 es
#pragma domain Unlit
#pragma feature ES_LOG_SCENE_DEPTH
#pragma fragment
precision highp float;
out vec4 fragColor;
void main() {
#ifdef ES_LOG_SCENE_DEPTH
    gl_FragDepth = gl_FragCoord.z;
#endif
    fragColor = vec4(1.0);
}
#pragma end
)";
        const auto plain = rm.createShader("vertex", "plain fragment", false);
        const auto withDepth = rm.createShader("vertex", "depth fragment", false);
        store.rememberSource(plain, depthSource, "");
        store.rememberSource(withDepth, depthSource, "ES_LOG_SCENE_DEPTH");
        MaterialRecord a; a.shaderRef = plain; store.define(1, a);
        MaterialRecord b; b.shaderRef = withDepth; store.define(2, b);
        const u32 plainProgram = store.meshProgram(1, rm);
        const u32 depthProgram = store.meshProgram(2, rm);
        CHECK(plainProgram && !store.writesFragmentDepth(1, plainProgram), "the ordinary variant keeps the depth prepass");
        CHECK(depthProgram && store.writesFragmentDepth(2, depthProgram), "the active depth variant writes its own depth");
        store.clear(); rm.releaseShader(plain); rm.releaseShader(withDepth); rm.shutdown();
    }
    {
        MockGfxDevice device;
        resource::ResourceManager rm;
        rm.init(device);
        MaterialStore store;
        store.setDevice(&device);
        store.setResourceManager(&rm);
        const auto shader = rm.createShader("vertex", "fragment", false);
        MaterialUniformLayout layout;
        layout.textures = {{"u_sceneColor", 8}, {"u_screenColor", 9}, {"u_sceneDepthMap", 10}, {"u_detail", 11}};
        store.registerLayout(shader, layout);
        MaterialRecord record;
        record.shaderRef = shader;
        store.define(1, record);
        store.setBuiltinDefaults(TextureHandle{100}, {}, {}, {});
        store.setSceneColor(TextureHandle{101});
        store.setScreenColor(TextureHandle{102});
        store.setSceneDepth(TextureHandle{103});
        using Binding = std::pair<u32, TextureHandle>;
        const auto checkBindings = [&](u32 mask, std::vector<Binding> expected, const char* message) {
            device.bindLog.clear();
            store.bindForDraw(1, mask);
            CHECK(device.bindLog == expected, message);
        };
        checkBindings(~0u, {{8, TextureHandle{101}}, {9, TextureHandle{102}}, {10, TextureHandle{103}}, {11, TextureHandle{100}}},
                      "the three frame textures and the declared default go to their own units");
        const u8 white[] = {255, 255, 255, 255};
        const auto tex = rm.createTexture(resource::ResourceContent::Retained, 1, 1, ConstSpan<u8>{white, 4}, TextureFormat::RGBA8);
        const auto* resolved = rm.getTexture(tex);
        CHECK(resolved != nullptr, "the material override has a live texture");
        if (resolved) {
            const auto handle = resolved->handle();
            store.setTexture(1, "u_sceneColor", tex);
            checkBindings(1u << 8, {{8, handle}}, "an explicit live texture wins and unsampled units are skipped");
            rm.releaseTexture(tex);
            checkBindings(1u << 8, {{8, TextureHandle{101}}}, "a retired override falls back to the current scene capture");
        }
        store.setSceneDepth(TextureHandle{104});
        checkBindings(1u << 10, {{10, TextureHandle{104}}}, "the next draw reads the new scene-depth capture");
        layout.textures[0].name = "u_detail2";
        store.registerLayout(shader, layout);
        checkBindings(1u << 8, {{8, TextureHandle{100}}}, "reregistering a layout updates the frame input at each unit");
        store.undefine(1);
        checkBindings(~0u, {}, "a retired material binds nothing");
    }

    {
        MockGfxDevice device;
        resource::ResourceManager rm;
        rm.init(device);
        MaterialStore store;
        store.setDevice(&device);
        store.setResourceManager(&rm);
        const auto shader = rm.createShader("source vertex", "source fragment", false);
        const auto through = rm.createShader("target vertex", "target fragment", false);
        MaterialUniformLayout sourceLayout;
        sourceLayout.textures = {{"u_first", 8}, {"u_high", 14}, {"u_overflow", 3}};
        MaterialUniformLayout throughLayout;
        throughLayout.textures = {{"u_overflow", 10}, {"u_high", 9}, {"u_missing", 12}};
        store.registerLayout(shader, sourceLayout);
        store.registerLayout(through, throughLayout);
        MaterialRecord record;
        record.shaderRef = shader;
        store.define(1, record);
        const u8 pixel[] = {255, 0, 0, 255};
        const auto first = rm.createTexture(resource::ResourceContent::Retained, 1, 1, pixel, TextureFormat::RGBA8);
        const auto second = rm.createTexture(resource::ResourceContent::Retained, 1, 1, pixel, TextureFormat::RGBA8);
        const auto* firstTexture = rm.getTexture(first);
        const auto* secondTexture = rm.getTexture(second);
        CHECK(firstTexture && secondTexture, "both texture overrides resolve");
        if (firstTexture && secondTexture) {
            const auto firstGpu = firstTexture->handle();
            const auto secondGpu = secondTexture->handle();
            const TextureHandle fallback{100};
            store.setBuiltinDefaults(fallback, {}, {}, {});
            store.setTexture(1, "u_high", first);
            store.setTexture(1, "u_overflow", first);
            store.setTexture(1, "u_first", second);
            store.setTexture(1, "u_high", second);
            store.define(1, record);
            using Binding = std::pair<u32, TextureHandle>;
            device.bindLog.clear();
            store.bindForDraw(1);
            const std::vector<Binding> original{{8, secondGpu}, {14, secondGpu}, {3, firstGpu}};
            CHECK(device.bindLog == original, "texture edits resolve by unit without changing shader declaration order");
            device.bindLog.clear();
            CHECK(store.bindThrough(1, through, {}, 0), "a render through another layout succeeds");
            const std::vector<Binding> remapped{{10, firstGpu}, {9, secondGpu}, {12, fallback}};
            CHECK(device.bindLog == remapped, "binding through a shader follows parameter names and uses defaults for missing names");
            store.setTexture(1, "u_overflow", {});
            device.bindLog.clear();
            store.bindForDraw(1, 1u << 3);
            const std::vector<Binding> cleared{{3, fallback}};
            CHECK(device.bindLog == cleared, "clearing an overflow texture uses the current default");
            record.shaderRef = through;
            store.define(1, record);
            device.bindLog.clear();
            store.bindForDraw(1);
            const std::vector<Binding> changed{{10, fallback}, {9, fallback}, {12, fallback}};
            CHECK(device.bindLog == changed, "changing shaders clears the old units");
        }
    }

    {
        MockGfxDevice device;
        MaterialStore store;
        store.setDevice(&device);
        const resource::ShaderHandle shader{1};
        MaterialUniformLayout layout;
        layout.blockSize = 16;
        layout.coverageParam = "u_alphaCutoff";
        layout.tipParam = "u_tip";
        layout.hairShadowParam = "u_hairShadow";
        layout.params = {{"u_alphaCutoff", 0, 1}, {"u_tip", 4, 1}, {"u_transmission", 8, 1}, {"u_hairShadow", 12, 1}};
        layout.params[0].defaults[0] = 0.5f;
        layout.params[1].defaults[0] = 0.25f;
        layout.params[2].defaults[0] = 0.75f;
        layout.params[3].defaults[0] = 0.5f;
        layout.params[3].worldUnits = -1;
        layout.textures.push_back({"u_sceneColor", 8});
        store.registerLayout(shader, layout);
        MaterialRecord material;
        material.shaderRef = shader;
        store.define(1, material);
        const auto beforeUnitChange = store.revisionOf(1);
        store.setWorldUnitsPerMeter(200.0f);
        CHECK(store.revisionOf(1) != beforeUnitChange, "a world-unit change invalidates cached reads of lazy defaults");

        CHECK(store.alphaIsCoverage(1) && store.castsCutoutShadow(1), "default coverage enables the first draw and its shadow path");
        CHECK(store.hasTipPass(1) && store.usesSceneColor(1), "default tip and transmission select their passes before binding");
        CHECK(store.hairShadowDensity(1) == 0.25f, "an unpacked default uses the current world units");
        CHECK(store.find(1)->uboBytes.empty(), "pass selection leaves the uniform block lazy");
        store.bindForDraw(1);
        CHECK(store.alphaIsCoverage(1) && store.hasTipPass(1) && store.usesSceneColor(1) && store.hairShadowDensity(1) == 0.25f,
              "packing does not change pass selection or the scaled default");
        store.setWorldUnitsPerMeter(400.0f);
        CHECK(store.hairShadowDensity(1) == 0.125f, "a packed default tracks later world unit changes");
        const f32 authoredDensity = 0.125f;
        store.setUniform(1, "u_hairShadow", &authoredDensity, 1);
        store.define(1, material);
        store.setWorldUnitsPerMeter(800.0f);
        CHECK(store.hairShadowDensity(1) == authoredDensity,
              "an explicit world-unit value equal to the old default survives a unit change and render-state push");
        store.undefine(1);
        store.define(1, material);
        CHECK(store.hairShadowDensity(1) == 0.0625f, "removing the override restores the default in the current units");

        const f32 zero = 0.0f;
        store.setUniform(1, "u_alphaCutoff", &zero, 1);
        store.setUniform(1, "u_tip", &zero, 1);
        store.setUniform(1, "u_transmission", &zero, 1);
        CHECK(!store.alphaIsCoverage(1) && !store.hasTipPass(1) && !store.usesSceneColor(1), "packed zero overrides positive defaults");

        // A larger layout causes the next bind to rebuild the whole block.
        layout.blockSize = 32;
        store.registerLayout(shader, layout);
        CHECK(store.alphaIsCoverage(1) && store.hasTipPass(1) && store.usesSceneColor(1), "a layout that will repack reads its new defaults");
        store.bindForDraw(1);
        CHECK(store.alphaIsCoverage(1) && store.hasTipPass(1) && store.usesSceneColor(1), "repacking preserves those decisions");
        layout.params.push_back({"u_surfaceDepth", 16, 1});
        store.registerLayout(shader, layout);
        CHECK(!store.usesSurfaceDepth(1), "blended materials do not submit their own surface depth by default");
        const f32 one = 1.0f;
        store.setUniform(1, "u_surfaceDepth", &one, 1);
        CHECK(store.usesSurfaceDepth(1), "an opted-in material publishes depth after scene colour");
        store.setUniform(1, "u_surfaceDepth", &zero, 1);
        CHECK(!store.usesSurfaceDepth(1), "disabling surface depth drops the extra draw");
    }

    {
        MaterialStore store;
        const resource::ShaderHandle shader{1};
        MaterialUniformLayout layout;
        layout.blockSize = 16;
        layout.params = {{"u_lengths", 0, 3, {2.0f, 4.0f, 6.0f, 0.0f}, 1}};
        store.registerLayout(shader, layout);
        MaterialRecord material;
        material.shaderRef = shader;
        store.define(1, material);
        const f32 authored[] = {2.0f, 7.0f};
        store.setUniform(1, "u_lengths", authored, 2);
        store.setWorldUnitsPerMeter(200.0f);
        const auto* rec = store.find(1);
        const auto* packedLayout = store.layoutFor(shader);
        CHECK(store.paramValue(*rec, *packedLayout, 0, 0) == 2.0f &&
              store.paramValue(*rec, *packedLayout, 0, 1) == 7.0f &&
              store.paramValue(*rec, *packedLayout, 0, 2) == 12.0f,
              "a partial uniform write keeps its authored components and scales the remaining default");
    }

    // --- A material's revision moves with every change to it, and only then ---
    {
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        MaterialStore store; store.setDevice(&device); store.setResourceManager(&rm);
        auto shader = rm.createShader("vertex", "fragment", false);
        auto other = rm.createShader("vertex", "fragment", false);
        MaterialUniformLayout layout;
        layout.blockSize = 16;
        layout.params.push_back(MaterialParamSlot{"u_tint", 0, 4});
        MaterialTextureSlot tex;
        tex.name = "u_tex";
        tex.unit = 0;
        layout.textures.push_back(tex);
        store.registerLayout(shader, layout);
        store.registerLayout(other, {});
        CHECK(store.revisionOf(1) == 0, "no material, no revision");
        MaterialRecord record; record.shaderRef = shader; store.define(1, record);
        MaterialRecord second; second.shaderRef = other; store.define(2, second);
        const u64 defined = store.revisionOf(1);
        CHECK(defined != 0 && defined != store.revisionOf(2), "a defined material has a revision of its own");
        store.find(1); store.layoutFor(shader);
        CHECK(store.revisionOf(1) == defined, "reading it changes nothing");
        const f32 tint[4] = {1, 0, 0, 1};
        store.setUniform(1, "u_tint", tint, 4);
        const u64 tinted = store.revisionOf(1);
        CHECK(tinted != defined, "a param moves it");
        store.setUniform(1, "u_tint", tint, 4);
        CHECK(store.revisionOf(1) == tinted, "set again to what it holds, it does not");
        store.setUniform(1, "u_missing", tint, 4);
        CHECK(store.revisionOf(1) == tinted, "a param it does not have does not");
        store.setTexture(1, "u_tex", resource::TextureHandle(3));
        const u64 textured = store.revisionOf(1);
        CHECK(textured != tinted, "a texture moves it");
        record.blend = BlendMode::Additive; store.define(1, record);
        const u64 redefined = store.revisionOf(1);
        CHECK(redefined != textured, "its state pushed again moves it");
        const u64 otherBefore = store.revisionOf(2);
        store.registerLayout(shader, layout);
        CHECK(store.revisionOf(1) != redefined, "its shader's layout replaced moves it");
        CHECK(store.revisionOf(2) == otherBefore, "and leaves a material on another shader alone");

        // The store's own revision: whatever any material does, or a material added or removed, and not a read.
        const u64 whole = store.revision();
        CHECK(whole != 0, "the store has a revision");
        store.find(2); store.revisionOf(1);
        CHECK(store.revision() == whole, "reading it changes nothing");
        const f32 green[4] = {0, 1, 0, 1};
        store.setUniform(1, "u_tint", green, 4);
        CHECK(store.revision() != whole && store.revision() == store.revisionOf(1), "a material's change moves it, to that revision");
        const u64 changed = store.revision();
        store.setUniform(1, "u_missing", tint, 4);
        CHECK(store.revision() == changed, "a write that changes nothing does not");
        MaterialRecord third; third.shaderRef = other; store.define(3, third);
        CHECK(store.revision() != changed, "a material added moves it");
        const u64 added = store.revision();
        store.undefine(3);
        CHECK(store.revision() != added, "and one removed");
        const u64 removed = store.revision();
        store.undefine(3);
        CHECK(store.revision() == removed, "removing one it does not have does not");
        store.clear();
        CHECK(store.revision() != removed, "and so does clearing it");
        rm.releaseShader(shader); rm.releaseShader(other); rm.shutdown();
    }
    {
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        MaterialStore store; store.setDevice(&device); store.setResourceManager(&rm);
        auto shader = rm.createShader("vertex", "fragment", false);
        store.registerLayout(shader, {}); store.rememberSource(shader, source, "");
        MaterialRecord record; record.shaderRef = shader; store.define(1, record);
        CHECK(store.meshProgram(1, rm) != 0, "mesh variant compiles");
        CHECK(store.particleProgram(1, rm) != 0, "2D particle variant compiles");
        CHECK(rm.getStats().shaderCount == 3, "base and two variants have real pool ownership");
        rm.releaseShader(shader);
        CHECK(rm.getStats().shaderCount == 0, "final base release also retires both variants");
        CHECK(store.layoutFor(shader) == nullptr, "retired shader layout is gone");
        CHECK(store.builtVariantCount() == 0, "retired shader variant entries are gone");
        store.clear(); rm.shutdown();
    }
    {
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        MaterialStore store; store.setDevice(&device); store.setResourceManager(&rm);
        auto shader = rm.createShader("vertex", "fragment", false);
        store.registerLayout(shader, {}); store.rememberSource(shader, source, "");
        MaterialRecord record; record.shaderRef = shader; store.define(1, record);
        const u32 plain = store.meshProgram(1, rm, true, false, false);
        const u32 reflected = store.meshProgram(1, rm, true, false, true);
        CHECK(plain != 0 && plain == reflected, "an unlit material reads no environment map, so with and without one it is one program");
        CHECK(rm.getStats().shaderCount == 2, "the second shape compiled nothing");
        rm.releaseShader(shader);
        CHECK(rm.getStats().shaderCount == 0, "the shared program goes with its source");
        store.clear(); rm.shutdown();
    }
    {
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        MaterialStore store; store.setDevice(&device); store.setResourceManager(&rm);
        auto shader = rm.createShader("vertex", "fragment", false);
        store.rememberSource(shader, source, "");
        MaterialRecord record; record.shaderRef = shader; store.define(1, record);
        const auto program = store.particleProgram(1, rm);
        bool shared = true;
        for (int i = 0; i < 10000; ++i) shared &= store.particleProgram(1, rm) == program;
        CHECK(shared, "10000 warm particle lookups share the program");
        store.clear();
        CHECK(rm.getStats().shaderCount == 1, "clear releases owned variants, not caller-owned base");
        CHECK(store.builtVariantCount() == 0, "clear forgets variant cache");
        store.define(1, record);
        CHECK(store.particleProgram(1, rm) == 0, "clear forgets source rather than rebuilding from retired bytes");
        store.clear(); rm.releaseShader(shader); rm.shutdown();
    }
    {
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        MaterialStore store; store.setDevice(&device); store.setResourceManager(&rm);
        auto a = rm.createShader("vertex", "fragment", false);
        auto b = rm.createShader("vertex", "fragment", false);
        for (auto shader : {a, b}) { store.registerLayout(shader, {}); store.rememberSource(shader, source, ""); }
        MaterialRecord record; record.shaderRef = a; store.define(1, record); store.define(2, record);
        record.shaderRef = b; store.define(3, record);
        CHECK(store.particleProgram(1, rm) == store.particleProgram(2, rm), "two materials share one source variant");
        const auto other = store.particleProgram(3, rm);
        CHECK(rm.getStats().shaderCount == 4, "two source eras own two variants");
        rm.releaseShader(a);
        CHECK(rm.getStats().shaderCount == 2, "retiring one source releases only its variant");
        CHECK(store.layoutFor(b) != nullptr && store.particleProgram(3, rm) == other, "another source remains usable");
        rm.shutdown();
        CHECK(store.layoutFor(b) == nullptr && store.builtVariantCount() == 0, "pool shutdown retires remaining metadata and variants");
    }
    {
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        auto shader = rm.createShader("vertex", "fragment", false);
        {
            MaterialStore store; store.setDevice(&device); store.setResourceManager(&rm);
            store.rememberSource(shader, source, "");
            MaterialRecord record; record.shaderRef = shader; store.define(1, record);
            store.particleProgram(1, rm);
        }
        CHECK(rm.getStats().shaderCount == 1, "store destruction releases owned variants but preserves external base");
        rm.releaseShader(shader);
        CHECK(rm.getStats().shaderCount == 0, "retirement after store destruction invokes no dead observer");
        rm.shutdown();
    }
    {
        // A variant that does not read one of the material's textures (a depth program) has it optimized out: seeding skips it, and says nothing.
        MockGfxDevice device; resource::ResourceManager rm; rm.init(device);
        device.absentUniforms = {"u_detail"};
        auto handle = rm.createShader("vertex", "fragment", false);
        Shader* shader = rm.getShader(handle);
        const resource::ParsedShader parsed = resource::ShaderParser::parse(
            "#pragma shader \"Seeds\"\n#pragma version 300 es\n#pragma domain Unlit\n"
            "#pragma param u_base texture default(white)\n#pragma param u_detail texture default(white)\n"
            "#pragma fragment\nprecision mediump float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n#pragma end\n");
        int notFound = 0;
        const u32 sink = Log::addSink([&](const LogEntry& entry) {
            if (entry.level == LogLevel::Warn && entry.message.find("not found") != std::string::npos) ++notFound;
        });
        const int before = device.setUniform1iCalls;
        CHECK(parsed.valid && shader != nullptr, "a shader with two texture params");
        if (shader) MaterialStore::seedSamplers(*shader, parsed);
        Log::removeSink(sink);
        CHECK(device.setUniform1iCalls == before + 1, "the texture the program reads is seeded");
        CHECK(notFound == 0, "the one it optimized out is skipped without a warning");
        rm.releaseShader(handle); rm.shutdown();
    }
    std::printf("Material shader lifetime: %d failures\n", failures);
    return failures ? 1 : 0;
}
