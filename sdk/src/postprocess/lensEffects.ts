// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    lensEffects.ts
 * @brief   The effects that belong to a camera rather than a world: motion blur, film grain, lens flare.
 * @details Same seam as postProcessEffects.ts — fragment-only `.esshader` sources with a WGSL twin each — kept apart
 *          because none of them reads a surface's material: they read the picture, and (for motion blur) where
 *          each pixel was a frame ago.
 */
import type { ShaderHandle } from '../render/material';
import { Material } from '../render/material';
import { stageShaderSource, type EffectStage } from './effectStage';
import { ADDITIVE_SKY_LAYER_GLSL, ADDITIVE_SKY_LAYER_PARAMS, FIT_HDR_TARGET_GLSL, OBJECT_MOTION_DEPTH_GLSL, SSAO_GLSL } from './sources/shared';
import { IGN_GLSL } from '../render/shaderLib';
import { qualityUniformMax, qualityUniformParam } from './qualityParams';

const FLARE_HIGHLIGHT_GLSL = `
vec3 flareHighlight(vec3 rgb) {
    vec3 colour = max(rgb, vec3(0.0));
    // Keep the thresholded brightness with a single gain so it cannot change the source hue.
    const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
    float excess = dot(max(colour - u_threshold, vec3(0.0)), luma);
    return colour * (excess / max(dot(colour, luma), 1e-6));
}
`;

