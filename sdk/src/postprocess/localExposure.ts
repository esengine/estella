// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    localExposure.ts
 * @brief   Local exposure: each part of the picture exposed for itself, so a room and the window in it are both seen.
 * @details One exposure for the whole frame has to choose between a dark room and the bright patch the sun lays in it. This
 *          splits the log of the luminance in two: a base, how bright the surroundings of a pixel are, and the detail, how the pixel
 *          differs from them. The base is pulled toward middle grey (highlights and shadows each by a contrast of their own) and the
 *          detail is put back whole, so the room comes up and the patch comes down while an edge inside either keeps its contrast.
 *
 *          The base is the picture's log luminance at an eighth of its size, blurred with a filter that stops at an edge (a
 *          bilateral one: a neighbour counts by how near it is and by how like it is in brightness). A plain blur would spread a
 *          window's brightness over the wall beside it and the wall would be darkened in a band along the frame: a halo. The last
 *          pass reads the base for its own pixel the same way, from the four texels round it that are like the pixel.
 *
 *          It works on scene light, so it belongs before the tone mapping and after an auto exposure, whose middle grey it pulls
 *          toward. Limits worth knowing: lifting a shadow lifts its noise with it, and what bloom adds after this is not compressed.
 */
import type { ShaderHandle } from '../render/material';
import { Material } from '../render/material';
import { SCENE_FULL_COVERAGE_ALPHA } from '../render/shaderLib';
import { EXPOSURE_COVERAGE_GLSL, EXPOSURE_GAIN_GLSL, EXPOSURE_LUMINANCE_GLSL, EXPOSURE_SKY_LAYER_GLSL,
    EXPOSURE_SKY_LAYER_PARAMS, FIT_HDR_TARGET_GLSL, SCENE_ALPHA_COVERAGE_PARAM } from './sources/shared';

/** A log luminance in two channels of any target, 16 bits of it: the stops from -12 to 16 over the two. */
const LOCAL_EXPOSURE_LOG_GLSL = `
const float LOCAL_LOG_MIN = -12.0;
const float LOCAL_LOG_SPAN = 28.0;
// The largest valid log packs to (1, 0), leaving this code for an uncovered cell.
const vec2 LOCAL_LOG_EMPTY = vec2(1.0);

bool hasLocalLog(vec2 packed) {
    return any(lessThan(packed, LOCAL_LOG_EMPTY));
}

vec2 packLocalLog(float stops) {
    float v = clamp((stops - LOCAL_LOG_MIN) / LOCAL_LOG_SPAN, 0.0, 1.0) * 255.0;
    return vec2(floor(v) / 255.0, fract(v));
}

float unpackLocalLog(vec2 p) {
    return (floor(p.x * 255.0 + 0.5) + p.y) / 255.0 * LOCAL_LOG_SPAN + LOCAL_LOG_MIN;
}

float localLog(float luminance) {
    return log2(max(luminance, exp2(LOCAL_LOG_MIN)));
}
`;

