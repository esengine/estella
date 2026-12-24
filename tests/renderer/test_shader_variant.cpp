// Native harness for the shader variant (feature-permutation) system (RC7-6).
//
// Compiles ShaderParser.cpp directly — no GL/engine link, so it runs on any C++20
// toolchain — and asserts the compile-time variant mechanism: #pragma feature is
// captured, requested features are injected as #define right after #version (so the
// shader body can #ifdef them), and variantKey is an order-independent cache key.

#include "esengine/resource/ShaderParser.hpp"
#include "esengine/renderer/rhi/ShaderEmbeds.generated.hpp"
#include "esengine/renderer/store/TiledLights.hpp"

#include <algorithm>
#include <cstdio>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

using namespace esengine::resource;

static const char* SRC = R"(#pragma shader "VariantTest"
#pragma version 300 es
#pragma feature TINT

#pragma vertex
layout(location = 0) in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
#pragma end

#pragma fragment
precision mediump float;
out vec4 fragColor;
void main() {
#ifdef TINT
    fragColor = vec4(1.0, 0.0, 0.0, 1.0);
#else
    fragColor = vec4(1.0);
#endif
}
#pragma end
)";

// `#pragma lighting direct`: the lit header compiled without what the surface declared it does not need.
static const char* DIRECT_LIT = R"(#pragma shader "DirectLit"
#pragma version 300 es
#pragma domain Lit
#pragma lighting direct

#pragma fragment
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end

#pragma fragment wgsl
@fragment fn fs_main() -> @location(0) vec4f { return vec4f(1.0); }
#pragma end
)";

// Fragment-only authoring: `#pragma vertex` is optional for 2D domains.
static const char* FRAG_ONLY_UNLIT = R"(#pragma shader "FragOnly"
#pragma version 300 es
#pragma domain Unlit

#pragma fragment
precision mediump float;
in vec4 v_color;
in vec2 v_texCoord;
out vec4 fragColor;
void main() { fragColor = v_color; }
#pragma end
)";

static const char* FRAG_ONLY_LIT = R"(#pragma shader "FragOnlyLit"
#pragma version 300 es
#pragma domain Lit

#pragma fragment
precision mediump float;
in vec4 v_color;
in highp vec2 v_worldPos;
out vec4 fragColor;
void main() { fragColor = vec4(applyLighting2D(v_color.rgb, vec3(0.0, 0.0, 1.0), v_worldPos), v_color.a); }
#pragma end
)";

static const char* FRAG_ONLY_POSTPROCESS = R"(#pragma shader "PPCanonical"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_intensity float default(1)

#pragma fragment
precision highp float;
in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;
void main() { fragColor = texture(u_texture, v_texCoord) * u_intensity * u_viewport.z; }
#pragma end

#pragma fragment wgsl
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    return textureSampleLevel(t0, s0, v.v_texCoord, 0.0) * mc.u_intensity * tc.u_viewport.z;
}
#pragma end
)";

static const char* FRAG_ONLY_UNKNOWN_DOMAIN = R"(#pragma shader "NoCanonical"
#pragma version 300 es
#pragma domain Compute3D

#pragma fragment
precision mediump float;
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end
)";

// A fragment-only material with a WGSL twin: params (block + texture), a
// feature permutation, and the batch texture contract.
static const char* WGSL_TWIN_UNLIT = R"(#pragma shader "WgslTwin"
#pragma version 300 es
#pragma domain Unlit
#pragma feature GLOW
#pragma param u_progress float default(0)
#pragma param u_edgeColor color default(1,0.5,0,1)
#pragma param u_mask texture default(white)

#pragma fragment
precision mediump float;
in vec4 v_color;
in vec2 v_texCoord;
uniform sampler2D u_textures[8];
out vec4 fragColor;
void main() { fragColor = texture(u_textures[0], v_texCoord) * v_color * u_progress; }
#pragma end

#pragma fragment wgsl
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    var c = textureSampleLevel(t0, s0, v.v_texCoord, 0.0) * v.v_color * mc.u_progress;
    let m = textureSampleLevel(u_mask, u_mask_s, v.v_texCoord, 0.0);
#ifdef GLOW
    c = c + mc.u_edgeColor * tc.u_time.x;
#else
    c = c * m;
#endif
    return c;
}
#pragma end
)";

static const char* WGSL_TWIN_LIT = R"(#pragma shader "WgslLit"
#pragma version 300 es
#pragma domain Lit

#pragma fragment
precision mediump float;
in vec4 v_color;
in highp vec2 v_worldPos;
out vec4 fragColor;
void main() { fragColor = vec4(applyLighting2D(v_color.rgb, vec3(0.0, 0.0, 1.0), v_worldPos), v_color.a); }
#pragma end

#pragma fragment wgsl
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    return vec4f(applyLighting2D(v.v_color.rgb, vec3f(0.0, 0.0, 1.0), v.v_worldPos), v.v_color.a);
}
#pragma end
)";

// An authored twin pair (engine-embed shape): no canonical injection, so the
// fragment carries no VSOut/batch-texture prelude; variants resolve at
// assembly via the WGSL feature preprocessor.
static const char* WGSL_TWIN_AUTHORED = R"(#pragma shader "WgslPair"
#pragma version 300 es

#pragma vertex
layout(location = 0) in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
#pragma end

#pragma fragment
precision mediump float;
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end

#pragma vertex wgsl
@vertex fn vs_main(@location(0) pos : vec2f) -> @builtin(position) vec4f {
#ifdef LIT
    return frame.projection * vec4f(pos, 1.0, 1.0);
#else
    return frame.projection * vec4f(pos, 0.0, 1.0);
#endif
}
#pragma end

#pragma fragment wgsl
@fragment fn fs_main() -> @location(0) vec4f {
#if defined(A) && (defined(B) || !defined(C))
    let k = 0.25;
#elif defined(C) || D
    let k = 0.75;
#else
    let k = 0.125;
#endif
#ifndef LIT
    return vec4f(1.0);
#else
    return vec4f(0.5);
#endif
}
#pragma end
)";

// A `textureArray` param is a texture param in every respect but its declared type.
static const char* TEXTURE_ARRAY_PARAM = R"(#pragma shader "Layers"
#pragma version 300 es
#pragma domain Unlit
#pragma param u_mask texture default(white)
#pragma param u_layers textureArray

#pragma fragment
precision mediump float;
in vec2 v_texCoord;
out vec4 fragColor;
void main() { fragColor = texture(u_layers, vec3(v_texCoord, 1.0)) * texture(u_mask, v_texCoord); }
#pragma end

#pragma fragment wgsl
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    return textureSample(u_layers, u_layers_s, v.v_texCoord, 1) * textureSample(u_mask, u_mask_s, v.v_texCoord);
}
#pragma end
)";

static void testTextureArrayParam() {
    ParsedShader p = ShaderParser::parse(TEXTURE_ARRAY_PARAM);
    CHECK(p.valid, "textureArray shader parses");
    const ShaderProperty* layers = nullptr;
    for (const auto& prop : p.properties) if (prop.name == "u_layers") layers = &prop;
    CHECK(layers && layers->type == ShaderPropertyType::Texture && layers->layered && layers->textureUnit == 9,
          "textureArray is a layered texture param on the next material unit");

    const std::string frag = ShaderParser::assembleStage(p, ShaderStage::Fragment);
    CHECK(frag.find("uniform highp sampler2DArray u_layers;") != std::string::npos &&
          frag.find("uniform highp sampler2D u_mask;") != std::string::npos,
          "GLSL declares the array param as sampler2DArray and the plain one as sampler2D");

    const std::string wgsl = ShaderParser::assembleStage(p, ShaderStage::Fragment, "", {}, ShaderTargetLanguage::WGSL);
    CHECK(wgsl.find("@group(1) @binding(17) var u_layers : texture_2d_array<f32>;") != std::string::npos &&
          wgsl.find("@group(1) @binding(25) var u_layers_s : sampler;") != std::string::npos &&
          wgsl.find("@group(1) @binding(16) var u_mask : texture_2d<f32>;") != std::string::npos,
          "WGSL declares the array param as texture_2d_array at its unit's bindings");
}

// A material shader with `count` texture params u_m0.., each sampled in both languages; `extraGlsl` / `extraWgsl` go into the
// fragment bodies, so a case can make the shader read an engine unit.
static std::string manyTextures(const char* domain, int count, const std::string& extraGlsl = "",
                                const std::string& extraWgsl = "") {
    std::string src = std::string("#pragma shader \"Many\"\n#pragma version 300 es\n#pragma domain ") + domain + "\n";
    for (int i = 0; i < count; ++i) src += "#pragma param u_m" + std::to_string(i) + " texture default(white)\n";
    src += "#pragma fragment\nprecision mediump float;\nin vec2 v_texCoord;\nout vec4 fragColor;\nvoid main() {\n"
           "    vec4 c = vec4(0.0);\n";
    for (int i = 0; i < count; ++i) src += "    c += texture(u_m" + std::to_string(i) + ", v_texCoord);\n";
    src += extraGlsl + "    fragColor = c;\n}\n#pragma end\n";
    src += "#pragma fragment wgsl\n@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {\n    var c = vec4f(0.0);\n";
    for (int i = 0; i < count; ++i) {
        const std::string n = "u_m" + std::to_string(i);
        src += "    c += textureSample(" + n + ", " + n + "_s, v.v_texCoord);\n";
    }
    src += extraWgsl + "    return c;\n}\n#pragma end\n";
    return src;
}

static int unitOf(const ParsedShader& p, const std::string& name) {
    for (const auto& prop : p.properties) if (prop.name == name) return prop.textureUnit;
    return -100;
}

