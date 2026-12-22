// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    basic.ts
 * @brief   The shader sources of the colour, lens, edge and anti-aliasing effects, installed by a package that uses one of them.
 */
import type { ShaderHandle } from '../../render/material';
import { Material } from '../../render/material';
import { linearColorSpace } from '../../ecs/env';
import { noteLinearGrade, registerEffectSources, registerComputeSource } from '../effectSources';
import { stageShaderSource, viewTransformShaderSource, type EffectStage, type FinishPart } from '../effectStage';
import { SHARPEN_TAP_COLOR, SHARPEN_WGSL } from '../computeEffects';
import { lensEffects } from '../lensEffects';
import { ADDITIVE_SKY_LAYER_GLSL, SKY_GEOMETRY_PASS_PARAMS, SSAO_GLSL, GBUFFER_GLSL, sceneCoverageGlsl, SCENE_ALPHA_COVERAGE_PARAM } from './shared';

/** Extract light before filtering it into the half-size bloom target. */
function bloomPrefilterSource(quick: boolean): string {
    return `#pragma shader "PP Bloom Prefilter${quick ? ' Quick' : ''}"
#pragma version 300 es
#pragma domain PostProcess
#pragma highprecision
#pragma lightonly
#pragma param u_threshold float default(0.4) range(0,2)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

void main() {
${quick ? `    // Four filtered taps cover the same four texels a side: each is a block of them already averaged.
    vec2 texel = 1.0 / vec2(textureSize(u_texture, 0));
    float knee = max(u_threshold * 0.5, 1e-4);
    vec3 sum = vec3(0.0);
    float weights = 0.0;
    for (int i = 0; i < 4; ++i) {
        vec3 radiance = texture(u_texture, v_texCoord + (vec2(float(i & 1), float(i >> 1)) * 2.0 - 1.0) * texel).rgb;
        if (!all(lessThanEqual(abs(radiance), vec3(65504.0)))) radiance = vec3(0.0);
        radiance = max(radiance, vec3(0.0));
        float weight = 1.0 / (1.0 + dot(radiance, vec3(0.2126, 0.7152, 0.0722)));
        float peak = max(radiance.r, max(radiance.g, radiance.b));
        float soft = clamp(peak - u_threshold + knee, 0.0, 2.0 * knee);
        float bright = max(soft * soft / (4.0 * knee), peak - u_threshold);
        sum += radiance * (weight * bright / max(peak, 1e-5));
        weights += weight;
    }
` : `    ivec2 size = textureSize(u_texture, 0);
    vec2 centre = v_texCoord * vec2(size) - 0.5;
    ivec2 first = ivec2(floor(centre)) - 1;
    float knee = max(u_threshold * 0.5, 1e-4);
    vec3 sum = vec3(0.0);
    float weights = 0.0;
    // The two-texel tent has four taps per axis. Fractional centres support odd viewport sizes.
    for (int y = 0; y < 4; ++y) {
        for (int x = 0; x < 4; ++x) {
            ivec2 p = first + ivec2(x, y);
            vec2 tent = max(vec2(2.0) - abs(vec2(p) - centre), vec2(0.0));
            vec3 radiance = texelFetch(u_texture, clamp(p, ivec2(0), size - 1), 0).rgb;
            // Non-finite radiance cannot seed bloom. Karis weighting limits isolated HDR spikes.
            if (!all(lessThanEqual(abs(radiance), vec3(65504.0)))) radiance = vec3(0.0);
            radiance = clamp(radiance, vec3(0.0), vec3(65000.0));
            float weight = tent.x * tent.y / (1.0 + dot(radiance, vec3(0.2126, 0.7152, 0.0722)));
            float peak = max(radiance.r, max(radiance.g, radiance.b));
            float soft = clamp(peak - u_threshold + knee, 0.0, 2.0 * knee);
            float bright = max(soft * soft / (4.0 * knee), peak - u_threshold);
            sum += radiance * (weight * bright / max(peak, 1e-5));
            weights += weight;
        }
    }
`}    fragColor = vec4(sum / weights, 1.0);
}
#pragma end

`;
}

/** Downsample the extracted light through thirteen taps, with half the weight in the central box. */
function bloomDownSource(name: string): string {
    return `#pragma shader "${name}"
#pragma version 300 es
#pragma domain PostProcess
#pragma highprecision
#pragma lightonly
#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

vec3 tap(vec2 uv) {
    return clamp(texture(u_texture, uv).rgb, vec3(0.0), vec3(65000.0));
}

void main() {
    vec2 ts = 1.0 / vec2(textureSize(u_texture, 0));
    vec2 uv = v_texCoord;
    vec3 a = tap(uv + ts * vec2(-2.0, 2.0)), b = tap(uv + ts * vec2(0.0, 2.0)), cc = tap(uv + ts * vec2(2.0, 2.0));
    vec3 d = tap(uv + ts * vec2(-2.0, 0.0)), e = tap(uv), f = tap(uv + ts * vec2(2.0, 0.0));
    vec3 g = tap(uv + ts * vec2(-2.0, -2.0)), h = tap(uv + ts * vec2(0.0, -2.0)), i = tap(uv + ts * vec2(2.0, -2.0));
    vec3 j = tap(uv + ts * vec2(-1.0, 1.0)), k = tap(uv + ts * vec2(1.0, 1.0));
    vec3 l = tap(uv + ts * vec2(-1.0, -1.0)), m = tap(uv + ts * vec2(1.0, -1.0));
    vec3 inner = (j + k + l + m) * 0.25;
    vec3 tl = (a + b + d + e) * 0.25, tr = (b + cc + e + f) * 0.25;
    vec3 bl = (d + e + g + h) * 0.25, br = (e + f + h + i) * 0.25;
    vec3 c = inner * 0.5 + (tl + tr + bl + br) * 0.125;
    fragColor = vec4(c, 1.0);
}
#pragma end

`;
}

