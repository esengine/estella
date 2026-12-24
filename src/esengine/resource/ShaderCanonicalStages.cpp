// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ShaderCanonicalStages.cpp
 * @brief   The engine-owned vertex stages and the record and morph snippets they share.
 */
#include "ShaderCanonicalStages.hpp"
#include "../renderer/store/InstanceConstants.hpp"
#include "../renderer/store/EngineTextureUnits.hpp"
#include "../renderer/store/MaterialConstants.hpp"
#include "../renderer/rhi/GfxEnums.hpp"
#include "../renderer/rhi/WgslBindings.hpp"
#include "../core/TexelMirror.hpp"
#include "../traffic/TrafficLayout.hpp"
#include <string_view>
#include <algorithm>

#include <string>

namespace esengine::resource {

/**
 * @brief How a vertex stage reaches its object's record and its draw's entry.
 *
 * @details Generated from the layout constants in InstanceConstants.hpp; a stage naming `esInstance*` or
 * `esApplyMorph` gets it. Read by texel fetch: Adreno 6xx cannot link dynamically indexed uniform arrays.
 */
bool namesRecords(const std::string& stageText) {
    return stageText.find("esInstance") != std::string::npos || stageText.find("esApplyMorph") != std::string::npos;
}

namespace {

std::string number(u32 value) { return std::to_string(value); }

/**
 * @brief Where an item on its way along a path is (PathTraffic), for a draw whose entry has a w: TrafficLayout.hpp has the formula.
 * @details `esTrafficPlace(head, clock)` is from the item's space to the paths', +Z along the path; the draw's own rows go around it.
 *          Before the start and past the end the path goes on straight. The table is on the unit of the morph deltas: a draw has one or
 *          the other.
 */
std::string trafficHelpersWGSL() {
    using namespace traffic;
    const std::string unit = number(MORPH_DELTA_TEXTURE_UNIT), width = number(TexelMirror::WIDTH);
    return
        "fn esTrafficTexel(texel : i32) -> vec4f {\n"
        "    return textureLoad(t" + unit + ", vec2i(texel % " + width + ", texel / " + width + "), 0);\n"
        "}\n"
        "fn esFrameRows(at : i32) -> mat4x4f {\n"
        "    return transpose(mat4x4f(esFrameTexel(at), esFrameTexel(at + 1), esFrameTexel(at + 2), vec4f(0.0, 0.0, 0.0, 1.0)));\n"
        "}\n"
        "fn esTrafficPlace(clock : vec2f) -> mat4x4f {\n"
        "    let item = esTrafficTexel(esInstanceRecord());\n"
        "    let path = i32(item.x);\n"
        "    let a = esTrafficTexel(path);\n"
        "    let b = esTrafficTexel(path + 1);\n"
        "    let c = esTrafficTexel(path + 2);\n"
        "    let went = b.x * ((clock.x - c.x) + (clock.y - c.y));\n"
        "    let queued = b.y - (item.y - b.z) * a.w - clamp(c.z - went, 0.0, c.z);\n"
        "    let along = max(min(b.w + went - item.z, queued), -a.w) * a.z;\n"
        "    let piece = clamp(floor(along), 0.0, a.y - 1.0);\n"
        "    let first = i32(a.x) + i32(piece) * " + number(SAMPLE_TEXELS) + ";\n"
        "    let at = mix(esTrafficTexel(first).xyz, esTrafficTexel(first + " + number(SAMPLE_TEXELS) + ").xyz, along - piece);\n"
        "    let q = normalize(mix(esTrafficTexel(first + 1), esTrafficTexel(first + " + number(SAMPLE_TEXELS + 1) + "), clamp(along - piece, 0.0, 1.0)));\n"
        "    let d = q.xyz + q.xyz;\n"
        "    let xx = q.xyz * d;\n"
        "    let xy = q.xxy * d.yzz;\n"
        "    let w = q.w * d;\n"
        "    return mat4x4f(vec4f(1.0 - xx.y - xx.z, xy.x + w.z, xy.y - w.y, 0.0), vec4f(xy.x - w.z, 1.0 - xx.x - xx.z, xy.z + w.x, 0.0),\n"
        "                   vec4f(xy.y + w.y, xy.z - w.x, 1.0 - xx.x - xx.y, 0.0), vec4f(at, 1.0));\n"
        "}\n"
        // Worked out once a vertex: the matrix of its normals is taken from it too.
        "var<private> g_trafficModel : mat4x4f;\n"
        "var<private> g_trafficKnown : bool = false;\n"
        "fn esTrafficModel(head : i32) -> mat4x4f {\n"
        "    if (!g_trafficKnown) {\n"
        "        g_trafficModel = esFrameRows(head + " + number(TRAFFIC_TEXEL_PARENT) + ") * esTrafficPlace(esFrameTexel(head + "
            + number(TRAFFIC_TEXEL_CLOCK) + ").xy) * esFrameRows(head + " + number(TRAFFIC_TEXEL_LOCAL) + ");\n"
        "        g_trafficKnown = true;\n"
        "    }\n"
        "    return g_trafficModel;\n"
        "}\n"
        "fn esTrafficTint(head : i32) -> vec4f {\n"
        "    let colour = vec3u(u32(esTrafficTexel(esInstanceRecord()).w)) >> vec3u(0u, 8u, 16u);\n"
        "    return esFrameTexel(head + " + number(TRAFFIC_TEXEL_COLOR) + ") * vec4f(vec3f(colour & vec3u(255u)) / 255.0, 1.0);\n"
        "}\n";
}

std::string trafficHelpersGLSL() {
    using namespace traffic;
    const std::string width = number(TexelMirror::WIDTH);
    return
        "highp vec4 esTrafficTexel(int texel) {\n"
        "    return texelFetch(u_morphDeltas, ivec2(texel % " + width + ", texel / " + width + "), 0);\n"
        "}\n"
        "highp mat4 esFrameRows(int at) {\n"
        "    return transpose(mat4(esFrameTexel(at), esFrameTexel(at + 1), esFrameTexel(at + 2), vec4(0.0, 0.0, 0.0, 1.0)));\n"
        "}\n"
        "highp mat4 esTrafficPlace(highp vec2 clock) {\n"
        "    highp vec4 item = esTrafficTexel(esInstanceRecord());\n"
        "    int path = int(item.x);\n"
        "    highp vec4 a = esTrafficTexel(path);\n"
        "    highp vec4 b = esTrafficTexel(path + 1);\n"
        "    highp vec4 c = esTrafficTexel(path + 2);\n"
        "    highp float went = b.x * ((clock.x - c.x) + (clock.y - c.y));\n"
        "    highp float queued = b.y - (item.y - b.z) * a.w - clamp(c.z - went, 0.0, c.z);\n"
        "    highp float along = max(min(b.w + went - item.z, queued), -a.w) * a.z;\n"
        "    highp float piece = clamp(floor(along), 0.0, a.y - 1.0);\n"
        "    int first = int(a.x) + int(piece) * " + number(SAMPLE_TEXELS) + ";\n"
        "    highp vec3 at = mix(esTrafficTexel(first).xyz, esTrafficTexel(first + " + number(SAMPLE_TEXELS) + ").xyz, along - piece);\n"
        "    highp vec4 q = normalize(mix(esTrafficTexel(first + 1), esTrafficTexel(first + " + number(SAMPLE_TEXELS + 1) + "), clamp(along - piece, 0.0, 1.0)));\n"
        "    highp vec3 d = q.xyz + q.xyz;\n"
        "    highp vec3 xx = q.xyz * d;\n"
        "    highp vec3 xy = q.xxy * d.yzz;\n"
        "    highp vec3 w = q.w * d;\n"
        "    return mat4(vec4(1.0 - xx.y - xx.z, xy.x + w.z, xy.y - w.y, 0.0), vec4(xy.x - w.z, 1.0 - xx.x - xx.z, xy.z + w.x, 0.0),\n"
        "                vec4(xy.y + w.y, xy.z - w.x, 1.0 - xx.x - xx.y, 0.0), vec4(at, 1.0));\n"
        "}\n"
        // @see trafficHelpersWGSL
        "highp mat4 es_trafficModel;\n"
        "bool es_trafficKnown = false;\n"
        "highp mat4 esTrafficModel(int head) {\n"
        "    if (!es_trafficKnown) {\n"
        "        es_trafficModel = esFrameRows(head + " + number(TRAFFIC_TEXEL_PARENT) + ") * esTrafficPlace(esFrameTexel(head + "
            + number(TRAFFIC_TEXEL_CLOCK) + ").xy) * esFrameRows(head + " + number(TRAFFIC_TEXEL_LOCAL) + ");\n"
        "        es_trafficKnown = true;\n"
        "    }\n"
        "    return es_trafficModel;\n"
        "}\n"
        "highp vec4 esTrafficTint(int head) {\n"
        "    uvec3 colour = uvec3(uint(esTrafficTexel(esInstanceRecord()).w)) >> uvec3(0u, 8u, 16u);\n"
        "    return esFrameTexel(head + " + number(TRAFFIC_TEXEL_COLOR) + ") * vec4(vec3(colour & uvec3(255u)) / 255.0, 1.0);\n"
        "}\n";
}

}  // namespace

/** @brief The same record, for a WGSL vertex stage. @see instanceRecordGLSLDecls */
std::string instanceRecordWGSL() {
    const std::string texels = std::to_string(MESH_INSTANCE_TEXELS);
    const std::string width = std::to_string(MESH_INSTANCE_TEXTURE_WIDTH);
    const std::string unit = std::to_string(MESH_INSTANCE_TEXTURE_UNIT);
    return
        "struct InstanceConstants { base : vec4u };\n"
        "@group(0) @binding(" + std::to_string(INSTANCE_CONSTANTS_BINDING)
            + ") var<uniform> inst : InstanceConstants;\n"
        // What a draw reads by index besides its records: a mesh's morph deltas, or the table of things on their way. Declared in the
        // vertex stage, which is what tells the backend that the unit has to be visible to it - group-1 textures are fragment-only
        // otherwise.
        "@group(1) @binding(" + number(MORPH_DELTA_TEXTURE_UNIT) + ") var t" + number(MORPH_DELTA_TEXTURE_UNIT) + " : texture_2d<f32>;\n"
        // vs_main's instance_index, put where the helpers can reach it — WGSL has
        // no global for it the way GLSL has gl_InstanceID.
        "var<private> g_instanceId : i32 = 0;\n"
        "fn esFrameTexel(texel : i32) -> vec4f {\n"
        "    return textureLoad(t" + unit + ", vec2i(texel % " + width + ", texel / " + width + "), 0);\n"
        "}\n"
        // WebGPU draws one draw a call, so its entry is the block's own.
        "fn esDrawEntry() -> vec4f { return esFrameTexel(i32(inst.base.x)); }\n"
        // Which record is this instance's, or which item of the table: every reader asks here.
        "fn esInstanceRecord() -> i32 { return i32(esDrawEntry().x) + g_instanceId; }\n"
        "fn esInstanceTexel(texel : i32) -> vec4f {\n"
        "    return esFrameTexel(esInstanceRecord() * " + texels + " + texel);\n"
        "}\n"
        + trafficHelpersWGSL() +
        "fn esInstanceModel() -> mat4x4f {\n"
        "    let head = i32(esDrawEntry().w);\n"
        "    if (head != 0) { return esTrafficModel(head); }\n"
        "    let r0 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL) + ");\n"
        "    let r1 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL + 1) + ");\n"
        "    let r2 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL + 2) + ");\n"
        "    return mat4x4f(vec4f(r0.x, r1.x, r2.x, 0.0), vec4f(r0.y, r1.y, r2.y, 0.0),\n"
        "                   vec4f(r0.z, r1.z, r2.z, 0.0), vec4f(r0.w, r1.w, r2.w, 1.0));\n"
        "}\n"
        "fn esInstanceNormalMatrix() -> mat3x3f {\n"
        "    let head = i32(esDrawEntry().w);\n"
        "    if (head != 0) {\n"
        "        let m = esTrafficModel(head);\n"
        "        let x = cross(m[1].xyz, m[2].xyz);\n"
        "        return (1.0 / dot(m[0].xyz, x)) * mat3x3f(x, cross(m[2].xyz, m[0].xyz), cross(m[0].xyz, m[1].xyz));\n"
        "    }\n"
        "    return mat3x3f(esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL) + ").xyz,\n"
        "                   esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL + 1) + ").xyz,\n"
        "                   esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL + 2) + ").xyz);\n"
        "}\n"
        "fn esInstanceTint() -> vec4f {\n"
        "    let head = i32(esDrawEntry().w);\n"
        "    if (head != 0) { return esTrafficTint(head); }\n"
        "    return esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_TINT) + ");\n"
        "}\n"
        // Nothing that moves has a bake.
        "fn esInstanceLightmapRect() -> vec4f {\n"
        "    if (esDrawEntry().w != 0.0) { return vec4f(0.0); }\n"
        "    return esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_LIGHTMAP) + ");\n"
        "}\n"
        "#ifdef ES_VELOCITY\n"
        // Where the last picture had `local`, in clip space, as it was drawn: the motion pass's record has the matrix in the four texels
        // after the model, and the shift that picture was drawn with in the tint's.
        "fn esInstanceBefore(local : vec4f) -> vec4f {\n"
        "    let head = i32(esDrawEntry().w);\n"
        "    if (head != 0) {\n"
        "        let L = esTrafficPlace(esFrameTexel(head + " + number(traffic::TRAFFIC_TEXEL_CLOCK) + ").zw) * esFrameRows(head + "
            + number(traffic::TRAFFIC_TEXEL_LOCAL) + ") * local;\n"
        "        let at = head + " + number(traffic::TRAFFIC_TEXEL_BEFORE) + ";\n"
        "        let was = vec4f(dot(esFrameTexel(at), L), dot(esFrameTexel(at + 1), L), dot(esFrameTexel(at + 2), L), dot(esFrameTexel(at + 3), L));\n"
        "        return vec4f(was.xy + esFrameTexel(head + " + number(traffic::TRAFFIC_TEXEL_SHIFT) + ").xy * was.w, was.zw);\n"
        "    }\n"
        "    let was = vec4f(dot(esInstanceTexel(4), local), dot(esInstanceTexel(5), local),\n"
        "                    dot(esInstanceTexel(6), local), dot(esInstanceTexel(7), local));\n"
        "    return vec4f(was.xy + esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_TINT) + ").xy * was.w, was.zw);\n"
        "}\n"
        "#endif\n";
}

