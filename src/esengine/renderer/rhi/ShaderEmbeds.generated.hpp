#pragma once

namespace esengine::ShaderEmbeds {

inline constexpr const char* BATCH = R"esshader(#pragma shader "Batch"
#pragma version 300 es



#pragma feature LIT






#pragma feature ALPHA_CLIP


#pragma feature IMPOSTOR_CUTOUT


#pragma feature PREMULTIPLIED_COLOR


#pragma feature PREMULTIPLY_OUTPUT





#pragma feature INSTANCED
#pragma feature ES_LOG_SCENE_DEPTH

#pragma vertex
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec4 a_color;
layout(location = 2) in vec2 a_texCoord;
layout(location = 3) in float a_texIndex;
layout(location = 4) in float a_sdfBias;
#ifdef INSTANCED

layout(location = 5) in vec4 a_xform;
layout(location = 6) in vec2 a_offset;
layout(location = 7) in vec4 a_tint;
#endif

out vec4 v_color;
out vec2 v_texCoord;
flat out int v_texIndex;
#ifdef LIT
out highp vec2 v_worldPos;
flat out highp float v_lightLayer;
#else
out float v_sdfBias;
#endif


vec4 batchTint(vec4 c) {
#ifdef ES_LINEAR
    return vec4(srgbToLinear(c.rgb), c.a);
#else
    return c;
#endif
}

void main() {
#ifdef INSTANCED
    vec3 position = vec3(a_xform.xy * a_position.x + a_xform.zw * a_position.y + a_offset, a_position.z);
    v_color = batchTint(a_color) * batchTint(a_tint);
#else
    vec3 position = a_position;
    v_color = batchTint(a_color);
#endif
    gl_Position = u_projection * vec4(position, 1.0);
    gl_Position = sceneDepthRasterClip(gl_Position);
    v_texCoord = a_texCoord;
    v_texIndex = int(a_texIndex);
#ifdef LIT
    v_worldPos = position.xy;
    v_lightLayer = a_sdfBias;
#else
    v_sdfBias = a_sdfBias;
#endif
}
#pragma end

#pragma fragment


precision highp float;

in vec4 v_color;
in vec2 v_texCoord;
flat in int v_texIndex;
#ifdef LIT
in highp vec2 v_worldPos;
flat in highp float v_lightLayer;
#else
in float v_sdfBias;
#endif




uniform sampler2D u_textures[8];



layout(std140) uniform ClipConstants {
    highp vec4 u_clipRect;
    highp vec4 u_clipEdge;
};

float softClip() {
    if (u_clipEdge.x + u_clipEdge.y + u_clipEdge.z + u_clipEdge.w <= 0.0) return 1.0;
    highp vec2 p = gl_FragCoord.xy;
    highp vec4 inside = vec4(p - u_clipRect.xy, u_clipRect.zw - p);
    highp vec4 fade = clamp(inside / max(u_clipEdge, vec4(1e-4)), 0.0, 1.0);
    fade = mix(vec4(1.0), fade, step(vec4(1e-4), u_clipEdge));
    return fade.x * fade.y * fade.z * fade.w;
}

out vec4 fragColor;

void main() {


    if ((v_texIndex & 256) != 0 && ((int(gl_FragCoord.x) + int(gl_FragCoord.y)) & 1) != ((v_texIndex >> 9) & 1)) discard;
    int slot = v_texIndex & 7;
    vec4 texColor;
    if (slot == 0) texColor = texture(u_textures[0], v_texCoord);
    else if (slot == 1) texColor = texture(u_textures[1], v_texCoord);
    else if (slot == 2) texColor = texture(u_textures[2], v_texCoord);
    else if (slot == 3) texColor = texture(u_textures[3], v_texCoord);
    else if (slot == 4) texColor = texture(u_textures[4], v_texCoord);
    else if (slot == 5) texColor = texture(u_textures[5], v_texCoord);
    else if (slot == 6) texColor = texture(u_textures[6], v_texCoord);
    else texColor = texture(u_textures[7], v_texCoord);
    vec4 tint = v_color;
#ifdef PREMULTIPLIED_COLOR
    tint.rgb *= tint.a;
#endif
#ifdef LIT
    vec4 base = texColor * tint;
    fragColor = vec4(applyLighting2DLayer(base.rgb, vec3(0.0, 0.0, 1.0), v_worldPos, v_lightLayer), base.a);
#else
    int mode = (v_texIndex >> 3) & 31;
    vec2 duvx = dFdx(v_texCoord);
    vec2 duvy = dFdy(v_texCoord);
    float distWidth = fwidth(texColor.a);
    if (mode == 1) {
        ivec2 page;
        if (slot == 0) page = textureSize(u_textures[0], 0);
        else if (slot == 1) page = textureSize(u_textures[1], 0);
        else if (slot == 2) page = textureSize(u_textures[2], 0);
        else if (slot == 3) page = textureSize(u_textures[3], 0);
        else if (slot == 4) page = textureSize(u_textures[4], 0);
        else if (slot == 5) page = textureSize(u_textures[5], 0);
        else if (slot == 6) page = textureSize(u_textures[6], 0);
        else page = textureSize(u_textures[7], 0);
        vec2 acrossX = duvx * vec2(page);
        vec2 acrossY = duvy * vec2(page);
        float texelsPerPixel = sqrt(0.5 * (dot(acrossX, acrossX) + dot(acrossY, acrossY)));
        float dist = texColor.a;
        float pixelsPerUnit = min(1.0 / max(distWidth, 1e-6), texColor.r * 255.0 / max(texelsPerPixel, 1e-6));


        float bias = v_sdfBias > 0.0 ? min(v_sdfBias, max(0.5 - 0.5 / max(pixelsPerUnit, 1e-6), 0.0)) : v_sdfBias;
        float screenPxDist = (dist - 0.5 + bias) * pixelsPerUnit;
        float coverage = v_sdfBias < -1.0 ? dist : clamp(screenPxDist + 0.5, 0.0, 1.0);
        fragColor = vec4(tint.rgb, tint.a * coverage);
    } else if (mode == 2) {
        fragColor = vec4(tint.rgb, tint.a * texColor.a);
    } else if (mode == 3) {
        fragColor = vec4(tint.rgb, tint.a * texColor.r * texColor.a);
    } else {
  #ifdef ALPHA_CLIP
        if (texColor.a < 0.5) discard;
  #endif
  #ifdef IMPOSTOR_CUTOUT
        fragColor = vec4(texColor.rgb / max(texColor.a, 0.5), 1.0) * tint;
  #else
        fragColor = texColor * tint;
  #endif
    }
#endif
#ifdef PREMULTIPLIED_COLOR
    fragColor *= softClip();
#else
    fragColor.a *= softClip();
#endif
#ifdef ES_LINEAR
  #ifdef DISPLAY_OUTPUT
    #ifdef PREMULTIPLIED_COLOR
    fragColor.rgb = linearToSrgb(fragColor.rgb / max(fragColor.a, 1e-5)) * fragColor.a;
    #else
    fragColor.rgb = linearToSrgb(fragColor.rgb);
    #endif
  #endif
#endif
#ifdef PREMULTIPLY_OUTPUT
    fragColor.rgb *= fragColor.a;
#endif
#ifdef ES_LOG_SCENE_DEPTH
    gl_FragDepth = u_perspectiveClipPlanes.z > 0.5
        ? sceneFragmentLogDepth(1.0 / gl_FragCoord.w, u_perspectiveClipPlanes.xy, false)
        : gl_FragCoord.z;
#endif
}
#pragma end

#pragma vertex wgsl
struct VSIn {
    @location(0) a_position : vec3f,
    @location(1) a_color : vec4f,
    @location(2) a_texCoord : vec2f,
    @location(3) a_texIndex : f32,
    @location(4) a_sdfBias : f32,
#ifdef INSTANCED
    @location(5) a_xform : vec4f,
    @location(6) a_offset : vec2f,
    @location(7) a_tint : vec4f,
#endif
};
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_color : vec4f,
    @location(1) v_texCoord : vec2f,
    @location(2) v_texIndex : f32,
#ifdef LIT
    @location(3) v_worldPos : vec2f,
    @location(5) @interpolate(flat) v_lightLayer : f32,
#else
    @location(4) v_sdfBias : f32,
#endif
};


fn batchTint(c : vec4f) -> vec4f {
#ifdef ES_LINEAR
    return vec4f(srgbToLinear(c.rgb), c.a);
#else
    return c;
#endif
}

@vertex fn vs_main(v : VSIn) -> VSOut {
    var out : VSOut;
#ifdef INSTANCED
    let position = vec3f(v.a_xform.xy * v.a_position.x + v.a_xform.zw * v.a_position.y + v.a_offset, v.a_position.z);
    out.v_color = batchTint(v.a_color) * batchTint(v.a_tint);
#else
    let position = v.a_position;
    out.v_color = batchTint(v.a_color);
#endif
    out.pos = frame.projection * vec4f(position, 1.0);
    out.pos = sceneDepthRasterClip(out.pos);
    out.v_texCoord = v.a_texCoord;
    out.v_texIndex = v.a_texIndex;
#ifdef LIT
    out.v_worldPos = position.xy;
    out.v_lightLayer = v.a_sdfBias;
#else
    out.v_sdfBias = v.a_sdfBias;
#endif

    out.pos.y = -out.pos.y;
    return out;
}
#pragma end

#pragma fragment wgsl
@group(1) @binding(0) var t0 : texture_2d<f32>;
@group(1) @binding(1) var t1 : texture_2d<f32>;
@group(1) @binding(2) var t2 : texture_2d<f32>;
@group(1) @binding(3) var t3 : texture_2d<f32>;
@group(1) @binding(4) var t4 : texture_2d<f32>;
@group(1) @binding(5) var t5 : texture_2d<f32>;
@group(1) @binding(6) var t6 : texture_2d<f32>;
@group(1) @binding(7) var t7 : texture_2d<f32>;
@group(1) @binding(8) var s0 : sampler;
@group(1) @binding(9) var s1 : sampler;
@group(1) @binding(10) var s2 : sampler;
@group(1) @binding(11) var s3 : sampler;
@group(1) @binding(12) var s4 : sampler;
@group(1) @binding(13) var s5 : sampler;
@group(1) @binding(14) var s6 : sampler;
@group(1) @binding(15) var s7 : sampler;

struct ClipConstants { u_clipRect : vec4f, u_clipEdge : vec4f };
@group(0) @binding(6) var<uniform> es_clip : ClipConstants;

fn softClip(p : vec2f) -> f32 {
    let edge = es_clip.u_clipEdge;
    if (edge.x + edge.y + edge.z + edge.w <= 0.0) { return 1.0; }
    let inside = vec4f(p - es_clip.u_clipRect.xy, es_clip.u_clipRect.zw - p);
    let fade = mix(vec4f(1.0), clamp(inside / max(edge, vec4f(1e-4)), vec4f(0.0), vec4f(1.0)), step(vec4f(1e-4), edge));
    return fade.x * fade.y * fade.z * fade.w;
}

struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_color : vec4f,
    @location(1) v_texCoord : vec2f,
    @location(2) v_texIndex : f32,
#ifdef LIT
    @location(3) v_worldPos : vec2f,
    @location(5) @interpolate(flat) v_lightLayer : f32,
#else
    @location(4) v_sdfBias : f32,
#endif
};

