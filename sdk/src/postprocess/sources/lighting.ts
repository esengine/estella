// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    lighting.ts
 * @brief   The shader sources of the ambient occlusion, reflections, global illumination, exposure, depth of field and temporal anti-aliasing, installed by a package that uses one of them.
 */
import type { ShaderHandle } from '../../render/material';
import { Material } from '../../render/material';
import { registerEffectSources } from '../effectSources';
import { GTAO_AO_ESTIMATOR, GTAO_AO_PARAMS, gtaoPasses } from '../gtao';
import { subsurfacePasses } from '../subsurface';
import { BLUE_NOISE_GLSL, BLUE_NOISE_PARAMS } from '../blueNoise';
import { localExposurePasses } from '../localExposure';
import { voxelGIFallback } from '../voxelGIFallback';
import { froxelFogPasses } from '../froxelFog';
import { SSR_DEPTH_LEVELS } from '../ssrPyramid';
import { ADDITIVE_SKY_LAYER_GLSL, SKY_GEOMETRY_PASS_PARAMS, AO_GRID_GLSL, EXPOSURE_COVERAGE_GLSL, EXPOSURE_GAIN_GLSL, EXPOSURE_LUMINANCE_GLSL, EXPOSURE_SKY_LAYER_GLSL,
    EXPOSURE_SKY_LAYER_PARAMS, FIT_HDR_TARGET_GLSL, SCENE_ALPHA_COVERAGE_PARAM,
    SSAO_GLSL, BASIN_GLSL, WET_SURFACE_GLSL, WET_SURFACE_PHASE_PARAMS, GBUFFER_GLSL, ENV_GLSL, OBJECT_MOTION_DEPTH_GLSL,
    SKY_SUN_HORIZON_PARAMS, SKY_SUN_HORIZON_GLSL, RAY_START_GLSL } from './shared';
import { IGN_GLSL, SCENE_FULL_COVERAGE_ALPHA } from '../../render/shaderLib';
import { qualityUniformMax, qualityUniformParam } from '../qualityParams';
import { SKY_SUN_RADIUS_DEGREES } from '../skyEnvironment';
import { PUDDLE_NOISE } from '../surfaceNoise';

// Both passes measure the same focal plane. Perspective uses axial depth;
// orthographic views keep the camera plane at the middle of the depth range.
const DOF_FOCUS_DEPTH_GLSL = `float dofFocusDepth(ivec2 texel, ivec2 size, float depth) {
    vec2 uv = uvOfTexel(texel, size);
    if (u_camera.w > 0.5) return sceneViewDepth(uv, depth);
    return length(worldFromDepth(uv, depth) - worldFromDepth(uv, 0.5));
}`;

const TEMPORAL_COVERAGE_PARAMS = `#pragma param u_hasResolvedCoverage float default(0) ui(hidden)
#pragma param u_sceneCoverageSource texture default(black)`;

const TEMPORAL_REPROJECT_GLSL = `float temporalCoverage(vec2 uv) {
    return u_hasResolvedCoverage > 0.5 ? textureLod(u_sceneCoverageSource, uv, 0.0).a : 1.0;
}

float temporalCoverageWeight(vec2 uv, float center) {
    // Keep the clip range on the visible layer. Across a silhouette, a quarter
    // change in coverage is already an entire sample of a four-sample resolve.
    return max(1.0 - 4.0 * abs(temporalCoverage(uv) - center), 0.0);
}

vec4 temporalPreviousClip(vec2 uv, float depth) {
    mat4 previous = mat4(u_prevViewProjection0, u_prevViewProjection1, u_prevViewProjection2, u_prevViewProjection3);
    if (u_camera.w > 0.5 && depth >= 1.0) {
        ivec2 size = textureSize(u_sceneCoverageSource, 0);
        // The original coverage can identify a blended surface without a depth write.
        if (u_hasResolvedCoverage <= 0.5 || texelFetch(u_sceneCoverageSource, screenTexel(uv, size), 0).a == 0.0) {
            // Sky history follows a direction at infinity. Camera translation and the far plane cannot move it.
            return previous * vec4(perspectiveRayPerViewDepth(uv), 0.0);
        }
    }
    return previous * vec4(worldFromDepth(uv, depth), 1.0);
}`;

// The reduction stores weighted log luminance, from the shadow floor through the largest half-float scene colour.
const AUTO_EXPOSURE_METER_RANGE_GLSL = `const float EXPOSURE_LOG_MIN = -12.0;
const float EXPOSURE_LOG_SPAN = 28.0;
`;

// Store one EV in three byte channels so each step survives the feedback target's rounding.
// Recover the byte values on both UNORM8 and half-float targets before combining them.
const AUTO_EXPOSURE_HISTORY_GLSL = `
const float EXPOSURE_CODE_MAX = 16777215.0;

vec3 encodeExposureEV(float ev) {
    uint code = uint(round(clamp((ev + 10.0) / 20.0, 0.0, 1.0) * EXPOSURE_CODE_MAX));
    return vec3(float(code >> 16u), float((code >> 8u) & 255u), float(code & 255u)) / 255.0;
}

float decodeExposureEV(vec3 channels) {
    vec3 bytes = round(channels * 255.0);
    return dot(bytes, vec3(65536.0, 256.0, 1.0)) * (20.0 / EXPOSURE_CODE_MAX) - 10.0;
}
`;

const SSAO_AO_PARAMS = `#pragma param u_radius float default(60) range(0.01,400)
#pragma param u_intensity float default(1) range(0,2)
#pragma param u_bias float default(0.12) range(0,0.6)
#pragma param u_power float default(1.6) range(0.5,4)
#pragma param u_aoSamples float default(12) range(1,12)`;

const SSAO_AO_ESTIMATOR = `const int SSAO_SAMPLES_MAX = 12;
const float TAU = 6.28318530718;

float estimateAO(ivec2 c, ivec2 size, float d, vec2 cuv, vec3 P) {
    // The NEARER neighbour on each axis. Across a silhouette the far side is a
    // different surface, and a centred derivative would average the two into a
    // normal facing neither — the smeared ring a naive reconstruction leaves.
    float dl = depthAt(c + ivec2(-1, 0), size);
    float dr = depthAt(c + ivec2( 1, 0), size);
    float dd = depthAt(c + ivec2(0, -1), size);
    float du = depthAt(c + ivec2(0,  1), size);
    vec3 ax = abs(screenDepthDelta(dr, d)) < abs(screenDepthDelta(dl, d)) ? worldAt(c + ivec2(1, 0), size) - P
                                        : P - worldAt(c + ivec2(-1, 0), size);
    vec3 ay = abs(screenDepthDelta(du, d)) < abs(screenDepthDelta(dd, d)) ? worldAt(c + ivec2(0, 1), size) - P
                                        : P - worldAt(c + ivec2(0, -1), size);
    vec3 N = normalize(cross(ax, ay));
    // Which side each pick came from decides the sign of the cross; the camera
    // settles it, because a visible surface faces the eye.
    if (dot(N, viewDirection(P)) < 0.0) N = -N;

    // A world radius spans different pixel counts near and far. One texel step
    // un-projected AT THIS DEPTH measures that scale without a projection matrix
    // or a neighbour's geometry. The ceiling is the bandwidth budget.
    float worldPerTexel = max(length(worldFromDepth(cuv + vec2(1.0 / float(size.x), 0.0), d) - P), 1e-6);
    float radiusTexels = clamp(u_radius / worldPerTexel, 2.0, 96.0);
    // A surface too far off for this pass to measure is left open, faded out and not cut. Two things say so. Its radius is under a texel or two: its
    // samples are then the texels beside it, where the radius was clamped up to a size it was never asked for. And one step of the depth buffer there
    // is longer than the bias that keeps a flat surface from shading itself: the samples then vote occluded at random, differently each frame, and
    // the surface boils (a planet seen from space, whose near face is still a few texels to the radius).
    float depthStep = length(worldFromDepth(cuv, min(d + 1.0 / 16777216.0, 1.0)) - P);
    float reach = smoothstep(1.0, 2.5, u_radius / worldPerTexel) * (1.0 - smoothstep(0.25, 1.0, depthStep / max(u_bias * u_radius, 1e-6)));
    if (reach <= 0.0) return 1.0;

    // A 4x4 rotation scrambled by a factor coprime to 16, so the blur averages a
    // pattern and not a band. Keyed to THIS pass's pixel — c counts full-res
    // texels, and raw it would give a half-res pass every other phase.
    ivec2 rp = c / 2;
    int idx = ((rp.x & 3) * 4 + (rp.y & 3)) * 7;
    float rot = float(idx - (idx / 16) * 16) * (TAU / 16.0);

    // Every sample votes equally: the result is the fraction of the
    // neighbourhood closed off. Weighting near taps louder is the tempting
    // mistake — they land back on this surface and would vote OPEN loudest.
    float occl = 0.0;
    float samples = clamp(floor(u_aoSamples + 0.5), 1.0, float(SSAO_SAMPLES_MAX));
    for (int i = 0; i < SSAO_SAMPLES_MAX; ++i) {
        if (float(i) >= samples) break;
        float a = (float(i) + 0.5) / samples;
        float ang = a * 7.0 * TAU + rot;
        vec2 off = vec2(cos(ang), sin(ang)) * (a * radiusTexels);
        ivec2 st = c + ivec2(floor(off + 0.5));
        float ds = depthAt(st, size);
        // Sky: nothing in that direction, so it votes OPEN by contributing
        // nothing. This is what lightens the top of a wall toward its edge.
        if (ds >= 1.0) continue;

        // Measured in radii, so the estimator keeps its shape when the radius
        // changes and u_bias keeps one meaning.
        vec3 u = (worldAt(st, size) - P) / max(u_radius, 1e-4);
        float uu = dot(u, u);
        // Elevation above the tangent plane, less the bias that stops a flat
        // surface from occluding itself into grey.
        float sinE = dot(u, N) / max(sqrt(uu), 1e-6);
        // Beyond the radius a sample is a different surface, not an occluder:
        // this is what stops a silhouette haloing what is behind it. Faded, not
        // cut, or the term pops as geometry crosses the edge under camera motion.
        float range = 1.0 - smoothstep(0.6, 1.0, uu);
        occl += max(sinE - u_bias, 0.0) * range;
    }

    float ao = 1.0 - clamp(occl / samples * u_intensity, 0.0, 1.0) * reach;
    return pow(ao, u_power);
}`;

/** The GLSL every SSR pass shares: its stepping constants, its noise and the screen position of a world point. */
const SSR_GLSL = `
/// The most cells a ray visits in the depth pyramid: the SSR Steps setting's most.
const int SSR_STEPS_MAX = 96;

/// Interleaved gradient noise: a different start offset per pixel, so the stepping
/// bands dissolve into noise that a temporal pass then averages away.
${IGN_GLSL}
/// The screen uv a world point lands on, and whether it is in front of the camera.
vec3 project(vec3 P) {
    vec4 c = u_projection * vec4(P, 1.0);
    return vec3(c.xy / max(c.w, 1e-6) * 0.5 + 0.5, c.w);
}
/// The roughest surface a ray is traced from; past it the environment answers alone.
const float SSR_TRACE_ROUGHNESS = 0.5;
/// Which frame this is, for noise that moves on from one frame to the next: the time, at sixty a second. A paused game holds it.
float ssrFrame() { return mod(floor(u_time.x * 60.0), 64.0); }`;


/**
 * A window depth kept in a target to the depth buffer's own 24 bits: rounded DOWN to a 24-bit step (toward the eye, so a cell's nearest
 * is never put behind what it covers) and laid in three channels of eight bits each, as so many 255ths. A half-float target and an
 * 8-bit one (a device with no float targets) both hand the eight bits back exactly.
 */
const SSR_DEPTH_CODE_GLSL = `
vec4 encodePyramidDepth(float d) {
    float q = min(floor(clamp(d, 0.0, 1.0) * 16777216.0), 16777215.0);
    float high = floor(q / 65536.0);
    float rest = q - high * 65536.0;
    float mid = floor(rest / 256.0);
    return vec4(high, mid, rest - mid * 256.0, 255.0) / 255.0;
}
float decodePyramidDepth(vec4 e) {
    vec3 b = floor(e.rgb * 255.0 + 0.5);
    return (b.r * 65536.0 + b.g * 256.0 + b.b) / 16777216.0;
}`;

/**
 * Where each level of the SSR's depth pyramid lies in the one texture the trace reads (a pass's shader has only so many texture units,
 * and on WebGPU the trace's own fill them): level k is ceil(depth size / 2^k) cells, the first at the corner, each after it stacked
 * beside it, as a mip chain is laid out in one image. The depth's own size sets it all, so the pass that lays the levels out and the
 * trace that reads them agree whatever size the passes before were drawn at.
 */
const SSR_PYRAMID_LAYOUT_GLSL = `
ivec2 pyramidLevelSize(ivec2 base, int level) {
    int s = int(exp2(float(level)) + 0.5);
    return max((base + ivec2(s - 1)) / s, ivec2(1));
}
ivec2 pyramidLevelOrigin(ivec2 base, int level) {
    if (level <= 1) return ivec2(0);
    int y = 0;
    for (int k = 2; k < ${SSR_DEPTH_LEVELS}; ++k) {
        if (k >= level) break;
        y += pyramidLevelSize(base, k).y;
    }
    return ivec2(pyramidLevelSize(base, 1).x, y);
}`;

/** The trace's reading of the depth pyramid: level 0 is the depth itself, each level after it a part of the pyramid's one texture. */
const SSR_PYRAMID_GLSL = `${SSR_DEPTH_CODE_GLSL}
${SSR_PYRAMID_LAYOUT_GLSL}
ivec2 pyramidSize(int level) {
    ivec2 base = textureSize(u_sceneDepth, 0);
    return level <= 0 ? base : pyramidLevelSize(base, level);
}
float pyramidDepth(int level, ivec2 cell) {
    if (level <= 0) return texelFetch(u_sceneDepth, cell, 0).r;
    ivec2 at = pyramidLevelOrigin(textureSize(u_sceneDepth, 0), level) + cell;
    // Past the texture (a depth larger than the picture the pass was sized by): nothing known, so as near as can be, and the ray looks closer.
    if (any(greaterThanEqual(at, textureSize(u_pass_ssr_depth, 0)))) return 0.0;
    return decodePyramidDepth(texelFetch(u_pass_ssr_depth, at, 0));
}`;

/**
 * The SSR's depth pyramid laid out in one texture (see SSR_PYRAMID_LAYOUT_GLSL): each cell the nearest of the level's own pass over the
 * part of the screen the cell covers, every texel that span touches taken, so nothing is put behind what it covers.
 */