static void testMaterialOverflowUnits() {
    // Seven fill the material units as before; the rest take engine units this shader never reads, highest first.
    ParsedShader unlit = ShaderParser::parse(manyTextures("Unlit", 9));
    CHECK(unlit.valid, "a nine-texture Unlit shader parses");
    CHECK(unitOf(unlit, "u_m0") == 8 && unitOf(unlit, "u_m6") == 14, "the first seven keep units 8..14");
    CHECK(unitOf(unlit, "u_m7") == 7 && unitOf(unlit, "u_m8") == 6, "an Unlit shader's eighth and ninth take units 7 and 6");

    const std::string wgsl = ShaderParser::assembleStage(unlit, ShaderStage::Fragment, "", {}, ShaderTargetLanguage::WGSL);
    CHECK(wgsl.find("@group(1) @binding(7) var u_m7 : texture_2d<f32>;") != std::string::npos &&
          wgsl.find("@group(1) @binding(15) var u_m7_s : sampler;") != std::string::npos &&
          wgsl.find("@group(1) @binding(6) var u_m8 : texture_2d<f32>;") != std::string::npos,
          "WGSL declares a low unit at the batch range's bindings");
    // A batch unit is declared where the shader's own text reaches it, and this one reaches none: each declared texture counts
    // against the sixteen a fragment stage may read, whether it is sampled or not.
    CHECK(wgsl.find("var t7 :") == std::string::npos && wgsl.find("var s7 :") == std::string::npos &&
          wgsl.find("var t6 :") == std::string::npos && wgsl.find("var t5 :") == std::string::npos &&
          wgsl.find("var t0 :") == std::string::npos,
          "no batch unit is declared that the shader does not reach");

    // Lit reads the shadow map, reflections, morph and bake (2..5): 7, 6, 1 and 0 are left. The 2D masks it once kept 6 and 7
    // for are layers of the frame's screen array, above the base.
    ParsedShader lit = ShaderParser::parse(manyTextures("Lit", 9));
    CHECK(lit.valid && unitOf(lit, "u_m7") == 7 && unitOf(lit, "u_m8") == 6, "a Lit shader overflows into units 7 and 6");
    // Names the shader makes its own are not units: the stock Terrain kept three colours in s0..s3, and its eighth texture found none.
    ParsedShader litLocals = ShaderParser::parse(manyTextures("Lit", 11, "", "    var s0 = vec3f(0.0);\n    let s1 = s0;\n    let t0 : f32 = s1.x;\n    c += vec4f(t0);\n"));
    CHECK(litLocals.valid && unitOf(litLocals, "u_m9") == 1 && unitOf(litLocals, "u_m10") == 0, "locals named s0, s1 and t0 take no unit from a material");
    ParsedShader litReads = ShaderParser::parse(manyTextures("Lit", 11, "", "    c += textureSample(t1, s1, v.v_texCoord);\n"));
    CHECK(unitOf(litReads, "u_m8") == 6 && unitOf(litReads, "u_m9") == 0 && unitOf(litReads, "u_m10") == -1,
          "a shader that samples t1 keeps unit 1 and has three left");
    ParsedShader litFull = ShaderParser::parse(manyTextures("Lit", 12));
    CHECK(unitOf(litFull, "u_m10") == 0 && unitOf(litFull, "u_m11") == -1, "a Lit shader's twelfth texture finds no unit");

    // What the shader's own text reads is not free, in either language.
    // The batch textures: one read by a literal index is that unit alone (a mesh's base texture), and an index worked out is
    // every one of 0..7 (a merged run of sprites).
    ParsedShader readsBase = ShaderParser::parse(manyTextures("Unlit", 9, "    c += texture(u_textures[0], v_texCoord);\n"));
    CHECK(unitOf(readsBase, "u_m7") == 7 && unitOf(readsBase, "u_m8") == 6, "a shader that reads u_textures[0] keeps unit 0 only");
    ParsedShader litBase = ShaderParser::parse(manyTextures("Lit", 11, "    c += texture(u_textures[0], v_texCoord);\n"));
    CHECK(unitOf(litBase, "u_m9") == 1 && unitOf(litBase, "u_m10") == -1, "a Lit shader that reads its base texture keeps unit 0");
    ParsedShader readsRun = ShaderParser::parse(manyTextures("Unlit", 8, "    c += texture(u_textures[int(v_texCoord.x)], v_texCoord);\n"));
    CHECK(unitOf(readsRun, "u_m7") == -1, "a shader that indexes the batch textures keeps all of 0..7");
    ParsedShader readsT7 = ShaderParser::parse(manyTextures("Unlit", 8, "", "    c += textureSample(t7, s7, v.v_texCoord);\n"));
    CHECK(unitOf(readsT7, "u_m7") == 6, "a WGSL twin that reads t7 leaves unit 7 alone");
    // An engine sampler the text names keeps its unit: an Unlit shader's free units run 7, 6, 5, 3, 2, 1, 0, and one that reads
    // the shadow map skips 2. The frame's screen array is above the base and stops nothing below it.
    ParsedShader readsShadowMap = ShaderParser::parse(manyTextures("Unlit", 12, "    c += vec4(texture(u_shadowMap, vec4(v_texCoord, 0.0, 0.5)));\n"));
    CHECK(unitOf(readsShadowMap, "u_m10") == 3 && unitOf(readsShadowMap, "u_m11") == 1, "u_shadowMap keeps unit 2 for the engine");
    ParsedShader readsScreen = ShaderParser::parse(manyTextures("Unlit", 8, "    c += texelFetch(u_frameScreen, ivec3(0), 0);\n"));
    CHECK(unitOf(readsScreen, "u_m7") == 7, "u_frameScreen, above the base, does not stop unit 7");

    // A fullscreen pass reaches its low units through its own conventions.
    ParsedShader post = ShaderParser::parse(manyTextures("PostProcess", 8));
    CHECK(unitOf(post, "u_m6") == 14 && unitOf(post, "u_m7") == 5, "a PostProcess shader's eighth texture takes unit 5");
    ParsedShader postTen = ShaderParser::parse(manyTextures("PostProcess", 10));
    CHECK(unitOf(postTen, "u_m8") == 4 && unitOf(postTen, "u_m9") == -1, "its ninth takes unit 4 and its tenth finds none");
}

static void testWGSLEmission() {
    const auto wgsl = [](const ParsedShader& p, ShaderStage s,
                         const std::vector<std::string>& features = {}) {
        return ShaderParser::assembleStage(p, s, "", features, ShaderTargetLanguage::WGSL);
    };

    ParsedShader p = ShaderParser::parse(WGSL_TWIN_UNLIT);
    CHECK(p.valid, "dual-language shader parses");
    CHECK(p.wgslVertexIsCanonical, "fragment-only twin gets the canonical WGSL vertex");

    const std::string vs = wgsl(p, ShaderStage::Vertex);
    CHECK(vs.find("@vertex fn vs_main") != std::string::npos, "canonical WGSL vertex emitted");
    CHECK(vs.find("@group(0) @binding(0) var<uniform> frame") != std::string::npos,
          "canonical WGSL vertex reads FrameConstants at binding 0");
    CHECK(vs.find("v_worldPos") == std::string::npos, "Unlit WGSL vertex has no world-pos varying");
    // See testFragmentOnly: the colour pass behind a material's depth prepass.
    CHECK(vs.find("@builtin(position) @invariant pos") != std::string::npos, "canonical WGSL vertex declares its position invariant");

    const std::string fs = wgsl(p, ShaderStage::Fragment);
    CHECK(fs.find("struct VSOut") != std::string::npos, "canonical varying interface injected");
    CHECK(fs.find("@group(1) @binding(0) var t0 : texture_2d<f32>;") != std::string::npos &&
          fs.find("@group(1) @binding(8) var s0 : sampler;") != std::string::npos &&
          fs.find("var t1 :") == std::string::npos && fs.find("var s7 :") == std::string::npos,
          "the batch unit the shader reads (t0 / s0) is declared, and no other");
    CHECK(fs.find("@group(0) @binding(3) var<uniform> tc : TimeConstants;") != std::string::npos,
          "TimeConstants twin injected at binding 3");
    CHECK(fs.find("u_quality : vec4f") != std::string::npos, "the WGSL twin carries u_quality where the GLSL block does");
    CHECK(fs.find("u_progress : f32,") != std::string::npos &&
          fs.find("u_edgeColor : vec4f,") != std::string::npos &&
          fs.find("@group(0) @binding(1) var<uniform> mc : MaterialConstants;") != std::string::npos,
          "MaterialConstants twin carries the params at binding 1");
    CHECK(fs.find("@group(1) @binding(16) var u_mask : texture_2d<f32>;") != std::string::npos &&
          fs.find("@group(1) @binding(24) var u_mask_s : sampler;") != std::string::npos,
          "texture param lands at the material unit's group-1 bindings (unit 8 -> 16/24)");
    CHECK(fs.find("#ifdef") == std::string::npos && fs.find("#endif") == std::string::npos,
          "feature directives are resolved, not emitted");
    CHECK(fs.find("c = c * m;") != std::string::npos &&
          fs.find("tc.u_time.x") == std::string::npos,
          "feature off: the #else branch survives");
    CHECK(fs.find("LightConstants") == std::string::npos, "Unlit gets no lighting injection");

    const std::string fsGlow = wgsl(p, ShaderStage::Fragment, {"GLOW"});
    CHECK(fsGlow.find("mc.u_edgeColor * tc.u_time.x") != std::string::npos &&
          fsGlow.find("c = c * m;") == std::string::npos,
          "feature on: the #ifdef branch survives");

    const std::string glslFrag = ShaderParser::assembleStage(p, ShaderStage::Fragment);
    CHECK(glslFrag.find("u_textures[0]") != std::string::npos &&
          glslFrag.find("fs_main") == std::string::npos,
          "GLSL assembly is untouched by the twin section");

    ParsedShader lit = ShaderParser::parse(WGSL_TWIN_LIT);
    const std::string litVs = wgsl(lit, ShaderStage::Vertex);
    // From `world`, not from the attribute: the same stage serves two vertex
    // sources, and under MESH the position is local until the model matrix has
    // been applied. .xy because 2D lighting works in that plane.
    CHECK(litVs.find("out.v_worldPos = world.xy;") != std::string::npos,
          "Lit canonical WGSL vertex forwards world position");
    for (const auto& features : std::vector<std::vector<std::string>>{{}, {"MESH"}, {"SKINNED"}, {"MESH", "MESH_TANGENTS"}}) {
        const std::string vs = wgsl(lit, ShaderStage::Vertex, features);
        CHECK(vs.find('#') == std::string::npos, "Lit canonical WGSL vertex leaves no directive behind");
    }
    CHECK(wgsl(lit, ShaderStage::Vertex).find("a_lightLayer") != std::string::npos &&
          wgsl(lit, ShaderStage::Vertex, {"MESH"}).find("a_lightLayer") == std::string::npos,
          "#if !defined(MESH) && !defined(SKINNED) keeps the sprite-only attribute off a mesh");
    const std::string litFs = wgsl(lit, ShaderStage::Fragment);
    CHECK(litFs.find("@location(2) v_worldPos : vec2f,") != std::string::npos,
          "Lit VSOut carries the world-pos varying");
    CHECK(litFs.find("fn applyLighting2D") != std::string::npos &&
          litFs.find("@group(0) @binding(2) var<uniform> lc : LightConstants;") != std::string::npos &&
          litFs.find("array<Light, 16>") != std::string::npos,
          "Lit WGSL injection: LightConstants at binding 2 + lighting helpers");

    ParsedShader pair = ShaderParser::parse(WGSL_TWIN_AUTHORED);
    CHECK(pair.valid && !pair.wgslVertexIsCanonical, "authored twin pair skips canonical injection");
    const std::string pairFs = wgsl(pair, ShaderStage::Fragment);
    CHECK(pairFs.find("struct VSOut") == std::string::npos &&
          pairFs.find("var t0") == std::string::npos,
          "authored fragment twin gets no canonical prelude");
    CHECK(pairFs.find("var<uniform> tc") != std::string::npos,
          "TimeConstants still injected for authored twins");
    CHECK(pairFs.find("vec4f(1.0)") != std::string::npos && pairFs.find("vec4f(0.5)") == std::string::npos,
          "#ifndef keeps its branch when the feature is off");
    const auto kOf = [&](const std::vector<std::string>& features) {
        const std::string fs = wgsl(pair, ShaderStage::Fragment, features);
        const size_t at = fs.find("let k = ");
        return fs.find('#') == std::string::npos && at != std::string::npos && fs.find("let k = ", at + 1) == std::string::npos
            ? fs.substr(at + 8, fs.find(';', at) - at - 8) : std::string("?");
    };
    CHECK(kOf({}) == "0.125" && kOf({"A"}) == "0.25" && kOf({"A", "B", "C"}) == "0.25"
          && kOf({"A", "C"}) == "0.75" && kOf({"D"}) == "0.75",
          "#if / #elif expressions resolve at assembly");
    const std::string pairVsLit = wgsl(pair, ShaderStage::Vertex, {"LIT"});
    CHECK(pairVsLit.find("vec4f(pos, 1.0, 1.0)") != std::string::npos &&
          pairVsLit.find("vec4f(pos, 0.0, 1.0)") == std::string::npos,
          "authored WGSL vertex resolves its feature branch at assembly");

    // A GLSL-only shader has no twin: the WGSL target reports and returns empty.
    ParsedShader noTwin = ShaderParser::parse(FRAG_ONLY_UNLIT);
    CHECK(wgsl(noTwin, ShaderStage::Fragment).empty(), "missing twin yields an empty assembly");

    // PostProcess twins get the fullscreen canonical vertex + the PP-shaped
    // VSOut (uv only), with the same tc/mc/texture injections.
    ParsedShader pp = ShaderParser::parse(FRAG_ONLY_POSTPROCESS);
    CHECK(pp.valid && pp.wgslVertexIsCanonical, "fragment-only PP twin gets the canonical WGSL vertex");
    const std::string ppVs = wgsl(pp, ShaderStage::Vertex);
    const std::string ppVsMain = ppVs.substr(std::min(ppVs.find("fn vs_main"), ppVs.size()));
    CHECK(ppVsMain.find("out.pos = vec4f(v.a_position.x, -v.a_position.y, 0.0, 1.0);") != std::string::npos &&
          ppVsMain.find("out.v_texCoord = v.a_texCoord;") != std::string::npos &&
          ppVsMain.find("frame.projection") == std::string::npos,
          "PP canonical WGSL vertex is the clip-space pass-through, clip y turned over and the uv as it came");
    const std::string ppFs = wgsl(pp, ShaderStage::Fragment);
    CHECK(ppFs.find("@location(0) v_texCoord : vec2f,") != std::string::npos &&
          ppFs.find("v_color") == std::string::npos,
          "PP VSOut carries only the uv varying");
    CHECK(ppFs.find("var<uniform> tc") != std::string::npos &&
          ppFs.find("var<uniform> mc") != std::string::npos &&
          ppFs.find("var t0 : texture_2d<f32>;") != std::string::npos,
          "PP fragment twin gets the tc/mc blocks + engine texture contract");

    // Unknown stage language tags fail the parse with a pointed message.
    ParsedShader badTag = ShaderParser::parse(
        "#pragma shader \"Bad\"\n#pragma fragment glsl450\nvoid main() {}\n#pragma end\n");
    CHECK(!badTag.valid && badTag.errorMessage.find("Unknown stage language") != std::string::npos,
          "unknown stage language tag is a parse error");

    // `wgsl full` twins are self-contained programs (the cook-generated shape):
    // assembly skips every injected header — no tc/mc/canonical prelude — and
    // returns the body as-is, features resolved.
    ParsedShader full = ShaderParser::parse(
        "#pragma shader \"Full\"\n#pragma domain Unlit\n"
        "#pragma param u_a float default(0)\n"
        "#pragma vertex\nvoid main() { gl_Position = vec4(0.0); }\n#pragma end\n"
        "#pragma fragment\nvoid main() {}\n#pragma end\n"
        "#pragma vertex wgsl full\n"
        "@group(0) @binding(0) var<uniform> f : mat4x4<f32>;\n"
        "@vertex fn vs_main() -> @builtin(position) vec4<f32> { return f[0]; }\n#pragma end\n"
        "#pragma fragment wgsl full\n"
        "struct MC { u_a: f32 }\n@group(0) @binding(1) var<uniform> m : MC;\n"
        "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(m.u_a); }\n#pragma end\n");
    CHECK(full.valid && !full.wgslVertexIsCanonical, "wgsl full twin pair parses");
    const std::string fullVs = wgsl(full, ShaderStage::Vertex);
    const std::string fullFs = wgsl(full, ShaderStage::Fragment);
    CHECK(fullVs.find("var<uniform> f :") != std::string::npos &&
          fullVs.find("TimeConstants") == std::string::npos,
          "full vertex twin skips the injected headers");
    CHECK(fullFs.find("var<uniform> m :") != std::string::npos &&
          fullFs.find("var<uniform> mc") == std::string::npos &&
          fullFs.find("var t0") == std::string::npos,
          "full fragment twin carries its own declarations, no tc/mc/texture injection");

    // A full twin on one stage composes with a normal twin on the other.
    ParsedShader mixed = ShaderParser::parse(
        "#pragma shader \"Mixed\"\n#pragma domain Unlit\n"
        "#pragma fragment\nvoid main() {}\n#pragma end\n"
        "#pragma fragment wgsl full\n"
        "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n#pragma end\n");
    CHECK(mixed.valid && mixed.wgslVertexIsCanonical,
          "fragment-only full twin still gets the canonical WGSL vertex");
    const std::string mixedFs = wgsl(mixed, ShaderStage::Fragment);
    CHECK(mixedFs.find("struct VSOut") == std::string::npos &&
          mixedFs.find("fn fs_main") != std::string::npos,
          "full fragment twin skips the canonical prelude even beside a canonical vertex");

    // std140 offsets == WGSL uniform layout for the param type set: the two
    // backends read one buffer. float, vec3 (align 16), float (packs at 28).
    ParsedShader layout = ShaderParser::parse(
        "#pragma shader \"L\"\n#pragma domain Unlit\n"
        "#pragma param u_a float default(0)\n"
        "#pragma param u_b vec3 default(0,0,0)\n"
        "#pragma param u_c float default(0)\n"
        "#pragma fragment\nvoid main() {}\n#pragma end\n"
        "#pragma fragment wgsl\n@fragment fn fs_main() -> @location(0) vec4f { return vec4f(mc.u_a); }\n#pragma end\n");
    CHECK(layout.valid &&
          layout.properties[0].std140Offset == 0 &&
          layout.properties[1].std140Offset == 16 &&
          layout.properties[2].std140Offset == 28 &&
          layout.materialBlockSize == 32,
          "std140 layout matches WGSL uniform rules member-for-member");
}