#ifdef ES_LOG_SCENE_DEPTH
struct BatchFragmentOut {
    @location(0) color : vec4f,
    @builtin(frag_depth) depth : f32,
};
@fragment fn fs_main(v : VSOut) -> BatchFragmentOut {
#else
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
#endif
    let idx = i32(v.v_texIndex + 0.5);

    if ((idx & 256) != 0 && ((i32(v.pos.x) + i32(v.pos.y)) & 1) != ((idx >> 9u) & 1)) { discard; }
    let slot = idx & 7;
    let duvx = dpdx(v.v_texCoord);
    let duvy = dpdy(v.v_texCoord);
    var texColor : vec4f;
    if (slot == 0) { texColor = textureSampleGrad(t0, s0, v.v_texCoord, duvx, duvy); }
    else if (slot == 1) { texColor = textureSampleGrad(t1, s1, v.v_texCoord, duvx, duvy); }
    else if (slot == 2) { texColor = textureSampleGrad(t2, s2, v.v_texCoord, duvx, duvy); }
    else if (slot == 3) { texColor = textureSampleGrad(t3, s3, v.v_texCoord, duvx, duvy); }
    else if (slot == 4) { texColor = textureSampleGrad(t4, s4, v.v_texCoord, duvx, duvy); }
    else if (slot == 5) { texColor = textureSampleGrad(t5, s5, v.v_texCoord, duvx, duvy); }
    else if (slot == 6) { texColor = textureSampleGrad(t6, s6, v.v_texCoord, duvx, duvy); }
    else { texColor = textureSampleGrad(t7, s7, v.v_texCoord, duvx, duvy); }
    var tint = v.v_color;
#ifdef PREMULTIPLIED_COLOR
    tint = vec4f(tint.rgb * tint.a, tint.a);
#endif
#ifdef LIT
    let base = texColor * tint;
    var shown = vec4f(applyLighting2DLayer(base.rgb, vec3f(0.0, 0.0, 1.0), v.v_worldPos, v.v_lightLayer), base.a);
#else
    let mode = (idx >> 3u) & 31;
    let distWidth = fwidth(texColor.a);
    var shown : vec4f;
    if (mode == 1) {
        var page : vec2u;
        if (slot == 0) { page = textureDimensions(t0); }
        else if (slot == 1) { page = textureDimensions(t1); }
        else if (slot == 2) { page = textureDimensions(t2); }
        else if (slot == 3) { page = textureDimensions(t3); }
        else if (slot == 4) { page = textureDimensions(t4); }
        else if (slot == 5) { page = textureDimensions(t5); }
        else if (slot == 6) { page = textureDimensions(t6); }
        else { page = textureDimensions(t7); }
        let acrossX = duvx * vec2f(page);
        let acrossY = duvy * vec2f(page);
        let texelsPerPixel = sqrt(0.5 * (dot(acrossX, acrossX) + dot(acrossY, acrossY)));
        let dist = texColor.a;
        let pixelsPerUnit = min(1.0 / max(distWidth, 1e-6), texColor.r * 255.0 / max(texelsPerPixel, 1e-6));

        let bias = select(v.v_sdfBias, min(v.v_sdfBias, max(0.5 - 0.5 / max(pixelsPerUnit, 1e-6), 0.0)), v.v_sdfBias > 0.0);
        let screenPxDist = (dist - 0.5 + bias) * pixelsPerUnit;
        let coverage = select(clamp(screenPxDist + 0.5, 0.0, 1.0), dist, v.v_sdfBias < -1.0);
        shown = vec4f(tint.rgb, tint.a * coverage);
    } else if (mode == 2) {
        shown = vec4f(tint.rgb, tint.a * texColor.a);
    } else if (mode == 3) {
        shown = vec4f(tint.rgb, tint.a * texColor.r * texColor.a);
    } else {
  #ifdef ALPHA_CLIP
        if (texColor.a < 0.5) { discard; }
  #endif
  #ifdef IMPOSTOR_CUTOUT
        shown = vec4f(texColor.rgb / max(texColor.a, 0.5), 1.0) * tint;
  #else
        shown = texColor * tint;
  #endif
    }
#endif

#ifdef PREMULTIPLIED_COLOR
    shown = shown * softClip(v.pos.xy);
#else
    shown = vec4f(shown.rgb, shown.a * softClip(v.pos.xy));
#endif
)esshader"
    R"esshader(#ifdef ES_LINEAR
  #ifdef DISPLAY_OUTPUT
    #ifdef PREMULTIPLIED_COLOR
    var result = vec4f(linearToSrgb(shown.rgb / max(shown.a, 1e-5)) * shown.a, shown.a);
    #else
    var result = vec4f(linearToSrgb(shown.rgb), shown.a);
    #endif
  #else
    var result = shown;
  #endif
#else
    var result = shown;
#endif
#ifdef PREMULTIPLY_OUTPUT
    result = vec4f(result.rgb * result.a, result.a);
#endif
#ifdef ES_LOG_SCENE_DEPTH
    var depth = v.pos.z;
    if (frame.perspectiveClipPlanes.z > 0.5) {
        depth = sceneFragmentLogDepth(1.0 / v.pos.w, frame.perspectiveClipPlanes.xy, false);
    }
    return BatchFragmentOut(result, depth);
#else
    return result;
#endif
}
#pragma end
)esshader";

inline constexpr const char* BLIT = R"esshader(#pragma shader "Blit"
#pragma version 300 es
#pragma domain PostProcess


#pragma param u_displayLut texture default(white)
#pragma param u_displayLutAmount float default(0)


#pragma param u_layerExposure float default(0) ui(hidden)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
#if defined(ES_OUTPUT_SKY) || defined(ES_FULL_RES_METERED)

uniform sampler2D u_sceneTexture;
#endif
#if defined(ES_COPY_DEPTH) || defined(ES_SELECTION_SCENE_DEPTH) || defined(ES_OCCLUSION_DEPTH) || defined(ES_FULL_RES_DEPTH)
uniform highp sampler2D u_sceneDepth;
#endif
#ifdef ES_SELECTION_OUTLINE


uniform highp sampler2D u_selectionMask;
#endif
out vec4 fragColor;

#ifdef ES_UPSCALE_PIXEL


vec4 upscale(sampler2D source, vec2 uv) {
    vec2 size = vec2(textureSize(source, 0));
    vec2 pos = uv * size;
    vec2 box = clamp(vec2(abs(dFdx(pos.x)), abs(dFdy(pos.y))), vec2(1e-5), vec2(1.0));
    vec2 start = pos - 0.5 * box;
    vec2 into = clamp((fract(start) - (1.0 - box)) / box, 0.0, 1.0);
    return textureLod(source, (floor(start) + 0.5 + into) / size, 0.0);
}
#elif defined(ES_UPSCALE)



vec4 upscale(sampler2D source, vec2 uv) {
    vec2 size = vec2(textureSize(source, 0));
    vec2 pos = uv * size;
    vec2 centre = floor(pos - 0.5) + 0.5;
    vec2 f = pos - centre;
    vec2 f2 = f * f;
    vec2 f3 = f2 * f;
    vec2 w0 = f2 - 0.5 * (f3 + f);
    vec2 w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
    vec2 w3 = 0.5 * (f3 - f2);
    vec2 w2 = 1.0 - w0 - w1 - w3;
    vec2 w12 = w1 + w2;
    vec2 t0 = (centre - 1.0) / size;
    vec2 t3 = (centre + 2.0) / size;
    vec2 t12 = (centre + w2 / w12) / size;
    vec4 sum = texture(source, vec2(t12.x, t0.y)) * (w12.x * w0.y)
             + texture(source, vec2(t0.x, t12.y)) * (w0.x * w12.y)
             + texture(source, t12) * (w12.x * w12.y)
             + texture(source, vec2(t3.x, t12.y)) * (w3.x * w12.y)
             + texture(source, vec2(t12.x, t3.y)) * (w12.x * w3.y);
    sum /= (w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y);
    ivec2 base = ivec2(centre - 0.5);
    ivec2 hi = ivec2(size) - 1;
    vec4 a = texelFetch(source, clamp(base, ivec2(0), hi), 0);
    vec4 b = texelFetch(source, clamp(base + ivec2(1, 0), ivec2(0), hi), 0);
    vec4 d = texelFetch(source, clamp(base + ivec2(0, 1), ivec2(0), hi), 0);
    vec4 e = texelFetch(source, clamp(base + ivec2(1, 1), ivec2(0), hi), 0);
    return clamp(sum, min(min(a, b), min(d, e)), max(max(a, b), max(d, e)));
}
#endif

#ifdef ES_DISPLAY_LUT
vec3 displayLookup(vec3 c) {
    const float size = 32.0;
    float b = clamp(c.b, 0.0, 1.0) * (size - 1.0);
    float slice0 = floor(b);
    float slice1 = min(slice0 + 1.0, size - 1.0);
    float u = (clamp(c.r, 0.0, 1.0) * (size - 1.0) + 0.5) / (size * size);
    float v = (clamp(c.g, 0.0, 1.0) * (size - 1.0) + 0.5) / size;
    vec3 a = texture(u_displayLut, vec2(u + slice0 / size, v)).rgb;
    vec3 d = texture(u_displayLut, vec2(u + slice1 / size, v)).rgb;
    return mix(a, d, b - slice0);
}
#endif

vec3 mapOutput(vec3 colour) {
#if !defined(ES_LINEAR) && (defined(ES_TONEMAP) || defined(ES_TONEMAP_NEUTRAL))
    colour = srgbToLinear(colour);
#endif
    colour *= exp2(u_time.z);
#ifdef ES_TONEMAP
    return acesFilmic(colour);
#elif defined(ES_TONEMAP_NEUTRAL)
    return pbrNeutral(colour);
#else
    return colour;
#endif
}

void main() {
#ifdef ES_FULL_RES_DEPTH



    ivec2 depthSize = textureSize(u_sceneDepth, 0);
    float sceneRaw = texelFetch(u_sceneDepth, clamp(ivec2(v_texCoord * vec2(depthSize)), ivec2(0), depthSize - ivec2(1)), 0).r;
    fragColor = vec4(0.0);
    if (sceneRaw >= 1.0) {
        gl_FragDepth = 1.0;
        return;
    }
    vec4 clip = u_projection * vec4(worldFromDepth(v_texCoord, sceneRaw), 1.0);
    float nearZ = sceneClipNearZ();
    gl_FragDepth = clamp((clip.z / clip.w - nearZ) / (1.0 - nearZ), 0.0, 1.0);
    return;
#endif
#ifdef ES_FULL_RES_OVER



    vec4 layer = texture(u_texture, v_texCoord);
    vec3 straight = layer.a > 0.0 ? layer.rgb / layer.a : vec3(0.0);


    float layerStops = u_layerExposure;
#ifdef ES_FULL_RES_METERED
    vec3 evBytes = round(texelFetch(u_sceneTexture, ivec2(0), 0).rgb * 255.0);
    layerStops += dot(evBytes, vec3(65536.0, 256.0, 1.0)) * (20.0 / 16777215.0) - 10.0;
#endif
    straight *= exp2(layerStops);
#ifndef ES_FULL_RES_SCENE_VALUES
    vec3 layerLight = mapOutput(straight);
#if defined(ES_LINEAR) || defined(ES_TONEMAP) || defined(ES_TONEMAP_NEUTRAL)
    straight = linearToSrgb(layerLight);
#else
    straight = layerLight;
#endif
#endif
    fragColor = vec4(straight * layer.a, layer.a);
    return;
#endif
#ifdef ES_SELECTION_OUTLINE




    ivec2 maskSize = textureSize(u_selectionMask, 0);
    ivec2 at = clamp(ivec2(v_texCoord * vec2(maskSize)), ivec2(0), maskSize - ivec2(1));
    vec4 here = texelFetch(u_selectionMask, at, 0);
    if (here.a > 0.5) discard;
    bool ring = false;
    bool seen = false;
    for (int y = -2; y <= 2; ++y) {
        for (int x = -2; x <= 2; ++x) {
            if (x * x + y * y > 5) continue;
            ivec2 q = clamp(at + ivec2(x, y), ivec2(0), maskSize - ivec2(1));
            vec4 m = texelFetch(u_selectionMask, q, 0);
            if (m.a < 0.5) continue;
            ring = true;
            vec3 selected = worldFromDepth(v_texCoord, m.z);
            float selectedDistance = distanceToEye(selected);
            if (here.g >= selectedDistance * 0.97) seen = true;
        }
    }
    if (!ring) discard;

    float strength = seen ? 1.0 : 0.4;
    fragColor = vec4(vec3(0.961, 0.533, 0.122) * strength, strength);
    return;
#endif
#ifdef ES_SELECTION_SCENE_DEPTH


    ivec2 sceneSize = textureSize(u_sceneDepth, 0);
    float sceneZ = texelFetch(u_sceneDepth, clamp(ivec2(v_texCoord * vec2(sceneSize)), ivec2(0), sceneSize - ivec2(1)), 0).r;
    vec3 scenePoint = worldFromDepth(v_texCoord, sceneZ);
    float sceneDistance = distanceToEye(scenePoint);
    fragColor = vec4(0.0, sceneZ >= 1.0 ? 1e30 : sceneDistance, 0.0, 0.0);
    return;
#endif
#ifdef ES_OCCLUSION_DEPTH



    ivec2 depthSize = textureSize(u_sceneDepth, 0);
    ivec2 cell = ivec2(gl_FragCoord.xy);





    ivec2 pad = ivec2(lessThan(depthSize, ivec2(64)));
    ivec2 lo = max(cell * depthSize / 64 - pad, ivec2(0));
    ivec2 hi = min(((cell + 1) * depthSize + 63) / 64 + pad, depthSize);
    float farthest = 0.0;
    for (int y = lo.y; y < hi.y; ++y) {
        for (int x = lo.x; x < hi.x; ++x) farthest = max(farthest, texelFetch(u_sceneDepth, ivec2(x, y), 0).r);
    }
    float v = min(ceil(clamp(farthest, 0.0, 1.0) * 16777215.0), 16777215.0);
    float r = floor(v / 65536.0);
    float g = floor((v - r * 65536.0) / 256.0);
    fragColor = vec4(r, g, v - r * 65536.0 - g * 256.0, 255.0) / 255.0;
    return;
#endif
#ifdef ES_COPY_DEPTH
    ivec2 depthSize = textureSize(u_sceneDepth, 0);
    float rawDepth = texelFetch(u_sceneDepth, clamp(ivec2(v_texCoord * vec2(depthSize)), ivec2(0), depthSize - ivec2(1)), 0).r;
    if (rawDepth >= 1.0) {

#ifdef ES_DEPTH_COLOUR_COVERAGE
        fragColor = vec4(65504.0, 1.0, 65504.0, 0.25);
#else
        fragColor = vec4(65504.0, 1.0, 65504.0, 0.5);
#endif
        return;
    }
    fragColor = packSceneDistance(distanceToEye(worldFromDepth(v_texCoord, rawDepth)));
    return;
#endif
#ifdef ES_UPSCALE
    vec4 c = upscale(u_texture, v_texCoord);
#else
    vec4 c = texture(u_texture, v_texCoord);
#endif


#ifdef ES_COPY_EXACT


    fragColor = c;
    return;
#endif
#ifdef ES_COPY

    fragColor = vec4(c.rgb, clamp(c.a, 0.0, 1.0) * 0.5);
    return;
#endif
#ifdef ES_RGBM


    if (c.a <= 0.001) { fragColor = vec4(0.0); return; }
    vec3 h = clamp(c.rgb, vec3(0.0), vec3(8.0));
    float m = clamp(max(max(h.r, h.g), max(h.b, 1e-6)) / 8.0, 1.0 / 255.0, 1.0);
    m = ceil(m * 255.0) / 255.0;
    fragColor = vec4(h / (m * 8.0), m);
    return;
#endif
    vec3 displayLight;
#ifdef ES_OUTPUT_SKY
#ifdef ES_UPSCALE
    vec4 surface = upscale(u_sceneTexture, v_texCoord);
#else
    vec4 surface = texture(u_sceneTexture, v_texCoord);
#endif

    if (c.a >= 0.995 && surface.a > 0.0 && surface.a < 0.995) {
        float skyCoverage = 1.0 - surface.a;
        vec3 sky = max(c.rgb - surface.rgb, vec3(0.0));
        displayLight = mapOutput(surface.rgb / surface.a) * surface.a + mapOutput(sky / skyCoverage) * skyCoverage;
    } else
#endif
    {
        displayLight = mapOutput(c.rgb);
    }
#if defined(ES_LINEAR) || defined(ES_TONEMAP) || defined(ES_TONEMAP_NEUTRAL)

    vec3 shown = linearToSrgb(displayLight);
#else
    vec3 shown = displayLight;
#endif
#ifdef ES_DISPLAY_LUT

    shown = mix(shown, displayLookup(shown), clamp(u_displayLutAmount, 0.0, 1.0));
#endif
    fragColor = vec4(shown, c.a);
}
#pragma end

