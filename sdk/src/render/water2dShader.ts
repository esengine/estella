// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    water2dShader.ts
 * @brief   2D water: side-on, a sprite whose top edge is a moving surface, the picture behind it bent and tinted below;
 *          and top-down, a sprite seen from above whose shape is the water.
 *
 * The surface rests `u_headroom` below the sprite's top edge (room for the waves) and moves with two sines and up to eight
 * ripples, each a packet spreading both ways from where something broke the surface (Water2D writes them). Below it: the
 * scene behind, bent; a tint that deepens with depth; the scene above, mirrored about the surface near it; a foam line.
 */

/** Ripple slots a water material carries: `u_ripple0` .. `u_ripple7`, each (x, start time, height, y); side-on water reads no y. */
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

const rippleSumTop = (p: string) => Array.from({ length: WATER_2D_RIPPLES }, (_, i) => `waterRing(u_ripple${i}, ${p}, t)`).join(' + ');
// The shore is looked for in eight directions round a point; the nearest is how far in from it the point is.
const RING = [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071], [-1, 0], [-0.7071, -0.7071], [0, -1], [0.7071, -0.7071]];
const shoreReach = RING.map(([x, y]) => `waterReach(uv, toUv * vec2(${x.toFixed(4)}, ${y.toFixed(4)}), reach)`)
    .reduce((a, b) => `min(${a}, ${b})`);

/**
 * Top-down 2D water: a sprite seen from above, its picture (alpha) the water's shape. Waves and rings from where something
 * broke the surface (Water2D writes them, each (x, start time, height, y)) bend the scene beneath; it is tinted deeper away
 * from the shore, lit by caustics where shallow, foamed along the shore and glinting where a wave turns to the light.
 */