static void testFragmentOnly() {
    ParsedShader unlit = ShaderParser::parse(FRAG_ONLY_UNLIT);
    CHECK(unlit.valid, "fragment-only Unlit shader parses");
    const std::string uv = ShaderParser::assembleStage(unlit, ShaderStage::Vertex);
    CHECK(uv.find("a_position") != std::string::npos, "canonical vertex stage injected");
    CHECK(uv.find("FrameConstants") != std::string::npos, "canonical vertex reads the FrameConstants UBO");
    CHECK(uv.find("v_worldPos") == std::string::npos, "Unlit canonical vertex has no world-pos varying");

    ParsedShader lit = ShaderParser::parse(FRAG_ONLY_LIT);
    CHECK(lit.valid, "fragment-only Lit shader parses");
    const std::string lv = ShaderParser::assembleStage(lit, ShaderStage::Vertex);
    CHECK(lv.find("v_worldPos = world.xy;") != std::string::npos,
          "Lit canonical vertex forwards world position");
    const std::string lf = ShaderParser::assembleStage(lit, ShaderStage::Fragment);
    CHECK(lf.find("applyLighting2D") != std::string::npos, "Lit fragment gets the lighting helper injected");
    // A material's depth prepass draws with mesh.esshader's vertex stage, which declares its position invariant; the colour pass lands on that
    // depth by an equal test from this stage, so it must declare it too. The drivers the pixel gates run on happen to agree without it; Metal does not.
    for (const ParsedShader* s : {&unlit, &lit}) {
        CHECK(ShaderParser::assembleStage(*s, ShaderStage::Vertex, "", {"MESH"}).find("invariant gl_Position;") != std::string::npos,
              "canonical GLSL vertex declares its position invariant");
    }

    ParsedShader pp = ShaderParser::parse(FRAG_ONLY_POSTPROCESS);
    CHECK(pp.valid, "fragment-only PostProcess shader parses");
    const std::string ppv = ShaderParser::assembleStage(pp, ShaderStage::Vertex);
    const std::string ppvMain = ppv.substr(std::min(ppv.find("void main()"), ppv.size()));
    CHECK(ppvMain.find("gl_Position = vec4(a_position, 0.0, 1.0);") != std::string::npos &&
          ppvMain.find("u_projection *") == std::string::npos,
          "PostProcess canonical vertex is the clip-space pass-through (no projection)");

    // The tone curve has ONE definition, injected here, so this is the only
    // place its identity can be pinned. Nothing else in the repo asserts it.
    for (auto lang : {ShaderTargetLanguage::GLSL_ES300, ShaderTargetLanguage::WGSL}) {
        const std::string ppf = ShaderParser::assembleStage(pp, ShaderStage::Fragment, "", {}, lang);
        const bool glsl = lang == ShaderTargetLanguage::GLSL_ES300;
        CHECK(ppf.find("acesFilmic") != std::string::npos
                  && ppf.find("2.51") != std::string::npos
                  && ppf.find("2.43") != std::string::npos
                  && ppf.find("0.59") != std::string::npos,
              glsl ? "the ACES Narkowicz curve reaches a GLSL fragment stage, constants and all"
                   : "and the WGSL twin carries the same curve");
    }

    // A particle is drawn from an instanced vertex source, so the canonical stage
    // has a third shape. Both dialects: a twin that will not build is a pipeline
    // the device refuses with no mention of a shader.
    ParsedShader particle = ShaderParser::parse(
        "#pragma shader \"P\"\n#pragma version 300 es\n#pragma domain Unlit\n"
        "#pragma feature ES_LOG_SCENE_DEPTH\n"
        "#pragma fragment\nvoid main() { fragColor = vec4(1.0); }\n#pragma end\n"
        "#pragma fragment wgsl\n@fragment fn fs_main(v : VSOut) -> @location(0) vec4f "
        "{ return vec4f(1.0); }\n#pragma end\n");
    const std::string pVs = ShaderParser::assembleStage(particle, ShaderStage::Vertex, "", {"PARTICLE"});
    CHECK(pVs.find("#define PARTICLE") != std::string::npos &&
          pVs.find("in vec3 a_inst_position;") != std::string::npos,
          "PARTICLE reaches the GLSL driver as a define, with the instance attributes");
    CHECK(pVs.find("viewDirection(a_inst_position)") != std::string::npos,
          "and billboards the quad from the instance's world position");
    const std::string pVsW = ShaderParser::assembleStage(
        particle, ShaderStage::Vertex, "", {"PARTICLE"}, ShaderTargetLanguage::WGSL);
    CHECK(pVsW.find("a_inst_position : vec3f") != std::string::npos &&
          pVsW.find("a_color : vec4f") == std::string::npos,
          "the WGSL twin takes the same attributes");
    CHECK(pVsW.find("fn viewDirection") != std::string::npos &&
          pVsW.find("fn viewDirection") < pVsW.find("viewDirection(v.a_inst_position)"),
          "and the helper it billboards with is declared before it is called");
    for (auto lang : {ShaderTargetLanguage::GLSL_ES300, ShaderTargetLanguage::WGSL}) {
        const std::string vertex = ShaderParser::assembleStage(
            particle, ShaderStage::Vertex, "", {"PARTICLE", "ES_LOG_SCENE_DEPTH"}, lang);
        const char* call = lang == ShaderTargetLanguage::WGSL
            ? "out.pos = sceneDepthRasterClip(out.pos)" : "gl_Position = sceneDepthRasterClip(gl_Position)";
        CHECK(vertex.find(call) != std::string::npos,
              "the canonical particle vertex uses the shared logarithmic clipping rule");
    }

    ParsedShader unknownDomain = ShaderParser::parse(FRAG_ONLY_UNKNOWN_DOMAIN);
    CHECK(!unknownDomain.valid, "a domain with no canonical vertex still errors");

    // A .esshader carries no format version, so a shader written before the lit
    // domains were renamed is answered at the parser or nowhere. It must arrive
    // as the domain it means, canonical vertex and all — not merely parse.
    ParsedShader legacyLit = ShaderParser::parse(
        "#pragma shader \"Old\"\n#pragma version 300 es\n#pragma domain Lit2D\n"
        "#pragma fragment\nvoid main() { fragColor = vec4(1.0); }\n#pragma end\n");
    CHECK(legacyLit.valid && legacyLit.domain == "Lit",
          "a shader authored as Lit2D arrives in the Lit domain");
    CHECK(ShaderParser::assembleStage(legacyLit, ShaderStage::Fragment)
              .find("applyLighting2D") != std::string::npos,
          "and gets that domain's injection, not just its name");
    ParsedShader legacyUnlit = ShaderParser::parse(
        "#pragma shader \"OldU\"\n#pragma version 300 es\n#pragma domain Unlit2D\n"
        "#pragma fragment\nvoid main() { fragColor = vec4(1.0); }\n#pragma end\n");
    CHECK(legacyUnlit.valid && legacyUnlit.domain == "Unlit",
          "a shader authored as Unlit2D arrives in the Unlit domain");

    ParsedShader authored = ShaderParser::parse(SRC);
    const std::string av = ShaderParser::assembleStage(authored, ShaderStage::Vertex);
    CHECK(av.find("a_pos") != std::string::npos, "an authored vertex stage is untouched");

    const std::string af = ShaderParser::assembleStage(authored, ShaderStage::Fragment);
    CHECK(av.find("uniform TimeConstants") != std::string::npos &&
          af.find("uniform TimeConstants") != std::string::npos,
          "u_time clock block injected into both stages");
    CHECK(af.find("vec4 u_viewport") != std::string::npos, "u_viewport rides the injected block");
    CHECK(af.find("vec4 u_quality") != std::string::npos, "u_quality rides the injected block");

    ParsedShader reserved = ShaderParser::parse(
        "#pragma shader \"R\"\n#pragma version 300 es\n#pragma domain Unlit\n"
        "#pragma param u_time float default(0)\n"
        "#pragma fragment\nvoid main() {}\n#pragma end\n");
    CHECK(!reserved.valid && reserved.errorMessage.find("reserved") != std::string::npos,
          "a param named after an injected uniform is rejected with a clear error");

    CHECK(av.find("uniform FrameConstants") != std::string::npos &&
          af.find("uniform FrameConstants") != std::string::npos,
          "the view-projection block is injected into both stages");
}