/**
 * @brief The record's block, texture and prototypes; bodies follow the stage.
 *
 * @details Nothing names gl_InstanceID before the attributes (ANGLE D3D11 would shift input layouts), and
 * gl_DrawID is excluded under VULKAN, where the twin generator compiles this.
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
        "uniform highp sampler2D u_morphDeltas;\n"
        "highp vec4 esFrameTexel(int texel);\n"
        "highp vec4 esDrawEntry();\n"
        "highp int esInstanceRecord();\n"
        "highp vec4 esInstanceTexel(int texel);\n"
        "highp mat4 esInstanceModel();\n"
        "highp mat3 esInstanceNormalMatrix();\n"
        "highp vec4 esInstanceTint();\n"
        "highp vec4 esInstanceLightmapRect();\n"
        "#ifdef ES_VELOCITY\n"
        "highp vec4 esInstanceBefore(highp vec4 local);\n"
        "#endif\n";
}

std::string instanceRecordGLSLBodies() {
    const std::string texels = std::to_string(MESH_INSTANCE_TEXELS);
    const std::string width = std::to_string(MESH_INSTANCE_TEXTURE_WIDTH);
    return
        "highp vec4 esFrameTexel(int texel) {\n"
        "    return texelFetch(u_instanceData, ivec2(texel % " + width + ", texel / " + width + "), 0);\n"
        "}\n"
        "highp vec4 esDrawEntry() { return esFrameTexel(int(u_instanceBase.x) + ES_DRAW_ID); }\n"
        "highp int esInstanceRecord() { return ES_DRAW_RECORD + ES_RECORD_ID; }\n"
        "highp vec4 esInstanceTexel(int texel) {\n"
        "    return esFrameTexel(esInstanceRecord() * " + texels + " + texel);\n"
        "}\n"
        + trafficHelpersGLSL() +
        "highp mat4 esInstanceModel() {\n"
        "    int head = int(esDrawEntry().w);\n"
        "    if (head != 0) return esTrafficModel(head);\n"
        "    highp vec4 r0 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL) + ");\n"
        "    highp vec4 r1 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL + 1) + ");\n"
        "    highp vec4 r2 = esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_MODEL + 2) + ");\n"
        "    return mat4(vec4(r0.x, r1.x, r2.x, 0.0), vec4(r0.y, r1.y, r2.y, 0.0),\n"
        "                vec4(r0.z, r1.z, r2.z, 0.0), vec4(r0.w, r1.w, r2.w, 1.0));\n"
        "}\n"
        "highp mat3 esInstanceNormalMatrix() {\n"
        "    int head = int(esDrawEntry().w);\n"
        "    if (head != 0) {\n"
        "        highp mat4 m = esTrafficModel(head);\n"
        "        highp vec3 x = cross(m[1].xyz, m[2].xyz);\n"
        "        return (1.0 / dot(m[0].xyz, x)) * mat3(x, cross(m[2].xyz, m[0].xyz), cross(m[0].xyz, m[1].xyz));\n"
        "    }\n"
        "    return mat3(esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL) + ").xyz,\n"
        "                esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL + 1) + ").xyz,\n"
        "                esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_NORMAL + 2) + ").xyz);\n"
        "}\n"
        "highp vec4 esInstanceTint() {\n"
        "    int head = int(esDrawEntry().w);\n"
        "    if (head != 0) return esTrafficTint(head);\n"
        "    return esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_TINT) + ");\n"
        "}\n"
        "highp vec4 esInstanceLightmapRect() {\n"
        "    if (esDrawEntry().w != 0.0) return vec4(0.0);\n"
        "    return esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_LIGHTMAP) + ");\n"
        "}\n"
        // @see instanceRecordWGSL
        "#ifdef ES_VELOCITY\n"
        "highp vec4 esInstanceBefore(highp vec4 local) {\n"
        "    int head = int(esDrawEntry().w);\n"
        "    if (head != 0) {\n"
        "        highp vec4 L = esTrafficPlace(esFrameTexel(head + " + number(traffic::TRAFFIC_TEXEL_CLOCK) + ").zw) * esFrameRows(head + "
            + number(traffic::TRAFFIC_TEXEL_LOCAL) + ") * local;\n"
        "        int at = head + " + number(traffic::TRAFFIC_TEXEL_BEFORE) + ";\n"
        "        highp vec4 was = vec4(dot(esFrameTexel(at), L), dot(esFrameTexel(at + 1), L), dot(esFrameTexel(at + 2), L), dot(esFrameTexel(at + 3), L));\n"
        "        return vec4(was.xy + esFrameTexel(head + " + number(traffic::TRAFFIC_TEXEL_SHIFT) + ").xy * was.w, was.zw);\n"
        "    }\n"
        "    highp vec4 was = vec4(dot(esInstanceTexel(4), local), dot(esInstanceTexel(5), local),\n"
        "                          dot(esInstanceTexel(6), local), dot(esInstanceTexel(7), local));\n"
        "    return vec4(was.xy + esInstanceTexel(" + std::to_string(MESH_INSTANCE_TEXEL_TINT) + ").xy * was.w, was.zw);\n"
        "}\n"
        "#endif\n";
}

/**
 * @brief `esApplyMorph(local, localNormal)`: blends a resident mesh toward its morph targets.
 *
 * @details Shared by every deforming stage. Weights come from the record texture and the deltas from the draw's own, both declared
 * with the records; apply before the pose, as targets are authored against the rest mesh.
 */