/**
 * An upsample of bloom's pyramid: the smaller level (the chain's input) through a 3x3 tent of its own texels, mixed with
 * `from`, the level of this size the way down wrote. Lower radii also reduce the weight of the coarser levels:
 * those levels already cover many screen pixels even with a tight tent. At radius 1 the usual 0.6 weight is kept.
 */
function bloomUpSource(name: string, from: string): string {
    const tex = `u_pass_${from}`;
    const top = from === 'bloom_prefilter';
    return `#pragma shader "${name}"
#pragma version 300 es
#pragma domain PostProcess
#pragma highprecision
#pragma lightonly
#pragma param u_radius float default(1) range(0.5,5)
${top ? '#pragma param u_share float default(1) ui(hidden)\n' : ''}#pragma param ${tex} texture default(black)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

void main() {
    float radius = max(u_radius, 0.25);
    vec2 ts = radius / vec2(textureSize(u_texture, 0));
    vec2 uv = v_texCoord;
    vec3 wide = texture(u_texture, uv).rgb * 4.0
        + (texture(u_texture, uv + vec2(ts.x, 0.0)).rgb + texture(u_texture, uv - vec2(ts.x, 0.0)).rgb
         + texture(u_texture, uv + vec2(0.0, ts.y)).rgb + texture(u_texture, uv - vec2(0.0, ts.y)).rgb) * 2.0
        + texture(u_texture, uv + ts).rgb + texture(u_texture, uv - ts).rgb
        + texture(u_texture, uv + vec2(ts.x, -ts.y)).rgb + texture(u_texture, uv + vec2(-ts.x, ts.y)).rgb;
    wide *= 1.0 / 16.0;
    vec3 near = texture(${tex}, uv).rgb;
    float scatter = min(0.6 * radius, min(0.5 + 0.1 * radius, 0.75));
${top ? `    // Drawn smaller (bloomResolution), the pyramid begins lower down: what the levels above it would have held is this one's.
    scatter = pow(scatter, 1.0 - log2(u_share));
` : ''}    fragColor = vec4(mix(near, wide, scatter), 1.0);
}
#pragma end

`;
}

// Compare a plane's second difference: a slope changes depth across pixels, but only a depth step
// makes one side farther without making the other side nearer. Perspective planes are affine in reciprocal depth.
const OUTLINE_DEPTH_GLSL = `float outlineDepthEdge(ivec2 here, ivec2 size, int radius, float depth) {
    vec4 around = vec4(depthAt(here - ivec2(radius, 0), size), depthAt(here + ivec2(radius, 0), size),
                       depthAt(here - ivec2(0, radius), size), depthAt(here + ivec2(0, radius), size));
    if (any(greaterThanEqual(around, vec4(1.0)))) return 1.0;

    vec4 delta;
    if (u_perspectiveClipPlanes.z > 0.5) {
        delta = vec4(screenDepthDelta(around.x, depth), screenDepthDelta(around.y, depth),
                     screenDepthDelta(around.z, depth), screenDepthDelta(around.w, depth));
    } else {
        // For perspective, (1 - depth) + near / (far - near) is proportional to reciprocal view depth.
        // Orthographic depth is already affine, and its camera plane is at the middle of the depth range.
        float nearPlane = u_perspectiveClipPlanes.x;
        float farPlane = u_perspectiveClipPlanes.y;
        float scale = u_camera.w > 0.5 ? 1.0 - depth + nearPlane / max(farPlane - nearPlane, 1e-6) : abs(depth - 0.5);
        delta = (around - depth) / max(scale, 1e-6);
    }
    return 0.5 * max(delta.x + delta.y, delta.z + delta.w);
}`;