export const lensEffects = {
    /**
     * Motion blur: each pixel is smeared along the way it moved since the last frame.
     *
     * Where a pixel was comes from two places, as it does for temporal anti-aliasing. The camera's own move is
     * exact for everything the camera moves past: un-project the pixel with the depth buffer and project it again
     * with last frame's camera. A surface that moved by itself is not explained by that, so the frame's motion
     * pass (`u_velocity`) is read where what it drew is the surface the scene shows. The streak is `u_intensity`
     * of that distance — the shutter: 1 is a whole frame's exposure, 0.5 the half most cameras use — and never
     * longer than `u_maxBlur` of the picture, so a cut or a teleport smears a little instead of the whole image.
     * Taps are spread over the streak and shifted by a per-pixel noise, which turns the stepping into grain a
     * temporal pass then averages away.
     */
    createMotionBlur(): ShaderHandle {
        const source = `#pragma shader "PP MotionBlur"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_intensity float default(0.5) range(0,2)
#pragma param u_maxBlur float default(0.05) range(0.002,0.25)
#pragma param u_objectMotion float default(1) range(0,1)
${qualityUniformParam('motionBlurSamples')}
#pragma param u_prevViewProjection0 color default(1,0,0,0)
#pragma param u_prevViewProjection1 color default(0,1,0,0)
#pragma param u_prevViewProjection2 color default(0,0,1,0)
#pragma param u_prevViewProjection3 color default(0,0,0,1)
#pragma param u_velocity texture default(black)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}

${OBJECT_MOTION_DEPTH_GLSL}

${IGN_GLSL}

void main() {
    vec4 cur = texture(u_texture, v_texCoord);
    ivec2 dsize = textureSize(u_sceneDepth, 0);
    float d = depthAt(screenTexel(v_texCoord, dsize), dsize);
    // How far this pixel is from where it was, in uv: the camera's move first...
    vec2 m = vec2(0.0);
    vec3 world = worldFromDepth(v_texCoord, d);
    vec4 prev = mat4(u_prevViewProjection0, u_prevViewProjection1,
                     u_prevViewProjection2, u_prevViewProjection3) * vec4(world, 1.0);
    if (prev.w > 1e-6) m = prev.xy / prev.w * 0.5 + 0.5 - v_texCoord;
    // ...and, where a surface moved by itself, its own.
    ivec2 vsize = textureSize(u_velocity, 0);
    vec4 vel = texelFetch(u_velocity, screenTexel(v_texCoord, vsize), 0);
    if (u_objectMotion > 0.5 && objectMotionMatchesDepth(vel, d)) m = vel.xy;
    m *= u_intensity;
    float reach = length(m);
    if (reach > u_maxBlur) m *= u_maxBlur / reach;
    vec2 pixels = m * u_viewport.xy;
    if (dot(pixels, pixels) < 1.0) { fragColor = cur; return; }

    float taps = clamp(floor(u_motionTaps), 1.0, float(${qualityUniformMax('motionBlurSamples')}));
    float noise = ign(gl_FragCoord.xy) - 0.5;
    vec3 sum = cur.rgb;
    float weight = 1.0;
    for (int i = 0; i < ${qualityUniformMax('motionBlurSamples')}; ++i) {
        if (float(i) >= taps) break;
        float t = (float(i) + 0.5 + noise) / taps - 0.5;
        vec2 uv = v_texCoord + m * t;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) continue;
        sum += texture(u_texture, uv).rgb;
        weight += 1.0;
    }
    fragColor = vec4(sum / weight, cur.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },

    /**
     * Film grain: noise the size of a film crystal, strongest in the mid-tones and absent from true black and from
     * clipped white, which is where film has none. The pattern is a hash of the grain cell and the frame clock, so it
     * crawls the way a projected film does instead of sitting on the screen as a texture.
     */
    filmGrainStage(): EffectStage {
        return {
            params: [
                '#pragma param u_intensity float default(0.15) range(0,1)',
                '#pragma param u_size float default(1.6) range(1,6)',
                '#pragma param u_response float default(0.8) range(0,1)',
            ],
            fn: 'esFilmGrain',
            glsl: `float esGrainHash(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
}

vec4 esFilmGrain(vec4 color, vec2 at) {
    vec2 cell = floor(at * u_viewport.xy / u_size);
    float n = esGrainHash(vec3(cell, floor(u_time.x * 24.0))) + esGrainHash(vec3(cell + 71.0, floor(u_time.x * 24.0))) - 1.0;
    float luma = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
    float mid = 4.0 * clamp(luma, 0.0, 1.0) * (1.0 - clamp(luma, 0.0, 1.0));
    float weight = mix(1.0, mid, u_response);
    return vec4(max(color.rgb * (1.0 + n * u_intensity * weight * 2.0), vec3(0.0)), color.a);
}`,
        };
    },
    createFilmGrain(): ShaderHandle {
        return Material.compileShader(stageShaderSource('PP FilmGrain', lensEffects.filmGrainStage()));
    },

    /**
     * Lens flare: what bright things do inside a lens. Ghosts are reflections between the elements, mirrored through
     * the centre of the picture and walking along the line from the light to it; the halo is the ring a wide-angle
     * lens throws round the centre. Only what is brighter than `u_threshold` takes part, and each ghost is taken
     * with a little chromatic spread, since a lens does not bend every colour the same. Added over the picture.
     */
    createLensFlare(prefiltered = false): ShaderHandle {
        const source = `#pragma shader "PP LensFlare"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_intensity float default(0.4) range(0,4)
${prefiltered ? '' : '#pragma param u_threshold float default(1.2) range(0,8)'}
#pragma param u_ghosts float default(5) range(1,8)
#pragma param u_dispersal float default(0.35) range(0.05,1)
#pragma param u_haloWidth float default(0.45) range(0,1)
#pragma param u_chromatic float default(0.012) range(0,0.05)
#pragma param u_tint color default(1,0.85,0.7,1)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

${FIT_HDR_TARGET_GLSL}
${prefiltered ? '' : FLARE_HIGHLIGHT_GLSL}

vec3 highlightAt(vec2 uv) {
    // Extend the bilinear footprint onto black beyond the camera frame. The
    // sampler clamps to the edge texel, so keep only its in-frame weight.
    vec2 coverage = clamp(min(uv, 1.0 - uv) * vec2(textureSize(u_texture, 0)) + 0.5, 0.0, 1.0);
    if (coverage.x <= 0.0 || coverage.y <= 0.0) return vec3(0.0);
    vec3 highlight = ${prefiltered ? 'texture(u_texture, uv).rgb' : 'flareHighlight(texture(u_texture, uv).rgb)'};
    return highlight * (coverage.x * coverage.y);
}

vec3 bright(vec2 uv, vec2 spread) {
    // A small cross of taps, since a single one of a point light is a speck.
    vec3 c = highlightAt(uv) * 0.4;
    c += highlightAt(uv + vec2(spread.x, 0.0)) * 0.15;
    c += highlightAt(uv - vec2(spread.x, 0.0)) * 0.15;
    c += highlightAt(uv + vec2(0.0, spread.y)) * 0.15;
    c += highlightAt(uv - vec2(0.0, spread.y)) * 0.15;
    return c;
}
vec3 fringed(vec2 uv, vec2 dir, vec2 spread) {
    if (u_chromatic == 0.0) return bright(uv, spread);
    return vec3(bright(uv + dir * u_chromatic, spread).r, bright(uv, spread).g, bright(uv - dir * u_chromatic, spread).b);
}

void main() {
    vec2 uv = vec2(1.0) - v_texCoord;
    vec2 toCentre = vec2(0.5) - uv;
    // The halo and colour fringe use the short side of the frame as their unit.
    float shortSidePixels = min(u_viewport.x, u_viewport.y);
    vec2 shortSide = shortSidePixels / u_viewport.xy;
    vec2 radial = toCentre / shortSide;
    vec2 direction = (radial / max(length(radial), 1e-5)) * shortSide;
    vec2 spread = 2.0 * u_viewport.zw;
    vec3 flare = vec3(0.0);
    for (int i = 0; i < 8; ++i) {
        // Overlapping volumes can blend between two ghost counts.
        float weight = clamp(u_ghosts - float(i), 0.0, 1.0);
        if (weight <= 0.0) break;
        float scale = 1.0 - u_dispersal * float(i);
        // An expanded ghost spreads its source over 1 / scale² as much screen area.
        // Without attenuation, a zero-scale ghost samples the central highlight across the entire frame.
        weight *= min(scale * scale, 1.0);
        if (weight <= 0.0) continue;
        vec2 at = vec2(0.5) - toCentre * scale;
        float edge = 1.0 - clamp(length(vec2(0.5) - at) / 0.7071, 0.0, 1.0);
        if (edge > 0.0) flare += fringed(at, direction, spread) * (edge * edge * edge * weight);
    }
    // Fade out a halo that collapses into the first ghost within the two-pixel highlight filter.
    float haloWeight = smoothstep(0.0, 2.0, u_haloWidth * shortSidePixels);
    if (haloWeight > 0.0) {
        vec2 haloDir = direction * u_haloWidth;
        vec2 at = uv + haloDir;
        float haloEdge = 1.0 - clamp(length(vec2(0.5) - at) / 0.7071, 0.0, 1.0);
        flare += fringed(at, direction, spread) * (pow(haloEdge, 4.0) * 2.0 * haloWeight);
    }
    fragColor = vec4(esFitHDRTarget(flare * u_tint.rgb * u_intensity), 1.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /** Extract the highlights from source texels before averaging them into the half-size texture. */
    createLensFlarePrefilter(): ShaderHandle {
        const source = `#pragma shader "PP LensFlare Prefilter"
#pragma version 300 es
#pragma domain PostProcess
#pragma highprecision
#pragma param u_threshold float default(1.2) range(0,8)
#pragma param u_passSize vec4 default(1,1,0,0) ui(hidden)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

${FLARE_HIGHLIGHT_GLSL}
${FIT_HDR_TARGET_GLSL}

vec3 flareTexel(ivec2 p) {
    return flareHighlight(texelFetch(u_texture, p, 0).rgb);
}

void main() {
    ivec2 size = textureSize(u_texture, 0);
    ivec2 target = ivec2(u_passSize.xy);
    ivec2 cell = clamp(ivec2(v_texCoord * vec2(target)), ivec2(0), target - 1);
    if (all(equal(size, target * 2))) {
        ivec2 p = cell * 2;
        vec3 sum = flareTexel(p) + flareTexel(p + ivec2(1, 0))
                 + flareTexel(p + ivec2(0, 1)) + flareTexel(p + ivec2(1, 1));
        fragColor = vec4(esFitHDRTarget(sum * 0.25), 1.0);
        return;
    }
    // Odd dimensions make the output footprint overlap partial source texels.
    vec2 span = vec2(size) / vec2(target);
    vec2 start = vec2(cell) * span;
    vec2 end = min(vec2(cell + 1) * span, vec2(size));
    ivec2 first = ivec2(floor(start));
    vec3 sum = vec3(0.0);
    float weight = 0.0;
    for (int y = 0; y < 4; ++y) for (int x = 0; x < 4; ++x) {
        ivec2 p = first + ivec2(x, y);
        vec2 base = vec2(p);
        vec2 overlap = max(min(end, base + 1.0) - max(start, base), vec2(0.0));
        float area = overlap.x * overlap.y;
        if (area > 0.0) {
            sum += flareTexel(p) * area;
            weight += area;
        }
    }
    fragColor = vec4(esFitHDRTarget(sum / max(weight, 1e-6)), 1.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /** Lay the flare over the picture it came from. */
    createLensFlareComposite(): ShaderHandle {
        const source = `#pragma shader "PP LensFlare Composite"
#pragma version 300 es
#pragma domain PostProcess
${ADDITIVE_SKY_LAYER_PARAMS}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
out vec4 fragColor;

${ADDITIVE_SKY_LAYER_GLSL}

void main() {
    vec4 surface;
    if (skipAdditiveSkySurface(v_texCoord, surface)) { fragColor = surface; return; }
    vec4 scene = texture(u_sceneTexture, v_texCoord);
    fragColor = compositeAdditiveSky(scene, surface, texture(u_texture, v_texCoord).rgb);
}
#pragma end

`;
        return Material.compileShader(source);
    },
};