#pragma fragment wgsl
#ifdef ES_UPSCALE_PIXEL

fn upscale(source : texture_2d<f32>, sourceSampler : sampler, uv : vec2f) -> vec4f {
    let size = vec2f(textureDimensions(source, 0));
    let pos = uv * size;
    let box = clamp(vec2f(abs(dpdx(pos.x)), abs(dpdy(pos.y))), vec2f(1e-5), vec2f(1.0));
    let start = pos - 0.5 * box;
    let into = clamp((fract(start) - (vec2f(1.0) - box)) / box, vec2f(0.0), vec2f(1.0));
    return textureSampleLevel(source, sourceSampler, (floor(start) + vec2f(0.5) + into) / size, 0.0);
}
#elif defined(ES_UPSCALE)
fn upscale(source : texture_2d<f32>, sourceSampler : sampler, uv : vec2f) -> vec4f {
    let size = vec2f(textureDimensions(source, 0));
    let pos = uv * size;
    let centre = floor(pos - vec2f(0.5)) + vec2f(0.5);
    let f = pos - centre;
    let f2 = f * f;
    let f3 = f2 * f;
    let w0 = f2 - 0.5 * (f3 + f);
    let w1 = 1.5 * f3 - 2.5 * f2 + vec2f(1.0);
    let w3 = 0.5 * (f3 - f2);
    let w2 = vec2f(1.0) - w0 - w1 - w3;
    let w12 = w1 + w2;
    let tapLo = (centre - vec2f(1.0)) / size;
    let tapHi = (centre + vec2f(2.0)) / size;
    let tapMid = (centre + w2 / w12) / size;
    var sum = textureSampleLevel(source, sourceSampler, vec2f(tapMid.x, tapLo.y), 0.0) * (w12.x * w0.y)
            + textureSampleLevel(source, sourceSampler, vec2f(tapLo.x, tapMid.y), 0.0) * (w0.x * w12.y)
            + textureSampleLevel(source, sourceSampler, tapMid, 0.0) * (w12.x * w12.y)
            + textureSampleLevel(source, sourceSampler, vec2f(tapHi.x, tapMid.y), 0.0) * (w3.x * w12.y)
            + textureSampleLevel(source, sourceSampler, vec2f(tapMid.x, tapHi.y), 0.0) * (w12.x * w3.y);
    sum = sum / (w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y);
    let base = vec2i(centre - vec2f(0.5));
    let hi = vec2i(size) - vec2i(1);
    let a = textureLoad(source, clamp(base, vec2i(0), hi), 0);
    let b = textureLoad(source, clamp(base + vec2i(1, 0), vec2i(0), hi), 0);
    let d = textureLoad(source, clamp(base + vec2i(0, 1), vec2i(0), hi), 0);
    let e = textureLoad(source, clamp(base + vec2i(1, 1), vec2i(0), hi), 0);
    return clamp(sum, min(min(a, b), min(d, e)), max(max(a, b), max(d, e)));
}
#endif

#ifdef ES_DISPLAY_LUT
fn displayLookup(c : vec3f) -> vec3f {
    let size = 32.0;
    let b = clamp(c.b, 0.0, 1.0) * (size - 1.0);
    let slice0 = floor(b);
    let slice1 = min(slice0 + 1.0, size - 1.0);
    let u = (clamp(c.r, 0.0, 1.0) * (size - 1.0) + 0.5) / (size * size);
    let v = (clamp(c.g, 0.0, 1.0) * (size - 1.0) + 0.5) / size;
    let a = textureSampleLevel(u_displayLut, u_displayLut_s, vec2f(u + slice0 / size, v), 0.0).rgb;
    let d = textureSampleLevel(u_displayLut, u_displayLut_s, vec2f(u + slice1 / size, v), 0.0).rgb;
    return mix(a, d, b - slice0);
}
#endif

fn mapOutput(inputColour : vec3f) -> vec3f {
    var colour = inputColour;
#if !defined(ES_LINEAR) && (defined(ES_TONEMAP) || defined(ES_TONEMAP_NEUTRAL))
    colour = srgbToLinear(colour);
#endif
    colour *= exp2(tc.u_time.z);
#ifdef ES_TONEMAP
    return acesFilmic(colour);
#elif defined(ES_TONEMAP_NEUTRAL)
    return pbrNeutral(colour);
#else
    return colour;
#endif
}

#ifdef ES_FULL_RES_DEPTH

struct FullResDepthOut {
    @location(0) colour : vec4f,
)esshader"
    R"esshader(    @builtin(frag_depth) depth : f32,
};
@fragment fn fs_main(v : VSOut) -> FullResDepthOut {
    var out : FullResDepthOut;
    out.colour = vec4f(0.0);
    let depthSize = vec2i(textureDimensions(t7, 0));
    let sceneRaw = textureLoad(t7, clamp(vec2i(v.v_texCoord * vec2f(depthSize)), vec2i(0), depthSize - vec2i(1)), 0);
    if (sceneRaw >= 1.0) {
        out.depth = 1.0;
        return out;
    }
    let clip = frame.projection * vec4f(worldFromDepth(v.v_texCoord, sceneRaw), 1.0);
    let nearZ = sceneClipNearZ();
    out.depth = clamp((clip.z / clip.w - nearZ) / (1.0 - nearZ), 0.0, 1.0);
    return out;
}
#else
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
#ifdef ES_FULL_RES_OVER
    let layer = textureSampleLevel(t0, s0, v.v_texCoord, 0.0);
    var straight = vec3f(0.0);
    if (layer.a > 0.0) { straight = layer.rgb / layer.a; }
    var layerStops = mc.u_layerExposure;
#ifdef ES_FULL_RES_METERED
    let evBytes = round(textureLoad(t1, vec2i(0), 0).rgb * 255.0);
    layerStops += dot(evBytes, vec3f(65536.0, 256.0, 1.0)) * (20.0 / 16777215.0) - 10.0;
#endif
    straight *= exp2(layerStops);
#ifndef ES_FULL_RES_SCENE_VALUES
    let layerLight = mapOutput(straight);
#if defined(ES_LINEAR) || defined(ES_TONEMAP) || defined(ES_TONEMAP_NEUTRAL)
    straight = linearToSrgb(layerLight);
#else
    straight = layerLight;
#endif
#endif
    return vec4f(straight * layer.a, layer.a);
#endif
#ifdef ES_SELECTION_OUTLINE

    let maskSize = vec2i(textureDimensions(t15, 0));
    let at = clamp(vec2i(v.v_texCoord * vec2f(maskSize)), vec2i(0), maskSize - vec2i(1));
    let here = textureLoad(t15, at, 0);
    if (here.a > 0.5) { discard; }
    var ring = false;
    var seen = false;
    for (var y = -2; y <= 2; y++) {
        for (var x = -2; x <= 2; x++) {
            if (x * x + y * y > 5) { continue; }
            let q = clamp(at + vec2i(x, y), vec2i(0), maskSize - vec2i(1));
            let m = textureLoad(t15, q, 0);
            if (m.a < 0.5) { continue; }
            ring = true;
            let selected = worldFromDepth(v.v_texCoord, m.z);
            let selectedDistance = distanceToEye(selected);
            if (here.g >= selectedDistance * 0.97) { seen = true; }
        }
    }
    if (!ring) { discard; }
    let strength = select(0.4, 1.0, seen);
    return vec4f(vec3f(0.961, 0.533, 0.122) * strength, strength);
#endif
#ifdef ES_SELECTION_SCENE_DEPTH
    let sceneSize = vec2i(textureDimensions(t7, 0));
    let sceneZ = textureLoad(t7, clamp(vec2i(v.v_texCoord * vec2f(sceneSize)), vec2i(0), sceneSize - vec2i(1)), 0);
    let scenePoint = worldFromDepth(v.v_texCoord, sceneZ);
    let sceneDistance = distanceToEye(scenePoint);
    return vec4f(0.0, select(sceneDistance, 1e30, sceneZ >= 1.0), 0.0, 0.0);
#endif
#ifdef ES_OCCLUSION_DEPTH

    let depthSize = vec2i(textureDimensions(t7, 0));
    let cell = vec2i(v.pos.xy);
    let pad = select(vec2i(0), vec2i(1), depthSize < vec2i(64));
    let lo = max(cell * depthSize / 64 - pad, vec2i(0));
    let hi = min(((cell + vec2i(1)) * depthSize + vec2i(63)) / 64 + pad, depthSize);
    var farthest = 0.0;
    for (var y = lo.y; y < hi.y; y += 1) {
        for (var x = lo.x; x < hi.x; x += 1) { farthest = max(farthest, textureLoad(t7, vec2i(x, y), 0)); }
    }
    let value = min(ceil(clamp(farthest, 0.0, 1.0) * 16777215.0), 16777215.0);
    let r = floor(value / 65536.0);
    let g = floor((value - r * 65536.0) / 256.0);
    return vec4f(r, g, value - r * 65536.0 - g * 256.0, 255.0) / 255.0;
#endif
#ifdef ES_COPY_DEPTH
    let depthSize = vec2i(textureDimensions(t7, 0));
    let rawDepth = textureLoad(t7, clamp(vec2i(v.v_texCoord * vec2f(depthSize)), vec2i(0), depthSize - vec2i(1)), 0);
    if (rawDepth >= 1.0) {
#ifdef ES_DEPTH_COLOUR_COVERAGE
        return vec4f(65504.0, 1.0, 65504.0, 0.25);
#else
        return vec4f(65504.0, 1.0, 65504.0, 0.5);
#endif
    }
    return packSceneDistance(distanceToEye(worldFromDepth(v.v_texCoord, rawDepth)));
#endif
#ifdef ES_UPSCALE
    var c = upscale(t0, s0, v.v_texCoord);
#else
    var c = textureSampleLevel(t0, s0, v.v_texCoord, 0.0);
#endif
#ifdef ES_COPY_EXACT
    return c;
#endif
#ifdef ES_COPY
    return vec4f(c.rgb, clamp(c.a, 0.0, 1.0) * 0.5);
#endif
#ifdef ES_RGBM
    if (c.a <= 0.001) { return vec4f(0.0); }
    let h = clamp(c.rgb, vec3f(0.0), vec3f(8.0));
    var m = clamp(max(max(h.r, h.g), max(h.b, 1e-6)) / 8.0, 1.0 / 255.0, 1.0);
    m = ceil(m * 255.0) / 255.0;
    return vec4f(h / (m * 8.0), m);
#endif
    var displayLight : vec3f;
#ifdef ES_OUTPUT_SKY
#ifdef ES_UPSCALE
    let surface = upscale(t1, s1, v.v_texCoord);
#else
    let surface = textureSampleLevel(t1, s1, v.v_texCoord, 0.0);
#endif
    if (c.a >= 0.995 && surface.a > 0.0 && surface.a < 0.995) {
        let skyCoverage = 1.0 - surface.a;
        let sky = max(c.rgb - surface.rgb, vec3f(0.0));
        displayLight = mapOutput(surface.rgb / surface.a) * surface.a + mapOutput(sky / skyCoverage) * skyCoverage;
    } else
#endif
    {
        displayLight = mapOutput(c.rgb);
    }
#if defined(ES_LINEAR) || defined(ES_TONEMAP) || defined(ES_TONEMAP_NEUTRAL)
    var shown = linearToSrgb(displayLight);
#else
    var shown = displayLight;
#endif
#ifdef ES_DISPLAY_LUT
    shown = mix(shown, displayLookup(shown), clamp(mc.u_displayLutAmount, 0.0, 1.0));
#endif
    return vec4f(shown, c.a);
}
#endif
#pragma end
)esshader";

inline constexpr const char* LIGHTSHAPE2D = R"esshader(#pragma shader "LightShape2D"
#pragma version 300 es








#pragma vertex
layout(location = 0) in vec2 a_position;
layout(location = 1) in vec2 a_texCoord;
layout(location = 2) in vec4 a_channel;

out vec2 v_texCoord;
out vec4 v_channel;

void main() {
    gl_Position = u_projection * vec4(a_position, flatPlaneZ(), 1.0);
    v_texCoord = a_texCoord;
    v_channel = a_channel;
}
#pragma end

#pragma fragment
precision highp float;

in vec2 v_texCoord;
in vec4 v_channel;