export const basicEffects = {
    createLutGrade(): ShaderHandle {
        // True LUT color grading: a 2D-packed 32^3 LUT (1024x32 — 32 slices of
        // 32x32 laid out along X; slice index = blue). Sampled twice around the
        // blue coordinate and mixed, giving trilinear grading from a 2D texture.
        return Material.compileShader(stageShaderSource('PP LUT Grade', {
            params: [
                '#pragma param u_intensity float default(1) range(0,1)',
                '#pragma param u_lut texture default(white) texel(data)',
            ],
            fn: 'esLutGrade',
            separatesSky: true,
            glsl: `vec3 sampleLut(vec3 c) {
    const float size = 32.0;
    float b = clamp(c.b, 0.0, 1.0) * (size - 1.0);
    float slice0 = floor(b);
    float slice1 = min(slice0 + 1.0, size - 1.0);
    float u = (clamp(c.r, 0.0, 1.0) * (size - 1.0) + 0.5) / (size * size);
    float v = (clamp(c.g, 0.0, 1.0) * (size - 1.0) + 0.5) / size;
    // UV jumps between slices. Screen-space derivatives would let anisotropic
    // or mip filtering blend unrelated colors across the slice boundary.
    vec3 a = textureLod(u_lut, vec2(u + slice0 / size, v), 0.0).rgb;
    vec3 d = textureLod(u_lut, vec2(u + slice1 / size, v), 0.0).rgb;
    return mix(a, d, b - slice0);
}

vec4 esLutGrade(vec4 color, vec2 at) {
    // The fallback texture is not a LUT. Leave the picture alone until the table is ready.
    if (textureSize(u_lut, 0) != ivec2(1024, 32)) return color;
    float headroom = 1.0;
#ifdef ES_LINEAR
    // Fit HDR colours into the cube for the lookup, then restore their exposure.
    headroom = max(1.0, max(color.r, max(color.g, color.b)));
#endif
    vec3 graded = sampleLut(color.rgb / headroom) * headroom;
    return vec4(mix(color.rgb, graded, u_intensity), color.a);
}`,
        }));
    },
    createBlur(): ShaderHandle {
        const source = `#pragma shader "PP Blur"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_intensity float default(2) range(0,20)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

void main() {
    vec2 texelSize = u_viewport.zw;
    float offset = u_intensity;

    vec4 color = vec4(0.0);
    color += texture(u_texture, v_texCoord + vec2(-offset, -offset) * texelSize) * 0.0625;
    color += texture(u_texture, v_texCoord + vec2( 0.0,   -offset) * texelSize) * 0.125;
    color += texture(u_texture, v_texCoord + vec2( offset, -offset) * texelSize) * 0.0625;
    color += texture(u_texture, v_texCoord + vec2(-offset,  0.0)   * texelSize) * 0.125;
    color += texture(u_texture, v_texCoord)                                     * 0.25;
    color += texture(u_texture, v_texCoord + vec2( offset,  0.0)   * texelSize) * 0.125;
    color += texture(u_texture, v_texCoord + vec2(-offset,  offset) * texelSize) * 0.0625;
    color += texture(u_texture, v_texCoord + vec2( 0.0,    offset) * texelSize) * 0.125;
    color += texture(u_texture, v_texCoord + vec2( offset,  offset) * texelSize) * 0.0625;

    fragColor = color;
}
#pragma end

`;
        return Material.compileShader(source);
    },
    vignetteStage(): EffectStage {
        return {
            params: [
                '#pragma param u_intensity float default(0.6) range(0,1)',
                '#pragma param u_softness float default(0.5) range(0,1)',
                '#pragma param u_radius float default(1) range(0.05,2)',
                '#pragma param u_roundness float default(0) range(0,1)',
            ],
            fn: 'esVignette',
            separatesSky: true,
            gain: 'esVignetteGain',
            glsl: `float esVignetteGain(vec2 at) {
    vec2 uv = at * 2.0 - 1.0;
    vec2 round = vec2(u_viewport.x / max(u_viewport.y, 1.0), 1.0);
    float dist = mix(length(uv), length(uv * round) / length(round), u_roundness);
    float vig = 1.0 - smoothstep(u_radius - u_softness, u_radius, dist);
    return mix(1.0, vig, u_intensity);
}

vec4 esVignette(vec4 color, vec2 at) {
    return vec4(color.rgb * esVignetteGain(at), color.a);
}`,
        };
    },
    createVignette(): ShaderHandle {
        return Material.compileShader(stageShaderSource('PP Vignette', basicEffects.vignetteStage()));
    },
    createGrayscale(): ShaderHandle {
        return Material.compileShader(stageShaderSource('PP Grayscale', {
            params: ['#pragma param u_intensity float default(1) range(0,1)'],
            fn: 'esGrayscale',
            separatesSky: true,
            glsl: `vec4 esGrayscale(vec4 color, vec2 at) {
    float gray = dot(color.rgb, vec3(0.299, 0.587, 0.114));
    return vec4(mix(color.rgb, vec3(gray), u_intensity), color.a);
}`,
        }));
    },
    createBloomExtract(): ShaderHandle {
        const source = `#pragma shader "PP Bloom Extract"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_threshold float default(0.4) range(0,2)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

void main() {
    vec4 color = texture(u_texture, v_texCoord);
    float brightness = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
    float knee = u_threshold * 0.5;
    float soft = brightness - u_threshold + knee;
    soft = clamp(soft, 0.0, 2.0 * knee);
    soft = soft * soft / (4.0 * knee + 0.00001);
    float contrib = max(soft, brightness - u_threshold);
    contrib /= max(brightness, 0.00001);
    fragColor = vec4(color.rgb * contrib, 1.0);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createBloomKawase(iteration: number): ShaderHandle {
        const d = `(${iteration.toFixed(1)} + 0.5)`;
        const source = `#pragma shader "PP Bloom Kawase ${iteration.toFixed(0)}"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_radius float default(1) range(0.5,5)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

void main() {
    float d = ${d} * max(u_radius, 0.5);
    vec2 ts = u_viewport.zw;
    fragColor = (
        texture(u_texture, v_texCoord + vec2(-d, -d) * ts) +
        texture(u_texture, v_texCoord + vec2( d, -d) * ts) +
        texture(u_texture, v_texCoord + vec2(-d,  d) * ts) +
        texture(u_texture, v_texCoord + vec2( d,  d) * ts)
    ) * 0.25;
}
#pragma end

`;
        return Material.compileShader(source);
    },
    /** Extracts over-range light per pixel and filters it into the first level of the pyramid. */
    /** @p quick: four filtered taps of the picture instead of sixteen texels (postOnePass). */
    createBloomPrefilter(quick = false): ShaderHandle {
        return Material.compileShader(bloomPrefilterSource(quick));
    },
    /** One step down the pyramid, with thirteen filtered taps at a quarter of the previous level's texels. */
    createBloomDown(level: number): ShaderHandle {
        return Material.compileShader(bloomDownSource(`PP Bloom Down ${level}`));
    },
    /**
     * One step up: the smaller level through a 3x3 tent, mixed with the level of this size that the way down left.
     * The mix keeps the energy (its weights sum to one) and Radius tips it toward the wide levels.
     */
    createBloomUp(level: number, from: string): ShaderHandle {
        return Material.compileShader(bloomUpSource(`PP Bloom Up ${level}`, from));
    },
    /** What the composite adds, read with one filtered tap: the pyramid's last step up has been through the tent already. */
    bloomFinish(): FinishPart {
        return {
            kind: 'add',
            params: ['#pragma param u_intensity float default(1.5) range(0,5)'],
            fn: 'esBloomLight',
            glsl: `vec3 esBloomLight(vec2 at) {
    return texture(u_texture, at).rgb * u_intensity;
}`,
        };
    },
    createBloomComposite(): ShaderHandle {
        const source = `#pragma shader "PP Bloom Composite"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_intensity float default(1.5) range(0,5)
${SKY_GEOMETRY_PASS_PARAMS}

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
    vec2 ts = 1.0 / vec2(textureSize(u_texture, 0));
    vec3 blur = texture(u_texture, v_texCoord).rgb * 4.0
        + (texture(u_texture, v_texCoord + vec2(ts.x, 0.0)).rgb + texture(u_texture, v_texCoord - vec2(ts.x, 0.0)).rgb
         + texture(u_texture, v_texCoord + vec2(0.0, ts.y)).rgb + texture(u_texture, v_texCoord - vec2(0.0, ts.y)).rgb) * 2.0
        + texture(u_texture, v_texCoord + ts).rgb + texture(u_texture, v_texCoord - ts).rgb
        + texture(u_texture, v_texCoord + vec2(ts.x, -ts.y)).rgb + texture(u_texture, v_texCoord + vec2(-ts.x, ts.y)).rgb;
    vec4 scene = texture(u_sceneTexture, v_texCoord);
    fragColor = compositeAdditiveSky(scene, surface, blur * (u_intensity / 16.0));
}
#pragma end

`;
        return Material.compileShader(source);
    },
    colorGradeStage(): EffectStage {
        // Contrast about mid-grey, which is 0.5 of a gamma-encoded picture and 0.18 of a linear one. Linear light gets a power curve about it, as
        // a straight line through 0.18 sends what is dark to black: at 1.4 everything under 0.05, the whole of a night scene.
        const linear = linearColorSpace();
        const contrastGlsl = linear
            ? `if (u_contrast <= 0.0) {
        c = vec3(0.18);
    } else {
        c = 0.18 * pow(max(c, vec3(0.0)) / 0.18, vec3(u_contrast));
    }`
            : 'c = (c - 0.5) * u_contrast + 0.5;';
        const curveGlsl = linear
            ? 'c += u_curve * (cc * cc * (3.0 - 2.0 * cc) - cc);'
            : 'c = mix(c, cc * cc * (3.0 - 2.0 * cc), u_curve);';
        const graded = linear ? 'max(c, vec3(0.0))' : 'clamp(c, 0.0, 1.0)';
        return {
            params: [
                '#pragma param u_exposure float default(0) range(-3,3)',
                '#pragma param u_contrast float default(1) range(0,2)',
                '#pragma param u_saturation float default(1) range(0,2)',
                '#pragma param u_temperature float default(0) range(-1,1)',
                '#pragma param u_tint float default(0) range(-1,1)',
                '#pragma param u_shadowTint color default(1,1,1,1)',
                '#pragma param u_highlightTint color default(1,1,1,1)',
                '#pragma param u_toneLow float default(0.03) range(0,1)',
                '#pragma param u_toneHigh float default(0.55) range(0,1)',
                '#pragma param u_curve float default(0) range(0,1)',
                '#pragma param u_lift color default(0,0,0,1)',
                '#pragma param u_gain float default(1) range(0,4)',
                '#pragma param u_offset float default(0) range(-0.5,0.5)',
            ],
            rendererParams: [SCENE_ALPHA_COVERAGE_PARAM],
            fn: 'esColorGrade',
            separatesSky: true,
            // More saturation, or an offset under black, takes a channel to nothing between two of the table's colours.
            colour: ({ floatUniforms: f }) => (f.get('u_saturation') ?? 1) <= 1.05 && (f.get('u_offset') ?? 0) >= -0.02,
            power: ({ floatUniforms: f, vec4Uniforms: v }) => {
                const is = (name: string, value: number): boolean => { const c = v.get(name); return !c || (c.x === value && c.y === value && c.z === value); };
                return !f.get('u_curve') && !f.get('u_offset') && (f.get('u_contrast') ?? 1) > 0.01
                    && is('u_lift', 0) && is('u_shadowTint', 1) && is('u_highlightTint', 1) ? 'u_contrast' : null;
            },
            glsl: `vec4 esColorGrade(vec4 src, vec2 at) {
    // Grade the covered surface and premultiply again for the sky composite.
    // Preserve empty pixels and additive light when there is no surface to grade.
    float coverage = ${sceneCoverageGlsl('src.a')};
    if (coverage <= 0.0) return src;
    vec3 c = src.rgb / coverage;

    // Exposure (stops): 2^EV.
    c *= exp2(u_exposure);

    // White balance: warm/cool on R/B, green/magenta on G. Identity at 0.
    c.r *= 1.0 + u_temperature * 0.2;
    c.b *= 1.0 - u_temperature * 0.2;
    c.g *= 1.0 + u_tint * 0.2;

    // Contrast about mid-grey.
    ${contrastGlsl}

    // Split toning: what is dark is multiplied by the shadow tint and what is bright by the highlight tint, blended by luma between
    // Tone Low and Tone High. White is no change. Meant for the picture after Tonemap, where 0 to 1 is what the display shows.
    float tone = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c *= mix(u_shadowTint.rgb, u_highlightTint.rgb, smoothstep(u_toneLow, max(u_toneHigh, u_toneLow + 1e-4), tone));

    // S-curve: the smoothstep about the picture's range, so shadows sink and highlights lift; Curve is how much of it.
    vec3 cc = clamp(c, 0.0, 1.0);
    ${curveGlsl}

    // Gain and offset (a grade's slope and offset): every tone times the gain, then the offset added. An offset under zero sinks the
    // blacks, and what is darker than it is black; a contrast written as a line through 0.5 is a gain and an offset under zero.
    c = c * u_gain + u_offset;

    // Lift: a tinted black level, added to everything (a tenth of the colour, so a small lift is a usable colour).
    c += u_lift.rgb * 0.1;

    // Saturation about Rec.709 luma.
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(luma), c, u_saturation);

    // Linear scene highlights continue to the later passes and the output transform.
    return vec4(${graded} * coverage, src.a);
}`,
        };
    },
    createColorGrade(): ShaderHandle {
        const shader = Material.compileShader(stageShaderSource('PP Color Grade', basicEffects.colorGradeStage()));
        if (linearColorSpace()) noteLinearGrade(shader);
        return shader;
    },
    highlightCompressionStage(): EffectStage {
        return {
            params: [
                '#pragma param u_intensity float default(0.6) range(0,4)',
                '#pragma param u_threshold float default(0.8) range(0,8)',
                '#pragma param u_reinhard float default(0) range(0,1)',
            ],
            fn: 'esHighlightCompression',
            separatesSky: true,
            glsl: `vec4 esHighlightCompression(vec4 src, vec2 at) {
#ifdef ES_LINEAR
    float peak = max(src.r, max(src.g, src.b));
    if (u_intensity <= 0.0 || peak <= u_threshold) return src;
    float excess = peak - u_threshold;
    float x = u_intensity * excess;
    // Reinhard on the excess tends to threshold + 1 / strength. Both
    // curves have unit slope at the knee and leave darker colours alone.
    float scale = 1.0 / (1.0 + x);
    if (u_reinhard < 1.0) {
        float logScale = x < 1e-3 ? 1.0 - 0.5 * x : log(1.0 + x) / x;
        scale = mix(logScale, scale, max(0.0, u_reinhard));
    }
    float compressed = u_threshold + excess * scale;
    return vec4(src.rgb * (compressed / peak), src.a);
#else
    return src;
#endif
}`,
        };
    },
    createHighlightCompression(): ShaderHandle {
        return Material.compileShader(stageShaderSource('PP Highlight Compression', basicEffects.highlightCompressionStage()));
    },
    createChromaticAberration(): ShaderHandle {
        const source = `#pragma shader "PP Chromatic Aberration"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_intensity float default(3) range(0,20)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