// A shader written before the engine injected FrameConstants declares its own.
// Two declarations of one block name never link, so the authored copy is blanked
// out — with its line count kept, or every compile-log line number after it moves.
static void testHandWrittenFrameBlock() {
    ParsedShader p = ShaderParser::parse(
        "#pragma shader \"Legacy\"\n#pragma version 300 es\n"
        "#pragma vertex\n"
        "layout(location = 0) in vec2 a_pos;\n"
        "layout(std140) uniform FrameConstants {\n"
        "    mat4 u_projection;\n"
        "};\n"
        "// uniform FrameConstants named in a comment stays put\n"
        "void main() { gl_Position = u_projection * vec4(a_pos, 0.0, 1.0); }\n"
        "#pragma end\n"
        "#pragma fragment\nvoid main() {}\n#pragma end\n");
    CHECK(p.valid, "a shader carrying its own frame block still parses");
    if (!p.valid) return;

    const std::string vs = ShaderParser::assembleStage(p, ShaderStage::Vertex);
    CHECK(vs.find("    mat4 u_projection;") == std::string::npos,
          "the authored member is blanked, so only the injected block declares the layout");
    CHECK(vs.find("// uniform FrameConstants named in a comment stays put") != std::string::npos,
          "a comment naming the block is not a declaration and survives");

    const std::string::size_type decl = vs.find("layout(location = 0) in vec2 a_pos;");
    const std::string::size_type note = vs.find("// uniform FrameConstants named");
    CHECK(decl != std::string::npos && note != std::string::npos && decl < note,
          "the authored body survives around the blanked block");
    if (decl == std::string::npos || note == std::string::npos || decl >= note) return;
    CHECK(std::count(vs.begin() + static_cast<long>(decl), vs.begin() + static_cast<long>(note),
                     '\n') == 4,
          "blanking keeps the line count, so compile-log remapping still lands");
}

/**
 * True when no line before the last vertex attribute uses a system value. ANGLE on
 * D3D11 places SV_InstanceID / SV_VertexID in the input signature where the stage first
 * names them and caches input layouts without the signature, so one stage naming one
 * early breaks every program sharing its layout. Textual, so every variant is covered.
 */
static bool systemValuesTrailAttributes(const std::string& src) {
    int line = 0, lastAttribute = -1, firstSystemValue = -1;
    std::istringstream in(src);
    for (std::string text; std::getline(in, text); ++line) {
        const std::size_t lead = text.find_first_not_of(" \t");
        if (lead == std::string::npos || text[lead] == '#' || text.compare(lead, 2, "//") == 0) continue;
        const std::string t = text.substr(lead);
        if (t.rfind("in ", 0) == 0 || (t.rfind("layout", 0) == 0 && t.find(") in ") != std::string::npos)) {
            lastAttribute = line;
        }
        const bool names = t.find("gl_InstanceID") != std::string::npos ||
                           t.find("gl_VertexID") != std::string::npos ||
                           t.find("ES_INSTANCE_ID") != std::string::npos;
        if (names && firstSystemValue < 0) firstSystemValue = line;
    }
    return firstSystemValue < 0 || firstSystemValue > lastAttribute;
}

static void testSystemValuesTrailAttributes() {
    ParsedShader early = ShaderParser::parse(
        "#pragma shader \"Early\"\n#pragma version 300 es\n"
        "#pragma vertex\nint id() { return gl_InstanceID; }\n"
        "layout(location = 0) in vec3 a_position;\n"
        "void main() { gl_Position = vec4(a_position, float(id())); }\n#pragma end\n"
        "#pragma fragment\nout vec4 o;\nvoid main() { o = vec4(1.0); }\n#pragma end\n");
    CHECK(!systemValuesTrailAttributes(ShaderParser::assembleStage(early, ShaderStage::Vertex)),
          "a stage naming gl_InstanceID before its attributes is caught");

    ParsedShader mesh = ShaderParser::parse(esengine::ShaderEmbeds::MESH);
    ParsedShader lit = ShaderParser::parse(FRAG_ONLY_LIT);
    const std::vector<std::vector<std::string>> variants = {
        {}, {"MESH_NORMALS", "LIT"}, {"MESH_NORMALS", "LIT", "SKINNED"}, {"SHADOW_DEPTH"},
        {"MESH_NORMALS", "LIT", "MESH_LIGHTMAP", "ES_RECEIVE_SHADOW", "ES_ENV_MAP"}};
    bool meshTrails = true;
    for (const auto& features : variants) {
        meshTrails = meshTrails && systemValuesTrailAttributes(
            ShaderParser::assembleStage(mesh, ShaderStage::Vertex, "", features));
    }
    CHECK(meshTrails, "mesh.esshader names no system value before its attributes");

    bool canonicalTrails = true;
    for (const auto& features : std::vector<std::vector<std::string>>{
             {"MESH"}, {"MESH", "MESH_NORMALS", "SKINNED"}, {"MESH", "MESH_LIGHTMAP"}, {"PARTICLE"}}) {
        canonicalTrails = canonicalTrails && systemValuesTrailAttributes(
            ShaderParser::assembleStage(lit, ShaderStage::Vertex, "", features));
    }
    CHECK(canonicalTrails, "the canonical material vertex names no system value before its attributes");
}

// A material's own vertex hook: the canonical MESH vertex stage calls it on the local-space
// vertex (after the morph, before the pose); a material without one assembles as it always has.
static const char* HOOKED_LIT = R"(#pragma shader "Hooked"
#pragma version 300 es
#pragma domain Lit
#pragma param u_bend float default(0.5)
#pragma vertexbounds 12.5

#pragma vertexoffset
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    local.x += sin(u_time.x) * u_bend;
}
#pragma end

#pragma vertexoffset wgsl
fn esMaterialVertex(local : ptr<function, vec3f>, localNormal : ptr<function, vec3f>, uv : vec2f) {
    (*local).x = (*local).x + sin(tc.u_time.x) * mc.u_bend;
}
#pragma end

#pragma fragment
precision mediump float;
in vec4 v_color;
in highp vec2 v_worldPos;
out vec4 fragColor;
void main() { fragColor = v_color; }
#pragma end

#pragma fragment wgsl
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f { return v.v_color; }
#pragma end
)";

static void testVertexHook() {
    ParsedShader p = ShaderParser::parse(HOOKED_LIT);
    CHECK(p.valid, "a shader with a vertex hook parses");
    CHECK(p.vertexHook.find("esMaterialVertex") != std::string::npos, "the GLSL hook is captured");
    CHECK(p.wgslVertexHook.find("esMaterialVertex") != std::string::npos, "the WGSL hook is captured");
    CHECK(p.vertexBounds > 12.4f && p.vertexBounds < 12.6f, "#pragma vertexbounds is captured");
    CHECK(p.vertexIsCanonical, "a hooked shader still takes the engine's vertex stage");

    const std::string vs = ShaderParser::assembleStage(p, ShaderStage::Vertex, "", {"MESH", "MESH_NORMALS"});
    CHECK(vs.find("void esMaterialVertex(") != std::string::npos, "GLSL: the hook is defined in the vertex stage");
    CHECK(vs.find("esMaterialVertex(local, localNormal, a_texCoord);") != std::string::npos, "GLSL: the hook is called");
    CHECK(vs.find("esApplyMorph(local, localNormal);") < vs.find("esMaterialVertex(local, localNormal, a_texCoord);"),
          "GLSL: the hook runs after the morph target");
    CHECK(vs.find("esMaterialVertex(local, localNormal, a_texCoord);") < vs.find("vec4 world = esInstanceModel()"),
          "GLSL: the hook runs before the vertex is placed in the world");
    CHECK(vs.find("uniform MaterialConstants") != std::string::npos, "GLSL: the hook can read the material's params");

    const std::string ws = ShaderParser::assembleStage(p, ShaderStage::Vertex, "", {"MESH", "MESH_NORMALS"}, ShaderTargetLanguage::WGSL);
    CHECK(ws.find("fn esMaterialVertex(") != std::string::npos, "WGSL: the hook is defined in the vertex stage");
    CHECK(ws.find("esMaterialVertex(&local, &localNormal, v.a_texCoord);") != std::string::npos, "WGSL: the hook is called");
    CHECK(ws.find("var<uniform> mc : MaterialConstants") != std::string::npos, "WGSL: the hook can read the material's params");
    // The hook reads the mesh's second uv where the mesh has one, and zero where it has none: one hook serves both.
    CHECK(ws.find("#ifdef MESH_LIGHTMAP\n    es_vertexUv1 = v.a_texCoord1;\n#else\n    es_vertexUv1 = vec2f(0.0);\n#endif\n    esMaterialVertex(") != std::string::npos
              || ws.find("es_vertexUv1 = vec2f(0.0);") != std::string::npos, "WGSL: a mesh with no second uv hands the hook zero");
    const std::string wsUv = ShaderParser::assembleStage(p, ShaderStage::Vertex, "", {"MESH", "MESH_NORMALS", "MESH_LIGHTMAP"}, ShaderTargetLanguage::WGSL);
    CHECK(wsUv.find("es_vertexUv1 = v.a_texCoord1;") != std::string::npos, "WGSL: a mesh with a second uv hands it to the hook");

    // A skinned mesh's second uv, which it reads no bake through, reaches a hook under MESH_UV1.
    const std::string wsUv1 = ShaderParser::assembleStage(p, ShaderStage::Vertex, "", {"MESH", "SKINNED", "MESH_UV1"}, ShaderTargetLanguage::WGSL);
    CHECK(wsUv1.find("@location(7) a_texCoord1") != std::string::npos && wsUv1.find("es_vertexUv1 = v.a_texCoord1;") != std::string::npos,
          "WGSL: MESH_UV1 declares the second uv and hands it to the hook");
    const std::string vsUv1 = ShaderParser::assembleStage(p, ShaderStage::Vertex, "", {"MESH", "SKINNED", "MESH_UV1"});
    CHECK(vsUv1.find("in vec2 a_texCoord1;") != std::string::npos && vsUv1.find("es_vertexUv1 = a_texCoord1;") != std::string::npos,
          "GLSL: MESH_UV1 declares the second uv and hands it to the hook");
    // What takes the vertex into the world reaches the hook: the blend of bones when skinned, else the placement; and the colour
    // the hook leaves reaches the fragment of a skinned draw too.
    const std::string skinned = ShaderParser::assembleStage(p, ShaderStage::Vertex, "", {"MESH", "SKINNED"});
    CHECK(skinned.find("es_vertexToWorld = a_weights.x * u_bones[a_joints.x]") < skinned.find("esMaterialVertex(local, localNormal, a_texCoord);")
              && skinned.find("es_vertexToWorld = esInstanceModel();") != std::string::npos
              && skinned.find("v_color = es_vertexColor * esInstanceTint();") != std::string::npos
              && skinned.find("v_color = a_color * esInstanceTint();") == std::string::npos,
          "GLSL: a skinned hook gets its blend of bones before it runs, and its colour reaches the fragment");
    const std::string wsSkinned = ShaderParser::assembleStage(p, ShaderStage::Vertex, "", {"MESH", "SKINNED"}, ShaderTargetLanguage::WGSL);
    CHECK(wsSkinned.find("es_vertexToWorld = v.a_weights.x * skin.bones[v.a_joints.x]") < wsSkinned.find("esMaterialVertex(&local, &localNormal, v.a_texCoord);")
              && wsSkinned.find("out.v_color = v.a_color * esInstanceTint();") == std::string::npos,
          "WGSL: a skinned hook gets its blend of bones before it runs, and its colour reaches the fragment");

    // The hook is for resident meshes. Without MESH the call is compiled out, 2D batches draw as before.
    const std::string batch = ShaderParser::assembleStage(p, ShaderStage::Vertex, "", {});
    CHECK(batch.find("#define MESH") == std::string::npos
              && batch.find("#ifdef MESH\nhighp vec4 es_vertexColor;\nhighp vec2 es_vertexUv1;\nhighp mat4 es_vertexToWorld;\nvoid esMaterialVertex(") != std::string::npos
              && batch.find("#ifdef MESH\n    vec3 local = a_position;") != std::string::npos,
          "GLSL: the hook and its call sit under MESH, so a 2D batch variant compiles them out");

    // A shader with no hook assembles with no trace of one.
    ParsedShader plain = ShaderParser::parse(FRAG_ONLY_LIT);
    const std::string pv = ShaderParser::assembleStage(plain, ShaderStage::Vertex, "", {"MESH"});
    CHECK(pv.find("esMaterialVertex") == std::string::npos && pv.find("@@") == std::string::npos,
          "a shader without a hook has no hook, and no leftover placeholder");
    CHECK(plain.vertexBounds == 0.0f, "no bounds expansion without a hook");
}