uniform sampler2D u_cookie;

out vec4 fragColor;

void main() {


    fragColor = v_channel * texture(u_cookie, v_texCoord).a;
}
#pragma end

#pragma vertex wgsl
struct VSIn {
    @location(0) a_position : vec2f,
    @location(1) a_texCoord : vec2f,
    @location(2) a_channel : vec4f,
};
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_texCoord : vec2f,
    @location(1) v_channel : vec4f,
};

@vertex fn vs_main(v : VSIn) -> VSOut {
    var out : VSOut;
    out.pos = frame.projection * vec4f(v.a_position, flatPlaneZ(), 1.0);
    out.v_texCoord = v.a_texCoord;
    out.v_channel = v.a_channel;

    out.pos.y = -out.pos.y;
    return out;
}
#pragma end

#pragma fragment wgsl
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_texCoord : vec2f,
    @location(1) v_channel : vec4f,
};

@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    return v.v_channel * textureSample(t0, s0, v.v_texCoord).a;
}
#pragma end
)esshader";

inline constexpr const char* MESH = R"esshader(#pragma shader "Mesh"
#pragma version 300 es





#pragma domain Lit




#pragma feature MESH_NORMALS




#pragma feature LIT




#pragma feature SKINNED




#pragma feature NORMAL_MAP





#pragma feature MESH_LIGHTMAP
#pragma feature MESH_UV1


#pragma feature MESH_TANGENTS





#pragma feature SHADOW_DEPTH
#pragma feature ES_SCENE_DEPTH
#pragma feature ES_LOG_SCENE_DEPTH




#pragma feature SHADOW_ALPHA
#pragma feature SHADOW_TINT_ALPHA
#pragma feature SHADOW_STRAND_COVERAGE
#pragma feature SHADOW_ALBEDO_COVERAGE



#pragma feature PREPASS_COVERAGE




#pragma feature ES_NEAR_FADE






#pragma feature WEIGHT_HEAT






#pragma vertex
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec4 a_color;
layout(location = 2) in vec2 a_texCoord;
#ifdef MESH_NORMALS
layout(location = 3) in vec3 a_normal;
#endif
#ifdef SKINNED
layout(location = 5) in uvec4 a_joints;
layout(location = 6) in vec4 a_weights;
#endif
#if defined(MESH_LIGHTMAP) || defined(MESH_UV1)
layout(location = 7) in vec2 a_texCoord1;
#endif
#ifdef MESH_TANGENTS
layout(location = 4) in vec4 a_tangent;
#endif






#ifdef SKINNED

layout(std140) uniform SkinConstants {
    mat4 u_bones[256];
};
#endif






@@ES_MORPH@@



invariant gl_Position;

out vec2 v_texCoord;
#ifdef PREPASS_COVERAGE
out float v_coverageAlpha;
#else
out vec4 v_color;
#endif
#ifdef MESH_LIGHTMAP







out highp vec3 v_lightmap;
#endif
#ifdef LIT
out highp vec3 v_worldNormal;


out highp vec3 v_worldPos;
#ifdef MESH_TANGENTS
out highp vec4 v_worldTangent;
#endif
#endif
#if defined(SHADOW_DEPTH) && !defined(PREPASS_COVERAGE)






out highp vec4 v_shadowClip;
#endif
#ifdef ES_VELOCITY




out highp vec4 v_velCur;
out highp vec4 v_velPrev;
#endif




#ifdef ES_MATERIAL_VERTEX

highp vec4 es_vertexColor;

highp vec2 es_vertexUv1;

highp mat4 es_vertexToWorld;
@@ES_WORLD_VERTEX_DECL@@
@@ES_VERTEX_HOOK@@
#endif

#if defined(ES_VELOCITY) && defined(SKINNED)

highp mat4 esPrevBone(uint joint) {
    int at = 8 + int(joint) * 3;
    highp vec4 r0 = esInstanceTexel(at);
    highp vec4 r1 = esInstanceTexel(at + 1);
    highp vec4 r2 = esInstanceTexel(at + 2);
    return mat4(vec4(r0.x, r1.x, r2.x, 0.0), vec4(r0.y, r1.y, r2.y, 0.0),
                vec4(r0.z, r1.z, r2.z, 0.0), vec4(r0.w, r1.w, r2.w, 1.0));
}
#endif

void main() {
    vec3 local = a_position;
#ifdef MESH_NORMALS
    vec3 localNormal = a_normal;
#else
    vec3 localNormal = vec3(0.0, 0.0, 1.0);
#endif
    esApplyMorph(local, localNormal);
#ifdef ES_MATERIAL_VERTEX
    es_vertexColor = a_color;
#if defined(MESH_LIGHTMAP) || defined(MESH_UV1)
    es_vertexUv1 = a_texCoord1;
#else
    es_vertexUv1 = vec2(0.0);
#endif
#ifdef SKINNED
    es_vertexToWorld = a_weights.x * u_bones[a_joints.x] + a_weights.y * u_bones[a_joints.y]
                     + a_weights.z * u_bones[a_joints.z] + a_weights.w * u_bones[a_joints.w];
#else
    es_vertexToWorld = esInstanceModel();
#endif
    esMaterialVertex(local, localNormal, a_texCoord);
#endif
#ifdef SKINNED


    mat4 skin = a_weights.x * u_bones[a_joints.x]
              + a_weights.y * u_bones[a_joints.y]
              + a_weights.z * u_bones[a_joints.z]
              + a_weights.w * u_bones[a_joints.w];
    vec4 world = skin * vec4(local, 1.0);
#else
    mat4 model = esInstanceModel();
#ifdef ES_VERTEX_WORLD_POSITION
    vec4 world = es_vertexWorldPosition.w > 0.0 ? es_vertexWorldPosition : model * vec4(local, 1.0);
#else
    vec4 world = model * vec4(local, 1.0);
#endif
#endif
#if !defined(SKINNED) && !defined(ES_VERTEX_WORLD_POSITION) && !defined(SHADOW_DEPTH)
    gl_Position = sceneMeshClip(model, local, world);
#else
    gl_Position = u_projection * world;
#endif
#ifndef SHADOW_DEPTH
    gl_Position = sceneDepthRasterClip(gl_Position);
#endif
    v_texCoord = a_texCoord;

#if defined(PREPASS_COVERAGE)
    v_coverageAlpha = a_color.a * esInstanceTint().a;
#elif defined(ES_MATERIAL_VERTEX)
    v_color = es_vertexColor * esInstanceTint();
#else
    v_color = a_color * esInstanceTint();
#endif
#if defined(WEIGHT_HEAT) && defined(SKINNED)
    {
        uint chosen = uint(esInstanceTint().x);
        vec4 own = vec4(equal(a_joints, uvec4(chosen)));
        float heat = dot(own, a_weights);

        v_color = vec4(heat < 0.01 ? vec3(0.1) : mix(vec3(0.2, 0.4, 1.0), vec3(1.0, 0.25, 0.2), clamp(heat, 0.0, 1.0)), 1.0);
    }
#endif
#ifdef MESH_LIGHTMAP
    highp vec4 lmRect = esInstanceLightmapRect();
    v_lightmap = vec3(a_texCoord1 * lmRect.xy + lmRect.zw,
                      lmRect.x > 0.0 ? 1.0 : 0.0);
#endif
#if defined(SHADOW_DEPTH) && !defined(PREPASS_COVERAGE)
    v_shadowClip = gl_Position;
#endif
#ifdef ES_VELOCITY
    {


#ifdef SKINNED

        highp mat4 prevSkin = a_weights.x * esPrevBone(a_joints.x) + a_weights.y * esPrevBone(a_joints.y)
                            + a_weights.z * esPrevBone(a_joints.z) + a_weights.w * esPrevBone(a_joints.w);
        highp vec4 L = prevSkin * vec4(local, 1.0);
#else
        highp vec4 L = vec4(local, 1.0);
#endif
        highp vec4 before = esInstanceTint();
        v_velCur = gl_Position;
        highp vec4 prev = vec4(dot(esInstanceTexel(4), L), dot(esInstanceTexel(5), L),
                               dot(esInstanceTexel(6), L), dot(esInstanceTexel(7), L));
        v_velPrev = vec4(prev.xy + before.xy * prev.w, prev.zw);
    }
#endif


#ifndef PREPASS_COVERAGE
    v_probeSlot = float(ES_INSTANCE_ID);
#endif
#ifdef LIT
#if defined(MESH_NORMALS) && defined(SKINNED)
    v_worldNormal = mat3(skin) * localNormal;
#elif defined(MESH_NORMALS)
    v_worldNormal = esInstanceNormalMatrix() * localNormal;
#else

    v_worldNormal = vec3(0.0, 0.0, 1.0);
#endif
    v_worldPos = world.xyz;
#ifdef MESH_TANGENTS
#ifdef SKINNED
    v_worldTangent = vec4(mat3(skin) * a_tangent.xyz, a_tangent.w);
#else
    mat3 tangentModel = mat3(esInstanceModel());

    v_worldTangent = vec4(tangentModel * a_tangent.xyz, determinant(tangentModel) < 0.0 ? -a_tangent.w : a_tangent.w);
#endif
#endif
#endif
}
#pragma end

#pragma fragment
precision mediump float;

in vec2 v_texCoord;
#ifdef PREPASS_COVERAGE
in float v_coverageAlpha;
#else
in vec4 v_color;
#endif
#ifdef LIT
in highp vec3 v_worldNormal;
in highp vec3 v_worldPos;
#endif
#if defined(SHADOW_DEPTH) && !defined(PREPASS_COVERAGE)
in highp vec4 v_shadowClip;
#endif
#ifdef ES_VELOCITY
in highp vec4 v_velCur;
in highp vec4 v_velPrev;
#endif

uniform sampler2D u_texture;
#ifdef NORMAL_MAP
uniform sampler2D u_normalMap;
#endif

#ifdef ES_GBUFFER




layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragSurface;

layout(location = 2) out vec4 fragAlbedo;

vec2 packNormal(vec3 n) {
    n /= (abs(n.x) + abs(n.y) + abs(n.z));
    vec2 sgn = vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    vec2 e = n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * sgn;
    return e * 0.5 + 0.5;
}
#else
out vec4 fragColor;
#endif



highp vec2 coverageUv() {
#ifdef ES_UV_TRANSFORM
    highp vec2 uv = v_texCoord * u_uvTiling;
    if (u_uvRotation != 0.0) {
        float c = cos(u_uvRotation), sn = sin(u_uvRotation);
        uv = vec2(c * uv.x + sn * uv.y, -sn * uv.x + c * uv.y);
    }
    return uv + u_uvOffset;
#else
    return v_texCoord;
#endif
}

#if defined(PREPASS_COVERAGE) || defined(SHADOW_ALPHA)
highp float coverageAlpha() {
    highp vec2 uv = coverageUv();
#ifdef SHADOW_ALBEDO_COVERAGE

    if (u_useTexture <= 0.5) return 1.0;
    return texture(u_albedo, uv, cutoutMipBias(u_alphaCutoff)).a;
#else
#ifdef SHADOW_STRAND_COVERAGE
    highp float bias = u_sharpen;
#else
    highp float bias = cutoutMipBias(u_alphaCutoff);
#endif
#ifdef PREPASS_COVERAGE
    highp float alpha = texture(u_texture, uv, bias).a * v_coverageAlpha;
#else
    highp float alpha = texture(u_texture, uv, bias).a * v_color.a;
#endif
#if defined(PREPASS_COVERAGE) || defined(SHADOW_TINT_ALPHA)
    alpha *= u_tint.a;
#endif
#ifdef SHADOW_STRAND_COVERAGE
    alpha *= texture(u_coverageMap, uv, bias).r;
#endif
    return alpha;
#endif
}
#endif

#if defined(ES_NEAR_FADE) && !defined(SHADOW_DEPTH)


bool esNearFaded() {
    if (u_nearFade <= 0.0 || u_camera.w <= 0.5) return false;
    highp float keep = smoothstep(u_nearFade * 0.4, u_nearFade, 1.0 / gl_FragCoord.w);
    return fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) >= keep;
}
#endif

