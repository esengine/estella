// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    atmosphere.ts
 * @brief   The shader sources of the sky, fog and rain, installed by a package that uses one of them.
 */
import type { ShaderHandle } from '../../render/material';
import { Material } from '../../render/material';
import { registerEffectSources } from '../effectSources';
import { HEIGHT_FOG_SKY_DISTANCE } from '../effects';
import { CLOUD_DEFAULT_COVERAGE, CLOUD_EXTINCTION, CLOUD_MIN_COVERAGE, CLOUD_SHADOW_FULL_SUN_HEIGHT, CLOUD_SHADOW_MIN_STRENGTH, CLOUD_SHADOW_MIN_SUN_HEIGHT, CLOUD_SHADOW_PARAMS, CLOUD_SUN_HISTORY_COSINE, CLOUD_SUN_HISTORY_PARAM, CLOUD_SUN_TWILIGHT_END, CLOUD_UNITS_PARAM, CLOUD_VERTICAL_DEFAULTS, OVERCAST_CLOUD_COVERAGE, UPPER_CLOUD_BASE_FADE_END, UPPER_CLOUD_QUADRATURE, UPPER_CLOUD_SUN_SAMPLE_LIMIT_KM, UPPER_CLOUD_TOP_FADE_START } from '../cloudShadowParams';
import { CLOUD_QUALITY, qualityUniformMax, qualityUniformParam } from '../qualityParams';
import { SKY_OZONE_GLSL } from '../skyOzone';
import { AIR_BETA_GLSL, AIR_COLOR_EARTH } from '../airScatter';
import { SKY_ATMOSPHERE_RADIUS_KM, SKY_GROUND_RADIUS_KM, SKY_SUN_RADIUS_DEGREES } from '../skyEnvironment';
import { rain2dEffects } from './rain2d';
import { fog2dEffects } from './fog2d';
import { starfieldEffects } from './starfield';
import { sceneCoverageGlsl, SCENE_ALPHA_COVERAGE_PARAM, SSAO_GLSL, SURFACE_DEPTH_GLSL, BASIN_GLSL, WET_SURFACE_GLSL, WET_SURFACE_PHASE_PARAMS, GBUFFER_GLSL, FOG_RAY_SPAN_GLSL, FOG_ORTHO_OFFSET_GLSL, FOG_OPACITY_GLSL, RAY_START_GLSL, SKY_SURFACE_GLSL,
    SKY_FOG_LAYERS_GLSL, SKY_FOG_LAYERS_PARAMS, SKY_SUN_HORIZON_GLSL, SKY_SUN_HORIZON_PARAMS, VIEW_RAY_DIRECTION_GLSL,
    fogDepthAtSilhouetteGlsl } from './shared';
import { PRECIPITATION_CELL_METRES, PRECIPITATION_GLSL } from '../../render/precipitation';
import { FIT_HDR_COMPOSITE_GLSL, HASH11_GLSL, HASH13_GLSL, HASH21_GLSL, IGN_GLSL, PHASE_HG_GLSL, PERIODIC_NOISE2D_GLSL, SCENE_FULL_COVERAGE_ALPHA, SUN_MESH_SHADOW_GLSL, VALUE_NOISE3_GLSL, WORLD_HEIGHT_GLSL } from '../../render/shaderLib';
import { MIST_BANK_NOISE, MIST_WARP_NOISE, MIST_WARP_SCALE, PUDDLE_NOISE, SNOW_DRIFT_NOISE, surfaceNoiseGlsl, surfaceNoiseParams } from '../surfaceNoise';
import { SUN_GLOW_GLSL } from '../sunGlow';
import { RIVULET_GLSL, RIVULET_PHASE_PARAMS } from '../wallRivulets';

/** The Earth's air, as the composite's Air Colour default. */
const AIR_COLOR_EARTH_PARAM = `${AIR_COLOR_EARTH.join(',')},1`;

// Only ordinary raster depth from a fixed-sample blit is displaced. A shader
// writing logarithmic depth may already have evaluated it at the pixel centre.
const DEPTH_SAMPLE_PARAMS = `#pragma param u_depthSampleX float default(0) ui(hidden)
#pragma param u_depthSampleY float default(0) ui(hidden)`;
const SURFACE_CENTRE_GLSL = `
bool hasDepthOffset() {
    return u_perspectiveClipPlanes.z < 0.5 && (u_depthSampleX != 0.0 || u_depthSampleY != 0.0);
}
// The measured sample lies on the surface. Intersect its tangent plane with
// the centre ray, using the same-side neighbours selected for the normal.
vec3 centreOnSurface(vec2 uv, ivec2 size, float d, vec3 P, vec3 N) {
    vec3 ray = viewDirection(P);
    float facing = dot(N, ray);
    if (!(abs(facing) > 0.001)) return P;
    vec2 offset = vec2(u_depthSampleX, u_depthSampleY) / vec2(size);
    vec3 sampled = worldFromDepth(uv + offset, d);
    return P + ray * (dot(N, sampled - P) / facing);
}`;

const CLOUD_LEVEL_PARAMS = CLOUD_QUALITY.map(({ key }) => qualityUniformParam(key)).join('\n');
const SKY_LEVEL_PARAMS = ['skyScatterSteps', 'skyLightDepthSteps'].map(qualityUniformParam).join('\n') + '\n' + CLOUD_LEVEL_PARAMS;
const FOG_LEVEL_PARAMS = ['fogVolumeSteps', 'fogCloudSamples'].map(qualityUniformParam).join(String.fromCharCode(10));
const FOG_SKY_DISTANCE_PARAM = `#pragma param u_skyFogDistance float default(${HEIGHT_FOG_SKY_DISTANCE}) range(0.01,1000000000)`;
// Functions more than one of this file's shaders is written with, once each in both languages.
const SPHERE_HALF_CHORD_GLSL = `float sphereHalfChord(float radiusSquared, float along, float radius) {
    float discriminant = along * along - (radiusSquared - radius * radius);
    return discriminant < 0.0 ? -1.0 : sqrt(discriminant);
}`;
const LIGHT_DEPTH_GLSL = `const int LIGHT_DEPTH_STEPS_MAX = ${qualityUniformMax('skyLightDepthSteps')};
${SKY_OZONE_GLSL}
vec4 lightDepth(float b, float radius2, float aboveGround, float direction2) {
    // At the surface, an inward ray enters the ground at t = 0.
    if (b < 0.0 && b * b >= aboveGround) return vec4(0.0);
    float halfChord = sphereHalfChord(radius2, b, R_A);
    if (halfChord < 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
    float start = max(0.0, -b - halfChord);
    float len = -b + halfChord - start;
    if (len <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
    float n = clamp(floor(u_lightDepthSteps), 1.0, float(LIGHT_DEPTH_STEPS_MAX));
    // Outgoing rays start in their densest air. Bias samples toward that end and fade to uniform spacing for rays that initially descend.
    float focus = smoothstep(-0.02 * R_E, 0.0, b + start);
    float stepSize = len / n;
    float growth = focus * stepSize / n;
    float ds = (1.0 - focus) * stepSize + growth;
    float mid = start + 0.5 * ds;
    vec2 od = vec2(0.0);
    // Only the radius of each sample is needed. Reuse the ray's dot products
    // instead of constructing and measuring a new point at every step.
    float twiceB = 2.0 * b;
    for (int j = 0; j < LIGHT_DEPTH_STEPS_MAX; ++j) {
        if (float(j) >= n) break;
        // Two Gauss–Legendre nodes per interval resolve the steep density in the low sunlight path.
        vec2 t = mid + vec2(-0.2886751346, 0.2886751346) * ds;
        vec2 h = sqrt(max(radius2 + t * (twiceB + t * direction2), vec2(0.0))) - R_E;
        vec2 rayleigh = exp(-h / H_R);
        vec2 mie = exp(-h / H_M);
        od += vec2(rayleigh.x + rayleigh.y, mie.x + mie.y) * (0.5 * ds);
        // The midpoint advances by half the current step plus half the next one.
        mid += ds + growth;
        ds += 2.0 * growth;
    }
    return vec4(od, ozoneDepth(radius2, b), 1.0);
}
vec4 lightDepth(vec3 p, vec3 d) {
    float radius2 = dot(p, p);
    return lightDepth(dot(p, d), radius2, radius2 - R_E * R_E, dot(d, d));
}`;
const UP_FRAME_GLSL = `mat3 upFrame(vec3 up) {
    vec3 v = vec3(-up.z, 0.0, up.x);
    float sine = length(v);
    if (sine < 1e-6) {
        // The opposite pole needs a half-turn even when its rotation axis is indeterminate.
        if (up.y < 0.0) return mat3(1.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, -1.0);
        return mat3(1.0);
    }
    vec3 axis = v / sine;
    mat3 cross = mat3(0.0, axis.z, -axis.y, -axis.z, 0.0, axis.x, axis.y, -axis.x, 0.0);
    return mat3(1.0) + cross * sine + cross * cross * (1.0 - up.y);
}`;
const planetSkyPrecisionParams = (prefix = 'u_planet') => ['X', 'Y', 'Z']
    .map(axis => `#pragma param ${prefix}${axis}Low float default(0) ui(hidden)`).join('\n');