std::string morphHelpersGLSL() {
    return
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

/** @brief The same, for a WGSL vertex stage: `esApplyMorph(&local, &localNormal, v.vertexIndex)`. */
std::string morphHelpersWGSL() {
    return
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


// Swap a placeholder that a canonical stage's literal text carries for the material's hook (or
// nothing, which is what keeps a stage without one byte-for-byte what it was).
void fillHook(std::string& src, const std::string& token, const std::string& text) {
    for (usize at = src.find(token); at != std::string::npos; at = src.find(token, at + text.size())) {
        src.replace(at, token.size(), text);
    }
}

// The canonical 2D varying interface, injected into both stages so WGSL twins write `fs_main(v : VSOut)`.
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
std::string canonicalVertexStageWGSL(bool lit, const std::string& hook, const std::string& outline) {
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
        "#if defined(MESH_LIGHTMAP) || defined(MESH_UV1)\n"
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
        "    out.v_color = @@WGSL_MESH_COLOR@@ * esInstanceTint();\n"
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
    // A hook's per-vertex channels: `es_vertexColor` (passed to the fragment) and `es_vertexUv1` (zero if absent).
    // The outline offsets along the screen-space normal for constant width.
    fillHook(src, "@@WGSL_OUTLINE@@", outline.empty() ? std::string() :
        "#if defined(ES_OUTLINE_PASS) && defined(MESH_NORMALS)\n"
        "    let esOut = frame.projection * vec4f(normalize(out.v_worldNormal), 0.0);\n"
        "    var esWay = (esOut.xy * out.pos.w - out.pos.xy * esOut.w) * tc.u_viewport.xy;\n"
        "    if (dot(esWay, esWay) > 0.0) { esWay = normalize(esWay); }\n"
        "    out.pos = vec4f(out.pos.xy + esWay * (mc." + outline + " * tc.u_viewport.y / 1080.0) * 2.0 * tc.u_viewport.zw * out.pos.w, out.pos.zw);\n"
        "#endif\n");
    fillHook(src, "@@WGSL_MESH_COLOR@@", hook.empty() ? std::string("v.a_color") : std::string("es_vertexColor"));
    fillHook(src, "@@WGSL_HOOK@@", hook.empty() ? std::string() :
        "#ifdef MESH\nvar<private> es_vertexColor : vec4f;\nvar<private> es_vertexUv1 : vec2f;\nvar<private> es_vertexToWorld : mat4x4f;\n@@ES_WORLD_VERTEX_DECL@@" + hook + "\n#endif\n");
    fillHook(src, "@@WGSL_CALL@@", hook.empty() ? std::string() :
        "    es_vertexColor = v.a_color;\n#if defined(MESH_LIGHTMAP) || defined(MESH_UV1)\n    es_vertexUv1 = v.a_texCoord1;\n#else\n    es_vertexUv1 = vec2f(0.0);\n#endif\n"
        // What takes this vertex from the mesh's own space into the world: its blend of bones on a skinned mesh, else the placement.
        "#ifdef SKINNED\n    es_vertexToWorld = v.a_weights.x * skin.bones[v.a_joints.x] + v.a_weights.y * skin.bones[v.a_joints.y]\n"
        "        + v.a_weights.z * skin.bones[v.a_joints.z] + v.a_weights.w * skin.bones[v.a_joints.w];\n#else\n"
        "    es_vertexToWorld = esInstanceModel();\n#endif\n"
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
std::string canonicalVertexStage(bool lit, const std::string& hook, const std::string& outline) {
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
        "#if defined(MESH_LIGHTMAP) || defined(MESH_UV1)\n"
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
        "    v_color = @@GLSL_MESH_COLOR@@ * esInstanceTint();\n"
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
        "#ifdef MESH\nhighp vec4 es_vertexColor;\nhighp vec2 es_vertexUv1;\nhighp mat4 es_vertexToWorld;\n@@ES_WORLD_VERTEX_DECL@@" + hook + "\n#endif\n");
    fillHook(src, "@@GLSL_CALL@@", hook.empty() ? std::string() :
        "    es_vertexColor = a_color;\n#if defined(MESH_LIGHTMAP) || defined(MESH_UV1)\n    es_vertexUv1 = a_texCoord1;\n#else\n    es_vertexUv1 = vec2(0.0);\n#endif\n"
        "#ifdef SKINNED\n    es_vertexToWorld = a_weights.x * u_bones[a_joints.x] + a_weights.y * u_bones[a_joints.y]\n"
        "        + a_weights.z * u_bones[a_joints.z] + a_weights.w * u_bones[a_joints.w];\n#else\n"
        "    es_vertexToWorld = esInstanceModel();\n#endif\n"
        "    esMaterialVertex(local, localNormal, a_texCoord);\n");
    return src;
}

}  // namespace esengine::resource