void meshFragment() {
#ifdef ES_VELOCITY





    highp vec2 now = v_velCur.xy / v_velCur.w;
    highp vec2 was = v_velPrev.xy / max(v_velPrev.w, 1e-6);
    highp float reach = 4.0 / 16777216.0;
#ifdef ES_LOG_SCENE_DEPTH
    highp float depth = gl_FragDepth;
#else
    highp float depth = gl_FragCoord.z;
    reach += 0.5 * fwidth(depth);
#endif
    fragColor = vec4((was - now) * 0.5, depth, v_velPrev.w > 1e-6 ? reach : 0.0);
#elif defined(SHADOW_DEPTH) || defined(ES_SCENE_DEPTH)
#if defined(ES_NEAR_FADE) && !defined(SHADOW_DEPTH)
    if (esNearFaded()) discard;
#endif
#ifdef PREPASS_COVERAGE


    highp float baseAlpha = coverageAlpha();
    highp float coverage = cutoutCoverage(baseAlpha, u_alphaCutoff, fwidth(baseAlpha));
    if (coverage <= 0.0) discard;
    fragColor = vec4(0.0, 0.0, 0.0, min(coverage, 1.0));
#else
#ifdef SHADOW_ALPHA


    if (coverageAlpha() < u_alphaCutoff) discard;
#endif
#ifdef SHADOW_DEPTH



    fragColor = vec4(packDepth(clamp(v_shadowClip.z / v_shadowClip.w * 0.5 + 0.5,
                                     0.0, 1.0)), 1.0);
#else
    fragColor = vec4(0.0);
#endif
#endif
#else
    vec4 base = texture(u_texture, v_texCoord) * v_color;
#ifdef LIT
    highp vec3 N = normalize(v_worldNormal);
#ifdef ES_BAKED_SIMPLE
    if (!gl_FrontFacing) N = -N;
    fragColor = vec4(bakedSurface(base.rgb, N, v_worldPos, 1.0, 1.0), base.a);
#else
#ifdef NORMAL_MAP
    N = perturbNormal(N, v_worldPos, v_texCoord, sampleNormal(u_normalMap, v_texCoord));
#endif

    if (!gl_FrontFacing) N = -N;






    vec3 shaded = applyLightingPBR(base.rgb, N, v_worldPos, viewDirection(v_worldPos),
                                   0.0, 1.0, 1.0, 1.0);
    fragColor = vec4(shaded, base.a);
#ifdef ES_GBUFFER
    fragSurface = vec4(packNormal(normalize(N)), 1.0, 0.75);
    fragAlbedo = vec4(base.rgb, 1.0);
#endif
#endif
#else
#ifdef MESH_LIGHTMAP



    fragColor = vec4(base.rgb * mix(vec3(1.0), bakedIrradiance(), v_lightmap.z), base.a);
#else
    fragColor = base;
#endif
#ifdef ES_GBUFFER


    fragSurface = vec4(packNormal(vec3(0.0, 1.0, 0.0)), 1.0, 0.75);
    fragAlbedo = vec4(base.rgb, 1.0);
#endif
#endif
#endif
}

void main() {
#if defined(ES_LOG_SCENE_DEPTH) && !defined(SHADOW_DEPTH)
#ifdef ES_SCENE_DEPTH
    const bool prepass = true;
#else
    const bool prepass = false;
#endif
    gl_FragDepth = u_perspectiveClipPlanes.z > 0.5
        ? sceneFragmentLogDepth(1.0 / gl_FragCoord.w, u_perspectiveClipPlanes.xy, prepass)
        : gl_FragCoord.z;
#endif
    meshFragment();
}
#pragma end

#pragma vertex wgsl
#ifdef SKINNED
struct SkinConstants { bones : array<mat4x4f, 256> };
@group(0) @binding(5) var<uniform> skin : SkinConstants;
#endif


@@ES_MORPH@@

struct VSIn {
    @location(0) a_position : vec3f,
    @location(1) a_color : vec4f,
    @location(2) a_texCoord : vec2f,
#ifdef MESH_NORMALS
    @location(3) a_normal : vec3f,
#endif
#ifdef SKINNED
    @location(5) a_joints : vec4u,
    @location(6) a_weights : vec4f,
#endif
#if defined(MESH_LIGHTMAP) || defined(MESH_UV1)
    @location(7) a_texCoord1 : vec2f,
#endif
#ifdef MESH_TANGENTS
    @location(4) a_tangent : vec4f,
#endif

    @builtin(vertex_index) vertexIndex : u32,
};
struct VSOut {
    @builtin(position) @invariant pos : vec4f,
    @location(0) v_texCoord : vec2f,
#ifdef PREPASS_COVERAGE
    @location(1) v_coverageAlpha : f32,
#else
    @location(1) v_color : vec4f,
#endif
#ifdef LIT
    @location(2) v_worldNormal : vec3f,
    @location(3) v_worldPos : vec3f,
#ifdef MESH_TANGENTS
    @location(8) v_worldTangent : vec4f,
#endif
#endif
#if defined(SHADOW_DEPTH) && !defined(PREPASS_COVERAGE)

    @location(4) v_shadowClip : vec4f,
#endif
#ifdef ES_VELOCITY
)esshader"
    R"esshader(    @location(4) v_velCur : vec4f,
    @location(7) v_velPrev : vec4f,
#endif
#ifdef MESH_LIGHTMAP
    @location(5) v_lightmap : vec3f,
#endif


#ifndef PREPASS_COVERAGE
    @location(6) @interpolate(flat) v_probeSlot : f32,
#endif
};

#ifdef ES_MATERIAL_VERTEX
var<private> es_vertexColor : vec4f;
var<private> es_vertexUv1 : vec2f;
var<private> es_vertexToWorld : mat4x4f;
@@ES_WORLD_VERTEX_DECL@@
@@ES_VERTEX_HOOK@@
#endif

#ifdef ES_VELOCITY
#ifdef SKINNED

fn esPrevBone(joint : u32) -> mat4x4f {
    let at = 8 + i32(joint) * 3;
    let r0 = esInstanceTexel(at);
    let r1 = esInstanceTexel(at + 1);
    let r2 = esInstanceTexel(at + 2);
    return mat4x4f(vec4f(r0.x, r1.x, r2.x, 0.0), vec4f(r0.y, r1.y, r2.y, 0.0),
                   vec4f(r0.z, r1.z, r2.z, 0.0), vec4f(r0.w, r1.w, r2.w, 1.0));
}
#endif
#endif

@vertex fn vs_main(v : VSIn, @builtin(instance_index) inst : u32) -> VSOut {
    g_instanceId = i32(inst);
    var local = v.a_position;
#ifdef MESH_NORMALS
    var localNormal = v.a_normal;
#else
    var localNormal = vec3f(0.0, 0.0, 1.0);
#endif


    esApplyMorph(&local, &localNormal, v.vertexIndex);
#ifdef ES_MATERIAL_VERTEX
    es_vertexColor = v.a_color;
#if defined(MESH_LIGHTMAP) || defined(MESH_UV1)
    es_vertexUv1 = v.a_texCoord1;
#else
    es_vertexUv1 = vec2f(0.0);
#endif
#ifdef SKINNED
    es_vertexToWorld = v.a_weights.x * skin.bones[v.a_joints.x] + v.a_weights.y * skin.bones[v.a_joints.y]
                     + v.a_weights.z * skin.bones[v.a_joints.z] + v.a_weights.w * skin.bones[v.a_joints.w];
#else
    es_vertexToWorld = esInstanceModel();
#endif
    esMaterialVertex(&local, &localNormal, v.a_texCoord);
#endif
#ifdef SKINNED


    let pose = v.a_weights.x * skin.bones[v.a_joints.x]
             + v.a_weights.y * skin.bones[v.a_joints.y]
             + v.a_weights.z * skin.bones[v.a_joints.z]
             + v.a_weights.w * skin.bones[v.a_joints.w];
    let world = pose * vec4f(local, 1.0);
#else
#ifdef ES_VERTEX_WORLD_POSITION
    let world = select(esInstanceModel() * vec4f(local, 1.0), es_vertexWorldPosition, es_vertexWorldPosition.w > 0.0);
#else
    let world = esInstanceModel() * vec4f(local, 1.0);
#endif
#endif

    var out : VSOut;
#if !defined(SKINNED) && !defined(ES_VERTEX_WORLD_POSITION) && !defined(SHADOW_DEPTH)
    out.pos = sceneMeshClip(esInstanceModel(), local, world);
#else
    out.pos = frame.projection * world;
#endif
#ifndef SHADOW_DEPTH
    out.pos = sceneDepthRasterClip(out.pos);
#endif
    out.v_texCoord = v.a_texCoord;
#if defined(PREPASS_COVERAGE)
    out.v_coverageAlpha = v.a_color.a * esInstanceTint().a;
#elif defined(ES_MATERIAL_VERTEX)
    out.v_color = es_vertexColor * esInstanceTint();
#else
    out.v_color = v.a_color * esInstanceTint();
#endif
#ifdef WEIGHT_HEAT
#ifdef SKINNED
    {
        let chosen = u32(esInstanceTint().x);
        let own = vec4f(v.a_joints == vec4u(chosen));
        let heat = dot(own, v.a_weights);
        out.v_color = vec4f(select(mix(vec3f(0.2, 0.4, 1.0), vec3f(1.0, 0.25, 0.2), clamp(heat, 0.0, 1.0)),
                                   vec3f(0.1), heat < 0.01), 1.0);
    }
#endif
#endif
#ifdef MESH_LIGHTMAP
    let lmRect = esInstanceLightmapRect();
    out.v_lightmap = vec3f(v.a_texCoord1 * lmRect.xy + lmRect.zw,
                           select(0.0, 1.0, lmRect.x > 0.0));
#endif
#if defined(SHADOW_DEPTH) && !defined(PREPASS_COVERAGE)
    out.v_shadowClip = out.pos;
#endif
#ifdef ES_VELOCITY
    {

#ifdef SKINNED

        let prevSkin = v.a_weights.x * esPrevBone(v.a_joints.x) + v.a_weights.y * esPrevBone(v.a_joints.y)
                     + v.a_weights.z * esPrevBone(v.a_joints.z) + v.a_weights.w * esPrevBone(v.a_joints.w);
        let L = prevSkin * vec4f(local, 1.0);
#else
        let L = vec4f(local, 1.0);
#endif
        let before = esInstanceTint();
        out.v_velCur = out.pos;
        let prev = vec4f(dot(esInstanceTexel(4), L), dot(esInstanceTexel(5), L),
                         dot(esInstanceTexel(6), L), dot(esInstanceTexel(7), L));
        out.v_velPrev = vec4f(prev.xy + before.xy * prev.w, prev.zw);
    }
#endif

#ifndef PREPASS_COVERAGE
    out.v_probeSlot = f32(inst);
#endif
#ifdef LIT
#ifdef MESH_NORMALS
#ifdef SKINNED
    out.v_worldNormal = mat3x3f(pose[0].xyz, pose[1].xyz, pose[2].xyz) * localNormal;
#else
    out.v_worldNormal = esInstanceNormalMatrix() * localNormal;
#endif
#else

    out.v_worldNormal = vec3f(0.0, 0.0, 1.0);
#endif
    out.v_worldPos = world.xyz;
#ifdef MESH_TANGENTS
#ifdef SKINNED
    out.v_worldTangent = vec4f(mat3x3f(pose[0].xyz, pose[1].xyz, pose[2].xyz) * v.a_tangent.xyz, v.a_tangent.w);
#else
    let tangentModel = mat3x3f(esInstanceModel()[0].xyz, esInstanceModel()[1].xyz, esInstanceModel()[2].xyz);
    out.v_worldTangent = vec4f(tangentModel * v.a_tangent.xyz,
                               select(v.a_tangent.w, -v.a_tangent.w, determinant(tangentModel) < 0.0));
#endif
#endif
#endif

    out.pos.y = -out.pos.y;
    return out;
}
#pragma end

#pragma fragment wgsl
@group(1) @binding(0) var t0 : texture_2d<f32>;
@group(1) @binding(8) var s0 : sampler;
#ifdef NORMAL_MAP
@group(1) @binding(1) var t1 : texture_2d<f32>;
@group(1) @binding(9) var s1 : sampler;
#endif
#ifdef ES_RECEIVE_SHADOW


@group(1) @binding(2) var t2 : texture_2d<f32>;
@group(1) @binding(10) var s2 : sampler;
#endif
#ifdef ES_ENV_MAP



@group(1) @binding(3) var t3 : texture_2d<f32>;
@group(1) @binding(11) var s3 : sampler;
#endif
#ifdef MESH_LIGHTMAP

@group(1) @binding(5) var t5 : texture_2d<f32>;
@group(1) @binding(13) var s5 : sampler;
#endif

struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_texCoord : vec2f,
#ifdef PREPASS_COVERAGE
    @location(1) v_coverageAlpha : f32,
#else
    @location(1) v_color : vec4f,
#endif
#ifdef LIT
    @location(2) v_worldNormal : vec3f,
    @location(3) v_worldPos : vec3f,
#ifdef MESH_TANGENTS
    @location(8) v_worldTangent : vec4f,
#endif
#endif
#if defined(SHADOW_DEPTH) && !defined(PREPASS_COVERAGE)
    @location(4) v_shadowClip : vec4f,
#endif
#ifdef ES_VELOCITY
    @location(4) v_velCur : vec4f,
    @location(7) v_velPrev : vec4f,
#endif
#ifdef MESH_LIGHTMAP
    @location(5) v_lightmap : vec3f,
#endif


#ifndef PREPASS_COVERAGE
    @location(6) @interpolate(flat) v_probeSlot : f32,
#endif
};


fn coverageUv(uv0 : vec2f) -> vec2f {
#ifdef ES_UV_TRANSFORM
    var uv = uv0 * mc.u_uvTiling;
    if (mc.u_uvRotation != 0.0) {
        let c = cos(mc.u_uvRotation);
        let sn = sin(mc.u_uvRotation);
        uv = vec2f(c * uv.x + sn * uv.y, -sn * uv.x + c * uv.y);
    }
    return uv + mc.u_uvOffset;
#else
    return uv0;
#endif
}

#if defined(PREPASS_COVERAGE) || defined(SHADOW_ALPHA)
fn coverageAlpha(v : VSOut) -> f32 {
    let uv = coverageUv(v.v_texCoord);
#ifdef SHADOW_STRAND_COVERAGE
    let sharpen = exp2(mc.u_sharpen);
#else
    let sharpen = exp2(cutoutMipBias(mc.u_alphaCutoff));
#endif
    let duvx = dpdx(uv) * sharpen;
    let duvy = dpdy(uv) * sharpen;
#ifdef SHADOW_ALBEDO_COVERAGE
    if (mc.u_useTexture <= 0.5) { return 1.0; }
    return textureSampleGrad(u_albedo, u_albedo_s, uv, duvx, duvy).a;
#else
#ifdef PREPASS_COVERAGE
    var alpha = textureSampleGrad(t0, s0, uv, duvx, duvy).a * v.v_coverageAlpha;
#else
    var alpha = textureSampleGrad(t0, s0, uv, duvx, duvy).a * v.v_color.a;
#endif
#if defined(PREPASS_COVERAGE) || defined(SHADOW_TINT_ALPHA)
    alpha *= mc.u_tint.a;
#endif
#ifdef SHADOW_STRAND_COVERAGE
    alpha *= textureSampleGrad(u_coverageMap, u_coverageMap_s, uv, duvx, duvy).r;
#endif
    return alpha;
#endif
}
#endif