const planetSkyFrameSource = (prefix = 'u_planet') => `${UP_FRAME_GLSL}
vec3 planetSkyPosition(vec3 p) {
    vec3 centre = vec3(${prefix}X, ${prefix}Y, ${prefix}Z);
    vec3 centreLow = vec3(${prefix}XLow, ${prefix}YLow, ${prefix}ZLow);
    // Subtract the world origins before adding the small camera offset.
    return clamp(u_renderOrigin.xyz - centre, vec3(-1e30), vec3(1e30)) + (p + (u_renderOriginLow.xyz - centreLow));
}
vec3 skyEye() {
    return viewRayOrigin(vec2(0.5));
}
mat3 planetSkyFrame(vec3 eye) {
    vec3 radial = planetSkyPosition(eye);
    if (dot(radial, radial) > 0.0) return upFrame(normalize(radial));
    return mat3(1.0);
}
// Subtracting two world positions can erase the entire orthographic
// camera plane at high altitude. Read its offset from the inverse axes.
vec3 cloudRayOffset(vec2 uv) {
    if (u_camera.w > 0.5) return vec3(0.0);
    return fogOrthoOffset(uv * 2.0 - 1.0);
}
vec3 cloudFieldPosition(vec3 p, vec3 eye, vec3 offset, mat3 frame, bool spherical) {
    if (spherical) {
        vec3 anchor = planetSkyPosition(eye);
        // Keep the world phase while measuring height in the local tangent plane.
        return vec3(anchor.x, 0.0, anchor.z) + frame * offset;
    }
    return vec3(p.x + u_renderOrigin.x, offset.y, p.z + u_renderOrigin.z);
}`;
const SCATTER_GLSL = `const int SCATTER_STEPS_MAX = ${qualityUniformMax('skyScatterSteps')};
vec3 directSunTransmission(float altitude, vec3 ray, float haze) {
    float radius = R_E + altitude;
    // Compute the squared distance above the ground sphere from altitude so the
    // horizon test retains heights smaller than one float step of the radius.
    float aboveGround = altitude * (R_E + radius);
    vec4 st = lightDepth(radius * ray.y, radius * radius, aboveGround, dot(ray, ray));
    if (st.w <= 0.5) return vec3(0.0);
    return exp(-(airBeta() * st.x + BETA_M * haze * 1.1 * st.y + BETA_O * st.z));
}
vec3 cloudSunTransmission(vec3 sun, float haze, float altitude, float base, float thickness, vec3 eyeSun) {
    float center = 0.5 * (max(altitude, base) + base + thickness);
    // Cloud slabs are in world kilometres. Light depth uses the scaled atmospheric radius.
    vec3 cloudSun = directSunTransmission(center / max(u_airScale, 1e-4), sun, haze);
    return mix(cloudSun, eyeSun, smoothstep(0.0, ${CLOUD_SUN_TWILIGHT_END}, sun.y));
}
// From outside the atmosphere, cluster steps near the tangent or the ground.
// Inside it, retain the usual quadratic spacing away from the eye.
float skyStepFraction(float t, float turn) {
    if (t < turn) return t * (2.0 - t / turn);
    float beyond = t - turn;
    return turn < 1.0 ? turn + beyond * beyond / (1.0 - turn) : 1.0;
}
float orbitalScatterWeight(float radius) {
    return smoothstep(R_A - 2.0 * H_R, R_A, radius);
}
vec3 scatter(vec3 dir, vec3 sun, float alt, float haze, float diffuseHaze, bool stopAtGround) {
    vec3 o = vec3(0.0, R_E + alt, 0.0);
    float along = o.y * dir.y;
    float radiusSquared = o.y * o.y;
    float halfChord = sphereHalfChord(radiusSquared, along, R_A);
    float start = max(0.0, -along - halfChord);
    float end = -along + halfChord;
    if (stopAtGround) {
        float ground = sphereHalfChord(radiusSquared, along, R_E);
        if (ground >= 0.0) end = -along - ground;
    }
    float len = end - start;
    if (halfChord < 0.0 || len <= 0.0) return vec3(0.0);
    float turn = clamp((-along - start) / len, 0.0, 1.0) * (stopAtGround ? 1.0 : orbitalScatterWeight(o.y));
    float N = clamp(floor(u_scatterSteps), 1.0, float(SCATTER_STEPS_MAX));
    float mu = dot(dir, sun);
    // Approximate one extra scattering event beneath a thick deck with
    // g squared. Broaden the normalized lobe without losing the sun direction.
    float g = mix(0.76, 0.76 * 0.76, diffuseHaze);
    float phaseR = 3.0 / (16.0 * 3.14159265) * (1.0 + mu * mu);
    float phaseM = 3.0 / (8.0 * 3.14159265) * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
    vec3 betaR = airBeta();
    vec3 viewTransmission = vec3(1.0);
    vec3 sumR = vec3(0.0);
    vec3 sumM = vec3(0.0);
    vec3 sumG = vec3(0.0);
    // Each interval starts at the preceding endpoint. The first starts at zero.
    float a = 0.0;
    for (int i = 0; i < SCATTER_STEPS_MAX; ++i) {
        if (float(i) >= N) break;
        float b = skyStepFraction(float(i + 1) / N, turn);
        float ds = len * (b - a);
        vec3 p = o + dir * (start + len * (a + b) * 0.5);
        float h = length(p) - R_E;
        vec3 dens = vec3(exp(-h / vec2(H_R, H_M)), ozoneDensity(h)) * ds;
        vec3 tau = betaR * dens.x + BETA_M * haze * 1.1 * dens.y + BETA_O * dens.z;
        vec3 stepTransmission = exp(-tau);
        // Use the centroid of the transmitted part of the step to sample the incoming sunlight.
        // Green estimates the centroid for all three channels so there is still one sunlight ray.
        float sunSample = tau.g < 0.1 ? 0.5 - tau.g / 12.0
            : 1.0 / tau.g - stepTransmission.g / (1.0 - stepTransmission.g);
        vec4 ol = lightDepth(p + dir * (ds * (sunSample - 0.5)), sun);
        if (ol.w > 0.5) {
            // Average the view transmittance over the step. A midpoint value loses radiance
            // when a long step crosses optically thick haze. In thin air use the expansion at zero.
            vec3 average = mix(1.0 - 0.5 * tau, (1.0 - stepTransmission) / max(tau, vec3(1e-3)),
                step(vec3(1e-3), tau));
            vec3 toEye = viewTransmission * average;
            vec3 fromSun = exp(-(betaR * ol.x + BETA_M * haze * 1.1 * ol.y + BETA_O * ol.z));
            vec3 attn = toEye * fromSun;
            sumR += attn * dens.x;
            sumM += attn * dens.y;
            sumG += toEye * mix(fromSun, vec3(dot(fromSun, vec3(1.0 / 3.0))), 0.5) * (betaR * dens.x + u_hazeColor.rgb * (BETA_M * haze * dens.y));
        }
        viewTransmission *= stepTransmission;
        a = b;
    }
    return (sumR * betaR * phaseR + sumM * u_hazeColor.rgb * (BETA_M * haze * phaseM) + sumG * SKY_GLOW) * SUN_I;
}`;
const CLOUD_FIELD_GLSL = `float cloudShadowFade(float sunHeight) {
    return smoothstep(${CLOUD_SHADOW_MIN_SUN_HEIGHT}, ${CLOUD_SHADOW_FULL_SUN_HEIGHT}, sunHeight);
}
float cloudMaskAt(vec2 xz) {
    float m = textureLod(u_cloudMask, xz / u_cloudMaskTile, 0.0).r;
    if (u_cloudMask2Tile > 0.0) m = mix(m, textureLod(u_cloudMask2, xz / u_cloudMask2Tile, 0.0).r, 0.3);
    return m;
}
float maskedCloudField(float mask, float noise, float h) {
    // A mask knows nothing of height, and a column of it seen along the slab is a streak: the cloud's top stands only over the mask's core, a dome.
    return mix(mask, noise, 0.5) - 0.35 * (h - 0.35);
}`;
function cloudDensitySource(fog: boolean): string {
    const scale = fog ? 'u_skyScale' : 'u_cloudScale';
    const evolve = fog ? 'u_skyEvolve' : 'u_cloudEvolve';
    const softness = fog ? 'u_skySoftness' : 'u_cloudSoftness';
    const broad = 0.58;
    const detail = 0.28;
    const fine = 0.14;
    const offset = 0.07;
    return `const float LOWER_BASE_FADE = 0.14;
const float LOWER_TOP_FADE = 0.55;
float lowerCloudShape(float h) {
    // Negate height so both smoothsteps have ascending edges.
    return smoothstep(0.0, LOWER_BASE_FADE, h) * smoothstep(-1.0, -LOWER_TOP_FADE, -h);
}
float cloudDensity(vec3 p, float coverage, float base, float thick${fog ? '' : ', int octaves'}) {
    float h = clamp((p.y - base) / thick, 0.0, 1.0);
    float threshold = 1.0 - coverage;
    bool masked = u_cloudMaskTile > 0.0;
    float mask = 0.0;
    // Value noise is bounded by 1. Leave room for rounding near the density threshold.
    const float margin = 1e-5;
    float fineLimit = ${fog ? offset : `octaves > 2 ? ${fine} : ${offset}`};
    if (masked) {
        mask = cloudMaskAt(p.xz);
        if (maskedCloudField(mask, ${broad} + ${detail} + fineLimit, h) < threshold - margin) return 0.0;
    }
    vec3 q = vec3(p.x, p.y * 1.8 + ${evolve}, p.z) * 0.32 * ${scale};
    float broad = vnoise(q) * ${broad};
    float noiseLimit = broad + (${detail} + fineLimit);
    float fieldLimit = masked ? maskedCloudField(mask, noiseLimit, h) : noiseLimit;
    if (fieldLimit < threshold - margin) return 0.0;
    float n = broad + vnoise(q * 2.13) * ${detail};
    n += ${fog ? offset : `octaves > 2 ? vnoise(q * 4.7) * ${fine} : ${offset}`};
    if (masked) n = maskedCloudField(mask, n, h);
    float density = smoothstep(threshold, threshold + ${softness}, n) * lowerCloudShape(h);${fog ? '' : `
    // Near the eye fine noise erodes only the cloud's edges.
    if (octaves > 2 && density > 0.0 && density < 0.9) density = max(density - (1.0 - density) * vnoise(q * 11.0) * 0.55, 0.0);`}
    return density;
}`;
}
const FOG_CLOUD_DENSITY_GLSL = cloudDensitySource(true);
const UPPER_CLOUD_LIGHT_GLSL = `const float UPPER_BASE_FADE = ${UPPER_CLOUD_BASE_FADE_END};
const float UPPER_TOP_FADE = ${UPPER_CLOUD_TOP_FADE_START};
float upperCloudField(vec3 p, float evolve) {
    vec3 q = vec3(p.x, p.y * 3.0 + evolve * 1.7, p.z) * 0.32 * u_cloud2Scale;
    float n = vnoise(q) * 0.62 + vnoise(q * 2.31) * 0.38;
    return smoothstep(1.0 - u_cloud2Coverage, 1.0 - u_cloud2Coverage + 0.3, n);
}
// Integral of smoothstep(0, 1, t) from 0 to t.
float upperCloudFadeIntegral(float t) {
    return t * t * t * (1.0 - 0.5 * t);
}
float upperCloudColumn(float h) {
    // Integrate the vertical profile exactly. The two fades have disjoint support.
    const float topWidth = 1.0 - UPPER_TOP_FADE;
    if (h >= UPPER_TOP_FADE) return topWidth * upperCloudFadeIntegral((1.0 - h) / topWidth);
    const float topArea = 0.5 * topWidth;
    if (h >= UPPER_BASE_FADE) return topArea + UPPER_TOP_FADE - h;
    return topArea + UPPER_TOP_FADE - UPPER_BASE_FADE + UPPER_BASE_FADE * (0.5 - upperCloudFadeIntegral(h / UPPER_BASE_FADE));
}
float upperCloudOpticalDepth(vec3 p, vec3 sun, float evolve, float sigma) {
    float top = u_cloud2Base + u_cloud2Thickness;
    if (u_cloud2Coverage <= ${CLOUD_MIN_COVERAGE} || p.y >= top) return 0.0;
    float start = max(u_cloud2Base, p.y);
    float t = (0.5 * (start + top) - p.y) / sun.y;
    float h = clamp((p.y - u_cloud2Base) / u_cloud2Thickness, 0.0, 1.0);
    vec3 drift = vec3(u_cloud2DriftX, 0.0, u_cloud2DriftZ);
    // Keep one spatial sample along the light ray. Only the density profile is integrated analytically.
    return upperCloudField(p + sun * t + drift, evolve) * sigma * u_cloud2Thickness * upperCloudColumn(h) / sun.y;
}`;
const FOG_UPPER_CLOUD_PARAMS = `#pragma param u_cloud2Coverage float default(0) range(0,1)
#pragma param u_cloud2Base float default(${CLOUD_VERTICAL_DEFAULTS.upperBase}) range(0.2,20)
#pragma param u_cloud2Thickness float default(${CLOUD_VERTICAL_DEFAULTS.upperThickness}) range(0.05,8)
#pragma param u_cloud2Scale float default(1.8) range(0.1,8)
#pragma param u_cloud2DriftX float default(0) range(-100000000,100000000)
#pragma param u_cloud2DriftZ float default(0) range(-100000000,100000000)`;
const FOG_SKY_FRAME_PARAMS = `#pragma param u_skyPlanetRadius float default(0) range(0,100000000)
#pragma param u_skyPlanetX float default(0) range(-100000000,100000000)
#pragma param u_skyPlanetY float default(0) range(-100000000,100000000)
#pragma param u_skyPlanetZ float default(0) range(-100000000,100000000)
${planetSkyPrecisionParams('u_skyPlanet')}`;
const CLOUD_LIGHT_GLSL = `const int FOG_CLOUD_SAMPLES_MAX = ${qualityUniformMax('fogCloudSamples')};
bool fogHasClouds() {
    return max(u_skyCover, u_cloud2Coverage) > ${CLOUD_MIN_COVERAGE};
}
float fogCloudFade(float sunHeight) {
    float fade = fogHasClouds() ? cloudShadowFade(sunHeight) : 0.0;
    return fade > 0.001 ? fade : 0.0;
}
float fogCloudTransmission(vec3 point, vec3 sun, vec3 drift) {
    float k = 1.0 / max(u_skyUnits, 1e-3);
    vec3 p = point * k + vec3(0.0, u_skyAltitude, 0.0);
    float h = p.y;
    float tau = 0.0;
    float top = u_skyBase + u_skyThickness;
    if (u_skyCover > ${CLOUD_MIN_COVERAGE} && h < top) {
        float tt = (top - h) / sun.y;
        float tb = max(u_skyBase - h, 0.0) / sun.y;
        float N = clamp(floor(u_fogCloudSamples), 1.0, float(FOG_CLOUD_SAMPLES_MAX));
        float ds = (tt - tb) / N;
        for (int i = 0; i < FOG_CLOUD_SAMPLES_MAX; ++i) {
            if (float(i) >= N) break;
            float t = tb + (float(i) + 0.5) * ds;
            vec3 q = p + sun * t + drift;
            tau += cloudDensity(q, u_skyCover, u_skyBase, u_skyThickness) * u_skySigma * ds;
        }
    }
    tau += upperCloudOpticalDepth(p, sun, u_skyEvolve, u_skyUpperSigma);
    return exp(-tau);
}`;
const FOG_DEPTH_TEXEL_GLSL = `${FOG_RAY_SPAN_GLSL}
float fogDepthReach(vec2 uv, vec2 texel, float depth, vec3 span) {
    // Allow for the pixel footprint and one step toward the eye. A step farther
    // into the perspective depth buffer can jump across the silhouette or reach the clear value.
    float footprint = u_camera.w > 0.5 ? length(fogRaySpan(uv + texel, depth) - span)
                                      : length(fogOrthoOffset(2.0 * texel));
    float previousDepth = max(depth - 1.0 / 16777216.0, 0.0);
    float depthStep = length(fogRaySpan(uv, previousDepth) - span);
    return max(2.0 * footprint + depthStep, 1e-5);
}`;
/** The height fog composite's layers at a silhouette against the sky: each fogged (fogSkyEdges on). */
const FOG_TWO_LAYERS_GLSL = `    // fogLayer is called from one place, in a loop over the layers: D3D's compiler (ANGLE on Windows) inlines every call,
    // and with its march written out three times the program took a minute or more to link, fogged nothing meanwhile and
    // held every pass fused after it.
    vec3 surface = layered ? geometry.rgb : src.rgb;
    vec3 sky = vec3(0.0);
    int layers = layered ? 2 : 1;
    for (int i = 0; i < 2; ++i) {
        if (i >= layers) break;
        bool skyLayer = layered && i == 1;
        if (layered && i == 0 && surfaceDepth >= 1.0) continue;
        vec3 colour = skyLayer ? max(src.rgb - geometry.rgb, vec3(0.0)) : surface;
        float coverage = skyLayer ? 1.0 - geometry.a : (layered ? geometry.a : 1.0);
        float at = skyLayer ? 1.0 : (layered ? surfaceDepth : depth);
        vec3 fogged = fogLayer(colour, coverage, at, skyLayer || (!layered && depth >= 1.0));
        if (skyLayer) sky = fogged; else surface = fogged;
    }
`;
/** One fogLayer for the pixel (fogSkyEdges off). */
const FOG_ONE_LAYER_GLSL = `    // One layer (fogSkyEdges off): the part of the pixel that covers more of it takes the fog, the other is kept as it was.
    bool skyLayer = layered ? geometry.a < 0.5 : depth >= 1.0;
    vec3 behind = max(src.rgb - geometry.rgb, vec3(0.0));
    vec3 colour = layered ? (skyLayer ? behind : geometry.rgb) : src.rgb;
    float coverage = layered ? (skyLayer ? 1.0 - geometry.a : geometry.a) : 1.0;
    float at = skyLayer ? 1.0 : (layered ? surfaceDepth : depth);
    vec3 fogged = layered && !skyLayer && surfaceDepth >= 1.0 ? colour : fogLayer(colour, coverage, at, skyLayer);
    vec3 surface = layered && skyLayer ? geometry.rgb : fogged;
    vec3 sky = layered ? (skyLayer ? fogged : behind) : vec3(0.0);
`;
const volumeScatterGlsl = (flatOnly: boolean) => `const int VOLUME_STEPS_MAX = ${qualityUniformMax('fogVolumeSteps')};
/// A pass that keeps its last frame (the volume pass, see createHeightFogVolume) walks a share of the steps and moves where in each step it
/// samples from frame to frame; what it walked before fills the rest in. Everything else walks every step from the same place.
float volumeStepShare = 1.0;
float volumeJitterShift = 0.0;
${SUN_MESH_SHADOW_GLSL}
mat3 fogCloudFrame() {
    // A planet's cloud fade depends on the sun in the local frame.
    if (u_skyPlanetRadius > 0.0 && fogHasClouds()) return planetSkyFrame(skyEye());
    return mat3(1.0);
}
// Measure the fraction of unoccluded scattering lit by the sun, with and without cloud shade.
// The composite restores scattering using the full-resolution ray's own optical depth.
vec2 volumeVisibility(vec3 entry, vec3 dir, float len, vec2 planetShadow, ivec2 tiles, float shadowStrength, mat3 cloudFrame, vec3 cloudSun, bool cloudShadowed, out float largestStep) {
    largestStep = 0.0;
    float range = min(len, u_volumeRange);
    float span = max(range - u_startDistance, 0.0);
    if (span <= 0.0) return vec2(1.0);
    bool surfaceShadowed = shadowStrength > 0.0;
    if (!surfaceShadowed && !cloudShadowed) return vec2(1.0);
    vec3 cloudEntry = vec3(0.0);
    vec3 cloudDir = dir;
    if (cloudShadowed) {
        bool spherical = u_skyPlanetRadius > 0.0;
        cloudEntry = cloudFieldPosition(entry, skyEye(), cloudRayOffset(v_texCoord), cloudFrame, spherical);
        cloudDir = cloudFrame * dir;
    }
    float steps = clamp(floor(u_fogSteps), 1.0, float(VOLUME_STEPS_MAX));
    steps = max(floor(steps * volumeStepShare + 0.5), 1.0);
    float ds = span / steps;
    ${flatOnly ? '' : `
    bool spherical = u_planetRadius > 0.0;
    vec4 planetRay = spherical ? planetFogRay(entry, dir) : vec4(0.0);
    `}
    float stepRise = dir.y * ds;
    float firstLower = flatFogStartHeight(v_texCoord, dir.y) + min(stepRise, 0.0);
    float flatSpan = ds * fogMeanDensityFactor(stepRise);
    float jitter = fract(ign(gl_FragCoord.xy) + volumeJitterShift);
    float transmit = 1.0;
    float unoccluded = 0.0;
    vec2 scatter = vec2(0.0);
    // The clouds are as the sky draws them, fixed in the world and drifting; their light changes slowly along the ray, so every third step asks.
    vec3 drift = vec3(u_skyDriftX, 0.0, u_skyDriftZ);
    float cloudTransmission = 1.0;
    for (int i = 0; i < VOLUME_STEPS_MAX; ++i) {
        // The remaining samples together cannot scatter more than the light still transmitted.
        if (float(i) >= steps || transmit <= 1e-5) break;
        // Integrate density over the step. Only shadow visibility is sampled at the jittered point.
        float t = u_startDistance + (float(i) + jitter) * ds;
        float stepTransmit = 1.0;
        float stepOpacity = 0.0;
        ${flatOnly ? '' : `
        if (spherical) {
            float start = u_startDistance + float(i) * ds;
            float end = start + ds;
            // At the planet's shadow boundary, integrate the lit intervals with
            // their own density. Shadowed air still attenuates the far interval.
            float first = max(start, planetShadow.x);
            float last = min(end, planetShadow.y);
            bool split = last > first;
            int parts = split ? 3 : 1;
            float begin = start;
            float nearOpacity = 0.0;
            float farOpacity = 0.0;
            for (int part = 0; part < parts; ++part) {
                float finish = !split || part == 2 ? end : (part == 0 ? first : last);
                float segmentLength = split ? finish - begin : ds;
                // Chosen here rather than skipped: D3D's compiler (ANGLE on Windows) took a minute to structure the march when it skipped.
                float tau = segmentLength > 0.0 ? planetOpticalDepth(planetRay, begin, segmentLength) : 0.0;
                float segmentTransmit = exp(-tau);
                if (part == 0) nearOpacity = fogOpacity(tau, segmentTransmit);
                else if (part == 2) farOpacity = stepTransmit * fogOpacity(tau, segmentTransmit);
                stepTransmit *= segmentTransmit;
                begin = finish;
            }
            stepOpacity = nearOpacity + farOpacity;
            // Test local shadows only where this step's sunlight comes from.
            if (split && stepOpacity > 0.0) {
                float pick = jitter * stepOpacity;
                if (pick < nearOpacity) t = mix(start, first, pick / nearOpacity);
                else if (farOpacity > 0.0) t = mix(last, end, (pick - nearOpacity) / farOpacity);
            }
        } else
        `}
        {
            float tau = fogDensityAboveBase(firstLower + float(i) * stepRise) * flatSpan;
            stepTransmit = exp(-tau);
            stepOpacity = fogOpacity(tau, stepTransmit);
        }
        if (i % 3 == 0 && cloudShadowed) {
            cloudTransmission = fogCloudTransmission(cloudEntry + cloudDir * t, cloudSun, drift);
        }
        float scattered = transmit * stepOpacity;
        float visibility = surfaceShadowed ? sunVisibilityInMedium(entry + dir * t, tiles.x, tiles.y) : 1.0;
        float lit = scattered * mix(1.0, visibility, shadowStrength);
        largestStep = max(largestStep, scattered);
        unoccluded += scattered;
        scatter += vec2(lit, lit * cloudTransmission);
        transmit *= stepTransmit;
    }
    if (unoccluded <= 0.0) return vec2(1.0);
    largestStep /= unoccluded;
    return clamp(scatter / unoccluded, 0.0, 1.0);
}`;
const OPTICAL_DEPTH_GLSL = `${FOG_OPACITY_GLSL}
${FOG_ORTHO_OFFSET_GLSL}
${WORLD_HEIGHT_GLSL}
float fogDensityAboveBase(float height) {
    return u_density * exp(clamp(-u_heightFalloff * height, -60.0, 60.0));
}
float fogDensityAtHeight(float height) {
    return fogDensityAboveBase(height - u_baseHeight);
}
float flatFogStartHeight(vec2 uv, float dirY) {
    // Resolve the camera centre relative to the fog base before adding
    // subpixel offsets on the camera plane or walking to the fog start.
    float height = heightAboveWorldLevel(viewRayOrigin(vec2(0.5)).y, u_baseHeight, u_fogBaseHeightLow);
    if (u_camera.w <= 0.5) height += fogOrthoOffset(uv * 2.0 - 1.0).y;
    return height + dirY * u_startDistance;
}
float fogMeanDensityFactor(float rise) {
    float kd = u_heightFalloff * abs(rise);
    return kd < 1e-3 ? 1.0 - 0.5 * kd : (1.0 - exp(-kd)) / kd;
}
float flatFogOpticalDepth(float startHeightAboveBase, float dirY, float len) {
    // Factor out the density at the lower end so the exponential inside the integral only decays.
    float rise = dirY * len;
    float lower = startHeightAboveBase + min(rise, 0.0);
    return fogDensityAboveBase(lower) * (len * fogMeanDensityFactor(rise));
}`;
const FOG_PLANET_PRECISION_PARAMS = `#pragma param u_fogPlanetXLow float default(0) ui(hidden)
#pragma param u_fogPlanetYLow float default(0) ui(hidden)
#pragma param u_fogPlanetZLow float default(0) ui(hidden)
#pragma param u_fogPlanetRadiusLow float default(0) ui(hidden)
#pragma param u_fogAnchorLength float default(-1) ui(hidden)
#pragma param u_fogAnchorLengthLow float default(0) ui(hidden)`;
const FOG_ALTITUDE_GLSL = `void planetFogFrame(vec3 entry, out vec3 high, out vec3 local) {
    vec3 centre = vec3(u_planetX, u_planetY, u_planetZ);
    vec3 origin = u_renderOrigin.xyz;
    high = origin - centre;
    // Recover the rounding error from subtracting the two high parts.
    vec3 removed = origin - high;
    vec3 remainder = (origin - (high + removed)) + (removed - centre);
    local = entry + (remainder + u_renderOriginLow.xyz
                    - vec3(u_fogPlanetXLow, u_fogPlanetYLow, u_fogPlanetZLow));
}
float planetFogAnchorLength(vec3 v) {
    // Keep the exact length of a cardinal anchor even if the backend lowers
    // length() to a reciprocal square root with radius-scale rounding.
    vec3 a = abs(v);
    float scale = max(a.x, max(a.y, a.z));
    return scale * length(v / max(scale, 1e-20));
}
float planetFogSumRemainder(float a, float b, float sum) {
    // Keep the rounded subtraction in place on backends that reassociate additions.
    float fromB = clamp(sum - a, -1e30, 1e30);
    return (a - (sum - fromB)) + (b - fromB);
}
float planetFogLengthRemainder(vec3 v, float roundedLength) {
    vec3 a = abs(v);
    if (a.x + a.y + a.z <= max(a.x, max(a.y, a.z))) return 0.0;
    // Split each float into two significands of at most twelve bits. Squaring
    // the leading parts is exact, so the low products recover each roundoff.
    vec4 terms = vec4(a, roundedLength);
    vec4 leading = uintBitsToFloat(floatBitsToUint(terms) & uvec4(0xfffff000u));
    vec4 trailing = terms - leading;
    vec4 squares = terms * terms;
    vec4 residual = (clamp(leading * leading - squares, vec4(-1e30), vec4(1e30))
                    + (2.0 * leading) * trailing) + trailing * trailing;
    float xy = squares.x + squares.y;
    float xyz = xy + squares.z;
    float sumError = planetFogSumRemainder(squares.x, squares.y, xy)
                   + planetFogSumRemainder(xy, squares.z, xyz);
    float squareGap = clamp(xyz - squares.w, -1e30, 1e30);
    float error = sumError + ((residual.x + residual.y) + (residual.z - residual.w));
    return (squareGap + error) / (2.0 * roundedLength);
}
vec2 planetFogLength(vec3 high, vec3 local) {
    // Adding the small vector first would round away sub-float heights near
    // the tangent. Take the difference of the two lengths by factoring squares.
    float base = planetFogAnchorLength(high);
    float delta = dot(local, 2.0 * high + local) / max(length(high + local) + base, 1e-20);
    return vec2(base, delta);
}
vec2 planetFogRadialProjection(vec2 offset, vec3 high, float perpendicular) {
    // All rays share this anchor. The CPU split avoids backend-dependent fused operations on its length.
    bool supplied = u_fogAnchorLength >= 0.0;
    float radial = supplied ? u_fogAnchorLength : planetFogAnchorLength(high);
    if (abs(perpendicular) < radial * 0.5) {
        // Near the radial direction, derive the small change in length from
        // the perpendicular component. A float cosine has already rounded
        // away shallow angles at the edge of a large planet's shadow.
        float difference = -perpendicular * (perpendicular / (radial + offset.x));
        // Project the radial length's residual onto the tangent distance.
        float radialLow = supplied ? u_fogAnchorLengthLow : planetFogLengthRemainder(high, radial);
        float radialError = radialLow * (radial / (radial + difference));
        // The anchor stays whole beside the change. Rounding their sum would need its error recovered by a
        // subtraction Metal folds away; every reader takes the two by parts.
        offset = vec2(radial, difference + (radialError + offset.y));
    }
    return offset;
}
vec2 planetFogImpact(vec3 high, vec3 local, vec3 dir, float along) {
    vec2 offset = planetFogLength(cross(high, dir), cross(local, dir));
    return planetFogRadialProjection(offset, high, along);
}
vec4 planetFogRay(vec3 entry, vec3 dir) {
    vec3 high, local;
    planetFogFrame(entry, high, local);
    // xy: split tangent distance. zw: split position along the ray.
    float along = dot(high, dir);
    return vec4(planetFogImpact(high, local, dir, along), along, dot(local, dir));
}`;
const PLANET_FOG_DEPTH_GLSL = `// Along the ray, distance to the centre, and unclamped altitude at the segment origin.
vec3 planetFogOrigin(vec2 offset, float anchor, float shift) {
    // Rebase large shifts before evaluating altitude so a long march toward the closest point
    // does not cancel two large squared distances. For local shifts use their exact contribution.
    if (abs(shift) > 0.5 * abs(anchor)) {
        anchor += shift;
        shift = 0.0;
    }
    float along = anchor + shift;
    float distance = length(vec2(offset.x + offset.y, along));
    float r = u_planetRadius;
    float radial = max(offset.x, abs(anchor));
    float crosswise = min(offset.x, abs(anchor));
    float tangentRise = offset.y * (2.0 * offset.x + offset.y);
    float altitude = ((radial - r) * (radial + r) + crosswise * crosswise
                    + tangentRise + shift * (2.0 * anchor + shift)) / (distance + r);
    return vec3(along, distance, altitude - u_fogPlanetRadiusLow);
}
float planetFogAltitude(vec2 offset, vec3 origin, float t) {
    float distance = length(vec2(offset.x + offset.y, origin.x + t));
    float rise = t * (2.0 * origin.x + t) / max(distance + origin.y, 1e-20);
    return max(origin.z + rise, 0.0);
}
float planetFogReach(vec2 offset, vec3 origin, float altitude) {
    float r = u_planetRadius;
    float clearance = (r - offset.x) + (u_fogPlanetRadiusLow - offset.y) + altitude;
    float along = sqrt(max(clearance * ((r + offset.x) + (altitude + offset.y)), 0.0));
    // Subtract the two radial distances before adding the planet radius. The difference of squares
    // gives the distance from the segment origin without subtracting two rounded ray coordinates.
    return (altitude - origin.z) * (2.0 * r + altitude + origin.z) / max(along + origin.x, 1e-20);
}
float planetFogSide(vec2 offset, float anchor, float shift, float len) {
    if (len <= 0.0) return 0.0;
    vec3 origin = planetFogOrigin(offset, anchor, shift);
    // Below the surface, altitude is zero. Above it, height increases monotonically away from the closest point.
    float start = clamp(planetFogReach(offset, origin, 0.0), 0.0, len);
    float depth = start * fogDensityAtHeight(0.0);
    if (len <= start) return depth;
    float base = max(planetFogAltitude(offset, origin, start), u_baseHeight - 60.0 / u_heightFalloff);
    // Spend samples close to the denser end, even when a ray travels far beyond the layer.
    const vec4 heights = vec4(1.0, 3.0, 8.0, 24.0);
    for (int i = 0; i < 4; ++i) {
        float next = min(len, planetFogReach(offset, origin, base + heights[i] / u_heightFalloff));
        float halfSpan = max(next - start, 0.0) * 0.5;
        float center = start + halfSpan;
        float nodeOffset = halfSpan * 0.7745966692;
        // Three-point Gauss–Legendre integration in each altitude band.
        float a = fogDensityAtHeight(planetFogAltitude(offset, origin, center - nodeOffset));
        float b = fogDensityAtHeight(planetFogAltitude(offset, origin, center));
        float c = fogDensityAtHeight(planetFogAltitude(offset, origin, center + nodeOffset));
        depth += halfSpan * ((5.0 / 9.0) * (a + c) + (8.0 / 9.0) * b);
        if (next >= len) return depth;
        start = max(start, next);
    }
    // The thin tail still contributes on a long ray. Its endpoint heights bound a monotonic interval.
    float tail = planetFogAltitude(offset, origin, start);
    return depth + fogDensityAtHeight(tail) * (len - start) * fogMeanDensityFactor(planetFogAltitude(offset, origin, len) - tail);
}
float planetOpticalDepth(vec4 ray, float start, float len) {
    if (u_heightFalloff <= 0.0) return u_density * len;
    // Split at the closest point without adding the short segment to its planet-scale coordinate.
    float localStart = ray.w + start;
    float toClosest = -ray.z - localStart;
    float leftLength = clamp(toClosest, 0.0, len);
    bool leftFromClosest = toClosest <= len;
    bool rightFromClosest = toClosest > 0.0;
    return planetFogSide(ray.xy, leftFromClosest ? 0.0 : -ray.z, leftFromClosest ? 0.0 : -localStart - len, leftLength)
         + planetFogSide(ray.xy, rightFromClosest ? 0.0 : ray.z, rightFromClosest ? 0.0 : localStart, len - leftLength);
}`;
const PLANET_FOG_SHADOW_GLSL = `// Directional sunlight leaves a cylindrical shadow behind the planet.
// Intersect each view ray with that cylinder and its sun-facing end plane.
vec2 planetFogShadow(vec3 entry, vec3 dir, vec3 sun, float len) {
    vec3 high, local;
    planetFogFrame(entry, high, local);
    vec3 axis = cross(dir, sun);
    float speed = length(axis);
    float start = u_startDistance;
    float end = len;
    if (speed > 1e-8) {
        axis /= speed;
        float highOffset = dot(high, axis);
        float localOffset = dot(local, axis);
        float side = highOffset + localOffset < 0.0 ? -1.0 : 1.0;
        vec2 offset = planetFogRadialProjection(side * vec2(highOffset, localOffset), high, length(cross(high, axis)));
        float clearance = (u_planetRadius - offset.x) + (u_fogPlanetRadiusLow - offset.y);
        if (clearance <= 0.0) return vec2(0.0);
        float chord = sqrt(clearance * (u_planetRadius + (offset.x + offset.y)));
        float along = dot(cross(high, sun), axis);
        float advance = dot(cross(local, sun), axis);
        start = max(start, ((-chord - along) - advance) / speed);
        end = min(end, ((chord - along) - advance) / speed);
    } else {
        vec2 offset = planetFogImpact(high, local, sun, dot(high, sun));
        if ((u_planetRadius - offset.x) + (u_fogPlanetRadiusLow - offset.y) <= 0.0) return vec2(0.0);
    }
    float side = dot(high, sun) + dot(local, sun);
    float advance = dot(dir, sun);
    if (advance > 1e-8) end = min(end, -side / advance);
    else if (advance < -1e-8) start = max(start, -side / advance);
    else if (side >= 0.0) return vec2(0.0);
    return end > start ? vec2(start, end) : vec2(0.0);
}
vec3 planetFogScattering(vec4 ray, vec2 shadow, float volumeEnd, float len) {
    // Integrate the disjoint ray intervals separated by the shadow ends and the volume limit.
    float first = max(u_startDistance, shadow.x);
    float last = max(first, shadow.y);
    vec4 cuts = vec4(min(volumeEnd, first), clamp(volumeEnd, first, last), max(volumeEnd, last), len);
    float start = u_startDistance;
    float depth = 0.0;
    float lit = 0.0;
    float litVolume = 0.0;
    for (int i = 0; i < 4; ++i) {
        float end = cuts[i];
        if (end <= start) continue;
        float tau = planetOpticalDepth(ray, start, end - start);
        // Shadowed air still absorbs light arriving from the intervals behind it.
        if (end <= first || start >= last) {
            float scatter = exp(-depth) * fogOpacity(tau, exp(-tau));
            lit += scatter;
            if (end <= volumeEnd) litVolume += scatter;
        }
        depth += tau;
        start = end;
        if (end >= len) break;
    }
    return vec3(fogOpacity(depth, exp(-depth)), lit, litVolume);
}`;
const PLANET_HEIGHT_FOG_GLSL = `${FOG_ALTITUDE_GLSL}
${PLANET_FOG_DEPTH_GLSL}
${PLANET_FOG_SHADOW_GLSL}`;
const SHELTERED_AT_GLSL = `float shelteredAt(vec3 W) {
    if (u_coverActive < 0.5) return 0.0;
    vec4 c = mat4(u_coverMatrix0, u_coverMatrix1, u_coverMatrix2, u_coverMatrix3) * vec4(W, 1.0);
    vec2 uv = c.xy / c.w * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
    float stored = dot(texture(u_rainCover, uv).rgb, vec3(1.0, 1.0 / 255.0, 1.0 / 65025.0));
    float here = clamp(c.z / c.w * 0.5 + 0.5, 0.0, 1.0);
    return stored < here - u_shelterBias / (4.0 * u_shelterRange) ? 1.0 : 0.0;
}`;
// The optical energy approximation mixes direct and multiple scattering, with a maximum of 1 + 0.25.
const CLOUD_SCATTER_MAX = 1.25;
const upperCloudSamples = UPPER_CLOUD_QUADRATURE.flat().map(([t, w]) => `vec2(${t.toFixed(10)}, ${w.toFixed(10)})`);
/** The cloud ray integration shared by the realtime pass, panorama bake, and composite fallback. */
const CLOUD_GLSL = `const int CLOUD_STEPS_MAX = ${qualityUniformMax('cloudSteps')};
const int CLOUD2_STEPS_MAX = ${Math.min(qualityUniformMax('cloudUpperSteps'), UPPER_CLOUD_QUADRATURE.length)};
const vec2 UPPER_CLOUD_SAMPLES[${upperCloudSamples.length}] = vec2[${upperCloudSamples.length}](${upperCloudSamples.join(', ')});
const int CLOUD_SHADOW_SAMPLES_MAX = ${qualityUniformMax('cloudShadowSamples')};
/// Where a coverage texture is given, the shape of the clouds on the ground is its, and the noise erodes it. The layers are tiled in kilometres
/// of the cloud plane, the second a softer, higher one folded in.
${CLOUD_FIELD_GLSL}

${cloudDensitySource(false)}

${UPPER_CLOUD_LIGHT_GLSL}

float lowerCloudExtinction(float overcast) {
    return ${CLOUD_EXTINCTION.clear} * (1.0 + overcast * ${CLOUD_EXTINCTION.lowerOvercast.toFixed(1)});
}
float upperCloudExtinction(float overcast) {
    return ${CLOUD_EXTINCTION.clear} * (1.0 + overcast * ${CLOUD_EXTINCTION.upperOvercast.toFixed(1)});
}

// Average the combined eye and sun transmission over one interval of cloud optical depth.
float upperCloudIntervalLight(float viewDepth, vec2 sunDepth) {
    vec2 depth = sunDepth + vec2(0.0, viewDepth);
    float delta = abs(depth.y - depth.x);
    float mean = delta < 1e-3 ? 1.0 - 0.5 * delta : (1.0 - exp(-delta)) / delta;
    return viewDepth * exp(-min(depth.x, depth.y)) * mean;
}

/// Store each layer's transmission, the shadow strength, and the combined
/// transmission below both layers. The receiver supplies its own height.
vec4 cloudShadowOnRay(vec3 point, vec3 sun, float coverage, float overcast, vec3 drift, float jitter) {
    float strength = u_cloudShadow * cloudShadowFade(sun.y) * 0.8;
    if (strength <= 0.0008 || (coverage <= ${CLOUD_MIN_COVERAGE} && u_cloud2Coverage <= ${CLOUD_MIN_COVERAGE})) return vec4(1.0, 1.0, 0.0, 1.0);
    float k = 1.0 / max(u_unitsPerKm, 1e-3);
    vec3 p = point * k + vec3(0.0, u_altitude, 0.0);
    // Move the probe below the layers without changing the sun ray.
    p += sun * ((min(u_cloudBase, u_cloud2Base) - p.y) / sun.y);
    float sigma = lowerCloudExtinction(overcast);
    float tau = 0.0;
    if (coverage > ${CLOUD_MIN_COVERAGE}) {
        float tb = (u_cloudBase - p.y) / sun.y;
        float N = clamp(floor(u_cloudShadowSamples), 1.0, float(CLOUD_SHADOW_SAMPLES_MAX));
        // Jitter estimates spatial noise, not the thickness of the vertical profile.
        // Normalize by the sampled weights and integrate both smoothstep fades exactly.
        const float column = 0.5 * (1.0 + LOWER_TOP_FADE - LOWER_BASE_FADE);
        float lengthKm = u_cloudThickness / sun.y;
        float offset = N == 1.0 ? 0.5 : jitter;
        float weights = 0.0;
        float density = 0.0;
        for (int i = 0; i < CLOUD_SHADOW_SAMPLES_MAX; ++i) {
            if (float(i) >= N) break;
            float t = tb + (float(i) + offset) * (lengthKm / N);
            vec3 q = p + sun * t + drift;
            weights += lowerCloudShape((q.y - u_cloudBase) / u_cloudThickness);
            density += cloudDensity(q, coverage, u_cloudBase, u_cloudThickness, 2);
        }
        tau = sigma * lengthKm * column * (density / max(weights, 1e-5));
    }
    float lower = exp(-tau);
    float upper = exp(-upperCloudOpticalDepth(p, sun, u_cloudEvolve, upperCloudExtinction(overcast)));
    return vec4(lower, upper, strength, 1.0 - strength * (1.0 - lower * upper));
}
/// A pass that keeps its last frame (the cloud pass, see skyCloudsSource) walks a share of the slab's steps and moves where in each step it
/// samples from frame to frame; what it walked before fills the rest in. The bake and the composite walk every step from the same place.
float cloudStepShare = 1.0;
float cloudJitterShift = 0.0;
const float CLOUD_COVERAGE_MIN = ${CLOUD_MIN_COVERAGE};
const float CLOUD_VIEW_MIN_Y = 0.01;
// The cloud colour pass follows upward rays. A slab below the eye can still shadow the ground.
bool cloudSlabAbove(float altitude, float coverage, float base, float thick) {
    return coverage > CLOUD_COVERAGE_MIN && altitude < base + thick;
}
float lowerCloudCoverage(float overcast) {
    return max(u_clouds, overcast * ${OVERCAST_CLOUD_COVERAGE});
}
bool cloudsOnRay(vec3 dir, float altitude, float overcast) {
    return dir.y > CLOUD_VIEW_MIN_Y && (
        cloudSlabAbove(altitude, lowerCloudCoverage(overcast), u_cloudBase, u_cloudThickness)
        || cloudSlabAbove(altitude, u_cloud2Coverage, u_cloud2Base, u_cloud2Thickness));
}
float cloudBayer(vec2 p) {
    ivec2 q = ivec2(p) & 3;
    int b = ((q.x ^ q.y) & 1) * 8 + (q.y & 1) * 4 + (((q.x ^ q.y) >> 1) & 1) * 2 + ((q.y >> 1) & 1);
    return (float(b) + 0.5) / 16.0;
}
/// Keep the two layers' scattering separate for their atmospheric sunlight. The shared ambient integral is 1 - T.
void cloudLayer(vec3 origin, vec3 dir, vec3 sun, float overcast, vec3 windDrift, out vec2 D, out float T) {
    D = vec2(0.0);
    T = 1.0;
    float coverage = lowerCloudCoverage(overcast);
    if (cloudSlabAbove(origin.y, coverage, u_cloudBase, u_cloudThickness)) {
        float base = u_cloudBase;
        float thick = u_cloudThickness;
        float tb = max(base - origin.y, 0.0) / dir.y;
        float tt = min((base + thick - origin.y) / dir.y, tb + thick * 6.0);
        float steps = clamp(floor(u_cloudSteps), 1.0, float(CLOUD_STEPS_MAX));
        steps = max(floor(steps * cloudStepShare + 0.5), 1.0);
        float ds = (tt - tb) / steps;
        float jitter = fract(cloudBayer(gl_FragCoord.xy) + cloudJitterShift);
        float sigma = lowerCloudExtinction(overcast);
        float upperSigma = upperCloudExtinction(overcast);
        float upperShade = u_cloud2Coverage > CLOUD_COVERAGE_MIN && u_cloud2Base + u_cloud2Thickness > max(base, origin.y)
                         ? cloudShadowFade(sun.y) : 0.0;
        vec3 drift = windDrift;
        float trans = 1.0;
        float scattered = 0.0;
        for (int i = 0; i < CLOUD_STEPS_MAX; ++i) {
            if (float(i) >= steps || trans < 0.02) break;
            float t = tb + (float(i) + jitter) * ds;
            vec3 p = origin + dir * t + drift;
            float d = cloudDensity(p, coverage, base, thick, 3);
            if (d < 0.002) continue;
            float tau = 0.0;
            // Short, then longer: the light that matters is lost near the point, and the far side of a deep cloud still has to count.
            float reach = max(thick, 0.5) * 0.14;
            for (int k = 1; k <= 3; ++k) {
                float along = reach * float(k * k);
                vec3 q = p + sun * along;
                tau += cloudDensity(q, coverage, base, thick, 2) * reach * float(2 * k - 1) * sigma;
            }
            // Beer's law, with the light that scatters on through a cloud many times; and a little less at the very skin, where little has scattered yet.
            float energy = (exp(-tau * 1.1) + 0.25 * exp(-tau * 0.25)) * mix(1.0, 1.0 - exp(-(d * sigma * ds + tau) * 3.0), 0.5);
            if (upperShade > 0.0) {
                // The upper deck has its own drift. Evaluate it along the sun ray of this lower sample.
                float upperDepth = upperCloudOpticalDepth(origin + dir * t, sun, u_cloudEvolve, upperSigma);
                energy *= mix(1.0, exp(-upperDepth), upperShade);
            }
            float ext = d * sigma * ds;
            float tr = exp(-ext);
            scattered += trans * (1.0 - tr) * energy;
            trans *= tr;
        }
        float fade = smoothstep(CLOUD_VIEW_MIN_Y, 0.14, dir.y);
        T = mix(1.0, trans, fade);
        D.x = scattered * fade;
    }
    if (cloudSlabAbove(origin.y, u_cloud2Coverage, u_cloud2Base, u_cloud2Thickness)) {
        float tb = max(u_cloud2Base - origin.y, 0.0) / dir.y;
        float tt = max(u_cloud2Base + u_cloud2Thickness - origin.y, 0.0) / dir.y;
        int steps = int(clamp(floor(u_cloud2Steps), 1.0, float(CLOUD2_STEPS_MAX)));
        int first = steps * (steps - 1) / 2;
        float span = tt - tb;
        float sigma = upperCloudExtinction(overcast);
        vec3 drift = windDrift + vec3(u_cloud2DriftX - u_cloudDriftX, 0.0, u_cloud2DriftZ - u_cloudDriftZ);
        float start = clamp((origin.y - u_cloud2Base) / u_cloud2Thickness, 0.0, 1.0);
        float h = start;
        float above = upperCloudColumn(h);
        float fullColumn = upperCloudColumn(0.0);
        float viewScale = sigma * u_cloud2Thickness / dir.y;
        float sunSlope = max(abs(sun.y), 1e-5);
        float sunScale = sigma * u_cloud2Thickness / sunSlope;
        // A sun above the cloud enters through the top. Twilight can light the cloud through its base.
        bool sunAbove = sun.y >= 0.0;
        float boundary = sunAbove ? u_cloud2Base + u_cloud2Thickness : u_cloud2Base;
        float trans = 1.0;
        float scattered = 0.0;
        for (int i = 0; i < CLOUD2_STEPS_MAX; ++i) {
            if (i >= steps) break;
            // Use fixed nodes for the spatial field. Integrate the vertical profile exactly over their intervals.
            vec2 sampleAt = UPPER_CLOUD_SAMPLES[first + i];
            float t = tb + sampleAt.x * span;
            vec3 p = origin + dir * t + drift;
            h = i == steps - 1 ? 1.0 : min(1.0, h + sampleAt.y * (1.0 - start));
            float nextAbove = upperCloudColumn(h);
            float viewDepth = upperCloudField(p, u_cloudEvolve) * viewScale * max(above - nextAbove, 0.0);
            if (viewDepth > 0.0) {
                float offset = min(0.5 * abs(boundary - p.y) / sunSlope, ${UPPER_CLOUD_SUN_SAMPLE_LIMIT_KM.toFixed(1)});
                float sunDensity = upperCloudField(p + sun * offset, u_cloudEvolve) * sunScale;
                vec2 column = sunAbove ? vec2(above, nextAbove) : fullColumn - vec2(above, nextAbove);
                scattered += trans * upperCloudIntervalLight(viewDepth, column * sunDensity);
                trans *= exp(-viewDepth);
            }
            above = nextAbove;
        }
        float fade = smoothstep(CLOUD_VIEW_MIN_Y, 0.14, dir.y);
        trans = mix(1.0, trans, fade);
        scattered *= fade;
        // The nearer layer transmits part of the scattering from the farther one.
        if (u_cloud2Base >= u_cloudBase) D.y = T * scattered;
        else { D.x *= trans; D.y = scattered; }
        T *= trans;
    }
}
`;