// The shadow program a bent material gets: the engine's mesh depth shader with the material's hook and
// params grafted on, so the caster bends where the lit surface does.
static void testShadowGraft() {
    ParsedShader material = ShaderParser::parse(HOOKED_LIT);
    ParsedShader depth = ShaderParser::parse(esengine::ShaderEmbeds::MESH);
    CHECK(material.valid && depth.valid, "the material and the mesh depth shader both parse");
    depth.properties = material.properties;
    depth.materialBlockSize = material.materialBlockSize;
    depth.vertexHook = material.vertexHook;
    depth.wgslVertexHook = material.wgslVertexHook;
    const std::vector<std::string> features{"MESH_NORMALS", "SHADOW_DEPTH", "ES_MATERIAL_VERTEX"};

    const std::string vs = ShaderParser::assembleStage(depth, ShaderStage::Vertex, "", features);
    CHECK(vs.find("void esMaterialVertex(") != std::string::npos, "depth GLSL: the material's hook is defined");
    CHECK(vs.find("esMaterialVertex(local, localNormal, a_texCoord);") != std::string::npos, "depth GLSL: the hook is called");
    CHECK(vs.find("@@ES_VERTEX_HOOK@@") == std::string::npos, "depth GLSL: the marker is replaced");
    CHECK(vs.find("uniform MaterialConstants") != std::string::npos, "depth GLSL: the material's block is declared for the hook");

    const std::string ws = ShaderParser::assembleStage(depth, ShaderStage::Vertex, "", features, ShaderTargetLanguage::WGSL);
    CHECK(ws.find("fn esMaterialVertex(") != std::string::npos, "depth WGSL: the material's hook is defined");
    CHECK(ws.find("esMaterialVertex(&local, &localNormal, v.a_texCoord);") != std::string::npos, "depth WGSL: the hook is called");
    CHECK(ws.find("var<uniform> mc : MaterialConstants") != std::string::npos, "depth WGSL: the material's block is declared");

    // Without the feature the stock depth shader is untouched, hook or no hook.
    ParsedShader stock = ShaderParser::parse(esengine::ShaderEmbeds::MESH);
    const std::string plain = ShaderParser::assembleStage(stock, ShaderStage::Vertex, "", {"SHADOW_DEPTH"});
    CHECK(plain.find("esMaterialVertex(local") == std::string::npos || plain.find("#ifdef ES_MATERIAL_VERTEX") != std::string::npos,
          "the stock depth shader's call sits under ES_MATERIAL_VERTEX");
}

static void testWorldVertexPosition() {
    const ParsedShader material = ShaderParser::parse(std::string("#pragma feature ES_VERTEX_WORLD_POSITION\n") + HOOKED_LIT);
    ParsedShader depth = ShaderParser::parse(esengine::ShaderEmbeds::MESH);
    depth.vertexHook = material.vertexHook;
    depth.wgslVertexHook = material.wgslVertexHook;
    depth.features = material.features;

    const auto vertex = [&](const ParsedShader& shader, const std::vector<std::string>& features, ShaderTargetLanguage target) {
        return ShaderParser::assembleStage(shader, ShaderStage::Vertex, "", features, target);
    };
    for (const auto target : {ShaderTargetLanguage::GLSL_ES300, ShaderTargetLanguage::WGSL}) {
        for (const auto& shader : {material, depth}) {
            const std::vector<std::string> features = shader.vertexIsCanonical
                ? std::vector<std::string>{"MESH"}
                : std::vector<std::string>{"SHADOW_DEPTH", "ES_MATERIAL_VERTEX"};
            const std::string source = vertex(shader, features, target);
            const auto declaration = source.find(target == ShaderTargetLanguage::WGSL
                ? "var<private> es_vertexWorldPosition : vec4f;" : "highp vec4 es_vertexWorldPosition");
            const auto call = source.find(target == ShaderTargetLanguage::WGSL
                ? "esMaterialVertex(&local" : "esMaterialVertex(local");
            const auto use = source.find("es_vertexWorldPosition.w > 0.0");
            CHECK(use != std::string::npos && declaration < call && call < use,
                  "the world-position hook is initialized before it runs and consumed after it runs");
            CHECK(source.find("@@ES_WORLD_VERTEX_DECL@@") == std::string::npos,
                  "the world-position hook declaration marker is resolved");
        }
        const auto batch = vertex(material, {}, target);
        const auto skinned = vertex(material, {"MESH", "SKINNED"}, target);
        const std::string enabled = target == ShaderTargetLanguage::WGSL ? "var<private> es_vertexWorldPosition" : "#define ES_VERTEX_WORLD_POSITION";
        CHECK(batch.find(enabled) == std::string::npos, "batch draws do not enable the world-position override");
        CHECK(skinned.find(enabled) == std::string::npos, "skinned draws do not enable the world-position override");
    }
}

// A phone's GLES driver tokenizes the groups an #ifdef skips, so a marker left under one fails the compile there
// ("Unknown character '@'") while ANGLE, on the web, passes it. The stock mesh shader takes no hook: nothing may remain.
static void testNoMarkerLeftWithoutHook() {
    std::printf("\n-- no hook leaves no marker --\n");
    const ParsedShader stock = ShaderParser::parse(esengine::ShaderEmbeds::MESH);
    CHECK(stock.valid && stock.vertexHook.empty(), "the stock mesh shader parses, with no hook");
    for (const std::vector<std::string>& features : std::vector<std::vector<std::string>>{
             {}, {"SHADOW_DEPTH"}, {"MESH", "MESH_NORMALS"}, {"SKINNED"}}) {
        const std::string glsl = ShaderParser::assembleStage(stock, ShaderStage::Vertex, "", features, ShaderTargetLanguage::GLSL_ES300);
        CHECK(glsl.find("@@") == std::string::npos, "GLSL vertex stage: no marker left");
        const std::string wgsl = ShaderParser::assembleStage(stock, ShaderStage::Vertex, "", features, ShaderTargetLanguage::WGSL);
        CHECK(wgsl.find("@@") == std::string::npos, "WGSL vertex stage: no marker left");
    }
}

/** Whether `at` lies in a branch that requires the define to be absent. */
static bool underIfndef(const std::string& source, size_t at, const std::string& name) {
    enum class Guard { Other, Defined, Undefined };
    std::vector<Guard> open;
    for (size_t line = 0; line < at;) {
        size_t end = source.find('\n', line);
        if (end == std::string::npos || end > at) break;
        const size_t first = source.find_first_not_of(" \t", line);
        if (first < end && source[first] == '#') {
            const std::string text = source.substr(first, end - first);
            if (text.rfind("#if", 0) == 0) {
                open.push_back(text == "#ifndef " + name ? Guard::Undefined
                    : text == "#ifdef " + name ? Guard::Defined : Guard::Other);
            } else if (text.rfind("#else", 0) == 0 && !open.empty()) {
                if (open.back() == Guard::Defined) open.back() = Guard::Undefined;
                else if (open.back() == Guard::Undefined) open.back() = Guard::Defined;
            } else if (text.rfind("#endif", 0) == 0 && !open.empty()) {
                open.pop_back();
            }
        }
        line = end + 1;
    }
    for (const Guard guard : open) {
        if (guard == Guard::Undefined) return true;
    }
    return false;
}

static void testLightingDirect() {
    std::printf("\n-- #pragma lighting direct --\n");
    std::string plain(DIRECT_LIT);
    const std::string pragma = "#pragma lighting direct\n";
    plain.erase(plain.find(pragma), pragma.size());
    const ParsedShader direct = ShaderParser::parse(DIRECT_LIT);
    const ParsedShader full = ShaderParser::parse(plain);
    CHECK(direct.valid && direct.lightingDirect, "the directive is read");
    CHECK(full.valid && !full.lightingDirect, "a lit shader that does not ask keeps everything");
    const std::vector<std::string> mesh{"MESH", "MESH_NORMALS", "ES_RECEIVE_SHADOW", "ES_SURFACE_3D"};
    // GLSL keeps its conditionals for the driver's preprocessor, so there the define is what can be seen.
    const std::string glslOn = ShaderParser::assembleStage(direct, ShaderStage::Fragment, "", mesh, ShaderTargetLanguage::GLSL_ES300);
    const std::string glslOff = ShaderParser::assembleStage(full, ShaderStage::Fragment, "", mesh, ShaderTargetLanguage::GLSL_ES300);
    CHECK(glslOn.find("#define ES_LIGHT_DIRECT") != std::string::npos, "GLSL is compiled with the define");
    CHECK(glslOff.find("#define ES_LIGHT_DIRECT") == std::string::npos, "GLSL that did not ask is not");
    for (const char* guarded : {"k = nextTiledLight();", "atten *= shapeFactor2D", "atten *= mix(1.0, shadowFactor2D", "u_shadowTaps[softAt + n]", "reachHair"}) {
        const size_t at = glslOn.find(guarded);
        CHECK(at != std::string::npos && underIfndef(glslOn, at, "ES_LIGHT_DIRECT"), guarded);
    }
    // WGSL has no preprocessor: what the directive removes is gone from the text.
    const std::string on = ShaderParser::assembleStage(direct, ShaderStage::Fragment, "", mesh, ShaderTargetLanguage::WGSL);
    const std::string off = ShaderParser::assembleStage(full, ShaderStage::Fragment, "", mesh, ShaderTargetLanguage::WGSL);
    for (const char* gone : {"k = nextTiledLight();", "atten *= shapeFactor2D", "atten *= mix(1.0, shadowFactor2D", "u_shadowTaps[softAt + n]", "reachHair"}) {
        CHECK(off.find(gone) != std::string::npos, gone);
        CHECK(on.find(gone) == std::string::npos, gone);
    }
    CHECK(on.find("shadeLight(") != std::string::npos && on.find("shadowTap(c + vec2f") != std::string::npos, "the block's lights and the hard shadow stay");
    CHECK(off.find("if (src <= 0.0 || g_shadowHard > 0.5) {") != std::string::npos, "with everything, a source with size takes the soft path");
    const std::string hardReturn = "return shadowTent(at0, lo, hi, here);";
    const size_t hard = on.find(hardReturn);
    const size_t afterHard = hard == std::string::npos ? hard : on.find_first_not_of(" \t\r\n", hard + hardReturn.size());
    CHECK(afterHard != std::string::npos && on[afterHard] == '}'
          && on.find("if (src <= 0.0 || g_shadowHard > 0.5) {") == std::string::npos,
          "a source with size is shadowed hard, not left unshadowed, when the soft path is compiled out");

    std::vector<std::string> asked = mesh;
    asked.push_back("ES_LIGHT_DIRECT");
    const std::string byQuality = ShaderParser::assembleStage(full, ShaderStage::Fragment, "", asked, ShaderTargetLanguage::WGSL);
    CHECK(byQuality == on, "a renderer that asks for direct lighting compiles what the directive does");
    const std::string both = ShaderParser::assembleStage(direct, ShaderStage::Fragment, "", asked, ShaderTargetLanguage::GLSL_ES300);
    const size_t first = both.find("#define ES_LIGHT_DIRECT");
    CHECK(first != std::string::npos && both.find("#define ES_LIGHT_DIRECT", first + 1) == std::string::npos,
          "asked by the shader and the renderer, the define is written once");
}