#if defined(ES_NEAR_FADE) && !defined(SHADOW_DEPTH)

fn esNearFaded(pos : vec4f) -> bool {
    if (mc.u_nearFade <= 0.0 || frame.camera.w <= 0.5) { return false; }
    let keep = smoothstep(mc.u_nearFade * 0.4, mc.u_nearFade, 1.0 / pos.w);
    return fract(52.9829189 * fract(dot(floor(pos.xy), vec2f(0.06711056, 0.00583715)))) >= keep;
}
#endif

#if defined(ES_LOG_SCENE_DEPTH) && !defined(SHADOW_DEPTH)
fn meshSceneDepth(pos : vec4f) -> f32 {
#ifdef ES_SCENE_DEPTH
    let prepass = true;
#else
    let prepass = false;
#endif
    if (frame.perspectiveClipPlanes.z > 0.5) {
        return sceneFragmentLogDepth(1.0 / pos.w, frame.perspectiveClipPlanes.xy, prepass);
    }
    return pos.z;
}
#endif

#ifdef ES_GBUFFER

struct FragOut {
    @location(0) color : vec4f,
    @location(1) surface : vec4f,
    @location(2) albedo : vec4f,
};

fn packNormal(n : vec3f) -> vec2f {
    let a = n / (abs(n.x) + abs(n.y) + abs(n.z));
    let sgn = vec2f(select(-1.0, 1.0, a.x >= 0.0), select(-1.0, 1.0, a.y >= 0.0));
    var e = a.xy;
    if (a.z < 0.0) { e = (vec2f(1.0) - abs(a.yx)) * sgn; }
    return e * 0.5 + 0.5;
}

fn meshFragment(v : VSOut, front : bool) -> FragOut {
#else
fn meshFragment(v : VSOut, front : bool) -> vec4f {
#endif


#ifndef PREPASS_COVERAGE
    g_probeSlot = v.v_probeSlot;
#endif
#ifdef MESH_LIGHTMAP
    g_lightmap = v.v_lightmap;
#endif
#ifdef MESH_TANGENTS
#ifdef LIT
    g_worldTangent = v.v_worldTangent;
#endif
#endif
#ifdef ES_VELOCITY

    let now = v.v_velCur.xy / v.v_velCur.w;
    let was = v.v_velPrev.xy / max(v.v_velPrev.w, 1e-6);
    var reach = 4.0 / 16777216.0;
#ifdef ES_LOG_SCENE_DEPTH
    let depth = meshSceneDepth(v.pos);
#else
    let depth = v.pos.z;
    reach += 0.5 * fwidth(depth);
#endif
    return vec4f((was - now) * 0.5, depth, select(0.0, reach, v.v_velPrev.w > 1e-6));
#elif defined(SHADOW_DEPTH) || defined(ES_SCENE_DEPTH)
#if defined(ES_NEAR_FADE) && !defined(SHADOW_DEPTH)
    if (esNearFaded(v.pos)) { discard; }
#endif
#ifdef PREPASS_COVERAGE

    let baseAlpha = coverageAlpha(v);
    let coverage = cutoutCoverage(baseAlpha, mc.u_alphaCutoff, fwidth(baseAlpha));
    if (coverage <= 0.0) { discard; }
    return vec4f(0.0, 0.0, 0.0, min(coverage, 1.0));
#else
#ifdef SHADOW_ALPHA

    if (coverageAlpha(v) < mc.u_alphaCutoff) { discard; }
#endif
#ifdef SHADOW_DEPTH



    return vec4f(packDepth(clamp(v.v_shadowClip.z / v.v_shadowClip.w * 0.5 + 0.5,
                                 0.0, 1.0)), 1.0);
#else
    return vec4f(0.0);
#endif
#endif
#else


    let duvx = dpdx(v.v_texCoord);
    let duvy = dpdy(v.v_texCoord);
    let base = textureSampleGrad(t0, s0, v.v_texCoord, duvx, duvy) * v.v_color;
#ifdef LIT
    var N = normalize(v.v_worldNormal);
#ifdef ES_BAKED_SIMPLE
    if (!front) { N = -N; }
    return vec4f(bakedSurface(base.rgb, N, v.v_worldPos, 1.0, 1.0), base.a);
#else
#ifdef NORMAL_MAP
    N = perturbNormal(N, v.v_worldPos, v.v_texCoord, sampleNormalGrad(t1, s1, v.v_texCoord, duvx, duvy));
#endif
    if (!front) { N = -N; }




    let shaded = applyLightingPBR(base.rgb, N, v.v_worldPos, viewDirection(v.v_worldPos),
                                  0.0, 1.0, 1.0, 1.0);
#ifdef ES_GBUFFER
    var frag : FragOut;
    frag.color = vec4f(shaded, base.a);
    frag.surface = vec4f(packNormal(normalize(N)), 1.0, 0.75);
    frag.albedo = vec4f(base.rgb, 1.0);
    return frag;
#else
    return vec4f(shaded, base.a);
#endif
#endif
#else
#ifdef MESH_LIGHTMAP

    let unlit = vec4f(base.rgb * mix(vec3f(1.0), bakedIrradiance(), vec3f(v.v_lightmap.z)), base.a);
#else
    let unlit = base;
#endif
#ifdef ES_GBUFFER

    var frag : FragOut;
    frag.color = unlit;
    frag.surface = vec4f(packNormal(vec3f(0.0, 1.0, 0.0)), 1.0, 0.75);
    frag.albedo = vec4f(base.rgb, 1.0);
    return frag;
#else
    return unlit;
#endif
#endif
#endif
}

#if defined(ES_LOG_SCENE_DEPTH) && !defined(SHADOW_DEPTH)
struct MeshDepthOut {
    @location(0) color : vec4f,
#ifdef ES_GBUFFER
    @location(1) surface : vec4f,
    @location(2) albedo : vec4f,
#endif
    @builtin(frag_depth) depth : f32,
};

@fragment fn fs_main(v : VSOut, @builtin(front_facing) front : bool) -> MeshDepthOut {
    let shaded = meshFragment(v, front);
#ifdef ES_GBUFFER
    return MeshDepthOut(shaded.color, shaded.surface, shaded.albedo, meshSceneDepth(v.pos));
#else
    return MeshDepthOut(shaded, meshSceneDepth(v.pos));
#endif
}
#else
#ifdef ES_GBUFFER
)esshader"
    R"esshader(@fragment fn fs_main(v : VSOut, @builtin(front_facing) front : bool) -> FragOut {
#else
@fragment fn fs_main(v : VSOut, @builtin(front_facing) front : bool) -> @location(0) vec4f {
#endif
    return meshFragment(v, front);
}
#endif
#pragma end
)esshader";

inline constexpr const char* PARTICLE = R"esshader(#pragma shader "ParticleInstance"
#pragma version 300 es

#pragma feature PREMULTIPLY_OUTPUT





#pragma fragment
precision mediump float;

in vec4 v_color;
in vec2 v_texCoord;

uniform sampler2D u_textures[8];

out vec4 fragColor;

void main() {
    vec4 texColor = texture(u_textures[0], v_texCoord);
    fragColor = texColor * v_color;
#ifdef PREMULTIPLY_OUTPUT
    fragColor.rgb *= fragColor.a;
#endif
}
#pragma end



#pragma fragment wgsl
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {

    let texColor = textureSampleGrad(t0, s0, v.v_texCoord, dpdx(v.v_texCoord), dpdy(v.v_texCoord));
    var result = texColor * v.v_color;
#ifdef PREMULTIPLY_OUTPUT
    result = vec4f(result.rgb * result.a, result.a);
#endif
    return result;
}
#pragma end
)esshader";

inline constexpr const char* RADIANCE2D = R"esshader(#pragma shader "Radiance2D"
#pragma version 300 es


















#pragma vertex
layout(location = 0) in vec2 a_position;
layout(location = 1) in vec4 a_data;
layout(location = 2) in vec2 a_uv;

flat out vec4 v_data;

out vec2 v_last;

void main() {
#if defined(ES_RC_SCENE) || defined(ES_RC_GLOW)
    gl_Position = u_projection * vec4(a_position, flatPlaneZ(), 1.0);
#else
    gl_Position = vec4(a_position, 0.0, 1.0);
#endif
    v_data = a_data;
#ifdef ES_RC_GLOW
    v_last = a_uv;
#else
    v_last = a_data.xy;
#endif
}
#pragma end

#pragma fragment
precision highp float;
precision highp int;

flat in vec4 v_data;
in vec2 v_last;
out vec4 fragColor;

uniform highp sampler2D u_rc0;
#if defined(ES_RC_CASCADE) || defined(ES_RC_GLOW)
uniform highp sampler2D u_rc1;
#endif
#if defined(ES_RC_CASCADE)
uniform highp sampler2D u_rc2;
#endif


const float RC_NOWHERE = -30000.0;



float rcWallLean(vec2 toward) {
    float m = clamp(length(toward) * 1.4142136, 0.0, 1.0);
    float turn = m > 1e-4 ? fract(atan(toward.y, toward.x) / 6.2831853 + 1.0) : 0.0;
    return 0.25 + 0.4 * (min(floor(turn * 32.0), 31.0) + 0.0625 + 0.8125 * m) / 32.0;
}




float rcWallFace(float a, vec2 n) {
    float x = (a - 0.25) / 0.4 * 32.0;
    float bin = floor(x);
    float m = clamp((x - bin - 0.0625) / 0.8125, 0.0, 1.0);
    float angle = (bin + 0.5) / 32.0 * 6.2831853;
    return mix(1.0, clamp(0.5 + 2.0 * dot(vec2(cos(angle), sin(angle)), n), 0.0, 1.0), m);
}


const float RC_GLOW_FLOOR = 0.02;



const int RC_STEPS = 24;

#ifdef ES_RC_CASCADE



vec4 rcMarch(vec2 origin, vec2 dir, float start, float end, bool own) {
    ivec2 size = textureSize(u_rc0, 0);
    float t = start;
    bool inside = own;
    for (int i = 0; i < RC_STEPS; ++i) {
        vec2 p = origin + dir * t;
        if (p.x < 0.0 || p.y < 0.0 || p.x >= float(size.x) || p.y >= float(size.y)) return vec4(0.0, 0.0, 0.0, 1.0);
        ivec2 at = ivec2(p);
        vec2 nearest = texelFetch(u_rc1, at, 0).xy;
        float gap = length(nearest - p);
        if (gap < 1.0) {

            vec4 here = texelFetch(u_rc0, ivec2(nearest), 0);
            bool wall = here.a < 0.75;
            if (!(inside && wall && t < 4.0)) {
                if (!wall) return vec4(here.rgb, 0.0);

                vec2 back = clamp(p - dir * 1.5, vec2(0.5), vec2(size) - 0.5);
                vec2 face = back - texelFetch(u_rc1, ivec2(back), 0).xy;
                float len = length(face);
                return vec4(here.rgb * rcWallFace(here.a, len > 1e-3 ? face / len : -dir), 0.0);
            }
            t += 1.0;
        } else {
            inside = false;
            t += max(gap - 0.75, 0.5);
        }
        if (t >= end) return vec4(0.0, 0.0, 0.0, 1.0);
    }
    return vec4(0.0, 0.0, 0.0, 1.0);
}


vec3 rcUpperAt(int d, int upSide, ivec2 upProbes, ivec2 probe) {
    vec3 sum = vec3(0.0);
    for (int k = 0; k < 4; ++k) {
        int u = d * 4 + k;
        sum += texelFetch(u_rc2, ivec2(u - (u / upSide) * upSide, u / upSide) * upProbes + probe, 0).rgb;
    }
    return sum * 0.25;
}