// Use the same tangent frame and per-ray height as the cloud shadows. Without shadows the cloud pattern moves with the eye.
const CLOUD_VIEW_ORIGIN_GLSL = `vec3 cloudViewOrigin(vec3 entry, vec3 eye, mat3 frame, bool spherical) {
    vec3 offset = cloudRayOffset(v_texCoord);
    vec3 point = u_cloudShadow > ${CLOUD_SHADOW_MIN_STRENGTH}
        ? cloudFieldPosition(entry, eye, offset, frame, spherical) : frame * offset;
    return point / max(u_unitsPerKm, 1e-3) + vec3(0.0, u_altitude, 0.0);
}`;

/** Reads the direct scattering and transmittance of a sky direction from the panorama. */
const SKY_CLOUD_PANORAMA_READ_GLSL = `vec4 readCloudPanorama(vec3 dir) {
    if (dir.y <= CLOUD_VIEW_MIN_Y) return vec4(0.0, 0.0, 0.0, 1.0);
    vec2 at = dir.xz / (1.0 + dir.y) * 0.5 + 0.5;
    // Only the lower march uses Bayer jitter. The upper deck uses fixed nodes,
    // so widening the filter there erases small backlit clouds and fills gaps.
    float coverage = lowerCloudCoverage(clamp(u_overcast, 0.0, 1.0));
    vec4 baked;
    if (cloudSlabAbove(u_altitude, coverage, u_cloudBase, u_cloudThickness)) {
        // Fade the footprint with the lower density ramp and its top profile.
        // Crossing the slab boundary must not switch the upper deck's sharpness.
        float h = (u_altitude - u_cloudBase) / u_cloudThickness;
        float radius = smoothstep(CLOUD_COVERAGE_MIN, CLOUD_COVERAGE_MIN + u_cloudSoftness, coverage)
                     * lowerCloudShape(max(LOWER_TOP_FADE, h));
        vec2 px = vec2(radius / 512.0);
        baked = (texture(u_cloudPanorama, at - px) + texture(u_cloudPanorama, at + vec2(px.x, -px.y))
            + texture(u_cloudPanorama, at + vec2(-px.x, px.y)) + texture(u_cloudPanorama, at + px)) * 0.25;
    } else {
        baked = texture(u_cloudPanorama, at);
    }
    return vec4(baked.rg * ${CLOUD_SCATTER_MAX}, 0.0, baked.a);
}`;

