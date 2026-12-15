// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    gtao.ts
 * @brief   Ground-truth ambient occlusion (Jimenez et al.): horizons per slice, cosine-weighted by the normal.
 * @details Shares blur and composite with `ssao`.
 */
import type { ShaderHandle } from '../render/material';
import { Material } from '../render/material';
import { AO_GRID_GLSL, SURFACE_DEPTH_GLSL } from './sources/shared';
import { BLUE_NOISE_GLSL, BLUE_NOISE_PARAMS, blueNoiseTexture } from './blueNoise';

export const GTAO_AO_PARAMS = `#pragma param u_radius float default(80) range(0.01,500)
#pragma param u_intensity float default(1) range(0,2)
#pragma param u_power float default(1.4) range(0.5,4)
#pragma param u_thickness float default(0.5) range(0,1)
#pragma param u_gtaoSlices float default(3) range(1,3)
#pragma param u_gtaoSteps float default(6) range(1,6)
${BLUE_NOISE_PARAMS}`;

export const GTAO_AO_ESTIMATOR = `${BLUE_NOISE_GLSL}
const int GTAO_SLICES_MAX = 3;
const int GTAO_STEPS_MAX = 6;
const float PI = 3.14159265359;
const float HALF_PI = 1.57079632679;
// How far a horizon falls back, at full thickness, each time what lies beyond the thing that raised it is lower again. A wall goes on standing and keeps it; a strand does not.
const float FALL_BACK = 0.6;

float fastAcos(float x) { return acos(clamp(x, -1.0, 1.0)); }

float estimateAO(ivec2 c, ivec2 size, float d, vec2 cuv, vec3 P) {
    // Follow the same depth slope as SSAO, avoiding neighbours across a silhouette.
    vec3 ax = surfaceTexelStep(c, ivec2(1, 0), size, d, P);
    vec3 ay = surfaceTexelStep(c, ivec2(0, 1), size, d, P);
    vec3 N = normalize(cross(ax, ay));
    vec3 V = viewDirection(P);
    if (dot(N, V) < 0.0) N = -N;
    // A strand a pixel wide: both neighbours on an axis lie the same way off it, far off. Depth cannot say which way such a thing faces, so it faces the eye.
    float texelW = max(length(worldFromDepth(cuv + vec2(1.0 / float(size.x), 0.0), d) - P), 1e-6);
    float lx = dot(worldAt(c + ivec2(-1, 0), size) - P, V), rx = dot(worldAt(c + ivec2(1, 0), size) - P, V);
    float ly = dot(worldAt(c + ivec2(0, -1), size) - P, V), ry = dot(worldAt(c + ivec2(0, 1), size) - P, V);
    if ((lx * rx > 0.0 && min(abs(lx), abs(rx)) > texelW * 3.0) || (ly * ry > 0.0 && min(abs(ly), abs(ry)) > texelW * 3.0)) N = V;

    // What a texel step is in the world along each screen axis: the frame the slices are laid in.
    vec3 right = normalize(worldFromDepth(cuv + vec2(1.0 / float(size.x), 0.0), d) - P);
    vec3 up = normalize(worldFromDepth(cuv + vec2(0.0, 1.0 / float(size.y)), d) - P);
    float worldPerTexel = max(length(worldFromDepth(cuv + vec2(1.0 / float(size.x), 0.0), d) - P), 1e-6);
    float radiusTexels = clamp(u_radius / worldPerTexel, 3.0, 128.0);
    // Fade out surfaces too far to measure: radius under a couple of texels, or a depth step longer than the bias,
    // which would boil.
    float depthStep = length(worldFromDepth(cuv, min(d + 1.0 / 16777216.0, 1.0)) - P);
    float reach = smoothstep(1.5, 3.5, u_radius / worldPerTexel) * (1.0 - smoothstep(0.25, 1.0, depthStep / max(0.1 * u_radius, 1e-6)));
    if (reach <= 0.0) return 1.0;

    // The slice angle and the march offset of this pass's own pixel (c counts full-resolution texels): two values of the blue-noise mask,
    // or, where no mask was handed over, a 4x4 pattern.
    ivec2 rp = c / 2;
    int idx = ((rp.x & 3) * 4 + (rp.y & 3)) * 7;
    float turn = float(idx - (idx / 16) * 16) / 16.0;
    float jitter = fract(float(((rp.x * 5 + rp.y * 3) & 15)) * 0.0625 + 0.03125);
    if (blueNoiseBound()) {
        int frame = blueNoiseFrame();
        turn = blueNoise(rp, frame, 0);
        jitter = blueNoise(rp, frame, 1);
    }

    float visibility = 0.0;
    float openVisibility = 0.0;
    float slices = clamp(floor(u_gtaoSlices + 0.5), 1.0, float(GTAO_SLICES_MAX));
    float marchSteps = clamp(floor(u_gtaoSteps + 0.5), 1.0, float(GTAO_STEPS_MAX));
    for (int slice = 0; slice < GTAO_SLICES_MAX; ++slice) {
        if (float(slice) >= slices) break;
        float phi = (float(slice) + turn) * (PI / slices);
        vec2 dir = vec2(cos(phi), sin(phi));
        vec3 dirW = right * dir.x + up * dir.y;
        // The slice plane holds the view vector and this direction; its normal is the axis the normal is projected off.
        vec3 ortho = dirW - V * dot(dirW, V);
        vec3 axis = normalize(cross(ortho, V));
        vec3 projN = N - axis * dot(N, axis);
        float projLen = length(projN);
        float signN = sign(dot(ortho, projN));
        float cosN = clamp(dot(projN, V) / max(projLen, 1e-5), 0.0, 1.0);
        float n = signN * fastAcos(cosN);

        float lowCos0 = cos(n + HALF_PI);
        float lowCos1 = cos(n - HALF_PI);
        float hCos0 = lowCos0;
        float hCos1 = lowCos1;
        for (int i = 0; i < GTAO_STEPS_MAX; ++i) {
            if (float(i) >= marchSteps) break;
            float f = (float(i) + jitter) / marchSteps;
            f = f * f + 1.0 / radiusTexels;
            vec2 off = dir * (f * radiusTexels);
            ivec2 s0 = c + ivec2(floor(off + 0.5));
            ivec2 s1 = c - ivec2(floor(off + 0.5));
            // Clamped taps leave the slice. Rounded taps can also stray, so only raise
            // the horizon above the tangent plane, allowing for depth roundoff.
            float z0 = depthAt(s0, size);
            float z1 = depthAt(s1, size);
            if (z0 < 1.0 && all(greaterThanEqual(s0, ivec2(0))) && all(lessThan(s0, size))) {
                vec3 delta = worldAt(s0, size) - P;
                float len = length(delta);
                // Past the radius a sample is another surface: faded, not cut, or the term pops as geometry crosses it.
                float weight = clamp(2.0 * (1.0 - len / u_radius), 0.0, 1.0);
                float shc = dot(delta, N) > 0.001 * len ? dot(delta, V) / max(len, 1e-5) : lowCos0;
                hCos0 = shc < hCos0 && weight > 0.0 ? mix(hCos0, lowCos0, FALL_BACK * u_thickness) : max(hCos0, mix(lowCos0, shc, weight));
            }
            if (z1 < 1.0 && all(greaterThanEqual(s1, ivec2(0))) && all(lessThan(s1, size))) {
                vec3 delta = worldAt(s1, size) - P;
                float len = length(delta);
                float weight = clamp(2.0 * (1.0 - len / u_radius), 0.0, 1.0);
                float shc = dot(delta, N) > 0.001 * len ? dot(delta, V) / max(len, 1e-5) : lowCos1;
                hCos1 = shc < hCos1 && weight > 0.0 ? mix(hCos1, lowCos1, FALL_BACK * u_thickness) : max(hCos1, mix(lowCos1, shc, weight));
            }
        }
        // Thin occluders: a horizon that has just climbed a wall does not climb forever, so it falls back a little.
        hCos0 = mix(hCos0, lowCos0, u_thickness * 0.35);
        hCos1 = mix(hCos1, lowCos1, u_thickness * 0.35);

        float h0 = -fastAcos(hCos1);
        float h1 = fastAcos(hCos0);
        h0 = n + clamp(h0 - n, -HALF_PI, HALF_PI);
        h1 = n + clamp(h1 - n, -HALF_PI, HALF_PI);
        float arc0 = (cosN + 2.0 * h0 * sin(n) - cos(2.0 * h0 - n)) * 0.25;
        float arc1 = (cosN + 2.0 * h1 * sin(n) - cos(2.0 * h1 - n)) * 0.25;
        // Compare with the open arc [n - PI/2, n + PI/2] for these same slices.
        // Its integral can differ noticeably from the slice count at grazing angles.
        openVisibility += projLen * (cosN + n * sin(n));
        visibility += projLen * (arc0 + arc1);
    }
    visibility = openVisibility > 1e-5 ? visibility / openVisibility : 1.0;
    float ao = 1.0 - clamp((1.0 - clamp(visibility, 0.0, 1.0)) * u_intensity, 0.0, 1.0) * reach;
    return pow(ao, u_power);
}`;

export const gtaoPasses = {
    /** The mask the estimator turns its slices and offsets its steps by. */
    blueNoise: blueNoiseTexture,
    createGtaoAo(): ShaderHandle {
        const source = `#pragma shader "PP GTAO"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
${GTAO_AO_PARAMS}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SURFACE_DEPTH_GLSL}

${AO_GRID_GLSL}
${GTAO_AO_ESTIMATOR}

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
};