vec3 rcUpper(ivec2 tile, ivec2 probes, vec2 q) {
    q = clamp(q, vec2(0.0), vec2(probes - 1));
    ivec2 lo = ivec2(floor(q));
    vec2 f = q - vec2(lo);
    ivec2 hi = min(lo + 1, probes - 1);
    ivec2 base = tile * probes;
    vec3 a = texelFetch(u_rc2, base + ivec2(lo.x, lo.y), 0).rgb;
    vec3 b = texelFetch(u_rc2, base + ivec2(hi.x, lo.y), 0).rgb;
    vec3 c = texelFetch(u_rc2, base + ivec2(lo.x, hi.y), 0).rgb;
    vec3 d = texelFetch(u_rc2, base + ivec2(hi.x, hi.y), 0).rgb;
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
#endif

void main() {
#ifdef ES_RC_GLOW


    vec3 glow = v_data.rgb * texture(u_rc1, v_last).rgb * texture(u_rc0, v_last).a;
    if (max(max(glow.r, glow.g), glow.b) < RC_GLOW_FLOOR) discard;
    fragColor = vec4(glow, 1.0);
#endif
#ifdef ES_RC_SCENE
    if (v_data.w < 0.0) {


        vec3 back = vec3(0.0);
        vec2 toward = vec2(0.0);
        if (v_data.z > 0.0 && v_last.x >= 0.0 && v_last.y >= 0.0 && v_last.x <= 1.0 && v_last.y <= 1.0) {


            float halfWidth = 0.5 - 0.5 / float(textureSize(u_rc0, 0).x);
            float x = min(v_last.x * 0.5, halfWidth);
            back = texture(u_rc0, vec2(x, v_last.y)).rgb * v_data.z;
            toward = texture(u_rc0, vec2(x + 0.5, v_last.y)).rg;
        }
        fragColor = vec4(back, rcWallLean(toward));
    } else {
        fragColor = v_data;
    }
#endif
#ifdef ES_RC_SEED
    ivec2 at = ivec2(gl_FragCoord.xy);
    fragColor = texelFetch(u_rc0, at, 0).a > 0.0 ? vec4(vec2(at) + 0.5, 0.0, 1.0) : vec4(RC_NOWHERE, RC_NOWHERE, 0.0, 1.0);
#endif
#ifdef ES_RC_JUMP
    ivec2 size = textureSize(u_rc0, 0);
    ivec2 at = ivec2(gl_FragCoord.xy);
    vec2 here = vec2(at) + 0.5;
    int jump = int(v_data.x);
    vec2 best = vec2(RC_NOWHERE);
    float bestGap = 1e30;
    for (int y = -1; y <= 1; ++y) {
        for (int x = -1; x <= 1; ++x) {
            ivec2 q = at + ivec2(x, y) * jump;
            if (q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) continue;
            vec2 seed = texelFetch(u_rc0, q, 0).xy;
            if (seed.x <= RC_NOWHERE + 1.0) continue;
            float gap = dot(seed - here, seed - here);
            if (gap < bestGap) { bestGap = gap; best = seed; }
        }
    }
    fragColor = vec4(best, 0.0, 1.0);
#endif
#ifdef ES_RC_CASCADE
    ivec2 size = textureSize(u_rc0, 0);
    ivec2 at = ivec2(gl_FragCoord.xy);
    int level = int(v_data.x);
    int side = 2 << level;                   // directions on a side of the tile grid: 2, 4, 8 ...
    ivec2 probes = size / side;              // probes on a side of one tile
    ivec2 tile = at / probes;
    ivec2 probe = at - tile * probes;
    if (tile.x >= side || tile.y >= side) { fragColor = vec4(0.0); return; }
    int dirs = side * side;
    int d = tile.y * side + tile.x;
    vec2 origin = (vec2(probe) + 0.5) * float(side);
    float reach = v_data.z;                  // the lowest cascade's stretch, in texels; each one up is four times longer
    float start = reach * float((1 << (2 * level)) - 1) / 3.0;
    float stretch = reach * float(1 << (2 * level));
    float angle = (float(d) + 0.5) / float(dirs) * 6.2831853;
    vec2 dir = vec2(cos(angle), sin(angle));
    if (v_data.w > 1.5) {




        int upSide = side * 2;
        ivec2 upProbes = size / upSide;
        vec2 q = clamp(origin / float(upSide) - 0.5, vec2(0.0), vec2(upProbes - 1));
        ivec2 lo = ivec2(floor(q));
        vec2 f = q - vec2(lo);
        ivec2 hi = min(lo + 1, upProbes - 1);
        vec3 total = vec3(0.0);
        for (int k = 0; k < 4; ++k) {
            ivec2 probeK = ivec2((k & 1) == 0 ? lo.x : hi.x, (k >> 1) == 0 ? lo.y : hi.y);
            float weight = ((k & 1) == 0 ? 1.0 - f.x : f.x) * ((k >> 1) == 0 ? 1.0 - f.y : f.y);
            vec2 rayFrom = origin + dir * start;
            vec2 rayTo = (vec2(probeK) + 0.5) * float(upSide) + dir * (start + stretch);
            float span = length(rayTo - rayFrom);
            vec4 ray = rcMarch(rayFrom, span > 1e-4 ? (rayTo - rayFrom) / span : dir, 0.0, span, level == 0);
            if (ray.a > 0.0) ray.rgb += rcUpperAt(d, upSide, upProbes, probeK);
            total += ray.rgb * weight;
        }
        fragColor = vec4(total, 1.0);
        return;
    }
    vec4 found = rcMarch(origin, dir, start, start + stretch, level == 0);
    if (found.a > 0.0 && v_data.w > 0.5) {

        int upSide = side * 2;
        ivec2 upProbes = size / upSide;
        vec2 q = origin / float(upSide) - 0.5;
        vec3 beyond = vec3(0.0);
        for (int k = 0; k < 4; ++k) {
            int u = d * 4 + k;
            beyond += rcUpper(ivec2(u - (u / upSide) * upSide, u / upSide), upProbes, q);
        }
        found.rgb += beyond * 0.25;
    }
    fragColor = vec4(found.rgb, 1.0);
#endif
#ifdef ES_RC_FLUENCE
    ivec2 probes = textureSize(u_rc0, 0) / 2;
    ivec2 at = ivec2(gl_FragCoord.xy);
    bool lean = at.x >= probes.x;
    if (lean) at.x -= probes.x;

    vec3 l0 = texelFetch(u_rc0, at, 0).rgb, l1 = texelFetch(u_rc0, at + ivec2(probes.x, 0), 0).rgb;
    vec3 l2 = texelFetch(u_rc0, at + ivec2(0, probes.y), 0).rgb, l3 = texelFetch(u_rc0, at + probes, 0).rgb;
    if (!lean) {
        fragColor = vec4((l0 + l1 + l2 + l3) * 0.25, 1.0);
    } else {
        const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
        float y0 = dot(l0, Y), y1 = dot(l1, Y), y2 = dot(l2, Y), y3 = dot(l3, Y);
        float total = y0 + y1 + y2 + y3;
        vec2 toward = 0.70710678 * vec2(y0 - y1 - y2 + y3, y0 + y1 - y2 - y3);
        fragColor = vec4(total > 1e-5 ? toward / total : vec2(0.0), 0.0, 1.0);
    }
#endif
}
#pragma end

#pragma vertex wgsl
struct VSIn {
    @location(0) a_position : vec2f,
    @location(1) a_data : vec4f,
    @location(2) a_uv : vec2f,
};
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) @interpolate(flat) v_data : vec4f,
    @location(1) v_last : vec2f,
};

@vertex fn vs_main(v : VSIn) -> VSOut {
    var out : VSOut;
#if defined(ES_RC_SCENE) || defined(ES_RC_GLOW)
    out.pos = frame.projection * vec4f(v.a_position, flatPlaneZ(), 1.0);
#else
    out.pos = vec4f(v.a_position, 0.0, 1.0);
#endif

    out.pos.y = -out.pos.y;
    out.v_data = v.a_data;
#ifdef ES_RC_GLOW
    out.v_last = v.a_uv;
#else
    out.v_last = v.a_data.xy;
#endif
    return out;
}
#pragma end

#pragma fragment wgsl
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) @interpolate(flat) v_data : vec4f,
    @location(1) v_last : vec2f,
};

const RC_NOWHERE : f32 = -30000.0;
const RC_STEPS : i32 = 24;
const RC_GLOW_FLOOR : f32 = 0.02;



fn rcTexel(pos : vec4f, size : vec2i) -> vec2i {
    return vec2i(pos.xy);
}

fn rcWallLean(toward : vec2f) -> f32 {
    let m = clamp(length(toward) * 1.4142136, 0.0, 1.0);
    var turn = 0.0;
    if (m > 1e-4) { turn = fract(atan2(toward.y, toward.x) / 6.2831853 + 1.0); }
    return 0.25 + 0.4 * (min(floor(turn * 32.0), 31.0) + 0.0625 + 0.8125 * m) / 32.0;
}

fn rcWallFace(a : f32, n : vec2f) -> f32 {
    let x = (a - 0.25) / 0.4 * 32.0;
    let bin = floor(x);
    let m = clamp((x - bin - 0.0625) / 0.8125, 0.0, 1.0);
    let angle = (bin + 0.5) / 32.0 * 6.2831853;
    return mix(1.0, clamp(0.5 + 2.0 * dot(vec2f(cos(angle), sin(angle)), n), 0.0, 1.0), m);
}

#ifdef ES_RC_CASCADE
fn rcMarch(origin : vec2f, dir : vec2f, start : f32, end : f32, own : bool) -> vec4f {
    let size = vec2i(textureDimensions(t0, 0));
    var t = start;
    var inside = own;
    for (var i = 0; i < RC_STEPS; i += 1) {
        let p = origin + dir * t;
        if (p.x < 0.0 || p.y < 0.0 || p.x >= f32(size.x) || p.y >= f32(size.y)) { return vec4f(0.0, 0.0, 0.0, 1.0); }
        let at = vec2i(p);
        let nearest = textureLoad(t1, at, 0).xy;
        let gap = length(nearest - p);
        if (gap < 1.0) {
            let here = textureLoad(t0, vec2i(nearest), 0);
            let wall = here.a < 0.75;
            if (!(inside && wall && t < 4.0)) {
                if (!wall) { return vec4f(here.rgb, 0.0); }
                let back = clamp(p - dir * 1.5, vec2f(0.5), vec2f(size) - vec2f(0.5));
                let face = back - textureLoad(t1, vec2i(back), 0).xy;
                let len = length(face);
                var n = -dir;
                if (len > 1e-3) { n = face / len; }
                return vec4f(here.rgb * rcWallFace(here.a, n), 0.0);
            }
            t += 1.0;
        } else {
            inside = false;
            t += max(gap - 0.75, 0.5);
        }
        if (t >= end) { return vec4f(0.0, 0.0, 0.0, 1.0); }
    }
    return vec4f(0.0, 0.0, 0.0, 1.0);
}

fn rcUpperAt(d : i32, upSide : i32, upProbes : vec2i, probe : vec2i) -> vec3f {
    var sum = vec3f(0.0);
    for (var k = 0; k < 4; k += 1) {
        let u = d * 4 + k;
        sum += textureLoad(t2, vec2i(u - (u / upSide) * upSide, u / upSide) * upProbes + probe, 0).rgb;
    }
    return sum * 0.25;
}

fn rcUpper(tile : vec2i, probes : vec2i, at : vec2f) -> vec3f {
)esshader"
    R"esshader(    let q = clamp(at, vec2f(0.0), vec2f(probes - vec2i(1)));
    let lo = vec2i(floor(q));
    let f = q - vec2f(lo);
    let hi = min(lo + vec2i(1), probes - vec2i(1));
    let base = tile * probes;
    let a = textureLoad(t2, base + vec2i(lo.x, lo.y), 0).rgb;
    let b = textureLoad(t2, base + vec2i(hi.x, lo.y), 0).rgb;
    let c = textureLoad(t2, base + vec2i(lo.x, hi.y), 0).rgb;
    let d = textureLoad(t2, base + vec2i(hi.x, hi.y), 0).rgb;
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
#endif

@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
#ifdef ES_RC_GLOW
    let glow = v.v_data.rgb * textureSampleLevel(t1, s1, v.v_last, 0.0).rgb * textureSampleLevel(t0, s0, v.v_last, 0.0).a;
    if (max(max(glow.r, glow.g), glow.b) < RC_GLOW_FLOOR) { discard; }
    return vec4f(glow, 1.0);
#endif
#ifdef ES_RC_SCENE
    if (v.v_data.w < 0.0) {
        var back = vec3f(0.0);
        var toward = vec2f(0.0);
        if (v.v_data.z > 0.0 && all(v.v_last >= vec2f(0.0)) && all(v.v_last <= vec2f(1.0))) {
            let halfWidth = 0.5 - 0.5 / f32(textureDimensions(t0, 0).x);
            let x = min(v.v_last.x * 0.5, halfWidth);
            back = textureSampleLevel(t0, s0, vec2f(x, v.v_last.y), 0.0).rgb * v.v_data.z;
            toward = textureSampleLevel(t0, s0, vec2f(x + 0.5, v.v_last.y), 0.0).rg;
        }
        return vec4f(back, rcWallLean(toward));
    }
    return v.v_data;
#endif
#ifdef ES_RC_SEED
    let size = vec2i(textureDimensions(t0, 0));
    let at = rcTexel(v.pos, size);
    if (textureLoad(t0, at, 0).a > 0.0) { return vec4f(vec2f(at) + 0.5, 0.0, 1.0); }
    return vec4f(RC_NOWHERE, RC_NOWHERE, 0.0, 1.0);
#endif
#ifdef ES_RC_JUMP
    let size = vec2i(textureDimensions(t0, 0));
    let at = rcTexel(v.pos, size);
    let here = vec2f(at) + 0.5;
    let jump = i32(v.v_data.x);
    var best = vec2f(RC_NOWHERE);
    var bestGap = 1e30;
    for (var y = -1; y <= 1; y += 1) {
        for (var x = -1; x <= 1; x += 1) {
            let q = at + vec2i(x, y) * jump;
            if (q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) { continue; }
            let seed = textureLoad(t0, q, 0).xy;
            if (seed.x <= RC_NOWHERE + 1.0) { continue; }
            let gap = dot(seed - here, seed - here);
            if (gap < bestGap) { bestGap = gap; best = seed; }
        }
    }
    return vec4f(best, 0.0, 1.0);