/** The cloud pass marches until its panorama is available, then reads the baked layer. */
function skyCloudsSource(): string {
    return `#pragma shader "PP Sky Clouds"
#pragma version 300 es
#pragma feature ES_LOG_SCENE_DEPTH
#pragma domain PostProcess
#pragma param u_intensity float default(1) range(0,8)
#pragma param u_panorama float default(0) range(0,1)
// A marker the engine reads, not a setting: with it declared (and the background not kept) the scene is cleared to nothing, so its alpha
// is how much of each pixel geometry covers and the sky is laid under it. See PostProcessPipeline::sceneCoverageWanted.
#pragma param u_sceneCoverage float default(1) range(0,1)
#pragma param u_sceneAlphaIsCoverage float default(0) ui(hidden)
#pragma param u_overcast float default(0) range(0,1)
#pragma param u_haze float default(1) range(0,8)
#pragma param u_altitude float default(${CLOUD_VERTICAL_DEFAULTS.altitude}) range(0,20)
#pragma param u_sunSize float default(1) range(0.2,8)
#pragma param u_sunBrightness float default(40) range(0,400)
#pragma param u_sunGlow float default(0) range(0,4)
#pragma param u_moon float default(1) range(0,4)
#pragma param u_stars float default(1) range(0,4)
#pragma param u_clouds float default(${CLOUD_DEFAULT_COVERAGE}) range(0,1)
#pragma param u_cloudBase float default(${CLOUD_VERTICAL_DEFAULTS.base}) range(0.2,10)
#pragma param u_cloudThickness float default(${CLOUD_VERTICAL_DEFAULTS.thickness}) range(0.2,8)
#pragma param u_cloudBrightness float default(1) range(0,4)
#pragma param u_windSpeed float default(0.05) range(0,2)
#pragma param u_windDirection float default(60) range(0,360)
#pragma param u_followSun float default(1) range(0,1)
#pragma param u_planetRadius float default(0) range(0,100000000)
#pragma param u_planetX float default(0) range(-100000000,100000000)
#pragma param u_planetY float default(0) range(-100000000,100000000)
#pragma param u_planetZ float default(0) range(-100000000,100000000)
${planetSkyPrecisionParams()}
#pragma param u_sunAzimuth float default(40) range(0,360)
#pragma param u_sunElevation float default(35) range(-90,90)
#pragma param u_cloudShadow float default(0) range(0,1)
${CLOUD_UNITS_PARAM}
#pragma param u_cloudMask texture default(black)
#pragma param u_cloudMaskTile float default(0) range(0,100)
#pragma param u_cloudMask2 texture default(black)
#pragma param u_cloudMask2Tile float default(0) range(0,100)
#pragma param u_cloudScale float default(1) range(0.1,8)
#pragma param u_cloudSoftness float default(0.22) range(0.02,1)
#pragma param u_cloudChange float default(0.004) range(0,1)
#pragma param u_cloudSilver float default(0.6) range(0,2)
#pragma param u_cloud2Coverage float default(0) range(0,1)
#pragma param u_cloud2Base float default(${CLOUD_VERTICAL_DEFAULTS.upperBase}) range(0.2,20)
#pragma param u_cloud2Thickness float default(${CLOUD_VERTICAL_DEFAULTS.upperThickness}) range(0.05,8)
#pragma param u_cloud2Scale float default(1.8) range(0.1,8)
#pragma param u_cloud2Wind float default(1.6) range(0,8)
#pragma param u_cloudDriftX float default(0) range(-100000000,100000000)
#pragma param u_cloudDriftZ float default(0) range(-100000000,100000000)
#pragma param u_cloud2DriftX float default(0) range(-100000000,100000000)
#pragma param u_cloud2DriftZ float default(0) range(-100000000,100000000)
#pragma param u_cloudEvolve float default(0) range(0,100000000)
#pragma param u_cloudPanoramaOn float default(0) range(0,1)
#pragma param u_cloudPanorama texture default(black)
#pragma param u_cloudPanoramaSun vec4 default(0,1,0,0)
#pragma param u_temporal float default(1) range(0,1)
#pragma param u_atmosphereHistoryReset float default(0) range(0,1)
${CLOUD_SUN_HISTORY_PARAM}
// What the engine hands a pass that keeps its last frame (u_feedback): that frame, whether there is one, and the camera that saw it.
#pragma param u_feedback texture default(black)
#pragma param u_historyValid float default(0) range(0,1)
#pragma param u_prevViewProjection0 color default(1,0,0,0)
#pragma param u_prevViewProjection1 color default(0,1,0,0)
#pragma param u_prevViewProjection2 color default(0,0,1,0)
#pragma param u_prevViewProjection3 color default(0,0,0,1)
${CLOUD_LEVEL_PARAMS}
#pragma lights
#pragma highprecision

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${RAY_START_GLSL}
${VIEW_RAY_DIRECTION_GLSL}
${SKY_SURFACE_GLSL}

${HASH13_GLSL}
${IGN_GLSL}
${VALUE_NOISE3_GLSL}

${FOG_ORTHO_OFFSET_GLSL}
${planetSkyFrameSource()}

${CLOUD_GLSL}
${CLOUD_VIEW_ORIGIN_GLSL}
${SKY_CLOUD_PANORAMA_READ_GLSL}
void main() {
    vec4 src = texture(u_texture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    float depth = texelFetch(u_sceneDepth, clamp(ivec2(v_texCoord * vec2(size)), ivec2(0), size - ivec2(1)), 0).r;
    // The scene was cleared to nothing when the background is not kept (the engine's rule, same threshold): what is left of a pixel's
    // alpha is how much the sky shows through it, and that includes a pixel whose depth says surface because one sample of it is.
    bool covered = u_panorama <= 0.001;
    bool geometry = skySurface(ivec2(v_texCoord * vec2(size)), size, src.a, depth, covered);
    // A sky texel carries the two decks' scattering in red and green and transmittance in alpha.
    // A surface has a negative alpha marker.
    if (geometry) { fragColor = vec4(1.0, 0.0, 0.0, -1.0); return; }

    vec3 entry = viewRayOrigin(v_texCoord);
    vec3 dir = esViewRayDirection(v_texCoord);

    vec4 lightDir, lightColor;
    ivec2 tiles;
    findSun(lightDir, lightColor, tiles);
    bool follow = u_followSun > 0.5 && lightDir.w > 0.5;
    float az = radians(u_sunAzimuth);
    float el = radians(u_sunElevation);
    vec3 sun = follow ? lightDir.xyz : vec3(cos(el) * sin(az), sin(el), cos(el) * cos(az));

    // The submitted light can have changed since the CPU saw the last frame's sun.
    bool panorama = u_cloudPanoramaOn > 0.5 && u_camera.w > 0.5 && u_planetRadius <= 0.0;
    if (panorama && dot(sun, u_cloudPanoramaSun.xyz) >= ${CLOUD_SUN_HISTORY_COSINE}) {
        fragColor = readCloudPanorama(dir);
        return;
    }

    // Where this direction was on the screen a frame ago, and the slab worked out there then: the four texels around it, all of them sky.
    // Then half the slab's steps are walked, from a place in each step that moves every frame, and the frames average out into the full
    // walk; a direction with no such past (the first frame, a cut, sky just uncovered by a moving edge) walks every step.
    vec4 past = vec4(0.0);
    bool reused = false;
    if (!panorama && u_temporal > 0.5 && u_historyValid > 0.5 && u_atmosphereHistoryReset < 0.5) {
        vec4 prev = mat4(u_prevViewProjection0, u_prevViewProjection1, u_prevViewProjection2, u_prevViewProjection3) * vec4(dir, 0.0);
        if (prev.w > 1e-6) {
            ivec2 hsize = textureSize(u_feedback, 0);
            vec2 hf = (prev.xy / prev.w * 0.5 + 0.5) * vec2(hsize) - 0.5;
            ivec2 base = ivec2(floor(hf));
            vec2 fr = hf - vec2(base);
            if (all(greaterThanEqual(base, ivec2(0))) && all(lessThan(base + ivec2(1), hsize))) {
                vec4 a = texelFetch(u_feedback, base, 0);
                vec4 b = texelFetch(u_feedback, base + ivec2(1, 0), 0);
                vec4 c = texelFetch(u_feedback, base + ivec2(0, 1), 0);
                vec4 d = texelFetch(u_feedback, base + ivec2(1, 1), 0);
                reused = min(min(a.a, b.a), min(c.a, d.a)) >= 0.0;
                past = mix(mix(a, b, fr.x), mix(c, d, fr.x), fr.y);
            }
        }
    }
    if (reused) {
        cloudStepShare = 0.5;
        cloudJitterShift = fract(float(int(u_time.w * 60.0) & 63) * 0.6180339887);
    }
    vec3 eye = skyEye();
    bool spherical = u_planetRadius > 0.0;
    mat3 frame = mat3(1.0);
    if (spherical) frame = planetSkyFrame(eye);
    dir = frame * dir;
    sun = frame * sun;
    vec3 cloudOrigin = cloudViewOrigin(entry, eye, frame, spherical);
    float overcast = clamp(u_overcast, 0.0, 1.0);
    if (!cloudsOnRay(dir, cloudOrigin.y, overcast)) {
        // Neither slab contributes on this ray. Preserve the cloud pass's history blend when clouds have just cleared.
        vec4 clearAir = vec4(0.0, 0.0, 0.0, 1.0);
        fragColor = reused ? mix(past, clearAir, 0.2) : clearAir;
        return;
    }
    vec2 D;
    float T;
    cloudLayer(cloudOrigin, dir, sun, overcast, vec3(u_cloudDriftX, 0.0, u_cloudDriftZ), D, T);
    vec4 layer = vec4(D, 0.0, T);
    fragColor = reused ? mix(past, layer, 0.2) : layer;
}
#pragma end

`;
}

/** The bake's source (cloudBake.ts): the cloud pass with its mains replaced by one that marches the direction a panorama texel stands for. */
function skyCloudsBakeSource(): string {
    return `#pragma shader "PP Sky Clouds Bake"
#pragma version 300 es
#pragma feature ES_LOG_SCENE_DEPTH
#pragma domain PostProcess
#pragma param u_intensity float default(1) range(0,8)
#pragma param u_panorama float default(0) range(0,1)
// A marker the engine reads, not a setting: with it declared (and the background not kept) the scene is cleared to nothing, so its alpha
// is how much of each pixel geometry covers and the sky is laid under it. See PostProcessPipeline::sceneCoverageWanted.
#pragma param u_sceneCoverage float default(1) range(0,1)
#pragma param u_overcast float default(0) range(0,1)
#pragma param u_haze float default(1) range(0,8)
#pragma param u_altitude float default(${CLOUD_VERTICAL_DEFAULTS.altitude}) range(0,20)
#pragma param u_sunSize float default(1) range(0.2,8)
#pragma param u_sunBrightness float default(40) range(0,400)
#pragma param u_sunGlow float default(0) range(0,4)
#pragma param u_moon float default(1) range(0,4)
#pragma param u_stars float default(1) range(0,4)
#pragma param u_clouds float default(${CLOUD_DEFAULT_COVERAGE}) range(0,1)
#pragma param u_cloudBase float default(${CLOUD_VERTICAL_DEFAULTS.base}) range(0.2,10)
#pragma param u_cloudThickness float default(${CLOUD_VERTICAL_DEFAULTS.thickness}) range(0.2,8)
#pragma param u_cloudBrightness float default(1) range(0,4)
#pragma param u_windSpeed float default(0.05) range(0,2)
#pragma param u_windDirection float default(60) range(0,360)
#pragma param u_followSun float default(1) range(0,1)
#pragma param u_planetRadius float default(0) range(0,100000000)
#pragma param u_planetX float default(0) range(-100000000,100000000)
#pragma param u_planetY float default(0) range(-100000000,100000000)
#pragma param u_planetZ float default(0) range(-100000000,100000000)
#pragma param u_sunAzimuth float default(40) range(0,360)
#pragma param u_sunElevation float default(35) range(-90,90)
#pragma param u_cloudShadow float default(0) range(0,1)
${CLOUD_UNITS_PARAM}
#pragma param u_cloudMask texture default(black)
#pragma param u_cloudMaskTile float default(0) range(0,100)
#pragma param u_cloudMask2 texture default(black)
#pragma param u_cloudMask2Tile float default(0) range(0,100)
#pragma param u_cloudScale float default(1) range(0.1,8)
#pragma param u_cloudSoftness float default(0.22) range(0.02,1)
#pragma param u_cloudChange float default(0.004) range(0,1)
#pragma param u_cloudSilver float default(0.6) range(0,2)
#pragma param u_cloud2Coverage float default(0) range(0,1)
#pragma param u_cloud2Base float default(${CLOUD_VERTICAL_DEFAULTS.upperBase}) range(0.2,20)
#pragma param u_cloud2Thickness float default(${CLOUD_VERTICAL_DEFAULTS.upperThickness}) range(0.05,8)
#pragma param u_cloud2Scale float default(1.8) range(0.1,8)
#pragma param u_cloud2Wind float default(1.6) range(0,8)
#pragma param u_cloudDriftX float default(0) range(-100000000,100000000)
#pragma param u_cloudDriftZ float default(0) range(-100000000,100000000)
#pragma param u_cloud2DriftX float default(0) range(-100000000,100000000)
#pragma param u_cloud2DriftZ float default(0) range(-100000000,100000000)
#pragma param u_cloudEvolve float default(0) range(0,100000000)
#pragma param u_bakedClouds float default(0) range(0,1)
#pragma param u_cloudPanoramaOn float default(0) range(0,1)
#pragma param u_cloudPanorama texture default(black)
#pragma param u_bakeA vec4 default(0,1,0,0)
#pragma param u_bakeB vec4 default(512,512,0,0)
${CLOUD_LEVEL_PARAMS}
#pragma highprecision

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${HASH13_GLSL}
${IGN_GLSL}
${VALUE_NOISE3_GLSL}

${CLOUD_GLSL}
void main() {
    // A texel of the panorama is a direction above the horizon by the stereographic dome: its place in the whole target, in either backend's
    // own rows, is the uv the cloud pass reads it back by.
    vec2 p = gl_FragCoord.xy / u_bakeB.xy * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) { p /= sqrt(r2); r2 = 1.0; }
    vec3 dir = vec3(2.0 * p.x, 1.0 - r2, 2.0 * p.y) / (1.0 + r2);
    vec3 sun = normalize(u_bakeA.xyz);
    float overcast = clamp(u_overcast, 0.0, 1.0);
    // u_bakeB carries the panorama size in xy and the shared world anchor in zw.
    vec3 cloudOrigin = vec3(u_bakeB.z, u_altitude, u_bakeB.w);
    if (!cloudsOnRay(dir, cloudOrigin.y, overcast)) {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }
    vec2 D;
    float T;
    cloudLayer(cloudOrigin, dir, sun, overcast, vec3(u_cloudDriftX, 0.0, u_cloudDriftZ), D, T);
    fragColor = vec4(D / ${CLOUD_SCATTER_MAX}, 0.0, T);
}
#pragma end

`;
}