void main() {
    vec2 offset = u_intensity * u_viewport.zw;
    float r = texture(u_texture, v_texCoord + offset).r;
    float g = texture(u_texture, v_texCoord).g;
    float b = texture(u_texture, v_texCoord - offset).b;
    float a = texture(u_texture, v_texCoord).a;
    fragColor = vec4(r, g, b, a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createTonemap(): ShaderHandle {
        // The manual tonemap: acesFilmic(), as every fragment stage has it, with an exposure. Carry this OR setOutputTransform: the
        // curve is not idempotent. u_curve 1 is Hill's fit of the RRT and ODT (three.js's ACES Filmic): channels mixed first, a deeper toe.
        return Material.compileShader(viewTransformShaderSource('PP Tonemap', [
            '#pragma param u_exposure float default(0) range(-3,3)',
            '#pragma param u_curve float default(0) range(0,1)',
        ], `vec3 acesFitted(vec3 x) {
    const mat3 toCurve = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
    const mat3 fromCurve = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
    vec3 v = toCurve * max(x, vec3(0.0));
    v = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
    return clamp(fromCurve * v, 0.0, 1.0);
}

vec3 esViewTransform(vec3 c) {
    c *= exp2(u_exposure);
    return u_curve > 0.5 ? acesFitted(c) : acesFilmic(c);
}`));
    },
    /** createFxaa's filter on the picture alone. A pixel with no edge about it is left after its five taps. */
    fxaaFinish(): FinishPart {
        // The four corners and the pixel, a value each to tell an edge by. A wall's own grain is no edge: under an eighth of the display's
        // range between them (a quarter in linear light), or a step too dark to see, the pixel is left as sharp as it was drawn.
        const filter = (declares: string, value: (texel: string) => string, luma: (colour: string) => string): string => `vec4 esFxaa(vec2 at) {
#ifdef ES_LINEAR
    const mediump vec2 edge = vec2(0.25, 1.0 / 512.0);
#else
    const mediump vec2 edge = vec2(0.125, 1.0 / 32.0);
#endif
    highp vec2 inv = 1.0 / vec2(textureSize(esBase, 0));
    mediump vec4 m = textureLod(esBase, at, 0.0);
${declares}    mediump float lM = ${value('m')}, lNW = ${value('nw')}, lNE = ${value('ne')}, lSW = ${value('sw')}, lSE = ${value('se')};
    mediump float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
    mediump float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
    if (lMax - lMin <= max(lMax * edge.x, edge.y)) return m;
    // Half floats run out on the sun's own disc.
    highp vec4 c = min(vec4(lNW, lNE, lSW, lSE), vec4(16000.0));
    highp vec2 dir = vec2((c.z + c.w) - (c.x + c.y), (c.x + c.z) - (c.y + c.w));
    highp float reduce = max((c.x + c.y + c.z + c.w) * 0.03125, 1.0 / 128.0);
    dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), vec2(-8.0), vec2(8.0)) * inv;
    mediump vec4 near = 0.5 * (textureLod(esBase, at - dir / 6.0, 0.0) + textureLod(esBase, at + dir / 6.0, 0.0));
    mediump vec4 wide = 0.5 * near + 0.25 * (textureLod(esBase, at - dir * 0.5, 0.0) + textureLod(esBase, at + dir * 0.5, 0.0));
    mediump float lWide = ${luma('wide')};
    return mix(m, lWide < lMin || lWide > lMax ? near : wide, clamp(u_intensity, 0.0, 1.0));
}`;
        const corner = (x: number, y: number): string => `textureLod(esBase, at + vec2(${x.toFixed(1)}, ${y.toFixed(1)}) * inv, 0.0)`;
        const corners: Record<string, string> = { nw: corner(-1, -1), ne: corner(1, -1), sw: corner(-1, 1), se: corner(1, 1) };
        // Red and green are nearly all of what the eye sees an edge by, and half the arithmetic.
        const shownLuma = (texel: string): string => `esEdgeLuma(${texel}.rg)`;
        return {
            kind: 'read',
            params: ['#pragma param u_intensity float default(1) range(0,1)'],
            fn: 'esFxaa',
            glsl: filter(`${Object.entries(corners).map(([name, texel]) => `    vec4 ${name} = ${texel};\n`).join('')}    // Coverage shows a black silhouette before the background is composed.
    float minAlpha = min(m.a, min(min(nw.a, ne.a), min(sw.a, se.a)));
    float maxAlpha = max(m.a, max(max(nw.a, ne.a), max(sw.a, se.a)));
    vec4 guide = maxAlpha - minAlpha >= 1.0 / 255.0 ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(0.299, 0.587, 0.114, 0.0);
`, (texel) => `dot(${texel}, guide)`, (colour) => `dot(${colour}, guide)`),
            shown: `mediump float esEdgeLuma(mediump vec2 c) {
    return c.x * 0.299 + c.y * 0.587;
}

${filter('', (texel) => shownLuma(corners[texel] ?? texel), shownLuma)}`,
        };
    },
    createFxaa(): ShaderHandle {
        // Luma-based FXAA (Lottes' classic edge-directed blur). Reads only the
        // built-in u_texture/u_viewport; u_intensity blends the AA result back
        // toward the original so 0 is an exact no-op.
        const source = `#pragma shader "PP FXAA"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_intensity float default(1) range(0,1)
${SKY_GEOMETRY_PASS_PARAMS}
#pragma param u_skyInputOnlyForGeometry float default(1) ui(hidden)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

const float REDUCE_MIN = 1.0 / 128.0;
const float REDUCE_MUL = 1.0 / 8.0;
const float SPAN_MAX = 8.0;

vec4 fxaaPair(sampler2D source, vec2 at, vec2 dir, vec2 offsets) {
    return 0.5 * (texture(source, at + dir * offsets.x) + texture(source, at + dir * offsets.y));
}

void main() {
    vec2 inv = u_viewport.zw;
    vec4 srcM = texture(u_texture, v_texCoord);
    vec4 nw = texture(u_texture, v_texCoord + vec2(-1.0, -1.0) * inv);
    vec4 ne = texture(u_texture, v_texCoord + vec2( 1.0, -1.0) * inv);
    vec4 sw = texture(u_texture, v_texCoord + vec2(-1.0,  1.0) * inv);
    vec4 se = texture(u_texture, v_texCoord + vec2( 1.0,  1.0) * inv);

    // Coverage makes even black silhouettes visible before the background is composed.
    float minAlpha = min(srcM.a, min(min(nw.a, ne.a), min(sw.a, se.a)));
    float maxAlpha = max(srcM.a, max(max(nw.a, ne.a), max(sw.a, se.a)));
    vec4 guide = maxAlpha - minAlpha >= 1.0 / 255.0 ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(0.299, 0.587, 0.114, 0.0);
    float lM = dot(srcM, guide);
    float lNW = dot(nw, guide), lNE = dot(ne, guide), lSW = dot(sw, guide), lSE = dot(se, guide);
    float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
    float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));

    vec2 dir;
    dir.x = -((lNW + lNE) - (lSW + lSE));
    dir.y =  ((lNW + lSW) - (lNE + lSE));
    float reduce = max((lNW + lNE + lSW + lSE) * 0.25 * REDUCE_MUL, REDUCE_MIN);
    float rcpMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
    dir = clamp(dir * rcpMin, vec2(-SPAN_MAX), vec2(SPAN_MAX)) * inv;

    vec2 nearOffsets = vec2(1.0 / 3.0 - 0.5, 2.0 / 3.0 - 0.5), endOffsets = vec2(-0.5, 0.5);
    vec4 nearTaps = fxaaPair(u_texture, v_texCoord, dir, nearOffsets);
    vec4 wideTaps = 0.5 * (nearTaps + fxaaPair(u_texture, v_texCoord, dir, endOffsets));
    float wideGuide = dot(wideTaps, guide);
    bool useNear = wideGuide < lMin || wideGuide > lMax;
    float strength = clamp(u_intensity, 0.0, 1.0);
    if (u_skyGeometryOnly > 0.5) {
        // Use the combined image's edge decision for both premultiplied layers.
        vec4 surface = texture(u_skySource, v_texCoord);
        vec4 nearSurface = fxaaPair(u_skySource, v_texCoord, dir, nearOffsets);
        vec4 wideSurface = 0.5 * (nearSurface + fxaaPair(u_skySource, v_texCoord, dir, endOffsets));
        fragColor = mix(surface, useNear ? nearSurface : wideSurface, strength);
    } else {
        fragColor = mix(srcM, useNear ? nearTaps : wideTaps, strength);
    }
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createLensDistortion(): ShaderHandle {
        // Radial lens warp: u_strength > 0 barrels (bulge), < 0 pincushions;
        // u_zoom rescales to keep edges in frame. Identity at strength 0 / zoom 1
        // (sample uv == source uv). Out-of-source taps resolve to transparent
        const source = `#pragma shader "PP Lens Distortion"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_strength float default(0) range(-1,1)
#pragma param u_zoom float default(1) range(0.5,2)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

void main() {
    vec2 uv = v_texCoord * 2.0 - 1.0;
    float r2 = dot(uv, uv);
    vec2 warped = uv * (1.0 + u_strength * r2) / max(u_zoom, 0.0001);
    vec2 suv = warped * 0.5 + 0.5;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) {
        fragColor = vec4(0.0);
    } else {
        fragColor = texture(u_texture, suv);
    }
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createOutline(): ShaderHandle {
        // Ink-edge outline: Sobel edge detection on scene luma, darkening edge
        // pixels toward black — the classic full-screen 2D ink look.
        // u_intensity 0 is an exact no-op; u_threshold gates the edge magnitude
        const source = `#pragma shader "PP Outline"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_intensity float default(1) range(0,1)
#pragma param u_threshold float default(0.2) range(0,1)
#pragma param u_thickness float default(1) range(0.5,4)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

float lum(vec2 offset) {
    return dot(texture(u_texture, v_texCoord + offset).rgb, vec3(0.299, 0.587, 0.114));
}

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    vec2 px = vec2(u_thickness) / u_viewport.xy;
    float tl = lum(vec2(-px.x,  px.y));
    float tt = lum(vec2( 0.0,   px.y));
    float tr = lum(vec2( px.x,  px.y));
    float ll = lum(vec2(-px.x,  0.0));
    float rr = lum(vec2( px.x,  0.0));
    float bl = lum(vec2(-px.x, -px.y));
    float bb = lum(vec2( 0.0,  -px.y));
    float br = lum(vec2( px.x, -px.y));
    float gx = (tr + 2.0 * rr + br) - (tl + 2.0 * ll + bl);
    float gy = (tl + 2.0 * tt + tr) - (bl + 2.0 * bb + br);
    float edge = clamp((sqrt(gx * gx + gy * gy) - u_threshold) * 4.0, 0.0, 1.0);
    fragColor = vec4(mix(src.rgb, vec3(0.0), edge * u_intensity), src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createDepthOutline(): ShaderHandle {
        // Draw depth silhouettes in black, including where the two surfaces have the same colour.
        const source = `#pragma shader "PP Depth Outline"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_intensity float default(1) range(0,1)
#pragma param u_threshold float default(0.01) range(0.0005,0.2)
#pragma param u_thickness float default(1) range(1,4)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}
${OUTLINE_DEPTH_GLSL}

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 here = screenTexel(v_texCoord, size);
    float depth = depthAt(here, size);
    if (depth >= 1.0 || u_intensity <= 0.0) { fragColor = src; return; }

    int radius = int(max(u_thickness, 1.0));
    float edge = clamp((outlineDepthEdge(here, size, radius, depth) - u_threshold) * 20.0, 0.0, 1.0);
    fragColor = vec4(mix(src.rgb, vec3(0.0), edge * u_intensity), src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createEdgeOutline(): ShaderHandle {
        // The same silhouettes as depth outline, plus creases between pixels that wrote a surface normal.
        const source = `#pragma shader "PP Edge Outline"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_intensity float default(1) range(0,1)
#pragma param u_depthThreshold float default(0.01) range(0.0005,0.2)
#pragma param u_normalThreshold float default(0.4) range(0.02,1.5)
#pragma param u_thickness float default(1) range(1,4)
#pragma param u_lineColor color default(0,0,0,1)
#pragma gbuffer

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
uniform sampler2D u_gbuffer;
out vec4 fragColor;

${SSAO_GLSL}
${GBUFFER_GLSL}

${OUTLINE_DEPTH_GLSL}

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 here = screenTexel(v_texCoord, size);
    int step = int(max(u_thickness, 1.0));

    float depth = depthAt(here, size);
    if (depth >= 1.0 || u_intensity <= 0.0) { fragColor = src; return; }

    float silhouette = clamp((outlineDepthEdge(here, size, step, depth) - u_depthThreshold) * 20.0, 0.0, 1.0);
    float crease = 0.0;
    Surface mine = readSurface(here);
    if (mine.known) {
        ivec2 offsets[4] = ivec2[4](ivec2(-step, 0), ivec2(step, 0), ivec2(0, -step), ivec2(0, step));
        for (int i = 0; i < 4; ++i) {
            Surface other = readSurface(clamp(here + offsets[i], ivec2(0), size - ivec2(1)));
            if (other.known) crease = max(crease, 1.0 - dot(mine.normal, other.normal));
        }
    }
    float fold = clamp((crease - u_normalThreshold) * 8.0, 0.0, 1.0);
    float edge = max(silhouette, fold) * u_intensity * u_lineColor.a;
    fragColor = vec4(mix(src.rgb, u_lineColor.rgb, edge), src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    sharpenStage(): EffectStage {
        // Fragment form of the compute `sharpen`: unsharp against the 4-neighbour mean, clamped to the local range
        // widened by `u_limit`, on HDR values.
        return {
            params: [
                '#pragma param u_intensity float default(0.5) range(0,2)',
                '#pragma param u_limit float default(0.25) range(0,1)',
            ],
            fn: 'esSharpen',
            neighbours: true,
            glsl: `vec3 sharpenTap(vec4 c, vec4 tap) {${SHARPEN_TAP_COLOR}}

vec4 esSharpen(ivec2 p, ivec2 size) {
    vec4 c = esTap(p, size);
    vec3 n = sharpenTap(c, esTap(p + ivec2(0, -1), size));
    vec3 s = sharpenTap(c, esTap(p + ivec2(0, 1), size));
    vec3 w = sharpenTap(c, esTap(p + ivec2(-1, 0), size));
    vec3 e = sharpenTap(c, esTap(p + ivec2(1, 0), size));
    vec3 lo = min(min(min(n, s), min(w, e)), c.rgb);
    vec3 hi = max(max(max(n, s), max(w, e)), c.rgb);
    vec3 sharp = c.rgb + u_intensity * (4.0 * c.rgb - n - s - w - e);
    vec3 room = (hi - lo) * u_limit;
    sharp = clamp(sharp, lo - room, hi + room);
    return vec4(max(sharp, vec3(0.0)), c.a);
}`,
        };
    },
    createSharpen(): ShaderHandle {
        return Material.compileShader(stageShaderSource('PP Sharpen', basicEffects.sharpenStage()));
    },
    createPixelate(): ShaderHandle {
        // Snaps sampling to a grid of u_pixelSize-device-pixel blocks — the
        // canonical retro/mosaic 2D look. u_pixelSize <= 1 samples per-texel
        // (identity). Uses the injected u_viewport for block sizing.
        const source = `#pragma shader "PP Pixelate"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_pixelSize float default(4) range(1,64)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

void main() {
    vec2 blocks = u_viewport.xy / max(u_pixelSize, 1.0);
    vec2 uv = (floor(v_texCoord * blocks) + 0.5) / blocks;
    fragColor = texture(u_texture, uv);
}
#pragma end

`;
        return Material.compileShader(source);
    },
    createPalette(): ShaderHandle {
        // Every pixel becomes the nearest colour of a palette read from a strip image (one colour a pixel, up to 64), after an ordered dither
        // that spreads the choice between neighbouring colours so a gradient reads as a pattern and not a band. The nearest is found in sRGB,
        // the space a palette is authored in, with the weights of the "redmean" distance.
        const source = `#pragma shader "PP Palette"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_strength float default(1) range(0,1)
#pragma param u_dither float default(0.5) range(0,1)
#pragma param u_ditherScale float default(1) range(1,16)
#pragma param u_palette texture default(white) texel(data)

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

vec3 palToSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 palToLinear(vec3 c) { return mix(c / 12.92, pow((max(c, 0.0) + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bayer8(vec2 a) { return (bayer2(0.25 * a) * 0.25 + bayer2(0.5 * a)) * 0.25 + bayer2(a); }

void main() {
    vec4 src = texture(u_texture, v_texCoord);
    int n = min(textureSize(u_palette, 0).x, 64);
    if (n <= 1) { fragColor = src; return; }
    vec3 c = src.rgb;
#ifdef ES_LINEAR
    c = palToSrgb(c);
#endif
    vec2 px = floor(v_texCoord * u_viewport.xy / max(u_ditherScale, 1.0));
    vec3 aim = clamp(c + (bayer8(px) - 0.5) * u_dither * 0.25, 0.0, 1.0);
    vec3 best = c;
    float bestD = 1e9;
    for (int i = 0; i < n; i++) {
        vec3 p = texelFetch(u_palette, ivec2(i, 0), 0).rgb;
        vec3 d = aim - p;
        float m = (aim.r + p.r) * 0.5;
        float dist = (2.0 + m) * d.r * d.r + 4.0 * d.g * d.g + (3.0 - m) * d.b * d.b;
        if (dist < bestD) { bestD = dist; best = p; }
    }
    vec3 outc = mix(c, best, u_strength);
#ifdef ES_LINEAR
    outc = palToLinear(outc);
#endif
    fragColor = vec4(outc, src.a);
}
#pragma end

`;
        return Material.compileShader(source);
    },
};

export function registerBasicEffectSources(): void {
    registerComputeSource('sharpen', SHARPEN_WGSL);
    registerEffectSources('basic', basicEffects);
    registerEffectSources('lens', lensEffects);
}