#endif
#ifdef ES_RC_CASCADE
    let size = vec2i(textureDimensions(t0, 0));
    let at = rcTexel(v.pos, size);
    let level = i32(v.v_data.x);
    let side = 2 << u32(level);
    let probes = size / vec2i(side);
    let tile = at / probes;
    let probe = at - tile * probes;
    if (tile.x >= side || tile.y >= side) { return vec4f(0.0); }
    let dirs = side * side;
    let d = tile.y * side + tile.x;
    let origin = (vec2f(probe) + 0.5) * f32(side);
    let reach = v.v_data.z;
    let start = reach * f32((1 << u32(2 * level)) - 1) / 3.0;
    let stretch = reach * f32(1 << u32(2 * level));
    let angle = (f32(d) + 0.5) / f32(dirs) * 6.2831853;
    let dir = vec2f(cos(angle), sin(angle));
    if (v.v_data.w > 1.5) {

        let upSide = side * 2;
        let upProbes = size / vec2i(upSide);
        let q = clamp(origin / f32(upSide) - 0.5, vec2f(0.0), vec2f(upProbes - vec2i(1)));
        let lo = vec2i(floor(q));
        let f = q - vec2f(lo);
        let hi = min(lo + vec2i(1), upProbes - vec2i(1));
        var total = vec3f(0.0);
        for (var k = 0; k < 4; k += 1) {
            let probeK = vec2i(select(hi.x, lo.x, (k & 1) == 0), select(hi.y, lo.y, (k >> 1u) == 0));
            let weight = select(f.x, 1.0 - f.x, (k & 1) == 0) * select(f.y, 1.0 - f.y, (k >> 1u) == 0);
            let rayFrom = origin + dir * start;
            let rayTo = (vec2f(probeK) + 0.5) * f32(upSide) + dir * (start + stretch);
            let span = length(rayTo - rayFrom);
            var ray = rcMarch(rayFrom, select(dir, (rayTo - rayFrom) / span, span > 1e-4), 0.0, span, level == 0);
            if (ray.a > 0.0) { ray = vec4f(ray.rgb + rcUpperAt(d, upSide, upProbes, probeK), ray.a); }
            total += ray.rgb * weight;
        }
        return vec4f(total, 1.0);
    }
    var found = rcMarch(origin, dir, start, start + stretch, level == 0);
    if (found.a > 0.0 && v.v_data.w > 0.5) {
        let upSide = side * 2;
        let upProbes = size / vec2i(upSide);
        let q = origin / f32(upSide) - 0.5;
        var beyond = vec3f(0.0);
        for (var k = 0; k < 4; k += 1) {
            let u = d * 4 + k;
            beyond += rcUpper(vec2i(u - (u / upSide) * upSide, u / upSide), upProbes, q);
        }
        found = vec4f(found.rgb + beyond * 0.25, found.a);
    }
    return vec4f(found.rgb, 1.0);
#endif
#ifdef ES_RC_FLUENCE
    let probes = vec2i(textureDimensions(t0, 0)) / 2;
    var at = rcTexel(v.pos, vec2i(probes.x * 2, probes.y));
    let lean = at.x >= probes.x;
    if (lean) { at.x -= probes.x; }
    let l0 = textureLoad(t0, at, 0).rgb;
    let l1 = textureLoad(t0, at + vec2i(probes.x, 0), 0).rgb;
    let l2 = textureLoad(t0, at + vec2i(0, probes.y), 0).rgb;
    let l3 = textureLoad(t0, at + probes, 0).rgb;
    if (!lean) { return vec4f((l0 + l1 + l2 + l3) * 0.25, 1.0); }
    let Y = vec3f(0.2126, 0.7152, 0.0722);
    let y0 = dot(l0, Y);
    let y1 = dot(l1, Y);
    let y2 = dot(l2, Y);
    let y3 = dot(l3, Y);
    let total = y0 + y1 + y2 + y3;
    let toward = 0.70710678 * vec2f(y0 - y1 - y2 + y3, y0 + y1 - y2 - y3);
    return vec4f(select(vec2f(0.0), toward / total, total > 1e-5), 0.0, 1.0);
#endif
}
#pragma end
)esshader";

inline constexpr const char* SHADOW2D = R"esshader(#pragma shader "Shadow2D"
#pragma version 300 es










#pragma vertex
layout(location = 0) in vec2 a_position;
layout(location = 1) in float a_shadow;
layout(location = 2) in vec4 a_channel;

out float v_shadow;
out vec4 v_channel;

void main() {
    gl_Position = u_projection * vec4(a_position, flatPlaneZ(), 1.0);
    v_shadow = a_shadow;
    v_channel = a_channel;
}
#pragma end

#pragma fragment
precision highp float;

in float v_shadow;
in vec4 v_channel;

out vec4 fragColor;

void main() {
    fragColor = v_channel * v_shadow;
}
#pragma end

#pragma vertex wgsl
struct VSIn {
    @location(0) a_position : vec2f,
    @location(1) a_shadow : f32,
    @location(2) a_channel : vec4f,
};
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_shadow : f32,
    @location(1) v_channel : vec4f,
};

@vertex fn vs_main(v : VSIn) -> VSOut {
    var out : VSOut;
    out.pos = frame.projection * vec4f(v.a_position, flatPlaneZ(), 1.0);
    out.v_shadow = v.a_shadow;
    out.v_channel = v.a_channel;

    out.pos.y = -out.pos.y;
    return out;
}
#pragma end

#pragma fragment wgsl
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_shadow : f32,
    @location(1) v_channel : vec4f,
};

@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    return v.v_channel * v.v_shadow;
}
#pragma end
)esshader";

inline constexpr const char* SHAPE = R"esshader(#pragma shader "Shape"
#pragma version 300 es

#pragma vertex
layout(location = 0) in vec2 a_position;
layout(location = 1) in vec2 a_texCoord;
layout(location = 2) in vec4 a_color;
layout(location = 3) in vec4 a_shapeInfo;

out vec2 v_uv;
out vec4 v_color;
out vec4 v_shapeInfo;

void main() {
    gl_Position = u_projection * vec4(a_position, flatPlaneZ(), 1.0);
    v_uv = a_texCoord;
    v_color = a_color;
    v_shapeInfo = a_shapeInfo;
}
#pragma end

#pragma fragment
precision mediump float;

in vec2 v_uv;
in vec4 v_color;
in vec4 v_shapeInfo;

out vec4 fragColor;

void main() {
    vec2 halfSize = v_shapeInfo.yz;
    float cornerRadius = v_shapeInfo.w;
    vec2 p = v_uv * halfSize;

    float dist;
    float shapeType = v_shapeInfo.x;

    if (shapeType < 0.5) {
        float r = min(halfSize.x, halfSize.y);
        dist = length(p) - r;
    } else if (shapeType < 1.5) {
        float r = min(halfSize.x, halfSize.y);
        vec2 elongation = halfSize - vec2(r);
        vec2 q = abs(p) - elongation;
        dist = length(max(q, 0.0)) - r;
    } else {
        float r = min(cornerRadius, min(halfSize.x, halfSize.y));
        vec2 q = abs(p) - halfSize + vec2(r);
        dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    float fw = fwidth(dist);
    float alpha = 1.0 - smoothstep(-fw, fw, dist);
    if (alpha < 0.001) discard;
    fragColor = vec4(v_color.rgb, v_color.a * alpha);
}
#pragma end

#pragma vertex wgsl
struct VSIn {
    @location(0) a_position : vec2f,
    @location(1) a_texCoord : vec2f,
    @location(2) a_color : vec4f,
    @location(3) a_shapeInfo : vec4f,
};
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_uv : vec2f,
    @location(1) v_color : vec4f,
    @location(2) v_shapeInfo : vec4f,
};

@vertex fn vs_main(v : VSIn) -> VSOut {
    var out : VSOut;
    out.pos = frame.projection * vec4f(v.a_position, flatPlaneZ(), 1.0);
    out.v_uv = v.a_texCoord;
    out.v_color = v.a_color;
    out.v_shapeInfo = v.a_shapeInfo;

    out.pos.y = -out.pos.y;
    return out;
}
#pragma end

#pragma fragment wgsl
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_uv : vec2f,
    @location(1) v_color : vec4f,
    @location(2) v_shapeInfo : vec4f,
};

@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    let halfSize = v.v_shapeInfo.yz;
    let cornerRadius = v.v_shapeInfo.w;
    let p = v.v_uv * halfSize;
    let shapeType = v.v_shapeInfo.x;

    var dist : f32;
    if (shapeType < 0.5) {
        let r = min(halfSize.x, halfSize.y);
        dist = length(p) - r;
    } else if (shapeType < 1.5) {
        let r = min(halfSize.x, halfSize.y);
        let elongation = halfSize - vec2f(r, r);
        let q = abs(p) - elongation;
        dist = length(max(q, vec2f(0.0, 0.0))) - r;
    } else {
        let r = min(cornerRadius, min(halfSize.x, halfSize.y));
        let q = abs(p) - halfSize + vec2f(r, r);
        dist = length(max(q, vec2f(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r;
    }

    let fw = fwidth(dist);
    let alpha = 1.0 - smoothstep(-fw, fw, dist);
    if (alpha < 0.001) { discard; }
    return vec4f(v.v_color.rgb, v.v_color.a * alpha);
}
#pragma end
)esshader";

inline constexpr const char* SKY = R"esshader(#pragma shader "Sky"
#pragma version 300 es
#pragma domain Lit









#pragma vertex
layout(location = 0) in vec3 a_position;

out highp vec3 v_worldPos;

void main() {
#ifdef ES_SKY_CLEAR

    gl_Position = vec4(a_position.xy, 0.999999, 1.0);
#else
    gl_Position = u_projection * vec4(a_position, 1.0);
#endif
    v_worldPos = a_position;
}
#pragma end

#pragma fragment
precision highp float;

in highp vec3 v_worldPos;
out vec4 fragColor;

#ifdef ES_SKY_PANORAMA
uniform sampler2D u_texture;



highp vec3 skyTexel(in ivec2 p, in ivec2 size) {
    ivec2 q = ivec2(((p.x % size.x) + size.x) % size.x, clamp(p.y, 0, size.y - 1));
    highp vec4 t = texelFetch(u_texture, q, 0);
    return t.rgb * t.rgb * (t.a * t.a * u_envParams.y);
}



highp vec3 skyPanorama(in highp vec3 d) {
    ivec2 size = textureSize(u_texture, 0);
    highp float u = 0.5 - atan(d.x, d.z) / 6.28318530718;
    highp float v = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265359;
    highp vec2 f = vec2(u * float(size.x), v * float(size.y)) - 0.5;
    ivec2 i = ivec2(floor(f));
    highp vec2 t = f - floor(f);
    return mix(mix(skyTexel(i, size), skyTexel(i + ivec2(1, 0), size), t.x),
               mix(skyTexel(i + ivec2(0, 1), size), skyTexel(i + ivec2(1, 1), size), t.x), t.y);
}
#endif

void main() {
#if defined(ES_SKY_CLEAR)
    fragColor = u_heightFogClear;
#elif defined(ES_SKY_PANORAMA)
    fragColor = vec4(skyPanorama(envDirection(-viewDirection(v_worldPos))), 1.0);
#else


    fragColor = vec4(envSampleMip(-viewDirection(v_worldPos), 0.0), 1.0);
#endif
}
#pragma end

#pragma vertex wgsl
struct VSIn {
    @location(0) a_position : vec3f,
};
struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_worldPos : vec3f,
};

@vertex fn vs_main(v : VSIn) -> VSOut {
    var out : VSOut;
#ifdef ES_SKY_CLEAR
    out.pos = vec4f(v.a_position.xy, 0.9999995, 1.0);
#else
    out.pos = frame.projection * vec4f(v.a_position, 1.0);
#endif
    out.v_worldPos = v.a_position;

    out.pos.y = -out.pos.y;
    return out;
}
#pragma end

#pragma fragment wgsl




@group(1) @binding(0) var t0 : texture_2d<f32>;
@group(1) @binding(8) var s0 : sampler;
@group(1) @binding(3) var t3 : texture_2d<f32>;
@group(1) @binding(11) var s3 : sampler;

@group(1) @binding(7) var t7 : texture_2d<f32>;
@group(1) @binding(15) var s7 : sampler;




struct VSOut {
    @builtin(position) pos : vec4f,
    @location(0) v_worldPos : vec3f,
};

#ifdef ES_SKY_PANORAMA
fn skyTexel(p : vec2i, size : vec2i) -> vec3f {
    let q = vec2i(((p.x % size.x) + size.x) % size.x, clamp(p.y, 0, size.y - 1));
    let t = textureLoad(t0, q, 0);
    return t.rgb * t.rgb * (t.a * t.a * lc.u_envParams.y);
}

fn skyPanorama(d : vec3f) -> vec3f {
    let size = vec2i(textureDimensions(t0, 0));
    let u = 0.5 - atan2(d.x, d.z) / 6.28318530718;
    let v = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265359;
    let f = vec2f(u * f32(size.x), v * f32(size.y)) - 0.5;
    let i = vec2i(floor(f));
    let t = f - floor(f);
    return mix(mix(skyTexel(i, size), skyTexel(i + vec2i(1, 0), size), t.x),
               mix(skyTexel(i + vec2i(0, 1), size), skyTexel(i + vec2i(1, 1), size), t.x), t.y);
}
#endif

@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
#if defined(ES_SKY_CLEAR)
    return frame.heightFogClear;
#elif defined(ES_SKY_PANORAMA)
    return vec4f(skyPanorama(envDirection(-viewDirection(v.v_worldPos))), 1.0);
#else
    return vec4f(envSampleMip(-viewDirection(v.v_worldPos), 0.0), 1.0);
#endif
}
#pragma end
)esshader";

}  // namespace esengine::ShaderEmbeds
