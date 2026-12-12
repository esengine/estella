// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ShaderParser.cpp
 * @brief   Parser for unified .esshader file format
 *
 * @author  ESEngine Team
 * @date    2026
 *
 * @copyright Copyright (c) 2026 ESEngine Team
 *            Licensed under the Apache License, Version 2.0.
 */

#include "WaterSunShader.hpp"
#include "ShaderParser.hpp"
#include "../core/Log.hpp"
#include "../renderer/frame/SceneDepthWGSL.hpp"
#include "../renderer/store/InstanceConstants.hpp"
#include "../renderer/store/EngineTextureUnits.hpp"
#include "../renderer/store/MaterialConstants.hpp"
#include "../renderer/rhi/GfxEnums.hpp"
#include "../renderer/rhi/WgslBindings.hpp"

#include <string_view>
#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include <unordered_set>

namespace esengine::resource {

// The WGSL header names the 2D light's binding as a number in its text (u_radiance2D, below): it is this unit's.
static_assert(textureBindingForUnit(RADIANCE_2D_TEXTURE_UNIT) == 32, "u_radiance2D's WGSL binding moved with its unit");
// And the frame's screen layers' (t17, kLitHeaderWGSL).
static_assert(textureBindingForUnit(FRAME_SCREEN_TEXTURE_UNIT) == 34, "u_frameScreen's WGSL binding moved with its unit");

// =============================================================================
// Include Expansion
// =============================================================================

namespace {

// The pieces of a stream this file used, without the stream: libc++'s iostream pulls its locale machinery into the module for the sake of
// splitting lines and appending text, and these do both.

/// getline(stream, line) over a string: lines split at '\n', no empty line after a final one, an empty source yields none.
class LineReader {
public:
    explicit LineReader(const std::string& text) : text_(text) {}
    bool next(std::string& line) {
        if (pos_ >= text_.size()) return false;
        const usize end = text_.find('\n', pos_);
        if (end == std::string::npos) {
            line.assign(text_, pos_, std::string::npos);
            pos_ = text_.size();
        } else {
            line.assign(text_, pos_, end - pos_);
            pos_ = end + 1;
        }
        return true;
    }

private:
    const std::string& text_;
    usize pos_ = 0;
};

/// `stream >> token`: the next run of non-space characters, empty when there are none left.
std::string nextToken(const std::string& text, usize& pos) {
    while (pos < text.size() && std::isspace(static_cast<unsigned char>(text[pos]))) ++pos;
    const usize start = pos;
    while (pos < text.size() && !std::isspace(static_cast<unsigned char>(text[pos]))) ++pos;
    return text.substr(start, pos - start);
}

/// An ostringstream that only appends.
class TextBuilder {
public:
    TextBuilder& operator<<(const std::string& s) { text_ += s; return *this; }
    TextBuilder& operator<<(std::string_view s) { text_ += s; return *this; }
    TextBuilder& operator<<(const char* s) { text_ += s; return *this; }
    TextBuilder& operator<<(char c) { text_ += c; return *this; }
    const std::string& str() const { return text_; }
    void str(const char*) { text_.clear(); }
    void clear() {}

private:
    std::string text_;
};

/**
 * @brief How a vertex stage reaches its own object's record, and its draw's entry.
 *
 * @details Built from the layout constants rather than written out, so the texel
 *          a shader reads and the texel the packer writes cannot drift apart.
 *          `esInstance*` is the name a stage reaches for; a stage that names one
 *          (or `esApplyMorph`, which reads the same texture) gets this header, the
 *          way a stage that names `tN` gets that unit.
 *
 *          Everything a draw says about itself beyond its uniforms is a texel of the
 *          frame's record texture (see InstanceConstants.hpp): the block holds only where
 *          that entry is. A table a vertex stage would index by a number it does not
 *          know until it runs (gl_DrawID, a morph's loop counter) is read with a
 *          texel fetch, never as a uniform array: Adreno 6xx drivers fail to link a
 *          vertex stage that indexes a uniform array that way.
 */
bool namesRecords(const std::string& stageText) {
    return stageText.find("esInstance") != std::string::npos || stageText.find("esApplyMorph") != std::string::npos;
}

/** @brief The same record, for a WGSL vertex stage. @see instanceRecordGLSLDecls */
std::string instanceRecordWGSL() {
    const std::string texels = std::to_string(MESH_INSTANCE_TEXELS);
    const std::string width = std::to_string(MESH_INSTANCE_TEXTURE_WIDTH);
    const std::string unit = std::to_string(MESH_INSTANCE_TEXTURE_UNIT);
    return
        "struct InstanceConstants { base : vec4u };\n"
        "@group(0) @binding(" + std::to_string(INSTANCE_CONSTANTS_BINDING)
            + ") var<uniform> inst : InstanceConstants;\n"
        // vs_main's instance_index, put where the helpers can reach it — WGSL has
        // no global for it the way GLSL has gl_InstanceID.
        "var<private> g_instanceId : i32 = 0;\n"
        "fn esFrameTexel(texel : i32) -> vec4f {\n"
        "    return textureLoad(t" + unit + ", vec2i(texel % " + width + ", texel / " + width + "), 0);\n"
        "}\n"
        // WebGPU draws one draw a call, so its entry is the block's own.
        "fn esDrawEntry() -> vec4f { return esFrameTexel(i32(inst.base.x)); }\n"
        "fn esInstanceTexel(texel : i32) -> vec4f {\n"
        "    return esFrameTexel((i32(esDrawEntry().x) + g_instanceId) * " + texels + " + texel);\n"
        "}\n"
        "fn esInstanceModel() -> mat4x4f {\n"
        "    let r0 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL) + ");\n"
        "    let r1 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL + 1) + ");\n"
        "    let r2 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL + 2) + ");\n"
        "    return mat4x4f(vec4f(r0.x, r1.x, r2.x, 0.0), vec4f(r0.y, r1.y, r2.y, 0.0),\n"
        "                   vec4f(r0.z, r1.z, r2.z, 0.0), vec4f(r0.w, r1.w, r2.w, 1.0));\n"
        "}\n"
        "fn esInstanceNormalMatrix() -> mat3x3f {\n"
        "    return mat3x3f(esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL) + ").xyz,\n"
        "                   esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL + 1) + ").xyz,\n"
        "                   esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL + 2) + ").xyz);\n"
        "}\n"
        "fn esInstanceTint() -> vec4f { return esInstanceTexel("
            + std::to_string(MESH_INSTANCE_TEXEL_TINT) + "); }\n"
        "fn esInstanceLightmapRect() -> vec4f { return esInstanceTexel("
            + std::to_string(MESH_INSTANCE_TEXEL_LIGHTMAP) + "); }\n";
}

/**
 * @brief The record's block, texture and prototypes; the bodies follow the stage.
 * @details ANGLE on D3D11 caches input layouts by vertex format and puts SV_InstanceID
 *          where gl_InstanceID first appears, so naming it before the attributes shifts
 *          them for every program sharing the layout.
 *
 *          Where the device draws runs (glslMultiDraw) a run's entries lie one after another and gl_DrawID counts through them; a
 *          draw on its own is a run of one. Not under VULKAN, where the twin generator compiles this and gl_DrawID is not GLSL's.
 */
std::string instanceRecordGLSLDecls() {
    return
        "layout(std140) uniform InstanceConstants {\n"
        "    highp uvec4 u_instanceBase;\n"
        "};\n"
        + std::string(glslMultiDraw() ? "#ifndef VULKAN\n"
                                        "#define ES_DRAW_ID gl_DrawID\n"
                                        "#else\n"
                                        "#define ES_DRAW_ID 0\n"
                                        "#endif\n"
                                      : "#define ES_DRAW_ID 0\n") +
        "#ifdef VULKAN\n"
        "#define ES_RECORD_ID gl_InstanceIndex\n"
        "#else\n"
        "#define ES_RECORD_ID gl_InstanceID\n"
        "#endif\n"
        "#define ES_DRAW_RECORD int(esDrawEntry().x)\n"
        // The instance's place in its run's probe block, which the probe slot counts from.
        "#undef ES_INSTANCE_ID\n"
        "#define ES_INSTANCE_ID (ES_RECORD_ID + int(esDrawEntry().y))\n"
        "uniform highp sampler2D u_instanceData;\n"
        "highp vec4 esFrameTexel(int texel);\n"
        "highp vec4 esDrawEntry();\n"
        "highp vec4 esInstanceTexel(int texel);\n"
        "highp mat4 esInstanceModel();\n"
        "highp mat3 esInstanceNormalMatrix();\n"
        "highp vec4 esInstanceTint();\n"
        "highp vec4 esInstanceLightmapRect();\n";
}

std::string instanceRecordGLSLBodies() {
    const std::string texels = std::to_string(MESH_INSTANCE_TEXELS);
    const std::string width = std::to_string(MESH_INSTANCE_TEXTURE_WIDTH);
    return
        "highp vec4 esFrameTexel(int texel) {\n"
        "    return texelFetch(u_instanceData, ivec2(texel % " + width + ", texel / " + width + "), 0);\n"
        "}\n"
        "highp vec4 esDrawEntry() { return esFrameTexel(int(u_instanceBase.x) + ES_DRAW_ID); }\n"
        "highp vec4 esInstanceTexel(int texel) {\n"
        "    return esFrameTexel((ES_DRAW_RECORD + ES_RECORD_ID) * " + texels + " + texel);\n"
        "}\n"
        "highp mat4 esInstanceModel() {\n"
        "    highp vec4 r0 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL) + ");\n"
        "    highp vec4 r1 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL + 1) + ");\n"
        "    highp vec4 r2 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL + 2) + ");\n"
        "    return mat4(vec4(r0.x, r1.x, r2.x, 0.0), vec4(r0.y, r1.y, r2.y, 0.0),\n"
        "                vec4(r0.z, r1.z, r2.z, 0.0), vec4(r0.w, r1.w, r2.w, 1.0));\n"
        "}\n"
        "highp mat3 esInstanceNormalMatrix() {\n"
        "    return mat3(esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL) + ").xyz,\n"
        "                esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL + 1) + ").xyz,\n"
        "                esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL + 2) + ").xyz);\n"
        "}\n"
        "highp vec4 esInstanceTint() { return esInstanceTexel("
            + std::to_string(MESH_INSTANCE_TEXEL_TINT) + "); }\n"
        "highp vec4 esInstanceLightmapRect() { return esInstanceTexel("
            + std::to_string(MESH_INSTANCE_TEXEL_LIGHTMAP) + "); }\n";
}

/**
 * @brief The shapes a resident mesh is blended towards, for a GLSL vertex stage: `esApplyMorph(local, localNormal)`.
 *
 * @details One author for every stage that deforms a mesh (mesh.esshader through `@@ES_MORPH@@`, a material's mesh variant inside
 *          its MESH block), so the two deform the same geometry the same way. The weights are the draw's own texels of the record
 *          texture (see InstanceConstants.hpp: the entry's z names the head, 0 for none); the deltas are the mesh's texture on the morph unit.
 *          Before the pose, never after: a target was authored against the mesh at rest, so the offset it states is a local one.
 */
std::string morphHelpersGLSL() {
    return
        "uniform highp sampler2D u_morphDeltas;\n"
        "vec3 esMorphDelta(highp float index, highp float width) {\n"
        "    return texelFetch(u_morphDeltas, ivec2(int(mod(index, width)), int(index / width)), 0).xyz;\n"
        "}\n"
        "void esApplyMorph(inout vec3 position, inout vec3 normal) {\n"
        "    int head = int(esDrawEntry().z);\n"
        "    if (head == 0) return;\n"
        "    highp vec4 info = esFrameTexel(head);\n"
        "    int live = int(info.x);\n"
        "    for (int i = 0; i < " + std::to_string(MESH_MAX_ACTIVE_MORPHS) + "; i++) {\n"
        "        if (i >= live) break;\n"
        "        highp vec4 shape = esFrameTexel(head + 1 + i);\n"
        "        highp float at = (shape.x * info.y + float(gl_VertexID)) * info.z;\n"
        "        position += shape.y * esMorphDelta(at, info.w);\n"
        "        if (info.z > 1.5) normal += shape.y * esMorphDelta(at + 1.0, info.w);\n"
        "    }\n"
        "}\n";
}

/**
 * @brief The same, for a WGSL vertex stage: `esApplyMorph(&local, &localNormal, v.vertexIndex)`.
 * @details The deltas' texture is declared HERE, in the vertex stage, which is what tells the backend that unit 4 has to be visible
 *          to it — group-1 textures are fragment-only otherwise.
 */
std::string morphHelpersWGSL() {
    return
        "@group(1) @binding(" + std::to_string(MORPH_DELTA_TEXTURE_UNIT) + ") var t" + std::to_string(MORPH_DELTA_TEXTURE_UNIT)
            + " : texture_2d<f32>;\n"
        "fn esMorphDelta(index : f32, width : f32) -> vec3f {\n"
        "    return textureLoad(t" + std::to_string(MORPH_DELTA_TEXTURE_UNIT)
            + ", vec2i(i32(index % width), i32(index / width)), 0).xyz;\n"
        "}\n"
        "fn esApplyMorph(position : ptr<function, vec3f>, normal : ptr<function, vec3f>, vertexIndex : u32) {\n"
        "    let head = i32(esDrawEntry().z);\n"
        "    if (head == 0) { return; }\n"
        "    let info = esFrameTexel(head);\n"
        "    let live = i32(info.x);\n"
        "    for (var i = 0; i < " + std::to_string(MESH_MAX_ACTIVE_MORPHS) + "; i = i + 1) {\n"
        "        if (i >= live) { break; }\n"
        "        let shape = esFrameTexel(head + 1 + i);\n"
        "        let at = (shape.x * info.y + f32(vertexIndex)) * info.z;\n"
        "        *position = *position + shape.y * esMorphDelta(at, info.w);\n"
        "        if (info.z > 1.5) { *normal = *normal + shape.y * esMorphDelta(at + 1.0, info.w); }\n"
        "    }\n"
        "}\n";
}


constexpr u32 kMaxIncludeDepth = 16;

std::string ltrim(const std::string& s) {
    usize start = s.find_first_not_of(" \t");
    return start == std::string::npos ? std::string() : s.substr(start);
}

bool expandIncludes(const std::string& source,
                    const std::string& currentFile,
                    const ShaderIncludeResolver& resolver,
                    std::unordered_set<std::string>& active,
                    u32 depth,
                    std::string& out,
                    std::vector<SourceLine>& outMap,
                    std::string& errorMessage) {
    if (depth > kMaxIncludeDepth) {
        errorMessage = "Shader include depth exceeded " + std::to_string(kMaxIncludeDepth);
        return false;
    }

    LineReader stream(source);
    std::string line;
    u32 lineNumber = 0;
    while (stream.next(line)) {
        ++lineNumber;
        const std::string lead = ltrim(line);
        if (lead.rfind("#include", 0) != 0) {
            out += line;
            out += '\n';
            outMap.push_back(SourceLine{currentFile, lineNumber});
            continue;
        }

        const usize q1 = lead.find('"');
        const usize q2 = (q1 == std::string::npos) ? std::string::npos : lead.find('"', q1 + 1);
        if (q1 == std::string::npos || q2 == std::string::npos || q2 <= q1 + 1) {
            errorMessage = "Malformed #include directive: " + line;
            return false;
        }
        const std::string path = lead.substr(q1 + 1, q2 - q1 - 1);

        if (!resolver) {
            errorMessage = "#include \"" + path + "\" used but no include resolver was provided";
            return false;
        }
        if (active.count(path) != 0) {
            errorMessage = "Circular #include of \"" + path + "\"";
            return false;
        }
        std::optional<std::string> contents = resolver(path);
        if (!contents) {
            errorMessage = "Could not resolve #include \"" + path + "\"";
            return false;
        }

        active.insert(path);
        if (!expandIncludes(*contents, path, resolver, active, depth + 1, out, outMap, errorMessage)) {
            return false;
        }
        active.erase(path);
    }
    return true;
}

// Swap a placeholder that a canonical stage's literal text carries for the material's hook (or
// nothing, which is what keeps a stage without one byte-for-byte what it was).
void fillHook(std::string& src, const std::string& token, const std::string& text) {
    for (usize at = src.find(token); at != std::string::npos; at = src.find(token, at + text.size())) {
        src.replace(at, token.size(), text);
    }
}

// The WGSL varying interface of the canonical 2D vertex stage. Injected into
// BOTH canonical stages (vertex emits it, fragment consumes it), so
// fragment-only twins write `fs_main(v : VSOut)` against an engine-owned
// struct — WGSL has no module-scope varyings to match by name.
std::string wgslCanonicalVSOut(bool lit) {
    std::string src =
        "struct VSOut {\n"
        // Invariant as mesh.esshader's: a material's depth prepass draws with that stage and its colour pass with this one.
        "    @builtin(position) @invariant pos : vec4f,\n"
        "    @location(0) v_color : vec4f,\n"
        "    @location(1) v_texCoord : vec2f,\n";
    if (lit) {
        src += "    @location(2) v_worldPos : vec2f,\n";
        // The layer the sprite is on (plus 129), or 0 where the draw has none to give.
        src += "    @location(8) @interpolate(flat) v_lightLayer : f32,\n";
    }
    // A mesh that HAS normals hands them on, with the full world position a
    // tangent frame needs. v_worldPos stays vec2 so one fragment stage serves
    // both vertex sources.
    src +=
        "#ifdef MESH_NORMALS\n"
        "    @location(3) v_worldNormal : vec3f,\n"
        "    @location(4) v_worldXYZ : vec3f,\n"
        "#endif\n"
        "#ifdef PARTICLE\n"
        "    @location(11) v_particle : vec4f,\n"
        "#endif\n"
        // The geometry's own tangent frame (xyz along +u, w the bitangent's handedness), when the mesh carries one.
        "#ifdef MESH_TANGENTS\n"
        "    @location(7) v_worldTangent : vec4f,\n"
        "#endif\n"
        // mesh.esshader's twin of the same varying, carried through a material's
        // variant so the LAYOUT matches. What a material's fragment makes of it
        // is the material's, as all of its shading is.
        "#ifdef MESH_LIGHTMAP\n"
        "    @location(5) v_lightmap : vec3f,\n"
        // The mesh's own second uv set, as authored: what a material that is not a bake reads it for (a mask, a dissolve map). The vertices carry it
        // whenever MESH_LIGHTMAP is on, which is what that feature says.
        "    @location(9) v_texCoord1 : vec2f,\n"
        "#endif\n"
        // The mesh's own position, before it is placed: what an effect authored against model space reads (a terrain tiles its detail by it).
        // Only a shader that declares the feature gets it.
        "#ifdef MESH_LOCAL_POSITION\n"
        "    @location(10) v_localPos : vec3f,\n"
        "#endif\n"
        // The ways the mesh's own +X and +Z point where this vertex now is, posed and placed: what a face reads to know where the head looks.
        "#ifdef MESH_OBJECT_AXES\n"
        "    @location(12) v_objectRight : vec3f,\n"
        "    @location(13) v_objectForward : vec3f,\n"
        "#endif\n";
    if (lit) {
        // Which run of coefficients this instance reads. Flat: an index, not a
        // gradient — and the fragment stage has no instance number of its own.
        src += "    @location(6) @interpolate(flat) v_probeSlot : f32,\n";
    }
    src += "};\n";
    return src;
}

// WGSL twin of canonicalVertexStage: same attribute locations, GLSL names
// kept behind struct fields (a_position -> v.a_position) so the two stages diff
// cleanly. FrameConstants arrives with the injected headers.
std::string canonicalVertexStageWGSL(bool lit, const std::string& hook = {}, const std::string& outline = {}) {
    std::string src = wgslCanonicalVSOut(lit);
    src +=
        "\n"
        "#ifdef SKINNED\n"
        // As many bones as the renderer poses (SkinConstants.hpp). This said 64 while the block holds MESH_MAX_BONES,
        // so a skin of more joints than 64 (a Tripo rig has 78) read past the array and drew as a white smear.
        "struct SkinConstants { bones : array<mat4x4f, " + std::to_string(MESH_MAX_BONES) + "> };\n"
        "@group(0) @binding(5) var<uniform> skin : SkinConstants;\n"
        "#endif\n"
        "#ifdef MESH\n"
        // The shapes, as mesh.esshader's vertex stage reads them: one author for both (morphHelpersWGSL).
        + morphHelpersWGSL() +
        "#endif\n"
        "\n"
        "struct VSIn {\n"
        // A particle's quad corner is the vertex; where that corner lands is on the
        // instance, so this layout replaces the block rather than adding to it.
        "#ifdef PARTICLE\n"
        "    @location(0) a_position : vec2f,\n"
        "    @location(1) a_texCoord : vec2f,\n"
        "    @location(2) a_inst_position : vec3f,\n"
        "    @location(3) a_inst_size : vec2f,\n"
        // x: the quad's turn in its plane (radians); y: how the plane is oriented (particle::renderAlignment).
        "    @location(4) a_inst_turn : vec2f,\n"
        "    @location(5) a_inst_color : vec4f,\n"
        "    @location(6) a_inst_uv : vec4f,\n"
        "    @location(7) a_inst_extra : vec4f,\n"
        "#else\n"
        "    @location(0) a_position : vec3f,\n"
        "    @location(1) a_color : vec4f,\n"
        "    @location(2) a_texCoord : vec2f,\n"
        "#ifdef MESH_NORMALS\n"
        "    @location(3) a_normal : vec3f,\n"
        "#endif\n"
        "#ifdef MESH_LIGHTMAP\n"
        "    @location(7) a_texCoord1 : vec2f,\n"
        "#endif\n"
        "#ifdef MESH_TANGENTS\n"
        "    @location(4) a_tangent : vec4f,\n"
        "#endif\n"
        + std::string(lit ? "#if !defined(MESH) && !defined(SKINNED)\n"
                            "    @location(4) a_lightLayer : f32,\n"
                            "#endif\n" : "") +
        "#ifdef SKINNED\n"
        "    @location(5) a_joints : vec4u,\n"
        "    @location(6) a_weights : vec4f,\n"
        "#endif\n"
        "#ifdef MESH\n"
        // What the GLSL twin reads as gl_VertexID.
        "    @builtin(vertex_index) vertexIndex : u32,\n"
        "#endif\n"
        "#endif\n"
        "};\n"
        "\n"
        "\n"
        "@@WGSL_HOOK@@"
        "@vertex fn vs_main(v : VSIn, @builtin(instance_index) instanceId : u32) -> VSOut {\n"
        "    var out : VSOut;\n"
        "    g_instanceId = i32(instanceId);\n"
        "#ifdef MESH\n"
        "    var local = v.a_position;\n"
        "#ifdef MESH_NORMALS\n"
        "    var localNormal = v.a_normal;\n"
        "#else\n"
        "    var localNormal = vec3f(0.0, 0.0, 1.0);\n"
        "#endif\n"
        // Before the pose: a target was authored against the mesh at rest.
        "    esApplyMorph(&local, &localNormal, v.vertexIndex);\n"
        "@@WGSL_CALL@@"
        "#endif\n"
        // A particle faces the viewer wherever it is seen from; head-on and
        // orthographic the axes come out (1,0,0) and (0,1,0), the flat quad a 2D
        // scene has always drawn.
        "#ifdef PARTICLE\n"
        "    let scaled = v.a_position * v.a_inst_size;\n"
        "    let cosR = cos(v.a_inst_turn.x);\n"
        "    let sinR = sin(v.a_inst_turn.x);\n"
        "    let rotated = vec2f(scaled.x * cosR - scaled.y * sinR,\n"
        "                        scaled.x * sinR + scaled.y * cosR);\n"
        "    let fwd = viewDirection(v.a_inst_position);\n"
        // Looking straight down the world up, that axis cannot orient the quad.
        "    var refUp = vec3f(0.0, 1.0, 0.0);\n"
        "    if (abs(fwd.y) > 0.999) { refUp = vec3f(0.0, 0.0, 1.0); }\n"
        "    var right = normalize(cross(refUp, fwd));\n"
        "    var up = cross(fwd, right);\n"
        "    var facing = fwd;\n"
        // Horizontal (1): flat in the ground plane, facing up. Vertical (2): upright, turned about the world up toward the
        // view; seen from straight above it keeps facing +Z rather than spinning.
        "    if (v.a_inst_turn.y > 0.5 && v.a_inst_turn.y < 1.5) {\n"
        "        right = vec3f(1.0, 0.0, 0.0); up = vec3f(0.0, 0.0, -1.0); facing = vec3f(0.0, 1.0, 0.0);\n"
        "    } else if (v.a_inst_turn.y > 1.5) {\n"
        "        let level = vec3f(fwd.x, 0.0, fwd.z);\n"
        "        facing = vec3f(0.0, 0.0, 1.0);\n"
        "        if (dot(level, level) > 1e-8) { facing = normalize(level); }\n"
        "        up = vec3f(0.0, 1.0, 0.0); right = cross(up, facing);\n"
        "    }\n"
        "    let world = vec4f(v.a_inst_position + right * rotated.x + up * rotated.y, 1.0);\n"
        "    out.v_color = vec4f(v.a_inst_color.rgb * v.a_inst_extra.z, v.a_inst_color.a);\n"
        "    out.v_particle = vec4f(v.a_inst_extra.x, v.a_inst_extra.y, v.a_inst_extra.w, v.a_inst_extra.z);\n"
        // Bones are already world-space, so a skinned mesh's own transform is not
        // read — which is what glTF requires of one.
        "#elif defined(SKINNED)\n"
        "    let pose = v.a_weights.x * skin.bones[v.a_joints.x]\n"
        "             + v.a_weights.y * skin.bones[v.a_joints.y]\n"
        "             + v.a_weights.z * skin.bones[v.a_joints.z]\n"
        "             + v.a_weights.w * skin.bones[v.a_joints.w];\n"
        "    let world = pose * vec4f(local, 1.0);\n"
        "    out.v_color = v.a_color * esInstanceTint();\n"
        "#elif defined(MESH)\n"
        "#ifdef ES_VERTEX_WORLD_POSITION\n"
        "    let world = select(esInstanceModel() * vec4f(local, 1.0), es_vertexWorldPosition, es_vertexWorldPosition.w > 0.0);\n"
        "#else\n"
        "    let world = esInstanceModel() * vec4f(local, 1.0);\n"
        "#endif\n"
        "    out.v_color = @@WGSL_MESH_COLOR@@ * esInstanceTint();\n"
        "#ifdef ES_VERTEX_COVERAGE\n"
        "    out.v_color.a = es_vertexColor.a;\n"
        "#endif\n"
        "#else\n"
        "    let world = vec4f(v.a_position, 1.0);\n"
        "    out.v_color = v.a_color;\n"
        "#endif\n"
        "#if defined(MESH) && !defined(SKINNED) && !defined(ES_VERTEX_WORLD_POSITION) && !defined(SHADOW_DEPTH) && !defined(PARTICLE)\n"
        "    out.pos = sceneMeshClip(esInstanceModel(), local, world);\n"
        "#else\n"
        "    out.pos = frame.projection * world;\n"
        "#endif\n"
        "#ifndef SHADOW_DEPTH\n"
        "    out.pos = sceneDepthRasterClip(out.pos);\n"
        "#endif\n"
        "#ifdef PARTICLE\n"
        // A sheet animation moves the frame under the same quad.
        "    out.v_texCoord = v.a_texCoord * v.a_inst_uv.zw + v.a_inst_uv.xy;\n"
        "#else\n"
        "    out.v_texCoord = v.a_texCoord;\n"
        "#endif\n"
        "#ifdef MESH_NORMALS\n"
        // A particle in the world (a shader that declares PARTICLE_WORLD): its quad faces the eye, so that is its normal.
        "#if defined(PARTICLE)\n"
        "    out.v_worldNormal = facing;\n"
        "#elif defined(SKINNED)\n"
        "    out.v_worldNormal = mat3x3f(pose[0].xyz, pose[1].xyz, pose[2].xyz) * localNormal;\n"
        "#else\n"
        "    out.v_worldNormal = esInstanceNormalMatrix() * localNormal;\n"
        "#endif\n"
        "    out.v_worldXYZ = world.xyz;\n"
        "#ifdef MESH_TANGENTS\n"
        "#ifdef SKINNED\n"
        "    out.v_worldTangent = vec4f(mat3x3f(pose[0].xyz, pose[1].xyz, pose[2].xyz) * v.a_tangent.xyz, v.a_tangent.w);\n"
        "#else\n"
        "    let tangentModel = mat3x3f(esInstanceModel()[0].xyz, esInstanceModel()[1].xyz, esInstanceModel()[2].xyz);\n"
        "    out.v_worldTangent = vec4f(tangentModel * v.a_tangent.xyz,\n"
        "                               select(v.a_tangent.w, -v.a_tangent.w, determinant(tangentModel) < 0.0));\n"
        "#endif\n"
        "#endif\n"
        "#endif\n"
        "#ifdef MESH_LIGHTMAP\n"
        "    let lmRect = esInstanceLightmapRect();\n"
        "    out.v_lightmap = vec3f(v.a_texCoord1 * lmRect.xy + lmRect.zw,\n"
        "                           select(0.0, 1.0, lmRect.x > 0.0));\n"
        "    out.v_texCoord1 = v.a_texCoord1;\n"
        "#endif\n"
        "#if defined(MESH_LOCAL_POSITION) && defined(MESH)\n"
        "    out.v_localPos = v.a_position;\n"
        "#endif\n"
        "@@WGSL_OUTLINE@@"
        "#if defined(MESH_OBJECT_AXES) && defined(SKINNED)\n"
        "    out.v_objectRight = pose[0].xyz;\n"
        "    out.v_objectForward = pose[2].xyz;\n"
        "#elif defined(MESH_OBJECT_AXES) && defined(MESH)\n"
        "    out.v_objectRight = esInstanceModel()[0].xyz;\n"
        "    out.v_objectForward = esInstanceModel()[2].xyz;\n"
        "#endif\n";
    if (lit) {
        src += "    out.v_worldPos = world.xy;\n";
        src += "#if !defined(MESH) && !defined(SKINNED) && !defined(PARTICLE)\n    out.v_lightLayer = v.a_lightLayer;\n#else\n    out.v_lightLayer = 0.0;\n#endif\n";
        // Declared by wgslVSOut under the same condition, so filled here —
        // a slot left at zero makes every instance read the first probe.
        // A particle's instances are particles, not objects with a run of their own: all of them read the first.
        src += "#ifdef PARTICLE\n    out.v_probeSlot = 0.0;\n#else\n    out.v_probeSlot = f32(instanceId);\n#endif\n";
    }
    // Clip y turned over, last, so a target's rows land bottom-up as GL lays them: every WebGPU vertex stage does this, and
    // the fragment sees the screen as GL shows it (uv, @builtin(position), derivatives). See WebGPUDevice::ensurePipeline.
    src +=
        "    out.pos.y = -out.pos.y;\n"
        "    return out;\n"
        "}\n";
    // A hook's own per-vertex channels: `es_vertexColor` (a painted weight; what the hook leaves there is the colour the fragment gets,
    // untouched if it leaves it) and `es_vertexUv1`, the mesh's second uv (where a vertex sits from its plant's pivot), zero on a mesh
    // with none.
    // Out along the normal as the screen sees it, so a line is as wide near as far (see ParsedShader::outlineParam).
    fillHook(src, "@@WGSL_OUTLINE@@", outline.empty() ? std::string() :
        "#if defined(ES_OUTLINE_PASS) && defined(MESH_NORMALS)\n"
        "    let esOut = frame.projection * vec4f(normalize(out.v_worldNormal), 0.0);\n"
        "    var esWay = (esOut.xy * out.pos.w - out.pos.xy * esOut.w) * tc.u_viewport.xy;\n"
        "    if (dot(esWay, esWay) > 0.0) { esWay = normalize(esWay); }\n"
        "    out.pos = vec4f(out.pos.xy + esWay * (mc." + outline + " * tc.u_viewport.y / 1080.0) * 2.0 * tc.u_viewport.zw * out.pos.w, out.pos.zw);\n"
        "#endif\n");
    fillHook(src, "@@WGSL_MESH_COLOR@@", hook.empty() ? std::string("v.a_color") : std::string("es_vertexColor"));
    fillHook(src, "@@WGSL_HOOK@@", hook.empty() ? std::string() :
        "#ifdef MESH\nvar<private> es_vertexColor : vec4f;\nvar<private> es_vertexUv1 : vec2f;\n@@ES_WORLD_VERTEX_DECL@@" + hook + "\n#endif\n");
    fillHook(src, "@@WGSL_CALL@@", hook.empty() ? std::string() :
        "    es_vertexColor = v.a_color;\n#ifdef MESH_LIGHTMAP\n    es_vertexUv1 = v.a_texCoord1;\n#else\n    es_vertexUv1 = vec2f(0.0);\n#endif\n"
        "    esMaterialVertex(&local, &localNormal, v.a_texCoord);\n");
    return src;
}

// The PostProcess domain's varying interface: a fullscreen pass carries only
// the uv (plus the position builtin, which doubles as the pixel coordinate).
std::string wgslPPVSOut() {
    return
        "struct VSOut {\n"
        "    @builtin(position) pos : vec4f,\n"
        "    @location(0) v_texCoord : vec2f,\n"
        "};\n";
}

// WGSL twin of canonicalPPVertexStage. Clip y is turned over, as every WebGPU vertex
// stage turns it: the pass lands with its rows bottom-up, as GL lays them, so the
// uv is the screen's y-up uv on both backends and is passed on as it came.
std::string canonicalPPVertexStageWGSL() {
    std::string src = wgslPPVSOut();
    src +=
        "\n"
        "struct VSIn {\n"
        "    @location(0) a_position : vec2f,\n"
        "    @location(1) a_texCoord : vec2f,\n"
        "};\n"
        "\n"
        "@vertex fn vs_main(v : VSIn) -> VSOut {\n"
        "    var out : VSOut;\n"
        "    out.pos = vec4f(v.a_position.x, -v.a_position.y, 0.0, 1.0);\n"
        "    out.v_texCoord = v.a_texCoord;\n"
        "    return out;\n"
        "}\n";
    return src;
}

// Canonical PostProcess vertex stage for fragment-only .esshaders: fullscreen
// passes all share the clip-space pass-through (the engine draws one
// fullscreen triangle; no projection, no color).
std::string canonicalPPVertexStage() {
    return
        "layout(location = 0) in vec2 a_position;\n"
        "layout(location = 1) in vec2 a_texCoord;\n"
        "\n"
        "out vec2 v_texCoord;\n"
        "\n"
        "void main() {\n"
        "    v_texCoord = a_texCoord;\n"
        "    gl_Position = vec4(a_position, 0.0, 1.0);\n"
        "}\n";
}

// Canonical 2D vertex stage for fragment-only .esshaders, in its three VERTEX
// SOURCES: batch (already world space), resident mesh (local + a per-object
// transform), skinned (posed by bones). One material serves all three.
std::string canonicalVertexStage(bool lit, const std::string& hook = {}, const std::string& outline = {}) {
    std::string src =
        // A particle's quad corner is the vertex; where that corner lands is on the
        // instance. The layout differs from every other source, so it replaces the
        // block rather than adding to it.
        "#ifdef PARTICLE\n"
        "layout(location = 0) in vec2 a_position;\n"
        "layout(location = 1) in vec2 a_texCoord;\n"
        "layout(location = 2) in vec3 a_inst_position;\n"
        "layout(location = 3) in vec2 a_inst_size;\n"
        // x: the quad's turn in its plane (radians); y: how the plane is oriented (particle::renderAlignment).
        "layout(location = 4) in vec2 a_inst_turn;\n"
        "layout(location = 5) in vec4 a_inst_color;\n"
        "layout(location = 6) in vec4 a_inst_uv;\n"
        "layout(location = 7) in vec4 a_inst_extra;\n"
        "#else\n"
        "layout(location = 0) in vec3 a_position;\n"
        "layout(location = 1) in vec4 a_color;\n"
        "layout(location = 2) in vec2 a_texCoord;\n"
        "#ifdef MESH_NORMALS\n"
        "layout(location = 3) in vec3 a_normal;\n"
        "#endif\n"
        "#ifdef MESH_LIGHTMAP\n"
        "layout(location = 7) in vec2 a_texCoord1;\n"
        "#endif\n"
        "#ifdef MESH_TANGENTS\n"
        "layout(location = 4) in vec4 a_tangent;\n"
        "#endif\n"
        // The batch layout carries a sprite's layer in the lane text spends on its outline (see SPRITE_LAYER_BIAS); a lit batch draw reads it.
        + std::string(lit ? "#if !defined(MESH) && !defined(SKINNED)\n"
                            "layout(location = 4) in float a_lightLayer;\n"
                            "#endif\n" : "") +
        "#ifdef SKINNED\n"
        "layout(location = 5) in uvec4 a_joints;\n"
        "layout(location = 6) in vec4 a_weights;\n"
        // This draw's pose, rewritten immediately before it (SkinConstants, binding 5).
        "layout(std140) uniform SkinConstants {\n"
        // MESH_MAX_BONES, the size of the block the renderer fills; see the WGSL twin.
        "    mat4 u_bones[" + std::to_string(MESH_MAX_BONES) + "];\n"
        "};\n"
        "#endif\n"
        "#endif\n"
        "#ifdef MESH\n"
        // The shapes a resident mesh is blended towards, as mesh.esshader's vertex stage reads them: one author for both
        // (morphHelpersGLSL), so a material's mesh variant deforms the same geometry the same way.
        + morphHelpersGLSL() +
        "#endif\n"
        "\n"
        // A material's depth prepass draws with mesh.esshader's vertex stage and its colour pass with this one, landing on that depth by an
        // equal test: both declare the position invariant, or a compiler (Metal's) may order the arithmetic differently and miss by a bit.
        "invariant gl_Position;\n"
        "out vec4 v_color;\n"
        "out vec2 v_texCoord;\n"
        "#ifdef MESH_NORMALS\n"
        "out highp vec3 v_worldNormal;\n"
        "out highp vec3 v_worldXYZ;\n"
        "#ifdef MESH_TANGENTS\n"
        "out highp vec4 v_worldTangent;\n"
        "#endif\n"
        "#endif\n"
        "#ifdef PARTICLE\n"
        "out highp vec4 v_particle;\n"
        "#endif\n"
        "#ifdef MESH_LIGHTMAP\n"
        "out highp vec3 v_lightmap;\n"
        "out highp vec2 v_texCoord1;\n"
        "#endif\n"
        // The mesh's own position, before it is placed, for a shader that declares MESH_LOCAL_POSITION (see the WGSL twin's v_localPos).
        "#ifdef MESH_LOCAL_POSITION\n"
        "out highp vec3 v_localPos;\n"
        "#endif\n"
        "#ifdef MESH_OBJECT_AXES\n"
        "out highp vec3 v_objectRight;\n"
        "out highp vec3 v_objectForward;\n"
        "#endif\n";
    if (lit) {
        src += "out highp vec2 v_worldPos;\n";
        // The layer the sprite is on (plus 129), or 0 where the draw has none to give. Flat: it is a label, not a gradient.
        src += "flat out highp float v_lightLayer;\n";
        // Which run of coefficients THIS instance reads. The fragment stage has
        // no instance index, and the draw's own base is the same for every
        // instance in a merged run — so the one stage that can say it, says it.

    }
    src +=
        "\n"
        "@@GLSL_HOOK@@"
        "void main() {\n"
        "#ifdef MESH\n"
        "    vec3 local = a_position;\n"
        "#ifdef MESH_NORMALS\n"
        "    vec3 localNormal = a_normal;\n"
        "#else\n"
        "    vec3 localNormal = vec3(0.0, 0.0, 1.0);\n"
        "#endif\n"
        // Before the pose: a target was authored against the mesh at rest.
        "    esApplyMorph(local, localNormal);\n"
        "@@GLSL_CALL@@"
        "#endif\n"
        // A particle faces the viewer wherever it is seen from; head-on and
        // orthographic the axes come out (1,0,0) and (0,1,0), the flat quad a 2D
        // scene has always drawn.
        "#ifdef PARTICLE\n"
        "    vec2 scaled = a_position * a_inst_size;\n"
        "    float cosR = cos(a_inst_turn.x);\n"
        "    float sinR = sin(a_inst_turn.x);\n"
        "    vec2 rotated = vec2(scaled.x * cosR - scaled.y * sinR,\n"
        "                        scaled.x * sinR + scaled.y * cosR);\n"
        "    highp vec3 fwd = viewDirection(a_inst_position);\n"
        // Looking straight down the world up, that axis cannot orient the quad.
        "    highp vec3 refUp = abs(fwd.y) > 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);\n"
        "    highp vec3 right = normalize(cross(refUp, fwd));\n"
        "    highp vec3 up = cross(fwd, right);\n"
        "    highp vec3 facing = fwd;\n"
        // Horizontal (1): flat in the ground plane, facing up. Vertical (2): upright, turned about the world up toward the
        // view; seen from straight above it keeps facing +Z rather than spinning.
        "    if (a_inst_turn.y > 0.5 && a_inst_turn.y < 1.5) {\n"
        "        right = vec3(1.0, 0.0, 0.0); up = vec3(0.0, 0.0, -1.0); facing = vec3(0.0, 1.0, 0.0);\n"
        "    } else if (a_inst_turn.y > 1.5) {\n"
        "        highp vec3 level = vec3(fwd.x, 0.0, fwd.z);\n"
        "        facing = dot(level, level) > 1e-8 ? normalize(level) : vec3(0.0, 0.0, 1.0);\n"
        "        up = vec3(0.0, 1.0, 0.0); right = cross(up, facing);\n"
        "    }\n"
        "    vec4 world = vec4(a_inst_position + right * rotated.x + up * rotated.y, 1.0);\n"
        "    v_color = vec4(a_inst_color.rgb * a_inst_extra.z, a_inst_color.a);\n"
        "    v_particle = vec4(a_inst_extra.x, a_inst_extra.y, a_inst_extra.w, a_inst_extra.z);\n"
        // Bones are already world-space, so a skinned mesh's own transform is not
        // read — which is what glTF requires of one.
        "#elif defined(SKINNED)\n"
        "    mat4 skin = a_weights.x * u_bones[a_joints.x]\n"
        "              + a_weights.y * u_bones[a_joints.y]\n"
        "              + a_weights.z * u_bones[a_joints.z]\n"
        "              + a_weights.w * u_bones[a_joints.w];\n"
        "    vec4 world = skin * vec4(local, 1.0);\n"
        "    v_color = a_color * esInstanceTint();\n"
        "#elif defined(MESH)\n"
        "#ifdef ES_VERTEX_WORLD_POSITION\n"
        "    vec4 world = es_vertexWorldPosition.w > 0.0 ? es_vertexWorldPosition : esInstanceModel() * vec4(local, 1.0);\n"
        "#else\n"
        "    vec4 world = esInstanceModel() * vec4(local, 1.0);\n"
        "#endif\n"
        "    v_color = @@GLSL_MESH_COLOR@@ * esInstanceTint();\n"
        "#ifdef ES_VERTEX_COVERAGE\n"
        "    v_color.a = es_vertexColor.a;\n"
        "#endif\n"
        "#else\n"
        "    vec4 world = vec4(a_position, 1.0);\n"
        "    v_color = a_color;\n"
        "#endif\n"
        "#if defined(MESH) && !defined(SKINNED) && !defined(ES_VERTEX_WORLD_POSITION) && !defined(SHADOW_DEPTH) && !defined(PARTICLE)\n"
        "    gl_Position = sceneMeshClip(esInstanceModel(), local, world);\n"
        "#else\n"
        "    gl_Position = u_projection * world;\n"
        "#endif\n"
        "#ifndef SHADOW_DEPTH\n"
        "    gl_Position = sceneDepthRasterClip(gl_Position);\n"
        "#endif\n"
        "#ifdef PARTICLE\n"
        // A sheet animation moves the frame under the same quad.
        "    v_texCoord = a_texCoord * a_inst_uv.zw + a_inst_uv.xy;\n"
        "#else\n"
        "    v_texCoord = a_texCoord;\n"
        "#endif\n"
        "#ifdef MESH_NORMALS\n"
        // A particle in the world (a shader that declares PARTICLE_WORLD): its quad faces the eye, so that is its normal.
        "#if defined(PARTICLE)\n"
        "    v_worldNormal = facing;\n"
        "#elif defined(SKINNED)\n"
        "    v_worldNormal = mat3(skin) * localNormal;\n"
        "#else\n"
        "    v_worldNormal = esInstanceNormalMatrix() * localNormal;\n"
        "#endif\n"
        "    v_worldXYZ = world.xyz;\n"
        "#ifdef MESH_TANGENTS\n"
        "#ifdef SKINNED\n"
        "    v_worldTangent = vec4(mat3(skin) * a_tangent.xyz, a_tangent.w);\n"
        "#else\n"
        "    mat3 tangentModel = mat3(esInstanceModel());\n"
        // A mirrored placement turns the bitangent the other way round.
        "    v_worldTangent = vec4(tangentModel * a_tangent.xyz, determinant(tangentModel) < 0.0 ? -a_tangent.w : a_tangent.w);\n"
        "#endif\n"
        "#endif\n"
        "#endif\n"
        "#ifdef MESH_LIGHTMAP\n"
        "    highp vec4 lmRect = esInstanceLightmapRect();\n"
        "    v_lightmap = vec3(a_texCoord1 * lmRect.xy + lmRect.zw,\n"
        "                      lmRect.x > 0.0 ? 1.0 : 0.0);\n"
        "    v_texCoord1 = a_texCoord1;\n"
        "#endif\n"
        "#if defined(MESH_LOCAL_POSITION) && defined(MESH)\n"
        "    v_localPos = a_position;\n"
        "#endif\n"
        "@@GLSL_OUTLINE@@"
        "#if defined(MESH_OBJECT_AXES) && defined(SKINNED)\n"
        "    v_objectRight = skin[0].xyz;\n"
        "    v_objectForward = skin[2].xyz;\n"
        "#elif defined(MESH_OBJECT_AXES) && defined(MESH)\n"
        "    v_objectRight = esInstanceModel()[0].xyz;\n"
        "    v_objectForward = esInstanceModel()[2].xyz;\n"
        "#endif\n";
    if (lit) {
        src += "    v_worldPos = world.xy;\n";
        src += "#if !defined(MESH) && !defined(SKINNED) && !defined(PARTICLE)\n    v_lightLayer = a_lightLayer;\n#else\n    v_lightLayer = 0.0;\n#endif\n";
        // The instance's own run of probe coefficients — declared by the Lit
        // vertex header, so filled under the same condition.
        src += "#ifdef PARTICLE\n    v_probeSlot = 0.0;\n#else\n    v_probeSlot = float(ES_INSTANCE_ID);\n#endif\n";
    }
    src += "}\n";
    fillHook(src, "@@GLSL_OUTLINE@@", outline.empty() ? std::string() :
        "#if defined(ES_OUTLINE_PASS) && defined(MESH_NORMALS)\n"
        "    vec4 esOut = u_projection * vec4(normalize(v_worldNormal), 0.0);\n"
        "    vec2 esWay = (esOut.xy * gl_Position.w - gl_Position.xy * esOut.w) * u_viewport.xy;\n"
        "    if (dot(esWay, esWay) > 0.0) esWay = normalize(esWay);\n"
        "    gl_Position.xy += esWay * (" + outline + " * u_viewport.y / 1080.0) * 2.0 * u_viewport.zw * gl_Position.w;\n"
        "#endif\n");
    fillHook(src, "@@GLSL_MESH_COLOR@@", hook.empty() ? std::string("a_color") : std::string("es_vertexColor"));
    fillHook(src, "@@GLSL_HOOK@@", hook.empty() ? std::string() :
        "#ifdef MESH\nhighp vec4 es_vertexColor;\nhighp vec2 es_vertexUv1;\n@@ES_WORLD_VERTEX_DECL@@" + hook + "\n#endif\n");
    fillHook(src, "@@GLSL_CALL@@", hook.empty() ? std::string() :
        "    es_vertexColor = a_color;\n#ifdef MESH_LIGHTMAP\n    es_vertexUv1 = a_texCoord1;\n#else\n    es_vertexUv1 = vec2(0.0);\n#endif\n"
        "    esMaterialVertex(local, localNormal, a_texCoord);\n");
    return src;
}

/**
 * A domain a shader was authored against, under the name the engine uses now.
 * A `.esshader` has no format version to migrate by, so the spelling from before
 * the lit domains were renamed is answered here: one door, and nothing
 * downstream sees two names.
 */
std::string normalizeDomain(const std::string& authored) {
    if (authored == "Lit2D") return "Lit";
    if (authored == "Unlit2D") return "Unlit";
    return authored;
}

}  // namespace

// =============================================================================
// Parser State
// =============================================================================

enum class ParseState {
    Global,
    Properties,
    Vertex,
    Fragment,
    Variant,
    VertexHook
};

namespace {

bool identChar(char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; }

std::string declaredName(std::string_view decl) {
    const size_t bracket = decl.find('[');
    if (bracket != std::string_view::npos) decl = decl.substr(0, bracket);
    while (!decl.empty() && !identChar(decl.back())) decl.remove_suffix(1);
    size_t start = decl.size();
    while (start > 0 && identChar(decl[start - 1])) --start;
    return std::string(decl.substr(start));
}

void collectUniformNames(const std::string& glsl, std::unordered_map<std::string, std::string>& out) {
    size_t at = 0;
    while ((at = glsl.find("uniform ", at)) != std::string::npos) {
        if (at > 0 && identChar(glsl[at - 1])) { at += 8; continue; }
        const size_t end = glsl.find_first_of("{;", at);
        if (end == std::string::npos) break;
        if (glsl[end] == ';') {
            const std::string name = declaredName(std::string_view(glsl).substr(at, end - at));
            if (!name.empty()) out.emplace(name, "a uniform");
            at = end + 1;
            continue;
        }
        const std::string block = declaredName(std::string_view(glsl).substr(at, end - at));
        const size_t close = glsl.find('}', end);
        if (close == std::string::npos) break;
        size_t member = end + 1;
        while (member < close) {
            const size_t semi = glsl.find(';', member);
            if (semi == std::string::npos || semi > close) break;
            std::string_view line = std::string_view(glsl).substr(member, semi - member);
            const size_t hash = line.rfind('\n');
            if (hash != std::string_view::npos) line = line.substr(hash + 1);
            const std::string name = declaredName(line);
            if (!name.empty() && line.find('#') == std::string_view::npos) out.emplace(name, block);
            member = semi + 1;
        }
        at = close + 1;
    }
}

const std::unordered_map<std::string, std::string>& engineUniformNames(const ParsedShader& parsed) {
    static std::mutex lock;
    static std::unordered_map<std::string, std::unordered_map<std::string, std::string>> byDomain;
    std::lock_guard<std::mutex> guard(lock);
    const std::string key = parsed.domain + (parsed.vertexIsCanonical ? "|canonical" : "|own");
    auto found = byDomain.find(key);
    if (found != byDomain.end()) return found->second;

    ParsedShader probe;
    probe.valid = true;
    probe.version = parsed.version;
    probe.domain = parsed.domain;
    probe.vertexIsCanonical = parsed.vertexIsCanonical;
    probe.stages[ShaderStage::Vertex] = parsed.vertexIsCanonical ? parsed.stages.at(ShaderStage::Vertex) : "void main() {}\n";
    probe.stages[ShaderStage::Fragment] = "void main() {}\n";
    const std::vector<std::string> everything{
        "MESH", "MESH_NORMALS", "MESH_TANGENTS", "MESH_LIGHTMAP", "SKINNED", "ES_RECEIVE_SHADOW",
        "ES_ENV_MAP", "ES_SURFACE_3D", "ES_GBUFFER", "ES_VELOCITY", "ES_OPAQUE"};
    auto& names = byDomain[key];
    for (const ShaderStage stage : {ShaderStage::Vertex, ShaderStage::Fragment}) {
        collectUniformNames(ShaderParser::assembleStage(probe, stage, "", everything, ShaderTargetLanguage::GLSL_ES300), names);
    }
    return names;
}

}  // namespace

// =============================================================================
// Public Methods
// =============================================================================

ParsedShader ShaderParser::parse(const std::string& source) {
    return parse(source, ShaderIncludeResolver{});
}

ParsedShader ShaderParser::parse(const std::string& source, const ShaderIncludeResolver& resolver) {
    ParsedShader result;
    result.valid = false;

    if (source.empty()) {
        result.errorMessage = "Empty shader source";
        return result;
    }

    std::string expanded;
    {
        std::unordered_set<std::string> active;
        std::string includeError;
        if (!expandIncludes(source, std::string{}, resolver, active, 0,
                            expanded, result.expandedLineMap, includeError)) {
            result.errorMessage = includeError;
            return result;
        }
    }

    LineReader stream(expanded);
    std::string line;
    ParseState state = ParseState::Global;
    std::string currentVariantName;
    TextBuilder currentSection;
    std::vector<SourceLine> currentSectionMap;
    bool currentSectionIsWGSL = false;
    bool currentSectionIsFullWGSL = false;
    u32 lineNumber = 0;

    while (stream.next(line)) {
        lineNumber++;
        std::string directive, argument;
        parseDirective(line, directive, argument);

        if (directive == "shader") {
            if (argument.size() >= 2 && argument.front() == '"' && argument.back() == '"') {
                result.name = argument.substr(1, argument.size() - 2);
            } else {
                result.name = argument;
            }
            continue;
        }

        if (directive == "version") {
            result.version = argument;
            continue;
        }

        if (directive == "feature") {
            // Declares a compile-time variant keyword. Self-documenting; the consumer
            // chooses which features to enable and assembleStage injects their #defines.
            if (!argument.empty()) result.features.push_back(argument);
            continue;
        }

        if (directive == "param") {
            // Declarative material parameter: ShaderParser owns its std140 slot in the
            // generated MaterialConstants block (or a sampler unit for textures).
            ShaderProperty prop = parseParamDirective(argument);
            if (!prop.name.empty()) result.properties.push_back(prop);
            continue;
        }

        if (directive == "coverage") {
            result.coverageParam = argument;
            continue;
        }

        if (directive == "tips") {
            result.tipParam = argument;
            continue;
        }

        if (directive == "scenedepth") {
            result.sceneDepthParam = trim(argument);
            continue;
        }

        if (directive == "outline") {
            result.outlineParam = trim(argument);
            continue;
        }

        if (directive == "hairshadow") {
            result.hairShadowParam = argument;
            continue;
        }

        if (directive == "gbuffer") {
            result.usesGBuffer = true;
            continue;
        }

        if (directive == "lights") {
            result.usesLights = true;
            continue;
        }

        if (directive == "highprecision") {
            result.highPrecision = true;
            continue;
        }

        if (directive == "depthinput") {
            const auto name = trim(argument);
            if (!name.empty()) result.depthInputs.push_back(name);
            continue;
        }

        if (directive == "vertexbounds") {
            // How far the vertex hook may move a vertex, in the mesh's local units.
            result.vertexBounds = std::strtof(argument.c_str(), nullptr);
            if (!(result.vertexBounds >= 0.0f)) result.vertexBounds = 0.0f;
            continue;
        }

        if (directive == "vertexoffset") {
            if (state != ParseState::Global) {
                result.errorMessage = "Unexpected #pragma vertexoffset at line " + std::to_string(lineNumber);
                return result;
            }
            if (!argument.empty() && argument != "wgsl") {
                result.errorMessage = "Unknown vertexoffset language '" + argument + "' at line " +
                                      std::to_string(lineNumber) + " (expected no tag for GLSL, or 'wgsl')";
                return result;
            }
            state = ParseState::VertexHook;
            currentSectionIsWGSL = !argument.empty();
            currentSectionIsFullWGSL = false;
            currentSection.str("");
            currentSection.clear();
            currentSectionMap.clear();
            continue;
        }

        if (directive == "domain") {
            if (!argument.empty()) result.domain = normalizeDomain(argument);
            continue;
        }

        if (directive == "lighting") {
            // `#pragma lighting direct`: this surface is lit by the lights of the block and hard shadows only (see ES_LIGHT_DIRECT).
            if (trim(argument) == "direct") result.lightingDirect = true;
            // `#pragma lighting response`: the shader answers what each light does to it (see ES_LIGHT_RESPONSE).
            if (trim(argument) == "response") result.lightingResponse = true;
            continue;
        }

        if (directive == "switch") {
            // Material-controlled compile-time toggle: `#pragma switch NAME [default(on|off)]`.
            usize swPos = 0;
            ShaderSwitch decl;
            decl.name = nextToken(argument, swPos);
            if (!decl.name.empty()) {
                const usize p = argument.find("default(");
                if (p != std::string::npos) {
                    const usize open = p + 8;
                    const usize close = argument.find(')', open);
                    if (close != std::string::npos) {
                        const std::string v = trim(argument.substr(open, close - open));
                        decl.defaultOn = (v == "on" || v == "true" || v == "1");
                    }
                }
                result.switches.push_back(decl);
            }
            continue;
        }

        if (directive == "properties") {
            if (state != ParseState::Global) {
                result.errorMessage = "Unexpected #pragma properties at line " + std::to_string(lineNumber);
                return result;
            }
            state = ParseState::Properties;
            continue;
        }

        if (directive == "vertex" || directive == "fragment") {
            if (state != ParseState::Global) {
                result.errorMessage = "Unexpected #pragma " + directive +
                                      " at line " + std::to_string(lineNumber);
                return result;
            }
            // Optional language tag: `#pragma fragment wgsl` opens the stage's
            // WGSL twin section; `wgsl full` marks a SELF-CONTAINED twin whose
            // assembly skips every injected header (the cook-generated shape);
            // no tag is the GLSL stage.
            if (!argument.empty() && argument != "wgsl" && argument != "wgsl full") {
                result.errorMessage = "Unknown stage language '" + argument +
                                      "' at line " + std::to_string(lineNumber) +
                                      " (expected no tag for GLSL, 'wgsl', or 'wgsl full')";
                return result;
            }
            state = (directive == "vertex") ? ParseState::Vertex : ParseState::Fragment;
            currentSectionIsWGSL = !argument.empty();
            currentSectionIsFullWGSL = (argument == "wgsl full");
            currentSection.str("");
            currentSection.clear();
            currentSectionMap.clear();
            continue;
        }

        if (directive == "variant") {
            if (state != ParseState::Global) {
                result.errorMessage = "Unexpected #pragma variant at line " + std::to_string(lineNumber);
                return result;
            }
            state = ParseState::Variant;
            currentVariantName = argument;
            currentSection.str("");
            currentSection.clear();
            currentSectionMap.clear();
            continue;
        }

        if (directive == "end") {
            switch (state) {
                case ParseState::Properties:
                    break;
                case ParseState::Vertex:
                case ParseState::Fragment: {
                    const ShaderStage s = (state == ParseState::Vertex) ? ShaderStage::Vertex
                                                                        : ShaderStage::Fragment;
                    auto& stages = currentSectionIsWGSL ? result.wgslStages : result.stages;
                    auto& maps = currentSectionIsWGSL ? result.wgslStageLineMaps : result.stageLineMaps;
                    stages[s] = currentSection.str();
                    maps[s] = std::move(currentSectionMap);
                    if (currentSectionIsWGSL && currentSectionIsFullWGSL) {
                        result.wgslStageFull[s] = true;
                    }
                    currentSectionMap.clear();
                    currentSectionIsWGSL = false;
                    currentSectionIsFullWGSL = false;
                    break;
                }
                case ParseState::VertexHook:
                    (currentSectionIsWGSL ? result.wgslVertexHook : result.vertexHook) = currentSection.str();
                    currentSectionMap.clear();
                    currentSectionIsWGSL = false;
                    break;
                case ParseState::Variant:
                    result.variants[currentVariantName] = currentSection.str();
                    currentVariantName.clear();
                    currentSectionMap.clear();
                    break;
                default:
                    break;
            }
            state = ParseState::Global;
            continue;
        }

        switch (state) {
            case ParseState::Global:
                if (!trim(line).empty() && line[0] != '/' && trim(line).substr(0, 2) != "//") {
                    result.sharedCode += line + "\n";
                }
                break;

            case ParseState::Properties: {
                std::string trimmedLine = trim(line);
                if (!trimmedLine.empty() && trimmedLine.find("uniform") != std::string::npos) {
                    ShaderProperty prop = parsePropertyAnnotation(line);
                    if (!prop.name.empty()) {
                        result.properties.push_back(prop);
                    }
                }
                break;
            }

            case ParseState::Vertex:
            case ParseState::Fragment:
            case ParseState::VertexHook:
            case ParseState::Variant: {
                currentSection << line << "\n";
                const SourceLine src = (lineNumber >= 1 && lineNumber <= result.expandedLineMap.size())
                    ? result.expandedLineMap[lineNumber - 1]
                    : SourceLine{};
                currentSectionMap.push_back(src);
                break;
            }
        }
    }

    if (state != ParseState::Global) {
        result.errorMessage = "Unexpected end of file - missing #pragma end";
        return result;
    }

    if (result.stages.find(ShaderStage::Vertex) == result.stages.end()) {
        // Fragment-only authoring: 2D domains get the canonical batch-space
        // pass-through, PostProcess the canonical fullscreen pass-through.
        if (result.domain == "Unlit" || result.domain == "Lit") {
            result.stages[ShaderStage::Vertex] = canonicalVertexStage(result.domain == "Lit", result.vertexHook, result.outlineParam);
            result.vertexIsCanonical = true;
        } else if (result.domain == "PostProcess") {
            result.stages[ShaderStage::Vertex] = canonicalPPVertexStage();
        } else {
            result.errorMessage = "Missing vertex shader stage";
            return result;
        }
    }

    if (result.stages.find(ShaderStage::Fragment) == result.stages.end()) {
        result.errorMessage = "Missing fragment shader stage";
        return result;
    }

    // Same for the WGSL twin: a fragment-only twin gets the domain's canonical
    // WGSL vertex, and the flag makes the fragment assembly inject the matching
    // VSOut interface. A file with no wgsl sections simply has no twin.
    if (result.wgslStages.count(ShaderStage::Fragment) != 0 &&
        result.wgslStages.count(ShaderStage::Vertex) == 0) {
        if (result.domain == "Unlit" || result.domain == "Lit") {
            result.wgslStages[ShaderStage::Vertex] = canonicalVertexStageWGSL(result.domain == "Lit", result.wgslVertexHook, result.outlineParam);
            result.wgslVertexIsCanonical = true;
        } else if (result.domain == "PostProcess") {
            result.wgslStages[ShaderStage::Vertex] = canonicalPPVertexStageWGSL();
            result.wgslVertexIsCanonical = true;
        }
    }

    if (!result.properties.empty()) {
        const auto& engine = engineUniformNames(result);
        for (const auto& prop : result.properties) {
            const auto clash = engine.find(prop.name);
            if (clash == engine.end()) continue;
            result.errorMessage = "#pragma param '" + prop.name + "' is reserved: the engine declares it in " +
                (clash->second == "a uniform" ? std::string("a uniform") : "the " + clash->second + " block") +
                " of every " + result.domain + " shader, and on WebGL two declarations of one name do not compile. " +
                (clash->second == "TimeConstants"
                    ? "Read it directly instead (GLSL: u_time.x = seconds, u_time.y = frame delta, u_viewport.xy = canvas pixels; "
                      "WGSL: tc.u_time / tc.u_viewport). "
                    : "") +
                "Give a parameter of your own a different name.";
            return result;
        }
    }

    computeMaterialLayout(result);

    result.valid = true;
    return result;
}

std::string ShaderParser::assembleStage(const ParsedShader& parsed,
                                        ShaderStage stage,
                                        const std::string& platform,
                                        const std::vector<std::string>& features,
                                        ShaderTargetLanguage target) {
    return assembleStageEx(parsed, stage, platform, features, target).source;
}

std::string ShaderParser::variantKey(const std::vector<std::string>& features) {
    std::vector<std::string> sorted(features);
    std::sort(sorted.begin(), sorted.end());
    std::string key;
    for (const auto& f : sorted) {
        if (!key.empty()) key += '|';
        key += f;
    }
    return key;
}

namespace {

bool isIdent(char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; }

/// The name of a GLSL fragment stage's colour output: the `out vec4` at location 0, else the first `out vec4` with no location.
/// Only statement-level declarations count, not a function's `out` parameters.
std::string glslColourOutput(const std::string& src) {
    std::string unplaced;
    usize start = 0;
    while (start < src.size()) {
        usize end = src.find('\n', start);
        if (end == std::string::npos) end = src.size();
        std::string line = src.substr(start, end - start);
        start = end + 1;
        const usize first = line.find_first_not_of(" \t");
        if (first == std::string::npos) continue;
        line = line.substr(first);
        const bool placed = line.rfind("layout", 0) == 0;
        const usize outAt = placed ? line.find(") out ") : 0;
        if (!(placed ? outAt != std::string::npos : line.rfind("out ", 0) == 0)) continue;
        const usize semi = line.find(';');
        if (semi == std::string::npos || line.find('(', placed ? outAt : 0) < semi && !placed) continue;
        const std::string decl = line.substr(placed ? outAt + 2 : 0, semi - (placed ? outAt + 2 : 0));
        if (decl.find("vec4") == std::string::npos) continue;
        usize nameEnd = decl.find_last_not_of(" \t");
        if (nameEnd == std::string::npos) continue;
        usize nameStart = nameEnd;
        while (nameStart > 0 && isIdent(decl[nameStart - 1])) --nameStart;
        const std::string name = decl.substr(nameStart, nameEnd - nameStart + 1);
        if (placed) {
            const usize loc = line.find("location");
            const usize eq = loc == std::string::npos ? std::string::npos : line.find('=', loc);
            if (eq != std::string::npos && std::atoi(line.c_str() + eq + 1) == 0) return name;
        } else if (unplaced.empty()) {
            unplaced = name;
        }
    }
    return unplaced;
}

/// Where `name(` is called as a whole word.
usize findWord(const std::string& text, const std::string& word, usize from = 0) {
    for (usize at = text.find(word, from); at != std::string::npos; at = text.find(word, at + 1)) {
        const bool before = at > 0 && isIdent(text[at - 1]);
        const usize end = at + word.size();
        const bool after = end < text.size() && isIdent(text[end]);
        if (!before && !after) return at;
    }
    return std::string::npos;
}

std::string trimmed(std::string s) {
    const usize a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    const usize b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

/// @p text without its WGSL attributes (`@location(0)`, `@builtin(position)`, `@interpolate(flat)`): what a function that is
/// not an entry point may not carry on its parameters or its return type.
std::string withoutAttributes(const std::string& text) {
    std::string out;
    for (usize i = 0; i < text.size();) {
        if (text[i] != '@') { out += text[i++]; continue; }
        ++i;
        while (i < text.size() && isIdent(text[i])) ++i;
        usize j = i;
        while (j < text.size() && (text[j] == ' ' || text[j] == '\t')) ++j;
        if (j < text.size() && text[j] == '(') {
            usize depth = 0;
            for (; j < text.size(); ++j) {
                if (text[j] == '(') ++depth;
                else if (text[j] == ')' && --depth == 0) { ++j; break; }
            }
            i = j;
        }
    }
    return out;
}

}  // namespace

std::string ShaderParser::premultiplyOutput(const std::string& fragment, ShaderTargetLanguage target) {
    return wrapFragmentOutput(fragment, target, /*premultiply=*/true, /*softClip=*/false);
}

namespace {

/// What a wrapped entry reads to fade under a soft UI mask: the ClipConstants block (binding 6, the draw list's per-draw clip) and the
/// fade at a framebuffer position, as the batch shader has them. A zero block, the draw's when no soft mask holds it, fades nothing.
const char* kSoftClipGlsl =
    "layout(std140) uniform ClipConstants {\n"
    "    highp vec4 u_clipRect;\n"
    "    highp vec4 u_clipEdge;\n"
    "};\n"
    "float es_softClip(highp vec2 p) {\n"
    "    if (u_clipEdge.x + u_clipEdge.y + u_clipEdge.z + u_clipEdge.w <= 0.0) return 1.0;\n"
    "    highp vec4 inside = vec4(p - u_clipRect.xy, u_clipRect.zw - p);\n"
    "    highp vec4 fade = clamp(inside / max(u_clipEdge, vec4(1e-4)), 0.0, 1.0);\n"
    "    fade = mix(vec4(1.0), fade, step(vec4(1e-4), u_clipEdge));\n"
    "    return fade.x * fade.y * fade.z * fade.w;\n"
    "}\n";
const char* kSoftClipWgsl =
    "struct ClipConstants { u_clipRect : vec4f, u_clipEdge : vec4f };\n"
    "@group(0) @binding(6) var<uniform> es_clip : ClipConstants;\n"
    "fn es_softClip(p : vec2f) -> f32 {\n"
    "    let edge = es_clip.u_clipEdge;\n"
    "    if (edge.x + edge.y + edge.z + edge.w <= 0.0) { return 1.0; }\n"
    "    let inside = vec4f(p - es_clip.u_clipRect.xy, es_clip.u_clipRect.zw - p);\n"
    "    let fade = mix(vec4f(1.0), clamp(inside / max(edge, vec4f(1e-4)), vec4f(0.0), vec4f(1.0)), step(vec4f(1e-4), edge));\n"
    "    return fade.x * fade.y * fade.z * fade.w;\n"
    "}\n";

/// The field of struct @p type that carries `@builtin(position)`, or "" when it has none.
std::string positionFieldOf(const std::string& fragment, const std::string& type) {
    for (usize at = findWord(fragment, "struct"); at != std::string::npos; at = findWord(fragment, "struct", at + 6)) {
        const usize open = fragment.find('{', at);
        if (open == std::string::npos) return "";
        if (trimmed(fragment.substr(at + 6, open - at - 6)) != type) continue;
        const usize close = fragment.find('}', open);
        const usize pos = fragment.find("@builtin(position)", open);
        if (pos == std::string::npos || pos > close) return "";
        const usize colon = fragment.find(':', pos);
        return trimmed(withoutAttributes(fragment.substr(pos, colon - pos)));
    }
    return "";
}

}  // namespace

std::string ShaderParser::mirrorFragmentColor(const std::string& fragment) {
    const std::string output = glslColourOutput(fragment);
    if (output.empty() || !std::all_of(output.begin(), output.end(), isIdent) ||
        findWord(fragment, "es_checkpoint_color") != std::string::npos ||
        findWord(fragment, "es_checkpoint_main") != std::string::npos) return {};

    // Rename the outer entry only. Material fog wraps the authored entry in
    // a preprocessor alias. Wrapping that inner entry would copy before fog,
    // output transforms, and coverage wrappers have finalized the colour.
    usize entry = std::string::npos;
    for (usize at = findWord(fragment, "main"); at != std::string::npos; at = findWord(fragment, "main", at + 4)) {
        if (at == 0) continue;
        const usize before = fragment.find_last_not_of(" \t\r\n", at - 1);
        const usize after = fragment.find_first_not_of(" \t\r\n", at + 4);
        if (before != std::string::npos && before >= 3 && fragment.compare(before - 3, 4, "void") == 0 &&
            after != std::string::npos && fragment[after] == '(') entry = at;
    }
    if (entry == std::string::npos) return {};

    std::string source = fragment;
    source.replace(entry, 4, "es_checkpoint_main");
    // WebGL2 requires explicit locations when several outputs are present.
    // The unqualified colour also appears in the non-GBuffer branch.
    for (usize start = 0; start < source.size();) {
        usize end = source.find('\n', start);
        if (end == std::string::npos) end = source.size();
        const usize first = source.find_first_not_of(" \t", start);
        if (first < end && source.compare(first, 4, "out ") == 0) {
            const usize semi = source.find(';', first);
            if (semi < end && trimmed(source.substr(first + 4, semi - first - 4)).ends_with(" " + output)) {
                constexpr std::string_view layout = "layout(location=0) ";
                source.insert(first, layout);
                end += layout.size();
            }
        }
        start = end + 1;
    }
    source += "\nlayout(location=3) out highp vec4 es_checkpoint_color;\n"
              "void main() { es_checkpoint_main(); es_checkpoint_color = " + output + "; }\n";
    return source;
}

std::string ShaderParser::wrapFragmentOutput(const std::string& fragment, ShaderTargetLanguage target,
                                             bool premultiply, bool softClip, u32 coverageSamples) {
    static const char* kAuthor = "es_author_fragment";
    if (!premultiply && !softClip && coverageSamples == 0) return fragment;
    // Shift counts must fit one mask word. The WebGPU backend always uses four samples.
    if (coverageSamples > 32 || coverageSamples == 1) return "";
    if (target != ShaderTargetLanguage::WGSL) {
        const std::string out = glslColourOutput(fragment);
        const usize fogEntry = fragment.find("#undef main\nuniform highp float u_esFogDepthWriter;");
        usize at = findWord(fragment, "main", fogEntry == std::string::npos ? 0 : fogEntry + sizeof("#undef main"));
        // The definition, not a mention: `void main` followed by its parameter list.
        while (at != std::string::npos) {
            const usize before = fragment.find_last_not_of(" \t\r\n", at == 0 ? 0 : at - 1);
            if (before != std::string::npos && before >= 3 && fragment.compare(before - 3, 4, "void") == 0) break;
            at = findWord(fragment, "main", at + 1);
        }
        if (out.empty() || at == std::string::npos) return "";
        std::string src = fragment;
        std::string coverage;
        if (coverageSamples != 0) {
            if (findWord(fragment, "gl_SampleMask") != std::string::npos) return "";
            coverage = "    gl_SampleMask[0] = -1;\n"
                "    if (gl_NumSamples > 1) {\n"
                "        highp uint samples = uint(gl_NumSamples);\n"
                "        highp uint count = uint(clamp(" + out + ".a, 0.0, 1.0) * float(samples) + 0.5);\n"
                "        if (count < samples) {\n"
                "            highp uint bits = (1u << count) - 1u;\n"
                "            highp uint rotation = (uint(gl_FragCoord.x) + 2u * uint(gl_FragCoord.y)) % samples;\n"
                "            highp uint valid = 0xffffffffu >> (32u - samples);\n"
                "            highp uint rotated = rotation == 0u ? bits : (bits << rotation) | (bits >> (samples - rotation));\n"
                "            gl_SampleMask[0] = int(rotated & valid);\n"
                "        }\n"
                "        " + out + ".a = 1.0;\n"
                "    }\n";
            // Apply fog to the samples that survive, after alpha has become their coverage.
            if (fogEntry != std::string::npos && !premultiply && !softClip) {
                constexpr std::string_view entry = "    es_sceneMaterialFragment();\n";
                const auto body = src.find(entry, at);
                if (body == std::string::npos) return "";
                src.insert(body + entry.size(), coverage);
                src.insert(src.find('\n') + 1, "#extension GL_OES_sample_variables : require\n");
                return src;
            }
        }
        src.replace(at, 4, kAuthor);
        if (coverageSamples != 0) src.insert(src.find('\n') + 1, "#extension GL_OES_sample_variables : require\n");
        if (softClip) src += std::string("\n") + kSoftClipGlsl;
        src += "\nvoid main() {\n    " + std::string(kAuthor) + "();\n";
        if (premultiply) src += "    " + out + ".rgb *= " + out + ".a;\n";
        // Premultiplied, the whole colour fades; straight, its coverage.
        if (softClip) {
            src += premultiply ? "    " + out + " *= es_softClip(gl_FragCoord.xy);\n"
                               : "    " + out + ".a *= es_softClip(gl_FragCoord.xy);\n";
        }
        src += coverage + "}\n";
        return src;
    }
    // WGSL: `@fragment fn NAME(PARAMS) -> RET {`.
    const usize attr = fragment.find("@fragment");
    if (attr == std::string::npos) return "";
    const usize fn = findWord(fragment, "fn", attr);
    const usize open = fn == std::string::npos ? std::string::npos : fragment.find('(', fn);
    if (open == std::string::npos) return "";
    usize close = open, depth = 0;
    for (; close < fragment.size(); ++close) {
        if (fragment[close] == '(') ++depth;
        else if (fragment[close] == ')' && --depth == 0) break;
    }
    const usize arrow = fragment.find("->", close);
    const usize body = fragment.find('{', close);
    if (close >= fragment.size() || arrow == std::string::npos || body == std::string::npos || arrow > body) return "";
    const std::string name = trimmed(fragment.substr(fn + 2, open - fn - 2));
    const std::string params = fragment.substr(open + 1, close - open - 1);
    const std::string ret = trimmed(fragment.substr(arrow + 2, body - arrow - 2));
    // The arguments, by name: each parameter is `[@attrs] name : type`, split at the top level. And where the fragment's position
    // is: a parameter that is it, or the field of a parameter's struct that carries it (the engine's VSOut has `pos`).
    std::vector<std::string> args;
    std::string position;
    {
        usize level = 0, from = 0;
        for (usize i = 0; i <= params.size(); ++i) {
            const char c = i < params.size() ? params[i] : ',';
            if (c == '(' || c == '<') ++level;
            else if (c == ')' || c == '>') --level;
            else if (c == ',' && level == 0) {
                const std::string p = params.substr(from, i - from);
                from = i + 1;
                const usize colon = p.find(':');
                if (colon == std::string::npos) continue;
                std::string head = trimmed(p.substr(0, colon));
                usize s = head.size();
                while (s > 0 && isIdent(head[s - 1])) --s;
                if (s >= head.size()) continue;
                const std::string arg = head.substr(s);
                args.push_back(arg);
                if (!position.empty()) continue;
                if (p.find("@builtin(position)") != std::string::npos) {
                    position = arg;
                } else if (const std::string field = positionFieldOf(fragment, trimmed(p.substr(colon + 1))); !field.empty()) {
                    position = arg + "." + field;
                }
            }
        }
    }
    std::string call = std::string(kAuthor) + "(";
    for (usize i = 0; i < args.size(); ++i) call += (i ? ", " : "") + args[i];
    call += ")";
    std::string wrapperParams = params;
    if ((softClip || coverageSamples != 0) && position.empty()) {
        // No parameter of the author's carries the position: the wrapper takes it for itself.
        wrapperParams = trimmed(params).empty() ? "@builtin(position) es_frag_pos : vec4f"
                                                : params + ", @builtin(position) es_frag_pos : vec4f";
        position = "es_frag_pos";
    }
    // What a colour becomes: premultiplied, then faded (the whole of a premultiplied one, the coverage of a straight one).
    const auto finish = [&](const std::string& c) {
        std::string lines;
        if (premultiply) lines += "    " + c + " = vec4f(" + c + ".rgb * " + c + ".a, " + c + ".a);\n";
        if (softClip) {
            lines += premultiply ? "    " + c + " = " + c + " * es_softClip(" + position + ".xy);\n"
                                 : "    " + c + " = vec4f(" + c + ".rgb, " + c + ".a * es_softClip(" + position + ".xy));\n";
        }
        return lines;
    };
    // What it returns: a colour at location 0, or a struct with one there.
    std::string returnType = ret;
    if (const usize space = ret.rfind(' '); space != std::string::npos && ret[0] == '@') returnType = trimmed(ret.substr(space));
    const auto maskCode = [&](const std::string& colour) {
        if (coverageSamples == 0) return std::string{};
        return "    let samples = " + std::to_string(coverageSamples) + "u;\n"
            "    let count = u32(clamp(" + colour + ".a, 0.0, 1.0) * f32(samples) + 0.5);\n"
            "    let valid = 0xffffffffu >> (32u - samples);\n"
            "    var mask = valid;\n"
            "    if (count < samples) {\n"
            "        let bits = (1u << count) - 1u;\n"
            "        let rotation = (u32(" + position + ".x) + 2u * u32(" + position + ".y)) % samples;\n"
            "        mask = bits;\n"
            "        if (rotation != 0u) { mask = ((bits << rotation) | (bits >> (samples - rotation))) & valid; }\n"
            "    }\n"
            "    " + colour + " = vec4f(" + colour + ".rgb, 1.0);\n";
    };
    std::string tail;
    std::string resultDecl;
    if (returnType == "vec4f" || returnType == "vec4<f32>") {
        tail = "    var c = " + call + ";\n" + finish("c");
        if (coverageSamples != 0) {
            resultDecl = "@location(0) color : vec4f,";
            tail += maskCode("c") + "    return EsCoverageOutput(c, mask);\n";
        } else tail += "    return c;\n";
    } else {
        const usize decl = fragment.find("struct " + returnType);
        const usize open2 = decl == std::string::npos ? std::string::npos : fragment.find('{', decl);
        const usize close2 = open2 == std::string::npos ? std::string::npos : fragment.find('}', open2);
        const usize loc = open2 == std::string::npos ? std::string::npos : fragment.find("@location(0)", open2);
        if (loc == std::string::npos || loc > close2) return "";
        const usize colon = fragment.find(':', loc);
        const std::string field = trimmed(fragment.substr(loc + 12, colon - loc - 12));
        if (field.empty()) return "";
        tail = "    var o = " + call + ";\n" + finish("o." + field);
        if (coverageSamples != 0) {
            resultDecl = trimmed(fragment.substr(open2 + 1, close2 - open2 - 1));
            if (resultDecl.find("@builtin(sample_mask)") != std::string::npos) return "";
            if (resultDecl.back() != ',') resultDecl += ',';
            tail += maskCode("o." + field) + "    return EsCoverageOutput(";
            for (const auto& member : splitFeatures(withoutAttributes(resultDecl))) {
                const auto end = member.find(':');
                if (end == std::string::npos) return "";
                tail += "o." + trimmed(member.substr(0, end)) + ", ";
            }
            tail += "mask);\n";
        } else tail += "    return o;\n";
    }
    std::string src = fragment;
    // The author's entry, renamed and no longer the stage's: an ordinary function, so its parameters and its result lose the
    // stage attributes only an entry point may carry.
    src.replace(attr, body - attr, "fn " + std::string(kAuthor) + "(" + withoutAttributes(params) + ") -> " +
                                       trimmed(withoutAttributes(ret)) + " ");
    if (softClip) src += std::string("\n") + kSoftClipWgsl;
    if (!resultDecl.empty()) src += "\nstruct EsCoverageOutput { " + resultDecl + " @builtin(sample_mask) mask : u32 };\n";
    src += "\n@fragment fn " + name + "(" + wrapperParams + ") -> "
        + (resultDecl.empty() ? ret : "EsCoverageOutput") + " {\n" + tail + "}\n";
    return src;
}

std::vector<std::string> ShaderParser::splitFeatures(const std::string& csv) {
    std::vector<std::string> features;
    for (usize start = 0; start <= csv.size();) {
        const usize comma = csv.find(',', start);
        const usize end = comma == std::string::npos ? csv.size() : comma;
        const std::string f = trim(csv.substr(start, end - start));
        if (!f.empty()) features.push_back(f);
        if (comma == std::string::npos) break;
        start = comma + 1;
    }
    return features;
}

namespace {

usize wordCount(const std::string& text, const std::string& word) {
    usize n = 0;
    for (usize at = text.find(word); at != std::string::npos; at = text.find(word, at + word.size())) {
        const bool before = at > 0 && (std::isalnum(static_cast<unsigned char>(text[at - 1])) || text[at - 1] == '_');
        const usize end = at + word.size();
        const bool after = end < text.size() && (std::isalnum(static_cast<unsigned char>(text[end])) || text[end] == '_');
        if (!before && !after) ++n;
    }
    return n;
}

std::string withoutDefines(std::string text, const std::vector<std::string>& names) {
    for (const auto& name : names) {
        const std::string line = "#define " + name + " 1\n";
        if (const usize at = text.find(line); at != std::string::npos) text.erase(at, line.size());
    }
    return text;
}

}  // namespace

std::vector<std::string> ShaderParser::featuresRead(const ParsedShader& parsed,
                                                    const std::vector<std::string>& features,
                                                    ShaderTargetLanguage target) {
    if (target != ShaderTargetLanguage::GLSL_ES300 || !parsed.valid) return features;
    const std::string vertex = assembleStage(parsed, ShaderStage::Vertex, "", features, target);
    const std::string fragment = assembleStage(parsed, ShaderStage::Fragment, "", features, target);
    std::vector<std::string> kept, dropped;
    for (const auto& f : features) {
        const usize defines = wordCount(vertex, "#define " + f) + wordCount(fragment, "#define " + f);
        (wordCount(vertex, f) + wordCount(fragment, f) > defines ? kept : dropped).push_back(f);
    }
    if (dropped.empty()) return features;
    if (assembleStage(parsed, ShaderStage::Vertex, "", kept, target) != withoutDefines(vertex, dropped)
        || assembleStage(parsed, ShaderStage::Fragment, "", kept, target) != withoutDefines(fragment, dropped)) {
        return features;
    }
    return kept;
}

namespace {

u32 countNewlines(const std::string& s) {
    u32 n = 0;
    for (char c : s) {
        if (c == '\n') ++n;
    }
    return n;
}

const char* glslTypeName(ShaderPropertyType t) {
    switch (t) {
        case ShaderPropertyType::Float: return "float";
        case ShaderPropertyType::Vec2:  return "vec2";
        case ShaderPropertyType::Vec3:  return "vec3";
        case ShaderPropertyType::Vec4:
        case ShaderPropertyType::Color: return "vec4";
        case ShaderPropertyType::Int:   return "int";
        default:                        return "float";
    }
}

// =============================================================================
// WGSL emission — the injected headers' twins. Uniform blocks keep their GLSL
// member names behind short block vars, so a body ports mechanically:
// u_time -> tc.u_time, u_progress -> mc.u_progress, u_lights -> lc.u_lights.
// WGSL's uniform address-space layout equals std140 member-for-member for the
// param type set (f32/i32 align 4, vec2 8, vec3/vec4 16), so MaterialConstants
// offsets computed by computeMaterialLayout hold for both languages.
// =============================================================================

const char* wgslTypeName(ShaderPropertyType t) {
    switch (t) {
        case ShaderPropertyType::Float: return "f32";
        case ShaderPropertyType::Vec2:  return "vec2f";
        case ShaderPropertyType::Vec3:  return "vec3f";
        case ShaderPropertyType::Vec4:
        case ShaderPropertyType::Color: return "vec4f";
        case ShaderPropertyType::Int:   return "i32";
        default:                        return "f32";
    }
}

// Engine-owned frame block (u_time / u_viewport), binding 3 — the GLSL
// kTimeHeader's twin. Injected into every WGSL stage; the device's explicit
// layouts make a declared-but-unused block legal, same as GL.
const char* kFrameHeaderWGSL =
    "fn viewDirection(worldPos : vec3f) -> vec3f {\n"
    "    if (frame.camera.w > 0.5) { return normalize(frame.camera.xyz - worldPos); }\n"
    "    return frame.camera.xyz;\n"
    "}\n"
    "fn distanceToEye(worldPos : vec3f) -> f32 {\n"
    "    if (frame.camera.w > 0.5) { return length(worldPos - frame.camera.xyz); }\n"
    "    return -dot(worldPos, frame.camera.xyz);\n"
    "}\n"
    "fn sceneUv(worldPos : vec3f) -> vec2f {\n"
    "    let clip = frame.projection * vec4f(worldPos, 1.0);\n"
    "    let w = max(clip.w, 1e-4);\n"
    "    return clamp(clip.xy / w * 0.5 + 0.5, vec2f(0.001), vec2f(0.999));\n"
    "}\n"
    "const ES_SCENE_DISTANCE_SCALE : f32 = 65536.0;\n"
    "fn sceneDistanceBase(halves : vec2f) -> f32 {\n"
    "    return select(halves.y * ES_SCENE_DISTANCE_SCALE, halves.x, abs(halves.x) < 65000.0);\n"
    "}\n"
    "fn packSceneDistance(eyeDistance : f32) -> vec4f {\n"
    "    let distance = clamp(eyeDistance, -65504.0 * ES_SCENE_DISTANCE_SCALE, 65504.0 * ES_SCENE_DISTANCE_SCALE);\n"
    "    let halves = unpack2x16float(pack2x16float(clamp(vec2f(distance, distance / ES_SCENE_DISTANCE_SCALE), vec2f(-65504.0), vec2f(65504.0))));\n"
    "    let base = sceneDistanceBase(halves);\n"
    "    return vec4f(halves.x, 0.0, halves.y, 0.5 + (distance - base) / (max(abs(base), 1.0) / 256.0));\n"
    "}\n"
    "fn sceneDistance(texel : vec4f) -> f32 {\n"
    "    let base = sceneDistanceBase(texel.rb);\n"
    "    return base + (texel.a - 0.5) * (max(abs(base), 1.0) / 256.0);\n"
    "}\n";

const char* kTimeHeaderWGSL =
    "struct TimeConstants { u_time : vec4f, u_viewport : vec4f, u_quality : vec4f, u_shadowTaps : array<vec4f, 61> };\n"
    "@group(0) @binding(3) var<uniform> tc : TimeConstants;\n";

// The batch texture contract for fragment-only 2D twins: u_textures[8]
// de-combined into texture_2d t0..t7 (bindings 0..7) + samplers s0..s7
// (bindings 8..15) — the group-1 convention (WebGPUMappings). Bodies sample
// `textureSampleLevel(t0, s0, uv, 0.0)` where GLSL reads u_textures[0].
/**
 * The `tN` / `sN` bindings a stage NAMES and has not declared for itself. The engine
 * owns what `tN` means, so it completes the set rather than asking a twin to repeat the
 * convention — an unresolved name is an invalid pipeline that mentions no shader. An
 * already-declared unit is left alone, so a cooked twin assembles unchanged.
 */
std::string wgslReachedTextureDecls(const std::string& header, const std::string& body, bool postProcess) {
    // The engine's header and the shader's body are scanned apart: a body that names a local of its own `s2` (a terrain's third
    // layer) would otherwise take the header's shadow sampler `s2` for a local too, and leave it undeclared.
    u32 reachedTex = 0;
    u32 reachedSam = 0;
    scanWGSLReachedUnits(header.c_str(), reachedTex, reachedSam);
    u32 bodyTex = 0;
    u32 bodySam = 0;
    scanWGSLReachedUnits(body.c_str(), bodyTex, bodySam);
    reachedTex |= bodyTex;
    reachedSam |= bodySam;
    const u64 declared = scanWGSLBindingMask(header.c_str(), 1) | scanWGSLBindingMask(body.c_str(), 1);
    std::string src;
    for (u32 unit = 0; unit < WGSL_MAX_TEXTURE_UNITS; ++unit) {
        const std::string n = std::to_string(unit);
        if ((reachedTex & (1u << unit)) != 0
            && (declared & (u64{1} << textureBindingForUnit(unit))) == 0) {
            // A fullscreen pass reads the scene's DEPTH at the top engine unit, and a
            // depth texture is its own WGSL type with no sampler under it.
            src += "@group(1) @binding(" + std::to_string(textureBindingForUnit(unit)) + ") var t" + n
                 + (postProcess && unit == kSceneDepthUnit ? " : texture_depth_2d;\n"
                                                           : " : texture_2d<f32>;\n");
        }
        if ((reachedSam & (1u << unit)) != 0
            && (declared & (u64{1} << samplerBindingForUnit(unit))) == 0) {
            src += "@group(1) @binding(" + std::to_string(samplerBindingForUnit(unit)) + ") var s" + n
                 + " : sampler;\n";
        }
    }
    return src;
}

// #pragma param texture uniforms: material units (>= 8) take the unit→binding
// convention in rhi/WgslBindings.hpp, and the sampler rides the param's own name with
// an _s suffix: textureSampleLevel(u_mask, u_mask_s, uv, 0.0).
//
// The sampler is declared only for a texture the stage samples through it. A texture read with textureLoad alone has
// no sampler to bind, and that is what lets a 32-bit float one (the motion pass's) be its binding: a float32 texture
// cannot be filtered, and a layout that pairs it with a filtering sampler is refused by the device.
std::string wgslMaterialTextureDecls(const ParsedShader& parsed, const std::string& body, const std::string* only = nullptr) {
    std::string src;
    const u64 declared = scanWGSLBindingMask(body.c_str(), 1);
    for (const auto& p : parsed.properties) {
        if (!p.fromParam || p.type != ShaderPropertyType::Texture || p.textureUnit < 0) continue;
        if (only && only->find(p.name) == std::string::npos) continue;
        const u32 unit = static_cast<u32>(p.textureUnit);
        if ((declared & (u64{1} << textureBindingForUnit(unit))) == 0) src += "@group(1) @binding(" + std::to_string(textureBindingForUnit(unit)) + ") var " + p.name +
               (p.layered ? " : texture_2d_array<f32>;\n" : " : texture_2d<f32>;\n");
        if (body.find(p.name + "_s") == std::string::npos || (declared & (u64{1} << samplerBindingForUnit(unit))) != 0) continue;
        src += "@group(1) @binding(" + std::to_string(samplerBindingForUnit(unit)) + ") var " + p.name +
               "_s : sampler;\n";
    }
    return src;
}

// Lit injection twin: LightConstants (binding 2) + the lighting/shadow
// helpers, ported line for line from the GLSL kLitHeader. Array strides
// (Light = 64 bytes, vec4f = 16) satisfy WGSL's uniform layout rules, so the
// block matches renderer/LightConstants.hpp on both backends. sampleNormal
// takes the de-combined texture+sampler pair and samples mip 0 explicitly,
// keeping calls legal in non-uniform control flow.
const char* kColorHelpersWGSL = R"(fn srgbToLinear(c : vec3f) -> vec3f {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3f(2.4)), step(vec3f(0.04045), c));
}
fn linearToSrgb(c : vec3f) -> vec3f {
    return mix(c * 12.92, 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, step(vec3f(0.0031308), c));
}
fn acesFilmic(color : vec3f) -> vec3f {
    let x = max(color, vec3f(0.0));
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
fn pbrNeutral(color : vec3f) -> vec3f {
    let startCompression = 0.8 - 0.04;
    let desaturation = 0.15;
    var c = max(color, vec3f(0.0));
    let x = min(c.r, min(c.g, c.b));
    var offset = 0.04;
    if (x < 0.08) { offset = x - 6.25 * x * x; }
    c = c - vec3f(offset);
    let peak = max(c.r, max(c.g, c.b));
    if (peak < startCompression) { return c; }
    let d = 1.0 - startCompression;
    let newPeak = 1.0 - d * d / (peak + d - startCompression);
    c = c * (newPeak / peak);
    let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
    return mix(c, vec3f(newPeak), g);
}
)";

// Lit materials and lit fullscreen passes read the same packed light block and shadow atlas.
const char* kLightConstantsWGSL = R"(struct Light { posDir : vec4f, color : vec4f, spot : vec4f, shadow : vec4f, shadowMap : vec4f, falloff : vec4f };
struct LightConstants {
    u_ambient : vec4f,
    u_lights : array<Light, 16>,
    u_mask2DRect : vec4f,
    u_shadowMatrix : array<mat4x4f, 16>,
    u_shadowTile : array<vec4f, 16>,
    u_shadowParams : vec4f,
    u_envIrradiance : array<vec4f, 9>,
    u_envParams : vec4f,
    u_envTint : vec4f,
    u_reflParams : vec4f,
    u_reflBox : array<vec4f, 30>,
    u_bakedTint : vec4f,
    tiledLights : array<Light, 96>,
    tileMask : array<vec4u, 192>,
    tileInfo : vec4f,
    u_ambientGround : vec4f,
    u_tileView : mat4x4f,
    u_waterRect : vec4f,
    u_waterDepth : vec4f,
    u_waterSun : vec4f,
    u_shadowProjection : array<vec4f, 16>,
    u_waterPatternPhase : vec4f,
};
@group(0) @binding(2) var<uniform> lc : LightConstants;
)";

const char* kShadowCascadeWeightWGSL = R"(fn shadowCascadeWeight(t : i32, proj : vec3f, uv : vec2f) -> f32 {
    let projection = lc.u_shadowProjection[t];
    if (projection.w < 0.5) { return 1.0; }
    // Measure the nearest edge in tile texels, converting depth to the tile's XY scale.
    let texels = lc.u_shadowTile[t].z / lc.u_shadowParams.y;
    let xy = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)) * texels;
    let z = min(proj.z, 1.0 - proj.z) * projection.x / (2.0 * max(projection.y, 1e-9));
    return smoothstep(0.0, min(12.0, 0.12 * texels), min(xy, z));
}
)";

const char* kCloudShadowWGSL = R"(fn cloudShadow3D(worldPos : vec3f, t : i32) -> f32 {
    let lookup = lc.u_shadowMatrix[t];
    let point = (lookup * vec4f(worldPos, 1.0)).xyz;
    let uv = point.xy * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return 1.0; }
    // The view owns the visible edge. The atlas covers extra space so the
    // shadow can fade at the same place before and after an atlas swap.
    let coverage = lc.u_shadowProjection[t];
    let fromCenter = abs(point.xy - coverage.xy);
    let distance = max(fromCenter.x, fromCenter.y);
    if (distance >= coverage.z) { return 1.0; }
    let weight = 1.0 - smoothstep(coverage.z * 0.875, coverage.z, distance);
    let bounds = vec4f(lookup[0].w, lookup[1].w, lookup[2].w, lookup[3].w);
    let layered = bounds.y > bounds.x;
    if (layered && point.z >= max(bounds.y, bounds.w)) { return 1.0; }
    let rect = lc.u_shadowTile[t];
    let texel = lc.u_shadowParams.y;
    let p = (rect.xy + uv * rect.z) / texel - 0.5;
    let f = fract(p);
    let at = (floor(p) + 0.5) * texel;
    let lo = rect.xy + texel * 0.5;
    let hi = rect.xy + rect.z - texel * 0.5;
    let a = textureSampleLevel(t2, s2, clamp(at, lo, hi), 0.0);
    let b = textureSampleLevel(t2, s2, clamp(at + vec2f(texel, 0.0), lo, hi), 0.0);
    let c = textureSampleLevel(t2, s2, clamp(at + vec2f(0.0, texel), lo, hi), 0.0);
    let d = textureSampleLevel(t2, s2, clamp(at + vec2f(texel), lo, hi), 0.0);
    let shadow = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    if (!layered || point.z <= min(bounds.x, bounds.z)) { return mix(1.0, shadow.a, weight); }
    let above = clamp((bounds.yw - point.z) / max(bounds.yw - bounds.xz, vec2f(1e-5)), vec2f(0.0), vec2f(1.0));
    let transmit = pow(max(shadow.rg, vec2f(1.0 / 255.0)), above);
    return 1.0 - weight * shadow.b * (1.0 - transmit.x * transmit.y);
}
)";

// Fullscreen effects read the directional light selected by the frame.
const char* kPostLightHeaderWGSL = R"(fn unpackDepth(c : vec3f) -> f32 {
    return dot(c, vec3f(1.0, 1.0 / 255.0, 1.0 / 65025.0));
}
// The first directional light that shines: xyz = where it stands in the sky, w = 1 (0 = none),
// color = its colour and strength, tiles = x first atlas tile, y how many.
struct Sun { dir : vec4f, color : vec4f, tiles : vec2i };
fn findSun() -> Sun {
    var s : Sun;
    s.dir = vec4f(0.0);
    s.color = vec4f(0.0);
    s.tiles = vec2i(0, 0);
    let slot = i32(lc.u_shadowParams.z) - 1;
    if (slot >= 0) {
        let l = lc.u_lights[slot];
        s.dir = vec4f(-normalize(vec3f(l.posDir.x, l.posDir.y, l.posDir.w)), 1.0);
        s.color = l.color;
        s.tiles = vec2i(i32(l.shadowMap.x), i32(l.shadowMap.y % 8.0));
    }
    return s;
}
)";

// One depth tap per contributing cascade for lightweight directional shadow queries.
const char* kSunVisibilityWGSL = R"(
fn sunVisibilityWithBias(worldPos : vec3f, first : i32, count : i32, bias : f32) -> f32 {
    if (lc.u_shadowParams.x < 0.5 || count <= 0) { return 1.0; }
    var obscured = 0.0;
    var remaining = 1.0;
    for (var k = 0; k < 16; k++) {
        if (k >= count) { break; }
        let t = first + k;
        let m = lc.u_shadowMatrix[t];
        let c = m * vec4f(worldPos, 1.0);
        if (c.w <= 0.0) { continue; }
        let proj = c.xyz / c.w;
        let uv = proj.xy * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || proj.z < 0.0 || proj.z > 1.0) { continue; }
        let rect = lc.u_shadowTile[t];
        let at = rect.xy + uv * rect.z;
        let lo = rect.xy + lc.u_shadowParams.y * 0.5;
        let hi = rect.xy + rect.z - lc.u_shadowParams.y * 0.5;
        let d = unpackDepth(textureSampleLevel(t2, s2, clamp(at, lo, hi), 0.0).rgb);
        let share = shadowCascadeWeight(t, proj, uv);
        obscured += remaining * share * select(0.0, 1.0, d < clamp(proj.z * 0.5 + 0.5, 0.0, 1.0) - bias);
        if (share >= 1.0) { break; }
        remaining *= 1.0 - share;
    }
    return 1.0 - obscured;
}
fn sunVisibility(worldPos : vec3f, first : i32, count : i32) -> f32 {
    return sunVisibilityWithBias(worldPos, first, count, 0.0025);
}
fn sunVisibilityInMedium(worldPos : vec3f, first : i32, count : i32) -> f32 {
    return sunVisibilityWithBias(worldPos, first, count, 2.0 / 16581375.0);
}
)";

const char* kLitHeaderWGSL = R"(struct ProbeConstants { u_probeIrradiance : array<vec4f, 1000>, u_probeTail : vec4f };
@group(0) @binding(7) var<uniform> pc : ProbeConstants;
// The frame's screen layers on unit 17 (see the GLSL twin): loaded texel for texel, so no sampler binds under it.
@group(1) @binding(34) var t17 : texture_2d_array<f32>;
fn frameScreenTexel(uv : vec2f, layer : i32) -> vec4f {
    let size = vec2i(textureDimensions(t17, 0));
    let t = clamp(vec2i(uv * vec2f(size)), vec2i(0), size - vec2i(1));
    return textureLoad(t17, t, layer, 0);
}
// The screen-space ambient occlusion at a lit point (see the GLSL twin).
fn screenOcclusion(worldPos : vec3f) -> f32 {
    if (frame.raster.z < 0.5) { return 1.0; }
    let clip = frame.projection * vec4f(worldPos, 1.0);
    if (clip.w <= 0.0) { return 1.0; }
    return frameScreenTexel(clip.xy / clip.w * 0.5 + 0.5, i32(frame.raster.z) - 1).r;
}
#ifdef ES_SURFACE_3D
#ifndef MESH_LIGHTMAP
// The frame's probe atlas, a volume of bricks read per pixel, on the bake's unit: only resident 3D surfaces carry probe runs,
// and a variant reading a bake has that unit's 2D atlas instead.
@group(1) @binding(5) var t5 : texture_3d<f32>;
@group(1) @binding(13) var s5 : sampler;
#endif
#endif
struct PlanarConstants { planarProjection : mat4x4f, planarParams : vec4f };
@group(0) @binding(9) var<uniform> planar : PlanarConstants;
// Which run of that block this fragment's instance reads. WGSL has no module
// varying, so the entry point hands it over — the GLSL twin reads the varying
// straight, which is the one place the two stages differ in shape.
var<private> g_probeSlot : f32 = 0.0;
// Set by a hair shader before it lights: how much of the light a layer of strands takes, per world unit along it (0 = a surface, a hard compare).
var<private> g_hairShadow : f32 = 0.0;
// Set by a shader that lights a surface the sun seldom shadows (the sea) before it lights: the shadow is read as an edge a source with no size
// throws, nine taps, and not as the penumbra of the sun's size, a search and a filter of up to sixty-four.
var<private> g_shadowHard : f32 = 0.0;
// The GLSL twin's v_lightmap, handed over by the entry point like the slot above.
var<private> g_lightmap : vec3f = vec3f(0.0);
// Where the surface being lit stands, for a volume read per pixel: set by whatever lights it (the BRDF, envRadiance).
var<private> g_probePos : vec3f = vec3f(0.0);
// The mesh's own tangent frame, handed over by the entry point like the slot above; zero where the shader never sets it, which
// is what sends perturbNormal back to deriving a frame per pixel.
var<private> g_worldTangent : vec4f = vec4f(0.0);
fn packDepth(d : f32) -> vec3f {
    let enc = fract(d * vec3f(1.0, 255.0, 65025.0));
    return enc - enc.yzz * vec3f(1.0 / 255.0, 1.0 / 255.0, 0.0);
}
fn unpackDepth(c : vec3f) -> f32 {
    return dot(c, vec3f(1.0, 1.0 / 255.0, 1.0 / 65025.0));
}
fn stepFor(texel : f32, slope : f32, reach : f32) -> f32 {
    // How far toward the light a lookup has to ask from: one texel of doubt about where
    // the map sampled this surface, plus whatever `reach` texels of it are worth at the
    // angle it stands.
    return texel * (1.5 * (1.0 + slope) + reach * slope);
}
fn shadowDepth(m : mat4x4f, p : vec3f) -> f32 {
    let c = m * vec4f(p, 1.0);
    return clamp(c.z / max(c.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);
}
fn shadowTap(at : vec2f, lo : vec2f, hi : vec2f, here : f32) -> f32 {
#ifdef ES_RECEIVE_SHADOW
    // A tap that leaves its tile reads another map entirely — a neighbouring cube face,
    // which is the least related depth in the atlas.
    let d = unpackDepth(textureSampleLevel(t2, s2, clamp(at, lo, hi), 0.0).rgb);
    return select(1.0, 0.0, d < here);
#else
    // The map's sampler is only declared where a shader receives one.
    return 1.0;
#endif
}
fn diskTap(i : i32, n : i32, radius : f32) -> vec2f {
    // A spiral, not a table: the golden angle spreads any number of taps evenly over a
    // disc, so the pattern follows the count instead of being pasted in beside it.
    let a = f32(i) * 2.3999632;
    // Turned over in v for the reason the tile's rect is: an offset in texture space
    // follows the axis the texture is sampled along, and this backend's runs the other
    // way. A spiral is not its own mirror, so without this the two average other points.
    return radius * sqrt((f32(i) + 0.5) / f32(n)) * vec2f(cos(a), -sin(a));
}
// The same spiral turned by `spin` radians: a disc wider than the taps can cover without gaps between them bands where the same spiral
// lands on every pixel, and turning it by an angle that differs from one point of the surface to the next makes that grain instead.
fn diskTapSpun(i : i32, n : i32, radius : f32, spin : f32) -> vec2f {
    let a = f32(i) * 2.3999632 + spin;
    return radius * sqrt((f32(i) + 0.5) / f32(n)) * vec2f(cos(a), -sin(a));
}
// A turn for the spiral, fixed to the point of the surface (so it does not crawl as the camera moves).
fn shadowSpin(worldPos : vec3f) -> f32 {
    return 6.2831853 * fract(sin(dot(worldPos, vec3f(12.9898, 78.233, 37.719))) * 43758.5453);
}
// One edge, as smooth as the map allows: a tent over the 3x3 texels around the point, weighted by where it falls among them.
// Equal weights step at every texel and the map's grid shows along the edge; a 2x2 still stair-steps it.
fn shadowTent(at0 : vec2f, lo : vec2f, hi : vec2f, depth : f32) -> f32 {
    let texelUv = lc.u_shadowParams.y;
    let f = at0 / texelUv - 1.0;
    let c = (floor(f) + 0.5) * texelUv;
    let t = fract(f);
    let wx = array<f32, 3>((1.0 - t.x) * 0.5, 0.5, t.x * 0.5);
    let wy = array<f32, 3>((1.0 - t.y) * 0.5, 0.5, t.y * 0.5);
    var lit = 0.0;
    for (var y = 0; y < 3; y++) {
        for (var x = 0; x < 3; x++) {
            lit += wx[x] * wy[y] * shadowTap(c + vec2f(f32(x), f32(y)) * texelUv, lo, hi, depth);
        }
    }
    return lit;
}
)"
// Split again for the same cap; the WGSL is unchanged.
R"(// Filter one shadow tile. See the GLSL twin.
#ifdef ES_RECEIVE_SHADOW
fn sampleShadowTile3D(t : i32, m : mat4x4f, lcp : vec4f, proj : vec3f, worldPos : vec3f,
                      N : vec3f, L : vec3f, source : vec2f, NoL : f32) -> f32 {
    let rect = lc.u_shadowTile[t];
    let biasTexels = floor(rect.w);
    let bias = vec2f(biasTexels * (1.0 / 64.0), rect.w - biasTexels);
    let slope = sqrt(1.0 - NoL * NoL) / max(NoL, bias.y);
    // One texel of this tile in WORLD units where this fragment stands: the matrix's
    // x scale is clip per world, w how far away this is (1 where the map has no eye),
    // and the rect over one atlas texel how many texels the square holds.
    let projection = lc.u_shadowProjection[t];
    let texel = 2.0 * lcp.w / projection.x;
    // A step in world units toward the light, not a shifted answer, so one expression serves a cascade and a cone - but only as far
    // as a slope of 1.2 asks, the rest of the clearance along the normal: all of it toward the light is eleven texels on a wall the
    // sun grazes, further than a ceiling is thick where a texel is coarse, and the wall's top came out lit.
    let lean = min(slope, 1.2);
    let biasStep = texel * bias.x;
    let aside = worldPos + N * (biasStep * max(sqrt(1.0 - NoL * NoL) - lean * NoL, 0.0));
    let lcq = m * vec4f(aside, 1.0);
    let uvq = lcq.xy / max(lcq.w, 1e-6) * 0.5 + 0.5;
    let here = shadowDepth(m, aside + L * (biasStep * (1.0 + lean)));
    let at0 = rect.xy + uvq * rect.z;
    let lo = rect.xy + lc.u_shadowParams.y * 0.5;
    let hi = rect.xy + rect.z - lc.u_shadowParams.y * 0.5;
    // How wide the source is in the unit this map measures depth in: world units
    // where its w varies with position, so it has an eye to measure them from, and
    // the tangent of the angle it subtends where its w is 1 everywhere.
    let hasEye = projection.z > 0.5;
    let src = select(source.y, source.x, hasEye);
#ifndef ES_LIGHT_DIRECT
    // Hair: layers of strand cards a few millimetres apart are not a wall. The light left after a depth of them falls off with that depth, from the
    // nearest card (what the map holds) to this one, the way a deep shadow map reads it. A blocker within a couple of texels toward the light is
    // this card's own surface and does not count.
    if (g_hairShadow > 0.0) {
        let reachHair = shadowDepth(m, worldPos + L * stepFor(texel, slope, 2.0));
        var sumHair = 0.0;
        var hitsHair = 0.0;
        for (var i = 0; i < 8; i++) {
            let at = clamp(at0 + diskTap(i, 8, 2.0) * lc.u_shadowParams.y, lo, hi);
            let d = unpackDepth(textureSampleLevel(t2, s2, at, 0.0).rgb);
            if (d < reachHair) { sumHair += d; hitsHair += 1.0; }
        }
        if (hitsHair < 0.5) { return 1.0; }
        let Ah = projection.y;
        let zbh = 2.0 * (sumHair / hitsHair) - 1.0;
        var spanHair = (proj.z - zbh) / max(Ah, 1e-9);
        if (hasEye) { spanHair = lcp.w - lcp.w * (Ah - proj.z) / max(Ah - zbh, 1e-6); }
        return mix(1.0, exp(-g_hairShadow * max(spanHair, 0.0)), hitsHair * 0.125);
    }
#endif
    // A source with no size throws one edge.
#ifdef ES_LIGHT_DIRECT
    return shadowTent(at0, lo, hi, here);
#else
    if (src <= 0.0 || g_shadowHard > 0.5) {
        return shadowTent(at0, lo, hi, here);
    }
    // What blocks this fragment, over the whole disc an edge can reach across — and
    // against a depth that forgives that reach, since a tap r texels away lands r
    // texels along the surface and a one-texel bias would call the slope a blocker.
    // Each tap forgives as far as it stands from the point: a disc this wide forgiven as a whole would let a blocker touching the
    // surface (a box on a floor) through as lit for a hand's width round its foot.
    let spin = shadowSpin(worldPos);
    let turn = vec2f(cos(spin), sin(spin));
    // See the GLSL twin: the matrix is applied to the direction once, and each tap moves the clip position along it.
    let toLight = m * vec4f(L, 0.0);
    // The taps are round the moved point: the same step as it took, and what each tap's own distance is worth.
    let stepBase = biasStep * (1.0 + lean);
    let stepPer = texel * slope;
    var sum = 0.0;
    var hits = 0.0;
    // See the GLSL twin: round the point itself, the nine texels a tent weighs, read once and kept; then the sparse wide disc.
    let texelUv = lc.u_shadowParams.y;
    let tf = at0 / texelUv - 1.0;
    let tc0 = (floor(tf) + 0.5) * texelUv;
    let tt = fract(tf);
    let twx = array<f32, 3>((1.0 - tt.x) * 0.5, 0.5, tt.x * 0.5);
    let twy = array<f32, 3>((1.0 - tt.y) * 0.5, 0.5, tt.y * 0.5);
    var nearD : array<f32, 9>;
    var tentHere = 0.0;
    for (var j = 0; j < 9; j++) {
        let y = j / 3;
        let x = j - y * 3;
        let at = clamp(tc0 + vec2f(f32(x), f32(y)) * texelUv, lo, hi);
        let d = unpackDepth(textureSampleLevel(t2, s2, at, 0.0).rgb);
        nearD[j] = d;
        tentHere += twx[x] * twy[y] * select(1.0, 0.0, d < here);
        let cr = lcq + toLight * (stepBase + max(length(at - at0) / texelUv, 1.0) * stepPer);
        let reach = clamp(cr.z / max(cr.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);
        let hit = select(0.0, 1.0, d < reach);
        sum += d * hit;
        hits += hit;
    }
    let fewBlockers = tc.u_quality.y > 0.0 && tc.u_quality.y < 12.0;
    let disc = select(24.0, max(tc.u_quality.w, 0.5), tc.u_quality.w > 0.0);
    let discTaps = select(16, 8, fewBlockers);
    let spiralAt = select(13, 5, fewBlockers);
    for (var n = 0; n < discTaps; n++) {
        let tap = tc.u_shadowTaps[spiralAt + n].xyz;
        let off = disc * vec2f(tap.x * turn.x - tap.y * turn.y, tap.x * turn.y + tap.y * turn.x);
        let at = clamp(at0 + off * lc.u_shadowParams.y, lo, hi);
        let d = unpackDepth(textureSampleLevel(t2, s2, at, 0.0).rgb);
        let cr = lcq + toLight * (stepBase + max(tap.z * disc, 1.0) * stepPer);
        let reach = clamp(cr.z / max(cr.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);
        let hit = select(0.0, 1.0, d < reach);
        sum += d * hit;
        hits += hit;
    }
    if (hits < 0.5) { return tentHere; }
    if (hits > select(24.5, 16.5, fewBlockers)) { return 0.0; }
    // How far the receiver stands beyond what blocks it, and how far from the light
    // that blocker is. A is the length of the map's depth row, and each kind of map
    // inverts its own with it: hyperbolic where it has an eye, linear where w is 1.
    let A = projection.y;
    let zb = 2.0 * (sum / hits) - 1.0;
    var dbw = 1.0;
    var span = (proj.z - zb) / max(A, 1e-9);
    if (hasEye) {
        dbw = lcp.w * (A - proj.z) / max(A - zb, 1e-6);
        span = lcp.w - dbw;
    }
    // A source subtending src/dbw at the blocker throws that much penumbra across the
    // span beyond it — which is why a shadow hardens as its caster nears what it
    // falls on, and why a sun's angle and a lamp's size are the same expression.
    let radius = clamp(src * span / max(dbw * texel, 1e-4), 0.5, disc);
    let wide = shadowDepth(m, aside + L * (biasStep * (1.0 + lean) + texel * radius * slope));
    // See the GLSL twin: a penumbra narrower than the map can draw is one edge, drawn as a sizeless source's is.
    let narrow = 1.0 - clamp(radius - 1.5, 0.0, 1.0);
    var tentWide = 0.0;
    if (narrow > 0.0) {
        for (var j = 0; j < 9; j++) {
            let y = j / 3;
            tentWide += twx[j - y * 3] * twy[y] * select(1.0, 0.0, nearD[j] < wide);
        }
    }
    if (narrow >= 1.0) { return tentWide; }
    var soft = 0.0;
    let few = tc.u_quality.z > 0.0 && tc.u_quality.z < 12.0;
    let some = !few && (radius < 4.0 || (tc.u_quality.z > 0.0 && tc.u_quality.z < 24.0));
    let softTaps = select(select(32, 16, some), 8, few);
    let softAt = select(select(29, 13, some), 5, few);
    for (var n = 0; n < softTaps; n++) {
        let p = tc.u_shadowTaps[softAt + n].xy;
        let off = radius * vec2f(p.x * turn.x - p.y * turn.y, p.x * turn.y + p.y * turn.x);
        soft += shadowTap(at0 + off * lc.u_shadowParams.y, lo, hi, wide);
    }
    soft /= f32(softTaps);
    if (narrow > 0.0) { return mix(soft, tentWide, narrow); }
    return soft;
#endif
}
#endif
)"
R"(fn shadowFactor3D(worldPos : vec3f, N : vec3f, L : vec3f, source : vec2f,
                  first : i32, count : i32) -> f32 {
#ifndef ES_RECEIVE_SHADOW
    return 1.0;
#else
    if (lc.u_shadowParams.x < 0.5) { return 1.0; }
    let NoL = clamp(dot(N, L), 0.0, 1.0);
    var obscured = 0.0;
    var remaining = 1.0;
    for (var k = 0; k < 16; k++) {
        if (k >= count) { break; }
        let t = first + k;
        let m = lc.u_shadowMatrix[t];
        let lcp = m * vec4f(worldPos, 1.0);
        // Behind a perspective light or past a tile's depth range, the receiver has no sample.
        if (lcp.w <= 0.0) { continue; }
        let proj = lcp.xyz / lcp.w;
        let uv = proj.xy * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0
            || proj.z < 0.0 || proj.z > 1.0) { continue; }
        let visibility = sampleShadowTile3D(t, m, lcp, proj, worldPos, N, L, source, NoL);
        // The next cascade takes up the remaining weight; open light takes up any
        // part no tile covers. Individual hair layers keep their dedicated lookup.
        let share = select(shadowCascadeWeight(t, proj, uv), 1.0, g_hairShadow > 0.0);
        obscured += remaining * share * (1.0 - visibility);
        if (share >= 1.0) { break; }
        remaining *= 1.0 - share;
    }
    return 1.0 - obscured;
#endif
}
)"
// Split again for the same cap; the WGSL is unchanged.
R"(fn cutoutMipBias(cutoff : f32) -> f32 {
    return select(0.0, frame.raster.y, cutoff > 0.0);
}
fn cutoutCoverage(a : f32, cutoff : f32, edge : f32) -> f32 {
    if (frame.raster.x > 0.5) { return step(cutoff, a); }
    return (a - cutoff) / max(edge, 1e-4) + 0.5;
}
fn sampleNormal(map : texture_2d<f32>, samp : sampler, uv : vec2f) -> vec3f {
    let xy = textureSampleLevel(map, samp, uv, 0.0).xy * 2.0 - 1.0;
    return vec3f(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
}
// Through the mip chain, with gradients the caller took before any branch.
fn sampleNormalGrad(map : texture_2d<f32>, samp : sampler, uv : vec2f,
                    ddx : vec2f, ddy : vec2f) -> vec3f {
    let xy = textureSampleGrad(map, samp, uv, ddx, ddy).xy * 2.0 - 1.0;
    return vec3f(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
}
fn scaleNormal(normal : vec3f, scale : f32) -> vec3f {
    let n = normal * vec3f(scale, scale, 1.0);
    if (dot(n, n) < 1e-12) { return vec3f(0.0, 0.0, 1.0); }
    return normalize(n);
}
fn perturbNormal(N : vec3f, worldPos : vec3f, uv : vec2f, tangentNormal : vec3f) -> vec3f {
    // The derivatives first: they are only valid in uniform control flow, and the choice below depends on a variable.
    let dp1 = dpdx(worldPos);
    // A target's rows are bottom-up here as in GL, so dpdy is GLSL's dFdy.
    let dp2 = dpdy(worldPos);
    let duv1 = dpdx(uv);
    let duv2 = dpdy(uv);
    let dp2perp = cross(dp2, N);
    let dp1perp = cross(N, dp1);
    let T = dp2perp * duv1.x + dp1perp * duv2.x;
    let B = dp2perp * duv1.y + dp1perp * duv2.y;
    let m = max(dot(T, T), dot(B, B));
    let scale = max(dot(dp1, dp1), dot(dp2, dp2)) * max(dot(duv1, duv1), dot(duv2, duv2));
    // Each axis to unit length on its own: a texture stretched more along one axis than the other (a face unwrapped into an atlas) has
    // a short T beside a long B, and scaling both by the longer one would leave the normal map flat along the short one.
    let derived = select(N, normalize(mat3x3f(T * inverseSqrt(max(dot(T, T), 1e-20)), B * inverseSqrt(max(dot(B, B), 1e-20)), N) * tangentNormal),
                         m > scale * 1e-6);
    // The frame the normal map was baked in, when the geometry carries it: the tangent made square to the interpolated normal.
    // Chosen by select, not by returning early: behind a branch Metal sinks the derivatives above into it, where a quad the
    // triangle only partly covers has lost its helpers, and every pixel along an edge lost its normal map (skin-detail).
    let Tg = normalize(g_worldTangent.xyz - N * dot(N, g_worldTangent.xyz));
    let Bg = cross(N, Tg) * g_worldTangent.w;
    let baked = normalize(mat3x3f(Tg, Bg, N) * tangentNormal);
    return select(derived, baked, dot(g_worldTangent.xyz, g_worldTangent.xyz) > 1e-8);
}
// Where a world point lands in this camera's part of a screen-space mask: on the Z = 0
// plane, which is the plane a 2D occluder hides things in, and through this same camera
// so the landing agrees. Negative x = nothing to read.
fn mask2DUv(worldPos : vec2f) -> vec2f {
    let clip = frame.projection * vec4f(worldPos, 0.0, 1.0);
    if (clip.w <= 0.0) { return vec2f(-1.0, -1.0); }
    let ndc = clip.xy / clip.w * 0.5 + 0.5;
    return lc.u_mask2DRect.xy + ndc * lc.u_mask2DRect.zw;
}
fn mask2DChannel(m : vec4f, channel : f32) -> f32 {
    if (channel < 0.5) { return m.r; }
    if (channel < 1.5) { return m.g; }
    if (channel < 2.5) { return m.b; }
    return m.a;
}
fn shadowFactor2D(channel : f32, worldPos : vec2f) -> f32 {
    if (channel < 0.0 || lc.u_mask2DRect.z <= 0.0) { return 1.0; }
    let uv = mask2DUv(worldPos);
    if (uv.x < 0.0) { return 1.0; }
    // Channels 4 to 7 live in the second mask, which takes the shape mask's unit in a frame with no cookie.
    var hidden = 0.0;
    if (channel < 3.5) { hidden = mask2DChannel(frameScreenTexel(uv, 0), channel); }
    else { hidden = mask2DChannel(frameScreenTexel(uv, 1), channel - 4.0); }
    return 1.0 - min(hidden, 1.0);
}
// What the light's own SHAPE covers here — its cookie, drawn into the shape mask at the
// light's place. A light with no shape keeps the whole circle it always had.
fn shapeFactor2D(channel : f32, worldPos : vec2f) -> f32 {
    if (channel < 0.0 || lc.u_mask2DRect.z <= 0.0) { return 1.0; }
    let uv = mask2DUv(worldPos);
    if (uv.x < 0.0) { return 1.0; }
    return min(mask2DChannel(frameScreenTexel(uv, 1), channel), 1.0);
}
)"
// Split, not restructured: MSVC caps ONE string literal at 16380 bytes
// and this twin passed it. Adjacent literals concatenate with no cap, so
// the WGSL is byte-for-byte what it was.
R"(fn distributionGGX(NdotH : f32, a : f32) -> f32 {
    let a2 = a * a;
    let d = NdotH * NdotH * (a2 - 1.0) + 1.0;
    return a2 / max(3.14159265 * d * d, 1e-7);
}
fn geometrySmith(NdotV : f32, NdotL : f32, roughness : f32) -> f32 {
    let k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
    return (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
}
// Smith's masking-shadowing for GGX, height-correlated, folded with the 1 / (4 NdotV NdotL) of the microfacet BRDF (the visibility term),
// at alpha = roughness^2: what the environment term above integrates and what Blender's GGX uses. The Schlick-GGX k = (r + 1)^2 / 8 it
// replaces shadows too much at a grazing view and a high roughness, which left the rim of a rough metal a quarter darker under a lamp.
fn visibilitySmithGGX(NdotV : f32, NdotL : f32, a : f32) -> f32 {
    let a2 = a * a;
    let gv = NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2);
    let gl = NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2);
    return 0.5 / max(gv + gl, 1e-5);
}
fn fresnelSchlick(VdotH : f32, F0 : vec3f) -> vec3f {
    return F0 + (vec3f(1.0) - F0) * pow(1.0 - VdotH, 5.0);
}
// How much of the environment's reflection an occluded point still sees (see the GLSL twin). 1 where nothing occludes.
fn specularOcclusion(NdotV : f32, ao : f32, roughness : f32) -> f32 {
    return clamp(pow(NdotV + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0);
}
// The split-sum environment term of GGX (height-correlated Smith, alpha = roughness^2): the scale and bias of F0 over the hemisphere,
// fitted to the integral by tools/gen-dfg-fit.py (worst 3%, mean under 0.6%; Karis' fit before it was 21% low for a metal at roughness 0.5).
fn envBRDFApprox(NdotV : f32, roughness : f32) -> vec2f {
    let tx = (2.0 * (clamp(NdotV, 0.02, 1.0) - 0.02) / 0.98 - 1.0);
    let ty = 2.0 * clamp(roughness, 0.0, 1.0) - 1.0;
    let px0 = 1.0;
    let px1 = tx;
    let px2 = (3.0 * tx * px1 - 1.0 * px0) / 2.0;
    let px3 = (5.0 * tx * px2 - 2.0 * px1) / 3.0;
    let px4 = (7.0 * tx * px3 - 3.0 * px2) / 4.0;
    let px5 = (9.0 * tx * px4 - 4.0 * px3) / 5.0;
    let px6 = (11.0 * tx * px5 - 5.0 * px4) / 6.0;
    let py0 = 1.0;
    let py1 = ty;
    let py2 = (3.0 * ty * py1 - 1.0 * py0) / 2.0;
    let py3 = (5.0 * ty * py2 - 2.0 * py1) / 3.0;
    let py4 = (7.0 * ty * py3 - 3.0 * py2) / 4.0;
    let py5 = (9.0 * ty * py4 - 4.0 * py3) / 5.0;
    let py6 = (11.0 * ty * py5 - 5.0 * py4) / 6.0;
    let g = 1.0 / (clamp(NdotV, 0.02, 1.0) + 0.1);
    let sumMetal = (0.7771111 - 0.2780760 * py1 - 0.0654304 * py2 - 0.0705640 * py3 + 0.0859185 * py4 + 0.0016314 * py5 - 0.0014479 * py6) + px1 * (0.0048182 - 0.1346961 * py1 - 0.1342442 * py2 + 0.1115811 * py3 - 0.0497620 * py4 - 0.0098451 * py5 - 0.0004214 * py6) + px2 * (0.0004797 + 0.0654544 * py1 + 0.0215100 * py2 - 0.0948616 * py3 + 0.0774489 * py4 + 0.0139819 * py5 - 0.0151021 * py6) + px3 * (0.0022918 - 0.0244567 * py1 + 0.0056279 * py2 + 0.0393924 * py3 - 0.0613759 * py4 + 0.0099383 * py5 + 0.0092971 * py6) + px4 * (-0.0025728 + 0.0085869 * py1 - 0.0069877 * py2 - 0.0115072 * py3 + 0.0327063 * py4 - 0.0167796 * py5 + 0.0019107 * py6) + px5 * (0.0018089 - 0.0031015 * py1 + 0.0047701 * py2 + 0.0018675 * py3 - 0.0134691 * py4 + 0.0139776 * py5 - 0.0087024 * py6) + px6 * (-0.0008609 + 0.0010956 * py1 - 0.0024048 * py2 + 0.0005262 * py3 + 0.0035639 * py4 - 0.0080487 * py5 + 0.0080563 * py6) + g * (0.0220605 + 0.0049886 * py1 - 0.0108884 * py2 + 0.0359254 * py3 - 0.0336876 * py4);
    let sumDielectric = (0.1105178 - 0.1470108 * py1 + 0.0706290 * py2 - 0.0048613 * py3 - 0.0190413 * py4 + 0.0038142 * py5 - 0.0002643 * py6) + px1 * (-0.1400053 + 0.2220226 * py1 - 0.1204309 * py2 + 0.0033027 * py3 + 0.0348652 * py4 - 0.0115348 * py5 + 0.0015711 * py6) + px2 * (0.0993738 - 0.1696809 * py1 + 0.1055418 * py2 - 0.0166890 * py3 - 0.0245166 * py4 + 0.0153020 * py5 - 0.0048468 * py6) + px3 * (-0.0363361 + 0.0724203 * py1 - 0.0631513 * py2 + 0.0261354 * py3 + 0.0041759 * py4 - 0.0092203 * py5 + 0.0054510 * py6) + px4 * (0.0046882 - 0.0144579 * py1 + 0.0238812 * py2 - 0.0200861 * py3 + 0.0078934 * py4 - 0.0001779 * py5 - 0.0024009 * py6) + px5 * (0.0013258 - 0.0006506 * py1 - 0.0049831 * py2 + 0.0084229 * py3 - 0.0075026 * py4 + 0.0046720 * py5 - 0.0007627 * py6) + px6 * (-0.0005364 + 0.0008141 * py1 + 0.0002790 * py2 - 0.0016584 * py3 + 0.0027280 * py4 - 0.0028646 * py5 + 0.0010557 * py6) + g * (-0.0075790 + 0.0243928 * py1 - 0.0212081 * py2 + 0.0063496 * py3 + 0.0036408 * py4);
    let scale = (sumMetal - sumDielectric) / 0.96;
    return vec2f(scale, sumMetal - scale);
}
// One authority for the environment's orientation: every direction that asks the
// environment anything comes through here, so a turned sky cannot disagree with a
// turned reflection. The query turns the other way, the world under it.
fn envDirection(d : vec3f) -> vec3f {
    let a = -lc.u_envTint.a;
    let s = sin(a);
    let c = cos(a);
    return vec3f(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
}
fn shIrradiance(sh : array<vec4f, 9>, N : vec3f) -> vec3f {
    return sh[0].rgb * 0.282095
        + sh[1].rgb * (0.488603 * N.y)
        + sh[2].rgb * (0.488603 * N.z)
        + sh[3].rgb * (0.488603 * N.x)
        + sh[4].rgb * (1.092548 * N.x * N.y)
        + sh[5].rgb * (1.092548 * N.y * N.z)
        + sh[6].rgb * (0.315392 * (3.0 * N.z * N.z - 1.0))
        + sh[7].rgb * (1.092548 * N.x * N.z)
        + sh[8].rgb * (0.546274 * (N.x * N.x - N.y * N.y));
}
fn ambientFacing(dir : vec3f) -> vec3f {
    return lc.u_ambient.rgb + lc.u_ambientGround.rgb * (0.5 - 0.5 * dir.y);
}
fn envIrradiance(Nw : vec3f) -> vec3f {
    // Read in place, not passed: an array handed to a function is copied, all nine, for every pixel.
    let N = envDirection(Nw);
    let sh = lc.u_envIrradiance[0].rgb * 0.282095
        + lc.u_envIrradiance[1].rgb * (0.488603 * N.y)
        + lc.u_envIrradiance[2].rgb * (0.488603 * N.z)
        + lc.u_envIrradiance[3].rgb * (0.488603 * N.x)
        + lc.u_envIrradiance[4].rgb * (1.092548 * N.x * N.y)
        + lc.u_envIrradiance[5].rgb * (1.092548 * N.y * N.z)
        + lc.u_envIrradiance[6].rgb * (0.315392 * (3.0 * N.z * N.z - 1.0))
        + lc.u_envIrradiance[7].rgb * (1.092548 * N.x * N.z)
        + lc.u_envIrradiance[8].rgb * (0.546274 * (N.x * N.x - N.y * N.y));
    var lit = max(sh, vec3f(0.0)) * lc.u_envTint.rgb;
    // The ground before a face turned from the sun is in that face's own shadow: its bounce, which the nine hold as one lit
    // floor, is taken off it by u_envIrradiance[0].w (Environment::groundShade). The ground's light is what faces straight down.
    let sunSlot = i32(lc.u_shadowParams.z) - 1;
    if (lc.u_envIrradiance[0].w > 0.0 && sunSlot >= 0) {
        let aim = lc.u_lights[sunSlot].posDir;
        let towardSun = -vec2f(aim.x, aim.w);
        var away = 0.0;
        if (length(towardSun) > 1e-4) { away = smoothstep(0.0, 0.5, -dot(Nw.xz, normalize(towardSun))); }
        let below = lc.u_envIrradiance[0].rgb * 0.282095 - lc.u_envIrradiance[1].rgb * 0.488603
            - lc.u_envIrradiance[6].rgb * 0.315392 - lc.u_envIrradiance[8].rgb * 0.546274;
        lit = max(lit - max(below, vec3f(0.0)) * lc.u_envTint.rgb * ((0.5 - 0.5 * Nw.y) * away * lc.u_envIrradiance[0].w), vec3f(0.0));
    }
    return ambientFacing(Nw) + lit;
}
// The GLSL twin's indirectIrradiance: a volume replaces the environment, because a
// surface has one indirect term and a volume already holds every light and bounce
// that reached the point.
#ifdef MESH_LIGHTMAP
fn bakedIrradiance() -> vec3f {
    let c = textureSampleLevel(t5, s5, g_lightmap.xy, 0.0).rgb;
    return c * c * 8.0;
}
#endif
#ifdef ES_SURFACE_3D
#ifndef MESH_LIGHTMAP
// See the GLSL twin: the grid itself, at P, through its indirection cell and the brick that names.
fn probeGridIrradiance(N : vec3f, P : vec3f) -> vec4f {
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    let a = pc.u_probeIrradiance[base + 1];
    let b = pc.u_probeIrradiance[base + 2];
    let c = pc.u_probeIrradiance[base + 3];
    let d = pc.u_probeIrradiance[base + 4];
    let last = vec3f(a.w, b.w, c.w);
    let g = clamp((P - a.xyz) * b.xyz, vec3f(0.0), last);
    let cell = min(floor(g * 0.25), max(ceil(last * 0.25) - 1.0, vec3f(0.0)));
    let brick = textureLoad(t5, vec3i(c.xyz + cell + 0.5), 0);
    let first = floor(cell / brick.w) * brick.w;
    let uvw = (brick.xyz + (g - first * 4.0) / brick.w + 0.5) * d.xyz;
    var basis = array<f32, 9>(0.282095, 0.488603 * N.y, 0.488603 * N.z, 0.488603 * N.x,
                              1.092548 * N.x * N.y, 1.092548 * N.y * N.z, 0.315392 * (3.0 * N.z * N.z - 1.0),
                              1.092548 * N.x * N.z, 0.546274 * (N.x * N.x - N.y * N.y));
    var sum = vec4f(0.0);
    for (var i = 0; i < 9; i = i + 1) {
        sum += textureSampleLevel(t5, s5, uvw + vec3f(f32(i) * d.w * d.x, 0.0, 0.0), 0.0) * basis[i];
    }
    return sum;
}
#endif
#endif
// See the GLSL twin: how much of the sky a probe sees toward d, 1 where nothing was baked of it.
fn skyOcclusion(d : vec3f) -> f32 {
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    let sky = pc.u_probeIrradiance[base + 9];
    var v = 1.0;
    if (sky.z >= 0.5) {
#ifdef ES_SURFACE_3D
#ifndef MESH_LIGHTMAP
        if (pc.u_probeIrradiance[base].w > 1.5) {
            v = probeGridIrradiance(d, g_probePos).a;
        } else
#endif
#endif
        {
            v = sky.y * 0.282095
                + pc.u_probeIrradiance[base + 1].w * (0.488603 * d.y)
                + pc.u_probeIrradiance[base + 2].w * (0.488603 * d.z)
                + pc.u_probeIrradiance[base + 3].w * (0.488603 * d.x)
                + pc.u_probeIrradiance[base + 4].w * (1.092548 * d.x * d.y)
                + pc.u_probeIrradiance[base + 5].w * (1.092548 * d.y * d.z)
                + pc.u_probeIrradiance[base + 6].w * (0.315392 * (3.0 * d.z * d.z - 1.0))
                + pc.u_probeIrradiance[base + 7].w * (1.092548 * d.x * d.z)
                + pc.u_probeIrradiance[base + 8].w * (0.546274 * (d.x * d.x - d.y * d.y));
        }
    }
    return clamp(v, 0.0, 1.0);
}
// See the GLSL twin: one exit, for the shape the two share.
)"
R"(fn indirectIrradiance(N : vec3f) -> vec3f {
    var result : vec3f;
#ifdef ES_SURFACE_3D
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    let mode = pc.u_probeIrradiance[base].w;
#ifndef MESH_LIGHTMAP
    if (mode > 1.5) {
        let grid = probeGridIrradiance(N, g_probePos);
        let sky = step(0.5, pc.u_probeIrradiance[base + 9].z);
        result = max(grid.rgb, vec3f(0.0)) * lc.u_bakedTint.rgb + envIrradiance(N) * (clamp(grid.a, 0.0, 1.0) * sky);
    } else
#endif
    if (mode > 0.5) {
        var sh : array<vec4f, 9>;
        for (var i = 0; i < 9; i = i + 1) { sh[i] = pc.u_probeIrradiance[base + i]; }
        let sky = step(0.5, pc.u_probeIrradiance[base + 9].z);
        result = max(shIrradiance(sh, N), vec3f(0.0)) * lc.u_bakedTint.rgb + envIrradiance(N) * (skyOcclusion(N) * sky);
    } else {
        result = envIrradiance(N);
    }
#else
    result = envIrradiance(N);
#endif
#ifdef MESH_LIGHTMAP
    if (g_lightmap.z > 0.5) { result = bakedIrradiance() * lc.u_bakedTint.rgb; }
#endif
    return result;
}
// Which column of the atlas this instance reflects, from the run its own index
// names. Zero — an instance inside no probe, or a draw that carries no run at all
// — is the environment, which is what every surface reflected before probes.
fn reflectionColumn() -> f32 {
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    return pc.u_probeIrradiance[base + 9].x;
}
fn octEncode(d : vec3f) -> vec2f {
    var p = d.xz / max(abs(d.x) + abs(d.y) + abs(d.z), 1e-6);
    if (d.y < 0.0) {
        p = (1.0 - abs(vec2f(p.y, p.x)))
          * vec2f(select(-1.0, 1.0, p.x >= 0.0), select(-1.0, 1.0, p.y >= 0.0));
    }
    return p * 0.5 + 0.5;
}
fn envSampleColumn(R : vec3f, mip : f32, column : f32) -> vec3f {
#ifndef ES_ENV_MAP
    return vec3f(0.0);
#else
    let face = lc.u_envParams.w;
    let size = face * exp2(-mip);
    let yOff = 2.0 * face * (1.0 - exp2(-mip)) + 2.0 * mip;
    let col = face + 2.0;
    let atlasW = col * lc.u_reflParams.x;
    let atlasH = 2.0 * face * (1.0 - exp2(-(lc.u_envParams.z + 1.0)))
               + 2.0 * (lc.u_envParams.z + 1.0);
    // The sky turns with the environment; a baked column does not — it was solved
    // in world space, and turning it would spin a room about its own middle.
    let uv = octEncode(select(R, envDirection(R), column < 0.5));
    // Kept inside this column's own face, border ring included: a tap that leaves
    // it reads whatever the sampler's wrap mode says, and the two backends do not
    // answer that alike — one repeats to the far edge, the other clamps.
    let lo2 = vec2f(column * col + 0.5, yOff + 0.5);
    let hi2 = vec2f(column * col + size + 1.5, yOff + size + 1.5);
    let px = clamp(vec2f(column * col + 1.0 + uv.x * size, yOff + 1.0 + uv.y * size), lo2, hi2);
    let t = textureSampleLevel(t3, s3, px / vec2f(atlasW, atlasH), 0.0);
    return t.rgb * t.rgb * (t.a * t.a * lc.u_envParams.y);
#endif
}
fn envSampleMip(R : vec3f, mip : f32) -> vec3f { return envSampleColumn(R, mip, 0.0); }
// Where the reflected ray LEAVES this column's box, aimed from there rather than
// from infinitely far: what makes a reflection slide across a wall as the eye moves
// instead of being painted onto it.
fn reflectionDirection(R : vec3f, P : vec3f, column : f32) -> vec3f {
    if (column < 0.5) { return R; }
    let i = i32(column) * 2 - 2;
    let lo = lc.u_reflBox[i].xyz;
    let hi = lc.u_reflBox[i + 1].xyz;
    // Never zero, so a ray parallel to a face divides to an infinity the min
    // discards rather than to the NaN that would blacken the pixel.
    let d = max(abs(R), vec3f(1e-6)) * (step(vec3f(0.0), R) * 2.0 - vec3f(1.0));
    let t = min(min(max((hi.x - P.x) / d.x, (lo.x - P.x) / d.x),
                    max((hi.y - P.y) / d.y, (lo.y - P.y) / d.y)),
                    max((hi.z - P.z) / d.z, (lo.z - P.z) / d.z));
    if (!(t > 0.0)) { return R; }
    return (P + R * t) - (lo + hi) * 0.5;
}
fn envRadiance(R : vec3f, roughness : f32, column : f32, P : vec3f) -> vec3f {
    g_probePos = P;
#ifdef ES_ENV_MAP
    if (planar.planarParams.x > 0.5) {
        let clip = planar.planarProjection * vec4f(P, 1.0);
        if (clip.w <= 0.0) { return vec3f(0.0); }
        let uv = clip.xy / clip.w * vec2f(0.5, 0.5 * planar.planarParams.y) + vec2f(0.5);
        if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec3f(0.0); }
        // A small spatial filter, not prefiltered GGX: preserves material roughness
        // without allocating a second blur chain or claiming an exact BRDF convolution.
        // Blurred by how rough the surface is, a pixel and a half at the least (a mirror is never razor sharp at this size) and
        // wider as the roughness grows, so a wet road's reflection softens where a puddle's stays crisp: nine taps, the middle one
        // weighted most. The sideways reach follows the target's shape, so the blur is round on screen.
        let reach = max(planar.planarParams.z * 1.5, roughness * roughness * 0.04);
        let r = vec2f(reach, reach * planar.planarParams.w / planar.planarParams.z);
        let d = r * 0.7071;
        let seen = textureSampleLevel(t3, s3, uv, 0.0).rgb * 0.2
            + (textureSampleLevel(t3, s3, clamp(uv + vec2f(r.x, 0.0), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv - vec2f(r.x, 0.0), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv + vec2f(0.0, r.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv - vec2f(0.0, r.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv + d, vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv - d, vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv + vec2f(d.x, -d.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv + vec2f(-d.x, d.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb) * 0.1;
        // A reflected sun or a sky's hot spot is far brighter than any picture holds, and a mirror shows all of it: the colour is
        // brought under a soft ceiling of 1.5 by its brightest channel (a knee from 0.75, so no edge shows where it starts), so a burning orange stays orange instead of clipping toward white.
        let peak = max(seen.r, max(seen.g, seen.b));
        let held = select(0.75 + 0.75 * (1.0 - exp(-(peak - 0.75) / 0.75)), peak, peak <= 0.75);
        return seen * (held / max(peak, 1e-4));
    }
#endif
    if (lc.u_envParams.x < 0.5) { return ambientFacing(R); }
    let dir = reflectionDirection(R, P, column);
    let lod = clamp(roughness, 0.0, 1.0) * lc.u_envParams.z;
    let lo = floor(lod);
    let a = envSampleColumn(dir, lo, column);
    let b = envSampleColumn(dir, min(lo + 1.0, lc.u_envParams.z), column);
    // A baked column is the WHOLE radiance that reached its probe — the sky, the
    // ambient and every bounce. Adding the flat term or the sky's tint on top
    // would count the light the capture already saw a second time.
    if (column >= 0.5) {
        let baked = mix(a, b, lod - lo);
        // What the bake saw, as the weather now says it looks: dimmer, and with less of its colour.
        let grey = dot(baked, vec3f(0.2126, 0.7152, 0.0722));
        return mix(vec3f(grey), baked, lc.u_reflParams.z) * lc.u_reflParams.y;
    }
    return (lc.u_ambient.rgb + mix(a, b, lod - lo) * lc.u_envTint.rgb) * skyOcclusion(R);
}
// Which definition of "where is the light" this surface is shaded with. One with a
// real third coordinate measures against the light's own; a sprite has no depth to
// measure against, so a positional light goes on hovering its radius above it.
#ifdef ES_SURFACE_3D
fn lightVector(pd : vec4f, sh : vec4f, worldPos : vec3f) -> vec3f {
    return vec3f(pd.xy, sh.z) - worldPos;
}
fn lightDistance(toLight : vec3f) -> f32 { return length(toLight); }
fn spotCone(sp : vec4f, sh : vec4f, toLight : vec3f, dist : f32) -> f32 {
    let axis = normalize(vec3f(sp.xy, sh.w));
    var toFrag = axis;
    if (dist > 0.0001) { toFrag = -toLight / dist; }
    return smoothstep(sp.w, sp.z, dot(axis, toFrag));
}
#else
fn lightVector(pd : vec4f, sh : vec4f, worldPos : vec3f) -> vec3f {
    return vec3f(pd.xy - worldPos.xy, max(pd.w, 1.0));
}
fn lightDistance(toLight : vec3f) -> f32 { return length(toLight.xy); }
fn spotCone(sp : vec4f, sh : vec4f, toLight : vec3f, dist : f32) -> f32 {
    // A cone aimed out of the plane has no axis IN it, and this half of the shading
    // has nowhere else to read one — so it lights the way an unrotated spot always has.
    var axis = vec2f(0.0, -1.0);
    if (dot(sp.xy, sp.xy) > 1e-8) { axis = normalize(sp.xy); }
    var toFrag = axis;
    if (dist > 0.0001) { toFrag = -toLight.xy / dist; }
    return smoothstep(sp.w, sp.z, dot(axis, toFrag));
}
#endif
fn towardLight(toLight : vec3f, N : vec3f) -> vec3f {
    if (dot(toLight, toLight) > 1e-8) { return normalize(toLight); }
    return N;
}
// The ramp from a light's reach down to nothing. fo.x holds it at full out to its own
// radius; fo.y shapes what is left. The exponent is floored because pow(0, 0) is 1 —
// a light that reaches nowhere would light everything.
fn distanceFalloff(dist : f32, reach : f32, fo : vec4f) -> f32 {
    let ramp = clamp((reach - dist) / max(reach - fo.x, 1e-4), 0.0, 1.0);
    let shaped = pow(ramp, max(fo.y, 1e-3));
    // See the GLSL twin: fo.y < 0 is an inverse-square light, -fo.y world units to the metre.
    let metres = dist / max(-fo.y, 1e-4);
    let q = dist / max(reach, 1e-4);
    let w = clamp(1.0 - q * q * q * q, 0.0, 1.0);
    return select(shaped, w * w / max(metres * metres, 0.01), fo.y < 0.0);
}
)"
// Split again for the same reason: the surface layers and the lighting that reads them.
R"(struct SurfaceExt { coat : vec4f, coatN : vec4f, sheen : vec4f, aniso : vec4f, scatter : vec4f, trans : vec4f, film : vec4f, misc : vec4f, strand : vec4f, horizon : vec4f, horizonRest : vec4f, horizonStrength : f32, sphereHorizon : vec4f };
fn surfaceExtNone(N : vec3f) -> SurfaceExt {
    return SurfaceExt(vec4f(0.0), vec4f(N, 0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0),
                      vec4f(0.04, 0.0, 0.0, 0.0), vec4f(0.6, 0.0, 0.0, 0.0), vec4f(0.0), vec4f(0.0), 1.0, vec4f(0.0));
}
fn horizonSun(horizon : vec4f, rest : vec4f, L : vec3f) -> f32 {
    if (dot(horizon + rest, vec4f(1.0)) <= 0.0) { return 1.0; }
    let horizontal = length(L.xz);
    // Vertical light has no azimuth to compare with the terrain horizon.
    if (horizontal < 1e-4) { return step(0.0, L.y); }
    // An octant lies between its major cardinal axis and the quadrant's diagonal.
    // Interpolate across that arc so a ridge next to an open bearing cannot shade it.
    let axis = abs(L.xz);
    let east = L.x >= 0.0;
    let south = L.z >= 0.0;
    let cardinal = select(select(rest.z, horizon.z, south), select(rest.x, horizon.x, east), axis.x >= axis.y);
    let diagonal = select(select(rest.y, rest.w, east), select(horizon.w, horizon.y, east), south);
    let angle = atan(min(axis.x, axis.y) / max(axis.x, axis.y));
    let rise = mix(cardinal, diagonal, angle * 1.27323954);
    return smoothstep(rise - 0.03, rise + 0.03, L.y);
}
fn distributionCharlie(NdotH : f32, a : f32) -> f32 {
    let invA = 1.0 / max(a, 1e-3);
    let sin2 = max(1.0 - NdotH * NdotH, 0.0078125);
    return (2.0 + invA) * pow(sin2, invA * 0.5) / 6.28318531;
}
fn visibilityNeubelt(NdotV : f32, NdotL : f32) -> f32 {
    return 1.0 / max(4.0 * (NdotL + NdotV - NdotL * NdotV), 1e-4);
}
fn distributionGGXAniso(at : f32, ab : f32, ToH : f32, BoH : f32, NoH : f32) -> f32 {
    let a2 = at * ab;
    let d = vec3f(ab * ToH, at * BoH, a2 * NoH);
    let b2 = a2 / max(dot(d, d), 1e-7);
    return a2 * b2 * b2 / 3.14159265;
}
fn visibilityGGXAniso(at : f32, ab : f32, ToV : f32, BoV : f32, ToL : f32, BoL : f32, NoV : f32, NoL : f32) -> f32 {
    let lambdaV = NoL * length(vec3f(at * ToV, ab * BoV, NoV));
    let lambdaL = NoV * length(vec3f(at * ToL, ab * BoL, NoL));
    return 0.5 / max(lambdaV + lambdaL, 1e-5);
}
fn filmFresnel(F : vec3f, cosTheta : f32, film : vec4f) -> vec3f {
    let sinT2 = (1.0 - cosTheta * cosTheta) / (film.y * film.y);
    let cosT = sqrt(max(1.0 - sinT2, 0.0));
    let opd = 2.0 * film.y * film.z * cosT;
    let tint = vec3f(0.5) + vec3f(0.5) * cos(vec3f(6.28318531 * opd) / vec3f(650.0, 510.0, 475.0));
    return clamp(F * mix(vec3f(1.0), tint * 2.0, vec3f(film.x)), vec3f(0.0), vec3f(1.0));
}
fn applyLightingSurfaceBRDF(diffuse : vec3f, F0 : vec3f, N : vec3f, worldPos : vec3f, V : vec3f,
                            roughness : f32, specular : f32, materialAO : f32, ext : SurfaceExt) -> vec3f {
#ifdef ES_SURFACE_ONLY
    return diffuse;
#else
    g_probePos = worldPos;
    let a = max(roughness * roughness, 1e-3);
    let NdotV = max(dot(N, V), 1e-4);
    // The screen's occlusion joins the material's (see the GLSL twin).
    let ao = materialAO * screenOcclusion(worldPos);
    var lit = indirectIrradiance(N) * ao;
    var gloss = vec3f(0.0);
    var extra = vec3f(0.0);
    // As many as are lit: read for a slot nobody uses, a light's six vectors cost more on a phone than the one light shaded.
    let lightCount = i32(lc.u_ambient.a);
    // Which of them can reach this point: see the GLSL twin.
    var reach3D = 0xFFFFu;
#ifdef ES_SURFACE_3D
    if (lc.tileInfo.w >= 2.0) {
        let tileView = lc.u_tileView * vec4f(worldPos, 1.0);
        let viewNdc = tileView.xy / max(tileView.w, 1e-4);
        if (tileView.w > 1e-4 && abs(viewNdc.x) <= 1.0 && abs(viewNdc.y) <= 1.0) {
            let viewTiles = vec2i(i32(lc.tileInfo.y), i32(lc.tileInfo.z));
            let viewTile = clamp(vec2i(floor((viewNdc * 0.5 + 0.5) * vec2f(viewTiles))), vec2i(0), viewTiles - vec2i(1));
            reach3D = lc.tileMask[viewTile.y * viewTiles.x + viewTile.x].w >> 16u;
        }
    }
#endif
    // The sun through the water, once before the loop: see the GLSL twin.
#ifdef ES_SURFACE_3D
    var waterSunAt = -1;
    var waterSunDirection : vec4f;
    var waterSunColor : vec4f;
    if (lc.u_waterRect.z > 0.0 && !(lc.u_waterDepth.x - worldPos.y < -lc.u_waterDepth.y)
        && lc.u_waterSun.z >= 0.0 && fract(lc.u_waterSun.z) == 0.0 && i32(lc.u_waterSun.z) < lightCount) {
        waterSunAt = i32(lc.u_waterSun.z);
        let waterSunLamp = waterIncidentSun(lc.u_lights[waterSunAt], worldPos);
        waterSunDirection = waterSunLamp.posDir;
        waterSunColor = waterSunLamp.color;
    }
#endif
    for (var i = 0; i < lightCount; i++) {
        if ((reach3D & (1u << u32(i))) == 0u) { continue; }
        var lamp = lc.u_lights[i];
#ifdef ES_SURFACE_3D
        if (i == waterSunAt) {
            lamp.posDir = waterSunDirection;
            lamp.color = waterSunColor;
        }
#endif
        let term = shadeLight(lamp.posDir, lamp.color, lamp.spot, lamp.shadow,
                              lc.u_lights[i].shadowMap, lc.u_lights[i].falloff, N, V, worldPos, a, F0, NdotV, specular, roughness, ext, true);
        lit += term.lit;
        gloss += term.gloss;
        extra += term.extra;
    }
#ifndef ES_LIGHT_DIRECT
    // The lights past the sixteen: this pixel's tile is found from where the fragment lands through the camera it was drawn by
    // (normalized device coordinates, the same on every backend), and only the lights whose bit is set in its mask are shaded.
    let tiledCount = i32(lc.tileInfo.x);
    if (tiledCount > 0) {
        let tileClip = frame.projection * vec4f(worldPos, 1.0);
        let tileNdc = tileClip.xy / max(tileClip.w, 1e-4);
        let tileCount = vec2i(i32(lc.tileInfo.y), i32(lc.tileInfo.z));
        let tile = clamp(vec2i(floor((tileNdc * 0.5 + 0.5) * vec2f(tileCount))), vec2i(0), tileCount - vec2i(1));
        let mask = lc.tileMask[tile.y * tileCount.x + tile.x];
        // One loop over the lights the tile can hold: see the GLSL twin.
        for (var k = 0; k < tiledCount; k++) {
            var bits = mask.z;
            if (k < 32) { bits = mask.x; } else if (k < 64) { bits = mask.y; }
            if (bits == 0u) { k = k | 31; continue; }
            if ((bits & (1u << u32(k & 31))) == 0u) { continue; }
            let term = shadeLight(lc.tiledLights[k].posDir, lc.tiledLights[k].color, lc.tiledLights[k].spot,
                                  lc.tiledLights[k].shadow, lc.tiledLights[k].shadowMap, lc.tiledLights[k].falloff,
                                  N, V, worldPos, a, F0, NdotV, specular, roughness, ext, false);
            lit += term.lit;
            gloss += term.gloss;
            extra += term.extra;
        }
    }
#endif
#ifdef ES_LIGHT_RESPONSE
    // A shader that answers for its lights has said all of it: no physical reflection is laid over its answer.
    return diffuse * lit + gloss;
#else
    let ab = envBRDFApprox(NdotV, roughness);
    // The light a rough microfacet surface loses to bounces between its facets, which single-scattering GGX leaves out (a metal at roughness
    // 0.9 came out at half of Blender's brightness): Fdez-Aguera's term for the environment, and the same ratio on the lamps' highlight. What
    // the specular reflects is light the diffuse under it does not get, as in the Principled shader. Hair keeps its own lobes as authored.
    let Ess = ab.x + ab.y;
    let FssEss = F0 * ab.x + vec3f(ab.y);
    var FmsEms = vec3f(0.0);
    var kd = vec3f(1.0);
    if (ext.misc.y <= 0.0 || ext.strand.y > 0.0) {
        let Ems = 1.0 - Ess;
        let Favg = F0 + (vec3f(1.0) - F0) / 21.0;
        FmsEms = FssEss * Favg * Ems / (vec3f(1.0) - Ems * Favg);
        gloss *= vec3f(1.0) + F0 * (1.0 / max(Ess, 0.05) - 1.0);
        kd = max(vec3f(1.0) - (FssEss + FmsEms) * specular, vec3f(0.0));
    }
    var envR = reflect(-V, N);
    if (ext.aniso.w != 0.0 || ext.misc.y > 0.0) {
        let T = ext.aniso.xyz;
        var grain = T;
        if (ext.aniso.w >= 0.0 && ext.misc.y <= 0.0) { grain = cross(N, T); }
        let bent = normalize(cross(cross(grain, V), grain));
        var bendBy = abs(ext.aniso.w);
        if (ext.misc.y > 0.0) { bendBy = 0.55; }
        envR = reflect(-V, normalize(mix(N, bent, vec3f(bendBy))));
    }
    var envF = FssEss + FmsEms;
    if (ext.film.x > 0.0) { envF = filmFresnel(envF, NdotV, ext.film); }
    gloss += envRadiance(envR, roughness, reflectionColumn(), worldPos) * (specularOcclusion(NdotV, ao, roughness) * specular)
           * envF;
    let base = diffuse * lit * kd + gloss;
    var baseScale = 1.0;
    if (ext.coat.x > 0.0) {
        let coatNdotV = max(dot(ext.coatN.xyz, V), 1e-4);
        let cab = envBRDFApprox(coatNdotV, ext.coat.y);
        // coat.z is the coat's reflectance seen straight on; 0 is a varnish's 0.04.
        let coatF0 = select(0.04, ext.coat.z, ext.coat.z > 0.0);
        let Fc = (coatF0 * cab.x + cab.y) * ext.coat.x;
        baseScale *= 1.0 - Fc;
        extra += envRadiance(reflect(-V, ext.coatN.xyz), ext.coat.y, reflectionColumn(), worldPos)
               * (specularOcclusion(coatNdotV, ao, ext.coat.y) * Fc);
    }
    if (dot(ext.sheen.rgb, vec3f(1.0)) > 0.0) {
        let sheenAlbedo = 0.2 + 0.3 * ext.sheen.a;
        baseScale *= 1.0 - max(max(ext.sheen.r, ext.sheen.g), ext.sheen.b) * sheenAlbedo;
        extra += ext.sheen.rgb * (indirectIrradiance(N) * ao * sheenAlbedo);
    }
    return base * baseScale + extra;
#endif
#endif
}
fn applyLightingSurface(albedo : vec3f, N : vec3f, worldPos : vec3f, V : vec3f, metallic : f32,
                        roughness : f32, specular : f32, ao : f32, ext : SurfaceExt) -> vec3f {
    return applyLightingSurfaceBRDF(albedo * (1.0 - metallic), mix(vec3f(ext.misc.x), albedo, vec3f(metallic)),
                                    N, worldPos, V, roughness, specular, ao, ext);
}
fn applyLightingPBR(albedo : vec3f, N : vec3f, worldPos : vec3f, V : vec3f, metallic : f32,
                    roughness : f32, specular : f32, ao : f32) -> vec3f {
    return applyLightingSurface(albedo, N, worldPos, V, metallic, roughness, specular, ao, surfaceExtNone(N));
}
)"
// Split for MSVC's cap on one string literal, as above: the surface layers, then the lighting that reads them.
R"(struct LightTerm { lit : vec3f, gloss : vec3f, extra : vec3f };
// The layer of the sprite being lit, as its vertex wrote it (the layer plus 129; 0 when the surface has none to test), and whether a light's
// range of layers, which rides in shadowMap.y above the tile count, takes it in. See packLightLayerRange.
var<private> g_surfaceLayer : f32 = 0.0;
// A highlight the 2D lights add up while applyLighting2DSpecular asks for one: its exponent (0 = none asked) and the sum.
var<private> g_gloss2D : f32 = 0.0;
var<private> g_specular2D : vec3f = vec3f(0.0);
fn lightReachesLayer(rangeLane : f32) -> bool {
    if (rangeLane < 8.0 || g_surfaceLayer < 0.5) { return true; }
    let range = floor(rangeLane / 8.0);
    let lo = range % 256.0 - 128.0;
    let hi = 127.0 - floor(range / 256.0);
    let layer = g_surfaceLayer - 129.0;
    return layer >= lo && layer <= hi;
}
fn shadeLight(pd : vec4f, col : vec4f, sp : vec4f, sh : vec4f, sm : vec4f, fo : vec4f, N : vec3f, V : vec3f,
              worldPos : vec3f, a : f32, F0 : vec3f, NdotV : f32, specular : f32, roughness : f32,
              ext : SurfaceExt, shadow3D : bool) -> LightTerm {
    var lit = vec3f(0.0);
    var gloss = vec3f(0.0);
    var extra = vec3f(0.0);
    // A slot nothing lights from adds exactly nothing (see the GLSL twin).
    if (col.a == 0.0 || !lightReachesLayer(sm.y)) { return LightTerm(lit, gloss, extra); }
    {
        var L : vec3f;
        var atten : f32;
        var aim = pd.xy;
        var castShadow = true;
        var reached = 1.0;
        if (pd.z < 0.5) {
            let toL = lightVector(pd, sh, worldPos);
            let dist = lightDistance(toL);
            atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);
            L = towardLight(toL, N);
            reached = atten;
        } else if (pd.z < 1.5) {
            atten = 1.0;
            L = normalize(-vec3f(pd.xy, pd.w));
            var toLight = vec2f(0.0, 0.0);
            if (dot(pd.xy, pd.xy) > 1e-8) { toLight = normalize(-pd.xy); }
            castShadow = sh.y > 0.0 && dot(toLight, toLight) > 0.5;
            aim = worldPos.xy + toLight * sh.y;
            if (sp.x > 0.5) { atten = atten * cloudShadow3D(worldPos, i32(sp.x) - 1); }
            let spherical = ext.sphereHorizon;
            if (dot(spherical.xyz, spherical.xyz) > 0.0) {
                atten *= smoothstep(spherical.w - 0.005, spherical.w + 0.005, dot(spherical.xyz, L));
            } else {
                atten *= mix(1.0, horizonSun(ext.horizon, ext.horizonRest, L), ext.horizonStrength);
            }
        } else {
            let toL = lightVector(pd, sh, worldPos);
            let dist = lightDistance(toL);
            atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);
            L = towardLight(toL, N);
            atten *= spotCone(sp, sh, toL, dist);
            reached = atten;
        }
        // Facing away, with nothing that takes light from behind: nothing from this light, and no shadow to look up (see the GLSL twin).
#ifdef ES_LIGHT_RESPONSE
        if (reached <= 0.0) { return LightTerm(lit, gloss, extra); }
#else
        if (atten <= 0.0 || (dot(N, L) <= 0.0 && ext.misc.y <= 0.0 && ext.coat.x <= 0.0 && ext.scatter.a <= 0.0
            && dot(ext.sheen.rgb, vec3f(1.0)) <= 0.0)) { return LightTerm(lit, gloss, extra); }
#endif
#ifndef ES_LIGHT_DIRECT
        if (col.a > 0.0 && atten > 0.0) {
            atten *= shapeFactor2D(fo.w, worldPos.xy);
#ifdef ES_LIGHT_RESPONSE
            reached *= shapeFactor2D(fo.w, worldPos.xy);
#endif
        }
        if (castShadow && fo.z > 0.0 && col.a > 0.0 && atten > 0.0) {
            atten *= mix(1.0, shadowFactor2D(sm.w, worldPos.xy), fo.z);
        }
#endif
        // A light in the tile mask has no shadow map. See the GLSL twin for the strength check.
        if (shadow3D && (sm.y % 8.0) * fo.z > 0.0 && atten > 0.0) {
            atten *= mix(1.0,
                         shadowFactor3D(worldPos, N, L, vec2f(sh.x, sm.z), i32(sm.x), i32(sm.y % 8.0)),
                         fo.z);
        }
#ifdef ES_LIGHT_RESPONSE
        if (reached <= 0.0) { return LightTerm(lit, gloss, extra); }
        let incident = col.rgb * (col.a * reached);
        let seen = clamp(atten / reached, 0.0, 1.0);
        let facing = dot(N, L);
        lit += incident * lightResponse(L, facing, seen);
        gloss += incident * lightResponseGloss(max(dot(N, normalize(L + V)), 0.0), facing, seen);
#else
        var ndotl = max(dot(N, L), 0.0);
        // Hair (misc.y above zero; aniso.xyz is the strand): Kajiya-Kay diffuse, which lights a strand by how far light is from along it.
        if (ext.misc.y > 0.0) {
            let along = dot(ext.aniso.xyz, L);
            ndotl = mix(ndotl, sqrt(max(1.0 - along * along, 0.0)) * clamp(dot(N, L) * 0.5 + 0.65, 0.0, 1.0), ext.strand.x);
        }
        let radiance = col.rgb * (col.a * ndotl * atten);
        lit += radiance;
        if (specular > 0.0 && ext.misc.y > 0.0 && ext.strand.y <= 0.0) {
            // Two shifted, narrow lobes along the strand: a white one near the surface and a coloured one under it (scatter.rgb).
            let H = normalize(L + V);
            let primaryExp = clamp(2.0 / (a * a), 8.0, 900.0);
            let strandA = normalize(ext.aniso.xyz + N * ext.misc.z);
            let strandB = normalize(ext.aniso.xyz + N * ext.misc.w);
            let h1 = dot(strandA, H);
            let h2 = dot(strandB, H);
            let lobe1 = smoothstep(-1.0, 0.0, h1) * pow(sqrt(max(1.0 - h1 * h1, 0.0)), primaryExp);
            let lobe2 = smoothstep(-1.0, 0.0, h2) * pow(sqrt(max(1.0 - h2 * h2, 0.0)), primaryExp * 0.3);
            let lightOn = col.rgb * (col.a * atten * clamp(dot(N, L) + 0.35, 0.0, 1.0));
            gloss += lightOn * (lobe1 * 0.55 + lobe2 * ext.scatter.rgb * 1.6) * (ext.misc.y * specular);
        } else if (specular > 0.0) {
            let H = normalize(L + V);
            var brdf : f32;
            if (ext.misc.y > 0.0) {
                // Hair shaded as the Principled shader shades a card with an anisotropy (strand.y): GGX stretched along the strand, as Blender
                // stretches it (aspect sqrt(1 - 0.9 anisotropy)). The highlight runs across the strands as a band, the sheen a lock of hair has.
                let T = ext.aniso.xyz;
                let B = cross(N, T);
                let aspect = sqrt(max(1.0 - 0.9 * ext.strand.y, 0.01));
                let at = max(a / aspect, 0.002);
                let ab = max(a * aspect, 0.002);
                brdf = distributionGGXAniso(at, ab, dot(T, H), dot(B, H), max(dot(N, H), 0.0))
                     * visibilityGGXAniso(at, ab, dot(T, V), dot(B, V), dot(T, L), dot(B, L), NdotV, ndotl);
            } else if (ext.aniso.w != 0.0) {
                let T = ext.aniso.xyz;
                let B = cross(N, T);
                let at = max(a * (1.0 + ext.aniso.w), 0.002);
                let ab = max(a * (1.0 - ext.aniso.w), 0.002);
                brdf = distributionGGXAniso(at, ab, dot(T, H), dot(B, H), max(dot(N, H), 0.0))
                     * visibilityGGXAniso(at, ab, dot(T, V), dot(B, V), dot(T, L), dot(B, L), NdotV, ndotl);
            } else {
                brdf = distributionGGX(max(dot(N, H), 0.0), a) * visibilitySmithGGX(NdotV, ndotl, a);
            }
            var F = fresnelSchlick(max(dot(V, H), 0.0), F0);
            if (ext.film.x > 0.0) { F = filmFresnel(F, max(dot(V, H), 0.0), ext.film); }
            gloss += radiance * F
                   * (brdf * 3.14159265 * specular);
        }
        if (col.a > 0.0 && atten > 0.0
            && (ext.coat.x > 0.0 || ext.scatter.a > 0.0 || dot(ext.sheen.rgb, vec3f(1.0)) > 0.0)) {
            let irr = col.rgb * (col.a * atten);
            let Hx = normalize(L + V);
            let VdotH = max(dot(V, Hx), 0.0);
            if (ext.coat.x > 0.0) {
                let coatNdotL = max(dot(ext.coatN.xyz, L), 0.0);
                let coatA = max(ext.coat.y * ext.coat.y, 1e-3);
                let coatF0 = select(0.04, ext.coat.z, ext.coat.z > 0.0);
                let Fc = (coatF0 + (1.0 - coatF0) * pow(1.0 - VdotH, 5.0)) * ext.coat.x;
                extra += irr * coatNdotL
                       * (distributionGGX(max(dot(ext.coatN.xyz, Hx), 0.0), coatA) * (0.25 / max(VdotH * VdotH, 1e-4))
                          * Fc * 3.14159265);
            }
            if (dot(ext.sheen.rgb, vec3f(1.0)) > 0.0) {
                let sheenA = max(ext.sheen.a * ext.sheen.a, 1e-3);
                extra += irr * ndotl * ext.sheen.rgb
                       * (distributionCharlie(max(dot(N, Hx), 0.0), sheenA) * visibilityNeubelt(NdotV, ndotl) * 3.14159265);
            }
            if (ext.scatter.a > 0.0) {
                // The wrap is per channel once trans.w asks for it: red travels furthest, and every channel further where the
                // surface turns sharply (trans.z, a curvature 0..1), as a pre-integrated skin ramp would give.
                let wrapWidth = vec3f(ext.scatter.a) * mix(vec3f(1.0), vec3f(1.0, 0.45, 0.25) * (0.3 + 1.7 * ext.trans.z), ext.trans.w);
                let wrapped = clamp((vec3f(dot(N, L)) + wrapWidth) / (vec3f(1.0) + wrapWidth), vec3f(0.0), vec3f(1.0));
                extra += irr * ext.scatter.rgb * max(wrapped - vec3f(ndotl), vec3f(0.0));
                let Hb = normalize(L + N * 0.3);
                extra += irr * ext.scatter.rgb
                       * (pow(clamp(dot(V, -Hb), 0.0, 1.0), 4.0) * ext.trans.x * (1.0 - ext.trans.y));
            }
        }
#endif
    }
    return LightTerm(lit, gloss, extra);
}
)"
// Split for MSVC's cap on one string literal, as above.
R"(// A lit sprite's light, written out as only what it is (see the GLSL twin): the general model's sums term for term, with the two 2D masks
// read once for the pixel and nothing of the highlight carried along.
fn shadeLight2D(pd : vec4f, col : vec4f, sp : vec4f, sh : vec4f, sm : vec4f, fo : vec4f, N : vec3f, worldPos : vec3f,
                masked : bool, shadowMask : vec4f, shapeMask : vec4f, shadow3D : bool) -> vec3f {
    if (col.a == 0.0 || !lightReachesLayer(sm.y)) { return vec3f(0.0); }
    var L : vec3f;
    var atten = 1.0;
    var castShadow = true;
    if (pd.z < 0.5) {
        let toL = lightVector(pd, sh, worldPos);
        let dist = lightDistance(toL);
        atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);
        L = towardLight(toL, N);
    } else if (pd.z < 1.5) {
        L = normalize(-vec3f(pd.xy, pd.w));
        var toLight = vec2f(0.0, 0.0);
        if (dot(pd.xy, pd.xy) > 1e-8) { toLight = normalize(-pd.xy); }
        castShadow = sh.y > 0.0 && dot(toLight, toLight) > 0.5;
    } else {
        let toL = lightVector(pd, sh, worldPos);
        let dist = lightDistance(toL);
        atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);
        L = towardLight(toL, N);
        atten *= spotCone(sp, sh, toL, dist);
    }
#ifndef ES_LIGHT_DIRECT
    if (masked && col.a > 0.0 && atten > 0.0) {
        if (fo.w >= 0.0) { atten *= min(mask2DChannel(shapeMask, fo.w), 1.0); }
        if (castShadow && fo.z > 0.0 && sm.w >= 0.0 && atten > 0.0) {
            var hidden = 0.0;
            if (sm.w < 3.5) { hidden = mask2DChannel(shadowMask, sm.w); }
            else { hidden = mask2DChannel(shapeMask, sm.w - 4.0); }
            atten *= mix(1.0, 1.0 - min(hidden, 1.0), fo.z);
        }
    }
#endif
    if (shadow3D && (sm.y % 8.0) * fo.z > 0.0 && atten > 0.0) {
        atten *= mix(1.0,
                     shadowFactor3D(worldPos, N, L, vec2f(sh.x, sm.z), i32(sm.x), i32(sm.y % 8.0)),
                     fo.z);
    }
    if (g_gloss2D > 0.0) {
        let NdotH = max(dot(N, normalize(L + vec3f(0.0, 0.0, 1.0))), 1e-4);
        g_specular2D += col.rgb * (col.a * atten * max(dot(N, L), 0.0) * pow(NdotH, g_gloss2D));
    }
    return col.rgb * (col.a * max(dot(N, L), 0.0) * atten);
}
// `reach`: bit i set when loop light i can reach this quad at all (see the GLSL twin); the rest are not worked out.
// The 2D scene's gathered light; see the GLSL twin. A load and not a sample: the unit carries no sampler binding.
#ifndef ES_SURFACE_3D
@group(1) @binding(32) var u_radiance2D : texture_2d<f32>;
fn radiance2D(worldPos : vec2f, N : vec3f) -> vec3f {
    if (lc.u_reflParams.w <= 0.0) { return vec3f(0.0); }
    let clip = frame.projection * vec4f(worldPos, 0.0, 1.0);
    if (clip.w <= 0.0) { return vec3f(0.0); }
    let uv = clip.xy / clip.w / (1.0 + 2.0 * lc.u_ambientGround.w) * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return vec3f(0.0); }
    let full = vec2i(textureDimensions(u_radiance2D, 0));
    let size = vec2i(full.x / 2, full.y);
    let side = vec2i(size.x, 0);
    let q = uv * vec2f(size) - 0.5;
    let lo = clamp(vec2i(floor(q)), vec2i(0), size - vec2i(1));
    let hi = min(lo + vec2i(1), size - vec2i(1));
    let f = clamp(q - vec2f(lo), vec2f(0.0), vec2f(1.0));
    let a = mix(textureLoad(u_radiance2D, lo, 0).rgb, textureLoad(u_radiance2D, vec2i(hi.x, lo.y), 0).rgb, f.x);
    let b = mix(textureLoad(u_radiance2D, vec2i(lo.x, hi.y), 0).rgb, textureLoad(u_radiance2D, hi, 0).rgb, f.x);
    let la = mix(textureLoad(u_radiance2D, lo + side, 0).rg, textureLoad(u_radiance2D, vec2i(hi.x, lo.y) + side, 0).rg, f.x);
    let lb = mix(textureLoad(u_radiance2D, vec2i(lo.x, hi.y) + side, 0).rg, textureLoad(u_radiance2D, hi + side, 0).rg, f.x);
    let facing = max(N.z + dot(N.xy, mix(la, lb, f.y)), 0.0);
    return mix(a, b, f.y) * (lc.u_reflParams.w * facing);
}
#else
fn radiance2D(worldPos : vec2f, N : vec3f) -> vec3f { return vec3f(0.0); }
#endif

fn applyLighting2DReach(albedo : vec3f, N : vec3f, worldPos : vec2f, ao : f32, reach : u32) -> vec3f {
#ifdef ES_SURFACE_ONLY
    return albedo;
#else
    let P = vec3f(worldPos, 0.0);
    g_probePos = P;
    var lit = indirectIrradiance(N) * ao;
#ifndef ES_LIGHT_DIRECT
    lit += radiance2D(worldPos, N) * ao;
#endif
    var masked = false;
    var shadowMask = vec4f(0.0);
    var shapeMask = vec4f(0.0);
#ifndef ES_LIGHT_DIRECT
    if (lc.u_mask2DRect.z > 0.0) {
        let maskUv = mask2DUv(worldPos);
        if (!(maskUv.x < 0.0)) {
            masked = true;
            shadowMask = frameScreenTexel(maskUv, 0);
            shapeMask = frameScreenTexel(maskUv, 1);
        }
    }
#endif
    // The screen tile this pixel is in says which lights can reach it (see the GLSL twin): the fourth word is the loop's own sixteen.
    var reachBits = reach;
#ifndef ES_LIGHT_DIRECT
    let tiledCount = i32(lc.tileInfo.x);
    let hasLoopMask = (u32(lc.tileInfo.w) & 1u) != 0u;
    var tileBits = vec4u(0u);
    if (tiledCount > 0 || hasLoopMask) {
        let tileClip = frame.projection * vec4f(P, 1.0);
        let tileNdc = tileClip.xy / max(tileClip.w, 1e-4);
        let tileCount = vec2i(i32(lc.tileInfo.y), i32(lc.tileInfo.z));
        let tile = clamp(vec2i(floor((tileNdc * 0.5 + 0.5) * vec2f(tileCount))), vec2i(0), tileCount - vec2i(1));
        tileBits = lc.tileMask[tile.y * tileCount.x + tile.x];
        if (hasLoopMask) { reachBits = reachBits & tileBits.w; }
    }
#endif
    let lightCount = i32(lc.u_ambient.a);
    for (var i = 0; i < lightCount; i++) {
        if (((reachBits >> u32(i)) & 1u) == 0u) { continue; }
        lit += shadeLight2D(lc.u_lights[i].posDir, lc.u_lights[i].color, lc.u_lights[i].spot, lc.u_lights[i].shadow,
                            lc.u_lights[i].shadowMap, lc.u_lights[i].falloff, N, P, masked, shadowMask, shapeMask, true);
    }
#ifndef ES_LIGHT_DIRECT
    if (tiledCount > 0) {
        // One loop over the lights the tile can hold: see the GLSL twin.
        for (var k = 0; k < tiledCount; k++) {
            var bits = tileBits.z;
            if (k < 32) { bits = tileBits.x; } else if (k < 64) { bits = tileBits.y; }
            if (bits == 0u) { k = k | 31; continue; }
            if ((bits & (1u << u32(k & 31))) == 0u) { continue; }
            lit += shadeLight2D(lc.tiledLights[k].posDir, lc.tiledLights[k].color, lc.tiledLights[k].spot,
                                lc.tiledLights[k].shadow, lc.tiledLights[k].shadowMap, lc.tiledLights[k].falloff,
                                N, P, masked, shadowMask, shapeMask, false);
        }
    }
#endif
    return albedo * lit;
#endif
}
fn applyLighting2DAO(albedo : vec3f, N : vec3f, worldPos : vec2f, ao : f32) -> vec3f {
    return applyLighting2DReach(albedo, N, worldPos, ao, 65535u);
}
fn applyLighting2D(albedo : vec3f, N : vec3f, worldPos : vec2f) -> vec3f {
    return applyLighting2DAO(albedo, N, worldPos, 1.0);
}
// The same, for a sprite that knows its layer: layerLane is the varying the vertex stage wrote (v_lightLayer). A negative lane carries,
// above the layer, which lights reach the quad (packSpriteLightLane); the sixteenth light has no bit and is always worked out.
fn applyLighting2DLayer(albedo : vec3f, N : vec3f, worldPos : vec2f, layerLane : f32) -> vec3f {
    let lane = abs(layerLane);
    let reachLane = floor(lane * 0.001953125);
    g_surfaceLayer = lane - reachLane * 512.0;
    var reach = 65535u;
    if (layerLane < 0.0) { reach = u32(reachLane) + 32768u; }
    return applyLighting2DReach(albedo, N, worldPos, 1.0, reach);
}
// See the GLSL twin.
fn applyLighting2DSpecular(albedo : vec3f, N : vec3f, worldPos : vec2f, layerLane : f32, specular : vec3f, gloss : f32) -> vec3f {
    g_gloss2D = max(gloss, 0.0);
    g_specular2D = vec3f(0.0);
    let lit = applyLighting2DLayer(albedo, N, worldPos, layerLane);
    g_gloss2D = 0.0;
    return lit + specular * g_specular2D;
}
)";

// Blanks a hand-written `layout(std140) uniform <block> {...};` out of a GLSL
// stage: shaders predating the injected block still carry their own, and one
// block declared twice never links. Blanked (not cut) so line remapping lands.
std::string blankUniformBlock(const std::string& src, const std::string& blockName) {
    const std::string needle = "uniform " + blockName;
    const usize at = src.find(needle);
    if (at == std::string::npos) return src;

    const usize lineStart = src.rfind('\n', at) == std::string::npos ? 0 : src.rfind('\n', at) + 1;
    // Only a declaration counts: the same words inside a comment must survive.
    const std::string prefix = src.substr(lineStart, at - lineStart);
    if (prefix.find_first_not_of(" \t") != std::string::npos
        && prefix.find("layout") == std::string::npos) {
        return src;
    }
    const usize open = src.find('{', at);
    if (open == std::string::npos) return src;
    const usize close = src.find("};", open);
    if (close == std::string::npos) return src;

    std::string out = src;
    for (usize i = lineStart; i < close + 2; ++i) {
        if (out[i] != '\n') out[i] = ' ';
    }
    return out;
}

std::string trimWs(const std::string& s) {
    const usize a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return {};
    const usize b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

// An #if / #elif condition over the feature set: defined(NAME), defined NAME, a bare
// NAME (a feature is #defined to 1 on the GLSL side, anything else reads 0), integer
// literals, !, &&, || and parentheses.
class ConditionParser {
public:
    ConditionParser(const std::string& text, const std::unordered_set<std::string>& defined)
        : s_(text), defined_(defined) {}

    bool evaluate() { return orExpr(); }

private:
    void skipWs() { while (i_ < s_.size() && (s_[i_] == ' ' || s_[i_] == '\t' || s_[i_] == '\r')) ++i_; }
    bool eat(const char* tok) {
        skipWs();
        const usize n = std::strlen(tok);
        if (s_.compare(i_, n, tok) != 0) return false;
        i_ += n;
        return true;
    }
    std::string ident() {
        skipWs();
        const usize start = i_;
        while (i_ < s_.size() && (std::isalnum(static_cast<unsigned char>(s_[i_])) || s_[i_] == '_')) ++i_;
        return s_.substr(start, i_ - start);
    }
    bool orExpr() {
        bool v = andExpr();
        while (eat("||")) v = andExpr() || v;
        return v;
    }
    bool andExpr() {
        bool v = unary();
        while (eat("&&")) v = unary() && v;
        return v;
    }
    bool unary() {
        if (eat("!")) return !unary();
        if (eat("(")) {
            const bool v = orExpr();
            eat(")");
            return v;
        }
        const std::string word = ident();
        if (word == "defined") {
            const bool paren = eat("(");
            const bool v = defined_.count(ident()) != 0;
            if (paren) eat(")");
            return v;
        }
        if (!word.empty() && std::isdigit(static_cast<unsigned char>(word[0]))) return std::strtol(word.c_str(), nullptr, 0) != 0;
        return defined_.count(word) != 0;
    }

    const std::string& s_;
    const std::unordered_set<std::string>& defined_;
    usize i_ = 0;
};

// WGSL has no preprocessor, so feature permutations resolve at assembly time over the assembled text, with the
// feature set as the defined names. GLSL keeps real #defines for the driver, so both targets see the same variants.
std::string preprocessConditionals(const std::string& source, const std::vector<std::string>& features) {
    const std::unordered_set<std::string> defined(features.begin(), features.end());
    struct Frame {
        bool parentActive;  ///< Whether the enclosing region emits lines.
        bool taken;         ///< A branch of this #if chain has already emitted.
        bool active;        ///< The current branch emits lines.
    };
    std::vector<Frame> stack;
    auto activeNow = [&]() { return stack.empty() || stack.back().active; };

    std::string out;
    out.reserve(source.size());
    LineReader in(source);
    std::string line;
    while (in.next(line)) {
        const std::string lead = ltrim(line);
        if (lead.rfind("#ifdef", 0) == 0 || lead.rfind("#ifndef", 0) == 0) {
            const bool neg = lead.rfind("#ifndef", 0) == 0;
            const std::string name = trimWs(lead.substr(neg ? 7 : 6));
            const bool parent = activeNow();
            const bool cond = parent && ((defined.count(name) != 0) != neg);
            stack.push_back(Frame{parent, cond, cond});
            continue;
        }
        if (lead.rfind("#if", 0) == 0 && (lead.size() == 3 || lead[3] == ' ' || lead[3] == '\t' || lead[3] == '(' || lead[3] == '!')) {
            const bool parent = activeNow();
            const bool cond = parent && ConditionParser(lead.substr(3), defined).evaluate();
            stack.push_back(Frame{parent, cond, cond});
            continue;
        }
        if (lead.rfind("#elif", 0) == 0 && !stack.empty()) {
            const bool cond = ConditionParser(lead.substr(5), defined).evaluate();
            Frame& f = stack.back();
            f.active = f.parentActive && !f.taken && cond;
            f.taken = f.taken || f.active;
            continue;
        }
        if (lead.rfind("#else", 0) == 0 && !stack.empty()) {
            Frame& f = stack.back();
            f.active = f.parentActive && !f.taken;
            f.taken = true;
            continue;
        }
        if (lead.rfind("#endif", 0) == 0) {
            if (!stack.empty()) stack.pop_back();
            continue;
        }
        if (activeNow()) {
            out += line;
            out += '\n';
        }
    }
    return out;
}

const char* stageName(ShaderStage stage) {
    return stage == ShaderStage::Vertex ? "vertex" : "fragment";
}

// The WGSL assembly: the stage's twin body behind the per-language injected
// headers, then the assembly-time feature preprocessor. Platform variants and
// sharedCode are GLSL-only mechanisms — twins carry their own helpers.
// headerLineCount is exact when the body carries no #if lines (removed lines
// shift the compile-log remap; acceptable for hand-authored twins).
ShaderParser::AssembledStage assembleWGSLStage(const ParsedShader& parsed,
                                               ShaderStage stage,
                                               const std::vector<std::string>& features) {
    ShaderParser::AssembledStage result;
    if (!parsed.valid) return result;

    auto bodyIt = parsed.wgslStages.find(stage);
    if (bodyIt == parsed.wgslStages.end()) {
        ES_LOG_ERROR("Shader '{}' has no WGSL twin for the {} stage (add '#pragma {} wgsl')",
                     parsed.name, stageName(stage), stageName(stage));
        return result;
    }

    // A `wgsl full` twin is a self-contained program (the cook-generated shape):
    // it carries its own declarations at the engine's binding conventions, so
    // injecting the shared headers would double-declare them.
    auto fullIt = parsed.wgslStageFull.find(stage);
    if (fullIt != parsed.wgslStageFull.end() && fullIt->second) {
        result.source = preprocessConditionals(bodyIt->second, features);
        result.headerLineCount = 0;
        return result;
    }

    TextBuilder assembled;
    u32 headerLines = 0;
    auto inject = [&](const std::string& s) {
        assembled << s;
        headerLines += countNewlines(s);
    };

    const bool lit = parsed.domain == "Lit";
    if (stage == ShaderStage::Fragment && parsed.wgslVertexIsCanonical) {
        // The canonical vertex's varying interface (domain-shaped). Fragment-only twins run under the batch conventions (PostProcess
        // reads its input/scene as t0/s0 and t1/s1); the units a body names are declared at the end (wgslReachedTextureDecls), and only
        // those: every batch unit declared whether read or not put eight textures in a stage that reads one, which is what took a
        // lit material past the 16 sampled textures a stage has (tools/check-texture-budget.mjs).
        inject(parsed.domain == "PostProcess" ? wgslPPVSOut() : wgslCanonicalVSOut(lit));
    }
    inject(kFrameConstantsWGSL);
    inject(kFrameHeaderWGSL);
    inject(kPerspectiveSceneDepthWGSL);
    inject(kSceneDepthWGSL);
    inject(kTimeHeaderWGSL);
    if (parsed.materialBlockSize > 0) {
        std::string block = "struct MaterialConstants {\n";
        for (const auto& p : parsed.properties) {
            if (!p.fromParam || p.std140Offset < 0) continue;
            block += "    " + p.name + " : " + wgslTypeName(p.type) + ",\n";
        }
        block += "};\n"
                 "@group(0) @binding(1) var<uniform> mc : MaterialConstants;\n";
        inject(block);
    }
    std::string bodyText = bodyIt->second;
    // A hand-written vertex stage says where the shared morph helpers go (see morphHelpersWGSL).
    if (stage == ShaderStage::Vertex) fillHook(bodyText, "@@ES_MORPH@@", morphHelpersWGSL());
    // No hook still clears the marker, as on the GLSL side: what is left must be a shader with no trace of one.
    if (stage == ShaderStage::Vertex && parsed.wgslVertexHook.empty()) fillHook(bodyText, "@@ES_VERTEX_HOOK@@", "");
    if (stage == ShaderStage::Vertex && !parsed.wgslVertexHook.empty()) {
        fillHook(bodyText, "@@ES_VERTEX_HOOK@@", parsed.wgslVertexHook);
        // A material's vertex hook may read its textures too (a height field the surface is lifted by): the ones it names are declared
        // for this stage as well, and the device then makes their bindings visible to it.
        inject(wgslMaterialTextureDecls(parsed, bodyText, &parsed.wgslVertexHook));
    } else if (stage == ShaderStage::Vertex && !parsed.wgslVertexIsCanonical) {
        // Explicit vertex stages (including forward light projection) can sample
        // the same named material textures as canonical displacement hooks.
        inject(wgslMaterialTextureDecls(parsed, bodyText, &bodyText));
    }
    if (stage == ShaderStage::Fragment) {
        inject(R"(
fn sceneFragmentLogDepth(viewDepth : f32, clipPlanes : vec2f, prepass : bool) -> f32 {
    // At extreme clip ratios, fixed-function clipping may round past an authored plane.
    if (!(viewDepth >= clipPlanes.x && viewDepth < clipPlanes.y)) { discard; }
    return sceneLogDepthForRaster(viewDepth, clipPlanes, prepass);
}
)");
        inject(wgslMaterialTextureDecls(parsed, bodyIt->second));
        const bool postLights = parsed.domain == "PostProcess" && parsed.usesLights;
        const bool meshShadows = lit && std::find(features.begin(), features.end(), "ES_RECEIVE_SHADOW") != features.end();
        if (lit || postLights) {
            inject(kLightConstantsWGSL);
            inject(kShadowCascadeWeightWGSL);
            if (postLights || meshShadows) {
                inject(kCloudShadowWGSL);
            }
            else inject("fn cloudShadow3D(worldPos : vec3f, t : i32) -> f32 { return 1.0; }\n");
        }
        if (lit) { inject(kLitHeaderWGSL); inject(WATER_SUN_WGSL); }
        if (postLights) inject(kPostLightHeaderWGSL);
        if (postLights || meshShadows) inject(kSunVisibilityWGSL);
        inject(kColorHelpersWGSL);
    }
    // The records, for a stage that names them — the same question, and the same
    // answer, as the GLSL side. Before the texture completion below, so the unit
    // this reaches for is one of the ones it sees.
    if (stage == ShaderStage::Vertex && namesRecords(bodyIt->second)) {
        inject(instanceRecordWGSL());
    }
    // Last, so it sees every declaration made above as well as the body's own. Read with this variant's features
    // applied: a unit declared behind a feature that is off is not declared (the mesh twin's t5 is the bake's, under
    // MESH_LIGHTMAP), and one reached only behind such a feature is not reached.
    inject(wgslReachedTextureDecls(preprocessConditionals(assembled.str(), features), preprocessConditionals(bodyIt->second, features),
                                   parsed.domain == "PostProcess"));

    fillHook(bodyText, "@@ES_WORLD_VERTEX_DECL@@",
        std::find(features.begin(), features.end(), "ES_VERTEX_WORLD_POSITION") != features.end() ?
            "var<private> es_vertexWorldPosition : vec4f;\n" : "");
    assembled << bodyText;

    result.source = preprocessConditionals(assembled.str(), features);
    result.headerLineCount = headerLines;
    return result;
}

}  // namespace

bool ShaderParser::s_linearColor = false;

std::string ShaderParser::canonicalVaryingsWGSL(const ParsedShader& parsed) {
    if (!parsed.valid || !parsed.vertexIsCanonical) return {};
    return wgslCanonicalVSOut(parsed.domain == "Lit");
}

bool ShaderParser::fragmentWritesDepth(const std::string& fragment, ShaderTargetLanguage target,
                                       const std::vector<std::string>& features) {
    if (target == ShaderTargetLanguage::WGSL) {
        return findWord(fragment, "frag_depth") != std::string::npos;
    }
    return findWord(preprocessConditionals(fragment, features), "gl_FragDepth") != std::string::npos;
}

void ShaderParser::setLinearColorSpace(bool linear) { s_linearColor = linear; }
bool ShaderParser::linearColorSpace() { return s_linearColor; }

ShaderParser::AssembledStage ShaderParser::assembleStageEx(const ParsedShader& parsed,
                                                           ShaderStage stage,
                                                           const std::string& platform,
                                                           const std::vector<std::string>& featuresIn,
                                                           ShaderTargetLanguage target) {
    // The color space is a process-global compile input: every shader — batch
    // variants, plugin shaders, blit, materials, post effects — sees the same
    // ES_LINEAR world with no per-call-site wiring. It must be set before the
    // renderer compiles shaders; flipping it later requires a reload.
    std::vector<std::string> features = featuresIn;
    if (parsed.lightingDirect && std::find(features.begin(), features.end(), "ES_LIGHT_DIRECT") == features.end()) {
        features.push_back("ES_LIGHT_DIRECT");
    }
    if (parsed.lightingResponse && std::find(features.begin(), features.end(), "ES_LIGHT_RESPONSE") == features.end()) {
        features.push_back("ES_LIGHT_RESPONSE");
    }
    if (s_linearColor
        && std::find(features.begin(), features.end(), "ES_LINEAR") == features.end()) {
        features.push_back("ES_LINEAR");
    }
    // A tangent frame arrives through a varying only a vertex stage that knows about it writes: the engine's own canonical one,
    // or a shader that declares the feature. Any other keeps reading its frame from derivatives, as it always did.
    if (!parsed.vertexIsCanonical
        && std::find(parsed.features.begin(), parsed.features.end(), "MESH_TANGENTS") == parsed.features.end()) {
        features.erase(std::remove(features.begin(), features.end(), std::string("MESH_TANGENTS")), features.end());
    }
    // The mesh's own position is handed down only on the engine's canonical vertex stage, for a mesh draw of a shader that asks for it: it costs a
    // varying, which no other shader should pay.
    const auto has = [](const std::vector<std::string>& list, const char* name) { return std::find(list.begin(), list.end(), name) != list.end(); };
    features.erase(std::remove(features.begin(), features.end(), std::string("MESH_LOCAL_POSITION")), features.end());
    if (parsed.vertexIsCanonical && has(parsed.features, "MESH_LOCAL_POSITION") && has(features, "MESH")) {
        features.push_back("MESH_LOCAL_POSITION");
    }
    features.erase(std::remove(features.begin(), features.end(), std::string("MESH_OBJECT_AXES")), features.end());
    if (parsed.vertexIsCanonical && has(parsed.features, "MESH_OBJECT_AXES") && has(features, "MESH")) {
        features.push_back("MESH_OBJECT_AXES");
    }
    // Procedural mesh hooks may output a position in the renderer's world space.
    // Skinned meshes use their bone pose and have no model-space override.
    features.erase(std::remove(features.begin(), features.end(), std::string("ES_VERTEX_WORLD_POSITION")), features.end());
    const bool canonicalMesh = target == ShaderTargetLanguage::WGSL ? parsed.wgslVertexIsCanonical : parsed.vertexIsCanonical;
    const auto& vertexHook = target == ShaderTargetLanguage::WGSL ? parsed.wgslVertexHook : parsed.vertexHook;
    // An opted-in hook writes coverage into the colour varying's alpha without having it tinted as vertex colour.
    features.erase(std::remove(features.begin(), features.end(), std::string("ES_VERTEX_COVERAGE")), features.end());
    if (canonicalMesh && has(features, "MESH") && !vertexHook.empty() && has(parsed.features, "ES_VERTEX_COVERAGE")) {
        features.emplace_back("ES_VERTEX_COVERAGE");
    }
    if (!vertexHook.empty() && !has(features, "SKINNED") && has(parsed.features, "ES_VERTEX_WORLD_POSITION")
        && ((canonicalMesh && has(features, "MESH")) || has(features, "ES_MATERIAL_VERTEX"))) {
        features.emplace_back("ES_VERTEX_WORLD_POSITION");
    }
    if (target == ShaderTargetLanguage::WGSL) {
        return assembleWGSLStage(parsed, stage, features);
    }
    AssembledStage result;

    if (!parsed.valid) return result;

    auto stageIt = parsed.stages.find(stage);
    if (stageIt == parsed.stages.end()) return result;

    TextBuilder assembled;
    u32 headerLines = 0;

    if (!parsed.version.empty()) {
        assembled << "#version " << parsed.version << "\n";
        ++headerLines;
    }
    // gl_DrawID, for a vertex stage that reads a record (see instanceRecordGLSLDecls).
    if (glslMultiDraw() && stage == ShaderStage::Vertex) {
        const auto named = parsed.stages.find(stage);
        if (named != parsed.stages.end() && namesRecords(named->second)) {
            assembled << "#ifndef VULKAN\n#extension GL_ANGLE_multi_draw : require\n#endif\n";
            headerLines += 3;
        }
    }

    // Feature #defines go right after #version (GLSL requires #version first), so the
    // shader body can #ifdef compile-time variants. Counted into headerLines so the
    // compile-log line remap stays accurate.
    for (const auto& f : features) {
        assembled << "#define " << f << " 1\n";
        ++headerLines;
    }

    // sRGB transfer helpers, available to every fragment stage in both modes —
    // authored bodies branch on ES_LINEAR. Exact piecewise IEC 61966-2-1, so the
    // CPU-side conversions (light/clear colors) match bit-for-bit within fp32.
    if (stage == ShaderStage::Fragment) {
        static const char* kColorHelpers =
            "highp vec3 srgbToLinear(highp vec3 c) {\n"
            "    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));\n"
            "}\n"
            "highp vec3 linearToSrgb(highp vec3 c) {\n"
            "    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));\n"
            "}\n"
            // The display curve, one definition for every stage that needs it:
            // Narkowicz ACES. A tonemap is the OUTPUT transform, so a chain that
            // carries one applies it once, in the pass that also encodes.
            "highp vec3 acesFilmic(highp vec3 x) {\n"
            "    x = max(x, vec3(0.0));\n"
            "    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);\n"
            "}\n"
            // Khronos PBR Neutral (Apache-2.0, KhronosGroup/ToneMapping): hue and saturation
            // survive the curve, so a lit red stays red where ACES walks it to cream.
            "highp vec3 pbrNeutral(highp vec3 c) {\n"
            "    c = max(c, vec3(0.0));\n"
            "    const highp float startCompression = 0.8 - 0.04;\n"
            "    const highp float desaturation = 0.15;\n"
            "    highp float x = min(c.r, min(c.g, c.b));\n"
            "    highp float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;\n"
            "    c -= offset;\n"
            "    highp float peak = max(c.r, max(c.g, c.b));\n"
            "    if (peak < startCompression) return c;\n"
            "    const highp float d = 1.0 - startCompression;\n"
            "    highp float newPeak = 1.0 - d * d / (peak + d - startCompression);\n"
            "    c *= newPeak / peak;\n"
            "    highp float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);\n"
            "    return mix(c, newPeak * vec3(1.0, 1.0, 1.0), g);\n"
            "}\n";
        assembled << kColorHelpers;
        headerLines += countNewlines(kColorHelpers);
    }

    // The per-frame view-projection, injected identically into every stage (a block
    // declared two ways does not link) and engine-owned, so it cannot drift from the
    // std140 mirror in FrameConstants.hpp. highp: fragment has no default this early.
    // worldFromDepth takes the fullscreen pass's v_texCoord and a raw sample.
    // The frame supplies the clip range so a GLSL shader also sees the right
    // projection if it was cooked into a full WGSL program.
    static const char* kFrameHeader =
        "layout(std140) uniform FrameConstants {\n"
        "    highp mat4 u_projection;\n"
        "    highp vec4 u_camera;\n"  // xyz = eye (w=1) or direction toward it (w=0)
        "    highp mat4 u_inverseViewProjection;\n"
        "    highp vec4 u_renderOrigin;\n"  // xyz: what a position here is taken from, to be the world's own
        "    highp vec4 u_raster;\n"
        "    highp vec4 u_sceneDistanceFogRange;\n"
        "    highp vec4 u_sceneDistanceFogColor;\n"
        "    highp vec4 u_sceneDistanceFogRect;\n"
        "    highp vec4 u_perspectiveClipPlanes;\n"
        "    highp vec4 u_renderOriginLow;\n"
        "    highp vec4 u_sceneCamera;\n"
        "};\n"
        "highp vec3 viewDirection(in highp vec3 worldPos) {\n"
        "    return u_camera.w > 0.5 ? normalize(u_camera.xyz - worldPos) : u_camera.xyz;\n"
        "}\n"
        "highp float sceneClipNearZ() { return u_raster.w; }\n"
        "// Cancel the eye before adding local detail. sceneDepthRasterClip restores the Z offset.\n"
        "highp vec4 sceneMeshClip(highp mat4 model, highp vec3 local, highp vec4 world) {\n"
        "    if (u_perspectiveClipPlanes.w <= 0.0) return u_projection * world;\n"
        "    highp vec3 origin = model[3].xyz - u_camera.xyz;\n"
        "    highp vec3 offset = origin + mat3(model) * local;\n"
        "    return u_projection * vec4(offset, 0.0);\n"
        "}\n"
        "highp vec4 sceneDepthRasterClip(in highp vec4 clip) {\n"
        "    highp vec4 planes = u_perspectiveClipPlanes;\n"
        "    if (planes.z > 0.5) {\n"
        "        clip.z = 0.5 * clip.w - (0.5 - sceneClipNearZ()) * planes.x;\n"
        "    } else if (planes.w > 0.0) {\n"
        "        clip.z = clip.w - (planes.y - clip.w) * planes.w;\n"
        "    }\n"
        "    return clip;\n"
        "}\n"
        "highp float sceneDepthFromClip(in highp vec4 clip) {\n"
        "    highp float nearZ = sceneClipNearZ();\n"
        "    return (clip.z / clip.w - nearZ) / (1.0 - nearZ);\n"
        "}\n"
        "highp float sceneLogDepth(in highp float viewDepth, in highp vec2 clipPlanes) {\n"
        "    highp float nearLog = log2(clipPlanes.x);\n"
        "    highp float span = log2(clipPlanes.y) - nearLog;\n"
        "    return clamp((log2(max(viewDepth, clipPlanes.x)) - nearLog) / span, 0.0, 1.0);\n"
        "}\n"
        "highp float sceneViewDepthFromLogDepth(in highp float depth, in highp vec2 clipPlanes) {\n"
        "    return exp2(mix(log2(clipPlanes.x), log2(clipPlanes.y), depth));\n"
        "}\n"
        "// Reserve clear depth and apply the prepass bias in the same encoding as the colour draw.\n"
        "highp float sceneLogDepthForRaster(in highp float viewDepth, in highp vec2 clipPlanes, in bool prepass) {\n"
        "    if (viewDepth >= clipPlanes.y) return 1.0;\n"
        "    const highp float quantum = 1.0 / 16777216.0;\n"
        "    highp float depth = min(sceneLogDepth(viewDepth, clipPlanes), 1.0 - quantum);\n"
        "    return min(depth + (prepass ? 2.0 * quantum : 0.0), 1.0);\n"
        "}\n"
        "highp vec3 scenePerspectiveRay(in highp mat4 p, in highp vec2 uv) {\n"
        "    highp vec3 x = vec3(p[0].x, p[1].x, p[2].x);\n"
        "    highp vec3 y = vec3(p[0].y, p[1].y, p[2].y);\n"
        "    highp vec3 w = vec3(p[0].w, p[1].w, p[2].w);\n"
        "    highp vec3 rayX = cross(y, w);\n"
        "    highp vec2 ndc = uv * 2.0 - 1.0;\n"
        "    return (rayX * ndc.x + cross(w, x) * ndc.y + cross(x, y)) / dot(x, rayX);\n"
        "}\n"
        "highp float scenePerspectiveDepthToView(in highp float depth, in highp vec3 planes) {\n"
        "    if (depth == 0.0) return planes.x;\n"
        "    if (depth == 1.0) return planes.y;\n"
        "    if (planes.z > 0.5) return sceneViewDepthFromLogDepth(depth, planes.xy);\n"
        "    // Reciprocal axial distance varies linearly with window depth.\n"
        "    return 1.0 / ((1.0 - depth) / planes.x + depth / planes.y);\n"
        "}\n"
        "highp vec3 perspectiveRayPerViewDepth(in highp vec2 uv) {\n"
        "    return scenePerspectiveRay(u_projection, uv);\n"
        "}\n"
        "highp vec3 worldFromPerspectiveViewDepth(in highp vec2 uv, in highp float viewDepth) {\n"
        "    return u_camera.xyz + perspectiveRayPerViewDepth(uv) * viewDepth;\n"
        "}\n"
        "highp float scenePerspectiveBoundaryDepth(in highp float depth) {\n"
        "    if (u_camera.w <= 0.5) return 0.0;\n"
        "    if (depth == 0.0) return u_perspectiveClipPlanes.x;\n"
        "    if (depth == 1.0) return u_perspectiveClipPlanes.y;\n"
        "    return 0.0;\n"
        "}\n"
        "highp float sceneAuthoredPerspectiveViewDepth(in highp float depth) {\n"
        "    highp vec3 planes = u_perspectiveClipPlanes.xyz;\n"
        "    if (u_camera.w <= 0.5 || planes.x <= 0.0 || planes.y <= planes.x || depth < 0.0 || depth > 1.0) return 0.0;\n"
        "    return scenePerspectiveDepthToView(depth, planes);\n"
        "}\n"
        "highp float sceneViewDepth(in highp vec2 uv, in highp float depth) {\n"
        "    highp float viewDepth = sceneAuthoredPerspectiveViewDepth(depth);\n"
        "    if (viewDepth > 0.0) return viewDepth;\n"
        "    highp vec2 xy = uv * 2.0 - 1.0;\n"
        "    highp mat4 inv = u_inverseViewProjection;\n"
        "    highp vec4 row = vec4(inv[0].w, inv[1].w, inv[2].w, inv[3].w);\n"
        "    highp float nearZ = sceneClipNearZ();\n"
        "    if (u_camera.w > 0.5 && depth >= 1.0 - 1.0 / 1048576.0) {\n"
        "        return 1.0 / (dot(row.xy, xy) + (row.z + row.w) - row.z * ((1.0 - nearZ) * (1.0 - depth)));\n"
        "    }\n"
        "    return 1.0 / dot(row, vec4(xy, depth * (1.0 - nearZ) + nearZ, 1.0));\n"
        "}\n"
        "highp vec3 worldFromDepth(in highp vec2 uv, in highp float depth) {\n"
        "    highp float viewDepth = sceneAuthoredPerspectiveViewDepth(depth);\n"
        "    if (viewDepth > 0.0) return worldFromPerspectiveViewDepth(uv, viewDepth);\n"
        "    highp float nearZ = sceneClipNearZ();\n"
        "    highp vec4 clip = vec4(uv * 2.0 - 1.0, depth * (1.0 - nearZ) + nearZ, 1.0);\n"
        "    if (u_camera.w > 0.5 && depth >= 1.0 - 1.0 / 1048576.0) {\n"
        "        highp mat4 inv = u_inverseViewProjection;\n"
        "        highp vec4 ray = inv[0] * clip.x + inv[1] * clip.y + (inv[2] + inv[3]);\n"
        "        highp vec4 point = ray - inv[2] * ((1.0 - nearZ) * (1.0 - depth));\n"
        "        return point.xyz / point.w;\n"
        "    }\n"
        "    highp vec4 world = u_inverseViewProjection * clip;\n"
        "    return world.xyz / world.w;\n"
        "}\n"
        "highp float distanceToEye(in highp vec3 worldPos) {\n"
        "    return u_camera.w > 0.5 ? length(worldPos - u_camera.xyz) : -dot(worldPos, u_camera.xyz);\n"
        "}\n"
        "highp vec2 sceneUv(in highp vec3 worldPos) {\n"
        "    highp vec4 clip = u_projection * vec4(worldPos, 1.0);\n"
        "    return clamp(clip.xy / max(clip.w, 1e-4) * 0.5 + 0.5, vec2(0.001), vec2(0.999));\n"
        "}\n"
        "// Keep local distances in R and large distances in a scaled half in B. A power-of-two scale preserves the half's significand.\n"
        "// The residual in A restores precision and leaves alpha near 0.5, distinct from the white fallback. G marks sky.\n"
        "const highp float ES_SCENE_DISTANCE_SCALE = 65536.0;\n"
        "highp float sceneDistanceBase(in highp vec2 halves) {\n"
        "    return abs(halves.x) < 65000.0 ? halves.x : halves.y * ES_SCENE_DISTANCE_SCALE;\n"
        "}\n"
        "highp vec4 packSceneDistance(in highp float eyeDistance) {\n"
        "    highp float distance = clamp(eyeDistance, -65504.0 * ES_SCENE_DISTANCE_SCALE, 65504.0 * ES_SCENE_DISTANCE_SCALE);\n"
        "    highp vec2 halves = unpackHalf2x16(packHalf2x16(clamp(vec2(distance, distance / ES_SCENE_DISTANCE_SCALE), -65504.0, 65504.0)));\n"
        "    highp float base = sceneDistanceBase(halves);\n"
        "    return vec4(halves.x, 0.0, halves.y, 0.5 + (distance - base) / (max(abs(base), 1.0) / 256.0));\n"
        "}\n"
        "highp float sceneDistance(in highp vec4 texel) {\n"
        "    highp float base = sceneDistanceBase(texel.rb);\n"
        "    return base + (texel.a - 0.5) * (max(abs(base), 1.0) / 256.0);\n"
        "}\n";
    assembled << kFrameHeader;
    headerLines += countNewlines(kFrameHeader);
    if (stage == ShaderStage::Fragment) {
        static const char* kFragmentSceneDepth =
            "highp float sceneFragmentLogDepth(in highp float viewDepth, in highp vec2 clipPlanes, in bool prepass) {\n"
            "    if (!(viewDepth >= clipPlanes.x && viewDepth < clipPlanes.y)) discard;\n"
            "    return sceneLogDepthForRaster(viewDepth, clipPlanes, prepass);\n"
            "}\n";
        assembled << kFragmentSceneDepth;
        headerLines += countNewlines(kFragmentSceneDepth);
    }

    // Engine-owned frame block, injected into every stage (identical in both, so the
    // program links). u_time = (elapsed s, delta s, view exposure EV, 0); u_viewport = canvas
    // (w, h, 1/w, 1/h) in pixels; binding 3 (Shader::compile).
    static const char* kTimeHeader =
        "layout(std140) uniform TimeConstants { highp vec4 u_time; highp vec4 u_viewport; highp vec4 u_quality; highp vec4 u_shadowTaps[61]; };\n";
    assembled << kTimeHeader;
    headerLines += countNewlines(kTimeHeader);

    // Auto-generated material params (#pragma param): the std140 MaterialConstants block
    // (non-texture params in declared order == std140 offset order) plus sampler uniforms.
    // Injected after the #defines so both stages share one block and the body can use the
    // params by name. A stage that doesn't reference them just carries an unused block.
    // Members carry an explicit `highp` so the block is self-contained: a fragment shader
    // has no default float precision until its own `precision` line, which follows this
    // injected header — qualifying each member avoids a "no precision specified" error.
    if (parsed.materialBlockSize > 0) {
        assembled << "layout(std140) uniform MaterialConstants {\n";
        ++headerLines;
        for (const auto& p : parsed.properties) {
            if (!p.fromParam || p.std140Offset < 0) continue;
            assembled << "    highp " << glslTypeName(p.type) << " " << p.name << ";\n";
            ++headerLines;
        }
        assembled << "};\n";
        ++headerLines;
    }
    for (const auto& p : parsed.properties) {
        if (p.fromParam && p.type == ShaderPropertyType::Texture) {
            assembled << (p.layered ? "uniform highp sampler2DArray " : "uniform highp sampler2D ") << p.name << ";\n";
            ++headerLines;
        }
    }

    // Lit domain: inject the shared LightConstants block (std140) + the applyLighting2D()
    // helper into the fragment stage. Authors write the surface (albedo) and a world-position
    // varying, then call the helper — the engine owns the std140 layout so a hand-written struct
    // can't silently mismatch renderer/LightConstants.hpp and corrupt lighting. Members + locals
    // carry explicit highp for the same reason MaterialConstants does: a fragment shader has no
    // default float precision until its `precision` line, which follows this injected header.

    if (stage == ShaderStage::Vertex) {
        // Every vertex stage, not only the Lit ones: an unlit mesh reads the same
        // record. Spelled twice because the twin generator compiles this under
        // Vulkan semantics, where gl_InstanceID does not exist.
        assembled << "#ifdef VULKAN\n"
                     "#define ES_INSTANCE_ID gl_InstanceIndex\n"
                     "#else\n"
                     "#define ES_INSTANCE_ID gl_InstanceID\n"
                     "#endif\n";
        headerLines += 5;
        // The records themselves, for a stage that names them. Reached-not-declared
        // is how wgslReachedTextureDecls decides the same question: one author for
        // the declaration, rather than a copy in every shader that reads a record.
        if (namesRecords(stageIt->second)) {
            const std::string decl = instanceRecordGLSLDecls();
            assembled << decl;
            headerLines += static_cast<u32>(std::count(decl.begin(), decl.end(), '\n'));
        }
    }
    // Declared by every Lit vertex because every Lit fragment takes it in. One
    // that never fills it reads slot 0 (the fragment clamps), not garbage.
    if (stage == ShaderStage::Vertex && parsed.domain == "Lit") {
        assembled << "flat out highp float v_probeSlot;\n";
        headerLines += 1;
    }

    // Both material and fullscreen lighting read the same packed block and cloud atlas.
    if (stage == ShaderStage::Fragment && (parsed.domain == "Lit" || (parsed.domain == "PostProcess" && parsed.usesLights))) {
        static const char* kLightConstantsGLSL =
            "struct Light { highp vec4 posDir; highp vec4 color; highp vec4 spot; highp vec4 shadow;"
            " highp vec4 shadowMap; highp vec4 falloff; };\n"
            "layout(std140) uniform LightConstants {\n"
            "    highp vec4 u_ambient;\n"
            "    Light u_lights[16];\n"
            "    highp vec4 u_mask2DRect;\n"      // xy = this camera's corner of a mask, zw its size
            "    highp mat4 u_shadowMatrix[16];\n"  // world -> each atlas tile's clip
            "    highp vec4 u_shadowTile[16];\n"  // xy = origin, z = side, w = bias
            "    highp vec4 u_shadowParams;\n"    // x = has map, y = one atlas texel
            "    highp vec4 u_envIrradiance[9];\n"  // SH9, rgb in xyz; zero = no environment
            "    highp vec4 u_envParams;\n"       // x = has map, y = range, z = maxLod, w = face
            "    highp vec4 u_envTint;\n"         // the ambient light's colour, scaling both halves
            "    highp vec4 u_reflParams;\n"      // x = columns in the bound atlas (1 = sky only)
            "    highp vec4 u_reflBox[30];\n"     // [2i] = column i+1's world min, [2i+1] its max
            "    highp vec4 u_bakedTint;\n"      // what baked indirect light is multiplied by
            "    Light u_tiledLights[96];\n"
            "    highp uvec4 u_tileMask[192];\n"
            "    highp vec4 u_tileInfo;\n"
            "    highp vec4 u_ambientGround;\n"
            "    highp mat4 u_tileView;\n"
            "    highp vec4 u_waterRect, u_waterDepth, u_waterSun;\n"
            "    highp vec4 u_shadowProjection[16];\n"
            "    highp vec4 u_waterPatternPhase;\n"
            "};\n";
        static const char* kCloudShadowGLSL =
            // What of the sun a sky's clouds leave at a world point, from the tile the sky drew it into before the scene (RenderFrame's cloud
            // shadow tile): its alpha, between texels, as the map is coarse and its texels are nearest-sampled. Outside the square, all of it.
            "highp float cloudShadow3D(in highp vec3 worldPos, in int t) {\n"
            "#if !defined(ES_RECEIVE_SHADOW) && !defined(ES_POST_LIGHTS)\n"
            "    return 1.0;\n"
            "#else\n"
            "    highp mat4 lookup = u_shadowMatrix[t];\n"
            "    highp vec3 point = (lookup * vec4(worldPos, 1.0)).xyz;\n"
            "    highp vec2 uv = point.xy * 0.5 + 0.5;\n"
            "    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 1.0;\n"
            // The camera's visible square stays put in the view as the
            // padded atlas tile follows it with a lag.
            "    highp vec4 coverage = u_shadowProjection[t];\n"
            "    highp vec2 fromCenter = abs(point.xy - coverage.xy);\n"
            "    highp float distance = max(fromCenter.x, fromCenter.y);\n"
            "    if (distance >= coverage.z) return 1.0;\n"
            "    highp float weight = 1.0 - smoothstep(coverage.z * 0.875, coverage.z, distance);\n"
            "    highp vec4 bounds = vec4(lookup[0].w, lookup[1].w, lookup[2].w, lookup[3].w);\n"
            "    bool layered = bounds.y > bounds.x;\n"
            "    if (layered && point.z >= max(bounds.y, bounds.w)) return 1.0;\n"
            "    highp vec4 rect = u_shadowTile[t];\n"
            "    highp float texel = u_shadowParams.y;\n"
            "    highp vec2 p = (rect.xy + uv * rect.z) / texel - 0.5;\n"
            "    highp vec2 f = fract(p);\n"
            "    highp vec2 at = (floor(p) + 0.5) * texel;\n"
            "    highp vec2 lo = rect.xy + texel * 0.5;\n"
            "    highp vec2 hi = rect.xy + rect.z - texel * 0.5;\n"
            "    highp vec4 a = textureLod(u_shadowMap, clamp(at, lo, hi), 0.0);\n"
            "    highp vec4 b = textureLod(u_shadowMap, clamp(at + vec2(texel, 0.0), lo, hi), 0.0);\n"
            "    highp vec4 c = textureLod(u_shadowMap, clamp(at + vec2(0.0, texel), lo, hi), 0.0);\n"
            "    highp vec4 d = textureLod(u_shadowMap, clamp(at + vec2(texel), lo, hi), 0.0);\n"
            "    highp vec4 shadow = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);\n"
            // Custom skies keep the alpha-only map. Stock clouds add the
            // part of each layer above a receiver in optical-depth space.
            "    if (!layered || point.z <= min(bounds.x, bounds.z)) return mix(1.0, shadow.a, weight);\n"
            "    highp vec2 above = clamp((bounds.yw - point.z) / max(bounds.yw - bounds.xz, vec2(1e-5)), 0.0, 1.0);\n"
            "    highp vec2 transmit = pow(max(shadow.rg, vec2(1.0 / 255.0)), above);\n"
            "    return 1.0 - weight * shadow.b * (1.0 - transmit.x * transmit.y);\n"
            "#endif\n"
            "}\n";
        if (parsed.domain == "PostProcess") {
            assembled << "#define ES_POST_LIGHTS\n";
            headerLines += 1;
        }
        static const char* kShadowAtlasGLSL =
            "#if defined(ES_RECEIVE_SHADOW) || defined(ES_POST_LIGHTS)\n"
            "uniform highp sampler2D u_shadowMap;\n"
            "#endif\n";
        static const char* kShadowCascadeWeightGLSL =
            "highp float shadowCascadeWeight(in int t, in highp vec3 proj, in highp vec2 uv) {\n"
            "    highp vec4 projection = u_shadowProjection[t];\n"
            "    if (projection.w < 0.5) return 1.0;\n"
            "    highp float texels = u_shadowTile[t].z / u_shadowParams.y;\n"
            "    highp float xy = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)) * texels;\n"
            "    highp float z = min(proj.z, 1.0 - proj.z) * projection.x / (2.0 * max(projection.y, 1e-9));\n"
            "    return smoothstep(0.0, min(12.0, 0.12 * texels), min(xy, z));\n"
            "}\n";
        assembled << kLightConstantsGLSL << kShadowAtlasGLSL << kShadowCascadeWeightGLSL << kCloudShadowGLSL;
        headerLines += countNewlines(kLightConstantsGLSL) + countNewlines(kShadowAtlasGLSL)
                    + countNewlines(kShadowCascadeWeightGLSL) + countNewlines(kCloudShadowGLSL);
    }
    if (stage == ShaderStage::Fragment && parsed.domain == "Lit") {
        static const char* kLitHeader =
            // One run of nine per INSTANCE, not one for the draw: a merged draw
            // holds objects standing in many places. The flag in w tells "no
            // volume" from "a probe in the dark".
            "layout(std140) uniform ProbeConstants {\n"
            "    highp vec4 u_probeIrradiance[10 * 100];\n"
            "    highp vec4 u_probeTail;\n"      // see PROBE_BLOCK_BYTES
            "};\n"
            "layout(std140) uniform PlanarConstants {\n"
            "    highp mat4 u_planarProjection; highp vec4 u_planarParams;\n"
            "};\n"
            "flat in highp float v_probeSlot;\n"
            // The frame's probe atlas, a volume of bricks read per pixel; a variant reading a bake has that sampler on this
            // unit, and only resident 3D surfaces carry the runs that read it — a 2D draw's batch samplers own its unit.
            "#ifdef ES_SURFACE_3D\n"
            "#ifndef MESH_LIGHTMAP\n"
            "uniform highp sampler3D u_probeGrid;\n"
            "#endif\n"
            "#endif\n"
            // Where the surface being lit stands, for that read: set by whatever lights it (the BRDF, envRadiance).
            "highp vec3 g_probePos = vec3(0.0);\n"
            "#ifdef ES_ENV_MAP\n"
            "uniform highp sampler2D u_envMap;\n"
            "#endif\n"
            // The frame's screen layers (EngineTextureUnits.hpp): layer 0 the 2D shadow mask, layer 1 the light-shape mask (or the
            // second shadow mask). Declared for every Lit shader: a sprite receives 2D shadows, and a mesh standing in the same scene
            // receives them. Read texel for texel, the one this fragment was drawn over. Layer 1 is read only for a channel it holds.
            "uniform highp sampler2DArray u_frameScreen;\n"
            "highp vec4 frameScreenTexel(in highp vec2 uv, in int layer) {\n"
            "    ivec2 size = textureSize(u_frameScreen, 0).xy;\n"
            "    ivec2 t = clamp(ivec2(uv * vec2(size)), ivec2(0), size - ivec2(1));\n"
            "    return texelFetch(u_frameScreen, ivec3(t, layer), 0);\n"
            "}\n"
            // The screen-space ambient occlusion at a lit point, from the frame's screen layers: the layer is raster.z less one, zero
            // where no occlusion effect is worked out before lighting (it then darkens the finished picture instead). Found through
            // the camera drawing it, as the effect saw the scene.
            "highp float screenOcclusion(in highp vec3 worldPos) {\n"
            "    if (u_raster.z < 0.5) return 1.0;\n"
            "    highp vec4 clip = u_projection * vec4(worldPos, 1.0);\n"
            "    if (clip.w <= 0.0) return 1.0;\n"
            "    return frameScreenTexel(clip.xy / clip.w * 0.5 + 0.5, int(u_raster.z) - 1).r;\n"
            "}\n"
            // The 2D scene's gathered light (RenderFrameRadiance2D.cpp), on the water sun field's unit: a flat surface reads
            // this and a 3D one the water's field, so no program declares both. Read between texels by hand, as the WGSL twin does.
            "#ifndef ES_SURFACE_3D\n"
            "uniform highp sampler2D u_radiance2D;\n"
            "highp vec3 radiance2D(in highp vec2 worldPos, in highp vec3 N) {\n"
            "    if (u_reflParams.w <= 0.0) return vec3(0.0);\n"
            "    highp vec4 clip = u_projection * vec4(worldPos, 0.0, 1.0);\n"
            "    if (clip.w <= 0.0) return vec3(0.0);\n"
            // The gather reaches past the view by u_ambientGround.w of it on each side.
            "    highp vec2 uv = clip.xy / clip.w / (1.0 + 2.0 * u_ambientGround.w) * 0.5 + 0.5;\n"
            "    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec3(0.0);\n"
            // The light on the left half of the target, the way it leans on the right (RenderFrameRadiance2D.cpp).
            "    ivec2 full = textureSize(u_radiance2D, 0);\n"
            "    ivec2 size = ivec2(full.x / 2, full.y);\n"
            "    ivec2 side = ivec2(size.x, 0);\n"
            "    highp vec2 q = uv * vec2(size) - 0.5;\n"
            "    ivec2 lo = clamp(ivec2(floor(q)), ivec2(0), size - 1);\n"
            "    ivec2 hi = min(lo + 1, size - 1);\n"
            "    highp vec2 f = clamp(q - vec2(lo), 0.0, 1.0);\n"
            "    highp vec3 a = mix(texelFetch(u_radiance2D, lo, 0).rgb, texelFetch(u_radiance2D, ivec2(hi.x, lo.y), 0).rgb, f.x);\n"
            "    highp vec3 b = mix(texelFetch(u_radiance2D, ivec2(lo.x, hi.y), 0).rgb, texelFetch(u_radiance2D, hi, 0).rgb, f.x);\n"
            "    highp vec2 la = mix(texelFetch(u_radiance2D, lo + side, 0).rg, texelFetch(u_radiance2D, ivec2(hi.x, lo.y) + side, 0).rg, f.x);\n"
            "    highp vec2 lb = mix(texelFetch(u_radiance2D, ivec2(lo.x, hi.y) + side, 0).rg, texelFetch(u_radiance2D, hi + side, 0).rg, f.x);\n"
            // A surface facing the eye takes the light as a flat sprite always has; one whose normal map turns it toward the light
            // takes more and one turned away less, as if the light came from 45 degrees above the plane.
            "    highp float facing = max(N.z + dot(N.xy, mix(la, lb, f.y)), 0.0);\n"
            "    return mix(a, b, f.y) * (u_reflParams.w * facing);\n"
            "}\n"
            "#else\n"
            "highp vec3 radiance2D(in highp vec2 worldPos, in highp vec3 N) { return vec3(0.0); }\n"
            "#endif\n"
            // 24 bits of depth across RGB — an 8-bit target is what both backends have
            // in common, and a metre of world depth does not survive 8 of them. The
            // pair lives together: two files would be two chances to disagree.
            "highp vec3 packDepth(in highp float d) {\n"
            "    highp vec3 enc = fract(d * vec3(1.0, 255.0, 65025.0));\n"
            "    return enc - enc.yzz * vec3(1.0 / 255.0, 1.0 / 255.0, 0.0);\n"
            "}\n"
            "highp float unpackDepth(in highp vec3 c) {\n"
            "    return dot(c, vec3(1.0, 1.0 / 255.0, 1.0 / 65025.0));\n"
            "}\n"
            // How far toward the light a lookup has to ask from: one texel of doubt about
            // where the map sampled this surface, plus whatever `reach` texels of it are
            // worth at the angle it stands.
            "highp float stepFor(in highp float texel, in highp float slope,\n"
            "                    in highp float reach) {\n"
            "    return texel * (1.5 * (1.0 + slope) + reach * slope);\n"
            "}\n"
            "highp float shadowDepth(in highp mat4 m, in highp vec3 p) {\n"
            "    highp vec4 c = m * vec4(p, 1.0);\n"
            "    return clamp(c.z / max(c.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);\n"
            "}\n"
            // A tap that leaves its tile reads another map entirely — a neighbouring
            // cube face, which is the least related depth in the atlas.
            // The atlas has no mipmaps. An explicit level also keeps taps independent of derivatives in divergent shadow searches.
            "highp float shadowTap(in highp vec2 at, in highp vec2 lo, in highp vec2 hi,\n"
            "                      in highp float here) {\n"
            "#ifdef ES_RECEIVE_SHADOW\n"
            "    return unpackDepth(textureLod(u_shadowMap, clamp(at, lo, hi), 0.0).rgb) < here\n"
            "        ? 0.0 : 1.0;\n"
            "#else\n"
            "    return 1.0;\n"
            "#endif\n"
            "}\n"
            // Set by a hair shader before it lights: how much of the light a layer of strands takes, per world unit along it.
            "highp float g_hairShadow = 0.0;\n"
            // See the WGSL twin: a shader sets it before it lights to take the shadow as one hard edge.
            "highp float g_shadowHard = 0.0;\n"
            // A spiral, not a table: the golden angle spreads any number of taps evenly
            // over a disc, so the pattern follows the count instead of sitting beside it.
            "highp vec2 diskTap(in int i, in int n, in highp float radius) {\n"
            "    highp float a = float(i) * 2.3999632;\n"
            "    return radius * sqrt((float(i) + 0.5) / float(n)) * vec2(cos(a), sin(a));\n"
            "}\n"
            // The spiral turned point by point, so a wide penumbra grains instead of banding: see the WGSL twin.
            "highp vec2 diskTapSpun(in int i, in int n, in highp float radius, in highp float spin) {\n"
            "    highp float a = float(i) * 2.3999632 + spin;\n"
            "    return radius * sqrt((float(i) + 0.5) / float(n)) * vec2(cos(a), sin(a));\n"
            "}\n"
            "highp float shadowSpin(in highp vec3 worldPos) {\n"
            "    return 6.2831853 * fract(sin(dot(worldPos, vec3(12.9898, 78.233, 37.719))) * 43758.5453);\n"
            "}\n"
            // One edge, as smooth as the map allows: a tent over the 3x3 texels around the point, weighted by where it falls among
            // them. Equal weights step at every texel and the map's grid shows along the edge; a 2x2 still stair-steps it.
            "highp float shadowTent(in highp vec2 at0, in highp vec2 lo, in highp vec2 hi, in highp float depth) {\n"
            "    highp float texelUv = u_shadowParams.y;\n"
            "    highp vec2 f = at0 / texelUv - 1.0;\n"
            "    highp vec2 c = (floor(f) + 0.5) * texelUv;\n"
            "    highp vec2 t = fract(f);\n"
            "    highp vec3 wx = vec3((1.0 - t.x) * 0.5, 0.5, t.x * 0.5);\n"
            "    highp vec3 wy = vec3((1.0 - t.y) * 0.5, 0.5, t.y * 0.5);\n"
            "    highp float lit = 0.0;\n"
            "    for (int y = 0; y < 3; ++y) {\n"
            "        for (int x = 0; x < 3; ++x) {\n"
            "            lit += wx[x] * wy[y] * shadowTap(c + vec2(float(x), float(y)) * texelUv, lo, hi, depth);\n"
            "        }\n"
            "    }\n"
            "    return lit;\n"
            "}\n"
            // Visibility of a world point from the light that rendered the map. Depth is
            // written and compared through the SAME matrix and expression, so the two
            // backends' clip-z conventions cancel. 2x2 taps: one is a staircase.
            "#ifdef ES_RECEIVE_SHADOW\n"
            "highp float sampleShadowTile3D(in int t, in highp mat4 m, in highp vec4 lc, in highp vec3 proj,\n"
            "                             in highp vec3 worldPos, in highp vec3 N, in highp vec3 L,\n"
            "                             in highp vec2 source, in highp float NoL) {\n"
            // The tile's rect is data, so a tile need not be the same size as its
            // neighbour and this expression does not care which one it is reading.
            "    highp vec4 rect = u_shadowTile[t];\n"
            "    highp float biasTexels = floor(rect.w);\n"
            "    highp vec2 bias = vec2(biasTexels * (1.0 / 64.0), rect.w - biasTexels);\n"
            "    highp float slope = sqrt(1.0 - NoL * NoL) / max(NoL, bias.y);\n"
            // One texel of this tile in WORLD units where this fragment stands: the
            // matrix's x scale is clip per world, w how far away this is (1 where the map
            // has no eye), and the rect over one atlas texel how many texels it holds.
            "    highp vec4 projection = u_shadowProjection[t];\n"
            "    highp float texel = 2.0 * lc.w / projection.x;\n"
            // Ask a step toward the light rather than shift the answer: a step in world
            // units is the same step whether a map's depth runs linearly with distance or
            // hyperbolically, which is what lets one expression serve a cascade and a cone.
            "    highp float lean = min(slope, 1.2);\n"
            "    highp float biasStep = texel * bias.x;\n"
            "    highp vec3 aside = worldPos + N * (biasStep * max(sqrt(1.0 - NoL * NoL) - lean * NoL, 0.0));\n"
            "    highp vec4 lcq = m * vec4(aside, 1.0);\n"
            "    highp vec2 uvq = lcq.xy / max(lcq.w, 1e-6) * 0.5 + 0.5;\n"
            "    highp float here = shadowDepth(m, aside + L * (biasStep * (1.0 + lean)));\n"
            "    highp vec2 at0 = rect.xy + uvq * rect.z;\n"
            "    highp vec2 lo = rect.xy + u_shadowParams.y * 0.5;\n"
            "    highp vec2 hi = rect.xy + rect.z - u_shadowParams.y * 0.5;\n"
            // How wide the source is in the unit this map measures depth in: world units
            // where its w varies with position, so it has an eye to measure them from, and
            // the tangent of the angle it subtends where its w is 1 everywhere.
            "    bool hasEye = projection.z > 0.5;\n"
            "    highp float src = hasEye ? source.x : source.y;\n"
            "#ifndef ES_LIGHT_DIRECT\n"
            // Hair: the light left after a depth of strand layers falls off with that depth, from the nearest card (what the map holds) to this one.
            // A blocker within a couple of texels toward the light is this card's own surface and does not count.
            "    if (g_hairShadow > 0.0) {\n"
            "        highp float reachHair = shadowDepth(m, worldPos + L * stepFor(texel, slope, 2.0));\n"
            "        highp float sumHair = 0.0;\n"
            "        highp float hitsHair = 0.0;\n"
            "        for (int i = 0; i < 8; ++i) {\n"
            "            highp vec2 at = clamp(at0 + diskTap(i, 8, 2.0) * u_shadowParams.y, lo, hi);\n"
            "            highp float d = unpackDepth(textureLod(u_shadowMap, at, 0.0).rgb);\n"
            "            if (d < reachHair) { sumHair += d; hitsHair += 1.0; }\n"
            "        }\n"
            "        if (hitsHair < 0.5) return 1.0;\n"
            "        highp float Ah = projection.y;\n"
            "        highp float zbh = 2.0 * (sumHair / hitsHair) - 1.0;\n"
            "        highp float spanHair = (proj.z - zbh) / max(Ah, 1e-9);\n"
            "        if (hasEye) spanHair = lc.w - lc.w * (Ah - proj.z) / max(Ah - zbh, 1e-6);\n"
            "        return mix(1.0, exp(-g_hairShadow * max(spanHair, 0.0)), hitsHair * 0.125);\n"
            "    }\n"
            "#endif\n"
            // A source with no size throws one edge: a tent over the 3x3 texels around the
            // point, weighted by where it falls among them. Equal weights step at every
            // texel and the map's grid shows along the edge; a 2x2 still stair-steps it.
            "#ifdef ES_LIGHT_DIRECT\n"
            "    return shadowTent(at0, lo, hi, here);\n"
            "#else\n"
            "    if (src <= 0.0 || g_shadowHard > 0.5) {\n"
            "        return shadowTent(at0, lo, hi, here);\n"
            "    }\n"
            // What blocks this fragment, over the whole disc an edge can reach across —
            // against a depth that forgives that reach, since a tap r texels out lands r
            // texels along the surface and a one-texel bias would call the slope one.
            // Each tap forgives as far as it stands from the point: see the WGSL twin.
            "    highp float spin = shadowSpin(worldPos);\n"
            "    highp vec2 turn = vec2(cos(spin), sin(spin));\n"
            "    // The depth a tap forgives to is that of the point a step toward the light, and the step is linear in how far the tap stands: so the\n"
            "    // matrix is applied to the direction once, and a tap moves the clip position along it instead of going through the matrix again.\n"
            "    highp vec4 toLight = m * vec4(L, 0.0);\n"
            "    highp float stepBase = biasStep * (1.0 + lean);\n"
            "    highp float stepPer = texel * slope;\n"
            "    highp float sum = 0.0;\n"
            "    highp float hits = 0.0;\n"
            // Round the point itself, the nine texels a tent weighs, each read once and kept: they say what blocks it from close by,
            // they are the edge a source too small for this map throws, and they are what is drawn where nothing blocks it from
            // further off. Taps turned at random a texel and a half out stepped over a caster one texel wide beside the point as
            // often as they found it, and the point it missed was lit among shaded ones: a bright speck.
            "    highp float texelUv = u_shadowParams.y;\n"
            "    highp vec2 tf = at0 / texelUv - 1.0;\n"
            "    highp vec2 tc0 = (floor(tf) + 0.5) * texelUv;\n"
            "    highp vec2 tt = fract(tf);\n"
            "    highp vec3 twx = vec3((1.0 - tt.x) * 0.5, 0.5, tt.x * 0.5);\n"
            "    highp vec3 twy = vec3((1.0 - tt.y) * 0.5, 0.5, tt.y * 0.5);\n"
            "    highp float nearD[9];\n"
            "    highp float tentHere = 0.0;\n"
            "    for (int j = 0; j < 9; ++j) {\n"
            "        int y = j / 3;\n"
            "        int x = j - y * 3;\n"
            "        highp vec2 at = clamp(tc0 + vec2(float(x), float(y)) * texelUv, lo, hi);\n"
            "#ifdef ES_RECEIVE_SHADOW\n"
            "        highp float d = unpackDepth(textureLod(u_shadowMap, at, 0.0).rgb);\n"
            "#else\n"
            "        highp float d = 1.0;\n"
            "#endif\n"
            "        nearD[j] = d;\n"
            "        tentHere += twx[x] * twy[y] * (d < here ? 0.0 : 1.0);\n"
            "        highp vec4 cr = lcq + toLight * (stepBase + max(length(at - at0) / texelUv, 1.0) * stepPer);\n"
            "        highp float reach = clamp(cr.z / max(cr.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);\n"
            "        highp float hit = d < reach ? 1.0 : 0.0;\n"
            "        sum += d * hit;\n"
            "        hits += hit;\n"
            "    }\n"
            // Then the sparse wide disc. The spin changes a tap's direction, so its radius comes from the spiral before it is turned.
            "    bool fewBlockers = u_quality.y > 0.0 && u_quality.y < 12.0;\n"
            "    highp float disc = u_quality.w > 0.0 ? max(u_quality.w, 0.5) : 24.0;\n"
            "    int discTaps = fewBlockers ? 8 : 16;\n"
            "    int spiralAt = fewBlockers ? 5 : 13;\n"
            "    for (int n = 0; n < discTaps; ++n) {\n"
            "        highp vec3 tap = u_shadowTaps[spiralAt + n].xyz;\n"
            "        highp vec2 off = disc * vec2(tap.x * turn.x - tap.y * turn.y, tap.x * turn.y + tap.y * turn.x);\n"
            "        highp vec2 at = clamp(at0 + off * u_shadowParams.y, lo, hi);\n"
            "        highp float d = unpackDepth(textureLod(u_shadowMap, at, 0.0).rgb);\n"
            "        highp vec4 cr = lcq + toLight * (stepBase + max(tap.z * disc, 1.0) * stepPer);\n"
            "        highp float reach = clamp(cr.z / max(cr.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);\n"
            "        highp float hit = d < reach ? 1.0 : 0.0;\n"
            "        sum += d * hit;\n"
            "        hits += hit;\n"
            "    }\n"
            "    if (hits < 0.5) return tentHere;\n"
            "    if (hits > (fewBlockers ? 16.5 : 24.5)) return 0.0;\n"

            // How far the receiver stands beyond what blocks it, and how far from the
            // light that blocker is. A is the length of the map's depth row, and each map
            // inverts its own with it: hyperbolic where it has an eye, linear where w is 1.
            "    highp float A = projection.y;\n"
            "    highp float zb = 2.0 * (sum / hits) - 1.0;\n"
            "    highp float dbw = 1.0;\n"
            "    highp float span = (proj.z - zb) / max(A, 1e-9);\n"
            "    if (hasEye) {\n"
            "        dbw = lc.w * (A - proj.z) / max(A - zb, 1e-6);\n"
            "        span = lc.w - dbw;\n"
            "    }\n"
            // A source subtending src/dbw at the blocker throws that much penumbra across
            // the span beyond it — which is why a shadow hardens as its caster nears what
            // it falls on, and why a sun's angle and a lamp's size are one expression.
            "    highp float radius = clamp(src * span / max(dbw * texel, 1e-4),\n"
            "                               0.5, disc);\n"
            "    highp float wide = shadowDepth(m, aside + L * (biasStep * (1.0 + lean) + texel * radius * slope));\n"
            // A penumbra narrower than the map can draw is one edge, and is drawn as one: the tent a sizeless source gets. A handful
            // of taps turned at random inside a texel and a half are each wholly lit or wholly not, which is grain along the edge and
            // the map's stairs under it. Past that the disc takes over, across one texel of radius so no line shows where it does.
            "    highp float narrow = 1.0 - clamp(radius - 1.5, 0.0, 1.0);\n"
            "    highp float tentWide = 0.0;\n"
            "    if (narrow > 0.0) {\n"
            "        for (int j = 0; j < 9; ++j) {\n"
            "            int y = j / 3;\n"
            "            tentWide += twx[j - y * 3] * twy[y] * (nearD[j] < wide ? 0.0 : 1.0);\n"
            "        }\n"
            "    }\n"
            "    if (narrow >= 1.0) return tentWide;\n"
            "    highp float soft = 0.0;\n"
            "    bool few = u_quality.z > 0.0 && u_quality.z < 12.0;\n"
            "    bool some = !few && (radius < 4.0 || (u_quality.z > 0.0 && u_quality.z < 24.0));\n"
            "    int softTaps = few ? 8 : (some ? 16 : 32);\n"
            "    int softAt = few ? 5 : (some ? 13 : 29);\n"
            "    for (int n = 0; n < softTaps; ++n) {\n"
            "        highp vec2 p = u_shadowTaps[softAt + n].xy;\n"
            "        highp vec2 off = radius * vec2(p.x * turn.x - p.y * turn.y, p.x * turn.y + p.y * turn.x);\n"
            "        soft += shadowTap(at0 + off * u_shadowParams.y, lo, hi, wide);\n"
            "    }\n"
            "    soft /= float(softTaps);\n"
            "    return narrow > 0.0 ? mix(soft, tentWide, narrow) : soft;\n"

            "#endif\n"
            "}\n"
            "#endif\n"
            "highp float shadowFactor3D(in highp vec3 worldPos, in highp vec3 N, in highp vec3 L,\n"
            "                           in highp vec2 source, in int first, in int count) {\n"
            "#ifndef ES_RECEIVE_SHADOW\n"
            "    return 1.0;\n"
            "#else\n"
            "    if (u_shadowParams.x < 0.5) return 1.0;\n"
            "    highp float NoL = clamp(dot(N, L), 0.0, 1.0);\n"
            "    highp float obscured = 0.0;\n"
            "    highp float remaining = 1.0;\n"
            "    for (int k = 0; k < 16; ++k) {\n"
            "        if (k >= count) break;\n"
            "        int t = first + k;\n"
            "        highp mat4 m = u_shadowMatrix[t];\n"
            "        highp vec4 lc = m * vec4(worldPos, 1.0);\n"
            "        if (lc.w <= 0.0) continue;\n"
            "        highp vec3 proj = lc.xyz / lc.w;\n"
            "        highp vec2 uv = proj.xy * 0.5 + 0.5;\n"
            "        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0\n"
            "            || proj.z < 0.0 || proj.z > 1.0) continue;\n"
            "        highp float visibility = sampleShadowTile3D(t, m, lc, proj, worldPos, N, L, source, NoL);\n"
            "        highp float share = g_hairShadow > 0.0 ? 1.0 : shadowCascadeWeight(t, proj, uv);\n"
            "        obscured += remaining * share * (1.0 - visibility);\n"
            "        if (share >= 1.0) break;\n"
            "        remaining *= 1.0 - share;\n"
            "    }\n"
            "    return 1.0 - obscured;\n"
            "#endif\n"
            "}\n"
            "highp float cutoutMipBias(in highp float cutoff) {\n"
            "    return cutoff > 0.0 ? u_raster.y : 0.0;\n"
            "}\n"
            "highp float cutoutCoverage(in highp float a, in highp float cutoff, in highp float edge) {\n"
            "    if (u_raster.x > 0.5) { return step(cutoff, a); }\n"
            "    return (a - cutoff) / max(edge, 1e-4) + 0.5;\n"
            "}\n"
            // The one normal-map unpack: X and Y from RG, Z rebuilt to unit length, so a
            // two-channel map (BC5, or B left at 0) lights like the three-channel one. 2D
            // applies it screen-space; a flat surface uses vec3(0,0,1).
            "highp vec3 sampleNormal(in highp sampler2D map, in highp vec2 uv) {\n"
            "    highp vec2 xy = texture(map, uv).xy * 2.0 - 1.0;\n"
            "    return vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));\n"
            "}\n"
            "highp vec3 sampleNormalGrad(in highp sampler2D map, in highp vec2 uv,\n"
            "                            in highp vec2 ddx, in highp vec2 ddy) {\n"
            "    highp vec2 xy = textureGrad(map, uv, ddx, ddy).xy * 2.0 - 1.0;\n"
            "    return vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));\n"
            "}\n"
            "highp vec3 scaleNormal(in highp vec3 normal, in highp float scale) {\n"
            "    highp vec3 n = normal * vec3(scale, scale, 1.0);\n"
            "    return dot(n, n) < 1e-12 ? vec3(0.0, 0.0, 1.0) : normalize(n);\n"
            "}\n"
            // Tangent frame from screen-space derivatives, so a tangent-space normal
            // lands in world space without the geometry carrying a tangent channel —
            // which most exported models do not. Degenerate UVs return N unchanged.
            // MESH_TANGENTS is asked for only where the vertex stage writes the varying (the canonical stage under MESH_NORMALS, the built-in
            // mesh shader when lit): a fragment that declares one its vertex stage lacks fails to link.
            "#ifdef MESH_TANGENTS\n"
            "in highp vec4 v_worldTangent;\n"
            "#endif\n"
            "highp vec3 perturbNormal(in highp vec3 N, in highp vec3 worldPos,\n"
            "                         in highp vec2 uv, in highp vec3 tangentNormal) {\n"
            "#ifdef MESH_TANGENTS\n"
            // The frame the normal map was baked in: the tangent made square to the interpolated normal.
            "    highp vec3 Tg = normalize(v_worldTangent.xyz - N * dot(N, v_worldTangent.xyz));\n"
            "    highp vec3 Bg = cross(N, Tg) * v_worldTangent.w;\n"
            "    return normalize(mat3(Tg, Bg, N) * tangentNormal);\n"
            "#else\n"
            "    highp vec3 dp1 = dFdx(worldPos);\n"
            "    highp vec3 dp2 = dFdy(worldPos);\n"
            "    highp vec2 duv1 = dFdx(uv);\n"
            "    highp vec2 duv2 = dFdy(uv);\n"
            "    highp vec3 dp2perp = cross(dp2, N);\n"
            "    highp vec3 dp1perp = cross(N, dp1);\n"
            "    highp vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;\n"
            "    highp vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;\n"
            // Degenerate against the surface's own scale: m falls with the fourth power
            // of distance, so a fixed floor turned normal maps off up close.
            "    highp float m = max(dot(T, T), dot(B, B));\n"
            "    highp float scale = max(dot(dp1, dp1), dot(dp2, dp2)) * max(dot(duv1, duv1), dot(duv2, duv2));\n"
            "    if (!(m > scale * 1e-6)) return N;\n"
            "    return normalize(mat3(T * inversesqrt(max(dot(T, T), 1e-20)), B * inversesqrt(max(dot(B, B), 1e-20)), N) * tangentNormal);\n"
            "#endif\n"
            "}\n"
            // Where a world point lands in this camera's part of a screen-space mask.
            // Measured on the Z = 0 plane, which is the plane a 2D occluder hides things
            // in, and drawn through this same camera so the landing agrees.
            "highp vec2 mask2DUv(in highp vec2 worldPos) {\n"
            "    highp vec4 clip = u_projection * vec4(worldPos, 0.0, 1.0);\n"
            "    if (clip.w <= 0.0) return vec2(-1.0);\n"
            "    highp vec2 ndc = clip.xy / clip.w * 0.5 + 0.5;\n"
            "    return u_mask2DRect.xy + ndc * u_mask2DRect.zw;\n"
            "}\n"
            "highp float mask2DChannel(in highp vec4 m, in highp float channel) {\n"
            "    return (channel < 0.5) ? m.r : (channel < 1.5) ? m.g\n"
            "        : (channel < 2.5) ? m.b : m.a;\n"
            "}\n"
            // What the shadow mask says here, for the light holding `channel` (negative
            // = one that casts none). An explicit LOD because this is read inside the
            // light loop, where a twin's WGSL forbids a sampled derivative.
            "highp float shadowFactor2D(in highp float channel, in highp vec2 worldPos) {\n"
            "    if (channel < 0.0 || u_mask2DRect.z <= 0.0) return 1.0;\n"
            "    highp vec2 uv = mask2DUv(worldPos);\n"
            "    if (uv.x < 0.0) return 1.0;\n"
            // Clamped, because two walls over one pixel add past one and a light cannot
            // be hidden more than entirely.
            // Channels 4 to 7 live in the second mask, which takes the shape mask's unit in a frame with no cookie.
            "    highp float hidden = (channel < 3.5)\n"
            "        ? mask2DChannel(frameScreenTexel(uv, 0), channel)\n"
            "        : mask2DChannel(frameScreenTexel(uv, 1), channel - 4.0);\n"
            "    return 1.0 - min(hidden, 1.0);\n"
            "}\n"
            // What the light's own SHAPE covers here — its cookie, drawn into the shape
            // mask at the light's place. A light with no shape keeps its whole circle.
            "highp float shapeFactor2D(in highp float channel, in highp vec2 worldPos) {\n"
            "    if (channel < 0.0 || u_mask2DRect.z <= 0.0) return 1.0;\n"
            "    highp vec2 uv = mask2DUv(worldPos);\n"
            "    if (uv.x < 0.0) return 1.0;\n"
            "    return min(mask2DChannel(frameScreenTexel(uv, 1), channel), 1.0);\n"
            "}\n"
            // The microfacet terms: GGX distribution, Smith geometry (the direct-light k,
            // off perceptual roughness), Schlick fresnel. Guarded denominators, because a
            // specular weight of zero must multiply a finite number to reach exactly zero.
            "highp float distributionGGX(in highp float NdotH, in highp float a) {\n"
            "    highp float a2 = a * a;\n"
            "    highp float d = NdotH * NdotH * (a2 - 1.0) + 1.0;\n"
            "    return a2 / max(3.14159265 * d * d, 1e-7);\n"
            "}\n"
            "highp float geometrySmith(in highp float NdotV, in highp float NdotL,\n"
            "                          in highp float roughness) {\n"
            "    highp float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;\n"
            "    return (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));\n"
            "}\n"
            // Height-correlated Smith visibility for GGX: see the WGSL twin.
            "highp float visibilitySmithGGX(in highp float NdotV, in highp float NdotL, in highp float a) {\n"
            "    highp float a2 = a * a;\n"
            "    highp float gv = NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2);\n"
            "    highp float gl = NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2);\n"
            "    return 0.5 / max(gv + gl, 1e-5);\n"
            "}\n"
            "highp vec3 fresnelSchlick(in highp float VdotH, in highp vec3 F0) {\n"
            "    return F0 + (vec3(1.0) - F0) * pow(1.0 - VdotH, 5.0);\n"
            "}\n"
            // How much of the environment's reflection an occluded point still sees (Lagarde and de Rousiers, 2014):
            // the visible cone of a rough lobe is wide and loses what the occlusion says; a smooth one looking along the surface
            // is narrow and keeps more. Exactly 1 where nothing occludes, so an open surface reflects as it did.
            "highp float specularOcclusion(in highp float NdotV, in highp float ao, in highp float roughness) {\n"
            "    return clamp(pow(NdotV + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0);\n"
            "}\n"
            // The split-sum environment term of GGX, fitted to the integral by tools/gen-dfg-fit.py. See the WGSL twin.
            "highp vec2 envBRDFApprox(in highp float NdotV, in highp float roughness) {\n"
            "    highp float tx = (2.0 * (clamp(NdotV, 0.02, 1.0) - 0.02) / 0.98 - 1.0);\n"
            "    highp float ty = 2.0 * clamp(roughness, 0.0, 1.0) - 1.0;\n"
            "    highp float px0 = 1.0;\n"
            "    highp float px1 = tx;\n"
            "    highp float px2 = (3.0 * tx * px1 - 1.0 * px0) / 2.0;\n"
            "    highp float px3 = (5.0 * tx * px2 - 2.0 * px1) / 3.0;\n"
            "    highp float px4 = (7.0 * tx * px3 - 3.0 * px2) / 4.0;\n"
            "    highp float px5 = (9.0 * tx * px4 - 4.0 * px3) / 5.0;\n"
            "    highp float px6 = (11.0 * tx * px5 - 5.0 * px4) / 6.0;\n"
            "    highp float py0 = 1.0;\n"
            "    highp float py1 = ty;\n"
            "    highp float py2 = (3.0 * ty * py1 - 1.0 * py0) / 2.0;\n"
            "    highp float py3 = (5.0 * ty * py2 - 2.0 * py1) / 3.0;\n"
            "    highp float py4 = (7.0 * ty * py3 - 3.0 * py2) / 4.0;\n"
            "    highp float py5 = (9.0 * ty * py4 - 4.0 * py3) / 5.0;\n"
            "    highp float py6 = (11.0 * ty * py5 - 5.0 * py4) / 6.0;\n"
            "    highp float g = 1.0 / (clamp(NdotV, 0.02, 1.0) + 0.1);\n"
            "    highp float sumMetal = (0.7771111 - 0.2780760 * py1 - 0.0654304 * py2 - 0.0705640 * py3 + 0.0859185 * py4 + 0.0016314 * py5 - 0.0014479 * py6) + px1 * (0.0048182 - 0.1346961 * py1 - 0.1342442 * py2 + 0.1115811 * py3 - 0.0497620 * py4 - 0.0098451 * py5 - 0.0004214 * py6) + px2 * (0.0004797 + 0.0654544 * py1 + 0.0215100 * py2 - 0.0948616 * py3 + 0.0774489 * py4 + 0.0139819 * py5 - 0.0151021 * py6) + px3 * (0.0022918 - 0.0244567 * py1 + 0.0056279 * py2 + 0.0393924 * py3 - 0.0613759 * py4 + 0.0099383 * py5 + 0.0092971 * py6) + px4 * (-0.0025728 + 0.0085869 * py1 - 0.0069877 * py2 - 0.0115072 * py3 + 0.0327063 * py4 - 0.0167796 * py5 + 0.0019107 * py6) + px5 * (0.0018089 - 0.0031015 * py1 + 0.0047701 * py2 + 0.0018675 * py3 - 0.0134691 * py4 + 0.0139776 * py5 - 0.0087024 * py6) + px6 * (-0.0008609 + 0.0010956 * py1 - 0.0024048 * py2 + 0.0005262 * py3 + 0.0035639 * py4 - 0.0080487 * py5 + 0.0080563 * py6) + g * (0.0220605 + 0.0049886 * py1 - 0.0108884 * py2 + 0.0359254 * py3 - 0.0336876 * py4);\n"
            "    highp float sumDielectric = (0.1105178 - 0.1470108 * py1 + 0.0706290 * py2 - 0.0048613 * py3 - 0.0190413 * py4 + 0.0038142 * py5 - 0.0002643 * py6) + px1 * (-0.1400053 + 0.2220226 * py1 - 0.1204309 * py2 + 0.0033027 * py3 + 0.0348652 * py4 - 0.0115348 * py5 + 0.0015711 * py6) + px2 * (0.0993738 - 0.1696809 * py1 + 0.1055418 * py2 - 0.0166890 * py3 - 0.0245166 * py4 + 0.0153020 * py5 - 0.0048468 * py6) + px3 * (-0.0363361 + 0.0724203 * py1 - 0.0631513 * py2 + 0.0261354 * py3 + 0.0041759 * py4 - 0.0092203 * py5 + 0.0054510 * py6) + px4 * (0.0046882 - 0.0144579 * py1 + 0.0238812 * py2 - 0.0200861 * py3 + 0.0078934 * py4 - 0.0001779 * py5 - 0.0024009 * py6) + px5 * (0.0013258 - 0.0006506 * py1 - 0.0049831 * py2 + 0.0084229 * py3 - 0.0075026 * py4 + 0.0046720 * py5 - 0.0007627 * py6) + px6 * (-0.0005364 + 0.0008141 * py1 + 0.0002790 * py2 - 0.0016584 * py3 + 0.0027280 * py4 - 0.0028646 * py5 + 0.0010557 * py6) + g * (-0.0075790 + 0.0243928 * py1 - 0.0212081 * py2 + 0.0063496 * py3 + 0.0036408 * py4);\n"
            "    highp float scale = (sumMetal - sumDielectric) / 0.96;\n"
            "    return vec2(scale, sumMetal - scale);\n"
            "}\n"
            // The WGSL twin's envDirection, for the same reason.
            "highp vec3 envDirection(in highp vec3 d) {\n"
            "    highp float a = -u_envTint.a;\n"
            "    highp float s = sin(a);\n"
            "    highp float c = cos(a);\n"
            "    return vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);\n"
            "}\n"
            // Nine coefficients at a normal. One expression: an environment and a
            // probe volume differ in where the nine came from, not in what they mean.
            "highp vec3 shIrradiance(in highp vec4 sh[9], in highp vec3 N) {\n"
            "    return sh[0].rgb * 0.282095\n"
            "        + sh[1].rgb * (0.488603 * N.y)\n"
            "        + sh[2].rgb * (0.488603 * N.z)\n"
            "        + sh[3].rgb * (0.488603 * N.x)\n"
            "        + sh[4].rgb * (1.092548 * N.x * N.y)\n"
            "        + sh[5].rgb * (1.092548 * N.y * N.z)\n"
            "        + sh[6].rgb * (0.315392 * (3.0 * N.z * N.z - 1.0))\n"
            "        + sh[7].rgb * (1.092548 * N.x * N.z)\n"
            "        + sh[8].rgb * (0.546274 * (N.x * N.x - N.y * N.y));\n"
            "}\n"
            // The environment's diffuse half. With no environment the coefficients
            // are zero and this IS the flat ambient term, which keeps every existing
            // scene pixel-identical rather than merely close.
            // A hemisphere light moves the flat term by which way this faces in the world, and by nothing with none.
            "highp vec3 ambientFacing(in highp vec3 dir) {\n"
            "    return u_ambient.rgb + u_ambientGround.rgb * (0.5 - 0.5 * dir.y);\n"
            "}\n"
            "highp vec3 envIrradiance(in highp vec3 Nw) {\n"
            // Read in place, not passed: an array handed to a function is copied, all nine, for every pixel.
            "    highp vec3 N = envDirection(Nw);\n"
            "    highp vec3 sh = u_envIrradiance[0].rgb * 0.282095\n"
            "        + u_envIrradiance[1].rgb * (0.488603 * N.y)\n"
            "        + u_envIrradiance[2].rgb * (0.488603 * N.z)\n"
            "        + u_envIrradiance[3].rgb * (0.488603 * N.x)\n"
            "        + u_envIrradiance[4].rgb * (1.092548 * N.x * N.y)\n"
            "        + u_envIrradiance[5].rgb * (1.092548 * N.y * N.z)\n"
            "        + u_envIrradiance[6].rgb * (0.315392 * (3.0 * N.z * N.z - 1.0))\n"
            "        + u_envIrradiance[7].rgb * (1.092548 * N.x * N.z)\n"
            "        + u_envIrradiance[8].rgb * (0.546274 * (N.x * N.x - N.y * N.y));\n"
            // The ground before a face turned from the sun is in that face's own shadow: its bounce comes off by
            // u_envIrradiance[0].w (Environment::groundShade), the ground's light being what faces straight down.
            "    highp vec3 lit = max(sh, vec3(0.0)) * u_envTint.rgb;\n"
            "    int sunSlot = int(u_shadowParams.z) - 1;\n"
            "    if (u_envIrradiance[0].w > 0.0 && sunSlot >= 0) {\n"
            "        highp vec4 aim = u_lights[sunSlot].posDir;\n"
            "        highp vec2 towardSun = -vec2(aim.x, aim.w);\n"
            "        highp float away = length(towardSun) > 1e-4 ? smoothstep(0.0, 0.5, -dot(Nw.xz, normalize(towardSun))) : 0.0;\n"
            "        highp vec3 below = u_envIrradiance[0].rgb * 0.282095 - u_envIrradiance[1].rgb * 0.488603\n"
            "            - u_envIrradiance[6].rgb * 0.315392 - u_envIrradiance[8].rgb * 0.546274;\n"
            "        lit = max(lit - max(below, vec3(0.0)) * u_envTint.rgb * ((0.5 - 0.5 * Nw.y) * away * u_envIrradiance[0].w), vec3(0.0));\n"
            "    }\n"
            "    return ambientFacing(Nw) + lit;\n"
            "}\n"
            // The indirect term every lit surface starts from. A volume REPLACES the
            // environment rather than adding to it — a surface has one indirect term
            // — and its nine are world-space, so neither rotation nor tint applies.
            "highp int probeRun() { return clamp(int(v_probeSlot), 0, 99) * 10; }\n"
            // Which column of the atlas this instance reflects. Zero — inside no probe,
            // or a draw carrying no run at all — is the environment, which is what every
            // surface reflected before there were probes.
            "highp float reflectionColumn() { return u_probeIrradiance[probeRun() + 9].x; }\n"
            // A run marked 2 says where the grid is, not what it holds (ProbeStore::writeGridRun). P's grid position picks
            // an indirection cell, the cell names a brick's first texel and the span of cells the brick covers, and the
            // nine coefficients are read at the same place in nine pages, each filtered by the hardware in all three axes.
            // A brick holds the probes on its far faces too, so a read never filters into a neighbour.
            // rgb is the irradiance toward N, a the sky's visibility.
            "#ifdef ES_SURFACE_3D\n"
            "#ifndef MESH_LIGHTMAP\n"
            "highp vec4 probeGridIrradiance(in highp vec3 N, in highp vec3 P) {\n"
            "    highp int base = probeRun();\n"
            "    highp vec4 a = u_probeIrradiance[base + 1];\n"
            "    highp vec4 b = u_probeIrradiance[base + 2];\n"
            "    highp vec4 c = u_probeIrradiance[base + 3];\n"
            "    highp vec4 d = u_probeIrradiance[base + 4];\n"
            "    highp vec3 last = vec3(a.w, b.w, c.w);\n"
            "    highp vec3 g = clamp((P - a.xyz) * b.xyz, vec3(0.0), last);\n"
            "    highp vec3 cell = min(floor(g * 0.25), max(ceil(last * 0.25) - 1.0, vec3(0.0)));\n"
            "    highp vec4 brick = texelFetch(u_probeGrid, ivec3(c.xyz + cell + 0.5), 0);\n"
            "    highp vec3 first = floor(cell / brick.w) * brick.w;\n"
            "    highp vec3 uvw = (brick.xyz + (g - first * 4.0) / brick.w + 0.5) * d.xyz;\n"
            "    highp float basis[9];\n"
            "    basis[0] = 0.282095;\n"
            "    basis[1] = 0.488603 * N.y;\n"
            "    basis[2] = 0.488603 * N.z;\n"
            "    basis[3] = 0.488603 * N.x;\n"
            "    basis[4] = 1.092548 * N.x * N.y;\n"
            "    basis[5] = 1.092548 * N.y * N.z;\n"
            "    basis[6] = 0.315392 * (3.0 * N.z * N.z - 1.0);\n"
            "    basis[7] = 1.092548 * N.x * N.z;\n"
            "    basis[8] = 0.546274 * (N.x * N.x - N.y * N.y);\n"
            "    highp vec4 sum = vec4(0.0);\n"
            "    for (int i = 0; i < 9; i++) {\n"
            "        sum += textureLod(u_probeGrid, uvw + vec3(float(i) * d.w * d.x, 0.0, 0.0), 0.0) * basis[i];\n"
            "    }\n"
            "    return sum;\n"
            "}\n"
            "#endif\n"
            "#endif\n"
            // A bake outranks a volume for the same reason a volume outranks the sky:
            // it holds every light and bounce that reached this very point.
            // How much of the sky the probe this instance stands among sees toward d: nine coefficients of
            // visibility, cosine-convolved like the irradiance, packed in the run's spare channels (the w of
            // [1..8], the y of [9]; [9].z says there are any). 1 where none were baked: the sky is open.
            "highp float skyOcclusion(in highp vec3 d) {\n"
            "    highp int base = probeRun();\n"
            "    highp vec4 sky = u_probeIrradiance[base + 9];\n"
            "    highp float v = 1.0;\n"
            "    if (sky.z >= 0.5) {\n"
            "#ifdef ES_SURFACE_3D\n"
            "#ifndef MESH_LIGHTMAP\n"
            "        if (u_probeIrradiance[base].w > 1.5) {\n"
            "            v = probeGridIrradiance(d, g_probePos).a;\n"
            "        } else\n"
            "#endif\n"
            "#endif\n"
            "        {\n"
            "            v = sky.y * 0.282095\n"
            "                + u_probeIrradiance[base + 1].w * (0.488603 * d.y)\n"
            "                + u_probeIrradiance[base + 2].w * (0.488603 * d.z)\n"
            "                + u_probeIrradiance[base + 3].w * (0.488603 * d.x)\n"
            "                + u_probeIrradiance[base + 4].w * (1.092548 * d.x * d.y)\n"
            "                + u_probeIrradiance[base + 5].w * (1.092548 * d.y * d.z)\n"
            "                + u_probeIrradiance[base + 6].w * (0.315392 * (3.0 * d.z * d.z - 1.0))\n"
            "                + u_probeIrradiance[base + 7].w * (1.092548 * d.x * d.z)\n"
            "                + u_probeIrradiance[base + 8].w * (0.546274 * (d.x * d.x - d.y * d.y));\n"
            "        }\n"
            "    }\n"
            "    return clamp(v, 0.0, 1.0);\n"
            "}\n"
            // A grid baked with sky occlusion holds the lights and their bounces WITHOUT the sky; the sky is
            // the frame's own (an environment, a live Sky Atmosphere) seen through what the probe sees of it,
            // so a room stays dark under a sky that changes.
            // ONE exit and no early return, here and in skyOcclusion: HLSL inlines every function, and D3D's compiler
            // structures the control flow of what it inlined recursively. Returns from inside branches of the
            // functions the light loop and the reflection inline (this one, skyOcclusion, envRadiance) took it past
            // its stack and killed the GPU process (0xC00000FD in D3DCompiler_47) on the lightmapped lit variant.
            // Only resident 3D geometry is given a probe run (MeshPlugin, always with ES_SURFACE_3D); every other draw reads the zero
            // block, mode 0, which is the environment. So a flat surface takes the environment without indexing the run: D3D's
            // compiler spent about a second (1.7 s to 0.7 s, a lit sprite under ANGLE D3D11) on a branch that draw never takes.
            "highp vec3 indirectIrradiance(in highp vec3 N) {\n"
            "    highp vec3 result;\n"
            "#ifdef ES_SURFACE_3D\n"
            "    highp int base = probeRun();\n"
            "    highp float mode = u_probeIrradiance[base].w;\n"
            "#ifndef MESH_LIGHTMAP\n"
            "    if (mode > 1.5) {\n"
            "        highp vec4 grid = probeGridIrradiance(N, g_probePos);\n"
            "        highp float sky = step(0.5, u_probeIrradiance[base + 9].z);\n"
            "        result = max(grid.rgb, vec3(0.0)) * u_bakedTint.rgb + envIrradiance(N) * (clamp(grid.a, 0.0, 1.0) * sky);\n"
            "    } else\n"
            "#endif\n"
            "    if (mode > 0.5) {\n"
            "        highp vec4 sh[9];\n"
            "        for (int i = 0; i < 9; i++) sh[i] = u_probeIrradiance[base + i];\n"
            "        highp float sky = step(0.5, u_probeIrradiance[base + 9].z);\n"
            "        result = max(shIrradiance(sh, N), vec3(0.0)) * u_bakedTint.rgb + envIrradiance(N) * (skyOcclusion(N) * sky);\n"
            "    } else {\n"
            "        result = envIrradiance(N);\n"
            "    }\n"
            "#else\n"
            "    result = envIrradiance(N);\n"
            "#endif\n"
            "#ifdef MESH_LIGHTMAP\n"
            "    if (v_lightmap.z > 0.5) result = bakedIrradiance() * u_bakedTint.rgb;\n"
            "#endif\n"
            "    return result;\n"
            "}\n"
            // Direction -> the octahedral unit square, +Y at the centre. The importer's
            // octEncode, in the shading language; the two must agree texel for texel.
            "highp vec2 octEncode(in highp vec3 d) {\n"
            "    highp vec2 p = d.xz / max(abs(d.x) + abs(d.y) + abs(d.z), 1e-6);\n"
            "    if (d.y < 0.0) {\n"
            "        p = (1.0 - abs(p.yx)) * vec2(p.x >= 0.0 ? 1.0 : -1.0, p.y >= 0.0 ? 1.0 : -1.0);\n"
            "    }\n"
            "    return p * 0.5 + 0.5;\n"
            "}\n"
            // One mip of the prefiltered atlas. The mips stack downward, each face ringed
            // by a border texel, so the offset is a closed form rather than a table:
            // sum(face >> j, j < mip) = 2*face*(1 - 2^-mip), plus two rows per mip.
            "highp vec3 envSampleColumn(in highp vec3 R, in highp float mip,\n"
            "                           in highp float column) {\n"
            "#ifndef ES_ENV_MAP\n"
            "    return vec3(0.0);\n"
            "#else\n"
            "    highp float face = u_envParams.w;\n"
            "    highp float size = face * exp2(-mip);\n"
            "    highp float yOff = 2.0 * face * (1.0 - exp2(-mip)) + 2.0 * mip;\n"
            "    highp float col = face + 2.0;\n"
            "    highp float atlasW = col * u_reflParams.x;\n"
            "    highp float atlasH = 2.0 * face * (1.0 - exp2(-(u_envParams.z + 1.0)))\n"
            "                       + 2.0 * (u_envParams.z + 1.0);\n"
            // The sky turns with the environment; a baked column does not — it was
            // solved in world space, and turning it would spin a room about its middle.
            "    highp vec2 uv = octEncode(column < 0.5 ? envDirection(R) : R);\n"
            // Kept inside this column's own face, border ring included: a tap that
            // leaves it reads whatever the sampler's wrap mode says, and the two
            // backends do not answer that alike.
            "    highp vec2 lo = vec2(column * col + 0.5, yOff + 0.5);\n"
            "    highp vec2 hi = vec2(column * col + size + 1.5, yOff + size + 1.5);\n"
            "    highp vec2 px = clamp(vec2(column * col + 1.0 + uv.x * size,\n"
            "                              yOff + 1.0 + uv.y * size), lo, hi);\n"
            // Level 0 by name, like the WGSL twin: the atlas stacks its own mips, and
            // one the hardware picks mixes neighbouring columns wherever the fold
            // makes the derivatives jump.
            "    highp vec4 t = textureLod(u_envMap, px / vec2(atlasW, atlasH), 0.0);\n"
            "    return t.rgb * t.rgb * (t.a * t.a * u_envParams.y);\n"
            "#endif\n"
            "}\n"
            "highp vec3 envSampleMip(in highp vec3 R, in highp float mip) {\n"
            "    return envSampleColumn(R, mip, 0.0);\n"
            "}\n"
            // Where the reflected ray LEAVES this column's box, aimed from there rather
            // than from infinitely far: what makes a reflection slide across a wall as
            // the eye moves instead of being painted onto it.
            "highp vec3 reflectionDirection(in highp vec3 R, in highp vec3 P,\n"
            "                               in highp float column) {\n"
            "    if (column < 0.5) return R;\n"
            "    highp int i = int(column) * 2 - 2;\n"
            "    highp vec3 lo = u_reflBox[i].xyz;\n"
            "    highp vec3 hi = u_reflBox[i + 1].xyz;\n"
            // Never zero, so a ray parallel to a face divides to an infinity the min
            // discards rather than to the NaN that would blacken the pixel.
            "    highp vec3 d = max(abs(R), vec3(1e-6)) * (step(vec3(0.0), R) * 2.0 - 1.0);\n"
            "    highp vec3 far = max((hi - P) / d, (lo - P) / d);\n"
            "    highp float t = min(min(far.x, far.y), far.z);\n"
            "    if (!(t > 0.0)) return R;\n"
            "    return (P + R * t) - (lo + hi) * 0.5;\n"
            "}\n"
            // The environment's specular half, at the roughness asked for. Without a map
            // this is the flat ambient term, the same way the diffuse half is.
            "highp vec3 envRadiance(in highp vec3 R, in highp float roughness,\n"
            "                       in highp float column, in highp vec3 P) {\n"
            "    g_probePos = P;\n"
            "#ifdef ES_ENV_MAP\n"
            "    if (u_planarParams.x > 0.5) {\n"
            "        highp vec4 clip = u_planarProjection * vec4(P, 1.0);\n"
            "        if (clip.w <= 0.0) return vec3(0.0);\n"
            "        highp vec2 uv = clip.xy / clip.w * vec2(0.5, 0.5 * u_planarParams.y) + 0.5;\n"
            "        if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);\n"
            // Blurred by how rough the surface is (see the WGSL twin): a pixel and a half at the least, wider as the roughness grows.
            "        highp float reach = max(u_planarParams.z * 1.5, roughness * roughness * 0.04);\n"
            "        highp vec2 r = vec2(reach, reach * u_planarParams.w / u_planarParams.z);\n"
            "        highp vec2 d = r * 0.7071;\n"
            "        highp vec3 seen = textureLod(u_envMap, uv, 0.0).rgb * 0.2\n"
            "            + (textureLod(u_envMap, clamp(uv + vec2(r.x, 0.0), 0.0, 1.0), 0.0).rgb\n"
            "            + textureLod(u_envMap, clamp(uv - vec2(r.x, 0.0), 0.0, 1.0), 0.0).rgb\n"
            "            + textureLod(u_envMap, clamp(uv + vec2(0.0, r.y), 0.0, 1.0), 0.0).rgb\n"
            "            + textureLod(u_envMap, clamp(uv - vec2(0.0, r.y), 0.0, 1.0), 0.0).rgb\n"
            "            + textureLod(u_envMap, clamp(uv + d, 0.0, 1.0), 0.0).rgb\n"
            "            + textureLod(u_envMap, clamp(uv - d, 0.0, 1.0), 0.0).rgb\n"
            "            + textureLod(u_envMap, clamp(uv + vec2(d.x, -d.y), 0.0, 1.0), 0.0).rgb\n"
            "            + textureLod(u_envMap, clamp(uv + vec2(-d.x, d.y), 0.0, 1.0), 0.0).rgb) * 0.1;\n"
            // See the WGSL twin: a soft ceiling on the brightest channel, so the hue holds and no edge shows.
            "        highp float peak = max(seen.r, max(seen.g, seen.b));\n"
            "        highp float held = peak <= 0.75 ? peak : 0.75 + 0.75 * (1.0 - exp(-(peak - 0.75) / 0.75));\n"
            "        return seen * (held / max(peak, 1e-4));\n"
            "    }\n"
            "#endif\n"
            "    if (u_envParams.x < 0.5) return ambientFacing(R);\n"
            "    highp vec3 dir = reflectionDirection(R, P, column);\n"
            "    highp float lod = clamp(roughness, 0.0, 1.0) * u_envParams.z;\n"
            "    highp float lo = floor(lod);\n"
            "    highp vec3 a = envSampleColumn(dir, lo, column);\n"
            "    highp vec3 b = envSampleColumn(dir, min(lo + 1.0, u_envParams.z), column);\n"
            // A baked column is the WHOLE radiance that reached its probe — the sky,
            // the ambient and every bounce. Adding the flat term or the sky's tint on
            // top would count the light the capture already saw a second time.
            "    if (column >= 0.5) {\n"
            "        highp vec3 baked = mix(a, b, lod - lo);\n"
            // What the bake saw, as the weather now says it looks: dimmer, and with less of its colour.
            "        highp float grey = dot(baked, vec3(0.2126, 0.7152, 0.0722));\n"
            "        return mix(vec3(grey), baked, u_reflParams.z) * u_reflParams.y;\n"
            "    }\n"
            // The sky's own column, as much of it as the probe sees (1 without a sky-occlusion bake).
            "    return (u_ambient.rgb + mix(a, b, lod - lo) * u_envTint.rgb) * skyOcclusion(R);\n"
            "}\n"
            // Where a positional light is, from here, and how far. Real geometry measures
            // against the light's own world height; a sprite has no depth of its own and
            // keeps the plane's convention of one hovering its falloff radius above it.
            // Which definition of "where is the light" this surface is shaded with.
            // One with a real third coordinate measures against the light's own; a
            // sprite has none, so a light goes on hovering its radius above it.
            "#ifdef ES_SURFACE_3D\n"
            "highp vec3 lightVector(in highp vec4 pd, in highp vec4 sh, in highp vec3 worldPos) {\n"
            "    return vec3(pd.xy, sh.z) - worldPos;\n"
            "}\n"
            "highp float lightDistance(in highp vec3 toLight) { return length(toLight); }\n"
            "highp float spotCone(in highp vec4 sp, in highp vec4 sh, in highp vec3 toLight,\n"
            "                     in highp float dist) {\n"
            "    highp vec3 axis = normalize(vec3(sp.xy, sh.w));\n"
            "    highp vec3 toFrag = (dist > 0.0001) ? -toLight / dist : axis;\n"
            "    return smoothstep(sp.w, sp.z, dot(axis, toFrag));\n"
            "}\n"
            "#else\n"
            "highp vec3 lightVector(in highp vec4 pd, in highp vec4 sh, in highp vec3 worldPos) {\n"
            "    return vec3(pd.xy - worldPos.xy, max(pd.w, 1.0));\n"
            "}\n"
            "highp float lightDistance(in highp vec3 toLight) { return length(toLight.xy); }\n"
            "highp float spotCone(in highp vec4 sp, in highp vec4 sh, in highp vec3 toLight,\n"
            "                     in highp float dist) {\n"
            // A cone aimed out of the plane has no axis IN it, and this half of the
            // shading has nowhere else to read one, so it keeps lighting the way an
            // unrotated spot always has.
            "    highp vec2 axis = dot(sp.xy, sp.xy) > 1e-8 ? normalize(sp.xy) : vec2(0.0, -1.0);\n"
            "    highp vec2 toFrag = (dist > 0.0001) ? -toLight.xy / dist : axis;\n"
            "    return smoothstep(sp.w, sp.z, dot(axis, toFrag));\n"
            "}\n"
            "#endif\n"
            // A light sitting exactly on the surface has no direction to give; the plane's
            // convention could never produce one, real positions can. Lighting it along its
            // own normal is the limit that approaches from every side.
            "highp vec3 towardLight(in highp vec3 toLight, in highp vec3 N) {\n"
            "    return dot(toLight, toLight) > 1e-8 ? normalize(toLight) : N;\n"
            "}\n"
            // The ramp from a light's reach down to nothing: fo.x holds it at full out to
            // its own radius, fo.y shapes what is left. The exponent is floored because
            // pow(0, 0) is 1 — a light that reaches nowhere would light everything.
            "highp float distanceFalloff(in highp float dist, in highp float reach,\n"
            "                            in highp vec4 fo) {\n"
            "    highp float ramp = clamp((reach - dist) / max(reach - fo.x, 1e-4), 0.0, 1.0);\n"
            "    highp float shaped = pow(ramp, max(fo.y, 1e-3));\n"
            // An inverse-square light (fo.y < 0, -fo.y world units to the metre): 1/d^2 in metres, held at 10 cm so a
            // surface on the lamp is bright and not infinite, and let go over the reach by (1 - (d/r)^4)^2 — three.js's
            // and glTF's window, so a lamp brought over from either lights the same. One exit: this inlines into the light loop.
            "    highp float metres = dist / max(-fo.y, 1e-4);\n"
            "    highp float q = dist / max(reach, 1e-4);\n"
            "    highp float w = clamp(1.0 - q * q * q * q, 0.0, 1.0);\n"
            "    return fo.y < 0.0 ? w * w / max(metres * metres, 0.01) : shaped;\n"
            "}\n"
            // What a surface has beyond a base colour and a metal/rough pair: a clear coat over it, a sheen on it, grooves that stretch
            // its highlight, light that scatters into it or passes through it, a thin film that tints its reflection. All zero is the
            // plain surface (surfaceExtNone), and every term below sits behind a branch on it, so the plain surface pays nothing.
            //   coat    x strength, y perceptual roughness      coatN  the coat's own normal (the geometric one, not the bump map's)
            //   sheen   rgb colour, a perceptual roughness      aniso  xyz tangent (unit, across N), w strength -1..1
            //   scatter rgb colour scattered light takes, a wrap 0..1
            //   trans   x light passing through, y thickness 0..1, z curvature 0..1, w how far the wrap is per channel and curvature-shaped
            //   film    x strength, y film index, z thickness in nm
            //   misc    x dielectric reflectance at normal incidence (0.04 for an index of 1.5)
            "#ifdef ES_SURFACE_3D\n"
            "void waterIncidentSun(inout Light lamp, highp vec3 position);\n"
            "#endif\n"
            "struct SurfaceExt {\n"
            "    highp vec4 coat;\n"
            "    highp vec4 coatN;\n"
            "    highp vec4 sheen;\n"
            "    highp vec4 aniso;\n"
            "    highp vec4 scatter;\n"
            "    highp vec4 trans;\n"
            "    highp vec4 film;\n"
            "    highp vec4 misc;\n"
            "    highp vec4 strand;\n"
            "    highp vec4 horizon;\n"
            "    highp vec4 horizonRest;\n"
            "    highp float horizonStrength;\n"
            "    highp vec4 sphereHorizon;\n"
            "};\n"
            "SurfaceExt surfaceExtNone(in highp vec3 N) {\n"
            "    return SurfaceExt(vec4(0.0), vec4(N, 0.0), vec4(0.0), vec4(0.0), vec4(0.0), vec4(0.0), vec4(0.0),\n"
            "                      vec4(0.04, 0.0, 0.0, 0.0), vec4(0.6, 0.0, 0.0, 0.0), vec4(0.0), vec4(0.0), 1.0, vec4(0.0));\n"
            "}\n"
            // A surface that knows its horizon hides a sun lower than it: the shadow of ground too far off for a shadow map.
            // horizon is east (+x), south-east, south (+z), south-west; rest is west, north-west, north, north-east; each the sine
            // of the angle the ground stands to that way. Interpolate between the two bearings that enclose the sun.
            "highp float horizonSun(in highp vec4 horizon, in highp vec4 rest, in highp vec3 L) {\n"
            "    if (dot(horizon + rest, vec4(1.0)) <= 0.0) return 1.0;\n"
            "    highp float horizontal = length(L.xz);\n"
            "    if (horizontal < 1e-4) return step(0.0, L.y);\n"
            "    highp vec2 axis = abs(L.xz);\n"
            "    bool east = L.x >= 0.0, south = L.z >= 0.0;\n"
            "    highp float cardinal = axis.x >= axis.y ? (east ? horizon.x : rest.x) : (south ? horizon.z : rest.z);\n"
            "    highp float diagonal = south ? (east ? horizon.y : horizon.w) : (east ? rest.w : rest.y);\n"
            "    highp float angle = atan(min(axis.x, axis.y) / max(axis.x, axis.y));\n"
            "    highp float rise = mix(cardinal, diagonal, angle * 1.27323954);\n"
            "    return smoothstep(rise - 0.03, rise + 0.03, L.y);\n"
            "}\n"
            "highp float distributionCharlie(in highp float NdotH, in highp float a) {\n"
            "    highp float invA = 1.0 / max(a, 1e-3);\n"
            "    highp float sin2 = max(1.0 - NdotH * NdotH, 0.0078125);\n"
            "    return (2.0 + invA) * pow(sin2, invA * 0.5) / 6.28318531;\n"
            "}\n"
            "highp float visibilityNeubelt(in highp float NdotV, in highp float NdotL) {\n"
            "    return 1.0 / max(4.0 * (NdotL + NdotV - NdotL * NdotV), 1e-4);\n"
            "}\n"
            "highp float distributionGGXAniso(in highp float at, in highp float ab, in highp float ToH,\n"
            "                                 in highp float BoH, in highp float NoH) {\n"
            "    highp float a2 = at * ab;\n"
            "    highp vec3 d = vec3(ab * ToH, at * BoH, a2 * NoH);\n"
            "    highp float b2 = a2 / max(dot(d, d), 1e-7);\n"
            "    return a2 * b2 * b2 / 3.14159265;\n"
            "}\n"
            "highp float visibilityGGXAniso(in highp float at, in highp float ab, in highp float ToV, in highp float BoV,\n"
            "                               in highp float ToL, in highp float BoL, in highp float NoV, in highp float NoL) {\n"
            "    highp float lambdaV = NoL * length(vec3(at * ToV, ab * BoV, NoV));\n"
            "    highp float lambdaL = NoV * length(vec3(at * ToL, ab * BoL, NoL));\n"
            "    return 0.5 / max(lambdaV + lambdaL, 1e-5);\n"
            "}\n"
            "highp vec3 filmFresnel(in highp vec3 F, in highp float cosTheta, in highp vec4 film) {\n"
            "    highp float sinT2 = (1.0 - cosTheta * cosTheta) / (film.y * film.y);\n"
            "    highp float cosT = sqrt(max(1.0 - sinT2, 0.0));\n"
            "    highp float opd = 2.0 * film.y * film.z * cosT;\n"
            "    highp vec3 tint = vec3(0.5) + 0.5 * cos(6.28318531 * opd / vec3(650.0, 510.0, 475.0));\n"
            "    return clamp(F * mix(vec3(1.0), tint * 2.0, film.x), vec3(0.0), vec3(1.0));\n"
            "}\n"
            // The body of the per-light loop, a function so that the lights the tiles carry are shaded by the same code as the sixteen.
            // The layer of the sprite being lit, as its vertex wrote it (the layer plus 129; 0 when the surface has none to test), and
            // whether a light's range of layers, which rides in shadowMap.y above the tile count, takes it in. See packLightLayerRange.
            "#ifdef ES_LIGHT_RESPONSE\n"
            "// The two the shader defines: how much of a light a point answers with, and what highlight it draws of it.\n"
            "highp vec3 lightResponse(in highp vec3 toLight, in highp float facing, in highp float seen);\n"
            "highp vec3 lightResponseGloss(in highp float NdotH, in highp float facing, in highp float seen);\n"
            "#endif\n"
            "highp float g_surfaceLayer = 0.0;\n"
            // A highlight the 2D lights add up while applyLighting2DSpecular asks for one: its exponent (0 = none asked) and the sum.
            "highp float g_gloss2D = 0.0;\n"
            "highp vec3 g_specular2D = vec3(0.0);\n"
            "bool lightReachesLayer(in highp float rangeLane) {\n"
            "    if (rangeLane < 8.0 || g_surfaceLayer < 0.5) return true;\n"
            "    highp float range = floor(rangeLane / 8.0);\n"
            "    highp float lo = mod(range, 256.0) - 128.0;\n"
            "    highp float hi = 127.0 - floor(range / 256.0);\n"
            "    highp float layer = g_surfaceLayer - 129.0;\n"
            "    return layer >= lo && layer <= hi;\n"
            "}\n"
            "void shadeLight(in highp vec4 pd, in highp vec4 col, in highp vec4 sp, in highp vec4 sh, in highp vec4 sm,\n"
            "                in highp vec4 fo, in highp vec3 N, in highp vec3 V, in highp vec3 worldPos,\n"
            "                in highp float a, in highp vec3 F0, in highp float NdotV, in highp float specular,\n"
            "                in highp float roughness, in SurfaceExt ext, inout highp vec3 lit, inout highp vec3 gloss,\n"
            "                inout highp vec3 extra, in bool shadow3D);\n"
            // The lighting model in its general form; a lit 2D surface is its zero
            // (metallic 0, roughness 1, specular 0 leaves albedo * NdotL, pixel for pixel
            // what this engine has always drawn), so there is one model and not two.
            "highp vec3 applyLightingSurfaceBRDF(in highp vec3 diffuse, in highp vec3 F0, in highp vec3 N,\n"
            "                                     in highp vec3 worldPos, in highp vec3 V,\n"
            "                                     in highp float roughness, in highp float specular,\n"
            "                                     in highp float ao, in SurfaceExt ext) {\n"
            "#ifdef ES_SURFACE_ONLY\n"
            "    return diffuse;\n"
            "#else\n"
            "    g_probePos = worldPos;\n"
            // glTF's specularFactor scales the whole lobe, so 0 removes it rather than
            // leaving Schlick's grazing-angle rim behind.
            "    highp float a = max(roughness * roughness, 1e-3);\n"
            "    highp float NdotV = max(dot(N, V), 1e-4);\n"
            // Occlusion darkens the light that arrives from everywhere, which is the
            // environment; a surface's own lights are unobstructed by it. The screen's
            // occlusion (an SSAO or GTAO effect, worked out before the scene is lit)
            // joins the material's here, so it darkens what the sun does not.
            "    ao *= screenOcclusion(worldPos);\n"
            "    highp vec3 lit = indirectIrradiance(N) * ao;\n"
            "    highp vec3 gloss = vec3(0.0);\n"
            "    highp vec3 extra = vec3(0.0);\n"
            // A Light has no third coordinate, so distance stays in the plane and a
            // point light's height is its radius. Normal and view are the 3D part.
            // As many as are lit: read for a slot nobody uses, a light's six vectors cost more on a phone than the one light shaded.
            "    int lightCount = int(u_ambient.a);\n"
            // Which of them can reach this point at all, from the screen tile it falls in through the view the masks were marked
            // through (LightStore::markLoopLights, the masks' upper half): a lamp across the street is not worked out here. A point
            // that view does not see finds no tile, and every light is worked out.
            "    highp uint reach3D = 0xFFFFu;\n"
            "#ifdef ES_SURFACE_3D\n"
            "    if (u_tileInfo.w >= 2.0) {\n"
            "        highp vec4 tileClip = u_tileView * vec4(worldPos, 1.0);\n"
            "        highp vec2 tileNdc = tileClip.xy / max(tileClip.w, 1e-4);\n"
            "        if (tileClip.w > 1e-4 && abs(tileNdc.x) <= 1.0 && abs(tileNdc.y) <= 1.0) {\n"
            "            ivec2 tileCount = ivec2(int(u_tileInfo.y), int(u_tileInfo.z));\n"
            "            ivec2 tile = clamp(ivec2(floor((tileNdc * 0.5 + 0.5) * vec2(tileCount))), ivec2(0), tileCount - ivec2(1));\n"
            "            reach3D = u_tileMask[tile.y * tileCount.x + tile.x].w >> 16u;\n"
            "        }\n"
            "    }\n"
            "#endif\n"
            // The sun as it comes through the water above this point, worked out once before the loop for the one light it changes
            // (u_waterSun.z, a whole slot or none): called from the loop's body, it made the HLSL compiler (ANGLE on D3D11) take 17 s
            // over the Water program instead of 7.
            // The helper leaves the light alone above the wave reach. Skip that work in the
            // GLSL path, where keeping the temporary light live costs time on dry terrain.
            "#ifdef ES_SURFACE_3D\n"
            "    int waterSunAt = -1;\n"
            "    Light waterSunLamp;\n"
            "    if (u_waterRect.z > 0.0 && !(u_waterDepth.x - worldPos.y < -u_waterDepth.y)\n"
            "        && u_waterSun.z >= 0.0 && fract(u_waterSun.z) == 0.0 && int(u_waterSun.z) < lightCount) {\n"
            "        waterSunAt = int(u_waterSun.z);\n"
            "        waterSunLamp = u_lights[waterSunAt];\n"
            "        waterIncidentSun(waterSunLamp, worldPos);\n"
            "    }\n"
            "#endif\n"
            "    for (int i = 0; i < lightCount; ++i) {\n"
            "        if ((reach3D & (1u << uint(i))) == 0u) continue;\n"
            "        Light lamp = u_lights[i];\n"
            "#ifdef ES_SURFACE_3D\n"
            "        if (i == waterSunAt) {\n"
            "            lamp.posDir = waterSunLamp.posDir;\n"
            "            lamp.color = waterSunLamp.color;\n"
            "        }\n"
            "#endif\n"
            "        shadeLight(lamp.posDir, lamp.color, lamp.spot, lamp.shadow,\n"
            "                   lamp.shadowMap, lamp.falloff, N, V, worldPos, a, F0, NdotV,\n"
            "                   specular, roughness, ext, lit, gloss, extra, true);\n"
            "    }\n"
            "#ifndef ES_LIGHT_DIRECT\n"
            // The lights past the sixteen: this pixel's tile is found from where the fragment lands through the camera it was drawn by
            // (normalized device coordinates, the same on every backend), and only the lights whose bit is set in its mask are shaded.
            "    int tiledCount = int(u_tileInfo.x);\n"
            "    if (tiledCount > 0) {\n"
            "        highp vec4 tileClip = u_projection * vec4(worldPos, 1.0);\n"
            "        highp vec2 tileNdc = tileClip.xy / max(tileClip.w, 1e-4);\n"
            "        ivec2 tileCount = ivec2(int(u_tileInfo.y), int(u_tileInfo.z));\n"
            "        ivec2 tile = clamp(ivec2(floor((tileNdc * 0.5 + 0.5) * vec2(tileCount))), ivec2(0), tileCount - ivec2(1));\n"
            "        highp uvec4 mask = u_tileMask[tile.y * tileCount.x + tile.x];\n"
            // One loop over the lights the tile can hold, not one per word and bit: a bound the HLSL compiler cannot unroll (see the shadow tap loops).
            "        for (int k = 0; k < tiledCount; ++k) {\n"
            "            highp uint bits = k < 32 ? mask.x : (k < 64 ? mask.y : mask.z);\n"
            "            if (bits == 0u) { k |= 31; continue; }\n"
            "            if ((bits & (1u << uint(k & 31))) == 0u) continue;\n"
            "            shadeLight(u_tiledLights[k].posDir, u_tiledLights[k].color, u_tiledLights[k].spot,\n"
            "                       u_tiledLights[k].shadow, u_tiledLights[k].shadowMap, u_tiledLights[k].falloff,\n"
            "                       N, V, worldPos, a, F0, NdotV, specular, roughness, ext, lit, gloss, extra, false);\n"
            "        }\n"
            "    }\n"
            // The environment, which for this engine is the ambient term: the same
            // radiance from every direction. A metal has no diffuse, so without a
            // reflection of it a metal is black wherever no light happens to point.
            "#endif\n"
            "#ifdef ES_LIGHT_RESPONSE\n"
            "    return diffuse * lit + gloss;\n"
            "#else\n"
            "    highp vec2 ab = envBRDFApprox(NdotV, roughness);\n"
            // Multiple scattering, and the diffuse under the specular: see the WGSL twin.
            "    highp float Ess = ab.x + ab.y;\n"
            "    highp vec3 FssEss = F0 * ab.x + ab.y;\n"
            "    highp vec3 FmsEms = vec3(0.0);\n"
            "    highp vec3 kd = vec3(1.0);\n"
            "    if (ext.misc.y <= 0.0 || ext.strand.y > 0.0) {\n"
            "        highp float Ems = 1.0 - Ess;\n"
            "        highp vec3 Favg = F0 + (vec3(1.0) - F0) / 21.0;\n"
            "        FmsEms = FssEss * Favg * Ems / (vec3(1.0) - Ems * Favg);\n"
            "        gloss *= vec3(1.0) + F0 * (1.0 / max(Ess, 0.05) - 1.0);\n"
            "        kd = max(vec3(1.0) - (FssEss + FmsEms) * specular, vec3(0.0));\n"
            "    }\n"
            "    highp vec3 envR = reflect(-V, N);\n"
            "    if (ext.aniso.w != 0.0 || ext.misc.y > 0.0) {\n"
            "        highp vec3 T = ext.aniso.xyz;\n"
            "        highp vec3 grain = (ext.aniso.w >= 0.0 && ext.misc.y <= 0.0) ? cross(N, T) : T;\n"
            "        highp vec3 bent = normalize(cross(cross(grain, V), grain));\n"
            "        envR = reflect(-V, normalize(mix(N, bent, ext.misc.y > 0.0 ? 0.55 : abs(ext.aniso.w))));\n"
            "    }\n"
            "    highp vec3 envF = FssEss + FmsEms;\n"
            "    if (ext.film.x > 0.0) envF = filmFresnel(envF, NdotV, ext.film);\n"
            "    gloss += envRadiance(envR, roughness, reflectionColumn(), worldPos)\n"
            "           * (specularOcclusion(NdotV, ao, roughness) * specular)\n"
            "           * envF;\n"
            "    highp vec3 base = diffuse * lit * kd + gloss;\n"
            "    highp float baseScale = 1.0;\n"
            "    if (ext.coat.x > 0.0) {\n"
            "        highp float coatNdotV = max(dot(ext.coatN.xyz, V), 1e-4);\n"
            "        highp vec2 cab = envBRDFApprox(coatNdotV, ext.coat.y);\n"
            "        highp float coatF0 = ext.coat.z > 0.0 ? ext.coat.z : 0.04;\n"
            "        highp float Fc = (coatF0 * cab.x + cab.y) * ext.coat.x;\n"
            "        baseScale *= 1.0 - Fc;\n"
            "        extra += envRadiance(reflect(-V, ext.coatN.xyz), ext.coat.y, reflectionColumn(), worldPos)\n"
            "               * (specularOcclusion(coatNdotV, ao, ext.coat.y) * Fc);\n"
            "    }\n"
            "    if (dot(ext.sheen.rgb, vec3(1.0)) > 0.0) {\n"
            "        highp float sheenAlbedo = 0.2 + 0.3 * ext.sheen.a;\n"
            "        baseScale *= 1.0 - max(max(ext.sheen.r, ext.sheen.g), ext.sheen.b) * sheenAlbedo;\n"
            "        extra += ext.sheen.rgb * (indirectIrradiance(N) * ao * sheenAlbedo);\n"
            "    }\n"
            "    return base * baseScale + extra;\n"
            "#endif\n"
            "#endif\n"
            "}\n"
            "highp vec3 applyLightingSurface(in highp vec3 albedo, in highp vec3 N, in highp vec3 worldPos,\n"
            "                                 in highp vec3 V, in highp float metallic, in highp float roughness,\n"
            "                                 in highp float specular, in highp float ao, in SurfaceExt ext) {\n"
            "    return applyLightingSurfaceBRDF(albedo * (1.0 - metallic), mix(vec3(ext.misc.x), albedo, metallic),\n"
            "                                    N, worldPos, V, roughness, specular, ao, ext);\n"
            "}\n"
            "highp vec3 applyLightingPBR(in highp vec3 albedo, in highp vec3 N, in highp vec3 worldPos,\n"
            "                            in highp vec3 V, in highp float metallic,\n"
            "                            in highp float roughness, in highp float specular,\n"
            "                            in highp float ao) {\n"
            "    return applyLightingSurface(albedo, N, worldPos, V, metallic, roughness, specular, ao, surfaceExtNone(N));\n"
            "}\n"
            "void shadeLight(in highp vec4 pd, in highp vec4 col, in highp vec4 sp, in highp vec4 sh, in highp vec4 sm,\n"
            "                in highp vec4 fo, in highp vec3 N, in highp vec3 V, in highp vec3 worldPos,\n"
            "                in highp float a, in highp vec3 F0, in highp float NdotV, in highp float specular,\n"
            "                in highp float roughness, in SurfaceExt ext, inout highp vec3 lit, inout highp vec3 gloss,\n"
            "                inout highp vec3 extra, in bool shadow3D) {\n"
            // A slot nothing lights from (the block holds sixteen and a scene has one or two): every term below is its colour times
            // its intensity, so it adds exactly nothing, but the lobe is worked out for it all the same without this.
            "        if (col.a == 0.0 || !lightReachesLayer(sm.y)) return;\n"
            "        highp vec3 L;\n"
            "        highp float atten;\n"
            "        highp vec2 target = pd.xy;\n"           // shadow-ray aim point (light position by default)
            "        bool castShadow = true;\n"
            "        highp float reached = 1.0;\n"
            "        if (pd.z < 0.5) {\n"
            "            highp vec3 toL = lightVector(pd, sh, worldPos);\n"
            "            highp float dist = lightDistance(toL);\n"
            "            atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);\n"
            "            L = towardLight(toL, N);\n"
            "            reached = atten;\n"
            "        } else if (pd.z < 1.5) {\n"
            "            atten = 1.0;\n"
            // pd.w is the aim's third component here; point/spot spend that slot on radius.
            "            L = normalize(-vec3(pd.xy, pd.w));\n"
            // Directional rays are parallel: aim at a far point toward the light source, opt in via
            // a positive march distance, and require a real direction (a zeroed one casts nothing).
            "            highp vec2 toLight = (dot(pd.xy, pd.xy) > 1e-8) ? normalize(-pd.xy) : vec2(0.0);\n"
            "            castShadow = sh.y > 0.0 && dot(toLight, toLight) > 0.5;\n"
            "            target = worldPos.xy + toLight * sh.y;\n"
            // The sky's cloud shadow on the sun, where a sky casts one: x is its tile plus one (a directional light has no cone).
            "            if (sp.x > 0.5) atten *= cloudShadow3D(worldPos, int(sp.x) - 1);\n"
            "            highp vec4 spherical = ext.sphereHorizon;\n"
            "            if (dot(spherical.xyz, spherical.xyz) > 0.0) {\n"
            "                atten *= smoothstep(spherical.w - 0.005, spherical.w + 0.005, dot(spherical.xyz, L));\n"
            "            } else {\n"
            "                atten *= mix(1.0, horizonSun(ext.horizon, ext.horizonRest, L), ext.horizonStrength);\n"
            "            }\n"
            "        } else {\n"
            "            highp vec3 toL = lightVector(pd, sh, worldPos);\n"
            "            highp float dist = lightDistance(toL);\n"
            "            atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);\n"
            "            L = towardLight(toL, N);\n"
            "            atten *= spotCone(sp, sh, toL, dist);\n"
            "            reached = atten;\n"
            "        }\n"
            // A surface facing away from the light, with nothing that takes light from behind (a coat, sheen, scattering, hair),
            // gets nothing from it: diffuse and highlight are both its radiance, which is NdotL times the rest. So its shadow is not
            // looked up, which is most of what a shadowed light costs a pixel (a soft one searches twenty-one texels before it knows
            // anything), and a lamp lights the far side of half of what stands round it.
            // Nor does one that does not reach it (past its radius, outside its cone): every term below is times atten.
            "#ifdef ES_LIGHT_RESPONSE\n"
            "        if (reached <= 0.0) return;\n"
            "#else\n"
            "        if (atten <= 0.0 || (dot(N, L) <= 0.0 && ext.misc.y <= 0.0 && ext.coat.x <= 0.0 && ext.scatter.a <= 0.0\n"
            "            && dot(ext.sheen.rgb, vec3(1.0)) <= 0.0)) return;\n"
            "#endif\n"
            // Only pay for the mask read when the light actually reaches this fragment (skips
            // the zeroed/inactive slots and unlit fragments).
            "#ifndef ES_LIGHT_DIRECT\n"
            "        if (col.a > 0.0 && atten > 0.0) {\n"
            "            atten *= shapeFactor2D(fo.w, worldPos.xy);\n"
            "#ifdef ES_LIGHT_RESPONSE\n"
            "            reached *= shapeFactor2D(fo.w, worldPos.xy);\n"
            "#endif\n"
            "        }\n"
            "        if (castShadow && fo.z > 0.0 && col.a > 0.0 && atten > 0.0) {\n"
            "            atten *= mix(1.0, shadowFactor2D(sm.w, worldPos.xy), fo.z);\n"
            "        }\n"
            "#endif\n"
            // The tiles this light rendered into, which are its own: a fragment
            // tested against every map in the atlas would be darkened by geometry
            // seen from somewhere no light reaching it is standing.
            // A light the tiles carry has no shadow map (the sixteen are where the lights that cast are), so its call says so and the compiler
            // drops the lookup from that copy of this function: a program holds the whole shadow filter once, not twice.
            // Strength is clamped to [0, 1]. The product is positive only if the light has tiles and the surface needs them.
            "        if (shadow3D && mod(sm.y, 8.0) * fo.z > 0.0 && atten > 0.0) {\n"
            "            atten *= mix(1.0, shadowFactor3D(worldPos, N, L, vec2(sh.x, sm.z),\n"
            "                                             int(sm.x), int(mod(sm.y, 8.0))), fo.z);\n"
            "        }\n"
            // A fully blocked light contributes no direct lobe. This branch helped ANGLE/D3D11,
            // while the same branch in WGSL slowed the scene on Dawn/D3D12.
            "#ifdef ES_LIGHT_RESPONSE\n"
            "        if (reached <= 0.0) return;\n"
            "        highp vec3 incident = col.rgb * (col.a * reached);\n"
            "        highp float seen = clamp(atten / reached, 0.0, 1.0);\n"
            "        highp float facing = dot(N, L);\n"
            "        lit += incident * lightResponse(L, facing, seen);\n"
            "        gloss += incident * lightResponseGloss(max(dot(N, normalize(L + V)), 0.0), facing, seen);\n"
            "#else\n"
            "        if (atten == 0.0) return;\n"
            "        highp float ndotl = max(dot(N, L), 0.0);\n"
            // Hair (misc.y above zero; aniso.xyz is the strand): Kajiya-Kay diffuse, which lights a strand by how far light is from along it.
            "        if (ext.misc.y > 0.0) {\n"
            "            highp float along = dot(ext.aniso.xyz, L);\n"
            "            ndotl = mix(ndotl, sqrt(max(1.0 - along * along, 0.0)) * clamp(dot(N, L) * 0.5 + 0.65, 0.0, 1.0), ext.strand.x);\n"
            "        }\n"
            "        highp vec3 radiance = col.rgb * (col.a * ndotl * atten);\n"
            "        lit += radiance;\n"
            // A uniform branch: a surface that reflects nothing does not pay for the lobe. The pi turns the engine's light intensity
            // into the irradiance the BRDF wants (the diffuse side cancels it against albedo/pi). Hair has two narrow lobes of its own.
            "        if (specular > 0.0 && ext.misc.y > 0.0 && ext.strand.y <= 0.0) {\n"
            "            highp vec3 H = normalize(L + V);\n"
            "            highp float primaryExp = clamp(2.0 / (a * a), 8.0, 900.0);\n"
            "            highp vec3 t1 = normalize(ext.aniso.xyz + N * ext.misc.z);\n"
            "            highp vec3 t2 = normalize(ext.aniso.xyz + N * ext.misc.w);\n"
            "            highp float h1 = dot(t1, H);\n"
            "            highp float h2 = dot(t2, H);\n"
            "            highp float lobe1 = smoothstep(-1.0, 0.0, h1) * pow(sqrt(max(1.0 - h1 * h1, 0.0)), primaryExp);\n"
            "            highp float lobe2 = smoothstep(-1.0, 0.0, h2) * pow(sqrt(max(1.0 - h2 * h2, 0.0)), primaryExp * 0.3);\n"
            "            highp vec3 lightOn = col.rgb * (col.a * atten * clamp(dot(N, L) + 0.35, 0.0, 1.0));\n"
            "            gloss += lightOn * (lobe1 * 0.55 + lobe2 * ext.scatter.rgb * 1.6) * (ext.misc.y * specular);\n"
            "        } else if (specular > 0.0) {\n"
            "            highp vec3 H = normalize(L + V);\n"
            // Hair with an anisotropy: Principled's anisotropic GGX along the strand. See the WGSL twin.
            "            highp float brdf;\n"
            "            if (ext.misc.y > 0.0) {\n"
            "                highp vec3 T = ext.aniso.xyz;\n"
            "                highp vec3 B = cross(N, T);\n"
            "                highp float aspect = sqrt(max(1.0 - 0.9 * ext.strand.y, 0.01));\n"
            "                highp float at = max(a / aspect, 0.002);\n"
            "                highp float ab = max(a * aspect, 0.002);\n"
            "                brdf = distributionGGXAniso(at, ab, dot(T, H), dot(B, H), max(dot(N, H), 0.0))\n"
            "                     * visibilityGGXAniso(at, ab, dot(T, V), dot(B, V), dot(T, L), dot(B, L), NdotV, ndotl);\n"
            "            } else if (ext.aniso.w != 0.0) {\n"
            "                highp vec3 T = ext.aniso.xyz;\n"
            "                highp vec3 B = cross(N, T);\n"
            "                highp float at = max(a * (1.0 + ext.aniso.w), 0.002);\n"
            "                highp float ab = max(a * (1.0 - ext.aniso.w), 0.002);\n"
            "                brdf = distributionGGXAniso(at, ab, dot(T, H), dot(B, H), max(dot(N, H), 0.0))\n"
            "                     * visibilityGGXAniso(at, ab, dot(T, V), dot(B, V), dot(T, L), dot(B, L), NdotV, ndotl);\n"
            "            } else {\n"
            "                brdf = distributionGGX(max(dot(N, H), 0.0), a) * visibilitySmithGGX(NdotV, ndotl, a);\n"
            "            }\n"
            "            highp vec3 F = fresnelSchlick(max(dot(V, H), 0.0), F0);\n"
            "            if (ext.film.x > 0.0) F = filmFresnel(F, max(dot(V, H), 0.0), ext.film);\n"
            "            gloss += radiance * F\n"
            "                   * (brdf * 3.14159265 * specular);\n"
            "        }\n"
            "        if (col.a > 0.0 && atten > 0.0\n"
            "            && (ext.coat.x > 0.0 || ext.scatter.a > 0.0 || dot(ext.sheen.rgb, vec3(1.0)) > 0.0)) {\n"
            "            highp vec3 irr = col.rgb * (col.a * atten);\n"
            "            highp vec3 Hx = normalize(L + V);\n"
            "            highp float VdotH = max(dot(V, Hx), 0.0);\n"
            "            if (ext.coat.x > 0.0) {\n"
            "                highp float coatNdotL = max(dot(ext.coatN.xyz, L), 0.0);\n"
            "                highp float coatA = max(ext.coat.y * ext.coat.y, 1e-3);\n"
            "                highp float coatF0 = ext.coat.z > 0.0 ? ext.coat.z : 0.04;\n"
            "                highp float Fc = (coatF0 + (1.0 - coatF0) * pow(1.0 - VdotH, 5.0)) * ext.coat.x;\n"
            "                extra += irr * coatNdotL\n"
            "                       * (distributionGGX(max(dot(ext.coatN.xyz, Hx), 0.0), coatA) * (0.25 / max(VdotH * VdotH, 1e-4))\n"
            "                          * Fc * 3.14159265);\n"
            "            }\n"
            "            if (dot(ext.sheen.rgb, vec3(1.0)) > 0.0) {\n"
            "                highp float sheenA = max(ext.sheen.a * ext.sheen.a, 1e-3);\n"
            "                extra += irr * ndotl * ext.sheen.rgb\n"
            "                       * (distributionCharlie(max(dot(N, Hx), 0.0), sheenA) * visibilityNeubelt(NdotV, ndotl) * 3.14159265);\n"
            "            }\n"
            "            if (ext.scatter.a > 0.0) {\n"
            "                highp vec3 wrapWidth = vec3(ext.scatter.a) * mix(vec3(1.0), vec3(1.0, 0.45, 0.25) * (0.3 + 1.7 * ext.trans.z), ext.trans.w);\n"
            "                highp vec3 wrapped = clamp((vec3(dot(N, L)) + wrapWidth) / (vec3(1.0) + wrapWidth), vec3(0.0), vec3(1.0));\n"
            "                extra += irr * ext.scatter.rgb * max(wrapped - vec3(ndotl), vec3(0.0));\n"
            "                highp vec3 Hb = normalize(L + N * 0.3);\n"
            "                extra += irr * ext.scatter.rgb\n"
            "                       * (pow(clamp(dot(V, -Hb), 0.0, 1.0), 4.0) * ext.trans.x * (1.0 - ext.trans.y));\n"
            "            }\n"
            "        }\n"
            "#endif\n"
            "}\n"
            // A lit sprite's light: the general model at metallic 0, roughness 1, specular 0, which is albedo times what arrives, written
            // out as only that. The sums are the general ones term for term, so the picture is the same; what differs is what a pixel
            // pays: the two 2D masks are read once for the pixel and not once per light, and nothing of the highlight is carried along.
            // The three kinds of light keep a branch each, as the general function has them: folding point and spot into one, or
            // leaving early when a light does not reach, measured SLOWER on D3D (5.7 ms against 4.7). 32 screen-filling lit layers
            // under four lamps: 5.4 ms to 4.7 on WebGL2, 8.8 to 6.5 on WebGPU (docs/GPU_PERFORMANCE_OPTIONS.md, section 9).
            "void shadeLight2D(in highp vec4 pd, in highp vec4 col, in highp vec4 sp, in highp vec4 sh, in highp vec4 sm,\n"
            "                  in highp vec4 fo, in highp vec3 N, in highp vec3 worldPos, in bool masked,\n"
            "                  in highp vec4 shadowMask, in highp vec4 shapeMask, inout highp vec3 lit, in bool shadow3D) {\n"
            "    if (col.a == 0.0 || !lightReachesLayer(sm.y)) return;\n"
            "    highp vec3 L;\n"
            "    highp float atten = 1.0;\n"
            "    bool castShadow = true;\n"
            "    if (pd.z < 0.5) {\n"
            "        highp vec3 toL = lightVector(pd, sh, worldPos);\n"
            "        highp float dist = lightDistance(toL);\n"
            "        atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);\n"
            "        L = towardLight(toL, N);\n"
            "    } else if (pd.z < 1.5) {\n"
            "        L = normalize(-vec3(pd.xy, pd.w));\n"
            "        highp vec2 toLight = (dot(pd.xy, pd.xy) > 1e-8) ? normalize(-pd.xy) : vec2(0.0);\n"
            "        castShadow = sh.y > 0.0 && dot(toLight, toLight) > 0.5;\n"
            "    } else {\n"
            "        highp vec3 toL = lightVector(pd, sh, worldPos);\n"
            "        highp float dist = lightDistance(toL);\n"
            "        atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);\n"
            "        L = towardLight(toL, N);\n"
            "        atten *= spotCone(sp, sh, toL, dist);\n"
            "    }\n"
            "#ifndef ES_LIGHT_DIRECT\n"
            "    if (masked && col.a > 0.0 && atten > 0.0) {\n"
            "        if (fo.w >= 0.0) atten *= min(mask2DChannel(shapeMask, fo.w), 1.0);\n"
            "        if (castShadow && fo.z > 0.0 && sm.w >= 0.0 && atten > 0.0) {\n"
            "            highp float hidden = (sm.w < 3.5) ? mask2DChannel(shadowMask, sm.w) : mask2DChannel(shapeMask, sm.w - 4.0);\n"
            "            atten *= mix(1.0, 1.0 - min(hidden, 1.0), fo.z);\n"
            "        }\n"
            "    }\n"
            "#endif\n"
            "    if (shadow3D && mod(sm.y, 8.0) * fo.z > 0.0 && atten > 0.0) {\n"
            "        atten *= mix(1.0, shadowFactor3D(worldPos, N, L, vec2(sh.x, sm.z),\n"
            "                                         int(sm.x), int(mod(sm.y, 8.0))), fo.z);\n"
            "    }\n"
            "    if (g_gloss2D > 0.0) {\n"
            "        highp float NdotH = max(dot(N, normalize(L + vec3(0.0, 0.0, 1.0))), 1e-4);\n"
            "        g_specular2D += col.rgb * (col.a * atten * max(dot(N, L), 0.0) * pow(NdotH, g_gloss2D));\n"
            "    }\n"
            "    lit += col.rgb * (col.a * max(dot(N, L), 0.0) * atten);\n"
            "}\n"
            // `reach`: bit i set when loop light i can reach this quad at all (lightReachMask2D, settled where the quad was submitted);
            // the rest are not worked out. All sixteen bits for a surface nobody settled it for.
            "highp vec3 applyLighting2DReach(highp vec3 albedo, highp vec3 N, highp vec2 worldPos,\n"
            "                                highp float ao, int reach) {\n"
            "#ifdef ES_SURFACE_ONLY\n"
            "    return albedo;\n"
            "#else\n"
            "    highp vec3 P = vec3(worldPos, 0.0);\n"
            "    g_probePos = P;\n"
            "    highp vec3 lit = indirectIrradiance(N) * ao;\n"
            "#ifndef ES_LIGHT_DIRECT\n"
            // What the 2D scene's emitters send here, round its walls: indirect light, so the occlusion scales it as the ambient.
            "    lit += radiance2D(worldPos, N) * ao;\n"
            "#endif\n"
            "    bool masked = false;\n"
            "    highp vec4 shadowMask = vec4(0.0);\n"
            "    highp vec4 shapeMask = vec4(0.0);\n"
            "#ifndef ES_LIGHT_DIRECT\n"
            "    if (u_mask2DRect.z > 0.0) {\n"
            "        highp vec2 maskUv = mask2DUv(worldPos);\n"
            "        if (!(maskUv.x < 0.0)) {\n"
            "            masked = true;\n"
            "            shadowMask = frameScreenTexel(maskUv, 0);\n"
            "            shapeMask = frameScreenTexel(maskUv, 1);\n"
            "        }\n"
            "    }\n"
            "#endif\n"
            // The screen tile this pixel is in says which lights can reach it: the tiled ones in its first three words, and in the
            // fourth the loop's own sixteen (LightStore::markLoopLights), which is what spares a tilemap, whose vertices carry no reach.
            "#ifndef ES_LIGHT_DIRECT\n"
            "    int tiledCount = int(u_tileInfo.x);\n"
            "    bool hasLoopMask = (uint(u_tileInfo.w) & 1u) != 0u;\n"
            "    highp uvec4 tileBits = uvec4(0u);\n"
            "    if (tiledCount > 0 || hasLoopMask) {\n"
            "        highp vec4 tileClip = u_projection * vec4(P, 1.0);\n"
            "        highp vec2 tileNdc = tileClip.xy / max(tileClip.w, 1e-4);\n"
            "        ivec2 tileCount = ivec2(int(u_tileInfo.y), int(u_tileInfo.z));\n"
            "        ivec2 tile = clamp(ivec2(floor((tileNdc * 0.5 + 0.5) * vec2(tileCount))), ivec2(0), tileCount - ivec2(1));\n"
            "        tileBits = u_tileMask[tile.y * tileCount.x + tile.x];\n"
            "        if (hasLoopMask) reach = reach & int(tileBits.w);\n"
            "    }\n"
            "#endif\n"
            "    int lightCount = int(u_ambient.a);\n"
            "    for (int i = 0; i < lightCount; ++i) {\n"
            "        if (((reach >> i) & 1) == 0) continue;\n"
            "        shadeLight2D(u_lights[i].posDir, u_lights[i].color, u_lights[i].spot, u_lights[i].shadow,\n"
            "                     u_lights[i].shadowMap, u_lights[i].falloff, N, P, masked, shadowMask, shapeMask, lit, true);\n"
            "    }\n"
            "#ifndef ES_LIGHT_DIRECT\n"
            "    if (tiledCount > 0) {\n"
            // One loop over the lights the tile can hold, not one per word and bit: a bound the HLSL compiler cannot unroll (see the shadow tap loops).
            "        for (int k = 0; k < tiledCount; ++k) {\n"
            "            highp uint bits = k < 32 ? tileBits.x : (k < 64 ? tileBits.y : tileBits.z);\n"
            "            if (bits == 0u) { k |= 31; continue; }\n"
            "            if ((bits & (1u << uint(k & 31))) == 0u) continue;\n"
            "            shadeLight2D(u_tiledLights[k].posDir, u_tiledLights[k].color, u_tiledLights[k].spot,\n"
            "                         u_tiledLights[k].shadow, u_tiledLights[k].shadowMap, u_tiledLights[k].falloff,\n"
            "                         N, P, masked, shadowMask, shapeMask, lit, false);\n"
            "        }\n"
            "    }\n"
            "#endif\n"
            "    return albedo * lit;\n"
            "#endif\n"
            "}\n"
            "highp vec3 applyLighting2DAO(highp vec3 albedo, highp vec3 N, highp vec2 worldPos,\n"
            "                             highp float ao) {\n"
            "    return applyLighting2DReach(albedo, N, worldPos, ao, 65535);\n"
            "}\n"
            "highp vec3 applyLighting2D(highp vec3 albedo, highp vec3 N, highp vec2 worldPos) {\n"
            "    return applyLighting2DAO(albedo, N, worldPos, 1.0);\n"
            "}\n"
            // The same, for a sprite that knows its layer: layerLane is the varying the vertex stage wrote (v_lightLayer).
            // A negative lane carries, above the layer, which lights reach the quad (packSpriteLightLane): 512 apart, so the two come
            // apart by a power of two and whole. The sixteenth light has no bit and is always worked out.
            "highp vec3 applyLighting2DLayer(highp vec3 albedo, highp vec3 N, highp vec2 worldPos, highp float layerLane) {\n"
            "    highp float lane = abs(layerLane);\n"
            "    highp float reach = floor(lane * 0.001953125);\n"
            "    g_surfaceLayer = lane - reach * 512.0;\n"
            "    return applyLighting2DReach(albedo, N, worldPos, 1.0, layerLane < 0.0 ? int(reach) + 32768 : 65535);\n"
            "}\n"
            // The same, with a highlight: each light adds a Blinn-Phong lobe seen from straight in front (the 2D eye looks down -Z),
            // at most `specular` times the light, a tighter one smaller. `specular` is its colour and strength; `gloss` its exponent.
            "highp vec3 applyLighting2DSpecular(highp vec3 albedo, highp vec3 N, highp vec2 worldPos, highp float layerLane,\n"
            "                                   highp vec3 specular, highp float gloss) {\n"
            "    g_gloss2D = max(gloss, 0.0);\n"
            "    g_specular2D = vec3(0.0);\n"
            "    highp vec3 lit = applyLighting2DLayer(albedo, N, worldPos, layerLane);\n"
            "    g_gloss2D = 0.0;\n"
            "    return lit + specular * g_specular2D;\n"
            "}\n";
        // Emitted only for a variant that has the feature, not behind an #ifdef:
        // a varying declared in dead text still reads as one to a tool that
        // pairs the stages by name, and this one has no vertex output without it.
        if (std::find(features.begin(), features.end(), "MESH_LIGHTMAP") != features.end()) {
            // The bake's atlas and where this fragment sits in it; z says whether this
            // object has a patch at all. Square-law over LIGHTMAP_RANGE, which the
            // baker encodes with.
            static const char* kLightmapHeader =
                "in highp vec3 v_lightmap;\n"
                "uniform highp sampler2D u_lightmap;\n"
                "highp vec3 bakedIrradiance() {\n"
                "    highp vec3 c = textureLod(u_lightmap, v_lightmap.xy, 0.0).rgb;\n"
                "    return c * c * 8.0;\n"
                "}\n";
            assembled << kLightmapHeader;
            headerLines += countNewlines(kLightmapHeader);
        }
        assembled << kLitHeader << WATER_SUN_GLSL;
        headerLines += countNewlines(WATER_SUN_GLSL);
        headerLines += countNewlines(kLitHeader);
    }

    // The same block for a fullscreen pass that asks for it, with the two questions an effect puts to it.
    if (stage == ShaderStage::Fragment && parsed.domain == "PostProcess" && parsed.usesLights) {
        static const char* kPostLightHeader =
            "highp float unpackDepth(in highp vec3 c) {\n"
            "    return dot(c, vec3(1.0, 1.0 / 255.0, 1.0 / 65025.0));\n"
            "}\n"
            // The first directional light that shines: dir.xyz = where it stands in the sky, dir.w = 1 (0 = none).
            "void findSun(out highp vec4 dir, out highp vec4 color, out ivec2 tiles) {\n"
            "    dir = vec4(0.0);\n"
            "    color = vec4(0.0);\n"
            "    tiles = ivec2(0);\n"
            "    int slot = int(u_shadowParams.z) - 1;\n"
            "    if (slot >= 0) {\n"
            "        Light l = u_lights[slot];\n"
            "        dir = vec4(-normalize(vec3(l.posDir.x, l.posDir.y, l.posDir.w)), 1.0);\n"
            "        color = l.color;\n"
            "        tiles = ivec2(int(l.shadowMap.x), int(mod(l.shadowMap.y, 8.0)));\n"
            "    }\n"
            "}\n";
        assembled << kPostLightHeader;
        headerLines += countNewlines(kPostLightHeader);
    }
    if (stage == ShaderStage::Fragment && (parsed.domain == "Lit" || (parsed.domain == "PostProcess" && parsed.usesLights))) {
        static const char* kSunVisibility =
            "#if defined(ES_RECEIVE_SHADOW) || defined(ES_POST_LIGHTS)\n"
            "highp float sunVisibilityWithBias(in highp vec3 worldPos, in int first, in int count, in highp float bias) {\n"
            "    if (u_shadowParams.x < 0.5 || count <= 0) return 1.0;\n"
            "    highp float obscured = 0.0;\n"
            "    highp float remaining = 1.0;\n"
            "    for (int k = 0; k < 16; ++k) {\n"
            "        if (k >= count) break;\n"
            "        int t = first + k;\n"
            "        highp mat4 m = u_shadowMatrix[t];\n"
            "        highp vec4 c = m * vec4(worldPos, 1.0);\n"
            "        if (c.w <= 0.0) continue;\n"
            "        highp vec3 proj = c.xyz / c.w;\n"
            "        highp vec2 uv = proj.xy * 0.5 + 0.5;\n"
            "        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || proj.z < 0.0 || proj.z > 1.0) continue;\n"
            "        highp vec4 rect = u_shadowTile[t];\n"
            "        highp vec2 at = rect.xy + uv * rect.z;\n"
            "        highp vec2 lo = rect.xy + u_shadowParams.y * 0.5;\n"
            "        highp vec2 hi = rect.xy + rect.z - u_shadowParams.y * 0.5;\n"
            "        highp float d = unpackDepth(textureLod(u_shadowMap, clamp(at, lo, hi), 0.0).rgb);\n"
            "        highp float share = shadowCascadeWeight(t, proj, uv);\n"
            "        obscured += remaining * share * (d < clamp(proj.z * 0.5 + 0.5, 0.0, 1.0) - bias ? 1.0 : 0.0);\n"
            "        if (share >= 1.0) break;\n"
            "        remaining *= 1.0 - share;\n"
            "    }\n"
            "    return 1.0 - obscured;\n"
            "}\n"
            "highp float sunVisibility(in highp vec3 worldPos, in int first, in int count) {\n"
            "    return sunVisibilityWithBias(worldPos, first, count, 0.0025);\n"
            "}\n"
            // Air and water have no surface to self-shadow. Allow only the
            // precision error of the three-channel packed depth.
            "highp float sunVisibilityInMedium(in highp vec3 worldPos, in int first, in int count) {\n"
            "    return sunVisibilityWithBias(worldPos, first, count, 2.0 / 16581375.0);\n"
            "}\n"
            "#endif\n";
        assembled << kSunVisibility;
        headerLines += countNewlines(kSunVisibility);
    }

    if (!platform.empty()) {
        auto variantIt = parsed.variants.find(platform);
        if (variantIt != parsed.variants.end()) {
            assembled << variantIt->second;
            headerLines += countNewlines(variantIt->second);
        }
    }

    if (!parsed.sharedCode.empty()) {
        assembled << parsed.sharedCode;
        headerLines += countNewlines(parsed.sharedCode);
    }

    // A shader that writes its own vertex stage can take a material's hook too: it says where with a marker,
    // and the material that borrows the stage supplies the text (see MaterialStore::shadowProgram).
    std::string bodyText = stageIt->second;
    // Replaced even when there is no hook: the marker sits under `#ifdef ES_MATERIAL_VERTEX`, which ANGLE skips, but a
    // phone's GLES driver tokenizes a skipped group too and refuses its '@' ("Unknown character"), so a mesh drawn on the
    // device's own GL (a mini-game, a native GLES host) would not compile.
    if (stage == ShaderStage::Vertex) {
        fillHook(bodyText, "@@ES_VERTEX_HOOK@@", parsed.vertexHook);
        fillHook(bodyText, "@@ES_WORLD_VERTEX_DECL@@",
            has(features, "ES_VERTEX_WORLD_POSITION") ?
                "highp vec4 es_vertexWorldPosition = vec4(0.0);\n" : "");
    }
    // A hand-written vertex stage says where the shared morph helpers go (see morphHelpersGLSL).
    if (stage == ShaderStage::Vertex) fillHook(bodyText, "@@ES_MORPH@@", morphHelpersGLSL());
    std::string fogOutput;
    if (stage == ShaderStage::Fragment && target == ShaderTargetLanguage::GLSL_ES300
        && (parsed.domain == "Lit" || parsed.domain == "Unlit")
        && !has(features, "SHADOW_DEPTH") && !has(features, "ES_SCENE_DEPTH") && !has(features, "ES_VELOCITY")
        && !has(features, "ES_SURFACE_ONLY")) {
        const auto visibleBody = preprocessConditionals(bodyText, features);
        if (findWord(visibleBody, "gl_FragDepth") == std::string::npos) {
            fogOutput = glslColourOutput(visibleBody);
            if (!std::all_of(fogOutput.begin(), fogOutput.end(), isIdent)) fogOutput.clear();
        }
    }
    if (!fogOutput.empty()) {
        assembled << "#ifndef VULKAN\n#define main es_sceneMaterialFragment\n#endif\n";
        headerLines += 3;
    }
    assembled << blankUniformBlock(bodyText, "FrameConstants");
    if (!fogOutput.empty()) {
        assembled << R"glsl(
#ifndef VULKAN
#undef main
uniform highp float u_esFogDepthWriter;
void main() {
    es_sceneMaterialFragment();
    if (u_sceneDistanceFogRange.z <= 0.0 || u_esFogDepthWriter < 0.5) return;
    highp vec2 uv = (gl_FragCoord.xy - u_sceneDistanceFogRect.xy) * u_sceneDistanceFogRect.zw;
    highp float dist;
    if (u_camera.w > 0.5) {
        // Use the fragment's clip W before the depth buffer can round it away.
        dist = length(perspectiveRayPerViewDepth(uv)) / gl_FragCoord.w;
    } else {
        if (gl_FragCoord.z <= 0.5 || gl_FragCoord.z >= 1.0) return;
        dist = length(worldFromDepth(uv, gl_FragCoord.z) - worldFromDepth(uv, 0.5));
    }
    highp float factor = clamp((dist - u_sceneDistanceFogRange.x)
        / max(u_sceneDistanceFogRange.y - u_sceneDistanceFogRange.x, 1e-4), 0.0, 1.0)
        * u_sceneDistanceFogRange.z;
    highp vec3 fog = u_sceneDistanceFogColor.rgb;
#ifdef ES_LINEAR
    fog = srgbToLinear(fog);
#endif
)glsl";
        assembled << "    highp float coverage = " << fogOutput << ".a < 0.995 ? " << fogOutput << ".a : 1.0;\n";
        assembled << "    " << fogOutput << ".rgb = mix(" << fogOutput << ".rgb, fog * coverage, factor);\n}\n#endif\n";
    }
    if (stage == ShaderStage::Vertex && namesRecords(stageIt->second)) {
        assembled << instanceRecordGLSLBodies();
    }

    result.source = assembled.str();
    result.headerLineCount = headerLines;
    return result;
}

namespace {

std::string formatRemap(u32 logLine,
                        const std::vector<SourceLine>& stageMap,
                        u32 headerLineOffset,
                        bool parenStyle) {
    if (logLine <= headerLineOffset) return {};
    const u32 bodyLine = logLine - headerLineOffset;
    if (bodyLine == 0 || bodyLine > stageMap.size()) return {};
    const SourceLine& src = stageMap[bodyLine - 1];
    const std::string file = src.file.empty() ? std::string("<main>") : src.file;
    std::string out;
    if (parenStyle) {
        out = file + "(" + std::to_string(src.line) + ")";
    } else {
        out = file + ":" + std::to_string(src.line) + ":";
    }
    return out;
}

bool scanNumber(const std::string& log, usize start, usize& outEnd, u32& outNumber) {
    u32 num = 0;
    usize j = start;
    bool any = false;
    while (j < log.size() && std::isdigit(static_cast<unsigned char>(log[j]))) {
        num = num * 10 + static_cast<u32>(log[j] - '0');
        ++j;
        any = true;
    }
    if (!any) return false;
    outEnd = j;
    outNumber = num;
    return true;
}

}  // namespace

std::string ShaderParser::remapCompilerLog(const std::string& log,
                                           const std::vector<SourceLine>& stageMap,
                                           u32 headerLineOffset) {
    if (log.empty() || stageMap.empty()) return log;

    auto isWordChar = [](char c) {
        return std::isalnum(static_cast<unsigned char>(c)) || c == '_';
    };

    std::string out;
    out.reserve(log.size());
    const usize n = log.size();
    usize i = 0;
    while (i < n) {
        const bool boundary = (i == 0) || !isWordChar(log[i - 1]);
        if (boundary && i + 2 < n && log[i] == '0' && log[i + 1] == ':') {
            usize end = 0;
            u32 num = 0;
            if (scanNumber(log, i + 2, end, num) && end < n && log[end] == ':') {
                std::string rep = formatRemap(num, stageMap, headerLineOffset, /*parenStyle*/ false);
                if (!rep.empty()) {
                    out += rep;
                    i = end + 1;
                    continue;
                }
            }
        }
        if (boundary && i + 2 < n && log[i] == '0' && log[i + 1] == '(') {
            usize end = 0;
            u32 num = 0;
            if (scanNumber(log, i + 2, end, num) && end < n && log[end] == ')') {
                std::string rep = formatRemap(num, stageMap, headerLineOffset, /*parenStyle*/ true);
                if (!rep.empty()) {
                    out += rep;
                    i = end + 1;
                    continue;
                }
            }
        }
        out += log[i++];
    }
    return out;
}

// =============================================================================
// Private Methods
// =============================================================================

void ShaderParser::parseDirective(const std::string& line,
                                  std::string& directive,
                                  std::string& argument) {
    directive.clear();
    argument.clear();

    std::string trimmedLine = trim(line);
    if (trimmedLine.substr(0, 7) != "#pragma") {
        return;
    }

    std::string rest = trim(trimmedLine.substr(7));
    if (rest.empty()) {
        return;
    }

    usize spacePos = rest.find_first_of(" \t");
    if (spacePos == std::string::npos) {
        directive = rest;
    } else {
        directive = rest.substr(0, spacePos);
        argument = trim(rest.substr(spacePos + 1));
    }
}

ShaderProperty ShaderParser::parseParamDirective(const std::string& argument) {
    ShaderProperty prop;
    prop.fromParam = true;

    usize ssPos = 0;
    std::string typeStr;
    prop.name = nextToken(argument, ssPos);
    typeStr = nextToken(argument, ssPos);
    if (prop.name.empty() || typeStr.empty()) {
        prop.name.clear();  // signal invalid → caller drops it
        return prop;
    }
    prop.layered = typeStr == "textureArray";
    prop.type = prop.layered ? ShaderPropertyType::Texture : stringToPropertyType(typeStr);

    // Extract the contents of a `key(...)` clause from the directive argument.
    auto clause = [&](const char* key) -> std::optional<std::string> {
        const std::string token = std::string(key) + "(";
        usize p = argument.find(token);
        if (p == std::string::npos) return std::nullopt;
        usize open = p + token.size();
        usize close = argument.find(')', open);
        if (close == std::string::npos) return std::nullopt;
        return trim(argument.substr(open, close - open));
    };

    if (auto d = clause("default")) prop.defaultValue = *d;
    if (auto u = clause("ui")) prop.ui = *u;
    if (auto u = clause("unit")) prop.worldUnits = *u == "length" ? 1 : *u == "perLength" ? -1 : 0;
    if (auto r = clause("range")) {
        usize comma = r->find(',');
        if (comma != std::string::npos) {
            prop.rangeMin = static_cast<f32>(std::atof(trim(r->substr(0, comma)).c_str()));
            prop.rangeMax = static_cast<f32>(std::atof(trim(r->substr(comma + 1)).c_str()));
            prop.hasRange = true;
        }
    }

    // Default display name: strip a leading u_ and capitalize.
    prop.displayName = prop.name;
    if (prop.displayName.size() > 2 && prop.displayName.substr(0, 2) == "u_") {
        prop.displayName = prop.displayName.substr(2);
    }
    if (!prop.displayName.empty()) {
        prop.displayName[0] = static_cast<char>(std::toupper(prop.displayName[0]));
    }
    return prop;
}

namespace {

/** Whether @p text names @p word as a whole identifier. */
bool namesIdentifier(const std::string& text, std::string_view word) {
    const auto isIdent = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
    for (usize at = text.find(word); at != std::string::npos; at = text.find(word, at + 1)) {
        const bool startOk = at == 0 || !isIdent(text[at - 1]);
        const usize end = at + word.size();
        if (startOk && (end >= text.size() || !isIdent(text[end]))) return true;
    }
    return false;
}

/**
 * The batch units @p text reads through `u_textures`, as a mask: the one a literal index names (`u_textures[0]`), every one of
 * 0..7 where the index is worked out (a merged run of sprites) or the array is handed on whole.
 */
u32 batchUnitsRead(const std::string& text) {
    constexpr std::string_view word = "u_textures";
    const auto isIdent = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
    u32 mask = 0;
    for (usize at = text.find(word); at != std::string::npos; at = text.find(word, at + 1)) {
        usize i = at + word.size();
        if ((at > 0 && isIdent(text[at - 1])) || (i < text.size() && isIdent(text[i]))) continue;
        // A type before the name is its declaration, whose size is no read.
        usize before = at;
        while (before > 0 && std::isspace(static_cast<unsigned char>(text[before - 1]))) --before;
        if (before > 0 && before < at && isIdent(text[before - 1])) continue;
        while (i < text.size() && std::isspace(static_cast<unsigned char>(text[i]))) ++i;
        if (i >= text.size() || text[i] != '[') return 0xFFu;
        const usize close = text.find(']', i);
        if (close == std::string::npos) return 0xFFu;
        u32 index = 0;
        bool literal = close > i + 1;
        for (usize c = i + 1; c < close && literal; ++c) {
            if (std::isdigit(static_cast<unsigned char>(text[c]))) index = std::min(index * 10u + static_cast<u32>(text[c] - '0'), 255u);
            else if (!std::isspace(static_cast<unsigned char>(text[c]))) literal = false;
        }
        if (!literal) return 0xFFu;
        if (index < MATERIAL_TEXTURE_UNIT_BASE) mask |= 1u << index;
    }
    return mask;
}

}  // namespace

/**
 * The units below MATERIAL_TEXTURE_UNIT_BASE a material texture may take on @p shader, as a mask: those the engine binds per draw that
 * this shader never reads. Read are what its domain's injected code takes (Lit: shadow map, reflections, bake, both 2D masks; every
 * mesh: morph deltas) and what its own text names in either language: batch textures (batchUnitsRead), an engine sampler, a `tN`/`sN`
 * unit. A fullscreen pass and the UI reach their low units through their own conventions and keep none free.
 */
u32 ShaderParser::materialOverflowUnits(const ParsedShader& shader) {
    u32 reads = 0;
    if (shader.domain == "Lit") {
        reads = (1u << SHADOW_MAP_TEXTURE_UNIT) | (1u << ENV_MAP_TEXTURE_UNIT) | (1u << MORPH_DELTA_TEXTURE_UNIT)
              | (1u << LIGHTMAP_TEXTURE_UNIT) | (1u << FRAME_SCREEN_TEXTURE_UNIT);
    } else if (shader.domain == "Unlit") {
        reads = 1u << MORPH_DELTA_TEXTURE_UNIT;
    } else if (shader.domain == "PostProcess") {
        // A fullscreen pass is handed its input and the scene on 0 and 1, the shadow atlas and the environment on 2 and 3, and the
        // surface record and the scene's depth on 6 and 7, which its WGSL declares whether it reads them (PostProcessPipeline::renderPass):
        // 4 and 5 are left for a pass with more textures than the units above the base hold (a terrain's surface bake reads eight).
        reads = (1u << 0) | (1u << 1) | (1u << SHADOW_MAP_TEXTURE_UNIT) | (1u << ENV_MAP_TEXTURE_UNIT) | (1u << kGBufferUnit)
              | (1u << kSceneDepthUnit);
    } else {
        return 0;
    }

    std::string glsl = shader.sharedCode + shader.vertexHook;
    for (const auto& [stage, source] : shader.stages) glsl += source;
    for (const auto& [platform, source] : shader.variants) glsl += source;
    std::string wgsl = shader.wgslVertexHook;
    for (const auto& [stage, source] : shader.wgslStages) wgsl += source;
    const std::string both = glsl + wgsl;

    reads |= batchUnitsRead(both);
    for (const EngineSampler& e : ENGINE_SAMPLERS) {
        if (e.unit < MATERIAL_TEXTURE_UNIT_BASE && namesIdentifier(both, e.name)) reads |= 1u << e.unit;
    }
    u32 reachedTex = 0;
    u32 reachedSam = 0;
    scanWGSLReachedUnits(wgsl.c_str(), reachedTex, reachedSam);
    reads |= reachedTex | reachedSam;

    return ~reads & ((1u << MATERIAL_TEXTURE_UNIT_BASE) - 1u);
}

/** The next unit to hand out of @p free (see materialOverflowUnits), highest first, or -1 when none is left. */
i32 ShaderParser::takeOverflowUnit(u32& free) {
    for (i32 unit = static_cast<i32>(MATERIAL_TEXTURE_UNIT_BASE) - 1; unit >= 0; --unit) {
        if ((free & (1u << unit)) == 0) continue;
        free &= ~(1u << unit);
        return unit;
    }
    return -1;
}

void ShaderParser::computeMaterialLayout(ParsedShader& shader) {
    // std140 size/alignment for the supported scalar/vector param types.
    auto sizeAlign = [](ShaderPropertyType t, u32& size, u32& align) {
        switch (t) {
            case ShaderPropertyType::Float:
            case ShaderPropertyType::Int:   size = 4;  align = 4;  break;
            case ShaderPropertyType::Vec2:  size = 8;  align = 8;  break;
            case ShaderPropertyType::Vec3:  size = 12; align = 16; break;
            case ShaderPropertyType::Vec4:
            case ShaderPropertyType::Color: size = 16; align = 16; break;
            default:                        size = 0;  align = 0;  break;
        }
    };
    auto alignUp = [](u32 v, u32 a) -> u32 { return a == 0 ? v : (v + a - 1) & ~(a - 1); };

    // Material texture units start above the batch path's 0..7 slots
    // (must match renderer/MaterialConstants.hpp MATERIAL_TEXTURE_UNIT_BASE). Past
    // those, a texture takes a unit below the base that THIS shader never reads.
    u32 textureUnit = MATERIAL_TEXTURE_UNIT_BASE;
    u32 overflowFree = materialOverflowUnits(shader);
    u32 offset = 0;

    for (auto& p : shader.properties) {
        if (!p.fromParam) continue;  // legacy properties-block entries are reflection-only
        if (p.type == ShaderPropertyType::Texture) {
            p.std140Offset = -1;
            // The top unit is the frame's per-object record, on every mesh shader
            // there is. Handing it out here would bind a material's texture over
            // the records and draw every object at the origin.
            if (textureUnit < MESH_INSTANCE_TEXTURE_UNIT) {
                p.textureUnit = static_cast<i32>(textureUnit++);
                continue;
            }
            const i32 low = takeOverflowUnit(overflowFree);
            if (low >= 0) {
                p.textureUnit = low;
                continue;
            }
            ES_LOG_ERROR("shader {}: texture param \"{}\" finds no free texture unit: units {}..{} are"
                         " taken, and the {} domain leaves none of the engine's units below {} that this"
                         " shader does not read",
                         shader.name, p.name, MATERIAL_TEXTURE_UNIT_BASE, MESH_INSTANCE_TEXTURE_UNIT - 1,
                         shader.domain, MATERIAL_TEXTURE_UNIT_BASE);
            p.textureUnit = -1;
            continue;
        }
        u32 size = 0, align = 0;
        sizeAlign(p.type, size, align);
        if (size == 0) { p.std140Offset = -1; continue; }  // Unknown — not packed
        offset = alignUp(offset, align);
        p.std140Offset = static_cast<i32>(offset);
        offset += size;
    }

    shader.materialBlockSize = (offset == 0) ? 0 : alignUp(offset, 16);
}

ShaderProperty ShaderParser::parsePropertyAnnotation(const std::string& line) {
    ShaderProperty prop;

    usize uniformPos = line.find("uniform");
    if (uniformPos == std::string::npos) {
        return prop;
    }

    std::string afterUniform = trim(line.substr(uniformPos + 7));
    usize spacePos = afterUniform.find_first_of(" \t");
    if (spacePos == std::string::npos) {
        return prop;
    }

    std::string glslType = afterUniform.substr(0, spacePos);
    std::string rest = trim(afterUniform.substr(spacePos));

    usize semicolonPos = rest.find(';');
    if (semicolonPos == std::string::npos) {
        return prop;
    }

    prop.name = trim(rest.substr(0, semicolonPos));

    if (glslType == "float") {
        prop.type = ShaderPropertyType::Float;
    } else if (glslType == "vec2") {
        prop.type = ShaderPropertyType::Vec2;
    } else if (glslType == "vec3") {
        prop.type = ShaderPropertyType::Vec3;
    } else if (glslType == "vec4") {
        prop.type = ShaderPropertyType::Vec4;
    } else if (glslType == "int") {
        prop.type = ShaderPropertyType::Int;
    } else if (glslType == "sampler2D") {
        prop.type = ShaderPropertyType::Texture;
    } else {
        prop.type = ShaderPropertyType::Unknown;
    }

    usize propStart = line.find("@property");
    if (propStart != std::string::npos) {
        usize parenStart = line.find('(', propStart);
        usize parenEnd = line.find(')', parenStart);
        if (parenStart != std::string::npos && parenEnd != std::string::npos) {
            std::string params = line.substr(parenStart + 1, parenEnd - parenStart - 1);

            usize typePos = params.find("type");
            if (typePos != std::string::npos) {
                usize eqPos = params.find('=', typePos);
                if (eqPos != std::string::npos) {
                    usize valStart = params.find_first_not_of(" \t", eqPos + 1);
                    usize valEnd = params.find_first_of(" \t,)", valStart);
                    if (valStart != std::string::npos) {
                        std::string typeVal = params.substr(valStart, valEnd - valStart);
                        prop.type = stringToPropertyType(typeVal);
                    }
                }
            }

            usize defaultPos = params.find("default");
            if (defaultPos != std::string::npos) {
                usize eqPos = params.find('=', defaultPos);
                if (eqPos != std::string::npos) {
                    usize valStart = params.find_first_not_of(" \t", eqPos + 1);
                    usize valEnd = params.find_first_of(",)", valStart);
                    if (valStart != std::string::npos) {
                        prop.defaultValue = trim(params.substr(valStart, valEnd - valStart));
                    }
                }
            }

            usize namePos = params.find("name");
            if (namePos != std::string::npos) {
                usize quoteStart = params.find('"', namePos);
                usize quoteEnd = params.find('"', quoteStart + 1);
                if (quoteStart != std::string::npos && quoteEnd != std::string::npos) {
                    prop.displayName = params.substr(quoteStart + 1, quoteEnd - quoteStart - 1);
                }
            }
        }
    }

    if (prop.displayName.empty()) {
        prop.displayName = prop.name;
        if (prop.displayName.size() > 2 && prop.displayName.substr(0, 2) == "u_") {
            prop.displayName = prop.displayName.substr(2);
        }
        if (!prop.displayName.empty()) {
            prop.displayName[0] = static_cast<char>(std::toupper(prop.displayName[0]));
        }
    }

    return prop;
}

ShaderPropertyType ShaderParser::stringToPropertyType(const std::string& typeStr) {
    if (typeStr == "float") return ShaderPropertyType::Float;
    if (typeStr == "vec2") return ShaderPropertyType::Vec2;
    if (typeStr == "vec3") return ShaderPropertyType::Vec3;
    if (typeStr == "vec4") return ShaderPropertyType::Vec4;
    if (typeStr == "color") return ShaderPropertyType::Color;
    if (typeStr == "int") return ShaderPropertyType::Int;
    if (typeStr == "texture") return ShaderPropertyType::Texture;
    return ShaderPropertyType::Unknown;
}

std::string ShaderParser::trim(const std::string& str) {
    const char* whitespace = " \t\r\n";
    usize start = str.find_first_not_of(whitespace);
    if (start == std::string::npos) {
        return "";
    }
    usize end = str.find_last_not_of(whitespace);
    return str.substr(start, end - start + 1);
}

}  // namespace esengine::resource