export const WATER_2D_TOP = `#pragma shader "Water 2D Top"
#pragma version 300 es
#pragma domain Lit
#pragma param u_color color default(0.2,0.62,0.66,0.3) group(Look)
#pragma param u_deepColor color default(0.04,0.22,0.36,0.72) group(Look)
#pragma param u_depth float default(64) range(1,4096) group(Look)
#pragma param u_refraction float default(24) range(0,512) group(Look)
#pragma param u_skyColor color default(0.78,0.9,1,1) group(Look)
#pragma param u_reflection float default(0.15) range(0,1) ui(slider) group(Look)
#pragma param u_caustics float default(0.35) range(0,4) group(Look)
#pragma param u_causticScale float default(40) range(1,4096) group(Look)
#pragma param u_glint float default(0.8) range(0,8) group(Look)
#pragma param u_glintAngle float default(135) range(-360,360) group(Look)
#pragma param u_foamColor color default(1,1,1,0.85) group(Shore)
#pragma param u_shoreWidth float default(6) range(0,1024) group(Shore)
#pragma param u_waveHeight float default(1.5) range(0,512) group(Surface)
#pragma param u_waveLength float default(96) range(1,8192) group(Surface)
#pragma param u_waveSpeed float default(1) range(0,16) group(Surface)
#pragma param u_rippleSpeed float default(90) range(1,8192) group(Ripples)
#pragma param u_rippleLength float default(18) range(1,2048) group(Ripples)
#pragma param u_rippleFade float default(1.2) range(0,16) group(Ripples)
${ripples}
#pragma param u_screenColor texture default(white)

#pragma fragment
precision highp float;

in vec4 v_color;
in vec2 v_texCoord;
in highp vec2 v_worldPos;

uniform sampler2D u_textures[8];

out vec4 fragColor;

// A ring spreading from (r.x, r.w) since time r.y, r.z high at the start, thinning as it widens and fading.
float waterRing(vec4 r, vec2 p, float t) {
    float age = t - r.y;
    if (age < 0.0 || r.z == 0.0) return 0.0;
    float width = max(u_rippleLength, 1.0);
    float travelled = u_rippleSpeed * age;
    float d = length(p - r.xw) - travelled;
    return r.z * exp(-age * u_rippleFade) * inversesqrt(1.0 + travelled / width) * exp(-d * d / (width * width))
        * cos(6.2831853 * d / width);
}

float waterHeight(vec2 p, float t) {
    float k = 6.2831853 / max(u_waveLength, 1.0);
    float w = 2.0 * u_waveSpeed;
    // Bent by a slow swell of its own, so the crossing waves do not line up into a lattice.
    vec2 q = p + u_waveLength * 0.18 * vec2(sin(k * 0.37 * p.y + 0.4 * w * t), sin(k * 0.31 * p.x - 0.33 * w * t + 1.1));
    float h = u_waveHeight * (0.4 * sin(k * dot(q, vec2(0.8, 0.6)) + w * t)
                            + 0.25 * sin(1.7 * k * dot(q, vec2(-0.45, 0.89)) - 1.2 * w * t + 1.3)
                            + 0.2 * sin(2.3 * k * dot(q, vec2(0.96, -0.28)) + 1.5 * w * t + 4.1)
                            + 0.15 * sin(3.1 * k * dot(q, vec2(-0.71, -0.7)) - 1.9 * w * t + 2.6));
    return h + ${rippleSumTop('p')};
}

// The sprite's picture says where the water is; outside it is shore.
float waterInside(vec2 uv) {
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
    return step(0.5, texture(u_textures[0], uv).a);
}

// How far from uv along a world direction (as uv per world unit) the water goes, up to reach: halved five times between the
// last point inside and the first outside.
float waterReach(vec2 uv, vec2 dir, float reach) {
    if (waterInside(uv + dir * reach) > 0.0) return reach;
    float lo = 0.0, hi = reach;
    for (int i = 0; i < 5; ++i) {
        float mid = 0.5 * (lo + hi);
        if (waterInside(uv + dir * mid) > 0.0) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
}

// Bright lines where a slowly warped grid crosses itself: light gathered by the waves on a shallow bottom.
float waterCaustic(vec2 p, float t) {
    vec2 q = p + vec2(sin(p.y * 1.3 + t * 0.7), cos(p.x * 1.1 - t * 0.6)) * 0.6;
    q += vec2(sin(q.y * 1.7 - t * 0.9 + 1.7), cos(q.x * 1.5 + t * 0.8 + 2.3)) * 0.4;
    float lines = abs(sin(q.x + 0.5 * sin(q.y))) * abs(sin(q.y + 0.5 * sin(q.x)));
    return pow(1.0 - clamp(lines * 4.0, 0.0, 1.0), 4.0);
}

void main() {
    // How the screen, the world and the sprite's uv move against each other, taken before any branch.
    vec2 wx = dFdx(v_worldPos), wy = dFdy(v_worldPos);
    vec2 ux = dFdx(v_texCoord), uy = dFdy(v_texCoord);
    float det = wx.x * wy.y - wx.y * wy.x;
    float inv = abs(det) > 1e-12 ? 1.0 / det : 0.0;
    // A world step as screen pixels (the inverse of [wx wy]), and as uv.
    vec2 pxX = vec2(wy.y, -wx.y) * inv, pxY = vec2(-wy.x, wx.x) * inv;
    mat2 toUv = mat2(ux * pxX.x + uy * pxX.y, ux * pxY.x + uy * pxY.y);
    vec2 screenSize = vec2(textureSize(u_screenColor, 0));
    float pixel = sqrt(abs(det));
    float t = u_time.x;
    vec2 uv = v_texCoord;
    vec2 p = v_worldPos;

    float cover = waterInside(uv) * v_color.a;
    if (cover <= 0.0) discard;
    // How far in from the shore, in world units, up to as far as either the depth or the foam reaches.
    float reach = max(max(u_depth, u_shoreWidth), 1.0);
    float inland = ${shoreReach};
    float deep = smoothstep(0.0, max(u_depth, 1e-3), inland);

    float e = max(pixel, 0.5);
    float h = waterHeight(p, t);
    vec2 slope = vec2(waterHeight(p + vec2(e, 0.0), t) - h, waterHeight(p + vec2(0.0, e), t) - h) / e;
    vec4 tint = mix(u_color, u_deepColor, deep);
    // Foam: a line at the shore, and out to the shore width a band that breaks up as it goes, drifting.
    float breakup = 0.5 + 0.25 * (sin(p.x * 0.19 + t * 1.3 + sin(p.y * 0.23 - t)) + sin(p.y * 0.17 - t * 1.1 + sin(p.x * 0.29 + t * 0.7)));
    float band = 1.0 - inland / max(u_shoreWidth, 1e-3);
    float foam = max(smoothstep(0.0, 0.35, band * 1.3 - breakup * 0.9), 1.0 - smoothstep(0.0, 1.5 * pixel, inland)) * u_foamColor.a;
    vec3 n = normalize(vec3(-slope, 1.0));
    float a = radians(u_glintAngle);
    // Glints where a wave turns the light up, in patches that drift.
    float patches = sin(p.x * 0.043 + t * 0.5 + sin(p.y * 0.051)) * sin(p.y * 0.037 - t * 0.4 + sin(p.x * 0.029));
    float glint = u_glint * smoothstep(0.1, 0.7, patches) * pow(max(dot(n, normalize(vec3(cos(a) * 0.12, sin(a) * 0.12, 1.0))), 0.0), 900.0);
    float sky = u_reflection * (0.25 + 0.75 * clamp(length(slope) * 5.0, 0.0, 1.0));

    // No copy of the picture beneath (a frame that took none): tint, sky, glints and foam over it, see-through.
    if (texture(u_screenColor, vec2(0.5)).a >= 0.75) {
        vec3 still = mix(tint.rgb, u_skyColor.rgb, sky) + glint;
        fragColor = vec4(mix(still, u_foamColor.rgb, foam), max(max(tint.a, foam), min(glint, 1.0)) * cover);
        return;
    }
    vec2 bent = gl_FragCoord.xy + (pxX * slope.x + pxY * slope.y) * -u_refraction * (0.3 + 0.7 * deep);
    vec3 bottom = texture(u_screenColor, clamp(bent / screenSize, 0.001, 0.999)).rgb;
    bottom += bottom * u_caustics * waterCaustic(p / max(u_causticScale, 1.0), t) * (1.0 - deep);
    vec3 shown = mix(bottom, tint.rgb, tint.a);
    shown = mix(shown, u_skyColor.rgb, sky) + glint;
    fragColor = vec4(mix(shown, u_foamColor.rgb, foam), cover);
}
#pragma end
`;