// lighting: mobile (ES_LIGHT_MOBILE, with direct): the small-GPU composition is in GLSL's lighting header, under its own switch, and
// a program that does not ask has none of it. The engine's own mesh shader takes it as MeshPlugin's MESH_VARIANT_MOBILE.
static void testLightingMobile() {
    std::printf("\n-- lighting mobile --\n");
    const ParsedShader full = ShaderParser::parse(DIRECT_LIT);
    const ParsedShader engineMesh = ShaderParser::parse(esengine::ShaderEmbeds::MESH);
    CHECK(full.valid && engineMesh.valid, "both shaders parse");
    std::vector<std::string> lit{"MESH", "MESH_NORMALS", "ES_RECEIVE_SHADOW", "ES_SURFACE_3D", "ES_LIGHT_DIRECT"};
    std::vector<std::string> mobile = lit;
    mobile.push_back("ES_LIGHT_MOBILE");
    for (const ParsedShader* shader : {&full, &engineMesh}) {
        std::vector<std::string> meshLit{"MESH_NORMALS", "LIT", "ES_RECEIVE_SHADOW", "ES_SURFACE_3D", "ES_LIGHT_DIRECT"};
        std::vector<std::string> meshMobile = meshLit;
        meshMobile.push_back("ES_LIGHT_MOBILE");
        const bool engine = shader == &engineMesh;
        const std::string on = ShaderParser::assembleStage(*shader, ShaderStage::Fragment, "", engine ? meshMobile : mobile, ShaderTargetLanguage::GLSL_ES300);
        const std::string off = ShaderParser::assembleStage(*shader, ShaderStage::Fragment, "", engine ? meshLit : lit, ShaderTargetLanguage::GLSL_ES300);
        CHECK(on.find("#define ES_LIGHT_MOBILE") != std::string::npos, engine ? "the mesh shader is compiled with the define" : "a lit shader is compiled with the define");
        CHECK(off.find("#define ES_LIGHT_MOBILE") == std::string::npos, "a program that did not ask is not");
        for (const char* part : {"mobileSunShadow(worldPos, ndotl", "mobileEnvIrradiance(N)", "mobileEnvRadiance(reflect(-V, N), roughness)"}) {
            const size_t at = on.find(part);
            CHECK(at != std::string::npos && !underIfndef(on, at, "ES_LIGHT_MOBILE"), part);
        }
        // WGSL has no preprocessor: the composition is in the text asked for it and gone from the text that was not.
        const std::string wOn = ShaderParser::assembleStage(*shader, ShaderStage::Fragment, "", engine ? meshMobile : mobile, ShaderTargetLanguage::WGSL);
        const std::string wOff = ShaderParser::assembleStage(*shader, ShaderStage::Fragment, "", engine ? meshLit : lit, ShaderTargetLanguage::WGSL);
        for (const char* part : {"mobileSunShadow(worldPos, ndotl", "mobileEnvIrradiance(N)", "mobileEnvRadiance(reflect(-V, N), roughness)"}) {
            CHECK(wOn.find(part) != std::string::npos, part);
            CHECK(wOff.find(part) == std::string::npos, part);
        }
        CHECK(wOn.find("var reach3D") == std::string::npos && wOff.find("var reach3D") != std::string::npos,
              "WGSL with the composition drops the full lighting body");
        // A draw no light reaches: the lights leave the program, and what the surface answers its surroundings with stays.
        std::vector<std::string> unlit = engine ? meshMobile : mobile;
        unlit.push_back("ES_NO_DIRECT_LIGHT");
        const std::string dark = ShaderParser::assembleStage(*shader, ShaderStage::Fragment, "", unlit, ShaderTargetLanguage::GLSL_ES300);
        CHECK(underIfndef(dark, dark.find("mobileSunShadow(worldPos, ndotl"), "ES_NO_DIRECT_LIGHT"), "GLSL puts the sun under the switch");
        CHECK(!underIfndef(dark, dark.find("mobileEnvRadiance(reflect(-V, N), roughness)"), "ES_NO_DIRECT_LIGHT"), "and not the reflection");
        const std::string wDark = ShaderParser::assembleStage(*shader, ShaderStage::Fragment, "", unlit, ShaderTargetLanguage::WGSL);
        CHECK(wDark.find("mobileSunShadow(worldPos, ndotl") == std::string::npos && wDark.find("var leftOut") == std::string::npos && wOn.find("var leftOut") != std::string::npos,
              "WGSL drops the sun and the loop");
        CHECK(wDark.find("mobileEnvRadiance(reflect(-V, N), roughness)") != std::string::npos, "and keeps the reflection");
    }
}

// A surface that draws a lightmap leaves out the lights whose direct light the bake holds (u_bakedLights), in the full composition and
// the mobile one, on both languages; a surface without one has nothing of it.
static void testBakedLightsLeftOut() {
    std::printf("\n-- baked lights left out of lightmapped surfaces --\n");
    const ParsedShader engineMesh = ShaderParser::parse(esengine::ShaderEmbeds::MESH);
    for (const bool mobile : {false, true}) {
        std::vector<std::string> base{"MESH_NORMALS", "LIT", "ES_RECEIVE_SHADOW", "ES_SURFACE_3D", "ES_LIGHT_DIRECT"};
        if (mobile) base.push_back("ES_LIGHT_MOBILE");
        std::vector<std::string> mapped = base;
        mapped.push_back("MESH_LIGHTMAP");
        const std::string glslOn = ShaderParser::assembleStage(engineMesh, ShaderStage::Fragment, "", mapped, ShaderTargetLanguage::GLSL_ES300);
        const size_t at = glslOn.find("u_bakedLights.x");
        CHECK(at != std::string::npos, mobile ? "GLSL mobile reads the baked lights" : "GLSL reads the baked lights");
        const std::string wOn = ShaderParser::assembleStage(engineMesh, ShaderStage::Fragment, "", mapped, ShaderTargetLanguage::WGSL);
        const std::string wOff = ShaderParser::assembleStage(engineMesh, ShaderStage::Fragment, "", base, ShaderTargetLanguage::WGSL);
        CHECK(wOn.find("lc.u_bakedLights") != std::string::npos, mobile ? "WGSL mobile reads them with a lightmap" : "WGSL reads them with a lightmap");
        CHECK(wOff.find("lc.u_bakedLights") == std::string::npos, "WGSL without a lightmap does not");
        if (mobile) {
            const std::string glslOff = ShaderParser::assembleStage(engineMesh, ShaderStage::Fragment, "", base, ShaderTargetLanguage::GLSL_ES300);
            CHECK(glslOff.find("leftOut |= ~loopLightsInSpace(") != std::string::npos, "GLSL mobile leaves out the lights its screen tile cannot reach");
            CHECK(wOff.find("leftOut = leftOut | ~loopLightsInSpace(") != std::string::npos, "WGSL mobile leaves them out too");
        }
    }
}

// The indirect light of a flat surface (no ES_SURFACE_3D: a lit sprite, a tilemap, a 2D mesh) is the environment, read without the
// probe run: only resident 3D geometry is given one, and D3D's compiler spent about a second on the dynamically indexed run.
static void testFlatIndirectLight() {
    std::printf("\n-- flat surfaces take the environment without the probe run --\n");
    std::string plain(DIRECT_LIT);
    const std::string pragma = "#pragma lighting direct\n";
    plain.erase(plain.find(pragma), pragma.size());
    const ParsedShader lit = ShaderParser::parse(plain);
    const auto indirect = [](const std::string& text, const char* head) {
        const size_t at = text.find(head);
        return at == std::string::npos ? std::string() : text.substr(at, text.find("\n}\n", at) - at);
    };
    const std::vector<std::string> mesh{"MESH", "MESH_NORMALS", "ES_RECEIVE_SHADOW", "ES_SURFACE_3D"};
    // Sheen uses the same occluded indirect light, before direct lights accumulate into lit.
    for (const auto lang : {ShaderTargetLanguage::GLSL_ES300, ShaderTargetLanguage::WGSL}) {
        const auto stage = ShaderParser::assembleStage(lit, ShaderStage::Fragment, "", mesh, lang);
        const auto brdf = indirect(stage, "applyLightingSurfaceBRDF(");
        const auto sample = brdf.find("indirectIrradiance(N)");
        CHECK(sample != std::string::npos && brdf.find("indirectIrradiance(N)", sample + 1) == std::string::npos
              && brdf.find("lit = indirectLight") != std::string::npos
              && brdf.find("indirectLight * sheenAlbedo") != std::string::npos,
              "the base and sheen lobes share one indirect irradiance sample without sharing direct light");
    }
    const std::string flat = indirect(ShaderParser::assembleStage(lit, ShaderStage::Fragment, "", {}, ShaderTargetLanguage::WGSL),
                                      "fn indirectIrradiance(");
    const std::string solid = indirect(ShaderParser::assembleStage(lit, ShaderStage::Fragment, "", mesh, ShaderTargetLanguage::WGSL),
                                       "fn indirectIrradiance(");
    CHECK(!flat.empty() && flat.find("u_probeIrradiance") == std::string::npos && flat.find("result = envIrradiance(N);") != std::string::npos,
          "WGSL: a flat surface's indirect light is the environment, with no read of the probe run");
    CHECK(solid.find("pc.u_probeIrradiance[base].w") != std::string::npos && solid.find("shIrradiance(sh, N)") != std::string::npos,
          "WGSL: resident 3D geometry still reads its probe run");
    // GLSL keeps its conditionals for the driver: every read of the run is under ES_SURFACE_3D, and the other side is the environment.
    const std::string glsl = indirect(ShaderParser::assembleStage(lit, ShaderStage::Fragment, "", {}, ShaderTargetLanguage::GLSL_ES300),
                                      "highp vec3 indirectIrradiance(");
    const size_t guard = glsl.find("#ifdef ES_SURFACE_3D");
    const size_t other = glsl.find("#else\n    result = envIrradiance(N);\n#endif");
    const size_t firstRead = glsl.find("u_probeIrradiance");
    const size_t lastRead = glsl.rfind("u_probeIrradiance");
    CHECK(guard != std::string::npos && other != std::string::npos && firstRead > guard && lastRead < other,
          "GLSL: the probe run is read only under ES_SURFACE_3D");
}

static ParsedShader paramShader(const char* domain, const char* param) {
    std::string src = std::string("#pragma shader \"P\"\n#pragma version 300 es\n#pragma domain ") + domain +
        "\n#pragma param " + param + " color default(0.3,0.3,0.3,1)\n#pragma fragment\nprecision highp float;\n"
        "out vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n#pragma end\n";
    return ShaderParser::parse(src);
}