function ssrDepthAtlas(): ShaderHandle {
    const levels = Array.from({ length: SSR_DEPTH_LEVELS }, (_, i) => i + 1);
    const source = `#pragma shader "PP SSR depth pyramid atlas"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma highprecision
${levels.map((k) => `#pragma param u_pass_ssr_depth${k} texture default(black) texel(data)`).join('\n')}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;
${SSR_DEPTH_CODE_GLSL}
${SSR_PYRAMID_LAYOUT_GLSL}

ivec2 levelTextureSize(int level) {
${levels.slice(0, -1).map((k) => `    if (level == ${k}) return textureSize(u_pass_ssr_depth${k}, 0);`).join('\n')}
    return textureSize(u_pass_ssr_depth${SSR_DEPTH_LEVELS}, 0);
}
float levelTexel(int level, ivec2 t) {
    vec4 e = texelFetch(u_pass_ssr_depth${SSR_DEPTH_LEVELS}, t, 0);
${levels.slice(0, -1).map((k) => `    if (level == ${k}) e = texelFetch(u_pass_ssr_depth${k}, t, 0);`).join('\n')}
    return decodePyramidDepth(e);
}

void main() {
    ivec2 base = textureSize(u_sceneDepth, 0);
    vec2 texel = abs(vec2(dFdx(v_texCoord.x), dFdy(v_texCoord.y)));
    ivec2 t = ivec2(floor(v_texCoord / texel));
    int level = 0;
    ivec2 cell = ivec2(0), cells = ivec2(1);
    for (int k = 1; k <= ${SSR_DEPTH_LEVELS}; ++k) {
        ivec2 o = pyramidLevelOrigin(base, k), s = pyramidLevelSize(base, k);
        if (all(greaterThanEqual(t, o)) && all(lessThan(t, o + s))) { level = k; cell = t - o; cells = s; break; }
    }
    if (level == 0) { fragColor = encodePyramidDepth(0.0); return; }
    ivec2 size = levelTextureSize(level);
    vec2 from = vec2(cell) / vec2(cells), to = vec2(cell + 1) / vec2(cells);
    ivec2 lo = clamp(ivec2(floor(from * vec2(size) + 1e-3)), ivec2(0), size - 1);
    ivec2 hi = clamp(ivec2(ceil(to * vec2(size) - 1e-3)) - 1, lo, size - 1);
    float nearest = 1.0;
    for (int y = 0; y < 4; ++y) {
        if (lo.y + y > hi.y) break;
        for (int x = 0; x < 4; ++x) {
            if (lo.x + x > hi.x) break;
            nearest = min(nearest, levelTexel(level, ivec2(lo.x + x, lo.y + y)));
        }
    }
    fragColor = encodePyramidDepth(nearest);
}
#pragma end
`;
    return Material.compileShader(source);
}

/**
 * One level of the SSR's depth pyramid: in each texel the NEAREST depth over the part of the screen it covers, from the depth itself
 * (the first level) or the level before (each one after). Every texel of the level below that the texel's span touches is taken, so a
 * level whose size is not exactly half still never puts a cell's nearest behind anything in it, which is all a ray skipping it asks.
 * Both depth encodings sort from near to far, so reduction keeps the encoded values until the trace reads them.
 */
function ssrDepthLevel(first: boolean): ShaderHandle {
    const source = `#pragma shader "PP SSR depth pyramid ${first ? 'first' : 'next'}"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma highprecision

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform highp sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;
${SSR_DEPTH_CODE_GLSL}

float below(ivec2 t) {
${first ? '    return texelFetch(u_sceneDepth, t, 0).r;' : '    return decodePyramidDepth(texelFetch(u_texture, t, 0));'}
}

void main() {
    ivec2 size = textureSize(${first ? 'u_sceneDepth' : 'u_texture'}, 0);
    // The span of this texel, in the uv that runs up the screen on both backends; its size from how fast the uv changes across it.
    vec2 span = 0.5 * abs(vec2(dFdx(v_texCoord.x), dFdy(v_texCoord.y)));
    ivec2 lo = clamp(ivec2(floor((v_texCoord - span) * vec2(size) + 1e-3)), ivec2(0), size - 1);
    ivec2 hi = clamp(ivec2(ceil((v_texCoord + span) * vec2(size) - 1e-3)) - 1, lo, size - 1);
    float nearest = 1.0;
    for (int y = 0; y < 4; ++y) {
        if (lo.y + y > hi.y) break;
        for (int x = 0; x < 4; ++x) {
            if (lo.x + x > hi.x) break;
            nearest = min(nearest, below(ivec2(lo.x + x, lo.y + y)));
        }
    }
    fragColor = encodePyramidDepth(nearest);
}
#pragma end
`;
    return Material.compileShader(source);
}

/** The params every SSR pass declares (a multi-pass effect hands each pass the ones it declares). */
const SSR_PARAMS = `#pragma param u_intensity float default(1) range(0,2)
#pragma param u_maxDistance float default(20000) range(10,100000)
#pragma param u_thickness float default(12) range(1,200)
#pragma param u_floorBias float default(0) range(0,1)
#pragma param u_puddles float default(0) range(0,1)
#pragma param u_puddleScale float default(${PUDDLE_NOISE.defaultSize}) range(40,2000)
${WET_SURFACE_PHASE_PARAMS}
#pragma param u_maxRoughness float default(0.75) range(0.05,1)
#pragma param u_wetness float default(0) range(0,1)
#pragma param u_skyReflection float default(1) range(0,1)
// How wet the ground about the eye has got and where its pools stand (wetGround.ts): the map, its low corner, side (0: none) and the
// world units a metre.
#pragma param u_wetMap texture default(black) texel(data)
#pragma param u_wetMapX float default(0) range(-1000000000,1000000000)
#pragma param u_wetMapZ float default(0) range(-1000000000,1000000000)
#pragma param u_wetMapSize float default(0) range(0,1000000000)
#pragma param u_wetMapMetre float default(100) range(0.01,1000000)
// The frame's light block: the environment's numbers and the reflection probes' boxes, what a ray that finds nothing falls back to.
#pragma lights
#pragma param u_environment texture default(black)
#pragma param u_coverActive float default(0) range(0,1)
#pragma param u_coverRange float default(3000) range(10,30000)
#pragma param u_coverBias float default(40) range(0,500)
#pragma param u_coverMatrix0 color default(1,0,0,0)
#pragma param u_coverMatrix1 color default(0,1,0,0)
#pragma param u_coverMatrix2 color default(0,0,1,0)
#pragma param u_coverMatrix3 color default(0,0,0,1)
#pragma param u_rainCover texture default(white)
#pragma param u_ssrSteps float default(96) range(1,96)
#pragma gbuffer`;

/** What the passes share past the params: reading what the ray met, the environment, the rain's shelter, and the surface itself. */
const SSR_HELPERS = `struct HitSurface { ivec2 texel; float depth; vec2 uv; vec3 at; float reachPerTexelSquared; };

bool onHitSurface(HitSurface hit, ivec2 texel, ivec2 depthSize) {
    float depth = depthAt(texel, depthSize);
    if (depth >= 1.0) return false;
    if (depth == hit.depth) return true;
    vec3 separation = worldFromDepth(hit.uv, depth) - hit.at;
    vec2 offset = vec2(texel - hit.texel);
    return dot(separation, separation) <= hit.reachPerTexelSquared * max(dot(offset, offset), 1.0);
}

bool insideHitSurface(HitSurface hit, ivec2 texel, ivec2 depthSize) {
    ivec2 last = depthSize - ivec2(1);
    return onHitSurface(hit, clamp(texel + ivec2(1, 0), ivec2(0), last), depthSize)
        && onHitSurface(hit, clamp(texel - ivec2(1, 0), ivec2(0), last), depthSize)
        && onHitSurface(hit, clamp(texel + ivec2(0, 1), ivec2(0), last), depthSize)
        && onHitSurface(hit, clamp(texel - ivec2(0, 1), ivec2(0), last), depthSize);
}

vec4 gatherReflection(HitSurface hit, vec2 hitUv, ivec2 depthSize, float blur, bool interiorOnly, out bool crossed) {
    ivec2 colourSize = textureSize(u_sceneTexture, 0);
    vec2 hitColourTexel = hitUv * vec2(colourSize) - 0.5;
    const vec2 offsets[5] = vec2[5](vec2(0.0), vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0));
    vec3 sum = vec3(0.0);
    float total = 0.0;
    crossed = false;
    for (int i = 0; i < 5; ++i) {
        vec2 at = hitColourTexel + offsets[i] * blur;
        ivec2 base = ivec2(floor(at));
        vec2 blend = fract(at);
        for (int j = 0; j < 4; ++j) {
            ivec2 o = ivec2(j & 1, j >> 1);
            ivec2 t = clamp(base + o, ivec2(0), colourSize - ivec2(1));
            ivec2 sampleDepthTexel = screenTexel(uvOfTexel(t, colourSize), depthSize);
            if (!onHitSurface(hit, sampleDepthTexel, depthSize)) {
                crossed = true;
                continue;
            }
            if (interiorOnly && !insideHitSurface(hit, sampleDepthTexel, depthSize)) continue;
            float w = (o.x == 1 ? blend.x : 1.0 - blend.x) * (o.y == 1 ? blend.y : 1.0 - blend.y);
            w *= i == 0 ? 0.4 : 0.15;
            sum += texelFetch(u_sceneTexture, t, 0).rgb * w;
            total += w;
        }
    }
    return total > 1e-5 ? vec4(sum / total, 1.0) : vec4(0.0);
}

vec4 reflectionColour(vec2 hitUv, ivec2 depthSize, float blur) {
    ivec2 hitTexel = screenTexel(hitUv, depthSize);
    float hitDepth = depthAt(hitTexel, depthSize);
    vec2 depthUv = uvOfTexel(hitTexel, depthSize);
    vec3 surface = worldFromDepth(depthUv, hitDepth);
    vec3 footprint = worldFromDepth(depthUv + 1.0 / vec2(depthSize), hitDepth) - surface;
    HitSurface hit = HitSurface(hitTexel, hitDepth, depthUv, surface, 4.0 * max(dot(footprint, footprint), 1e-12));
    bool crossed;
    vec4 all = gatherReflection(hit, hitUv, depthSize, blur, false, crossed);
    if (!crossed) return all;
    vec4 inner = gatherReflection(hit, hitUv, depthSize, blur, true, crossed);
    return inner.a > 0.0 ? inner : all;
}

// The environment fills the portion of a reflection that the screen cannot supply: the reflection probe the surface stands in,
// as the surface's own shading reflects it, else the sky. Not the sky alone: in a room with a probe, a floor's reflection past the
// picture's edge would turn to sky where the floor's own shading had the room.
vec3 reflectionWithEnvironment(vec3 colour, vec3 P, vec3 dir, float roughness, float remainingWeight) {
    if (u_envParams.x <= 0.5 || u_skyReflection <= 0.0) return colour;
    return mix(colour, envReflection(dir, roughness, P), clamp(remainingWeight * u_skyReflection, 0.0, 1.0));
}

/// 1 under a roof, an awning, a tree — the rain's own map of what stands over each place (see the Rain effect) — and 0 in the
/// open. The ground there is as dry as the rain left it: no film of water, no pools. Without a Rain effect there is no map, and
/// everything is open. The reach and the bias are the Rain effect's, handed over with its map.
float coveredAt(vec3 W) {
    if (u_coverActive < 0.5) return 0.0;
    vec4 c = mat4(u_coverMatrix0, u_coverMatrix1, u_coverMatrix2, u_coverMatrix3) * vec4(W, 1.0);
    vec2 uv = c.xy / c.w * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
    float stored = dot(texture(u_rainCover, uv).rgb, vec3(1.0, 1.0 / 255.0, 1.0 / 65025.0));
    float here = clamp(c.z / c.w * 0.5 + 0.5, 0.0, 1.0);
    return stored < here - u_coverBias / (4.0 * u_coverRange) ? 1.0 : 0.0;
}


struct SsrSurface { vec3 P; vec3 V; vec3 N; vec2 cuv; float d; float rough; float puddle; float weight; };
/// The surface at texel c as the reflections see it: its place, its normal (flat on standing water), how rough it is (smoother wet),
/// and the share of what it reflects that shows (Fresnel times gloss). False where it reflects nothing worth a ray.
bool ssrSurface(ivec2 c, ivec2 size, out SsrSurface s) {
    float d = depthAt(c, size);
    if (d >= 1.0) return false;
    Surface sf = readSurface(c);
    if (!sf.known) return false;
    vec2 cuv = uvOfTexel(c, size);
    vec3 P = worldFromDepth(cuv, d);
    vec3 V = viewDirection(P);
    vec3 N = sf.normal;
    if (dot(N, V) < 0.0) N = -N;
    float rough = sf.roughness;
    float metal = sf.metallic;

    // Standing water is flat and mirror-like whatever the ground under it is: its normal is
    // straight up, and a still surface reflects far more than the 4% a dry one does.
    float flatUp = smoothstep(0.86, 0.95, N.y);
    // Wet and pooled only where the rain reaches.
    // Open water already records its own wave normal and roughness.
    float wetUp = !sf.water && (u_puddles > 0.0 || u_wetness > 0.0 || u_wetMapSize > 0.0)
        ? flatUp * (1.0 - coveredAt(P)) : 0.0;
    // How wet this place has got and where its pools stand, from the rain's map about the eye (wetGround.ts): the same as the rain draws.
    vec4 ground = wetUp > 0.0 ? wetGroundAt(P.xz) : vec4(0.0);
    float wetHere = u_wetness;
    if (ground.w > 0.5) wetHere = wetSpots(P.xz, ground.r, u_wetness, length(worldAt(c + ivec2(1, 0), size) - P));
    float puddle = 0.0;
    if (u_puddles > 0.0 || ground.w > 0.5) {
        if (wetUp > 0.0) {
            float coverage = ground.w > 0.5 ? wetPoolCoverage(ground.g) : basinCoverage(c, size, P, u_puddles, u_puddleScale);
            puddle = puddleMask(P.xz, coverage) * wetUp;
        }
        N = normalize(mix(N, vec3(0.0, 1.0, 0.0), puddle));
    }
    // Wet ground is smoother than dry: a film of water fills the pores a rough surface scatters from.
    rough = mix(rough, rough * 0.35, wetHere * wetUp);
    rough = mix(rough, 0.04, puddle);
    // Too rough to show anything: skipped before the march, which is the whole cost.
    if (rough > u_maxRoughness) return false;

    // Fresnel at this angle, Schlick from the surface's own reflectance face-on: a dielectric's 4%, a
    // metal's near-all. The floor mask keeps a surface nobody described from shining on every wall.
    float cosT = clamp(dot(N, V), 0.0, 1.0);
    float f0 = mix(0.04, 0.9, metal);
    float fresnel = f0 + (1.0 - f0) * pow(1.0 - cosT, 5.0);
    fresnel = mix(fresnel, max(fresnel, 0.55), puddle);
    // A rough surface's reflection is spread over the lobe and dimmer for it.
    float gloss = (1.0 - rough) * (1.0 - rough);
    // Optionally only what faces up reflects: a wet street and not the walls beside it.
    float up = mix(1.0, smoothstep(0.55, 0.9, N.y), u_floorBias);
    float weight = fresnel * up * gloss * u_intensity;
    if (weight < 0.002) return false;

    s.P = P; s.V = V; s.N = N; s.cuv = cuv; s.d = d; s.rough = rough; s.puddle = puddle; s.weight = weight;
    return true;
}
/// A direction off the surface, drawn from the GGX lobe its roughness gives over the normals the eye can see (Heitz 2018), new each
/// frame: a polished surface (and standing water) reflects along the mirror direction exactly. The lobe's long tail is left out (Stachowiak
/// 2015): its few far rays are most of the noise and little of the light. The lobe is the surface's own, however wide: through the
/// depth pyramid a scattered ray costs what a parallel one does.
vec3 ssrSampleDirection(vec3 N, vec3 V, float rough, vec2 pixel) {
    vec3 R = reflect(-V, N);
    if (rough < 0.06) return R;
    // One draw for each 2 x 2 of pixels: their rays leave side by side, so their steps read the pyramid side by side and the cache keeps
    // them (a draw a pixel costs a sixth more of the trace, measured at 4K). Each frame draws again, and the neighbours' rays and the frames before spread what is left of the blur.
    // A hash, not the interleaved gradient: that one's pattern lines up from tile to tile, and the rays it draws would lay their hits
    // out in a grid. Each frame moves every tile's draw on along the R2 sequence, so the frames together cover the lobe evenly.
    vec2 tile = floor(pixel * 0.5);
    vec3 h3 = fract(vec3(tile.xyx) * vec3(0.1031, 0.1030, 0.0973));
    h3 += dot(h3, h3.yzx + 33.33);
    vec2 u = fract(fract((h3.xx + h3.yz) * h3.zy) + ssrFrame() * vec2(0.7548777, 0.5698403));
    u.x *= 0.8;
    float alpha = rough * rough;
    vec3 T = normalize(abs(N.y) < 0.99 ? cross(vec3(0.0, 1.0, 0.0), N) : cross(vec3(1.0, 0.0, 0.0), N));
    vec3 B = cross(N, T);
    vec3 Ve = vec3(dot(V, T), dot(V, B), max(dot(V, N), 1e-4));
    vec3 Vh = normalize(vec3(alpha * Ve.x, alpha * Ve.y, Ve.z));
    float lensq = Vh.x * Vh.x + Vh.y * Vh.y;
    vec3 T1 = lensq > 0.0 ? vec3(-Vh.y, Vh.x, 0.0) * inversesqrt(lensq) : vec3(1.0, 0.0, 0.0);
    vec3 T2 = cross(Vh, T1);
    float r = sqrt(u.x), phi = 6.2831853 * u.y;
    float t1 = r * cos(phi), t2 = r * sin(phi);
    float k = 0.5 * (1.0 + Vh.z);
    t2 = (1.0 - k) * sqrt(max(1.0 - t1 * t1, 0.0)) + k * t2;
    vec3 Nh = t1 * T1 + t2 * T2 + sqrt(max(1.0 - t1 * t1 - t2 * t2, 0.0)) * Vh;
    vec3 He = normalize(vec3(alpha * Nh.x, alpha * Nh.y, max(Nh.z, 0.0)));
    vec3 Rs = reflect(-V, normalize(T * He.x + B * He.y + N * He.z));
    return dot(Rs, N) > 0.0 ? Rs : R;
}`;

/**
 * The trace: one ray a pixel, at half size. Out: the reflection the pixel shows, as the picture would look were it all reflection: what
 * the ray met; where it met nothing, the environment as much as Sky Reflection says, and the picture itself for the rest. And in alpha
 * the surface's roughness as the reflections see it (wet, pooled), which the passes after it spread and blend by; -1 where nothing
 * reflects.
 */
const SSR_TRACE_MAIN = `void main() {
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    SsrSurface surface;
    if (u_intensity <= 0.0 || !ssrSurface(c, size, surface)) { fragColor = vec4(0.0, 0.0, 0.0, -1.0); return; }
    vec3 P = surface.P, V = surface.V, N = surface.N;
    vec2 cuv = surface.cuv;
    float d = surface.d, rough = surface.rough, puddle = surface.puddle;
    vec3 here = texture(u_sceneTexture, v_texCoord).rgb;
    // Where the ray finds nothing: what the surface's own shading reflects (its probe's bake, else the sky), along the mirror
    // direction at the blur its roughness gives, so the fallback carries no noise of its own.
    float sky = u_envParams.x > 0.5 ? u_skyReflection : 0.0;
    vec3 env = mix(here, sky > 0.0 ? envReflection(reflect(-V, N), rough, P) : here, sky);
    // Rougher than this, what a ray would find is a blur the probe (or the sky) already holds, and the share of it that shows is a
    // quarter or less: no ray, the environment alone.
    if (rough > SSR_TRACE_ROUGHNESS) { fragColor = vec4(env, rough); return; }
    vec3 R = ssrSampleDirection(N, V, rough, gl_FragCoord.xy);
    // A ray heading back at the camera has nothing on screen to find.
    if (dot(R, V) > 0.97) { fragColor = vec4(env, rough); return; }

    // With a wide depth range, a texel's reconstructed position can lie below
    // its surface. Clear the depth uncertainty along the surface normal before
    // the ray may meet anything.
    const float depthQuantum = 1.0 / 16777216.0;
    vec3 nearer = worldFromDepth(cuv, max(d - depthQuantum, 0.0));
    float departure = 2.0 * abs(dot(nearer - P, N));
    float departureRate = dot(R, N);

    // The ray as far as the picture can show it: from P until it leaves the view (a side of the frustum, or the plane the eye
    // stands in), or u_maxDistance if that comes first.
    vec4 c0 = u_projection * vec4(P, 1.0);
    vec4 dc = u_projection * vec4(R, 0.0);
    float tEnd = u_maxDistance;
    vec4 inside = vec4(c0.w + c0.x, c0.w - c0.x, c0.w + c0.y, c0.w - c0.y);
    vec4 change = vec4(dc.w + dc.x, dc.w - dc.x, dc.w + dc.y, dc.w - dc.y);
    for (int k = 0; k < 4; ++k) {
        if (change[k] < 0.0) tEnd = min(tEnd, max(inside[k], 0.0) / -change[k]);
    }
    // In front of the eye, with room to spare: a perspective w falls toward zero as the ray turns back at the camera.
    if (dc.w < 0.0) tEnd = min(tEnd, max(c0.w * 0.9, 0.0) / -dc.w);
    if (tEnd <= 0.0) { fragColor = vec4(env, rough); return; }
    float w0 = c0.w;
    float w1 = max(c0.w + dc.w * tEnd, 1e-4);

    // Screen UV and reciprocal clip W vary linearly along the projected ray. For a perspective camera, use negative reciprocal W
    // so larger values are farther away, just like the depth buffer. Logarithmic depth is monotonic, but needs decoding before
    // finding where the ray crosses it. Orthographic and custom cameras keep their window-depth comparison.
    vec4 c1 = c0 + dc * tEnd;
    vec2 o = c0.xy / c0.w * 0.5 + 0.5;
    vec2 dir = c1.xy / c1.w * 0.5 + 0.5 - o;
    vec2 clipPlanes = u_perspectiveClipPlanes.xy;
    bool perspective = u_camera.w > 0.5 && clipPlanes.x > 0.0 && clipPlanes.y > clipPlanes.x;
    bool logarithmic = perspective && u_perspectiveClipPlanes.z > 0.5;
    vec2 inverseClip = perspective && !logarithmic ? 1.0 / clipPlanes : vec2(0.0);
    float depthStart = perspective ? -1.0 / w0 : sceneDepthFromClip(c0);
    float depthSlope = perspective ? (dc.w * tEnd / w0) / w1 : sceneDepthFromClip(c1) - depthStart;
    float pixels = length(dir * vec2(size));
    if (pixels < 2.0) { fragColor = vec4(env, rough); return; }
    // A hundredth of a pixel: how far past a cell's side a ray is put, so the cell it is in is the next one.
    float nudge = 0.01 / pixels;
    // It starts past the surface it leaves: a pixel and a half on, or the floor's own colour comes back as its reflection, and above
    // the surface by the depth's own uncertainty.
    float tStart = departureRate > 0.0 ? departure / departureRate : tEnd;
    float sStart = max(1.5 / pixels, tStart * w1 / max(w0 * (tEnd - tStart) + tStart * w1, 1e-12));

    // Through the depth pyramid, Hi-Z (Uludag 2014): in a cell whose nearest depth the ray is in front of, nothing can be met, and the
    // ray moves on to the cell's side at once, one level coarser; a cell it could meet something in is looked into one level finer.
    // At the depth itself, a texel it reaches is a surface it met, if it is not so far behind it that it passed behind a thin thing.
    float s = sStart;
    int level = 1;
    float found = -1.0;
    ivec2 foundCell = ivec2(0);
    float stepsMost = clamp(floor(u_ssrSteps + 0.5), 1.0, float(SSR_STEPS_MAX));
    for (int i = 0; i < SSR_STEPS_MAX; ++i) {
        if (float(i) >= stepsMost || s >= 1.0) break;
        vec2 p = o + dir * s;
        ivec2 levelSize = pyramidSize(level);
        vec2 cellAt = floor(p * vec2(levelSize));
        ivec2 cell = clamp(ivec2(cellAt), ivec2(0), levelSize - 1);
        float nearest = pyramidDepth(level, cell);
        float nearestRayDepth = nearest;
        if (perspective) {
            nearestRayDepth = logarithmic ? -1.0 / sceneViewDepth(p, nearest)
                                          : -dot(vec2(1.0 - nearest, nearest), inverseClip);
        }
        vec2 side = (cellAt + step(vec2(0.0), dir)) / vec2(levelSize);
        vec2 toSide = vec2(abs(dir.x) > 1e-9 ? (side.x - o.x) / dir.x : 2.0, abs(dir.y) > 1e-9 ? (side.y - o.y) / dir.y : 2.0);
        float exit = min(min(toSide.x, toSide.y), 1.0);
        float meet = s;
        if (depthStart + depthSlope * s < nearestRayDepth) {
            // In front of all of the cell: where, if anywhere in it, the ray comes down to its nearest depth.
            float down = depthSlope > 0.0 ? (nearestRayDepth - depthStart) / depthSlope : 2.0;
            if (down >= exit) {
                s = exit + nudge;
                level = min(level + 1, ${SSR_DEPTH_LEVELS});
                continue;
            }
            meet = max(down, s);
        }
        if (level > 0) {
            s = meet;
            level -= 1;
            continue;
        }
        // At the depth itself: the ray reaches this texel's surface. Met, unless it is further behind it than a thing is thick, and
        // than the ray goes across the texel (a steep ray steps a long way behind a surface in one texel).
        float tMeet = tEnd * meet * w0 / max((1.0 - meet) * w1 + meet * w0, 1e-12);
        float tExit = tEnd * exit * w0 / max((1.0 - exit) * w1 + exit * w0, 1e-12);
        vec3 Q = P + R * tMeet;
        vec3 S = worldFromDepth(uvOfTexel(cell, size), nearest);
        float behind = distanceToEye(Q) - distanceToEye(S);
        if (nearest < 1.0 && behind < u_thickness + (tExit - tMeet)) {
            found = meet;
            foundCell = cell;
            break;
        }
        s = exit + nudge;
    }
    vec3 hitColor = vec3(0.0);
    float hit = 0.0;
    if (found >= 0.0) {
        vec2 sh = uvOfTexel(foundCell, size);
        vec2 edgeGap = min(sh, 1.0 - sh);
        float edge = smoothstep(0.0, 0.1, min(edgeGap.x, edgeGap.y));
        // The rays already spread over the surface's lobe; a texel or two more takes the edge off what one ray met. At least the
        // texel the trace's own half-size pixel spans, or a far fine texture in a mirror would shimmer from one pixel to the next.
        float blur = max(rough * 3.0 * (1.0 - 0.85 * puddle), 1.0);
        vec4 col = reflectionColour(sh, size, blur);
        float travelled = tEnd * found * w0 / max((1.0 - found) * w1 + found * w0, 1e-12);
        hit = col.a * edge * (1.0 - smoothstep(0.6, 1.0, travelled / u_maxDistance));
        hitColor = col.rgb;
    }
    fragColor = vec4(mix(env, hitColor, hit), rough);
}`;

/** The resolve: each pixel takes its neighbours' rays on the same surface, as far round as its roughness spreads them. */
const SSR_RESOLVE_MAIN = `float resolveRay(ivec2 at, ivec2 traceSize, ivec2 depthSize, vec3 P, Surface centre, float plane, out vec3 colour) {
    vec4 ray = texelFetch(u_texture, at, 0);
    colour = ray.rgb;
    if (ray.a < 0.0) return 0.0;
    // Check the surface the selected trace texel actually started from.
    ivec2 t = screenTexel(uvOfTexel(at, traceSize), depthSize);
    float d = depthAt(t, depthSize);
    if (d >= 1.0) return 0.0;
    Surface neighbour = readSurface(t);
    if (!neighbour.known || neighbour.water != centre.water) return 0.0;
    vec3 point = worldFromDepth(uvOfTexel(t, depthSize), d);
    float separation = abs(dot(point - P, centre.normal));
    if (separation > 3.0 * plane) return 0.0;
    return exp(-separation / plane) * pow(max(dot(centre.normal, neighbour.normal), 0.0), 16.0);
}

void main() {
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    SsrSurface surface;
    if (!ssrSurface(c, size, surface)) { fragColor = vec4(0.0, 0.0, 0.0, -1.0); return; }
    Surface centre = readSurface(c);
    ivec2 traceSize = textureSize(u_texture, 0);
    float rough = surface.rough;
    vec3 P = surface.P;
    // A polished surface's rays all go one way: its own and the three about it, the half-size trace brought up to size. A rougher
    // one's spread over its lobe, and the pixels round it saw the same lobe from nearly the same place.
    float radius = mix(1.0, 9.0, smoothstep(0.06, SSR_TRACE_ROUGHNESS, rough));
    // Off the surface's plane by more than this is another surface.
    float plane = max(0.004 * abs(distanceToEye(P)), 1e-3);
    if (radius < 1.5) {
        // A polished surface: its rays all went one way, and the four of the trace's texels about the pixel, weighed as a bilinear
        // read weighs them, bring the half-size trace up to size. No noise: a mirror shows none.
        vec2 at = v_texCoord * vec2(traceSize) - 0.5;
        ivec2 base = ivec2(floor(at));
        vec2 f = fract(at);
        vec3 sum = vec3(0.0);
        float total = 0.0;
        for (int i = 0; i < 4; ++i) {
            ivec2 offset = ivec2(i & 1, i >> 1);
            ivec2 t = clamp(base + offset, ivec2(0), traceSize - 1);
            vec3 colour;
            float w = resolveRay(t, traceSize, size, P, centre, plane, colour);
            w *= (offset.x == 1 ? f.x : 1.0 - f.x) * (offset.y == 1 ? f.y : 1.0 - f.y);
            sum += colour * w;
            total += w;
        }
        if (total <= 1e-5) {
            // At an outline the four can all have traced another surface (the half-size pixel landed on the wall past the floor's
            // edge): the nearest of the sixteen about the pixel that traced this surface stands in.
            for (int i = 0; i < 16; ++i) {
                ivec2 t = base + ivec2(i & 3, i >> 2) - 1;
                if (any(lessThan(t, ivec2(0))) || any(greaterThanEqual(t, traceSize))) continue;
                vec3 colour;
                float w = resolveRay(t, traceSize, size, P, centre, plane, colour);
                vec2 gap = vec2(t) - at;
                w /= 1.0 + dot(gap, gap);
                sum += colour * w;
                total += w;
            }
        }
        fragColor = total > 1e-5 ? vec4(sum.rgb / total, rough) : vec4(0.0, 0.0, 0.0, -1.0);
        return;
    }
    float spin = 6.2831853 * fract(ign(gl_FragCoord.xy) + ssrFrame() * 0.6180340);
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int i = 0; i < 9; ++i) {
        // A Vogel disc: the first tap the pixel itself, the rest spread evenly out to the radius.
        float r = i == 0 ? 0.0 : radius * sqrt(float(i) / 8.0);
        float a = float(i) * 2.3999632 + spin;
        vec2 offset = vec2(cos(a), sin(a)) * r;
        vec2 uv = (vec2(c) + 0.5 + offset) / vec2(size);
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) continue;
        ivec2 t = screenTexel(uv, traceSize);
        vec3 colour;
        float w = resolveRay(t, traceSize, size, P, centre, plane, colour);
        w *= exp(-0.5 * dot(offset, offset) / max(radius * radius * 0.25, 0.25));
        sum += colour * w;
        total += w;
    }
    fragColor = total > 1e-5 ? vec4(sum.rgb / total, rough) : vec4(0.0, 0.0, 0.0, -1.0);
}`;

/** The temporal pass: last frame's reflection, carried with the surface, held to what is about the pixel now, blended in. */
const SSR_TEMPORAL_MAIN = `
// Positive square-root depth fits in half float; negative alpha still marks an absent reflection.
float ssrHistoryDepth(mat4 vp, vec4 clip, bool perspective) {
    float depth = clip.w;
    if (!perspective) {
        float depthScale = length(vec3(vp[0].z, vp[1].z, vp[2].z));
        depth = (clip.z - sceneClipNearZ() * clip.w) / max(depthScale, 1e-12);
    }
    return sqrt(max(depth, 0.0));
}

bool ssrHistory(vec2 uv, float expected, out vec3 colour) {
    ivec2 size = textureSize(u_feedback, 0);
    vec2 pixel = uv * vec2(size) - 0.5;
    ivec2 base = ivec2(floor(pixel));
    vec2 f = fract(pixel);
    float tolerance = max(expected / 1024.0, 1e-4);
    colour = vec3(0.0);
    float total = 0.0;
    // Check each texel before interpolation so foreground colour cannot leak across its depth edge.
    for (int i = 0; i < 4; ++i) {
        ivec2 offset = ivec2(i % 2, i / 2);
        vec4 sampleAt = texelFetch(u_feedback, clamp(base + offset, ivec2(0), size - 1), 0);
        if (sampleAt.a < 0.0 || abs(sampleAt.a - expected) > tolerance) continue;
        vec2 weights = mix(1.0 - f, f, vec2(offset));
        float weight = weights.x * weights.y;
        colour += sampleAt.rgb * weight;
        total += weight;
    }
    if (total <= 1e-5) return false;
    colour /= total;
    return true;
}

void main() {
    vec4 current = texture(u_texture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    float d = depthAt(c, size);
    if (current.a < 0.0 || d >= 1.0) { fragColor = vec4(current.rgb, -1.0); return; }
    vec2 cuv = uvOfTexel(c, size);
    vec3 P = worldFromDepth(cuv, d);
    bool perspective = u_camera.w > 0.5;
    vec4 clip = u_projection * vec4(P, 1.0);
    float depthMark = ssrHistoryDepth(u_projection, clip, perspective);
    fragColor = vec4(current.rgb, depthMark);
    if (u_historyValid < 0.5) return;

    mat4 prevVP = mat4(u_prevViewProjection0, u_prevViewProjection1, u_prevViewProjection2, u_prevViewProjection3);
    bool prevPerspective = length(vec3(prevVP[0].w, prevVP[1].w, prevVP[2].w)) > 0.5;
    if (prevPerspective != perspective) return;
    vec4 prev = prevVP * vec4(P, 1.0);
    vec2 back = prev.xy / max(prev.w, 1e-6) * 0.5 + 0.5;
    if (prev.w <= 0.0 || any(lessThan(back, vec2(0.0))) || any(greaterThan(back, vec2(1.0)))) return;
    vec3 past;
    if (!ssrHistory(back, ssrHistoryDepth(prevVP, prev, perspective), past)) return;
    // Held to what is about the pixel now, so a reflection that moved or was uncovered does not leave a ghost: within so many spreads
    // of the mean of the 3 x 3 about it (variance clipping, Salvi 2016). Not between its least and most: a rough surface's rays are
    // noisy, a bright one lands now here, now there, and a box spanned by its neighbours would drag the settled history up to it.
    // So many: one and a quarter for a polished surface, whose rays are the answer; three for a rough one, whose frames add up.
    vec2 px = 1.0 / vec2(textureSize(u_texture, 0));
    vec3 mean = vec3(0.0), square = vec3(0.0);
    float count = 0.0;
    for (int i = 0; i < 9; ++i) {
        vec4 n = texture(u_texture, v_texCoord + vec2(float(i % 3 - 1), float(i / 3 - 1)) * px);
        if (n.a < 0.0) continue;
        mean += n.rgb;
        square += n.rgb * n.rgb;
        count += 1.0;
    }
    mean /= max(count, 1.0);
    vec3 spread = sqrt(max(square / max(count, 1.0) - mean * mean, 0.0)) * mix(1.25, 3.0, smoothstep(0.04, 0.25, current.a));
    vec3 lo = mean - spread, hi = mean + spread;
    // Only as far as the surface moved on the picture. A still view's history is this same point's reflection, and clipping it to
    // one frame's neighbours wipes out what only some of its rays find: on a glossy floor beside a box, the wall behind the box that
    // a few of each pixel's rays reach went missing from the reflection whenever a frame's 3 x 3 happened to have none. Past half a
    // pixel (a temporal anti-aliasing shift is less) the view has moved, and from two the history is held to the neighbours fully.
    float moved = length((back - v_texCoord) * vec2(size));
    vec3 history = mix(past, clamp(past, lo, hi), smoothstep(0.5, 2.0, moved));
    // A rough surface's ray is one sample of its lobe, and the frames add up. A polished one's is the answer but for the start each
    // pixel's march is given, which breaks its steps' banding into noise: half of each frame is enough to average that away.
    float fresh = mix(0.5, 0.06, smoothstep(0.04, 0.25, current.a));
    fragColor = vec4(mix(history, current.rgb, fresh), depthMark);
}`;

/** The apply: the reflection laid over the picture by the share the surface reflects. */
const SSR_APPLY_MAIN = `void main() {
    vec4 scene = texture(u_sceneTexture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    SsrSurface surface;
    if (u_intensity <= 0.0 || !ssrSurface(c, size, surface)) { fragColor = scene; return; }
    // The reflection as the picture would look were it all reflection, laid over by the share the surface reflects.
    vec4 found = texture(u_texture, v_texCoord);
    if (found.a < 0.0) { fragColor = scene; return; }
    fragColor = vec4(mix(scene.rgb, found.rgb, clamp(surface.weight, 0.0, 1.0)), scene.a);
}`;

const CONTACT_MARCH_MAIN = `void main() {
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    float d = depthAt(c, size);
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    if (d >= 1.0 || u_intensity <= 0.0) return;
    vec4 lightDir, lightColor;
    ivec2 tiles;
    vec3 L, P, N;
    float viewDepth, near, slack, facing;
    if (!contactSetup(c, d, size, lightDir, lightColor, tiles, L, P, viewDepth, near, slack, N, facing)) return;
    float lift = slack + u_thickness * 0.04;
    // A different start offset every pixel, and every frame while a temporal pass averages them, so what it averages is the whole march
    // and not one fixed pattern of it: the blue-noise mask, or where none was handed over the interleaved gradient moved on each frame.
    bool masked = blueNoiseBound();
    ivec2 own = ivec2(gl_FragCoord.xy);
    float jitter = masked ? blueNoise(own, blueNoiseFrame(), 0) : ign(gl_FragCoord.xy + 5.588238 * float(int(u_time.x * 60.0) & 63));
    float steps = clamp(floor(u_contactShadowSteps), 1.0, float(CONTACT_SHADOW_STEPS_MAX));
    // The sun is a disc, not a point: rays to the edges of a cone u_softness degrees wide, each from its own start, averaged. Where a
    // blocker's outline crosses the cone the shadow comes out partial, so its edge is graded instead of the staircase of the depth
    // buffer's pixels, with or without a temporal pass to average it. 0 is one ray at the sun's centre, the hard edge.
    float occluded = 0.0;
    if (u_softness <= 0.0) {
        occluded = marchOccluded(P, L, N, jitter, steps, slack, lift, size);
    } else {
        vec3 T = normalize(abs(L.y) < 0.99 ? cross(L, vec3(0.0, 1.0, 0.0)) : cross(L, vec3(1.0, 0.0, 0.0)));
        vec3 B = cross(L, T);
        float spread = tan(radians(min(u_softness, 20.0)));
        // Turned every frame as well as every pixel, so a temporal pass averages more of the disc than the rays one frame draws.
        float turn = (masked ? blueNoise(own, blueNoiseFrame(), 1) : ign(gl_FragCoord.yx + 17.0 + 3.718 * float(int(u_time.x * 60.0) & 63))) * 6.2831853;
        float rays = clamp(floor(u_contactShadowRays), 1.0, float(CONTACT_SOFT_RAYS));
        for (int r = 0; r < CONTACT_SOFT_RAYS; ++r) {
            if (float(r) >= rays) break;
            float a = turn + float(r) * (6.2831853 / rays);
            vec3 Lr = normalize(L + spread * (cos(a) * T + sin(a) * B));
            occluded += marchOccluded(P, Lr, N, fract(jitter + float(r) / rays), steps, slack, lift, size);
        }
        occluded /= rays;
    }
    fragColor = vec4(occluded * near, 0.0, 0.0, 1.0);
}
`;

const CONTACT_APPLY_MAIN = `// The march's result at a full-size pixel. Where the march ran smaller, its four pixels about this one are weighted by how near they
// are and by whether they lie on the same surface (how far off this pixel's plane they are), so a shadow does not bleed across an
// outline onto what stands in front of or behind it. The plane, not the view depth: along a floor seen at a slant the depth runs
// on from pixel to pixel, and a test on it would keep only the nearest of the four and draw the march's pixels as steps.
float contactBlocked(ivec2 c, ivec2 size, vec3 P, vec3 N, float viewDepth) {
    ivec2 low = textureSize(u_texture, 0);
    if (low == size) return texelFetch(u_texture, c, 0).r;
    vec2 f = v_texCoord * vec2(low) - 0.5;
    ivec2 base = ivec2(floor(f));
    vec2 w = f - vec2(base);
    float sum = 0.0;
    float wsum = 0.0;
    float nearest = 1e30;
    float nearestValue = 0.0;
    for (int k = 0; k < 4; ++k) {
        ivec2 o = ivec2(k & 1, k >> 1);
        ivec2 t = clamp(base + o, ivec2(0), low - 1);
        ivec2 tx = screenTexel((vec2(t) + 0.5) / vec2(low), size);
        float dt = depthAt(tx, size);
        if (dt >= 1.0) continue;
        float apart = abs(dot(worldAt(tx, size) - P, N)) / max(viewDepth * 0.004, 1e-4);
        float value = texelFetch(u_texture, t, 0).r;
        if (apart < nearest) { nearest = apart; nearestValue = value; }
        float wk = (o.x == 1 ? w.x : 1.0 - w.x) * (o.y == 1 ? w.y : 1.0 - w.y) / (1.0 + apart * apart);
        sum += value * wk;
        wsum += wk;
    }
    return wsum > 1e-4 ? sum / wsum : nearestValue;
}

void main() {
    vec4 src = texture(u_sceneTexture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    float d = depthAt(c, size);
    if (d >= 1.0 || u_intensity <= 0.0) { fragColor = src; return; }
    vec4 lightDir, lightColor;
    ivec2 tiles;
    vec3 L, P, N;
    float viewDepth, near, slack, facing;
    if (!contactSetup(c, d, size, lightDir, lightColor, tiles, L, P, viewDepth, near, slack, N, facing)) { fragColor = src; return; }
    float block = u_intensity * contactBlocked(c, size, P, N, viewDepth);
    // What the shadow map already took: the sun did not light this point, so a blocker found here takes nothing more.
    bool sunLit = u_followSun > 0.5 && lightDir.w > 0.5;
    float lit = sunLit ? sunVisibility(P, tiles.x, tiles.y) : 1.0;
    vec4 written = texelFetch(u_sceneAlbedo, min(c, textureSize(u_sceneAlbedo, 0) - ivec2(1)), 0);
    if (written.a > 0.5 && sunLit) {
        // The sun's diffuse light on this point, as the lit pass added it: colour times intensity times N.L, through the map.
        // Taken as its share of the pixel's brightness rather than subtracted channel by channel: effects earlier in the
        // chain (ambient occlusion above all) have already scaled the picture, so the sun's light as the lit pass added it
        // can be more than is left of it here, and a subtraction would take the red out of skin first and leave it cyan.
        // Facing taken from the normal the surface shaded with (its normal map, its smoothing), not the one the depth
        // buffer gives: a facet the depth calls turned to the sun may have been shaded as turned away, and lit by the sky.
        Surface sf = readSurface(c);
        vec3 Ns = sf.known ? sf.normal : N;
        vec3 sun = written.rgb * lightColor.rgb * (lightColor.a * max(dot(Ns, L), 0.0) * lit);
        const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
        float share = clamp(dot(sun, LUMA) / max(dot(src.rgb, LUMA), 1e-4), 0.0, 1.0);
        fragColor = vec4(src.rgb * (1.0 - block * share), src.a);
    } else {
        fragColor = vec4(src.rgb * (1.0 - block * facing * lit), src.a);
    }
}
`;

/** One of the two contact shadow passes: the shared params and helpers, and the pass's own main. */
function contactShadowsPass(kind: 'march' | 'apply'): ShaderHandle {
    const source = `#pragma shader "PP Contact Shadows ${kind === 'march' ? 'March' : 'Apply'}"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_intensity float default(0.6) range(0,1)
#pragma param u_length float default(60) range(5,600)
#pragma param u_thickness float default(8) range(0.5,80)
#pragma param u_followSun float default(1) range(0,1)
#pragma param u_sunAzimuth float default(40) range(0,360)
#pragma param u_sunElevation float default(35) range(-90,90)
#pragma param u_fadeStart float default(1500) range(0,100000)
#pragma param u_fadeEnd float default(3000) range(0,100000)
#pragma param u_softness float default(1.5) range(0,20)
// The scene's diffuse colour beside its surface record (alpha 1 where a surface wrote one); black is "none written".
#pragma param u_sceneAlbedo texture default(black) texel(data)
${qualityUniformParam('contactShadowSteps')}
${qualityUniformParam('contactShadowRays')}
${kind === 'march' ? BLUE_NOISE_PARAMS : ''}
#pragma lights
#pragma gbuffer

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
uniform sampler2D u_gbuffer;
out vec4 fragColor;

const int CONTACT_SHADOW_STEPS_MAX = ${qualityUniformMax('contactShadowSteps')};
// The most rays a soft contact shadow averages; the quality level says how many of them it draws.
const int CONTACT_SOFT_RAYS = ${qualityUniformMax('contactShadowRays')};

${SSAO_GLSL}
${GBUFFER_GLSL}

${IGN_GLSL}
${kind === 'march' ? BLUE_NOISE_GLSL : ''}

const float CONTACT_OFF_SCREEN = -1e9;

// Orthographic clip W is constant. The projection's Z row gives the
// conversion from a window-depth difference to axial world units.
float contactOrthographicDepthScale() {
    vec3 depthRow = vec3(u_projection[0].z, u_projection[1].z, u_projection[2].z);
    return (1.0 - sceneClipNearZ()) / max(length(depthRow), 1e-12);
}

// How far behind what the depth buffer shows the point at distance t along the ray is, in view depth; negative in front of it.
// CONTACT_OFF_SCREEN where the ray has left the picture, and a large negative where it crosses the sky. The ray is given in clip
// space, where a projection keeps it straight: the point t along it is qP + qL * t.
float behindAt(vec4 qP, vec4 qL, float t, ivec2 size, float orthoDepthScale) {
    vec4 q = qP + qL * t;
    if (q.w <= 1e-4) return CONTACT_OFF_SCREEN;
    vec2 uv = q.xy / q.w * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return CONTACT_OFF_SCREEN;
    ivec2 tx = screenTexel(uv, size);
    float d = depthAt(tx, size);
    if (d >= 1.0) return -1e8;
    if (orthoDepthScale > 0.0) return (sceneDepthFromClip(q) - d) * orthoDepthScale;
    return q.w - sceneViewDepth(uvOfTexel(tx, size), d);
}

// The surface the picture shows where the point at distance t along the ray falls: the one behindAt measured against.
vec3 surfaceAt(vec4 qP, vec4 qL, float t, ivec2 size) {
    vec4 q = qP + qL * t;
    return worldAt(screenTexel(q.xy / q.w * 0.5 + 0.5, size), size);
}

// How much one ray from P toward the light along L is blocked, 0 to 1: the march described in main, from a start offset of jitter.
float marchOccluded(vec3 P, vec3 L, vec3 N, float jitter, float steps, float slack, float lift, ivec2 size) {
    vec4 qP = u_projection * vec4(P, 1.0);
    vec4 qL = u_projection * vec4(L, 0.0);
    float orthoDepthScale = u_camera.w > 0.5 ? 0.0 : contactOrthographicDepthScale();
    float occluded = 0.0;
    // A sample is in front of the picture, in the thin layer just under a surface (a blocker), or deeper than a wall is thick
    // (behind something, which may be a thin thing far in front and no blocker at all). A step can jump the layer: a ray
    // meets a surface seen edge-on a hair inside it and is already deep, and one that entered a thick thing through a side
    // the picture does not show only meets the layer on its way out. So whenever two samples in a row are on opposite sides
    // of it, the gap between them is halved to look for it. Through a surface the depth is continuous and the layer is
    // there; round an outline the depth breaks, the layer is not, and a thing merely in front casts nothing.
    float last = 0.0;        // the sample before this one
    bool lastDeep = false;
    float entered = -1.0;    // where the ray first went behind anything since it was last in front
    bool blocked = false;
    for (int i = 0; i < CONTACT_SHADOW_STEPS_MAX; ++i) {
        if (float(i) >= steps) break;
        float t = (float(i) + jitter + 0.5) / steps * u_length;
        float behind = behindAt(qP, qL, t, size, orthoDepthScale);
        if (behind == CONTACT_OFF_SCREEN) break;
        bool front = behind <= u_thickness * 0.08 + t * 0.01 + slack;
        bool deep = behind >= u_thickness;
        if (!front && !deep && dot(surfaceAt(qP, qL, t, size) - P, N) <= lift) front = true;
        // A step lands somewhere past where the blocker begins; the middle of the step is the even guess, and varies half as
        // much with the jittered start as the landing does.
        if (!front && entered < 0.0) entered = max(t - 0.5 * u_length / steps, 0.0);
        if (!front && !deep) { blocked = true; break; }
        if (deep != lastDeep) {
            float lo = last;
            float hi = t;
            for (int k = 0; k < 6; ++k) {
                float mid = 0.5 * (lo + hi);
                float b = behindAt(qP, qL, mid, size, orthoDepthScale);
                bool midFront = b <= u_thickness * 0.08 + mid * 0.01 + slack;
                bool midDeep = b >= u_thickness;
                if (!midFront && !midDeep && dot(surfaceAt(qP, qL, mid, size) - P, N) <= lift) midFront = true;
                if (!midFront && !midDeep) { blocked = true; break; }
                if (midDeep == lastDeep) lo = mid; else hi = mid;
            }
            if (blocked) {
                if (deep) entered = lo;
                break;
            }
        }
        if (front) entered = -1.0;
        last = t;
        lastDeep = deep;
    }
    if (blocked) {
        // The nearer the blocker, the harder the contact: one met at the far end of the march is half a shadow, not a whole one.
        float reach = clamp(entered / u_length, 0.0, 1.0);
        occluded = 1.0 - reach * reach;
    }
    return occluded;
}

// What both passes work out for a pixel before the march: the light's direction, the surface point, its view depth and how much of
// the shadow distance leaves (near), the depth buffer's normal and how squarely it faces the light. False where there is no
// contact shadow to look for: the pixel is past the fade, or turned from the light.
bool contactSetup(ivec2 c, float d, ivec2 size, out vec4 lightDir, out vec4 lightColor, out ivec2 tiles, out vec3 L, out vec3 P,
                  out float viewDepth, out float near, out float slack, out vec3 N, out float facing) {
    findSun(lightDir, lightColor, tiles);
    float az = radians(u_sunAzimuth);
    float el = radians(u_sunElevation);
    L = (u_followSun > 0.5 && lightDir.w > 0.5) ? lightDir.xyz
           : vec3(cos(el) * sin(az), sin(el), cos(el) * cos(az));

    P = worldFromDepth(uvOfTexel(c, size), d);
    // A contact shadow is a detail of what is near. Far off, the depth buffer is too coarse to tell a surface from the
    // one behind it, and a ray skimming distant ground finds blockers in its own rounding: it fades out over distance.
    // The camera plane is at mid-depth in an orthographic view.
    viewDepth = u_camera.w > 0.5 ? (u_projection * vec4(P, 1.0)).w
                                 : abs(d - 0.5) * contactOrthographicDepthScale();
    near = 1.0 - smoothstep(u_fadeStart, max(u_fadeEnd, u_fadeStart + 1.0), viewDepth);
    if (near <= 0.0) return false;
    // What the buffer can resolve grows with distance, so the test for being in front of a surface does too.
    slack = viewDepth * 0.002;
    // Every tested blocker, including the interval refinement, must be
    // deeper than slack + 0.08 * thickness + t * 0.01 and shallower than
    // thickness. An empty interval cannot cast a contact shadow.
    if (slack + u_thickness * 0.08 >= u_thickness) return false;
    // A surface that faces away from the sun is already dark, and a shadow on it is a second one: the term fades out before
    // the terminator instead of speckling the dark side. The normal is the depth buffer's own, from the nearer neighbour on
    // each axis (the same pick the occlusion passes make, so a silhouette does not average into a normal facing neither).
    float dl = depthAt(c + ivec2(-1, 0), size);
    float dr = depthAt(c + ivec2( 1, 0), size);
    float dd = depthAt(c + ivec2(0, -1), size);
    float du = depthAt(c + ivec2(0,  1), size);
    vec3 ax = abs(screenDepthDelta(dr, d)) < abs(screenDepthDelta(dl, d)) ? worldAt(c + ivec2(1, 0), size) - P : P - worldAt(c + ivec2(-1, 0), size);
    vec3 ay = abs(screenDepthDelta(du, d)) < abs(screenDepthDelta(dd, d)) ? worldAt(c + ivec2(0, 1), size) - P : P - worldAt(c + ivec2(0, -1), size);
    N = normalize(cross(ax, ay));
    if (dot(N, viewDirection(P)) < 0.0) N = -N;
    facing = smoothstep(0.02, 0.25, dot(N, L));
    if (facing <= 0.0) return false;
    // What stands between a point and the sun stands above the plane the point lies in, on the side the sun is. A ray leaving a
    // rounded thing toward the sun goes behind the thing's own near side as the picture sees it (an arm, a leg, a post thinner
    // than u_thickness): that surface lies below the plane, and a convex thing does not shadow the side of it that faces the
    // light. Counted, it laid a stripe along every facet of a curved surface lit from behind.
    return true;
}

${kind === 'march' ? CONTACT_MARCH_MAIN : CONTACT_APPLY_MAIN}
#pragma end

`;
    return Material.compileShader(source);
}

/** One of the SSR passes: the shared params and helpers, and the pass's own main. */
function ssrPass(kind: 'trace' | 'resolve' | 'temporal' | 'apply'): ShaderHandle {
    const extra = kind === 'temporal' ? `
#pragma param u_historyValid float default(0) range(0,1)
#pragma param u_prevViewProjection0 color default(1,0,0,0)
#pragma param u_prevViewProjection1 color default(0,1,0,0)
#pragma param u_prevViewProjection2 color default(0,0,1,0)
#pragma param u_prevViewProjection3 color default(0,0,0,1)
#pragma param u_feedback texture default(black)` : '';
    const pyramid = kind === 'trace' ? '\n#pragma param u_pass_ssr_depth texture default(black) texel(data)' : '';
    const main = kind === 'trace' ? SSR_TRACE_MAIN : kind === 'resolve' ? SSR_RESOLVE_MAIN : kind === 'temporal' ? SSR_TEMPORAL_MAIN : SSR_APPLY_MAIN;
    const source = `#pragma shader "PP SSR ${kind}"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
${SSR_PARAMS}${kind === 'apply' ? '' : '\n#pragma highprecision'}${extra}${pyramid}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
uniform highp sampler2D u_gbuffer;
out vec4 fragColor;

${SSAO_GLSL}
${WET_SURFACE_GLSL}
${BASIN_GLSL}
${GBUFFER_GLSL}
${ENV_GLSL}
${SSR_GLSL}
${SSR_HELPERS}
${kind === 'trace' ? SSR_PYRAMID_GLSL : ''}
${main}
#pragma end
`;
    return Material.compileShader(source);
}

export const lightingEffects = {
    /**
     * Temporal anti-aliasing. The engine shifts the picture by a sub-pixel amount each
     * frame and keeps this pass's last output as `u_history`; this blends the two.
     */
    createTaa(): ShaderHandle {
        const GLSL = `
vec3 toYCoCg(vec3 c) {
    return vec3(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b);
}
vec3 fromYCoCg(vec3 c) {
    return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}
/// Weighs a pixel by 1 / (1 + peak): an HDR highlight cannot dominate the average.
vec3 compress(vec3 c) { return c / (1.0 + max(max(c.r, c.g), c.b)); }
vec3 expand(vec3 c) { return c / max(1.0 - max(max(c.r, c.g), c.b), 1e-4); }`;
        const source = `#pragma shader "PP TAA"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_blend float default(0.1) range(0.02,1)
#pragma param u_objectMotion float default(1) range(0,1)
#pragma param u_historyValid float default(0) range(0,1)
#pragma param u_jitter color default(0,0,0,0)
#pragma param u_prevViewProjection0 color default(1,0,0,0)
#pragma param u_prevViewProjection1 color default(0,1,0,0)
#pragma param u_prevViewProjection2 color default(0,0,1,0)
#pragma param u_prevViewProjection3 color default(0,0,0,1)
#pragma param u_history texture default(black)
#pragma param u_velocity texture default(black)
${TEMPORAL_COVERAGE_PARAMS}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}

${OBJECT_MOTION_DEPTH_GLSL}
${TEMPORAL_REPROJECT_GLSL}
${GLSL}

/// The history at a uv, by a Catmull-Rom fit in five taps. A bilinear fetch at a fractional offset blurs the picture a little, and every frame
/// resamples the frame before it, so the blur accumulates: the softness of a temporal pass and the smear of a moving one.
vec3 historyBicubic(vec2 uv) {
    vec2 texSize = vec2(textureSize(u_history, 0));
    vec2 samplePos = uv * texSize;
    vec2 tc1 = floor(samplePos - 0.5) + 0.5;
    vec2 f = samplePos - tc1;
    vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    vec2 w3 = f * f * (-0.5 + 0.5 * f);
    vec2 w12 = w1 + w2;
    vec2 tc0 = (tc1 - 1.0) / texSize;
    vec2 tc3 = (tc1 + 2.0) / texSize;
    vec2 tc12 = (tc1 + w2 / w12) / texSize;
    vec3 sum = texture(u_history, vec2(tc12.x, tc0.y)).rgb * (w12.x * w0.y)
             + texture(u_history, vec2(tc0.x, tc12.y)).rgb * (w0.x * w12.y)
             + texture(u_history, vec2(tc12.x, tc12.y)).rgb * (w12.x * w12.y)
             + texture(u_history, vec2(tc3.x, tc12.y)).rgb * (w3.x * w12.y)
             + texture(u_history, vec2(tc12.x, tc3.y)).rgb * (w12.x * w3.y);
    float weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
    // The lobes on either side of the fit are negative, so a bright texel beside a dark one overshoots: no light below black.
    return max(sum / weight, vec3(0.0));
}

void main() {
    ivec2 size = textureSize(u_texture, 0);
    vec2 texel = 1.0 / vec2(size);
    // The frame was drawn shifted by this frame's jitter: read it back where the unshifted picture is, or the
    // output, which is mostly this frame wherever the history is clipped, moves with the jitter.
    vec2 uvNow = v_texCoord + u_jitter.xy * 0.5;
    vec4 cur = texture(u_texture, uvNow);

    // The surface this output pixel shows is the one drawn at uvNow: its depth and its point are read there too, so a
    // still point projects back to v_texCoord and the history is read where the unshifted picture has it.
    ivec2 dsize = textureSize(u_sceneDepth, 0);
    float d = depthAt(screenTexel(uvNow, dsize), dsize);
    vec4 prev = temporalPreviousClip(uvNow, d);
    vec2 puv = prev.xy / max(prev.w, 1e-6) * 0.5 + 0.5;
    bool inFront = prev.w > 1e-6;
    // A surface that moved by itself: the frame drew its displacement in a pass of its own, and where what it
    // drew is the surface the scene shows here (its depth agrees), that displacement says where this pixel was
    // — the camera's does not know about it. Anywhere else the camera's answer stands.
    ivec2 vsize = textureSize(u_velocity, 0);
    vec4 vel = texelFetch(u_velocity, screenTexel(uvNow, vsize), 0);
    if (u_objectMotion > 0.5 && objectMotionMatchesDepth(vel, d)) {
        puv = v_texCoord + vel.xy;
        inFront = true;
    }
    bool seen = u_historyValid > 0.5 && inFront
             && puv.x >= 0.0 && puv.x <= 1.0 && puv.y >= 0.0 && puv.y <= 1.0;
    if (!seen) { fragColor = cur; return; }

    // Neighbours that see a different share of sky cannot vouch for old colour
    // on this pixel. Fully covered and fully open interiors keep the same filter.
    float coverage = temporalCoverage(uvNow);
    vec3 m1 = vec3(0.0), m2 = vec3(0.0);
    float total = 0.0;
    for (int y = -1; y <= 1; ++y) {
        for (int x = -1; x <= 1; ++x) {
            vec2 uv = uvNow + vec2(float(x), float(y)) * texel;
            float weight = temporalCoverageWeight(uv, coverage);
            vec3 s = toYCoCg(compress(textureLod(u_texture, uv, 0.0).rgb));
            m1 += s * weight;
            m2 += s * s * weight;
            total += weight;
        }
    }
    vec3 mean = m1 / total;
    vec3 sigma = sqrt(max(m2 / total - mean * mean, vec3(0.0)));
    vec3 hist = toYCoCg(compress(historyBicubic(puv)));
    // Pulled toward the neighbourhood's mean until it sits inside the box the
    // current frame spans: what it clips is what no longer matches.
    vec3 lo = mean - sigma * 1.25;
    vec3 hi = mean + sigma * 1.25;
    vec3 dir = hist - mean;
    vec3 over = max(abs(dir) / max((hi - lo) * 0.5, vec3(1e-5)), vec3(1.0));
    hist = mean + dir / max(max(over.x, over.y), over.z);

    // A fast-moving pixel trusts the new frame more: its history is thin.
    float speed = length((puv - v_texCoord) / texel);
    float blend = mix(u_blend, min(u_blend * 4.0, 1.0), clamp(speed, 0.0, 1.0));
    vec3 outY = mix(hist, toYCoCg(compress(cur.rgb)), blend);
    fragColor = vec4(expand(fromYCoCg(outY)), cur.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Temporal upscaling. The frame is drawn smaller than it is shown, shifted a sub-pixel amount each frame; this pass reads that small
     * frame and the history, which is the size of the output, and writes the output. Where the history still matches it holds the
     * detail that every earlier shift of the pattern uncovered, so the picture is sharper than the frame it came from. Everything the
     * chain does after this pass runs at the output's size; what is before it runs at the frame's. At the output's own size it is TAA.
     */
    createTsr(): ShaderHandle {
        const GLSL = `
vec3 toYCoCg(vec3 c) {
    return vec3(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b);
}
vec3 fromYCoCg(vec3 c) {
    return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}
vec3 compress(vec3 c) { return c / (1.0 + max(max(c.r, c.g), c.b)); }
vec3 expand(vec3 c) { return c / max(1.0 - max(max(c.r, c.g), c.b), 1e-4); }`;
        const source = `#pragma shader "PP TSR"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_blend float default(0.1) range(0.02,1)
#pragma param u_clip float default(1.5) range(0.75,3)
#pragma param u_sharpness float default(2) range(0.5,6)
#pragma param u_objectMotion float default(1) range(0,1)
#pragma param u_upscale float default(1) range(0,1)
#pragma param u_historyValid float default(0) range(0,1)
#pragma param u_jitter color default(0,0,0,0)
#pragma param u_prevViewProjection0 color default(1,0,0,0)
#pragma param u_prevViewProjection1 color default(0,1,0,0)
#pragma param u_prevViewProjection2 color default(0,0,1,0)
#pragma param u_prevViewProjection3 color default(0,0,0,1)
#pragma param u_history texture default(black)
#pragma param u_velocity texture default(black)
${TEMPORAL_COVERAGE_PARAMS}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}

${OBJECT_MOTION_DEPTH_GLSL}
${TEMPORAL_REPROJECT_GLSL}
${GLSL}

/// The history at a uv, by a Catmull-Rom fit in five taps. A bilinear fetch at a fractional offset blurs the picture a little, and every frame
/// resamples the frame before it, so the blur accumulates: the softness of a temporal pass and the smear of a moving one.
vec3 historyBicubic(vec2 uv) {
    vec2 texSize = vec2(textureSize(u_history, 0));
    vec2 samplePos = uv * texSize;
    vec2 tc1 = floor(samplePos - 0.5) + 0.5;
    vec2 f = samplePos - tc1;
    vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    vec2 w3 = f * f * (-0.5 + 0.5 * f);
    vec2 w12 = w1 + w2;
    vec2 tc0 = (tc1 - 1.0) / texSize;
    vec2 tc3 = (tc1 + 2.0) / texSize;
    vec2 tc12 = (tc1 + w2 / w12) / texSize;
    vec3 sum = texture(u_history, vec2(tc12.x, tc0.y)).rgb * (w12.x * w0.y)
             + texture(u_history, vec2(tc0.x, tc12.y)).rgb * (w0.x * w12.y)
             + texture(u_history, vec2(tc12.x, tc12.y)).rgb * (w12.x * w12.y)
             + texture(u_history, vec2(tc3.x, tc12.y)).rgb * (w3.x * w12.y)
             + texture(u_history, vec2(tc12.x, tc3.y)).rgb * (w12.x * w3.y);
    float weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
    // The lobes on either side of the fit are negative, so a bright texel beside a dark one overshoots: no light below black.
    return max(sum / weight, vec3(0.0));
}

void main() {
    ivec2 size = textureSize(u_texture, 0);
    vec2 texel = 1.0 / vec2(size);
    // The frame was drawn shifted by this frame's jitter: the output pixel's content is where the shifted frame has it.
    vec2 uvNow = v_texCoord + u_jitter.xy * 0.5;
    vec2 pos = uvNow * vec2(size) - 0.5;
    ivec2 base = ivec2(floor(pos + 0.5));
    vec2 uvC = (vec2(base) + 0.5) * texel;
    float coverage = temporalCoverage(uvC);

    // The frame's pixels around this output pixel, weighed by how near their centres are (in the frame's own pixels): the picture
    // the frame alone says, and the neighbourhood the history has to look like.
    vec3 acc = vec3(0.0);
    float wsum = 0.0;
    vec3 m1 = vec3(0.0);
    vec3 m2 = vec3(0.0);
    float total = 0.0;
    for (int y = -1; y <= 1; ++y) {
        for (int x = -1; x <= 1; ++x) {
            ivec2 at = base + ivec2(x, y);
            vec3 c = compress(texelFetch(u_texture, clamp(at, ivec2(0), size - 1), 0).rgb);
            vec2 d = vec2(at) - pos;
            float w = exp(-u_sharpness * dot(d, d));
            acc += c * w;
            wsum += w;
            vec3 y3 = toYCoCg(c);
            vec2 uv = (vec2(at) + 0.5) * texel;
            float weight = temporalCoverageWeight(uv, coverage);
            m1 += y3 * weight;
            m2 += y3 * y3 * weight;
            total += weight;
        }
    }
    vec3 mean = m1 / total;
    vec3 sigma = sqrt(max(m2 / total - mean * mean, vec3(0.0)));
    vec3 curC = acc / max(wsum, 1e-5);
    float alpha = texelFetch(u_texture, clamp(base, ivec2(0), size - 1), 0).a;
    vec3 curY = toYCoCg(curC);

    // The nearest pixel of the frame: the surface it shows, and where that surface was a frame ago. The output pixel sits a little off
    // its centre, and the history is read the same little off where that surface was.
    ivec2 dsize = textureSize(u_sceneDepth, 0);
    float d = depthAt(screenTexel(uvC, dsize), dsize);
    vec4 prev = temporalPreviousClip(uvC, d);
    vec2 puv = prev.xy / max(prev.w, 1e-6) * 0.5 + 0.5 + (uvNow - uvC);
    bool inFront = prev.w > 1e-6;
    ivec2 vsize = textureSize(u_velocity, 0);
    vec4 vel = texelFetch(u_velocity, screenTexel(uvC, vsize), 0);
    if (u_objectMotion > 0.5 && objectMotionMatchesDepth(vel, d)) {
        puv = v_texCoord + vel.xy;
        inFront = true;
    }
    bool seen = u_historyValid > 0.5 && inFront
             && puv.x >= 0.0 && puv.x <= 1.0 && puv.y >= 0.0 && puv.y <= 1.0;
    if (!seen) { fragColor = vec4(expand(curC), alpha); return; }

    vec3 hist = toYCoCg(compress(historyBicubic(puv)));
    // The frame is smaller than the output, so its neighbourhood is a coarse witness of the detail the history holds: the box is
    // wider than TAA's, and what it still clips is what no longer matches.
    vec3 lo = mean - sigma * u_clip;
    vec3 hi = mean + sigma * u_clip;
    vec3 dir = hist - mean;
    vec3 over = max(abs(dir) / max((hi - lo) * 0.5, vec3(1e-5)), vec3(1.0));
    hist = mean + dir / max(max(over.x, over.y), over.z);

    vec2 outTexel = 1.0 / vec2(textureSize(u_history, 0));
    float speed = length((puv - v_texCoord) / outTexel);
    float blend = mix(u_blend, min(u_blend * 4.0, 1.0), clamp(speed, 0.0, 1.0));
    vec3 outY = mix(hist, curY, blend);
    fragColor = vec4(expand(fromYCoCg(outY)), alpha);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /** One level of the SSR's depth pyramid: the first from the depth, each after it from the level before. */
    createSsrDepthLevel(first: boolean): ShaderHandle { return ssrDepthLevel(first); },
    /** The SSR's depth pyramid laid out in the one texture the trace reads. */
    createSsrDepthAtlas(): ShaderHandle { return ssrDepthAtlas(); },
    /**
     * Screen-space reflections, in four passes after the depth pyramid (Stochastic Screen-Space Reflections, Stachowiak 2015). TRACE,
     * at half size: each pixel sends one ray off its surface, the mirror direction for a polished one and, for a rougher one, a
     * direction drawn from its GGX lobe over the normals the eye can see, a different one each frame; the ray is clipped to what the
     * picture shows and crosses the screen through the pyramid of nearest depths (Hi-Z, Uludag 2014), skipping every cell it is in
     * front of all of, and the first pixel whose surface it reaches, by less than `u_thickness` behind it, is the hit. A ray that finds
     * nothing takes the environment the surface's own shading reflects. RESOLVE: each pixel takes the rays of its neighbours on the
     * same surface, as far round as its roughness spreads them. TEMPORAL: what this pixel saw last frame, carried with the surface,
     * held to the range of colours about it now, and blended in, the more the rougher it is. APPLY: laid over the picture by the share
     * a surface reflects, a Schlick Fresnel times its gloss.
     */
    createSsrTrace(): ShaderHandle { return ssrPass('trace'); },
    createSsrResolve(): ShaderHandle { return ssrPass('resolve'); },
    createSsrTemporal(): ShaderHandle { return ssrPass('temporal'); },
    createSsrApply(): ShaderHandle { return ssrPass('apply'); },
    /**
     * Screen-space global illumination, pass 1 of 2: what each surface receives from the others. From each surface a few
     * rays leave over its hemisphere (cosine weighted, around the normal the G-buffer holds), each is marched a short way in
     * the depth buffer, and what it lands on contributes the colour it is lit with — a red wall tints the white floor beside
     * it, a sunlit patch lights the shade next to it. The scene's colour stands for the light a surface gives out (its direct
     */
    createSsgiGather(): ShaderHandle {
        const GLSL = `
const int SSGI_RAYS_MAX = 8;
const int SSGI_STEPS_MAX = 6;
${IGN_GLSL}
/// A direction over the hemisphere of N, cosine weighted, from two numbers in [0, 1).
vec3 cosineDirection(vec3 N, float u, float v) {
    float r = sqrt(u);
    float phi = 6.2831853 * v;
    vec3 up = abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 T = normalize(cross(up, N));
    vec3 B = cross(N, T);
    return normalize(T * (r * cos(phi)) + B * (r * sin(phi)) + N * sqrt(max(1.0 - u, 0.0)));
}`;
        const source = `#pragma shader "PP SSGI Gather"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_radius float default(150) range(0.05,1500)
#pragma param u_thickness float default(30) range(0.01,300)
#pragma param u_maxBounce float default(3) range(0.5,16)
#pragma param u_ssgiRays float default(8) range(1,8)
#pragma param u_ssgiSteps float default(6) range(1,6)
#pragma gbuffer
#pragma highprecision

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
uniform sampler2D u_gbuffer;
out vec4 fragColor;

${SSAO_GLSL}
${GBUFFER_GLSL}
${GLSL}

void main() {
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    float d = depthAt(c, size);
    if (d >= 1.0) { fragColor = vec4(0.0); return; }
    Surface sf = readSurface(c);
    if (!sf.known) { fragColor = vec4(0.0); return; }

    vec3 P = worldFromDepth(uvOfTexel(c, size), d);
    vec3 N = sf.normal;
    if (dot(N, viewDirection(P)) < 0.0) N = -N;

    float rot = ign(gl_FragCoord.xy);
    float turn = ign(gl_FragCoord.yx + vec2(5.588238 * u_time.x * 60.0, 0.0));
    vec3 gathered = vec3(0.0);
    float rays = clamp(floor(u_ssgiRays + 0.5), 1.0, float(SSGI_RAYS_MAX));
    float marchSteps = clamp(floor(u_ssgiSteps + 0.5), 1.0, float(SSGI_STEPS_MAX));
    // Orthographic clip W is constant. Convert window-depth differences to world units using the projection's Z row.
    vec3 depthRow = vec3(u_projection[0].z, u_projection[1].z, u_projection[2].z);
    float orthoDepthScale = (1.0 - sceneClipNearZ()) / max(length(depthRow), 1e-12);
    for (int k = 0; k < SSGI_RAYS_MAX; ++k) {
        if (float(k) >= rays) break;
        float u = fract((float(k) + 0.5) / rays + rot);
        float v = fract(float(k) * 0.61803399 + turn);
        vec3 dir = cosineDirection(N, u, v);
        for (int i = 1; i <= SSGI_STEPS_MAX; ++i) {
            if (float(i) > marchSteps) break;
            float f = float(i) / marchSteps;
            float t = u_radius * f * f;
            vec3 Q = P + N * (u_radius * 0.01) + dir * t;
            vec4 q = u_projection * vec4(Q, 1.0);
            if (q.w <= 1e-4) break;
            vec2 uv = q.xy / q.w * 0.5 + 0.5;
            if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
            ivec2 tx = screenTexel(uv, size);
            float surfaceDepth = depthAt(tx, size);
            if (surfaceDepth >= 1.0) continue;
            float behind = u_camera.w > 0.5
                ? q.w - sceneViewDepth(uvOfTexel(tx, size), surfaceDepth)
                : (sceneDepthFromClip(q) - surfaceDepth) * orthoDepthScale;
            if (behind > u_thickness * 0.05 && behind < u_thickness) {
                // What that surface gives out, less as it is further: the light of a far wall is spread thin.
                vec3 hit = min(texture(u_texture, uv).rgb, vec3(u_maxBounce));
                gathered += hit * (1.0 - f * 0.6);
                break;
            }
        }
    }
    fragColor = vec4(gathered / rays, 1.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Screen-space global illumination, pass 2 of 2: the bounce, cleaned and laid over the picture. Each pixel averages the
     * gathered light of the pixels around it that lie on the same surface (close in depth, facing the same way), which turns
     * eight noisy rays into something near two hundred; what the receiver adds is that light times its own colour, since
     * light that bounced off a surface carries the surface's tint, so a grey wall bounces grey.
     */
    createSsgiApply(): ShaderHandle {
        const source = `#pragma shader "PP SSGI Apply"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
// The scene's albedo, beside its surface record (alpha 1 where a surface wrote one); black is "none written".
#pragma param u_sceneAlbedo texture default(black) texel(data)
#pragma param u_intensity float default(1) range(0,4)
#pragma param u_ssgiKernel float default(5) range(3,5)
#pragma gbuffer

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
uniform sampler2D u_gbuffer;
out vec4 fragColor;

${SSAO_GLSL}
${GBUFFER_GLSL}

void main() {
    vec4 src = texture(u_sceneTexture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    float d = depthAt(c, size);
    Surface sf = readSurface(c);
    if (d >= 1.0 || !sf.known || u_intensity <= 0.0) { fragColor = src; return; }

    vec3 P = worldFromDepth(uvOfTexel(c, size), d);
    // Size the kernel on the receiver's plane. The depth two pixels to
    // the right could be open sky or behind a cliff, expanding a filter
    // meant for the foreground over the entire background.
    ivec2 gatherSize = textureSize(u_texture, 0);
    ivec2 centre = screenTexel(v_texCoord, gatherSize);
    vec2 one = vec2(1.0 / float(gatherSize.x), 0.0);
    float reach = max(length(worldFromDepth(uvOfTexel(c, size) + one, d) - P), 1e-3);
    vec3 sum = vec3(0.0);
    float wsum = 0.0;
    int kernelHalf = u_ssgiKernel < 4.0 ? 1 : 2;
    for (int j = -2; j <= 2; ++j) {
        if (abs(j) > kernelHalf) continue;
        for (int i = -2; i <= 2; ++i) {
            if (abs(i) > kernelHalf) continue;
            // Use the geometry that actually launched this ray bundle.
            // A linear colour sample here mixes the neighbours before
            // their depth and normals have been tested.
            ivec2 tap = centre + ivec2(i, j);
            if (any(lessThan(tap, ivec2(0))) || any(greaterThanEqual(tap, gatherSize))) continue;
            vec2 uv = uvOfTexel(tap, gatherSize);
            ivec2 t = screenTexel(uv, size);
            float dt = depthAt(t, size);
            if (dt >= 1.0) continue;
            Surface st = readSurface(t);
            if (!st.known || st.water != sf.water) continue;
            // The same surface: nearby in the world and facing the same way.
            vec3 delta = worldFromDepth(uvOfTexel(t, size), dt) - P;
            float apart2 = dot(delta, delta) / (reach * reach);
            float plane = dot(delta, sf.normal) / reach;
            float w = exp(-apart2 * 0.0625 - plane * plane * 0.5) * pow(max(dot(sf.normal, st.normal), 0.0), 8.0);
            sum += texelFetch(u_texture, tap, 0).rgb * w;
            wsum += w;
        }
    }
    vec3 gathered = wsum > 1e-4 ? sum / wsum : vec3(0.0);
    // The bounced light is reflected by the receiver's own diffuse colour, which it wrote beside its normal; a surface
    // that wrote none (a shader older than the attachment) has it guessed from the picture, kept below white.
    vec4 written = texelFetch(u_sceneAlbedo, min(c, textureSize(u_sceneAlbedo, 0) - ivec2(1)), 0);
    float lum = max(dot(src.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.02);
    vec3 albedo = written.a > 0.5 ? written.rgb
                                  : mix(vec3(0.55), clamp(src.rgb / lum, vec3(0.0), vec3(1.6)) * 0.55, 0.7);
    fragColor = vec4(src.rgb + albedo * gathered * u_intensity, src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Contact shadows: the small, sharp shadows a shadow map is too coarse to hold — a lamp's foot on the ground, a
     * fold of cloth, the crack under a door. From each pixel a short ray is marched toward the sun in the depth buffer; a
     * step that lands just behind what the buffer shows is a surface standing between this point and the light. It is
     * laid over the finished picture, so what it takes away is the light the sun put there and nothing else: the sun's
     * diffuse share of the pixel (the surface's own colour times the sun's, by how squarely it faces it, where the sun's
     * shadow map lets it through). The sky, the ambient and the other lights stay, so a shadowed point is as bright as a
     * point turned away from the sun, not darker, and a point the shadow map has already put in shadow loses nothing twice.
     * A surface that wrote no colour of its own falls back to darkening the picture, by what the shadow map left lit.
     */
    /**
     * Contact shadows: the small, sharp shadows a shadow map is too coarse to hold — a lamp's foot on the ground, a
     * fold of cloth, the crack under a door. From each pixel a short ray is marched toward the sun in the depth buffer; a
     * step that lands just behind what the buffer shows is a surface standing between this point and the light. It is
     * laid over the finished picture, so what it takes away is the light the sun put there and nothing else: the sun's
     * diffuse share of the pixel (the surface's own colour times the sun's, by how squarely it faces it, where the sun's
     * shadow map lets it through). The sky, the ambient and the other lights stay, so a shadowed point is as bright as a
     * point turned away from the sun, not darker, and a point the shadow map has already put in shadow loses nothing twice.
     * A surface that wrote no colour of its own falls back to darkening the picture, by what the shadow map left lit.
     *
     * Two passes: the march, at the size the quality level gives it (`contactShadowResolution`), writes how much of each
     * pixel's light is blocked; the laying over, at full size, reads that back from the march's pixels on the same surface.
     */
    createContactShadows(): ShaderHandle { return contactShadowsPass('apply'); },
    /** Contact shadows, pass 1 of 2: how much of each pixel's sun is blocked, at the march's size. */
    createContactShadowsMarch(): ShaderHandle { return contactShadowsPass('march'); },
    /** Contact shadows, pass 2 of 2: the march's result read back at full size and laid over the picture. */
    createContactShadowsApply(): ShaderHandle { return contactShadowsPass('apply'); },
    /**
     * Light shafts: the sun's light through whatever stands between it and the camera, found in
     * screen space. From each pixel a short march toward the sun's position on screen collects
     * how much of the way is open sky; a pixel behind a branch or a building sees little of it
     * and one in the open sees all of it.
     */
    createLightShafts(pass: 'standalone' | 'source' | 'apply' = 'standalone'): ShaderHandle {
        const sourceOnly = pass === 'source';
        const source = `#pragma shader "PP Light Shafts${sourceOnly ? ' Source' : ''}"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_hasSceneDepth float default(1)
#pragma param u_hasResolvedCoverage float default(0) ui(hidden)
#pragma param u_sceneCoverageSource texture default(black)
#pragma param u_sunColor color default(1,0.85,0.6,1)
#pragma param u_intensity float default(0.6) range(0,3)
#pragma param u_sunAzimuth float default(40) range(0,360)
#pragma param u_sunElevation float default(25) range(-90,90)
#pragma param u_decay float default(0.96) range(0.8,1)
#pragma param u_reach float default(0.6) range(0.1,1)
#pragma param u_followSun float default(1) range(0,1)
#pragma param u_shaftSunRadius float default(${SKY_SUN_RADIUS_DEGREES}) ui(hidden)
#pragma param u_shaftOvercast float default(0) ui(hidden)
${SKY_SUN_HORIZON_PARAMS}
${sourceOnly ? '' : SKY_GEOMETRY_PASS_PARAMS}
${sourceOnly ? '#pragma highprecision' : qualityUniformParam('lightShaftSamples')}
#pragma lights

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
${pass === 'apply' ? 'uniform sampler2D u_sceneTexture;' : ''}
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

const int SAMPLES_MAX = ${qualityUniformMax('lightShaftSamples')};

${IGN_GLSL}
${sourceOnly ? '' : ADDITIVE_SKY_LAYER_GLSL}
${SKY_SUN_HORIZON_GLSL}
${RAY_START_GLSL}

float shaftSkyOpenAt(ivec2 pixel, ivec2 size, bool hasCoverage) {
    ivec2 t = clamp(pixel, ivec2(0), size - ivec2(1));
    if (hasCoverage) {
        // The sky fills alpha later in the chain. Read the original resolved opacity here.
        float covered = texelFetch(u_sceneCoverageSource, t, 0).a;
        return covered >= ${SCENE_FULL_COVERAGE_ALPHA} ? 0.0 : 1.0 - covered;
    }
    return texelFetch(u_sceneDepth, t, 0).r >= 1.0 ? 1.0 : 0.0;
}

float shaftSkyOpen(vec2 uv, ivec2 size, bool hasCoverage) {
    return shaftSkyOpenAt(ivec2(floor(uv * vec2(size))), size, hasCoverage);
}

vec3 shaftSunDirection(vec4 lightDir, bool follow) {
    float az = radians(u_sunAzimuth);
    float el = radians(u_sunElevation);
    return follow ? lightDir.xyz : vec3(cos(el) * sin(az), sin(el), cos(el) * cos(az));
}

${pass !== 'apply' ? `
// The fraction of a disc before a straight edge at x, in units of its radius.
float shaftDiscBefore(float x) {
    x = clamp(x, -1.0, 1.0);
    return 0.5 + (asin(x) + x * sqrt(max(1.0 - x * x, 0.0))) * 0.3183098862;
}

${sourceOnly ? `
// Integrate the area of a projected disc above a horizontal texel boundary.
// X is in radii from the centre; the tilted ellipse has a vertical centre of
// shear * x and a half-height of height * sqrt(1 - x*x).
float shaftEllipseStrip(float low, float high, float line, float shear, float height) {
    if (high <= low) return 0.0;
    float arc = 3.141592654 * (shaftDiscBefore(high) - shaftDiscBefore(low));
    float mid = 0.5 * (low + high);
    float centre = shear * mid;
    float reach = height * sqrt(max(1.0 - mid * mid, 0.0));
    if (line >= centre + reach) return 0.0;
    if (line <= centre - reach) return height * arc;
    return 0.5 * height * arc + (centre - line) * (high - low);
}

float shaftEllipseAbove(float low, float high, float line, float shear, float height) {
    float span2 = shear * shear + height * height;
    float crossing = span2 - line * line;
    if (crossing <= 0.0) {
        return line >= 0.0 ? 0.0 : height * 3.141592654 * (shaftDiscBefore(high) - shaftDiscBefore(low));
    }
    float offset = height * sqrt(crossing);
    vec2 split = clamp((shear * line + vec2(-offset, offset)) / span2, low, high);
    return shaftEllipseStrip(low, split.x, line, shear, height)
         + shaftEllipseStrip(split.x, split.y, line, shear, height)
         + shaftEllipseStrip(split.y, high, line, shear, height);
}

float shaftDiscTexels(vec2 centre, vec2 axisX, float height, ivec2 lo, ivec2 hi, ivec2 size, bool hasCoverage) {
    float open = 0.0;
    // At most thirteen texels per axis while the projected radii are below 6 px.
    for (int x = lo.x; x <= hi.x; ++x) {
        vec2 strip = clamp((vec2(float(x), float(x + 1)) - centre.x) / axisX.x, -1.0, 1.0);
        float above = shaftEllipseAbove(strip.x, strip.y, float(lo.y) - centre.y, axisX.y, height);
        for (int y = lo.y; y <= hi.y; ++y) {
            float next = shaftEllipseAbove(strip.x, strip.y, float(y + 1) - centre.y, axisX.y, height);
            open += max(above - next, 0.0) * shaftSkyOpenAt(ivec2(x, y), size, hasCoverage);
            above = next;
        }
    }
    return clamp(open / (3.141592654 * height), 0.0, 1.0);
}

` : ''}

${sourceOnly ? `float shaftCoverageAt(vec2 point, ivec2 size, bool hasCoverage) {
    vec2 texel = point - 0.5;
    ivec2 base = ivec2(floor(texel));
    vec2 f = fract(texel);
    float a = shaftSkyOpenAt(base, size, hasCoverage);
    float b = shaftSkyOpenAt(base + ivec2(1, 0), size, hasCoverage);
    float c = shaftSkyOpenAt(base + ivec2(0, 1), size, hasCoverage);
    float d = shaftSkyOpenAt(base + ivec2(1, 1), size, hasCoverage);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}` : ''}

float shaftSunOpen(vec2 sunUv, vec3 sun, float clipW, ivec2 size, bool hasCoverage, float sunRadius) {
    // The projection's derivatives in the tangent plane of the sun direction.
    // At the edge, use the footprint at the boundary to avoid extrapolating near clipW = 0.
    vec2 ndc = clamp(sunUv * 2.0 - 1.0, vec2(-1.0), vec2(1.0));
    vec3 rowW = vec3(u_projection[0].w, u_projection[1].w, u_projection[2].w);
    vec3 rowX = vec3(u_projection[0].x, u_projection[1].x, u_projection[2].x) - ndc.x * rowW;
    vec3 rowY = vec3(u_projection[0].y, u_projection[1].y, u_projection[2].y) - ndc.y * rowW;
    vec3 acrossX = rowX - dot(rowX, sun) * sun;
    vec3 acrossY = rowY - dot(rowY, sun) * sun;
    vec2 extent = vec2(length(acrossX), length(acrossY));
    float scale = 0.5 * tan(radians(sunRadius)) / clipW;
    vec2 radius = extent * scale;
    vec2 dimensions = vec2(size);
    // Extend the visible coverage to the offscreen part of the disc. Keep
    // honouring the ridge until the disc clears the frame, then fade to an
    // open-sky estimate over at least one texel.
    vec2 fadeSpan = max(radius * 0.7, 1.0 / dimensions);
    vec2 outside = abs(sunUv - clamp(sunUv, vec2(0.0), vec2(1.0)));
    vec2 beyondDisc = max(outside - radius, vec2(0.0)) / fadeSpan;
    float departure = max(beyondDisc.x, beyondDisc.y);
    if (departure >= 1.0) return 1.0;

    vec2 centre = sunUv * dimensions;
    vec2 radiusPixels = radius * dimensions;
    vec2 lo = floor(centre - radiusPixels), hi = floor(centre + radiusPixels);
    vec2 crossed = hi - lo;
    float edges = crossed.x + crossed.y;
    float open;
    if (edges == 0.0) {
        // A subpixel sun entirely in one texel cannot see adjacent sky.
        open = shaftSkyOpen(sunUv, size, hasCoverage);
    } else if (edges == 1.0) {
        bool horizontal = crossed.x > 0.0;
        float edge = horizontal ? hi.x - centre.x : hi.y - centre.y;
        float width = horizontal ? radiusPixels.x : radiusPixels.y;
        float before = shaftDiscBefore(edge / max(width, 1e-6));
        float first = shaftSkyOpenAt(ivec2(lo), size, hasCoverage);
        float second = shaftSkyOpenAt(ivec2(hi), size, hasCoverage);
        open = mix(second, first, before);
    } else {
        ${sourceOnly ? `
        // Project equally weighted samples of the disc through both tangent axes.
        // The projected axes can be skewed away from the camera's centre.
        float shear = dot(acrossX, acrossY) / max(extent.x, 1e-6);
        vec2 axisX = vec2(extent.x, shear) * scale * dimensions;
        vec2 axisY = vec2(0.0, sqrt(max(extent.y * extent.y - shear * shear, 0.0))) * scale * dimensions;
        // Integrate the original resolved coverage texels for small discs.
        // Filtering adjacent texels here would light the disc even where it
        // only grazes the ridge's edge or a texel corner.
        float footprint = max(radiusPixels.x, radiusPixels.y);
        const float preciseRadius = 5.0;
        const float filteredRadius = 6.0;
        float precise = 0.0;
        if (footprint < filteredRadius && axisY.y > 1e-6) {
            precise = shaftDiscTexels(centre, axisX, axisY.y, ivec2(lo), ivec2(hi), size, hasCoverage);
        }
        if (footprint <= preciseRadius && axisY.y > 1e-6) {
            open = precise;
        } else {
            // Area divided by an upper bound on the longest axis is a lower
            // bound on the shortest. Keep the bilinear tap centres inside
            // the disc, so rays sampled at the limb cannot borrow clear sky.
            float shortest = (axisX.x * axisY.y) / max(length(vec2(length(axisX), axisY.y)), 1e-6);
            open = 0.0;
            for (int ring = 0; ring < 4; ++ring) {
                float r = sqrt((float(ring) + 0.5) * 0.25);
                float filterWeight = smoothstep(1.41421356, 2.41421356, shortest * (1.0 - r));
                for (int sector = 0; sector < 16; ++sector) {
                    float angle = (float(sector) + 0.25 + 0.5 * float(ring & 1)) * 0.3926990817;
                    vec2 point = centre + r * (axisX * cos(angle) + axisY * sin(angle));
                    float nearest = shaftSkyOpenAt(ivec2(floor(point)), size, hasCoverage);
                    if (filterWeight > 0.0) nearest = mix(nearest, shaftCoverageAt(point, size, hasCoverage), filterWeight);
                    open += nearest;
                }
            }
            open *= 1.0 / 64.0;
            if (footprint < filteredRadius && axisY.y > 1e-6) open = mix(precise, open, smoothstep(preciseRadius, filteredRadius, footprint));
        }` : `
        // The standalone shader keeps the bounded per-pixel cost for callers assembling their own chain.
        float crossAxis = dot(acrossX, acrossY);
        vec2 tapX = vec2(extent.x, crossAxis / max(extent.x, 1e-6)) * (0.7 * scale);
        vec2 tapY = vec2(crossAxis / max(extent.y, 1e-6), extent.y) * (0.7 * scale);
        open = (shaftSkyOpen(sunUv, size, hasCoverage)
            + shaftSkyOpen(sunUv + tapX, size, hasCoverage) + shaftSkyOpen(sunUv - tapX, size, hasCoverage)
            + shaftSkyOpen(sunUv + tapY, size, hasCoverage) + shaftSkyOpen(sunUv - tapY, size, hasCoverage)) * 0.2;`}
    }
    return mix(open, 1.0, smoothstep(0.0, 1.0, departure));
}
` : ''}

${sourceOnly ? `
void main() {
    fragColor = vec4(1.0);
    bool hasCoverage = u_hasResolvedCoverage > 0.5;
    bool hasDepth = u_hasSceneDepth > 0.5;
    if (u_camera.w <= 0.5 || (!hasCoverage && !hasDepth)) return;
    vec4 lightDir, lightColor;
    ivec2 tiles;
    findSun(lightDir, lightColor, tiles);
    bool follow = u_followSun > 0.5;
    if (follow && (lightDir.w <= 0.5 || lightColor.a <= 0.0)) return;
    vec3 sun = shaftSunDirection(lightDir, follow);
    vec4 clip = u_projection * vec4(sun, 0.0);
    if (clip.w <= 1e-4) return;
    float horizonWeight = skySunHorizonWeight(lightDir);
    float radius = horizonWeight > 0.0 ? u_shaftSunRadius : ${SKY_SUN_RADIUS_DEGREES};
    ivec2 size = hasCoverage ? textureSize(u_sceneCoverageSource, 0) : textureSize(u_sceneDepth, 0);
    float open = shaftSunOpen(clip.xy / clip.w * 0.5 + 0.5, sun, clip.w, size, hasCoverage, radius);
    fragColor = vec4(open, 0.0, 0.0, 1.0);
}
` : `
void main() {
    vec4 surface;
    if (skipAdditiveSkySurface(v_texCoord, surface)) { fragColor = surface; return; }
    vec4 src = texture(${pass === 'apply' ? 'u_sceneTexture' : 'u_texture'}, v_texCoord);
    vec4 unlit = u_skyGeometryOnly > 0.5 ? surface : src;
    vec4 lightDir, lightColor;
    ivec2 tiles;
    findSun(lightDir, lightColor, tiles);
    bool follow = u_followSun > 0.5;
    if (follow && (lightDir.w <= 0.5 || lightColor.a <= 0.0)) { fragColor = unlit; return; }
    vec3 sun = shaftSunDirection(lightDir, follow);
    float horizonWeight = skySunHorizonWeight(lightDir);
    float sunVisibility = skySunVisibility(sun, horizonWeight, 1.0 - u_shaftOvercast);
    if (follow && sunVisibility > 0.0 && u_shadowParams.x > 0.5) {
        // The cloud atlas already records the light reaching this view's altitude.
        int slot = int(u_shadowParams.z) - 1;
        int cloudTile = int(u_lights[slot].spot.x) - 1;
        if (cloudTile >= 0) sunVisibility *= cloudShadow3D(viewRayOrigin(vec2(0.5)), cloudTile);
    }
    if (sunVisibility <= 0.0) { fragColor = unlit; return; }
    bool hasDepth = u_hasSceneDepth > 0.5;
    bool hasCoverage = u_hasResolvedCoverage > 0.5;
    ivec2 size = hasCoverage ? textureSize(u_sceneCoverageSource, 0) : (hasDepth ? textureSize(u_sceneDepth, 0) : ivec2(1));
    float aspect = u_viewport.x / max(u_viewport.y, 1.0);
    vec2 toSun;
    float dist;
    if (u_camera.w > 0.5) {
        // The directional sun projects at infinity, independent of the eye and near clip.
        vec4 clip = u_projection * vec4(sun, 0.0);
        // Behind the camera there is no screen position to march toward.
        if (clip.w <= 1e-4) { fragColor = unlit; return; }
        vec2 sunUv = clip.xy / clip.w * 0.5 + 0.5;
        // A short ray may end before its light source, so test the disc separately.
        if (hasCoverage || hasDepth) {
            ${pass === 'apply' ? 'sunVisibility *= texelFetch(u_texture, ivec2(0), 0).r;' : `float sunRadius = horizonWeight > 0.0 ? u_shaftSunRadius : ${SKY_SUN_RADIUS_DEGREES};
            sunVisibility *= shaftSunOpen(sunUv, sun, clip.w, size, hasCoverage, sunRadius);`}
            if (sunVisibility <= 0.0) { fragColor = unlit; return; }
        }
        toSun = (sunUv - v_texCoord) * u_reach;
        dist = length(vec2((sunUv.x - v_texCoord.x) * aspect, sunUv.y - v_texCoord.y));
    } else {
        // An orthographic camera has no place on screen for the sun: it is at infinity, and every ray is parallel. It is taken as a
        // perspective camera of 60 degrees would have it, giving the shaft strength and travel one projected offset for the whole frame.
        // The rows of the view-projection are the camera's axes in the world, scaled.
        vec3 right = normalize(vec3(u_projection[0][0], u_projection[1][0], u_projection[2][0]));
        vec3 upAxis = normalize(vec3(u_projection[0][1], u_projection[1][1], u_projection[2][1]));
        // The depth row of an orthographic projection is negative (it maps the view's -z onto +z), so its direction is where the camera looks.
        vec3 forward = normalize(vec3(u_projection[0][2], u_projection[1][2], u_projection[2][2]));
        float front = dot(sun, forward);
        if (front <= 0.05) { fragColor = unlit; return; }
        vec2 across = vec2(dot(sun, right), dot(sun, upAxis));
        float projectedHalfHeight = front * 0.57735;
        float offset = length(across);
        dist = offset / projectedHalfHeight;
        // The walk shrinks to zero as the sun crosses the view axis and is capped at the reference frame edge.
        toSun = vec2(across.x / aspect, across.y) * (0.5 * u_reach / max(offset, projectedHalfHeight));
    }
    float samples = clamp(floor(u_shaftSamples), 1.0, float(SAMPLES_MAX));
    // Integrate only the part of the ray whose occlusion is known. Stretching its
    // light to fill the whole march makes a narrow opening at the edge flare up.
    vec2 border = step(vec2(0.0), toSun);
    vec2 reachToBorder = abs(border - v_texCoord) / max(abs(toSun), vec2(1e-6));
    float visibleReach = min(1.0, min(reachToBorder.x, reachToBorder.y));
    vec2 stepUv = toSun * (visibleReach / samples);
    vec2 uv = v_texCoord + stepUv * ign(gl_FragCoord.xy);
    float light = 0.0;
    float weight = 1.0;
    float interval = visibleReach / samples;
    float decay = pow(u_decay, float(SAMPLES_MAX) * interval);
    for (int i = 0; i < SAMPLES_MAX; ++i) {
        if (float(i) >= samples) break;
        float open = (hasCoverage || hasDepth) ? shaftSkyOpen(uv, size, hasCoverage) : 1.0;
        light += open * weight;
        weight *= decay;
        uv += stepUv;
    }
    // Each tap carries the weight of its interval in the original, unclipped march.
    float normalization = interval;
    if (u_decay < 0.9999) {
        normalization = (1.0 - decay) / ((1.0 - u_decay) * float(SAMPLES_MAX));
    }
    light *= normalization;
    // Strongest next to the sun, gone a screen away from it.
    float falloff = 1.0 - smoothstep(0.0, 1.2, dist);
    vec3 tint = u_sunColor.rgb;
#ifdef ES_LINEAR
    tint = srgbToLinear(tint);
#endif
    if (follow) tint = lightColor.rgb * lightColor.a;
    fragColor = compositeAdditiveSky(src, surface, tint * light * falloff * u_intensity * sunVisibility);
}
`}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Auto exposure, pass 1 of 3: how bright is the picture, in a few texels. Each texel of this
     * small target averages the LOG of the luminance over a block of the scene — the log, because
     * the eye judges brightness by ratio, and an average of raw values is decided by whatever
     * lamp or sun is in view. Visible samples below 2^-12 are measured at that floor.
     * The meter and apply pass only distinguish clear depth from covered pixels. Both depth encodings use the same clear value.
     */
    createAutoExposureMeasure(): ShaderHandle {
        const source = `#pragma shader "PP Auto Exposure Measure"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_targetWidth float default(16)
#pragma param u_targetHeight float default(16)
#pragma param u_metering float default(0) range(0,2)
#pragma param u_meterSize float default(0.35) range(0.02,1)
#pragma param u_meterSkyWeight float default(1) range(0,1)
#pragma param u_hasSceneDepth float default(0) ui(hidden)
#pragma param u_sampledDepthResolve float default(0) ui(hidden)
${SCENE_ALPHA_COVERAGE_PARAM}
${EXPOSURE_SKY_LAYER_PARAMS}
#pragma highprecision

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${AUTO_EXPOSURE_METER_RANGE_GLSL}
${EXPOSURE_COVERAGE_GLSL}
${EXPOSURE_LUMINANCE_GLSL}
${EXPOSURE_SKY_LAYER_GLSL}

float exposureLog(float lum) {
    return log2(max(lum, exp2(EXPOSURE_LOG_MIN)));
}

bool exposureBackground(vec2 uv, ivec2 sourceSize) {
    if (u_hasSceneDepth < 0.5) return false;
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 pixel = clamp(ivec2(uv * vec2(size)), ivec2(0), size - 1);
    if (texelFetch(u_sceneDepth, pixel, 0).r < 1.0) return false;
    // At matching resolutions with exact depth, a clear pixel beside a
    // silhouette is still sky. A sampled resolve or resampling can miss coverage.
    if (u_sampledDepthResolve < 0.5 && all(equal(size, sourceSize))) return true;
    return !skyDepthCovers(pixel + ivec2(1, 0), size)
        && !skyDepthCovers(pixel + ivec2(-1, 0), size)
        && !skyDepthCovers(pixel + ivec2(0, 1), size)
        && !skyDepthCovers(pixel + ivec2(0, -1), size);
}

void main() {
    vec2 meterSize = vec2(u_targetWidth, u_targetHeight);
    vec2 sampleStep = 0.25 / meterSize;
    // Distribute the phase of each horizontal stratum across all 64 rows, and
    // vice versa for the vertical strata. Sharing a phase within a cell skipped
    // every other source column at 2048 pixels and could miss whole sets of highlights.
    ivec2 cell = ivec2(v_texCoord * meterSize);
    ivec2 phaseIndex = ivec2(cell.x + 3 * cell.y, cell.x + 2 * cell.y) & ivec2(15);
    vec2 phaseBase = (vec2(phaseIndex) * 4.0 + 0.5) / 64.0 - 0.5;
    bool centerWeighted = u_metering >= 0.5 && u_metering < 1.5;
    bool spot = u_metering >= 1.5;
    float radius = max(u_meterSize, 0.02);
    ivec2 sourceSize = textureSize(u_texture, 0);
    vec2 extent = vec2(1.0);
    vec2 aspect = vec2(1.0);
    if (centerWeighted || spot) {
        vec2 size = vec2(sourceSize);
        aspect = size / min(size.x, size.y);
        // The local meter is circular in the input image, including a camera in a split viewport.
        float diameter = centerWeighted ? max(radius * 2.4, 0.1) : 2.0 * radius;
        extent = min(vec2(diameter) / aspect, vec2(1.0));
    }
    float sum = 0.0;
    float weight = 0.0;
    float skyWeight = clamp(u_meterSkyWeight, 0.0, 1.0);
    // Stratify the samples over the region that this measurement texel represents.
    // The pattern spans the same part of the view at every render resolution.
    for (int j = 0; j < 4; ++j) {
        for (int i = 0; i < 4; ++i) {
            vec2 phase = phaseBase + vec2(float(j), float(i)) / 64.0;
            vec2 offset = (v_texCoord - 0.5 + (vec2(float(i), float(j)) - 1.5 + phase) * sampleStep) * extent;
            vec2 relative = offset * aspect;
            float distanceSquared = dot(relative, relative);
            if (spot && distanceSquared >= radius * radius) continue;
            // Measure the log of a source pixel, since interpolating bright and dark before
            // taking the log gives the bright pixel too much weight.
            ivec2 sourcePixel = clamp(ivec2((0.5 + offset) * vec2(sourceSize)), ivec2(0), sourceSize - 1);
            vec4 sampleColor = texelFetch(u_texture, sourcePixel, 0);
            float meterWeight = centerWeighted ? (exp(-2.0 * distanceSquared / (radius * radius)) + 0.04) / 1.04 : 1.0;
            vec2 uv = (vec2(sourcePixel) + 0.5) / vec2(sourceSize);
            vec4 surface;
            vec3 sky;
            if (exposureSkyLayers(uv, sampleColor, surface, sky)) {
                // Log each side before averaging. A thin dark branch
                // keeps its share even against a much brighter sky.
                float foregroundLog = exposureLog(exposureLuminance(surface.rgb / surface.a));
                float skyLog = exposureLog(exposureLuminance(sky / (1.0 - surface.a)));
                sum += mix(skyLog * skyWeight, foregroundLog, surface.a) * meterWeight;
                weight += mix(skyWeight, 1.0, surface.a) * meterWeight;
                continue;
            }
            if (skyWeight < 1.0) {
                bool background = u_hasSkySource > 0.5 && sampleColor.a >= ${SCENE_FULL_COVERAGE_ALPHA}
                    ? surface.a <= 0.0 : exposureBackground(uv, sourceSize);
                if (background) meterWeight *= skyWeight;
            }
            float coverage = exposureCoverage(sampleColor.a);
            float lum = exposureLuminance(sampleColor.rgb / coverage);
            // Zero luminance can be a visible shadow. Only empty transparent black has no weight.
            if (lum > 0.0 || sampleColor.a > 0.0) {
                float w = coverage * meterWeight;
                // Keep dark surfaces in the meter and floor their moment at the packing limit of -12 EV.
                sum += exposureLog(lum) * w;
                weight += w;
            }
        }
    }
    // The next pass filters both values together. The low parts keep thinly
    // weighted blocks precise even on UNORM8.
    float moment = clamp((sum - EXPOSURE_LOG_MIN * weight) / EXPOSURE_LOG_SPAN, 0.0, weight);
    vec2 packed = vec2(moment, weight) * (255.0 / 16.0);
    fragColor = vec4(floor(packed) / 255.0, fract(packed));
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Auto exposure, pass 2 of 3: the exposure the eye has settled on. The measurement is averaged
     * to one number, turned into the exposure that would put that brightness at middle grey, and
     * moved toward over time from where the last frame left it — that last value is this pass's own
     * previous output, which the engine keeps for it (`u_feedback`). Brightening is allowed to
     */
    createAutoExposureAdapt(): ShaderHandle {
        const source = `#pragma shader "PP Auto Exposure Adapt"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_bias float default(0) range(-4,4)
#pragma param u_speedUp float default(3) range(0.1,20)
#pragma param u_speedDown float default(1) range(0.1,20)
#pragma param u_minEV float default(-4) range(-10,0)
#pragma param u_maxEV float default(4) range(0,10)
#pragma param u_historyValid float default(0) range(0,1)
// 1 while the view's picture is still being put together: its exposure is the one just measured, not moved toward.
#pragma param u_exposureOpening float default(0) ui(hidden)
#pragma param u_feedback texture default(black)
#pragma highprecision

#pragma fragment
precision highp float;
precision highp int;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

${AUTO_EXPOSURE_HISTORY_GLSL}
${AUTO_EXPOSURE_METER_RANGE_GLSL}

void main() {
    vec2 totals = vec2(0.0);
    // Each bilinear read combines one group of four cells in the 16x16 grid.
    for (int j = 0; j < 8; ++j) {
        for (int i = 0; i < 8; ++i) {
            vec2 at = (vec2(float(i), float(j)) + 0.5) / 8.0;
            vec4 m = texture(u_texture, at);
            totals += m.rg + m.ba / 255.0;
        }
    }
    vec4 history = texture(u_feedback, vec2(0.5));
    bool measuredBefore = u_historyValid > 0.5 && history.a > 0.5;
    bool measuredNow = totals.y > 1e-3;
    float ev = measuredBefore ? decodeExposureEV(history.rgb) : u_bias;
    if (!measuredNow && measuredBefore && ev >= u_minEV && ev <= u_maxEV) {
        // Copy the packed EV unchanged so a long hold cannot accumulate rounding error.
        fragColor = history;
        return;
    }
    if (measuredNow) {
        float meanLog = (totals.x / totals.y) * EXPOSURE_LOG_SPAN + EXPOSURE_LOG_MIN;
        // The exposure that takes the scene's mean to 18% grey, plus what the author asked for.
        float target = clamp(log2(0.18) - meanLog + u_bias, u_minEV, u_maxEV);
        if (measuredBefore && u_exposureOpening < 0.5) {
            float rate = target > ev ? u_speedUp : u_speedDown;
            ev += (target - ev) * (1.0 - exp(-clamp(u_time.y, 0.0, 0.25) * rate));
        } else {
            ev = target;
        }
    }
    // An empty meter holds the last measurement. Mark compensation-only frames separately
    // so the first frame with a subject can meter it immediately. Bounds still apply.
    fragColor = vec4(encodeExposureEV(clamp(ev, u_minEV, u_maxEV)), (measuredBefore || measuredNow) ? 1.0 : 0.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /** Auto exposure, pass 3 of 3: the scene, at unit 1, scaled by the exposure the last pass settled on. */
    createAutoExposureApply(): ShaderHandle {
        const source = `#pragma shader "PP Auto Exposure Apply"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
${SCENE_ALPHA_COVERAGE_PARAM}
${EXPOSURE_SKY_LAYER_PARAMS}
#pragma param u_skyGeometryOnly float default(0) ui(hidden)

#pragma fragment
precision highp float;
precision highp int;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${AUTO_EXPOSURE_HISTORY_GLSL}
${EXPOSURE_COVERAGE_GLSL}
${EXPOSURE_SKY_LAYER_GLSL}
${EXPOSURE_GAIN_GLSL}
${FIT_HDR_TARGET_GLSL}

void main() {
    float gain = exp2(decodeExposureEV(texture(u_texture, vec2(0.5)).rgb));
    vec4 scene = texture(u_sceneTexture, v_texCoord);
    bool keepSurface = u_skyGeometryOnly > 0.5;
#ifdef ES_LINEAR
    // One gain scales both layers of a linear frame.
    if (!keepSurface) { fragColor = vec4(esFitHDRTarget(scene.rgb * gain), scene.a); return; }
#endif
    vec4 surface;
    vec3 sky;
    if (exposureSkyLayers(v_texCoord, scene, surface, sky)) {
        vec3 foreground = applyExposureGain(surface.rgb, surface.a, gain);
        vec3 combined = foreground + applyExposureGain(sky, 1.0 - surface.a, gain);
        float scale = esHDRTargetScale(combined);
        fragColor = keepSurface ? vec4(foreground * scale, surface.a) : vec4(combined * scale, scene.a);
        return;
    }
    fragColor = keepSurface ? surface : vec4(applyExposureGain(scene.rgb, exposureCoverage(scene.a), gain), scene.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Depth of field, pass 1 of 3: where the lens is focused. A few texels hold one number, the focus distance —
     * the one the author wrote, or with `u_autoFocus` on, the distance of the surface under the focus point,
     * which moves toward its target a little each frame so a rack focus is a glide and not a cut.
     */
    createDofFocus(): ShaderHandle {
        const source = `#pragma shader "PP DoF Focus"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_focusDistance float default(600) range(1,5000)
#pragma param u_autoFocus float default(0) range(0,1)
#pragma param u_focusX float default(0.5) range(0,1)
#pragma param u_focusY float default(0.5) range(0,1)
#pragma param u_focusSpeed float default(5) range(0.1,40)
#pragma param u_historyValid float default(0) range(0,1)
#pragma param u_feedback texture default(black)
#pragma highprecision

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}
${DOF_FOCUS_DEPTH_GLSL}

void main() {
    vec3 history = texture(u_feedback, vec2(0.5)).rgb;
    bool hasFocus = u_historyValid > 0.5 && history.b > 0.5;
    float previousLog = history.r + history.g;
    float targetLog = log2(max(u_focusDistance, 1e-3));
    if (u_autoFocus > 0.5) {
        ivec2 size = textureSize(u_sceneDepth, 0);
        // Nine taps a little apart: what is under the point, not whatever one pixel of it happens to be.
        float sum = 0.0;
        float n = 0.0;
        for (int j = -1; j <= 1; ++j) {
            for (int i = -1; i <= 1; ++i) {
                vec2 uv = vec2(u_focusX, 1.0 - u_focusY) + vec2(float(i), float(j)) * 0.012;
                ivec2 texel = screenTexel(uv, size);
                float d = depthAt(texel, size);
                if (d >= 1.0) continue;
                sum += dofFocusDepth(texel, size, d);
                n += 1.0;
            }
        }
        // Nothing but sky under the point: the lens stays where it was.
        if (n > 0.5) targetLog = log2(max(sum / n, 1e-3));
        else if (hasFocus) targetLog = previousLog;
    }
    float focusLog = targetLog;
    if (hasFocus) {
        // In the log of the distance: the same share of a near thing and a far one per second.
        float k = 1.0 - exp(-clamp(u_time.y, 0.0, 0.25) * u_focusSpeed);
        focusLog = mix(previousLog, targetLog, k);
    }
    // A world distance can overflow the half-float history. Splitting the log keeps
    // sub-stop precision even at long range so the lens can finish settling.
    fragColor = vec4(floor(focusLog), fract(focusLog), 1.0, 1.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Depth of field, pass 2 of 3: how blurred each pixel is. The circle of confusion comes from how far the surface is
     * from the focus the first pass settled on (at unit 0), past the slab that stays sharp, as a share of its distance — the
     * thin-lens ratio, capped — and travels in a float texture so the gather can read the radius at each tap.
     */
    createDofCoc(): ShaderHandle {
        const source = `#pragma shader "PP DoF Circle"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_focusRange float default(100) range(0,2000)
#pragma param u_aperture float default(24) range(0,64)
#pragma param u_maxBlur float default(14) range(1,32)
#pragma highprecision

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}
${DOF_FOCUS_DEPTH_GLSL}

void main() {
    vec2 focusLog = texture(u_texture, vec2(0.5)).rg;
    float focus = exp2(focusLog.r + focusLog.g);
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 texel = screenTexel(v_texCoord, size);
    float depth = depthAt(texel, size);
    float coc = min(u_aperture, u_maxBlur);
    if (depth < 1.0) {
        float dist = dofFocusDepth(texel, size, depth);
        coc = min(u_aperture * max(abs(dist - focus) - u_focusRange, 0.0) / max(dist, 1e-3), u_maxBlur);
    }
    fragColor = vec4(coc, 0.0, 0.0, 1.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Depth of field, pass 3 of 3: the blur. A pixel gathers its neighbours over its own circle, counting a neighbour
     * only to the extent that neighbour's own circle reaches back. The taps lie on a spiral inside a disc or, when
     * `u_blades` is 3 or more, inside an n-sided polygon. Colour and coverage use the same weights for sky compositing.
     */
    createDofGather(): ShaderHandle {
        const GLSL = `
const int TAPS_MAX = ${qualityUniformMax('dofSamples')};
const float TAU = 6.2831853;
${IGN_GLSL}
/// A point of the unit disc pushed out to the n-gon that has the disc as its circumscribing circle.
vec2 shapeTap(vec2 p, float blades, float turn) {
    if (blades < 2.5) return p;
    float a = atan(p.y, p.x) - turn;
    float sector = TAU / blades;
    float within = mod(a + sector * 0.5, sector) - sector * 0.5;
    return p * (cos(sector * 0.5) / cos(within));
}`;
        const source = `#pragma shader "PP DoF Gather"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_blades float default(0) range(0,9)
#pragma param u_bokehRotation float default(0) range(0,360)
#pragma param u_highlight float default(0) range(0,8)
${qualityUniformParam('dofSamples')}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
out vec4 fragColor;

${GLSL}

void main() {
    vec4 src = texture(u_sceneTexture, v_texCoord);
    float coc = texture(u_texture, v_texCoord).r;
    if (coc < 0.5) { fragColor = src; return; }

    vec2 texel = 1.0 / vec2(textureSize(u_texture, 0));
    // The taps shift along their spiral by a fraction of one, a different one at each pixel: the pattern stays whole and
    // what is left of the jitter is grain a temporal pass averages away, instead of a disc turned about at random.
    float jitter = ign(gl_FragCoord.xy);
    float turn = radians(u_bokehRotation);
    float centre = 1.0 + u_highlight * smoothstep(1.0, 6.0, dot(src.rgb, vec3(0.2126, 0.7152, 0.0722)));
    vec4 sum = src * centre;
    float wsum = centre;
    float taps = clamp(floor(u_dofTaps), 1.0, float(TAPS_MAX));
    for (int i = 0; i < TAPS_MAX; ++i) {
        if (float(i) >= taps) break;
        float k = float(i) + jitter;
        float r = sqrt((k + 0.5) / taps);
        float a = k * 2.39996323;
        vec2 disc = shapeTap(vec2(cos(a), sin(a)) * r, u_blades, turn);
        vec2 uv = v_texCoord + disc * coc * texel;
        vec4 tap = texture(u_sceneTexture, uv);
        // Gathered only to the extent that tap's own blur reaches back here.
        float w = clamp(texture(u_texture, uv).r / max(length(disc) * coc, 0.5), 0.0, 1.0);
        w *= 1.0 + u_highlight * smoothstep(1.0, 6.0, dot(tap.rgb, vec3(0.2126, 0.7152, 0.0722)));
        sum += tap * w;
        wsum += w;
    }
    fragColor = sum / wsum;
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * SSAO, pass 1 of 4: the occlusion term, at half resolution. No G-buffer —
     * scene depth and the injected `worldFromDepth` are the whole input, and
     * positions come back in WORLD space, so the radius is a world length.
     * Coordinates are the pass uv's texels, which run in each device's own row order.
     */
    createSsaoAo(): ShaderHandle {
        const source = `#pragma shader "PP SSAO"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
${SSAO_AO_PARAMS}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}

${AO_GRID_GLSL}
${SSAO_AO_ESTIMATOR}

void main() {
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = aoDepthTexel(v_texCoord, size);
    float d = depthAt(c, size);
    if (d >= 1.0) { fragColor = vec4(1.0); return; }
    vec2 cuv = uvOfTexel(c, size);
    vec3 P = worldFromDepth(cuv, d);
    fragColor = vec4(vec3(estimateAO(c, size, d, cuv, P)), 1.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * SSAO, passes 2 and 3: a separable blur that will not cross a depth edge,
     * or a contact shadow ends up on the wall behind. Each tap is weighted by
     * its gap ALONG THE VIEW RAY from the pixel's plane carried to the tap
     * (`depthSlope`), in world units against the pixel's own scale.
     */
    createSsaoBlur(axis: 0 | 1): ShaderHandle {
        const step = axis === 0 ? 'ivec2(1, 0)' : 'ivec2(0, 1)';
        const source = `#pragma shader "PP SSAO Blur ${axis.toFixed(0)}"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_aoBlurRadius float default(3) range(0,3)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}
${AO_GRID_GLSL}

const int AO_BLUR_RADIUS_MAX = 3;
/// A tap whose view-ray gap exceeds this many texel-widths is another surface.
const float SLOPE = 4.0;

void main() {
    ivec2 dsize = textureSize(u_sceneDepth, 0);
    ivec2 hsize = textureSize(u_texture, 0);
    ivec2 centre = screenTexel(v_texCoord, hsize);
    ivec2 dc = aoDepthTexel(uvOfTexel(centre, hsize), dsize);
    float d = depthAt(dc, dsize);
    if (d >= 1.0) { fragColor = texelFetch(u_texture, centre, 0); return; }

    vec2 cuv = uvOfTexel(dc, dsize);
    vec3 P = worldFromDepth(cuv, d);
    // The pixel's own world scale, from one texel step at ITS depth — the same
    // measure the AO pass sizes its radius with.
    float worldPerTexel = max(length(worldFromDepth(cuv + vec2(1.0 / float(dsize.x), 0.0), d) - P), 1e-6);
    float tol = worldPerTexel * SLOPE * max(1.0, float(dsize.x) / (2.0 * float(hsize.x)));
    float perDepth = worldPerDepth(cuv, d, P);
    float slope = depthSlope(dc, ${step}, dsize, d, tol / perDepth);

    float sum = 0.0;
    float wsum = 0.0;
    int radius = int(clamp(floor(u_aoBlurRadius + 0.5), 0.0, float(AO_BLUR_RADIUS_MAX)));
    for (int i = -AO_BLUR_RADIUS_MAX; i <= AO_BLUR_RADIUS_MAX; ++i) {
        if (i < -radius) continue;
        if (i > radius) break;
        ivec2 t = clamp(centre + ${step} * i, ivec2(0), hsize - ivec2(1));
        float g = exp(-float(i * i) / 8.0);

        ivec2 dt = aoDepthTexel(uvOfTexel(t, hsize), dsize);
        float dj = depthAt(dt, dsize);
        // Off the far plane there is no surface to agree with; the Gaussian
        // alone would let the sky pull the edge of a silhouette toward white.
        ivec2 away = (dt - dc) * ${step};
        float planeDelta = slope * float(away.x + away.y);
        float w = dj >= 1.0 ? 0.0
                            : g * (1.0 - clamp(abs(aoDepthPlaneGap(dj, d, planeDelta)) * perDepth / tol, 0.0, 1.0));
        sum += texelFetch(u_texture, t, 0).r * w;
        wsum += w;
    }
    // Every neighbour rejected (a one-pixel sliver): keep this pixel's own value
    // rather than dividing by nothing.
    float ao = wsum > 1e-5 ? sum / wsum : texelFetch(u_texture, centre, 0).r;
    fragColor = vec4(vec3(ao), 1.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * SSAO, pass 4 of 4: upsample the half-resolution term and apply it. Plain
     * bilinear would undo the blur's care — a half-res texel straddling a
     * silhouette bleeds back across it — so the four candidates carry the same
     * view-ray gap weight. The scene arrives at unit 1, as bloom's composite.
     */
    createSsaoComposite(algorithm: 'ssao' | 'gtao' = 'ssao'): ShaderHandle {
        const gtao = algorithm === 'gtao';
        const source = `#pragma shader "PP ${gtao ? 'GTAO' : 'SSAO'} Composite"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
${gtao ? GTAO_AO_PARAMS : SSAO_AO_PARAMS}
#pragma param u_aoOnly float default(0) range(0,1)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}
${AO_GRID_GLSL}
${gtao ? GTAO_AO_ESTIMATOR : SSAO_AO_ESTIMATOR}

const float SLOPE = 4.0;

void main() {
    vec4 scene = texture(u_sceneTexture, v_texCoord);
    ivec2 dsize = textureSize(u_sceneDepth, 0);
    ivec2 dc = screenTexel(v_texCoord, dsize);
    float d = depthAt(dc, dsize);
    // u_aoOnly: worked out ahead of the scene's colour, for the lit shaders to darken only the light that comes from everywhere
    // (RenderFrame's screen layers). The picture is not drawn yet, so the occlusion is the output, and the sky is open.
    if (d >= 1.0) { fragColor = u_aoOnly > 0.5 ? vec4(1.0) : scene; return; }

    vec2 cuv = uvOfTexel(dc, dsize);
    vec3 P = worldFromDepth(cuv, d);
    float worldPerTexel = max(length(worldFromDepth(cuv + vec2(1.0 / float(dsize.x), 0.0), d) - P), 1e-6);
    ivec2 hsize = textureSize(u_texture, 0);
    float tol = worldPerTexel * SLOPE * max(1.0, float(dsize.x) / (2.0 * float(hsize.x)));
    float perDepth = worldPerDepth(cuv, d, P);
    vec2 slope = vec2(depthSlope(dc, ivec2(1, 0), dsize, d, tol / perDepth), depthSlope(dc, ivec2(0, 1), dsize, d, tol / perDepth));

    // The four half-resolution texels this pixel falls between, in SCREEN texel
    // space so the bilinear weights mean the same on both backends.
    vec2 hf = v_texCoord * vec2(hsize) - 0.5;
    ivec2 base = ivec2(floor(hf));
    vec2 frac = hf - vec2(base);

    float sum = 0.0;
    float wsum = 0.0;
    for (int j = 0; j < 4; ++j) {
        ivec2 o = ivec2(j & 1, j >> 1);
        ivec2 t = clamp(base + o, ivec2(0), hsize - ivec2(1));
        vec2 uv = uvOfTexel(t, hsize);
        float bw = (o.x == 1 ? frac.x : 1.0 - frac.x) * (o.y == 1 ? frac.y : 1.0 - frac.y);

        ivec2 dt = aoDepthTexel(uv, dsize);
        float dj = depthAt(dt, dsize);
        float planeDelta = dot(slope, vec2(dt - dc));
        float w = dj >= 1.0 ? 0.0
                            : bw * (1.0 - clamp(abs(aoDepthPlaneGap(dj, d, planeDelta)) * perDepth / tol, 0.0, 1.0));
        sum += texelFetch(u_texture, t, 0).r * w;
        wsum += w;
    }
    // The reduced grid can miss a thin surface; evaluate it at its own depth.
    float ao = wsum > 1e-5 ? sum / wsum : estimateAO(dc, dsize, d, cuv, P);
    fragColor = u_aoOnly > 0.5 ? vec4(ao, ao, ao, 1.0) : vec4(scene.rgb * ao, scene.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
};

export function registerLightingEffectSources(): void {
    registerEffectSources('lighting', lightingEffects);
    registerEffectSources('gtao', gtaoPasses);
    registerEffectSources('subsurface', subsurfacePasses);
    registerEffectSources('localExposure', localExposurePasses);
    registerEffectSources('voxelGI', voxelGIFallback);
    registerEffectSources('froxelFog', froxelFogPasses);
}