export const localExposurePasses = {
    /**
     * Pass 1 of 4: the log luminance of each block of the picture, at an eighth of its size. The mean of the logs, so a small lamp in a
     * block does not decide it. Written twice: rg is blurred by the next two passes, ba stays as it is and tells them where the edges are.
     * Measure and apply read depth only to separate sky and geometry coverage, which uses the same clear value in either encoding.
     */
    createLocalExposureMeasure(): ShaderHandle {
        const source = `#pragma shader "PP Local Exposure Measure"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_passSize vec4 default(1,1,0,0)
${SCENE_ALPHA_COVERAGE_PARAM}
${EXPOSURE_SKY_LAYER_PARAMS}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${LOCAL_EXPOSURE_LOG_GLSL}
${EXPOSURE_COVERAGE_GLSL}
${EXPOSURE_LUMINANCE_GLSL}
${EXPOSURE_SKY_LAYER_GLSL}

void main() {
    ivec2 sourceSize = textureSize(u_texture, 0);
    bool hasSkyLayers = u_hasSkySource > 0.5;
    bool alignedLayers = hasSkyLayers && all(equal(sourceSize, textureSize(u_skySource, 0)));
    vec2 cell = floor(v_texCoord * u_passSize.xy);
    vec2 low = cell * vec2(sourceSize) / u_passSize.xy;
    vec2 high = (cell + 1.0) * vec2(sourceSize) / u_passSize.xy;
    ivec2 end = min(ivec2(ceil(high)), sourceSize);
    float sum = 0.0;
    float weight = 0.0;
    // A filtered read spreads a tiny highlight into its dark neighbours before the log.
    // Measure each pixel first and count only its overlap when a block starts or ends between pixels.
    for (int y = int(low.y); y < end.y; ++y) {
        float h = min(high.y, float(y + 1)) - max(low.y, float(y));
        for (int x = int(low.x); x < end.x; ++x) {
            vec4 sampleColor = texelFetch(u_texture, ivec2(x, y), 0);
            float area = (min(high.x, float(x + 1)) - max(low.x, float(x))) * h;
            if (hasSkyLayers && sampleColor.a >= ${SCENE_FULL_COVERAGE_ALPHA}) {
                vec2 uv = (vec2(float(x), float(y)) + 0.5) / vec2(sourceSize);
                vec4 surface;
                if (alignedLayers) surface = texelFetch(u_skySource, ivec2(x, y), 0);
                else surface = textureLod(u_skySource, uv, 0.0);
                if (exposureSkyMix(uv, surface.a)) {
                    vec3 sky = max(sampleColor.rgb - surface.rgb, vec3(0.0));
                    float foregroundLog = localLog(exposureLuminance(surface.rgb / surface.a));
                    float skyLog = localLog(exposureLuminance(sky / (1.0 - surface.a)));
                    sum += mix(skyLog, foregroundLog, surface.a) * area;
                    weight += area;
                    continue;
                }
            }
            float coverage = exposureCoverage(sampleColor.a);
            float luminance = exposureLuminance(sampleColor.rgb / coverage);
            // As in average exposure, opaque black is a shadow and empty transparent black is not a sample.
            if (sampleColor.a <= 0.0 && luminance <= 0.0) continue;
            sum += localLog(luminance) * area * coverage;
            weight += area * coverage;
        }
    }
    vec2 packed = weight > 0.0 ? packLocalLog(sum / weight) : LOCAL_LOG_EMPTY;
    fragColor = vec4(packed, packed);
}
#pragma end

`;
        return Material.compileShader(source);
    },

    /**
     * Passes 2 and 3 of 4: the base, blurred along one axis. A neighbour counts by its distance and by how near its own block's
     * brightness (ba, never blurred) is to this one's, within `u_edge` stops: the blur runs along a wall and stops at the window.
     */
    createLocalExposureBlur(axis: 0 | 1): ShaderHandle {
        const dir = axis === 0 ? 'ivec2(1, 0)' : 'ivec2(0, 1)';
        const source = `#pragma shader "PP Local Exposure Blur ${axis.toFixed(0)}"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_radius float default(0.12) range(0.02,0.5)
#pragma param u_edge float default(0.5) range(0.1,8)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

${LOCAL_EXPOSURE_LOG_GLSL}

void main() {
    ivec2 size = textureSize(u_texture, 0);
    ivec2 t = clamp(ivec2(v_texCoord * vec2(size)), ivec2(0), size - 1);
    vec4 centre = texelFetch(u_texture, t, 0);
    if (!hasLocalLog(centre.ba)) { fragColor = centre; return; }
    float guide = unpackLocalLog(centre.ba);
    // The reach is a share of the picture's height, so the look does not change with its size. Seventeen reads span it.
    float stride = max(u_radius * float(size.y) / 8.0, 1.0);
    float sum = 0.0;
    float weight = 0.0;
    for (int k = -8; k <= 8; ++k) {
        ivec2 p = clamp(t + ${dir} * int(floor(float(k) * stride + 0.5)), ivec2(0), size - 1);
        vec4 s = texelFetch(u_texture, p, 0);
        if (!hasLocalLog(s.ba)) continue;
        float near = float(k) / 3.2;
        float like = (unpackLocalLog(s.ba) - guide) / max(u_edge, 0.1);
        float w = exp(-0.5 * (near * near + like * like));
        sum += unpackLocalLog(s.rg) * w;
        weight += w;
    }
    fragColor = vec4(packLocalLog(sum / weight), centre.ba);
}
#pragma end

`;
        return Material.compileShader(source);
    },

    /**
     * Pass 4 of 4: the scene, each pixel scaled by what its surroundings ask. The base for the pixel is read from the four texels round
     * it, each counted by how like the pixel its block is, so a pixel beside an edge takes the base of its own side.
     */
    createLocalExposureApply(): ShaderHandle {
        const source = `#pragma shader "PP Local Exposure Apply"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_highlightContrast float default(0.65) range(0,1)
#pragma param u_shadowContrast float default(0.65) range(0,1)
#pragma param u_detail float default(1) range(0,2)
#pragma param u_middle float default(0) range(-4,4)
#pragma param u_edge float default(0.5) range(0.1,8)
${SCENE_ALPHA_COVERAGE_PARAM}
${EXPOSURE_SKY_LAYER_PARAMS}
#pragma param u_skyGeometryOnly float default(0) ui(hidden)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${LOCAL_EXPOSURE_LOG_GLSL}
${EXPOSURE_COVERAGE_GLSL}
${EXPOSURE_LUMINANCE_GLSL}
${EXPOSURE_SKY_LAYER_GLSL}
${EXPOSURE_GAIN_GLSL}
${FIT_HDR_TARGET_GLSL}

vec3 exposeLocal(vec3 colour, float coverage) {
    float own = localLog(exposureLuminance(colour / coverage));
    ivec2 size = textureSize(u_texture, 0);
    vec2 q = v_texCoord * vec2(size) - 0.5;
    ivec2 q0 = ivec2(floor(q));
    vec2 f = q - floor(q);
    float sum = 0.0;
    float weight = 0.0;
    for (int k = 0; k < 4; ++k) {
        ivec2 o = ivec2(k & 1, k >> 1);
        vec4 s = texelFetch(u_texture, clamp(q0 + o, ivec2(0), size - 1), 0);
        if (!hasLocalLog(s.ba)) continue;
        float across = (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y);
        float like = (unpackLocalLog(s.ba) - own) / max(u_edge, 0.1);
        float w = across * exp(-0.5 * like * like);
        sum += unpackLocalLog(s.rg) * w;
        weight += w;
    }
    // Thin silhouettes can be absent from all four guide cells. Fade to the pixel's
    // luminance when less than one percent of the footprint supports the guide.
    float base = mix(own, sum / max(weight, 1e-6), smoothstep(0.0, 0.01, weight));
    // Middle grey is where an auto exposure put the picture's mean; the base is pulled toward it, the detail rides on top.
    float middle = log2(0.18) + u_middle;
    float away = base - middle;
    float pulled = middle + away * (away > 0.0 ? u_highlightContrast : u_shadowContrast);
    float gain = exp2(pulled - base + (own - base) * (u_detail - 1.0));
    return applyExposureGain(colour, coverage, gain);
}

void main() {
    vec4 scene = texture(u_sceneTexture, v_texCoord);
    vec4 surface;
    vec3 sky;
    bool keepSurface = u_skyGeometryOnly > 0.5;
    if (exposureSkyLayers(v_texCoord, scene, surface, sky)) {
        // Give each part of the silhouette the same guide it would read on
        // its own side of the edge, then combine the two exposed colours.
        vec3 foreground = exposeLocal(surface.rgb, surface.a);
        vec3 combined = foreground + exposeLocal(sky, 1.0 - surface.a);
        float scale = esHDRTargetScale(combined);
        fragColor = keepSurface ? vec4(foreground * scale, surface.a) : vec4(combined * scale, scene.a);
        return;
    }
    fragColor = keepSurface ? surface : vec4(esFitHDRTarget(exposeLocal(scene.rgb, exposureCoverage(scene.a))), scene.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
};