static void testParamsTheEngineDeclares() {
    std::printf("\n-- #pragma param names the engine declares --\n");
    for (const char* name : {"u_ambient", "u_lights", "u_shadowMatrix", "u_envIrradiance"}) {
        const ParsedShader lit = paramShader("Lit", name);
        CHECK(!lit.valid && lit.errorMessage.find("is reserved") != std::string::npos
              && lit.errorMessage.find("LightConstants") != std::string::npos, name);
    }
    CHECK(paramShader("Unlit", "u_ambient").valid, "a name the Lit block takes is free in an Unlit shader, which has no light block");
    const ParsedShader time = paramShader("Unlit", "u_time");
    CHECK(!time.valid && time.errorMessage.find("u_time.x = seconds") != std::string::npos, "the clock is reserved everywhere, and the error says how to read it");
    CHECK(!paramShader("Lit", "u_projection").valid, "so is the frame's projection");
    CHECK(paramShader("Lit", "u_tint").valid && paramShader("Lit", "u_skyAmbient").valid, "a name of the author's own is taken as it is");
}

static void testFeaturesRead() {
    const std::vector<std::string> resident = {"MESH", "MESH_NORMALS", "ES_RECEIVE_SHADOW", "ES_ENV_MAP", "ES_SURFACE_3D"};
    const ParsedShader unlit = ShaderParser::parse(FRAG_ONLY_UNLIT);
    const auto unlitRead = ShaderParser::featuresRead(unlit, resident);
    const auto has = [](const std::vector<std::string>& list, const char* f) { return std::find(list.begin(), list.end(), f) != list.end(); };
    CHECK(!has(unlitRead, "ES_ENV_MAP"), "an unlit surface does not read the environment map, so it is not one of its features");
    CHECK(has(unlitRead, "MESH") && has(unlitRead, "MESH_NORMALS"), "what the engine's vertex stage reads stays");
    const auto withEnv = ShaderParser::featuresRead(unlit, resident);
    std::vector<std::string> withoutEnv = resident;
    withoutEnv.erase(std::find(withoutEnv.begin(), withoutEnv.end(), "ES_ENV_MAP"));
    CHECK(ShaderParser::assembleStage(unlit, ShaderStage::Fragment, "", withEnv) == ShaderParser::assembleStage(unlit, ShaderStage::Fragment, "", ShaderParser::featuresRead(unlit, withoutEnv))
          && ShaderParser::assembleStage(unlit, ShaderStage::Vertex, "", withEnv) == ShaderParser::assembleStage(unlit, ShaderStage::Vertex, "", ShaderParser::featuresRead(unlit, withoutEnv)),
          "with and without an environment map the unlit surface is one program");
    const ParsedShader lit = ShaderParser::parse(FRAG_ONLY_LIT);
    CHECK(has(ShaderParser::featuresRead(lit, resident), "ES_ENV_MAP"), "a lit surface reads the environment map and keeps it");
}

// A material's own fragment under a soft UI mask is wrapped to fade as the batch shader does: the ClipConstants block and the fade
// at the fragment's framebuffer position, applied to the author's colour after any premultiply.
static void testSoftClipWrap() {
    const auto has = [](const std::string& s, const char* what) { return s.find(what) != std::string::npos; };
    const std::string glsl = "out vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }\n";
    const std::string soft = ShaderParser::wrapFragmentOutput(glsl, ShaderTargetLanguage::GLSL_ES300, false, true);
    CHECK(has(soft, "void es_author_fragment()") && has(soft, "uniform ClipConstants"), "GLSL: the author's main is wrapped beside the clip block");
    CHECK(has(soft, "fragColor.a *= es_softClip(gl_FragCoord.xy);") && !has(soft, "fragColor.rgb *= fragColor.a"),
          "GLSL: a straight colour fades by its coverage alone");
    const std::string both = ShaderParser::wrapFragmentOutput(glsl, ShaderTargetLanguage::GLSL_ES300, true, true);
    CHECK(both.find("fragColor.rgb *= fragColor.a") < both.find("fragColor *= es_softClip"), "GLSL: premultiplied first, then all of it fades");
    CHECK(!has(ShaderParser::premultiplyOutput(glsl, ShaderTargetLanguage::GLSL_ES300), "ClipConstants"), "GLSL: a premultiply alone declares no clip");

    const std::string wgsl = "struct VSOut {\n    @builtin(position) pos : vec4f,\n    @location(0) v_color : vec4f,\n};\n"
                             "@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {\n    return v.v_color;\n}\n";
    const std::string w = ShaderParser::wrapFragmentOutput(wgsl, ShaderTargetLanguage::WGSL, false, true);
    CHECK(has(w, "fn es_author_fragment(v : VSOut) -> vec4f") && has(w, "@group(0) @binding(6) var<uniform> es_clip"),
          "WGSL: the author's entry becomes a function beside the clip binding");
    CHECK(has(w, "@fragment fn fs_main(v : VSOut) -> @location(0) vec4f") && has(w, "es_softClip(v.pos.xy)"),
          "WGSL: the fade reads the position the VSOut already carries");
    const std::string bare = "@fragment fn fs_main(@location(0) c : vec4f) -> @location(0) vec4f {\n    return c;\n}\n";
    const std::string b = ShaderParser::wrapFragmentOutput(bare, ShaderTargetLanguage::WGSL, false, true);
    CHECK(has(b, "@builtin(position) es_frag_pos : vec4f") && has(b, "es_softClip(es_frag_pos.xy)") && has(b, "es_author_fragment(c)"),
          "WGSL: an entry with no position is given one by its wrapper");
}

static void testSceneDistanceFogOutput() {
    const auto material = ShaderParser::parse(R"shader(#pragma shader "Depth fog material"
#pragma version 300 es
#pragma domain Unlit
#pragma fragment
#if defined(ES_GBUFFER)
layout(location = 1) out vec4 surface;
layout(location = 0) out vec4 color;
#else
out vec4 color;
#endif
void main() { color = vec4(1.0); }
#pragma end
)shader");
    const auto fragment = ShaderParser::assembleStage(material, ShaderStage::Fragment, "", {"ES_GBUFFER"});
    const auto fog = fragment.find("color.rgb = mix(color.rgb, fog * coverage, factor);");
    CHECK(fog != std::string::npos && fragment.find("surface.rgb = mix") == std::string::npos,
          "distance fog wraps the scene colour output");
    CHECK(fragment.find("#ifndef VULKAN\n#undef main\nuniform highp float u_esFogDepthWriter;") != std::string::npos,
          "the WGSL translation compiles the material without the GL fog epilogue");
    const auto soft = ShaderParser::wrapFragmentOutput(fragment, ShaderTargetLanguage::GLSL_ES300, false, true);
    CHECK(soft.find("void main() { color = vec4(1.0); }") < soft.find("#undef main")
          && soft.find("#undef main") < soft.find("void es_author_fragment()"),
          "soft clipping wraps the outer entry point after distance fog");
    const auto checkpoint = ShaderParser::mirrorFragmentColor(soft);
    CHECK(checkpoint.find("void main() { color = vec4(1.0); }") < checkpoint.find("#undef main") &&
          checkpoint.find("#undef main") < checkpoint.find("void es_checkpoint_main()") &&
          checkpoint.find("es_checkpoint_main(); es_checkpoint_color = color;") != std::string::npos,
          "checkpoint copies primary colour after both material fog and soft clipping");

    const auto shadows = ShaderParser::assembleStage(material, ShaderStage::Fragment, "", {"SHADOW_DEPTH"});
    CHECK(shadows.find("u_esFogDepthWriter") == std::string::npos, "shadow programs omit the colour epilogue");
    const auto custom = ShaderParser::parse(R"shader(#pragma shader "Depth override"
#pragma version 300 es
#pragma domain Unlit
#pragma fragment
out vec4 color;
void main() { gl_FragDepth = 0.5; color = vec4(1.0); }
#pragma end
)shader");
    const auto depth = ShaderParser::assembleStage(custom, ShaderStage::Fragment);
    CHECK(depth.find("u_esFogDepthWriter") == std::string::npos, "authored depth keeps the post-process path");
}

static void testSceneHeightFogPrograms() {
    const auto has = [](const std::string& text, const char* what) { return text.find(what) != std::string::npos; };
    const auto material = ShaderParser::parse(R"shader(#pragma shader "Height fog material"
#pragma version 300 es
#pragma domain Unlit
#pragma vertex
layout(location = 0) in vec3 a_position;
void main() { gl_Position = vec4(a_position, 1.0); }
#pragma end
#pragma fragment
out vec4 color;
void main() { color = vec4(1.0); }
#pragma end
)shader");
    const auto stages = [&](std::vector<std::string> features) {
        return std::pair{ShaderParser::assembleStage(material, ShaderStage::Vertex, "", features),
                         ShaderParser::assembleStage(material, ShaderStage::Fragment, "", features)};
    };
    const auto [plainVertex, plain] = stages({});
    CHECK(!has(plainVertex, "v_esFog") && !has(plain, "u_esHeightFog"), "a program with no height fog of its own carries none of its code");

    const auto [vertex, fragment] = stages({"ES_FOG_HEIGHT_VERTEX"});
    CHECK(has(vertex, "out highp vec4 v_esFog;") && has(vertex, "esHeightFog(ray / max(len, 1e-6), len, density)")
          && has(fragment, "ES_FOG_OUT.rgb = ES_FOG_OUT.rgb * v_esFog.a"),
          "the vertices work the fog out and the pixel lays it on");
    CHECK(!has(fragment, "perspectiveRayPerViewDepth(uv)) / gl_FragCoord.w") && !has(fragment, "esHeightFogDensity("),
          "the pixel of that program holds neither the distance fog nor the fog's integral");
    const auto [pixelVertex, pixel] = stages({"ES_FOG_HEIGHT_PIXEL"});
    CHECK(has(pixelVertex, "v_esFog = vec4(ray, density);") && has(pixel, "vec4 fog = esHeightFog("),
          "a coarse mesh keeps its distance and glow at the pixel");
    CHECK(has(stages({"ES_FOG_HEIGHT_VERTEX", "ES_OPAQUE"}).second, "v_esFog.rgb * 1.0"), "an opaque draw covers its pixel");
    const auto [depthVertex, depth] = stages({"ES_FOG_HEIGHT_VERTEX", "SHADOW_DEPTH"});
    CHECK(!has(depthVertex, "v_esFog") && !has(depth, "v_esFog"), "a depth program takes no fog");
    const auto soft = ShaderParser::wrapFragmentOutput(fragment, ShaderTargetLanguage::GLSL_ES300, false, true);
    CHECK(soft.find("#undef main") != std::string::npos && soft.find("#undef main") < soft.find("void es_author_fragment()"),
          "soft clipping wraps the entry the fog leaves");
}

static void testSampleCoverageWrapper() {
    const std::string source = "#version 300 es\n"
        "out vec4 fragColor;\nvoid main() { fragColor = vec4(0.5); }\n";
    const std::string glsl = ShaderParser::wrapFragmentOutput(source, ShaderTargetLanguage::GLSL_ES300, false, false, 4);
    CHECK(glsl.starts_with("#version 300 es\n#extension GL_OES_sample_variables : require"), "GLSL sample mask enables its extension before declarations");
    CHECK(glsl.find("gl_SampleMask[0] = int(rotated & valid)") < glsl.find("fragColor.a = 1.0"),
          "GLSL computes the mask from the material alpha before normalizing it");
    const auto mirrored = ShaderParser::mirrorFragmentColor(glsl);
    CHECK(mirrored.find("layout(location=0) out vec4 fragColor;") != std::string::npos &&
          mirrored.find("fragColor.a = 1.0") < mirrored.find("es_checkpoint_color = fragColor;"),
          "checkpoint locates unqualified colour and copies the final normalized alpha");
    CHECK(ShaderParser::mirrorFragmentColor("#version 300 es\nvoid main() {}\n").empty(),
          "a depth-only fragment needs no colour checkpoint output");

    const std::string wgsl = "struct Result { @location(0) color : vec4f, @location(1) record : vec4f, };\n"
        "@fragment fn fs_main(@builtin(position) pos : vec4f) -> Result { return Result(vec4f(0.5), vec4f(0.0)); }\n";
    const std::string masked = ShaderParser::wrapFragmentOutput(wgsl, ShaderTargetLanguage::WGSL, false, false, 4);
    CHECK(masked.find("@builtin(sample_mask) mask : u32") != std::string::npos &&
          masked.find("return EsCoverageOutput(o.color, o.record, mask)") != std::string::npos,
          "WGSL adds a sample mask and preserves the colour and surface outputs");
}