export const atmosphereEffects = {
    ...rain2dEffects,
    ...fog2dEffects,
    /**
     * A sky that has a time of day and weather in it: the scattering of the atmosphere, a sun that goes red as it sets, a
     * moon, stars, and volumetric clouds that the sun lights.
     *
     * Pass 2 of 2, the composite: it reads back the clouds the first pass worked out at half size (see createSkyClouds) and draws
     * the dome, sun, moon and stars, which have an edge, at full size.
     */
    createSkyAtmosphere(): ShaderHandle {
        const source = `#pragma shader "PP Sky Atmosphere"
#pragma version 300 es
#pragma feature ES_LOG_SCENE_DEPTH
#pragma domain PostProcess
#pragma param u_skyLayers float default(1) ui(hidden)
#pragma param u_intensity float default(1) range(0,8)
#pragma param u_panorama float default(0) range(0,1)
// A marker the engine reads, not a setting: with it declared (and the background not kept) the scene is cleared to nothing, so its alpha
// is how much of each pixel geometry covers and the sky is laid under it. See PostProcessPipeline::sceneCoverageWanted.
#pragma param u_sceneCoverage float default(1) range(0,1)
#pragma param u_sceneAlphaIsCoverage float default(0) ui(hidden)
#pragma param u_overcast float default(0) range(0,1)
#pragma param u_haze float default(1) range(0,8)
#pragma param u_altitude float default(${CLOUD_VERTICAL_DEFAULTS.altitude}) range(0,20)
#pragma param u_skyGroundKm float default(0) ui(hidden)
#pragma param u_airScale float default(1) range(0.001,1)
#pragma param u_sunSize float default(1) range(0.2,8)
#pragma param u_sunBrightness float default(40) range(0,400)
#pragma param u_sunGlow float default(0) range(0,4)
#pragma param u_moon float default(1) range(0,4)
#pragma param u_stars float default(1) range(0,4)
#pragma param u_clouds float default(${CLOUD_DEFAULT_COVERAGE}) range(0,1)
#pragma param u_cloudBase float default(${CLOUD_VERTICAL_DEFAULTS.base}) range(0.2,10)
#pragma param u_cloudThickness float default(${CLOUD_VERTICAL_DEFAULTS.thickness}) range(0.2,8)
#pragma param u_cloudBrightness float default(1) range(0,4)
#pragma param u_windSpeed float default(0.05) range(0,2)
#pragma param u_windDirection float default(60) range(0,360)
#pragma param u_followSun float default(1) range(0,1)
#pragma param u_planetRadius float default(0) range(0,100000000)
#pragma param u_planetX float default(0) range(-100000000,100000000)
#pragma param u_planetY float default(0) range(-100000000,100000000)
#pragma param u_planetZ float default(0) range(-100000000,100000000)
${planetSkyPrecisionParams()}
#pragma param u_sunAzimuth float default(40) range(0,360)
#pragma param u_sunElevation float default(35) range(-90,90)
#pragma param u_cloudShadow float default(0) range(0,1)
${CLOUD_UNITS_PARAM}
${CLOUD_SHADOW_PARAMS.join(String.fromCharCode(10))}
#pragma param u_layeredCloudShadow float default(1) ui(hidden)
#pragma param u_cloudShadowGrid color default(0,0,0,256) ui(hidden)
#pragma param u_cloudMask texture default(black)
#pragma param u_cloudMaskTile float default(0) range(0,100)
#pragma param u_cloudMask2 texture default(black)
#pragma param u_cloudMask2Tile float default(0) range(0,100)
#pragma param u_cloudScale float default(1) range(0.1,8)
#pragma param u_cloudSoftness float default(0.22) range(0.02,1)
#pragma param u_cloudChange float default(0.004) range(0,1)
#pragma param u_cloudSilver float default(0.6) range(0,2)
#pragma param u_cloud2Coverage float default(0) range(0,1)
#pragma param u_cloud2Base float default(${CLOUD_VERTICAL_DEFAULTS.upperBase}) range(0.2,20)
#pragma param u_cloud2Thickness float default(${CLOUD_VERTICAL_DEFAULTS.upperThickness}) range(0.05,8)
#pragma param u_cloud2Scale float default(1.8) range(0.1,8)
#pragma param u_cloud2Wind float default(1.6) range(0,8)
#pragma param u_cloudDriftX float default(0) range(-100000000,100000000)
#pragma param u_cloudDriftZ float default(0) range(-100000000,100000000)
#pragma param u_cloud2DriftX float default(0) range(-100000000,100000000)
#pragma param u_cloud2DriftZ float default(0) range(-100000000,100000000)
#pragma param u_cloudEvolve float default(0) range(0,100000000)
#pragma param u_airDensity float default(1) range(0,8)
#pragma param u_airColor color default(${AIR_COLOR_EARTH_PARAM})
#pragma param u_hazeColor color default(1,1,1,1)
${SKY_LEVEL_PARAMS}
#pragma lights

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

// The ground and the top of the air: the Earth's, or a planet's (u_skyGroundKm, set from its radius) with the same air over it.
// Set first thing in main(): a const cannot be read from a uniform.
float R_E = ${SKY_GROUND_RADIUS_KM.toFixed(1)};
float R_A = ${SKY_ATMOSPHERE_RADIUS_KM.toFixed(1)};
// The eye's height for the dome, in the air's own scale (u_altitude over u_airScale); the clouds keep the height as it is.
float SKY_ALT = 0.0;
${AIR_BETA_GLSL}
const float BETA_M = 0.021;
const float H_R = 8.0;
const float H_M = 1.2;
const float SUN_I = 22.0;
const float SKY_GLOW = 0.03;
/// Where a view ray starts: the near plane of a perspective eye. An orthographic eye's depth range runs from far BEHIND the camera to far ahead of it
/// (the projection is built with near = -far), so depth 0 is that far-behind plane, kilometres above a camera that stands on the ground: the plane
/// the camera stands in is mid-depth. The cloud layer is placed by this height, so a start behind the camera moves the clouds and their shadows.
${RAY_START_GLSL}
${VIEW_RAY_DIRECTION_GLSL}

${HASH13_GLSL}
${IGN_GLSL}
${VALUE_NOISE3_GLSL}

/// A colour written here as sRGB, as the light it stands for: the sky is worked out in light whatever frame it is drawn into.
vec3 lin(vec3 c) {
    return srgbToLinear(c);
}

${SPHERE_HALF_CHORD_GLSL}

/// The turn that takes up to +Y by the shortest way: the sky is worked out where up is +Y, so on a round world it is worked out in the frame of the ground the camera stands on.
${FOG_ORTHO_OFFSET_GLSL}
${planetSkyFrameSource()}

/// The air between p and the top of the atmosphere along d, as (Rayleigh, Mie, ozone) optical depth; w is 0 where the planet is in the way.
${LIGHT_DEPTH_GLSL}

/// The sky's radiance along dir: single scattering, plus light scattered more than once as one even glow (SKY_GLOW of the sun's light
/// where it scatters, half its colour and half grey) - without it a noon horizon is a dull olive, not white. @p sunTrans is the sun's
/// light by the time it reaches the viewer.
${SCATTER_GLSL}

${CLOUD_GLSL}
${CLOUD_VIEW_ORIGIN_GLSL}
${SKY_SURFACE_GLSL}
${FIT_HDR_COMPOSITE_GLSL}

const float UP_MIN_WEIGHT = 0.15;

/// The cloud layer for a sky pixel, read from the half-size pass: the sky texels among the four it falls between (a surface's
/// texel has a negative alpha), by bilinear weight. False when none of them is sky, and the pixel works it out itself.
vec4 splineWeights(float f) {
    float f2 = f * f, f3 = f2 * f;
    return vec4(1.0 - 3.0 * f + 3.0 * f2 - f3, 4.0 - 6.0 * f2 + 3.0 * f3, 1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3, f3) / 6.0;
}

bool upsampledClouds(out vec2 D, out float T) {
    ivec2 hsize = textureSize(u_texture, 0);
    vec2 hf = v_texCoord * vec2(hsize) - 0.5;
    ivec2 base = ivec2(floor(hf));
    vec2 fr = hf - vec2(base);
    vec3 sum = vec3(0.0);
    float wsum = 0.0;
    // Four texels a side and not two: the march's jitter is a pattern a couple of texels across, which a plain bilinear read shows as a halftone, and a cloud has no edge this softens.
    vec4 wx = splineWeights(fr.x), wy = splineWeights(fr.y);
    for (int y = 0; y < 4; ++y) {
        for (int x = 0; x < 4; ++x) {
            vec4 h = texelFetch(u_texture, clamp(base + ivec2(x - 1, y - 1), ivec2(0), hsize - ivec2(1)), 0);
            if (h.a < 0.0) continue;
            float bw = wx[x] * wy[y];
            sum += h.rga * bw;
            wsum += bw;
        }
    }
    if (wsum < UP_MIN_WEIGHT) return false;
    sum /= wsum;
    D = sum.xy;
    T = sum.z;
    return true;
}

vec3 compositeSun() {
    vec4 lightDir, lightColor;
    ivec2 tiles;
    findSun(lightDir, lightColor, tiles);
    bool follow = u_followSun > 0.5 && lightDir.w > 0.5;
    float az = radians(u_sunAzimuth);
    float el = radians(u_sunElevation);
    return follow ? lightDir.xyz : vec3(cos(el) * sin(az), sin(el), cos(el) * cos(az));
}

${SUN_GLOW_GLSL}
float skyPixelAreaScale(vec3 px, vec3 py, vec3 pw, float clipW, vec2 size) {
    return abs(dot(cross(px, py), pw)) * size.x * size.y * 0.25 / (clipW * clipW * clipW);
}
vec3 sunGlowProjection(vec3 worldSun, float sunR) {
    // In an orthographic view all rays travel in the same direction.
    if (u_camera.w <= 0.5) return vec3(0.0);
    vec4 clip = u_projection * vec4(worldSun, 0.0);
    if (clip.w <= 1e-4) return vec3(0.0);
    vec3 px = vec3(u_projection[0].x, u_projection[1].x, u_projection[2].x);
    vec3 py = vec3(u_projection[0].y, u_projection[1].y, u_projection[2].y);
    vec3 pw = vec3(u_projection[0].w, u_projection[1].w, u_projection[2].w);
    vec2 size = vec2(textureSize(u_sceneTexture, 0));
    vec2 offset = ((clip.xy / clip.w * 0.5 + 0.5) - v_texCoord) * size;
    return vec3(offset, sunR * sqrt(skyPixelAreaScale(px, py, pw, clip.w, size)));
}

vec3 skyStar(vec3 dir) {
    vec3 p = dir * 180.0;
    vec3 id = floor(p);
    float h = hash13(id);
    if (h <= 0.965) return vec3(0.0);
    vec3 c = vec3(hash13(id + 7.1), hash13(id + 13.3), hash13(id + 3.7)) * 0.6 + 0.2;
    float spot = smoothstep(-0.22, -0.02, -length(fract(p) - c));
    float bright = (0.4 + hash13(id + 1.7) * 1.6) * (h > 0.995 ? 3.0 : 1.0);
    vec3 tint = mix(lin(vec3(1.0, 0.85, 0.7)), lin(vec3(0.7, 0.8, 1.0)), hash13(id + 5.3));
    return tint * (spot * bright);
}

float skyDiscCoverage(vec3 delta, vec2 chordSquared) {
    return 1.0 - smoothstep(chordSquared.x, chordSquared.y, dot(delta, delta));
}

// Integrate a small disc and the pixels where the horizon cuts a resolved disc.
// Restrict quadrature to the projected bounds and clip each tap at the horizon.
void integrateSkyDiscPixel(vec3 worldDirection, vec3 localDirection, mat3 skyFrame, vec2 chord, float horizon,
                       inout float disc, inout vec3 lightRay) {
    if (u_camera.w <= 0.5 || localDirection.y + chord.y <= horizon) return;
    vec4 clip = u_projection * vec4(worldDirection, 0.0);
    if (clip.w <= 0.0) return;
    vec2 size = vec2(textureSize(u_sceneTexture, 0));
    // The Jacobian of perspective projection converts solid angle to pixel area.
    vec3 px = vec3(u_projection[0].x, u_projection[1].x, u_projection[2].x);
    vec3 py = vec3(u_projection[0].y, u_projection[1].y, u_projection[2].y);
    vec3 pw = vec3(u_projection[0].w, u_projection[1].w, u_projection[2].w);
    float areaScale = skyPixelAreaScale(px, py, pw, clip.w, size);
    // Equivalent pixel width of the smooth spherical cap.
    float width = sqrt(3.14159265 * 0.5 * dot(chord, chord) * areaScale);
    vec2 ndc = clip.xy / clip.w;
    vec2 offset = ((ndc * 0.5 + 0.5) - v_texCoord) * size;
    // Off-axis discs can stretch as the perspective divisor varies over the cap.
    float divisor = max(clip.w - length(pw) * chord.y, 1e-6);
    vec2 radius = vec2(length(px - ndc.x * pw), length(py - ndc.y * pw)) * (chord.y / divisor) * size * 0.5;
    vec2 lo = max(vec2(-0.5), offset - radius);
    vec2 span = min(vec2(0.5), offset + radius) - lo;
    if (any(lessThanEqual(span, vec2(0.0)))) return;

    vec2 chordSquared = chord * chord;
    vec3 centre = perspectiveRayPerViewDepth(v_texCoord);
    // At fixed view depth the perspective ray is affine across a pixel.
    vec3 pixelX = skyFrame * (perspectiveRayPerViewDepth(v_texCoord + vec2(1.0 / size.x, 0.0)) - centre);
    vec3 pixelY = skyFrame * (perspectiveRayPerViewDepth(v_texCoord + vec2(0.0, 1.0 / size.y)) - centre);
    vec3 localCentre = skyFrame * centre;
    // A normalized ray moves by at most twice the unnormalized offset divided
    // by the centre length. Use that bound to reject pixels away from the cut.
    bool mayCrossHorizon = abs(lightRay.y - horizon) * length(localCentre) <= length(abs(pixelX) + abs(pixelY));
    if (width >= 4.0 && !mayCrossHorizon) return;
    float sum = 0.0;
    vec3 mean = vec3(0.0);
    for (int x = 0; x < 8; ++x) {
        vec3 column = localCentre + pixelX * (lo.x + (float(x) + 0.5) * (span.x / 8.0));
        float low = lo.y;
        float high = lo.y + span.y;
        if (mayCrossHorizon) {
            vec3 a = column + pixelY * low;
            vec3 b = column + pixelY * high;
            float bottom = a.y - horizon * length(a);
            float top = b.y - horizon * length(b);
            if (bottom <= 0.0 && top <= 0.0) continue;
            // Work out where the horizon crosses this column before sampling
            // the visible interval. Whole taps would make this edge move in steps.
            if (bottom <= 0.0) low = mix(low, high, bottom / (bottom - top));
            else if (top <= 0.0) high = mix(low, high, bottom / (bottom - top));
        }
        float height = high - low;
        for (int y = 0; y < 8; ++y) {
            vec3 ray = normalize(column + pixelY * (low + (float(y) + 0.5) * (height / 8.0)));
            if (ray.y <= horizon) continue;
            float coverage = skyDiscCoverage(ray - localDirection, chordSquared) * height;
            sum += coverage;
            mean += ray * coverage;
        }
    }
    float centreCoverage = lightRay.y > horizon ? disc : 0.0;
    float resolved = mayCrossHorizon ? 0.0 : smoothstep(2.5, 4.0, width);
    float integratedCoverage = sum * (span.x / 64.0);
    disc = mix(integratedCoverage, centreCoverage, resolved);
    // The centre ray can be blocked. Sample the air along the visible part
    // of the disc, blending back to the centre as the disc becomes resolved.
    if (sum > 0.0) {
        lightRay = normalize(normalize(mean) * (integratedCoverage * (1.0 - resolved)) + lightRay * (centreCoverage * resolved));
    }
}

void main() {
    float airScale = max(u_airScale, 1e-4);
    R_E = (u_skyGroundKm > 0.0 ? u_skyGroundKm : ${SKY_GROUND_RADIUS_KM.toFixed(1)}) / airScale;
    SKY_ALT = u_altitude / airScale;
    R_A = R_E + ${(SKY_ATMOSPHERE_RADIUS_KM - SKY_GROUND_RADIUS_KM).toFixed(1)};
    if (u_cloudShadowPass > 0.5) {
        // The atlas pass has no scene colour or depth. Reconstruct only the point on the sun's ray through this texel.
        vec2 inTile = (v_texCoord - u_cloudShadowRect.xy) / u_cloudShadowRect.z;
        if (any(lessThan(inTile, vec2(0.0))) || any(greaterThan(inTile, vec2(1.0)))) discard;
        vec4 at = mat4(u_cloudShadowInv0, u_cloudShadowInv1, u_cloudShadowInv2, u_cloudShadowInv3) * vec4(inTile * 2.0 - 1.0, 0.5, 1.0);
        // Project through the same submitted light that owns and reads this atlas tile.
        vec4 lightDir, lightColor;
        ivec2 tiles;
        findSun(lightDir, lightColor, tiles);
        if (lightDir.w <= 0.5) { fragColor = vec4(1.0, 1.0, 0.0, 1.0); return; }
        vec3 sun = lightDir.xyz;
        vec3 point = at.xyz / at.w;
        bool spherical = u_planetRadius > 0.0;
        vec3 eye = skyEye();
        mat3 frame = mat3(1.0);
        if (spherical) {
            // The atlas coordinates locate a light ray. The camera defines the same tangent plane used by the visible sky.
            frame = planetSkyFrame(eye);
            sun = frame * sun;
        }
        vec3 cloudPoint = cloudFieldPosition(point, eye, point - eye, frame, spherical);
        float overcast = clamp(u_overcast, 0.0, 1.0);
        // The atlas and staging target share the same dither for a world texel.
        vec2 grid = u_cloudShadowGrid.xy + floor(inTile * u_cloudShadowGrid.z);
        float jitter = ign(u_cloudShadowGrid.z > 0.0 ? mod(grid, u_cloudShadowGrid.w) : gl_FragCoord.xy);
        fragColor = cloudShadowOnRay(cloudPoint, sun, max(u_clouds, overcast * ${OVERCAST_CLOUD_COVERAGE}),
                                     overcast, vec3(u_cloudDriftX, 0.0, u_cloudDriftZ), jitter);
        return;
    }

    vec4 src = texture(u_sceneTexture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    float depth = texelFetch(u_sceneDepth, clamp(ivec2(v_texCoord * vec2(size)), ivec2(0), size - ivec2(1)), 0).r;
    // The scene was cleared to nothing when the background is not kept (the engine's rule, same threshold): what is left of a pixel's
    // alpha is how much the sky shows through it, and that includes a pixel whose depth says surface because one sample of it is.
    bool covered = u_panorama <= 0.001;
    bool geometry = skySurface(ivec2(v_texCoord * vec2(size)), size, src.a, depth, covered);
    // A surface is as the scene drew it: its cloud shadow is on the sun's light, which the sun's map dimmed where it was shaded.
    if (geometry && u_cloudShadowPass < 0.5) { fragColor = src; return; }

    vec3 entry = viewRayOrigin(v_texCoord);
    vec3 dir = esViewRayDirection(v_texCoord);

    vec3 worldSun = compositeSun();
    vec3 eye = skyEye();
    bool spherical = u_planetRadius > 0.0;
    mat3 frame = mat3(1.0);
    if (spherical) frame = planetSkyFrame(eye);
    dir = frame * dir;
    vec3 sun = frame * worldSun;
    vec3 cloudOrigin = cloudViewOrigin(entry, eye, frame, spherical);
    float se = sun.y;

    float overcast = clamp(u_overcast, 0.0, 1.0);
    float celestialVisibility = 1.0 - overcast;
    float haze = u_haze * (1.0 + overcast * 2.0);
    float diffuseHaze = overcast * (1.0 - smoothstep(u_cloudBase,
        u_cloudBase + max(u_cloudThickness, 1e-5), cloudOrigin.y));

    // Keep the tangent backdrop at terrestrial heights, fading to the near-side
    // atmospheric path as the eye rises through the thin upper atmosphere.
    float radius = R_E + SKY_ALT;
    float horizon = -sqrt(SKY_ALT * (R_E + radius)) / radius;
    bool belowHorizon = dir.y < horizon;
    float orbit = orbitalScatterWeight(radius);
    // ANGLE inlines the entire nested scattering integral at each call site.
    // Only a below-horizon ray in the transition to orbit needs both paths.
    bool tangent = belowHorizon && orbit < 1.0;
    vec3 path = dir;
    float shade = 1.0;
    if (tangent) {
        float horizontal = length(dir.xz);
        vec2 heading = horizontal > 1e-6 ? dir.xz / horizontal : vec2(0.0, 1.0);
        path = vec3(heading.x, 0.0, heading.y) * sqrt(1.0 - horizon * horizon);
        path.y = horizon;
        shade = 1.0 - 0.75 * smoothstep(0.0, 0.3, horizon - dir.y);
    }
    vec3 col = vec3(0.0);
    int paths = tangent && orbit > 0.0 ? 2 : 1;
    for (int i = 0; i < 2; ++i) {
        if (i >= paths) break;
        vec3 light = scatter(path, sun, SKY_ALT, haze, diffuseHaze, belowHorizon && (!tangent || i == 1));
        if (i == 0) col = light * shade;
        else col = mix(col, light, orbit);
        path = dir;
    }
    col *= 0.55 * u_intensity;
    // What the air keeps of the night: a faint glow so the dome is not black where there is no moon.
    float night = 1.0 - smoothstep(-0.10, 0.12, se);
    col += mix(lin(vec3(0.003, 0.006, 0.02)), lin(vec3(0.016, 0.024, 0.06)), pow(1.0 - max(dir.y, 0.0), 3.0)) * night;
    vec3 dome = col;

    // The sun: a disc as bright as the light that reaches us, so it is white overhead and red at the horizon.
    float cosd = dot(dir, sun);
    float sunR = radians(${SKY_SUN_RADIUS_DEGREES} * u_sunSize);
    // The chord keeps the difference between nearly aligned directions instead of comparing cosines near one.
    vec3 sunDelta = dir - sun;
    vec2 sunChord = 2.0 * sin(sunR * vec2(0.425, 0.575));
    float disc = skyDiscCoverage(sunDelta, sunChord * sunChord);
    if (u_sunBrightness > 0.0 && celestialVisibility > 0.0) {
        vec3 lightRay = dir;
        integrateSkyDiscPixel(worldSun, sun, frame, sunChord, horizon, disc, lightRay);
        if (disc > 0.0) {
            vec3 discTrans = directSunTransmission(SKY_ALT, lightRay, haze);
            col += discTrans * (disc * u_sunBrightness * celestialVisibility);
        }
    }
    // The sun's glow (its aureole): the light the air scatters a little off the way it came, bright at the rim of the disc and wide
    // and faint further out, measured in the disc's own radii so a larger sun has a larger glow. Most of how bright a sun looks is
    // this; the disc alone is a point. Reddened by the same air as the disc.
    if (u_sunGlow > 0.0 && u_sunBrightness > 0.0 && celestialVisibility > 0.0) {
        // Fade the direct halo with the disc's soft edge at the geometric horizon.
        // The atmosphere's scattering above a hidden sun was already integrated.
        float sunClearance = asin(clamp(sun.y, -1.0, 1.0)) - asin(horizon);
        float discEdge = 2.0 * asin(sunChord.y * 0.5);
        float visibleSun = smoothstep(-discEdge, discEdge, sunClearance);
        // The glow is the air's: a ray that never comes down into the air (from space, past the limb) has none.
        float eyeRadius = R_E + SKY_ALT;
        float nearest = dir.y < 0.0 ? eyeRadius * sqrt(max(1.0 - dir.y * dir.y, 0.0)) : eyeRadius;
        visibleSun *= 1.0 - smoothstep(R_A - 2.0 * H_R, R_A, nearest);
        if (visibleSun > 0.0) {
            float radii = 2.0 * asin(min(length(sunDelta) * 0.5, 1.0)) / max(sunR, 1e-5);
            vec3 glowPixel = sunGlowProjection(worldSun, sunR);
            float aureole = sunGlowAureole(radii, glowPixel.xy, glowPixel.z);
            col += directSunTransmission(SKY_ALT, dir, haze) * u_hazeColor.rgb *
                (aureole * (1.0 - disc) * u_sunGlow * u_sunBrightness * celestialVisibility * visibleSun);
        }
    }

    // The moon stands opposite the sun and a little above where it would be, so it is up when the sun is well down.
    // At altitude the horizon is below level; the star fade starts at that same tangent.
    float horizonClearance = dir.y - horizon;
    bool showStars = night > 0.02 && horizonClearance > 0.0 && u_stars > 0.0 && celestialVisibility > 0.0;
    float moonStarMask = 0.0;
    float moonBrightness = u_moon * celestialVisibility;
    // The moon and its halo fade from the same geometric horizon as the stars.
    if (night > 0.0 && moonBrightness > 0.0 && horizonClearance > 0.0) {
        float sAz = atan(sun.x, sun.z);
        float sEl = asin(clamp(sun.y, -1.0, 1.0));
        float mEl = -sEl * 0.85 + radians(12.0);
        float mAz = sAz + 3.14159265;
        vec3 moon = vec3(cos(mEl) * sin(mAz), sin(mEl), cos(mEl) * cos(mAz));
        float md = dot(dir, moon);
        const float moonR = radians(0.26 * 2.5);
        const vec2 moonChord = 2.0 * sin(moonR * vec2(0.45, 0.55));
        float moonDisc = skyDiscCoverage(dir - moon, moonChord * moonChord);
        vec3 moonRay = dir;
        integrateSkyDiscPixel(transpose(frame) * moon, moon, frame, moonChord, horizon, moonDisc, moonRay);
        float moonGlow = pow(max(md, 0.0), 2500.0) * 0.5 + pow(max(md, 0.0), 60.0) * 0.015;
        float moonVisibility = smoothstep(0.0, 0.04, horizonClearance);
        col += lin(vec3(0.80, 0.88, 1.0)) * ((moonDisc * 3.0 + moonGlow) * moonBrightness * night * moonVisibility);
        // Keep the star fade continuous when a volume blends the moon to zero brightness.
        moonStarMask = 0.9 * min(moonBrightness, 1.0) * smoothstep(0.97, 0.999, md) * moonVisibility;
    }

    // Stars: a point in some of the cells of a lattice over the sphere, brighter and more coloured at random.
    if (showStars) {
        // A star is smaller than a pixel on a phone. Integrate its light before
        // display encoding, including cells across the pixel's boundaries.
        vec3 starlight = vec3(0.0);
        if (u_camera.w > 0.5) {
            vec3 centre = perspectiveRayPerViewDepth(v_texCoord);
            vec2 stepUV = 1.0 / vec2(textureSize(u_sceneTexture, 0));
            vec3 dx = frame * (perspectiveRayPerViewDepth(v_texCoord + vec2(stepUV.x, 0.0)) - centre);
            vec3 dy = frame * (perspectiveRayPerViewDepth(v_texCoord + vec2(0.0, stepUV.y)) - centre);
            vec3 localCentre = frame * centre;
            for (int y = -1; y <= 1; ++y) {
                for (int x = -1; x <= 1; ++x) {
                    starlight += skyStar(normalize(localCentre + (dx * float(x) + dy * float(y)) / 3.0));
                }
            }
            starlight *= 1.0 / 9.0;
        } else {
            starlight = skyStar(dir);
        }
        float seen = night * night * smoothstep(-0.05, 0.15, -se) * smoothstep(0.0, 0.15, horizonClearance) * (1.0 - moonStarMask);
        col += starlight * (2.5 * u_stars * seen * celestialVisibility);
    }

    // Clouds: read from the half-size pass, worked out here only where it has nothing for this pixel (a gap in a skyline).
    // The clouds are a flat deck in the air: an eye that has left the air (a small planet's, seen from over it) is past them.
    if (orbit < 1.0 && cloudsOnRay(dir, cloudOrigin.y, overcast)) {
        vec2 D;
        float T;
        if (!upsampledClouds(D, T)) cloudLayer(cloudOrigin, dir, sun, overcast, vec3(u_cloudDriftX, 0.0, u_cloudDriftZ), D, T);
        D *= 1.0 - orbit;
        T = mix(T, 1.0, orbit);
        // Light the filtered integral with the current atmosphere and this pixel's view direction.
        const float G = 0.86;
        float phase = 0.42 + 0.018 * u_cloudSilver * (1.0 - G * G) / pow(1.0 + G * G - 2.0 * G * cosd, 1.5);
        vec3 ambient = dome * 0.7 + lin(vec3(0.55, 0.65, 0.9)) * (0.015 * night);
        vec3 sunTrans = directSunTransmission(SKY_ALT, sun, haze);
        vec3 direct = vec3(0.0);
        if (se >= ${CLOUD_SUN_TWILIGHT_END}) {
            direct = sunTrans * (D.x + D.y);
        } else {
            if (D.x > 0.0) direct += cloudSunTransmission(sun, haze, cloudOrigin.y, u_cloudBase, u_cloudThickness, sunTrans) * D.x;
            if (D.y > 0.0) direct += cloudSunTransmission(sun, haze, cloudOrigin.y, u_cloud2Base, u_cloud2Thickness, sunTrans) * D.y;
        }
        direct *= 2.4 * u_cloudBrightness * phase;
        col = col * T + ambient * (1.0 - T) + direct;
    }

    // An overcast sky is also a little greyer than the cloud-free one under it.
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, vec3(luma), overcast * 0.5);

#ifdef ES_LINEAR
#else
    // A gamma frame holds codes, and the sky so far is light: written as it is, a noon sky of 117, 130, 150 came out 45, 57, 79.
    col = linearToSrgb(col);
#endif

    if (covered) {
        // Under the geometry by its coverage; a mark in the alpha (a scattering surface's 0.996) is kept, a partial edge becomes whole.
        fragColor = vec4(esFitHDRComposite(src.rgb, src.rgb + (1.0 - src.a) * col), src.a > 0.99 ? src.a : 1.0);
        return;
    }
    float keep = clamp(u_panorama, 0.0, 1.0);
    fragColor = vec4(esFitHDRComposite(src.rgb * keep, mix(col, src.rgb, keep)), src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * The sky's clouds and their shadow on the ground, at half size: pass 1 of 2. Each texel stands for the pixels under it and
     * keeps the cloud layer's scattering and transmittance or a surface marker. The composite applies the sky's current lighting.
     */
    createSkyClouds(): ShaderHandle {
        return Material.compileShader(skyCloudsSource());
    },
    /**
     * The clouds drawn into a panorama instead of marched for every pixel (Sky Atmosphere's Baked Clouds, cloudBake.ts): the same layer,
     * through the same functions, for the direction a texel of the dome stands for. A strip of it a frame; the cloud pass reads it back.
     */
    createSkyCloudsBake(): ShaderHandle {
        return Material.compileShader(skyCloudsBakeSource());
    },
    /**
     * Height fog composite (pass 2): upsamples the half-size sunlit haze by ray similarity and draws the analytic
     * haze at full size.
     */
    /**
     * The height fog's full-size pass. @p edgeRays: an edge pixel no half-size ray matches walks the sun itself; without, it takes the
     * nearest-depth ray and the march leaves the program (on a Mali-G51 it spilled for every pixel: 1.1 s vs 0.2 s; fogEdgeRays).
     * @p skyEdges: a silhouette pixel fogs geometry and sky each; without, only the larger part, fogLayer once (64 registers and a spill
     * vs 52; fogSkyEdges).
     */
    createHeightFog(flatOnly = false, edgeRays = true, skyEdges = true): ShaderHandle {
        const planetScattering = flatOnly ? '' : `if (spherical) {
        if (glowWeight > 0.0 || useVolume) planetShadow = planetFogShadow(entry, dir, sun, len);
        scattering = planetFogScattering(planetFogRay(entry, dir), planetShadow, volumeEnd, len);
    } else`;
        const source = `#pragma shader "PP Height Fog${flatOnly ? ' Flat' : ''}${edgeRays ? '' : ' Edgeless'}${skyEdges ? '' : ' One Layer'}"
#pragma version 300 es
#pragma feature ES_LOG_SCENE_DEPTH
#pragma domain PostProcess
${SKY_FOG_LAYERS_PARAMS}
#pragma param u_hasSceneDepth float default(1)
#pragma param u_fogColor color default(0.62,0.7,0.8,1)
#pragma param u_sunColor color default(1,0.82,0.55,1)
#pragma param u_density float default(0.0015) range(0,0.05)
#pragma param u_heightFalloff float default(0.003) range(0,0.1)
#pragma param u_baseHeight float default(0) range(-10000,200000)
#pragma param u_fogBaseHeightLow float default(0) ui(hidden)
${FOG_PLANET_PRECISION_PARAMS}
#pragma param u_planetRadius float default(0) range(0,100000000)
#pragma param u_planetX float default(0) range(-100000000,100000000)
#pragma param u_planetY float default(0) range(-100000000,100000000)
#pragma param u_planetZ float default(0) range(-100000000,100000000)
#pragma param u_startDistance float default(0) range(0,3000)
${FOG_SKY_DISTANCE_PARAM}
#pragma param u_maxOpacity float default(1) range(0,1)
#pragma param u_sunAzimuth float default(40) range(0,360)
#pragma param u_sunElevation float default(25) range(-90,90)
#pragma param u_inscatter float default(0.6) range(0,2)
#pragma param u_sunExponent float default(8) range(1,64)
#pragma param u_skyFog float default(0.8) range(0,1)
#pragma param u_skyLit float default(0) range(0,1)
#pragma param u_followSun float default(1) range(0,1)
#pragma param u_requireSceneSun float default(0) ui(hidden)
#pragma param u_sceneFog float default(0) ui(hidden)
${SKY_SUN_HORIZON_PARAMS}
#pragma param u_fogSunOvercast float default(0) ui(hidden)
#pragma param u_volumetric float default(0) range(0,1)
#pragma param u_volumeRange float default(3000) range(100,1000000)
#pragma param u_cloudShade float default(0) range(0,1)
${FOG_SKY_FRAME_PARAMS}
#pragma param u_skyCover float default(0) range(0,1)
#pragma param u_skyBase float default(1.5) range(0.2,10)
#pragma param u_skyThickness float default(2.5) range(0.2,8)
#pragma param u_skyAltitude float default(0.1) range(0,20)
#pragma param u_skyUnits float default(1000) range(1,100000)
#pragma param u_skySigma float default(${CLOUD_EXTINCTION.clear}) range(0,10)
#pragma param u_skyUpperSigma float default(${CLOUD_EXTINCTION.clear}) range(0,10)
#pragma param u_skyDriftX float default(0) range(-100000000,100000000)
#pragma param u_skyDriftZ float default(0) range(-100000000,100000000)
#pragma param u_skyEvolve float default(0) range(0,100000000)
#pragma param u_skyScale float default(1) range(0.1,8)
#pragma param u_skySoftness float default(0.22) range(0.02,1)
${FOG_UPPER_CLOUD_PARAMS}
#pragma param u_cloudMask texture default(black)
#pragma param u_cloudMaskTile float default(0) range(0,100)
#pragma param u_cloudMask2 texture default(black)
#pragma param u_cloudMask2Tile float default(0) range(0,100)
${FOG_LEVEL_PARAMS}
#pragma lights

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}

/// Where a view ray starts: the near plane of a perspective eye. An orthographic eye's depth range runs from far BEHIND the camera to far ahead of it
/// (the projection is built with near = -far, so 2D content behind the camera plane still draws), so depth 0 is that far-behind plane, and a ray measured
/// from it carries a camera-length of air that is not in front of the camera. Mid-depth is the plane the camera stands in.
${RAY_START_GLSL}
${VIEW_RAY_DIRECTION_GLSL}

${IGN_GLSL}
/// How much of a ray's light a particle scatters toward the viewer: forward, the way fog glows around the sun.
${PHASE_HG_GLSL}


${HASH13_GLSL}
${VALUE_NOISE3_GLSL}
/// Where a coverage texture is given, the shape of the clouds on the ground is its, and the noise erodes it. The layers are tiled in kilometres
/// of the cloud plane, the second a softer, higher one folded in.
${CLOUD_FIELD_GLSL}

/// The sky's cloud density, the same one the dome draws (see skyAtmosphere), at a point in kilometres.
${FOG_CLOUD_DENSITY_GLSL}
${UPPER_CLOUD_LIGHT_GLSL}
/// The fraction of sunlight transmitted by the cloud layers along the light ray.
${CLOUD_LIGHT_GLSL}

/// Fog height is world Y, or distance above the planet's surface. The optical depth integral is written to handle
/// level rays without division and long downward rays without overflow.
${OPTICAL_DEPTH_GLSL}
${flatOnly ? '' : PLANET_HEIGHT_FOG_GLSL}

/// The sun's light through the haze, where the shadow map says it gets through: the air between the camera and the surface is walked in steps,
/// and each one that stands in light adds what it scatters toward the eye. What the sky's clouds let through of the sun is in it too.

${planetSkyFrameSource('u_skyPlanet')}
${volumeScatterGlsl(flatOnly)}

${FOG_DEPTH_TEXEL_GLSL}
${SKY_FOG_LAYERS_GLSL}
${SKY_SUN_HORIZON_GLSL}

${edgeRays ? `/// Keep taps on the same side of a silhouette unless both rays marched the entire fog volume.
bool upsampledVolume(float len, float depth, vec3 span, bool sky, out vec2 visibility) {
    ivec2 dsize = textureSize(u_sceneDepth, 0);
    ivec2 hsize = textureSize(u_texture, 0);
    bool fullLength = len >= u_volumeRange;
    float depthReach = 0.0;
    vec2 hf = v_texCoord * vec2(hsize) - 0.5;
    ivec2 base = ivec2(floor(hf));
    vec2 fr = hf - vec2(base);
    vec2 sum = vec2(0.0);
    float wsum = 0.0;
    for (int j = 0; j < 4; ++j) {
        ivec2 o = ivec2(j & 1, j >> 1);
        ivec2 t = clamp(base + o, ivec2(0), hsize - ivec2(1));
        vec4 tap = texelFetch(u_texture, t, 0);
        if (tap.a == 0.0) continue;
        float w = (o.x == 1 ? fr.x : 1.0 - fr.x) * (o.y == 1 ? fr.y : 1.0 - fr.y);
        // The shadow visibility of a full-length ray is independent of what lies beyond the volume.
        if (!fullLength || tap.b >= 0.0) {
            if (sky != (tap.a < 0.0)) continue;
            if (!sky) {
                vec2 uv = uvOfTexel(t, hsize);
                float dj = texelFetch(u_sceneDepth, fogDepthTexel(uv, dsize), 0).r;
                if (dj <= rayStartDepth()) continue;
                float lj = length(fogRaySpan(uv, dj));
                // Rays that end before the fog starts hold no light for the surface behind them.
                if (lj <= u_startDistance) continue;
                if (depthReach == 0.0) depthReach = fogDepthReach(v_texCoord, 1.0 / vec2(hsize), depth, span);
                w *= 1.0 - smoothstep(0.0, depthReach, abs(lj - len));
            }
        }
        sum += tap.rg * w;
        wsum += w;
    }
    if (wsum > 0.0) {
        visibility = sum / wsum;
        return true;
    }
    visibility = vec2(1.0);
    return false;
}` : `/// The same without the march (createHeightFog's edgeRays off), and built to fit a small GPU's registers (a Mali-G51: 60 bytes of spill
/// before, 12 after): a tap's ray length comes from the axial depth the volume pass kept in its alpha rather than from the scene's depth
/// buffer read and unprojected again; the depth tolerance is the pixel's footprint from the projection (the log depth's own step is a
/// millionth of the distance); and an edge no tap matches keeps one fallback, the tap of nearest depth or against the sky of largest weight.
bool upsampledVolume(float len, float depth, vec3 span, bool sky, out vec2 visibility) {
    ivec2 hsize = textureSize(u_texture, 0);
    bool fullLength = len >= u_volumeRange;
    vec2 texel = 1.0 / vec2(hsize);
    float depthReach = max(2.0 * (u_camera.w > 0.5 ? len * length(texel * 2.0 / vec2(u_projection[0][0], u_projection[1][1]))
                                                    : length(fogOrthoOffset(2.0 * texel))), 1e-5);
    // The volume pass's alpha: sqrt of the axial depth on a perspective camera, of the ray length on an orthographic one.
    float toLength = len / max(u_camera.w > 0.5 && !sky ? sceneViewDepth(v_texCoord, depth) : len, 1e-6);
    vec2 hf = v_texCoord * vec2(hsize) - 0.5;
    ivec2 base = ivec2(floor(hf));
    vec2 fr = hf - vec2(base);
    vec2 sum = vec2(0.0);
    float wsum = 0.0;
    vec2 fallback = vec2(1.0);
    float fallbackScore = 3.0e38;
    for (int j = 0; j < 4; ++j) {
        ivec2 o = ivec2(j & 1, j >> 1);
        ivec2 t = clamp(base + o, ivec2(0), hsize - ivec2(1));
        vec4 tap = texelFetch(u_texture, t, 0);
        if (tap.a == 0.0) continue;
        float w = (o.x == 1 ? fr.x : 1.0 - fr.x) * (o.y == 1 ? fr.y : 1.0 - fr.y);
        float score = 1.0e30 + (1.0 - w);
        if (!fullLength || tap.b >= 0.0) {
            if (sky != (tap.a < 0.0)) {
                if (score < fallbackScore) { fallbackScore = score; fallback = tap.rg; }
                continue;
            }
            if (!sky) {
                float lj = tap.a * tap.a * toLength;
                if (lj <= u_startDistance) continue;
                score = abs(lj - len);
                w *= 1.0 - smoothstep(0.0, depthReach, score);
            }
        }
        if (score < fallbackScore) { fallbackScore = score; fallback = tap.rg; }
        sum += tap.rg * w;
        wsum += w;
    }
    visibility = wsum > 0.0 ? sum / wsum : fallback;
    return true;
}`}

vec3 fogLayer(vec3 src, float coverage, float depth, bool sky) {
    if (depth <= rayStartDepth() || (sky && u_skyFog == 0.0)) return src;

    // Start at the perspective eye or at this pixel's origin on the orthographic camera plane.
    vec3 entry = viewRayOrigin(v_texCoord);
    vec3 span = sky ? vec3(0.0) : fogRaySpan(v_texCoord, depth);
    // Use the same direction for sky and surfaces. Re-normalizing a different
    // length at each depth can move a ray across the horizon of a large planet.
    vec3 dir = esViewRayDirection(v_texCoord);
    float len = sky ? u_skyFogDistance : length(span);
    if (len <= u_startDistance) return src;

    float fogWeight = u_maxOpacity * (sky ? u_skyFog : 1.0);

    // The sun is the scene's own directional light unless the effect is told to ignore it: where it stands and
    // what colour it is come from the light block, so a sun that moves takes its haze with it.
    vec4 lightDir, lightColor;
    ivec2 tiles;
    findSun(lightDir, lightColor, tiles);
    bool follow = u_followSun > 0.5 && lightDir.w > 0.5;
    float az = radians(u_sunAzimuth);
    float el = radians(u_sunElevation);
    vec3 sun = follow ? lightDir.xyz : vec3(cos(el) * sin(az), sin(el), cos(el) * cos(az));
    float glow = pow(max(dot(dir, sun), 0.0), u_sunExponent);
    vec3 fog = u_fogColor.rgb;
    vec3 sunTint = u_sunColor.rgb;
#ifdef ES_LINEAR
    fog = srgbToLinear(fog);
    sunTint = srgbToLinear(sunTint);
#endif
    // Lit by the sky, the colour is what the fog does to the light the sky sends it (its mean, the irradiance's first term), so the
    // haze darkens with the sky at dusk and at night. Unlit it is the light the fog itself gives: as bright at midnight as at noon, a
    // glowing veil over a dark land with every shape in it flattened to the same pale cut-out.
    if (u_skyLit > 0.0) {
        // The hemisphere term stores ground minus sky. Its directional mean
        // adds half that difference, leaving flat ambient lights unchanged.
        vec3 ambientMean = u_ambient.rgb + 0.5 * u_ambientGround.rgb;
        vec3 irradiance = ambientMean + 0.282095 * u_envIrradiance[0].rgb * u_envTint.rgb;
        fog = mix(fog, fog * max(irradiance, vec3(0.0)), u_skyLit);
    }
    // The light's colour is already in the pipeline's space. Keep its magnitude as well as its hue.
    float strength = clamp(lightColor.a, 0.0, 8.0) * 0.5;
    vec3 sunlight = lightColor.rgb * strength;
    float peak = max(max(sunlight.r, sunlight.g), sunlight.b);
    if (follow) sunTint = sunlight / max(peak, 1e-6);
    // Flat fog uses the resolved sky horizon. Planet fog measures the shadow along the ray.
    ${flatOnly ? '' : 'bool spherical = u_planetRadius > 0.0;'}
    float horizonWeight = skySunHorizonWeight(lightDir);
    float sunVisible = ${flatOnly ? '' : 'spherical ? 1.0 : '}skySunVisibility(sun, horizonWeight, 1.0);
    // Overcast hides the analytic solar glow only in the procedural share.
    // Marched light uses its own cloud transmission along the ray.
    float glowVisible = mix(sunVisible, 1.0 - horizonWeight, u_fogSunOvercast);
    float authoredStrength = (u_followSun > 0.5 && u_requireSceneSun > 0.5) ? 0.0 : 1.0;
    float glowWeight = clamp(glow * u_inscatter * (follow ? peak : authoredStrength), 0.0, 1.0) * glowVisible;
    bool useVolume = u_volumetric > 0.0 && follow && u_volumeRange > u_startDistance
        && u_inscatter != 0.0 && sunVisible > 0.0;
    vec2 planetShadow = vec2(0.0);
    float volumeEnd = useVolume ? min(len, u_volumeRange) : u_startDistance;
    vec3 scattering;
    ${planetScattering} {
        float height = flatFogStartHeight(v_texCoord, dir.y);
        float tau = flatFogOpticalDepth(height, dir.y, len - u_startDistance);
        float volumeTau = volumeEnd == len ? tau : flatFogOpticalDepth(height, dir.y, volumeEnd - u_startDistance);
        float opacity = fogOpacity(tau, exp(-tau));
        scattering = vec3(opacity, opacity, fogOpacity(volumeTau, exp(-volumeTau)));
    }
    float litVolumeOpacity = scattering.z;
    // Marched light replaces the glow only in the sunlit air covered by the volume.
    float glowOpacity = scattering.y - u_volumetric * litVolumeOpacity;
    glowWeight *= scattering.x > 0.0 ? clamp(glowOpacity / scattering.x, 0.0, 1.0) : 0.0;
    vec3 colour = mix(fog, sunTint, glowWeight);
    vec3 result = mix(src, colour * coverage, clamp(scattering.x * fogWeight, 0.0, 1.0));

    // Thin geometry can have no compatible ray in the reduced-resolution pass.
    if (useVolume && litVolumeOpacity > 0.0) {
        mat3 cloudFrame = fogCloudFrame();
        vec3 cloudSun = cloudFrame * sun;
        float cloudFade = fogCloudFade(cloudSun.y);
        bool cloudShadowed = cloudFade > 0.0;
        float shadowStrength = sunMeshShadowStrength(tiles);
        vec2 visibility = vec2(1.0);
${edgeRays ? `        // A pixel no half-size ray matches (a leaf edge or a thin ridge) marches its own ray
        // at a quarter of the steps. Vary the jitter so a temporal pass can average the noise.
        if ((shadowStrength > 0.0 || cloudShadowed) && !upsampledVolume(len, depth, span, sky, visibility)) {
            volumeStepShare = 0.25;
            volumeJitterShift = fract(float(int(u_time.w * 60.0) & 63) * 0.6180339887);
            float unusedStep;
            visibility = volumeVisibility(entry, dir, len, planetShadow, tiles, shadowStrength, cloudFrame, cloudSun, cloudShadowed, unusedStep);
            volumeStepShare = 1.0;
            volumeJitterShift = 0.0;
        }` : `        if (shadowStrength > 0.0 || cloudShadowed) upsampledVolume(len, depth, span, sky, visibility);`}
        float phase = phaseHG(dot(dir, sun));
        float lit = litVolumeOpacity * mix(visibility.r, visibility.g, u_cloudShade * cloudFade);
        result += sunlight * (lit * phase * u_inscatter * u_volumetric * fogWeight * coverage * sunVisible);
    }
    return result;
}

void main() {
    vec4 src = texture(u_sceneTexture, v_texCoord);
    float depth = readFogDepth(v_texCoord);
    vec4 geometry;
    float surfaceDepth;
    bool layered = skyFogLayers(v_texCoord, depth, geometry, surfaceDepth);
    if (!layered && skipSingleLayerFog(geometry)) { fragColor = geometry; return; }
${skyEdges ? FOG_TWO_LAYERS_GLSL : FOG_ONE_LAYER_GLSL}    fragColor = layered ? compositeSkyFog(surface, geometry.a, sky, src.a) : vec4(esFitHDRTarget(surface), src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /** RG holds sunlight visibility without and with full cloud shade, B marks shadow inputs, and alpha identifies the ray's endpoint. */
    createHeightFogVolume(flatOnly = false): ShaderHandle {
        const planetShadow = flatOnly ? 'vec2(0.0)' : `u_planetRadius > 0.0 && shadowInputs != 0
        ? planetFogShadow(entry, dir, lightDir.xyz, min(len, u_volumeRange)) : vec2(0.0)`;
        const source = `#pragma shader "PP Height Fog Volume${flatOnly ? ' Flat' : ''}"
#pragma version 300 es
#pragma feature ES_LOG_SCENE_DEPTH
#pragma domain PostProcess
#pragma param u_hasSceneDepth float default(1)
#pragma param u_fogColor color default(0.62,0.7,0.8,1)
#pragma param u_sunColor color default(1,0.82,0.55,1)
#pragma param u_density float default(0.0015) range(0,0.05)
#pragma param u_heightFalloff float default(0.003) range(0,0.1)
#pragma param u_baseHeight float default(0) range(-10000,200000)
#pragma param u_fogBaseHeightLow float default(0) ui(hidden)
${FOG_PLANET_PRECISION_PARAMS}
#pragma param u_planetRadius float default(0) range(0,100000000)
#pragma param u_planetX float default(0) range(-100000000,100000000)
#pragma param u_planetY float default(0) range(-100000000,100000000)
#pragma param u_planetZ float default(0) range(-100000000,100000000)
#pragma param u_startDistance float default(0) range(0,3000)
${FOG_SKY_DISTANCE_PARAM}
#pragma param u_maxOpacity float default(1) range(0,1)
#pragma param u_sunAzimuth float default(40) range(0,360)
#pragma param u_sunElevation float default(25) range(-90,90)
#pragma param u_inscatter float default(0.6) range(0,2)
#pragma param u_sunExponent float default(8) range(1,64)
#pragma param u_skyFog float default(0.8) range(0,1)
#pragma param u_followSun float default(1) range(0,1)
#pragma param u_volumetric float default(0) range(0,1)
#pragma param u_volumeRange float default(3000) range(100,1000000)
#pragma param u_cloudShade float default(0) range(0,1)
${FOG_SKY_FRAME_PARAMS}
#pragma param u_skyCover float default(0) range(0,1)
#pragma param u_skyBase float default(1.5) range(0.2,10)
#pragma param u_skyThickness float default(2.5) range(0.2,8)
#pragma param u_skyAltitude float default(0.1) range(0,20)
#pragma param u_skyUnits float default(1000) range(1,100000)
#pragma param u_skySigma float default(${CLOUD_EXTINCTION.clear}) range(0,10)
#pragma param u_skyUpperSigma float default(${CLOUD_EXTINCTION.clear}) range(0,10)
#pragma param u_skyDriftX float default(0) range(-100000000,100000000)
#pragma param u_skyDriftZ float default(0) range(-100000000,100000000)
#pragma param u_skyEvolve float default(0) range(0,100000000)
#pragma param u_skyScale float default(1) range(0.1,8)
#pragma param u_skySoftness float default(0.22) range(0.02,1)
${FOG_UPPER_CLOUD_PARAMS}
#pragma param u_cloudMask texture default(black)
#pragma param u_cloudMaskTile float default(0) range(0,100)
#pragma param u_cloudMask2 texture default(black)
#pragma param u_cloudMask2Tile float default(0) range(0,100)
#pragma param u_temporal float default(1) range(0,1)
#pragma param u_atmosphereHistoryReset float default(0) range(0,1)
// A small change in a grazing sun can move the shadows across the whole fog ray.
#pragma param u_sunHistoryCosine float default(${Math.cos(Math.PI / 180)}) ui(hidden)
// What the engine hands a pass that keeps its last frame (u_feedback): that frame, whether there is one, and the camera that saw it.
#pragma param u_feedback texture default(black)
#pragma param u_historyValid float default(0) range(0,1)
#pragma param u_prevViewProjection0 color default(1,0,0,0)
#pragma param u_prevViewProjection1 color default(0,1,0,0)
#pragma param u_prevViewProjection2 color default(0,0,1,0)
#pragma param u_prevViewProjection3 color default(0,0,0,1)
${FOG_LEVEL_PARAMS}
#pragma lights
#pragma highprecision

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

/// Where a view ray starts: the near plane of a perspective eye. An orthographic eye's depth range runs from far BEHIND the camera to far ahead of it
/// (the projection is built with near = -far, so 2D content behind the camera plane still draws), so depth 0 is that far-behind plane, and a ray measured
/// from it carries a camera-length of air that is not in front of the camera. Mid-depth is the plane the camera stands in.
${RAY_START_GLSL}
${VIEW_RAY_DIRECTION_GLSL}

${IGN_GLSL}
${HASH13_GLSL}
${VALUE_NOISE3_GLSL}
/// Where a coverage texture is given, the shape of the clouds on the ground is its, and the noise erodes it. The layers are tiled in kilometres
/// of the cloud plane, the second a softer, higher one folded in.
${CLOUD_FIELD_GLSL}

/// The sky's cloud density, the same one the dome draws (see skyAtmosphere), at a point in kilometres.
${FOG_CLOUD_DENSITY_GLSL}
${UPPER_CLOUD_LIGHT_GLSL}
/// How much of the sun reaches the air at @p world through the cloud layer, 1 being all of it: the sun's ray marched up through the slab.
${CLOUD_LIGHT_GLSL}

/// Fog height is world Y, or distance above the planet's surface. The optical depth integral is written to handle
/// level rays without division and long downward rays without overflow.
${OPTICAL_DEPTH_GLSL}

/// The sun's light through the haze, where the shadow map says it gets through: the air between the camera and the surface is walked in steps,
/// and each one that stands in light adds what it scatters toward the eye. What the sky's clouds let through of the sun is in it too.
${flatOnly ? '' : PLANET_HEIGHT_FOG_GLSL}

${planetSkyFrameSource('u_skyPlanet')}
${volumeScatterGlsl(flatOnly)}

${FOG_DEPTH_TEXEL_GLSL}

const int FOG_CLOUD_TRACE = 1;
const int FOG_SURFACE_SHADOW = 2;

// Filter history taps by depth and shadow inputs before blending their visibility.
bool fogHistory(vec2 uv, bool sky, float expected, float reach, int shadowInputs, float shadowStrength, out vec2 past) {
    ivec2 size = textureSize(u_feedback, 0);
    vec2 texel = uv * vec2(size) - 0.5;
    ivec2 base = ivec2(floor(texel));
    vec2 fr = fract(texel);
    past = vec2(0.0);
    float total = 0.0;
    for (int i = 0; i < 4; ++i) {
        ivec2 o = ivec2(i & 1, i >> 1);
        vec4 tap = texelFetch(u_feedback, clamp(base + o, ivec2(0), size - 1), 0);
        if (sky ? tap.a >= 0.0 : (tap.a <= 0.0 || abs(tap.a - expected) > reach)) continue;
        float previousShadow = abs(tap.b);
        int previousInputs = int(previousShadow);
        if ((previousInputs & FOG_SURFACE_SHADOW) != (shadowInputs & FOG_SURFACE_SHADOW)) continue;
        // The fractional part stores half the strength. Allow half a float16 step at the highest flag value.
        if (abs(fract(previousShadow) - shadowStrength * 0.5) > 1.0 / 1024.0) continue;
        // Before sunrise the ray has no cloud transmission to reuse once clouds can shadow it.
        if ((previousInputs & shadowInputs) != shadowInputs) continue;
        float weight = (o.x == 1 ? fr.x : 1.0 - fr.x) * (o.y == 1 ? fr.y : 1.0 - fr.y);
        past += tap.rg * weight;
        total += weight;
    }
    if (total <= 0.0) return false;
    past /= total;
    return true;
}

bool fogRayMatches(vec4 previousEntry, vec4 previousDirection, vec2 previousUv, float len, bool perspective) {
    // A matching endpoint does not guarantee that the rays followed the same path
    // through nearer shadows. Check the start and first sample against the old view.
    float span = min(len, u_volumeRange) - u_startDistance;
    float stepLength = span / clamp(floor(u_fogSteps), 1.0, float(VOLUME_STEPS_MAX));
    float halfStep = 0.5 * stepLength;
    // The previous camera plane is at clip W zero in perspective and clip Z zero in orthographic.
    float startDepth = perspective ? previousEntry.w : previousEntry.z;
    float depthPerUnit = perspective ? previousDirection.w : previousDirection.z;
    if (abs(startDepth) > halfStep * depthPerUnit) return false;
    vec4 first = previousEntry + previousDirection * (u_startDistance + halfStep);
    if (first.w <= 1e-6) return false;
    vec2 firstUv = first.xy / first.w * 0.5 + 0.5;
    vec2 shift = (firstUv - previousUv) * vec2(textureSize(u_feedback, 0));
    return dot(shift, shift) <= 1.0;
}

bool surfaceFogChanged(float current, float previous, float coarseStep) {
    float delta = abs(current - previous);
    // A clear ray scatters all its light, within half-float history precision.
    // On a coarse march, jitter can remove a whole shadow sample from a static
    // ray. Only lower the rejection threshold above that sampling uncertainty.
    const float clear = 1.0 - 1.0 / 1024.0;
    bool clearChanged = (current >= clear) != (previous >= clear);
    float threshold = max(1e-4, 0.5 * max(current, previous));
    if (clearChanged) threshold = min(threshold, max(0.125, 2.0 * coarseStep));
    return delta > threshold;
}

void main() {
    float depth = readFogDepth(v_texCoord);
    bool sky = depth >= 1.0;
    // Orthographic cameras can draw behind their view origin, where the fog ray has no length.
    if (depth <= rayStartDepth()) { fragColor = vec4(0.0); return; }
    if (sky && u_skyFog == 0.0) { fragColor = vec4(0.0); return; }

    // Start at the perspective eye or at this pixel's origin on the orthographic camera plane.
    vec3 entry = viewRayOrigin(v_texCoord);
    vec3 span = sky ? vec3(0.0) : fogRaySpan(v_texCoord, depth);
    vec3 dir = esViewRayDirection(v_texCoord);
    float len = sky ? u_skyFogDistance : length(span);
    if (u_volumetric <= 0.0 || u_inscatter == 0.0 || len <= u_startDistance) { fragColor = vec4(0.0); return; }
    bool perspective = u_camera.w > 0.5;
    float viewDepth = perspective && !sky ? sceneViewDepth(v_texCoord, depth) : len;
    // Half-float alpha uses a negative sky marker, zero for absent fog, and sqrt(axial depth) for a surface.
    float mark = sky ? -1.0 : sqrt(max(viewDepth, 0.0));

    vec4 lightDir, lightColor;
    ivec2 tiles;
    findSun(lightDir, lightColor, tiles);
    if (u_followSun <= 0.5 || lightDir.w <= 0.5) { fragColor = vec4(0.0); return; }
    mat3 cloudFrame = fogCloudFrame();
    vec3 cloudSun = cloudFrame * lightDir.xyz;
    bool cloudShadowed = fogCloudFade(cloudSun.y) > 0.0;
    float shadowStrength = sunMeshShadowStrength(tiles);
    int shadowInputs = (cloudShadowed ? FOG_CLOUD_TRACE : 0)
                     | (shadowStrength > 0.0 ? FOG_SURFACE_SHADOW : 0);

    // Reproject this endpoint and compare depths in the previous camera's coordinate system.
    // Valid history lets the ray march alternate sample positions and walk half the steps.
    vec2 past = vec2(0.0);
    bool reused = false;
    if (u_temporal > 0.5 && u_historyValid > 0.5 && u_atmosphereHistoryReset < 0.5 && shadowInputs != 0) {
        mat4 prevVP = mat4(u_prevViewProjection0, u_prevViewProjection1, u_prevViewProjection2, u_prevViewProjection3);
        bool previousPerspective = length(vec3(prevVP[0].w, prevVP[1].w, prevVP[2].w)) > 0.5;
        vec4 previousEntry = prevVP * vec4(entry, 1.0);
        vec4 previousDirection = prevVP * vec4(dir, 0.0);
        // Parallel sky rays leave from different points on the camera plane.
        // Follow the actual march out to its end so a change in angle can still reject history.
        vec4 prev = sky ? (perspective ? previousDirection : previousEntry + previousDirection * min(len, u_volumeRange))
                        : previousEntry + prevVP * vec4(span, 0.0);
        if (previousPerspective == perspective && prev.w > 1e-6 && (sky || (prev.z >= -prev.w && prev.z <= prev.w))) {
            vec2 uv = prev.xy / prev.w * 0.5 + 0.5;
            if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
                if (fogRayMatches(previousEntry, previousDirection, uv, len, perspective)) {
                    if (sky) {
                        reused = fogHistory(uv, true, 0.0, 0.0, shadowInputs, shadowStrength, past);
                    } else {
                        float before = perspective ? prev.w : prev.z / length(vec3(prevVP[0].z, prevVP[1].z, prevVP[2].z));
                        if (before > 0.0 && abs(before - viewDepth) <= 0.1 * viewDepth) {
                            float expected = sqrt(before);
                            float reach = fogDepthReach(v_texCoord, 1.0 / vec2(textureSize(u_feedback, 0)), depth, span);
                            // Convert the geometric reach into alpha units and include one half-float quantization step.
                            float tolerance = reach / (sqrt(before + reach) + expected) + expected / 1024.0;
                            reused = fogHistory(uv, false, expected, tolerance, shadowInputs, shadowStrength, past);
                        }
                    }
                }
            }
        }
    }
    if (reused) {
        volumeStepShare = 0.5;
        volumeJitterShift = fract(float(int(u_time.w * 60.0) & 63) * 0.6180339887);
    }
    float largestStep;
    vec2 planetShadow = ${planetShadow};
    vec2 visibility = volumeVisibility(entry, dir, len, planetShadow, tiles, shadowStrength, cloudFrame, cloudSun, cloudShadowed, largestStep);
    float coarseStep = largestStep * shadowStrength;
    if (reused && (shadowInputs & FOG_SURFACE_SHADOW) != 0 && surfaceFogChanged(visibility.r, past.r, coarseStep)) {
        // Camera and depth can agree while a caster has moved. Use the surface visibility
        // before cloud attenuation to detect a change on this ray, then confirm it with
        // a full march rather than settling on a sparsely sampled first frame.
        volumeStepShare = 1.0;
        volumeJitterShift = 0.0;
        visibility = volumeVisibility(entry, dir, len, planetShadow, tiles, shadowStrength, cloudFrame, cloudSun, cloudShadowed, largestStep);
        reused = !surfaceFogChanged(visibility.r, past.r, coarseStep);
    }
    // Keep the existing shadow flags and fractional strength in the magnitude.
    // The sign shows that the ray reached the end of the shadowed volume.
    float shadowData = float(shadowInputs) + shadowStrength * 0.5;
    fragColor = vec4(reused ? mix(past, visibility, 0.2) : visibility, len >= u_volumeRange ? -shadowData : shadowData, mark);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Rain on what it falls on: a surface that faces up is darkened, rings spread over its puddles and drops splash off the rest.
     */
    createRain(): ShaderHandle {
        const GLSL = `
${HASH11_GLSL}
${HASH21_GLSL}
`;
        const source = `#pragma shader "PP Rain"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_intensity float default(1) range(0,2)
#pragma param u_wetness float default(1) range(0,1)
#pragma param u_wind float default(0.15) range(-1,1)
#pragma param u_speed float default(1.6) range(0.2,6)
#pragma param u_streakLength float default(0.3) range(0.05,0.9)
#pragma param u_metre float default(100) range(0.01,1000000)
#pragma param u_ringSpeed float default(0.25) range(0.02,1)
#pragma param u_ringLife float default(0.5) range(0.05,2)
#pragma param u_ringWidth float default(0.006) range(0.001,0.05)
#pragma param u_ringStrength float default(1) range(0,4)
${DEPTH_SAMPLE_PARAMS}
#pragma param u_precipPhaseX float default(0)
#pragma param u_precipPhaseZ float default(0)
#pragma param u_puddles float default(0.3) range(0,1)
#pragma param u_puddleScale float default(${PUDDLE_NOISE.defaultSize}) range(40,2000)
${WET_SURFACE_PHASE_PARAMS}
#pragma param u_snowfall float default(0) range(0,2)
// What the water does to what it wets (Lagarde, "Water drop 2b": a porous surface darkens and its colour deepens, a sealed one
// barely), and the film of water on it that the lights glint off: its roughness on wet ground and on a puddle, and how strongly it
// catches them. The film's reflection of the scene is the reflections effect's, which is given the same wetness.
#pragma param u_wetDarken float default(0.45) range(0,1)
#pragma param u_wetSaturation float default(0.3) range(0,1)
#pragma param u_wetGloss float default(0.2) range(0.02,1)
#pragma param u_puddleGloss float default(0.05) range(0.01,1)
#pragma param u_wetGlint float default(1) range(0,4)
// Water running down the walls the rain beats on, in rivulets: how strongly, how wide one is and how far apart they run (metres),
// and how fast the beads in them slide down (metres a second). They run while rain falls.
#pragma param u_rivulets float default(1) range(0,2)
#pragma param u_rivuletWidth float default(0.008) range(0.001,0.05)
#pragma param u_rivuletSpacing float default(0.06) range(0.01,1)
#pragma param u_rivuletSpeed float default(0.15) range(0,2)
${RIVULET_PHASE_PARAMS}
#pragma lights
// How long the ground takes to soak and to dry, and its puddles to fill and to dry (seconds): read by the map's step (wetGround.ts).
#pragma param u_soakTime float default(20) range(0.1,3600)
#pragma param u_dryTime float default(90) range(0.1,7200)
#pragma param u_fillTime float default(60) range(0.1,3600)
#pragma param u_drainTime float default(240) range(0.1,7200)
#pragma param u_runoff float default(0.5) range(0,5)
// How wet the ground about the eye has got and where its pools stand (wetGround.ts): the map, its low corner, side (0: none) and the
// world units a metre.
#pragma param u_wetMap texture default(black) texel(data)
#pragma param u_wetMapX float default(0) range(-1000000000,1000000000)
#pragma param u_wetMapZ float default(0) range(-1000000000,1000000000)
#pragma param u_wetMapSize float default(0) range(0,1000000000)
#pragma param u_wetMapMetre float default(100) range(0.01,1000000)
#pragma param u_streakColor color default(0.78,0.82,0.9,1)
// What the drops in the world are drawn with (rainDrops.ts reads them off the effect): declared so the effect's params are this shader's.
#pragma param u_streakWidth float default(0.012) range(0.001,0.2)
#pragma param u_streakBrightness float default(0.35) range(0,4)
#pragma param u_flakeSize float default(0.04) range(0.005,0.5)
#pragma param u_flakeBrightness float default(0.9) range(0,4)
#pragma param u_splashDroplets float default(4) range(0,8)
#pragma param u_splashSize float default(0) range(0,0.3)
#pragma param u_splashBrightness float default(0.9) range(0,4)
#pragma param u_splashSpeed float default(1) range(0,4)
#pragma param u_splashLife float default(0.3) range(0.05,1.5)
#pragma param u_flakeColor color default(0.78,0.82,0.9,1)
#pragma param u_splashColor color default(0.78,0.82,0.9,1)
#pragma param u_shelterRange float default(3000) range(100,30000)
#pragma param u_shelterBias float default(40) range(1,500)
#pragma param u_coverActive float default(0) range(0,1)
#pragma param u_coverMatrix0 color default(1,0,0,0)
#pragma param u_coverMatrix1 color default(0,1,0,0)
#pragma param u_coverMatrix2 color default(0,0,1,0)
#pragma param u_coverMatrix3 color default(0,0,0,1)
#pragma param u_rainCover texture default(white)
#pragma gbuffer

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
uniform highp sampler2D u_gbuffer;
out vec4 fragColor;

${SURFACE_DEPTH_GLSL}
${SURFACE_CENTRE_GLSL}
${WET_SURFACE_GLSL}
${BASIN_GLSL}
${GBUFFER_GLSL}
${GLSL}

${RAY_START_GLSL}

/// 1 where something stands over a point, as the map of the scene seen from straight above says — an awning, a roof,
/// a tree — and 0 in the open. The map stores the depth the shadow maps do, so a point on the surface itself is not over it.
${SHELTERED_AT_GLSL}

${PRECIPITATION_GLSL}
${VIEW_RAY_DIRECTION_GLSL}

/// The light the film of water on a wet surface throws back from the scene's lights: each light's GGX lobe off the film (normal N,
/// perceptual roughness rough, a water's 2% face-on), as the surface shading spells a light's lobe (shadeLight: radiance times F,
/// D, V and pi). The sun is shadowed through the shadow atlas; the other lights reach as far as their falloff says, unshadowed.
vec3 wetGlint(vec3 P, vec3 N, vec3 V, float rough, float viewKernel) {
    float a = max(rough * rough, 2e-3);
    float NdotV = max(dot(N, V), 1e-4);
    vec3 glint = vec3(0.0);
    int lights = int(u_ambient.a);
    int sun = int(u_shadowParams.z) - 1;
    for (int i = 0; i < 16; ++i) {
        if (i >= lights) break;
        Light lamp = u_lights[i];
        if (lamp.color.a <= 0.0) continue;
        vec3 L;
        float atten = 1.0;
        if (lamp.posDir.z > 0.5 && lamp.posDir.z < 1.5) {
            L = normalize(-vec3(lamp.posDir.x, lamp.posDir.y, lamp.posDir.w));
        } else {
            vec3 toL = vec3(lamp.posDir.xy, lamp.shadow.z) - P;
            float dist = length(toL);
            float reach = max(lamp.posDir.w, 1e-4);
            vec4 fo = lamp.falloff;
            float ramp = pow(clamp((reach - dist) / max(reach - fo.x, 1e-4), 0.0, 1.0), max(fo.y, 1e-3));
            float q = dist / reach;
            float w = clamp(1.0 - q * q * q * q, 0.0, 1.0);
            float metres = dist / max(-fo.y, 1e-4);
            atten = fo.y < 0.0 ? w * w / max(metres * metres, 0.01) : ramp;
            L = dist > 1e-4 ? toL / dist : N;
            if (lamp.posDir.z > 1.5) {
                vec3 axis = normalize(vec3(lamp.spot.xy, lamp.shadow.w));
                atten *= smoothstep(lamp.spot.w, lamp.spot.z, dot(axis, -L));
            }
        }
        float NdotL = dot(N, L);
        if (NdotL <= 0.0 || atten <= 0.0) continue;
        if (lamp.posDir.z > 0.5 && lamp.posDir.z < 1.5 && lamp.spot.x > 0.5) {
            atten *= cloudShadow3D(P, int(lamp.spot.x) - 1);
        }
        if (i == sun && lamp.falloff.z > 0.0) {
            float visibility = sunVisibility(P + N * 2.0, int(lamp.shadowMap.x), int(mod(lamp.shadowMap.y, 8.0)));
            atten *= mix(1.0, visibility, lamp.falloff.z);
        }
        if (atten <= 0.0) continue;
        vec3 halfVector = L + V;
        float halfLengthSquared = dot(halfVector, halfVector);
        if (halfLengthSquared < 1e-8) continue;
        vec3 H = halfVector * inversesqrt(halfLengthSquared);
        // A pixel spans a patch of viewing directions even on perfectly flat ground.
        // Normalizing L + V maps that angular variance into the half-vector lobe.
        float a2 = min(a * a + min(viewKernel / halfLengthSquared, 0.18), 1.0);
        float NdotH = max(dot(N, H), 0.0);
        float dd = NdotH * NdotH * (a2 - 1.0) + 1.0;
        float D = a2 / (3.14159265 * dd * dd);
        float gv = NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2);
        float gl = NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2);
        float vis = 0.5 / max(gv + gl, 1e-5);
        float F = 0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
        glint += lamp.color.rgb * (lamp.color.a * atten * NdotL * D * vis * F * 3.14159265);
    }
    return glint;
}

${RIVULET_GLSL}

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    // Dry weather leaves the ground alone, unless the map about the eye says it is still drying.
    if (u_wetness <= 0.0 && u_wetMapSize <= 0.0) { fragColor = src; return; }
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    float d = depthAt(c, size);

    // Water is the surface here, not the ground the depth found under it: the water takes the rain in its own ripples, and a wet
    // floor and its puddles drawn over it were the bed of the lake showing through.
    Surface surface = readSurface(c);
    // Filter the film's narrow lobe by how much the stored normal turns across the pixel.
    // Take derivatives before rejecting fragments; sky, water and unknown normals contribute no variance.
    float hasFilmNormal = d < 1.0 && surface.known && !surface.water ? 1.0 : 0.0;
    vec3 filmDx = dFdx(surface.normal) * (1.0 - abs(dFdx(hasFilmNormal)));
    vec3 filmDy = dFdy(surface.normal) * (1.0 - abs(dFdy(hasFilmNormal)));
    float filmKernel = hasFilmNormal * min(0.5 * (dot(filmDx, filmDx) + dot(filmDy, filmDy)), 0.18);
    vec3 screenRay = esViewRayDirection(v_texCoord);
    vec3 rayDx = dFdx(screenRay);
    vec3 rayDy = dFdy(screenRay);
    float viewKernel = 0.5 * (dot(rayDx, rayDx) + dot(rayDy, rayDy));
    if (d >= 1.0 || surface.water) { fragColor = src; return; }

    vec2 uv = uvOfTexel(c, size);
    vec3 P = worldFromDepth(uv, d);
    // A sealed surface can pool water. Porous surfaces only darken.
    float soaks = surface.known ? smoothstep(0.82, 0.95, surface.roughness) : 0.0;
    // The map's puddles outlast the rain that filled them.
    bool poolable = (u_puddles > 0.0 || u_wetMapSize > 0.0) && soaks < 1.0;
    vec3 Ns = surface.normal;
    vec3 ax = vec3(0.0);
    vec3 ay = vec3(0.0);
    float up = 0.0;
    // Basin taps use uncorrected depth too, so compare them to the same reference.
    vec3 rawPoint = P;
    bool needSteps = poolable || !surface.known || hasDepthOffset();
    if (needSteps) {
        ax = surfaceTexelStep(c, ivec2(1, 0), size, d, P);
        ay = surfaceTexelStep(c, ivec2(0, 1), size, d, P);
        vec3 N = normalize(cross(ax, ay));
        if (dot(N, viewDirection(P)) < 0.0) N = -N;
        up = smoothstep(0.86, 0.95, N.y);
        if (!surface.known) Ns = N;
        if (hasDepthOffset()) P = centreOnSurface(uv, size, d, P, N);
    }

    // Whether rain reaches the place: what stands over it, as the map from above says, looked up a little out from a wall's face, so a
    // wall is not sheltered by its own top.
    vec3 outward = dot(Ns, viewDirection(P)) < 0.0 ? -Ns : Ns;
    float shelter = shelteredAt(P + vec3(outward.x, 0.0, outward.z) * (0.3 * u_metre) + vec3(0.0, 1.0, 0.0));
    // How wet this place has got and how much water stands on it, from the map about the eye (wetGround.ts); past it, the weather's.
    vec4 ground = wetGroundAt(P.xz);
    float wetHere = u_wetness;
    if (ground.w > 0.5) {
        float pixel = dot(ax, ax) > 0.0 ? length(ax) : length(worldAt(c + ivec2(1, 0), size) - P);
        wetHere = wetSpots(P.xz, ground.r, u_wetness, pixel);
    }
    float wet = wetHere * (1.0 - 0.9 * shelter);
    float puddle = 0.0;
    if (poolable && up > 0.0) {
        float coverage = ground.w > 0.5 ? wetPoolCoverage(ground.g) : basinCoverage(c, size, rawPoint, u_puddles, u_puddleScale);
        puddle = puddleMask(P.xz, coverage) * up * wet * (1.0 - soaks);
    }
    // Wetness darkens slopes and leaves too. Use their own normal where available.
    vec3 V = viewDirection(P);
    if (dot(Ns, V) < 0.0) Ns = -Ns;
    float exposed = mix(0.6, 1.0, smoothstep(0.0, 0.9, Ns.y));
    float damp = wet * exposed;
    // Water fills the pores of a rough surface, which then scatters less of the light back out and keeps more of its colour: a porous
    // surface darkens and deepens wet, a sealed one (smooth) and a metal barely. Not knowing the surface, the middle of the two.
    float porous = surface.known ? (1.0 - surface.metallic) * mix(0.25, 1.0, smoothstep(0.25, 0.8, surface.roughness)) : 0.6;
    // Water running down a wall the rain beats on, while it falls: it soaks the wall darker where it runs and glints like standing water.
    float falling = clamp(u_intensity, 0.0, 1.0) * (1.0 - shelter);
    float wall = 1.0 - smoothstep(0.25, 0.6, abs(Ns.y));
    vec3 rivulet = vec3(0.0);
    vec3 along = vec3(0.0);
    if (u_rivulets > 0.0 && wall * falling * wetHere > 0.0) {
        along = normalize(vec3(Ns.z, 0.0, -Ns.x));
        // Measure across the stream, even when that direction runs vertically on screen.
        // A known wall without puddles skipped the geometric normal above.
        if (!needSteps) {
            ax = surfaceTexelStep(c, ivec2(1, 0), size, d, P);
            ay = surfaceTexelStep(c, ivec2(0, 1), size, d, P);
        }
        float pixel = length(vec2(dot(ax, along), dot(ay, along)));
        rivulet = wallRivulets(P, along, u_time.x, pixel);
        rivulet.xy *= clamp(u_rivulets * wall * falling * wetHere, 0.0, 1.0);
    }
    float soak = max(damp, rivulet.x) * porous;
    vec3 col = src.rgb * (1.0 - u_wetDarken * soak);
    float grey = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = max(mix(vec3(grey), col, 1.0 + u_wetSaturation * soak), vec3(0.0));
    col *= 1.0 - 0.35 * puddle;
    // The film of water over it: what it reflects face-on is taken from the light under it, and the lights glint off its surface,
    // which is the surface's own on wet ground and flat on a puddle. Rough as u_wetGloss says on the film, smooth on standing water.
    if (u_wetGlint > 0.0 && damp > 0.0) {
        // A wall sheds the water a floor holds: its film is thinner.
        float film = max(wet * mix(0.3, 1.0, smoothstep(0.0, 0.9, Ns.y)), puddle);
        vec3 Nf = normalize(mix(Ns, vec3(0.0, 1.0, 0.0), puddle));
        float face = 0.02 + 0.98 * pow(1.0 - clamp(dot(Nf, V), 0.0, 1.0), 5.0);
        col *= 1.0 - face * film;
        float rough = mix(u_wetGloss, u_puddleGloss, puddle);
        float alpha = rough * rough;
        // Standing water flattens the normal, so the underlying surface contributes less variance.
        float groundNormalWeight = 1.0 - puddle;
        rough = sqrt(sqrt(min(alpha * alpha + filmKernel * groundNormalWeight * groundNormalWeight, 1.0)));
        col += wetGlint(P, Nf, V, rough, viewKernel) * (film * u_wetGlint);
    }
    // A rivulet is a rounded thread of water: its surface turns across it, smooth as standing water, so each light glints along it.
    // Only where a pixel can hold a rivulet: past that the threads are the wall's darkening, and their glints the wall film's.
    if (u_wetGlint > 0.0 && rivulet.x > 0.0 && rivulet.z > 0.25) {
        vec3 Nr = normalize(Ns + along * (0.8 * rivulet.y));
        col += wetGlint(P, Nr, V, u_puddleGloss + (1.0 - rivulet.z) * u_wetGloss, viewKernel) * (rivulet.x * u_wetGlint);
    }

    // The same ring lattice as water, visible only where rain lands on a nearby pool.
    float pool = smoothstep(0.15, 0.6, puddle);
    if (pool > 0.0 && falling > 0.0 && u_ringStrength > 0.0) {
        float dist = length(P - viewRayOrigin(uv));
        float near = 1.0 - smoothstep(12.0 * u_metre, 35.0 * u_metre, dist);
        if (near > 0.0) {
            vec3 tint = u_streakColor.rgb;
#ifdef ES_LINEAR
            tint = srgbToLinear(tint);
#endif
            vec2 rings = precipRings(P.xz, vec2(u_precipPhaseX, u_precipPhaseZ), u_time.x,
                precipDensity(u_intensity), u_metre * ${PRECIPITATION_CELL_METRES}, vec4(ax.xz, ay.xz),
                vec4(u_ringSpeed, u_ringLife, u_ringWidth, u_ringStrength));
            col += tint * clamp(length(rings) * 3.0, 0.0, 1.0) * 0.9 * pool * u_wetness * up * near * falling;
        }
    }
    // Neither the falling drops nor the snow's flakes are drawn here: they fall in the world (rainDrops.ts), as this effect's values say.
    fragColor = vec4(col, src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /**
     * Snow lying on the picture: whatever faces the sky and is not under something takes it, a terrain and the rock standing on it
     * alike, with no material of theirs knowing. It thins with the slope and below `u_snowLine`, and it is lit by what the picture
     * already says of the place, so a shadow on the ground is a shadow on the snow.
     */
    createSnowCover(): ShaderHandle {
        const source = `#pragma shader "PP Snow Cover"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_amount float default(1) range(0,1)
${DEPTH_SAMPLE_PARAMS}
#pragma param u_snowLine float default(-100000) range(-100000,100000)
#pragma param u_snowLineLow float default(0) ui(hidden)
#pragma param u_snowLineBand float default(100) range(0,100000)
#pragma param u_slopeLimit float default(0.55) range(0,1)
#pragma param u_grainScale float default(${SNOW_DRIFT_NOISE.defaultSize}) range(1,100000)
${surfaceNoiseParams(SNOW_DRIFT_NOISE)}
#pragma param u_snowColor color default(0.92,0.95,1,1)
#pragma param u_shelterRange float default(3000) range(100,30000)
#pragma param u_shelterBias float default(40) range(1,500)
#pragma param u_coverActive float default(0) range(0,1)
#pragma param u_coverMatrix0 color default(1,0,0,0)
#pragma param u_coverMatrix1 color default(0,1,0,0)
#pragma param u_coverMatrix2 color default(0,0,1,0)
#pragma param u_coverMatrix3 color default(0,0,0,1)
#pragma param u_rainCover texture default(white)
#pragma gbuffer

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
uniform highp sampler2D u_gbuffer;
out vec4 fragColor;

${SURFACE_DEPTH_GLSL}
${SURFACE_CENTRE_GLSL}
${GBUFFER_GLSL}

${WORLD_HEIGHT_GLSL}
${PERIODIC_NOISE2D_GLSL}
${SHELTERED_AT_GLSL}

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    if (u_amount <= 0.0) { fragColor = src; return; }
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 c = screenTexel(v_texCoord, size);
    float d = depthAt(c, size);
    if (d >= 1.0) { fragColor = src; return; }
    vec3 col = src.rgb;
    Surface surface = readSurface(c);
    if (!surface.water) {
        vec3 P = worldFromDepth(uvOfTexel(c, size), d);
        // The surface normal carries the details that hold or shed snow.
        vec3 Ns = surface.normal;
        if (!surface.known || hasDepthOffset()) {
            vec3 ax = surfaceTexelStep(c, ivec2(1, 0), size, d, P);
            vec3 ay = surfaceTexelStep(c, ivec2(0, 1), size, d, P);
            vec3 N = normalize(cross(ax, ay));
            if (!surface.known) Ns = N;
            if (hasDepthOffset()) P = centreOnSurface(uvOfTexel(c, size), size, d, P, N);
        }
        if (dot(Ns, viewDirection(P)) < 0.0) Ns = -Ns;
        float grain = ${surfaceNoiseGlsl(SNOW_DRIFT_NOISE, 'P.xz')};
        float faces = smoothstep(u_slopeLimit - 0.12, u_slopeLimit + 0.12, Ns.y + (grain - 0.5) * 0.25);
        float aboveLine = heightAboveWorldLevel(P.y, u_snowLine, u_snowLineLow);
        float height = u_snowLineBand > 0.0 ? smoothstep(0.0, 1.0, aboveLine / u_snowLineBand + grain - 0.5) : step(0.0, aboveLine);
        float lies = faces * height * (1.0 - shelteredAt(P + vec3(0.0, 1.0, 0.0)));
        // Deeper snow closes over the ground from the grain's high places down; a dusting leaves the low ones bare.
        float cover = smoothstep(1.0 - u_amount * 1.15, 1.15 - u_amount, grain + 0.15) * lies;
        vec3 white = u_snowColor.rgb;
#ifdef ES_LINEAR
        white = srgbToLinear(white);
#endif
        float light = dot(src.rgb, vec3(0.2126, 0.7152, 0.0722));
        col = mix(col, white * (0.32 + 0.68 * smoothstep(0.0, 0.45, light)), cover);
    }
    fragColor = vec4(col, src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createMist2d(): ShaderHandle {
        // 2D scenes write no depth, so this is drifting noise in world units over the ground; `u_glow` scatters lamp
        // light into it.
        const source = `#pragma shader "PP Mist 2D"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_fogColor color default(0.62,0.72,0.76,1)
#pragma param u_density float default(0.55) range(0,1)
#pragma param u_coverage float default(0.6) range(0,1)
#pragma param u_scale float default(${MIST_BANK_NOISE.defaultSize}) range(40,4000)
#pragma param u_speed float default(18) range(0,400)
#pragma param u_direction float default(25) range(0,360)
#pragma param u_glow float default(0.6) range(0,2)
${SCENE_ALPHA_COVERAGE_PARAM}
${surfaceNoiseParams(MIST_BANK_NOISE)}
${surfaceNoiseParams(MIST_WARP_NOISE)}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;
${PERIODIC_NOISE2D_GLSL}

float mistWarp(vec2 p) {
    return ${surfaceNoiseGlsl(MIST_WARP_NOISE, 'p')};
}

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    vec2 local = worldFromDepth(v_texCoord, 0.0).xy;
    float angle = radians(u_direction);
    vec2 p = local - vec2(cos(angle), sin(angle)) * (u_speed * u_time.x);
    // Warped by a slower noise of its own, so the banks fold into one another and do not just slide.
    float size = max(u_scale, 1.0);
    float warpSize = size / ${MIST_WARP_SCALE};
    vec2 warp = vec2(mistWarp(p + vec2(3.1 * warpSize)), mistWarp(p + vec2(8.4 * warpSize)));
    vec2 banks = p + warp * (0.4 * size);
    float n = ${surfaceNoiseGlsl(MIST_BANK_NOISE, 'banks')};
    float lo = 1.0 - u_coverage * 0.9;
    float t = smoothstep(lo, lo + 0.35, n) * u_density;
    vec3 fog = u_fogColor.rgb;
#ifdef ES_LINEAR
    fog = srgbToLinear(fog);
#endif
    // Before sky composition the sprite colour and its glow already carry coverage.
    // Only the mist's own colour needs premultiplication. Keep the full-surface alpha marker.
    float coverage = ${sceneCoverageGlsl('src.a')};
    vec3 col = mix(src.rgb, fog * coverage, t) + src.rgb * (t * u_glow);
    fragColor = vec4(col, src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createDistanceFog(): ShaderHandle {
        // The cleared far plane is not a surface — it is the absence of one, and
        // fogging it to full would paint the sky the fog colour at any range.
        const source = `#pragma shader "PP Distance Fog"
#pragma version 300 es
#pragma feature ES_LOG_SCENE_DEPTH
#pragma domain PostProcess
#pragma param u_fogColor color default(0.6,0.68,0.78,1)
#pragma param u_fogNear float default(10) range(0,500)
#pragma param u_fogFar float default(60) range(0,500)
#pragma param u_intensity float default(1) range(0,1)
#pragma param u_fogCoverage float default(0) ui(hidden)
#pragma param u_sceneAlphaIsCoverage float default(0) ui(hidden)
#pragma param u_sampledDepthResolve float default(0) ui(hidden)
#pragma param u_sceneColor texture default(black)
#pragma param u_hasSceneDepth float default(1)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${RAY_START_GLSL}
${FOG_RAY_SPAN_GLSL}
${fogDepthAtSilhouetteGlsl('u_sceneColor')}

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    float depth = readFogDepth(v_texCoord);
    // A resolved colour can contain geometry even when WebGL chose a clear depth sample.
    if (depth >= 1.0 && u_hasSceneDepth > 0.5 && u_fogCoverage > 0.5
        && u_sampledDepthResolve > 0.5 && u_sceneAlphaIsCoverage > 0.5
        && src.a > 0.0 && src.a < ${SCENE_FULL_COVERAGE_ALPHA}) {
        ivec2 size = textureSize(u_sceneDepth, 0);
        depth = depthAtSilhouette(v_texCoord, fogDepthTexel(v_texCoord, size), size);
    }
    if (depth >= 1.0 || depth <= rayStartDepth()) { fragColor = src; return; }

    float dist = length(fogRaySpan(v_texCoord, depth));
    float t = clamp((dist - u_fogNear) / max(u_fogFar - u_fogNear, 1e-4), 0.0, 1.0);
    // Authored as sRGB, like every colour: a linear frame takes it as light, not as a code.
    vec3 fog = u_fogColor.rgb;
#ifdef ES_LINEAR
    fog = srgbToLinear(fog);
#endif
    // Before a sky pass, the scene colour is premultiplied by its coverage.
    // A subsurface marker still represents a fully covered pixel.
    float coverage = u_fogCoverage > 0.5 && src.a < ${SCENE_FULL_COVERAGE_ALPHA} ? src.a : 1.0;
    fragColor = vec4(mix(src.rgb, fog * coverage, t * u_intensity), src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
};

export function registerAtmosphereEffectSources(): void {
    registerEffectSources('atmosphere', atmosphereEffects);
    registerEffectSources('starfield', starfieldEffects);
}
