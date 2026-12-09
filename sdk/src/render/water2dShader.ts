// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    water2dShader.ts
 * @brief   Side-on 2D water: a sprite whose top edge is a moving surface, the picture behind it bent and tinted below.
 *
 * The surface rests `u_headroom` below the sprite's top edge (room for the waves) and moves with two sines and up to eight
 * ripples, each a packet spreading both ways from where something broke the surface (Water2D writes them). Below it: the
 * scene behind, bent; a tint that deepens with depth; the scene above, mirrored about the surface near it; a foam line.
 */

/** Ripple slots a water material carries: `u_ripple0` .. `u_ripple7`, each (x, start time, height, unused). */
export const WATER_2D_RIPPLES = 8;

const ripples = Array.from({ length: WATER_2D_RIPPLES }, (_, i) => `#pragma param u_ripple${i} vec4 default(0,-1000,0,0) group(Ripples)`)
    .join('\n');
const rippleSum = Array.from({ length: WATER_2D_RIPPLES }, (_, i) => `waterRipple(u_ripple${i}, x, t)`).join(' + ');

export const WATER_2D = `#pragma shader "Water 2D"
#pragma version 300 es
#pragma domain Lit
#pragma param u_color color default(0.16,0.45,0.62,0.45) group(Look)
#pragma param u_deepColor color default(0.03,0.12,0.25,0.92) group(Look)
#pragma param u_depth float default(160) range(1,4096) group(Look)
#pragma param u_refraction float default(0.012) range(0,0.1) group(Look)
#pragma param u_reflection float default(0.4) range(0,1) ui(slider) group(Look)
#pragma param u_reflectionDepth float default(48) range(0,2048) group(Look)
#pragma param u_foamColor color default(1,1,1,0.85) group(Surface)
#pragma param u_foamWidth float default(3) range(0,128) group(Surface)
#pragma param u_headroom float default(16) range(0,1024) group(Surface)
#pragma param u_waveHeight float default(4) range(0,512) group(Surface)
#pragma param u_waveLength float default(140) range(1,8192) group(Surface)
#pragma param u_waveSpeed float default(1) range(0,16) group(Surface)
#pragma param u_rippleSpeed float default(180) range(1,8192) group(Ripples)
#pragma param u_rippleLength float default(36) range(1,2048) group(Ripples)
#pragma param u_rippleFade float default(1.4) range(0,16) group(Ripples)
${ripples}
#pragma param u_screenColor texture default(white)

#pragma fragment
precision highp float;

in vec4 v_color;
in vec2 v_texCoord;
in highp vec2 v_worldPos;

uniform sampler2D u_textures[8];

out vec4 fragColor;

// One packet spreading both ways from r.x since time r.y, r.z high at the start and fading; nothing before it starts.
float waterRipple(vec4 r, float x, float t) {
    float age = t - r.y;
    if (age < 0.0 || r.z == 0.0) return 0.0;
    float width = max(u_rippleLength, 1.0);
    float d = abs(x - r.x) - u_rippleSpeed * age;
    return r.z * exp(-age * u_rippleFade) * exp(-d * d / (width * width)) * cos(6.2831853 * d / width);
}

float waterHeight(float x, float t) {
    float k = 6.2831853 / max(u_waveLength, 1.0);
    float w = 2.0 * u_waveSpeed;
    float h = u_waveHeight * (0.65 * sin(k * x + w * t) + 0.35 * sin(1.73 * k * x - 1.31 * w * t + 1.7));
    return h + ${rippleSum};
}

void main() {
    // How far apart neighbouring pixels are in the world, in the sprite's uv and on the screen copy, taken before any branch.
    highp float worldStep = dFdy(v_worldPos.y);
    highp float uvStep = dFdy(v_texCoord.y);
    vec2 screenSize = vec2(textureSize(u_screenColor, 0));
    highp float worldPerUv = uvStep != 0.0 ? worldStep / uvStep : 0.0;
    highp float screenPerWorld = worldStep != 0.0 ? 1.0 / (screenSize.y * worldStep) : 0.0;
    highp float pixel = max(abs(worldStep), 1e-4);
    float t = u_time.x;

    // v_texCoord.y is 1 at the sprite's top edge.
    float top = v_worldPos.y + (1.0 - v_texCoord.y) * worldPerUv;
    float rest = top - u_headroom - v_worldPos.y;
    float below = rest + waterHeight(v_worldPos.x, t);
    float cover = clamp(below / pixel + 0.5, 0.0, 1.0) * texture(u_textures[0], v_texCoord).a * v_color.a;
    if (cover <= 0.0) discard;
    // Deepened by how far under the still surface, so a wave does not shift the whole column below it.
    vec4 tint = mix(u_color, u_deepColor, clamp(rest / max(u_depth, 1e-3), 0.0, 1.0));
    float foam = (1.0 - smoothstep(0.0, max(u_foamWidth, 1e-3), below)) * u_foamColor.a;

    // No copy of the picture behind (a frame that took none): tint and foam over it, see-through.
    if (texture(u_screenColor, vec2(0.5)).a >= 0.75) {
        fragColor = vec4(mix(tint.rgb, u_foamColor.rgb, foam), max(tint.a, foam) * cover);
        return;
    }
    vec2 uv = gl_FragCoord.xy / screenSize;
    vec2 wobble = vec2(sin(v_worldPos.x * 0.045 + t * 1.9 + v_worldPos.y * 0.031),
                       cos(v_worldPos.y * 0.067 - t * 1.4 + v_worldPos.x * 0.02)) * u_refraction * clamp(below / 8.0, 0.0, 1.0);
    vec3 shown = mix(texture(u_screenColor, clamp(uv + wobble, 0.001, 0.999)).rgb, tint.rgb, tint.a);
    // What stands as high above the surface as this pixel is below it.
    vec2 mirrored = uv + wobble + vec2(0.0, 2.0 * below * screenPerWorld);
    float mirror = u_reflection * (1.0 - smoothstep(0.0, max(u_reflectionDepth, 1e-3), below));
    shown = mix(shown, texture(u_screenColor, clamp(mirrored, 0.001, 0.999)).rgb, mirror);
    fragColor = vec4(mix(shown, u_foamColor.rgb, foam), cover);
}
#pragma end
`;