static void testBatchSceneDepth() {
    const auto batch = ShaderParser::parse(esengine::ShaderEmbeds::BATCH);
    for (auto target : {ShaderTargetLanguage::GLSL_ES300, ShaderTargetLanguage::WGSL}) {
        const std::vector<std::string> plainFeatures{"PREMULTIPLY_OUTPUT"};
        const std::vector<std::string> logFeatures{"PREMULTIPLY_OUTPUT", "ES_LOG_SCENE_DEPTH"};
        const auto plain = ShaderParser::assembleStage(batch, ShaderStage::Fragment, "", plainFeatures, target);
        const auto log = ShaderParser::assembleStage(batch, ShaderStage::Fragment, "", logFeatures, target);
        const auto vertex = ShaderParser::assembleStage(batch, ShaderStage::Vertex, "", logFeatures, target);
        CHECK(!plain.empty() && !ShaderParser::fragmentWritesDepth(plain, target, plainFeatures),
              "the ordinary batch still uses the rasterizer depth");
        CHECK(!log.empty() && ShaderParser::fragmentWritesDepth(log, target, logFeatures),
              "the depth-tested batch can use the same fragment encoding as meshes");
        const char* depth = target == ShaderTargetLanguage::WGSL
            ? "sceneFragmentLogDepth(1.0 / v.pos.w" : "sceneFragmentLogDepth(1.0 / gl_FragCoord.w";
        const char* blend = target == ShaderTargetLanguage::WGSL ? "result.rgb * result.a" : "fragColor.rgb *= fragColor.a";
        CHECK(log.find(depth) != std::string::npos && log.find(blend) != std::string::npos,
              "the batch's depth variant retains its premultiplied blend output");
        const auto clip = log.find("!(viewDepth >= clipPlanes.x && viewDepth < clipPlanes.y)");
        const auto discard = log.find("discard;", clip);
        const auto encode = log.find("return sceneLogDepthForRaster(viewDepth, clipPlanes, prepass)", clip);
        CHECK(encode != std::string::npos && clip < discard && discard < encode,
              "both camera clip planes discard fragments before encoding depth");
        const char* rasterClip = target == ShaderTargetLanguage::WGSL
            ? "out.pos = sceneDepthRasterClip(out.pos)" : "gl_Position = sceneDepthRasterClip(gl_Position)";
        CHECK(vertex.find(rasterClip) != std::string::npos,
              "the logarithmic batch vertex uses the shared mesh clipping rule");
        CHECK(vertex.find("sceneFragmentLogDepth") == std::string::npos,
              "the clip guard belongs only to the fragment stage");
    }
}

// shadowSpin turns a penumbra's taps by the pixel, so the frame looks the same from any render origin (tools/verify-perturb.mjs): GLSL
// reads gl_FragCoord, and a WGSL Lit entry hands its position to es_fragCoord before anything it calls can light.
static const char* WGSL_LIT_NO_POSITION = R"(#pragma shader "WgslLitBare"
#pragma version 300 es
#pragma domain Lit

#pragma fragment
precision mediump float;
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end

#pragma fragment wgsl
@fragment fn fs_main() -> @location(0) vec4f {
    return vec4f(1.0);
}
#pragma end
)";

static void testShadowSpinByPixel() {
    ParsedShader lit = ShaderParser::parse(WGSL_TWIN_LIT);
    const std::string wgsl = ShaderParser::assembleStage(lit, ShaderStage::Fragment, "", {}, ShaderTargetLanguage::WGSL);
    CHECK(wgsl.find("var<private> es_fragCoord : vec2f;") != std::string::npos, "the Lit WGSL header declares the pixel it reads");
    const std::size_t entry = wgsl.find("@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {");
    const std::size_t brace = entry == std::string::npos ? std::string::npos : wgsl.find('{', entry);
    const std::size_t set = wgsl.find("es_fragCoord = v.pos.xy;", entry == std::string::npos ? 0 : entry);
    CHECK(brace != std::string::npos && set != std::string::npos &&
          wgsl.substr(brace + 1, set - brace - 1).find_first_not_of(" \n") == std::string::npos,
          "a Lit entry sets es_fragCoord from the position its VSOut carries, first thing");
    const std::string wrapped = ShaderParser::wrapFragmentOutput(wgsl, ShaderTargetLanguage::WGSL, false, true);
    CHECK(wrapped.find("es_fragCoord = v.pos.xy;") != std::string::npos && wrapped.find("es_author_fragment(v)") != std::string::npos,
          "a wrapper made after keeps the assignment in the author's entry and passes it its argument");

    ParsedShader bare = ShaderParser::parse(WGSL_LIT_NO_POSITION);
    const std::string bareWgsl = ShaderParser::assembleStage(bare, ShaderStage::Fragment, "", {}, ShaderTargetLanguage::WGSL);
    CHECK(bareWgsl.find("@fragment fn fs_main(@builtin(position) es_frag_pos : vec4f) -> @location(0) vec4f {") != std::string::npos &&
          bareWgsl.find("es_fragCoord = es_frag_pos.xy;") != std::string::npos,
          "an entry with no position is given one to read");

    const std::string glsl = ShaderParser::assembleStage(lit, ShaderStage::Fragment);
    const std::size_t spin = glsl.find("highp float shadowSpin(");
    CHECK(spin != std::string::npos && glsl.find("gl_FragCoord", spin) < glsl.find('}', spin), "GLSL turns the taps by gl_FragCoord");

    ParsedShader unlit = ShaderParser::parse(WGSL_TWIN_UNLIT);
    const std::string unlitWgsl = ShaderParser::assembleStage(unlit, ShaderStage::Fragment, "", {}, ShaderTargetLanguage::WGSL);
    CHECK(unlitWgsl.find("es_fragCoord") == std::string::npos, "an Unlit entry is left as written");
}

// Both headers write the light grid's sizes as numbers; TiledLights.hpp, which the kernel and the block are built from, names them.
static void testLightGridSizes() {
    std::printf("\n-- the light grid's sizes --\n");
    using namespace esengine;
    const ParsedShader lit = ShaderParser::parse(ShaderEmbeds::MESH);
    const std::vector<std::string> asked{"MESH", "MESH_NORMALS", "ES_RECEIVE_SHADOW", "ES_SURFACE_3D"};
    const auto n = [](u32 value) { return std::to_string(value); };
    for (const bool wgsl : {false, true}) {
        const std::string text = ShaderParser::assembleStage(lit, ShaderStage::Fragment, "", asked,
                                                             wgsl ? ShaderTargetLanguage::WGSL : ShaderTargetLanguage::GLSL_ES300);
        const std::string ivec = wgsl ? "vec2i(" : "ivec2(";
        const std::string tiles = "lightTile(cell.xy, " + ivec + n(TILE_COLUMNS) + ", " + n(TILE_ROWS) + "))";
        for (const std::string& written : {
                 "[" + tiles + "]",
                 "[lightSlice(cell.z, " + n(TILE_SLICES) + ")]",
                 "lightSlice(cell.z, " + n(LIGHT_GRID_SLICES) + ") * " + n(TILE_COLUMNS * TILE_ROWS) + " + " + tiles,
                 n(TILE_COLUMNS * TILE_ROWS * LIGHT_GRID_SLICES) + " + lightTile(cell.xy, " + ivec + n(LIGHT_PLANE_COLUMNS) + ", "
                     + n(LIGHT_PLANE_ROWS) + "))",
                 wgsl ? "array<vec4u, " + n(MAX_GRID_LIGHTS / 128) + ">" : "u_gridBaked[" + n(MAX_GRID_LIGHTS / 128) + "]",
                 wgsl ? "array<Light, " + n(MAX_GRID_LIGHTS) + ">" : "u_gridLights[" + n(MAX_GRID_LIGHTS) + "]",
                 wgsl ? "array<u32, " + n(LIGHT_GRID_WORDS) + ">" : "u_gridCells[" + n(LIGHT_GRID_WORDS) + "]",
                 (wgsl ? "@binding(" : "binding = ") + n(GRID_LIGHTS_BINDING) + ")",
                 (wgsl ? "@binding(" : "binding = ") + n(GRID_CELLS_BINDING) + ")",
             }) {
            CHECK(text.find(written) != std::string::npos, ((wgsl ? "WGSL has " : "GLSL has ") + written).c_str());
        }
        // An array of no size has its length divided out in every fragment, which Metal pays for on every lit pixel (TiledLights.hpp).
        bool sized = true;
        const std::string_view array = wgsl ? " array<" : "[";
        for (std::size_t at = text.find(array); at != std::string::npos; at = text.find(array, at + 1)) {
            const std::size_t inside = at + array.size();
            const std::string_view held = std::string_view(text).substr(inside, text.find(wgsl ? '>' : ']', inside) - inside);
            sized &= wgsl ? held.find(',') != std::string_view::npos : !held.empty();
        }
        CHECK(sized, wgsl ? "no WGSL array a lit fragment reads is without a size" : "nor is a GLSL one");
    }
}

int main() {
    ParsedShader p = ShaderParser::parse(SRC);
    CHECK(p.valid, "shader parses");
    CHECK(p.features.size() == 1 && p.features[0] == "TINT", "#pragma feature TINT captured");

    const std::string withTint = ShaderParser::assembleStage(p, ShaderStage::Fragment, "", {"TINT"});
    CHECK(withTint.find("#version 300 es") != std::string::npos, "version emitted");
    CHECK(withTint.find("#define TINT 1") != std::string::npos, "feature define injected when enabled");
    CHECK(withTint.find("#version") < withTint.find("#define TINT"), "#version precedes the feature #define");

    const std::string noTint = ShaderParser::assembleStage(p, ShaderStage::Fragment, "", {});
    CHECK(noTint.find("#define TINT") == std::string::npos, "no feature define when disabled");

    CHECK(ShaderParser::variantKey({"B", "A"}) == "A|B", "variantKey is sorted/joined");
    CHECK(ShaderParser::variantKey({"A", "B"}) == ShaderParser::variantKey({"B", "A"}),
          "variantKey is order-independent");
    CHECK(ShaderParser::variantKey({}).empty(), "variantKey of no features is empty");

    testFragmentOnly();
    testHandWrittenFrameBlock();
    testWGSLEmission();
    testTextureArrayParam();
    testMaterialOverflowUnits();
    testSystemValuesTrailAttributes();
    testVertexHook();
    testShadowGraft();
    testWorldVertexPosition();
    testNoMarkerLeftWithoutHook();
    testLightingDirect();
    testLightingMobile();
    testLightGridSizes();
    testBakedLightsLeftOut();
    testFlatIndirectLight();
    testParamsTheEngineDeclares();
    testFeaturesRead();
    testSoftClipWrap();
    testSceneDistanceFogOutput();
    testSceneHeightFogPrograms();
    testSampleCoverageWrapper();
    testBatchSceneDepth();
    testShadowSpinByPixel();

    if (g_failures == 0) {
        std::printf("\nALL SHADER-VARIANT TESTS PASSED\n");
        return 0;
    }
    std::printf("\n%d FAILURE(S)\n", g_failures);
    return 1;
}
