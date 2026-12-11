// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    customSky.ts
 * @brief   A sky a project writes itself, drawn behind the scene and, when it asks, lighting it.
 *
 * @details The author writes one function, the sky's radiance along a direction, in GLSL and WGSL. Around it this builds a
 *          post-process effect that draws it where nothing else was drawn, as Sky Atmosphere does, and that can draw the
 *          same function as a small panorama for the engine to read back: that panorama is made into the scene's
 *          environment (its diffuse light and its reflections) exactly as Sky Atmosphere's is, at most once a second. So a
 *          stylised sky lights the scene with the light it shows, under a real-time Sky Light.
 *
 *          The function is `skyRadiance(dir, sun, sunColor, env)`: `dir` and `sun` unit world directions (the sun is the
 *          first directional light, or straight up without one), `sunColor` that light's linear colour times intensity, and `env`
 *          1 while the panorama is drawn — when a sun disc should be left out, since the directional light is the sun's
 *          direct light there. It returns linear radiance, before exposure. The effect's own params are uniforms like any
 *          effect's: in GLSL by name, in WGSL as `mc.<name>`; the time is `u_time.x` / `tc.u_time.x`. In a perspective view
 *          `esSkyPixel` is the square root of the solid angle covered by a scene pixel, in radians.
 *
 *          A sky with clouds can shade the ground under them, as Sky Atmosphere's do: with `groundShadow` the author writes a
 *          second function, `skyShadow(world, sun)`, how much of the sun's light is left at a world position (1 is all of it).
 *          The engine draws it into the sun's cloud shadow map before the scene (see `CLOUD_SHADOW_PARAMS`), and the sun's light
 *          is dimmed by it where each surface is shaded: the sky's own light and a surface's emission are not.
 */

import type { ShaderHandle } from '../render/material';
import { Material } from '../render/material';
import { registerEffect, type EffectColorDef, type EffectUniformDef } from './effects';
import { CLOUD_SHADOW_PARAMS } from './cloudShadowParams';
import { FIT_HDR_COMPOSITE_GLSL, FIT_HDR_COMPOSITE_WGSL } from '../render/shaderLib';
import { SKY_SURFACE_GLSL, SKY_SURFACE_WGSL, VIEW_RAY_DIRECTION_GLSL, VIEW_RAY_DIRECTION_WGSL } from './sources/shared';
import type { BuiltinTexture } from './effects';

export interface SkyEffectSource {
    /** The effect's type, as a volume names it. */
    type: string;
    label: string;
    /** The sky's own float params. Brightness (`u_intensity`) and Light the Scene (`u_lightScene`) are added. */
    uniforms?: EffectUniformDef[];
    /** Colour params (vec4). */
    colors?: EffectColorDef[];
    /** Textures the sky brings itself (a noise table), by sampler name: GLSL `name`, WGSL `name` with `name_s`. */
    textures?: Record<string, () => BuiltinTexture>;
    /** GLSL declarations and `vec3 skyRadiance(vec3 dir, vec3 sun, vec3 sunColor, float env)`. */
    glsl: string;
    /** The same in WGSL: `fn skyRadiance(dir : vec3f, sun : vec3f, sunColor : vec3f, env : f32) -> vec3f`. */
    wgsl: string;
    /**
     * The sky shades the ground: the sources also hold `float skyShadow(vec3 world, vec3 sun)` and
     * `fn skyShadow(world : vec3f, sun : vec3f) -> f32`, what is left of the sun's light at a world position, 0 to 1.
     */
    groundShadow?: boolean;
    /**
     * Its light is added to a sky already drawn behind the scene (an environment's panorama), not only where nothing was drawn:
     * stars over a nebula.
     */
    over?: boolean;
    /**
     * The sky stands still between changes of its params: on a device whose quality level is below high it is drawn once into a
     * panorama (a strip a frame), and the sky pass reads that panorama instead of working the sky out for every pixel. Its params,
     * Brightness aside, are read when it is drawn; a change draws it again, and the sky is worked out as before until it is whole.
     */
    still?: boolean;
}

/** The sky types defined here: what the volumes look for, beside Sky Atmosphere, to light the scene. */
const skyTypes = new Map<string, boolean>();

export function isCustomSky(type: string): boolean {
    return skyTypes.has(type);
}

export function isCustomSkyOverlay(type: string): boolean {
    return skyTypes.get(type) === true;
}

/** The panorama's size: the light a sky sends is smooth. Equal to Sky Atmosphere's. */
export const CUSTOM_SKY_WIDTH = 64;
export const CUSTOM_SKY_HEIGHT = 32;
/** The panorama is stored as RGBM over this range (the environment's own reflection range). */
export const CUSTOM_SKY_RANGE = 8;

function pragmaLine(u: EffectUniformDef): string {
    return `#pragma param ${u.name} float default(${u.defaultValue}) range(${u.min},${u.max})`;
}

function colorPragma(c: EffectColorDef): string {
    const v = c.defaultValue;
    return `#pragma param ${c.name} color default(${v.r},${v.g},${v.b},${v.a})`;
}

const STILL_PARAMS = [
    '#pragma param u_skyStillOn float default(0) range(0,1)',
    '#pragma param u_skyStill texture default(black)',
];

const OVER_PARAMS = [
    '#pragma param u_sceneColor texture default(black)',
    '#pragma param u_backgroundSky float default(0) range(0,1)',
    '#pragma param u_skySource texture default(black)',
    '#pragma param u_hasSkySource float default(0) ui(hidden)',
    '#pragma param u_skyGeometryOnly float default(0) ui(hidden)',
];

/** The still panorama's texel for a direction, and the direction a texel stands for: u around from -Z, v down from the zenith. */
const STILL_MAP_GLSL = `vec2 esStillUv(vec3 d) {
    return vec2(atan(-d.x, d.z) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.31830989);
}
vec3 esStillDir(vec2 uv) {
    float phi = (uv.x - 0.5) * 6.28318531, theta = uv.y * 3.14159265, s = sin(theta);
    return vec3(-s * sin(phi), cos(theta), s * cos(phi));
}`;
const STILL_MAP_WGSL = `fn esStillUv(d : vec3f) -> vec2f {
    return vec2f(atan2(-d.x, d.z) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.31830989);
}
fn esStillDir(uv : vec2f) -> vec3f {
    let phi = (uv.x - 0.5) * 6.28318531;
    let theta = uv.y * 3.14159265;
    let s = sin(theta);
    return vec3f(-s * sin(phi), cos(theta), s * cos(phi));
}`;
const STILL_READ_GLSL = `${STILL_MAP_GLSL}
vec3 esStillRadiance(vec3 d) {
    vec4 c = textureLod(u_skyStill, esStillUv(d), 0.0);
    return c.rgb * c.a * ${CUSTOM_SKY_RANGE.toFixed(1)};
}`;
const STILL_READ_WGSL = `${STILL_MAP_WGSL}
fn esStillRadiance(d : vec3f) -> vec3f {
    let c = textureSampleLevel(u_skyStill, u_skyStill_s, esStillUv(d), 0.0);
    return c.rgb * c.a * ${CUSTOM_SKY_RANGE.toFixed(1)};
}`;

/**
 * The shader that draws a still sky into its panorama (skyStill.ts): the author's function for the direction a texel stands for, without
 * Brightness, as RGBM over the capture's range. The sun is `u_bakeA`, the panorama's size `u_bakeB`.
 */
export function skyStillBakeSource(src: SkyEffectSource): string {
    const params = [
        '#pragma param u_bakeA vec4 default(0,1,0,0)',
        '#pragma param u_bakeB vec4 default(2048,1024,0,0)',
        ...(src.uniforms ?? []).map(pragmaLine),
        ...(src.colors ?? []).map(colorPragma),
        ...Object.keys(src.textures ?? {}).map((name) => `#pragma param ${name} texture default(black)`),
    ].join('\n');
    const range = CUSTOM_SKY_RANGE.toFixed(1);
    return `#pragma shader "Sky ${src.label} Still"
#pragma version 300 es
#pragma domain PostProcess
#pragma highprecision
${params}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;

float esSkyPixel;

${src.glsl}

${STILL_MAP_GLSL}

void main() {
    esSkyPixel = 3.14159265 / u_bakeB.y;
    vec3 sun = normalize(u_bakeA.xyz);
    vec3 c = clamp(skyRadiance(esStillDir(gl_FragCoord.xy / u_bakeB.xy), sun, vec3(1.0), 0.0), vec3(0.0), vec3(${range}));
    float m = clamp(max(max(c.r, c.g), max(c.b, 1e-6)) / ${range}, 1.0 / 255.0, 1.0);
    m = ceil(m * 255.0) / 255.0;
    fragColor = vec4(c / (m * ${range}), m);
}
#pragma end

#pragma fragment wgsl
var<private> esSkyPixel : f32;

${src.wgsl}

${STILL_MAP_WGSL}

@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    esSkyPixel = 3.14159265 / mc.u_bakeB.y;
    let sun = normalize(mc.u_bakeA.xyz);
    let c = clamp(skyRadiance(esStillDir(v.pos.xy / mc.u_bakeB.xy), sun, vec3f(1.0), 0.0), vec3f(0.0), vec3f(${range}));
    var m = clamp(max(max(c.r, c.g), max(c.b, 1e-6)) / ${range}, 1.0 / 255.0, 1.0);
    m = ceil(m * 255.0) / 255.0;
    return vec4f(c / (m * ${range}), m);
}
#pragma end
`;
}

/** The shader that bakes each still sky, by its type: what skyStill.ts draws a panorama with. */
const stillSkies = new Map<string, () => ShaderHandle>();

export function stillSkyBake(type: string): (() => ShaderHandle) | undefined {
    return stillSkies.get(type);
}

/** The effect's shader: the author's function, drawn under the scene or, with u_skyCapture, as the panorama. */
export function skyEffectSource(src: SkyEffectSource): string {
    const params = [
        '#pragma param u_intensity float default(1) range(0,8)',
        '#pragma param u_lightScene float default(0) range(0,1)',
        '#pragma param u_skyCapture float default(0) range(0,1)',
        ...(src.groundShadow ? CLOUD_SHADOW_PARAMS : []),
        // A marker the engine reads (see Sky Atmosphere): the scene is cleared to nothing, so its alpha is its coverage.
        '#pragma param u_sceneCoverage float default(1) range(0,1)',
        '#pragma param u_sceneAlphaIsCoverage float default(0) ui(hidden)',
        ...(!src.over ? ['#pragma param u_skyLayers float default(1) ui(hidden)'] : []),
        ...(src.uniforms ?? []).map(pragmaLine),
        ...(src.colors ?? []).map(colorPragma),
        ...Object.keys(src.textures ?? {}).map((name) => `#pragma param ${name} texture default(black)`),
        ...(src.still ? STILL_PARAMS : []),
        ...(src.over ? OVER_PARAMS : []),
    ].join('\n');
    // The panorama's direction for a texel, in Panorama's own mapping (lightmap/panorama.ts). Its v runs down from the
    // zenith while the pass's uv runs up the target, on both backends, so v is 1 - uv.y; the readback lands rows
    // bottom-up and the reader turns them over.
    return `#pragma shader "Sky ${src.label}"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma lights
${params}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

float esSkyPixel;

${src.glsl}

${VIEW_RAY_DIRECTION_GLSL}
${SKY_SURFACE_GLSL}
${FIT_HDR_COMPOSITE_GLSL}

vec3 esSkyPanoramaDir(vec2 uv) {
    float phi = (uv.x - 0.5) * 6.28318531;
    float theta = (1.0 - uv.y) * 3.14159265;
    float s = sin(theta);
    return vec3(-s * sin(phi), cos(theta), s * cos(phi));
}

${src.still ? STILL_READ_GLSL : ''}
void main() {
    vec4 lightDir, lightColor;
    ivec2 tiles;
    findSun(lightDir, lightColor, tiles);
    vec3 sun = lightDir.w > 0.5 ? lightDir.xyz : vec3(0.0, 1.0, 0.0);
    vec3 sunColor = lightColor.rgb;
#ifndef ES_LINEAR
    sunColor = srgbToLinear(sunColor);
#endif
    sunColor *= lightColor.a;
${src.groundShadow ? `    if (u_cloudShadowPass > 0.5) {
        // A texel of the sun's cloud shadow map: a point on the ray through it, back in the world, and what of the sun is left there.
        // The pass covers the target, and this texel is found in the tile by the coordinates the sun's lookup reads it by.
        vec2 inTile = (v_texCoord - u_cloudShadowRect.xy) / u_cloudShadowRect.z;
        if (any(lessThan(inTile, vec2(0.0))) || any(greaterThan(inTile, vec2(1.0)))) discard;
        vec4 at = mat4(u_cloudShadowInv0, u_cloudShadowInv1, u_cloudShadowInv2, u_cloudShadowInv3) * vec4(inTile * 2.0 - 1.0, 0.5, 1.0);
        fragColor = vec4(1.0, 1.0, 1.0, clamp(skyShadow(at.xyz / at.w + u_renderOrigin.xyz, sun), 0.0, 1.0));
        return;
    }
` : ''}    if (u_skyCapture > 0.5) {
        esSkyPixel = 3.14159265 / ${CUSTOM_SKY_HEIGHT.toFixed(1)};
        vec3 c = clamp(skyRadiance(esSkyPanoramaDir(v_texCoord), sun, sunColor, 1.0) * u_intensity, vec3(0.0), vec3(${CUSTOM_SKY_RANGE.toFixed(1)}));
        float m = clamp(max(max(c.r, c.g), max(c.b, 1e-6)) / ${CUSTOM_SKY_RANGE.toFixed(1)}, 1.0 / 255.0, 1.0);
        m = ceil(m * 255.0) / 255.0;
        fragColor = vec4(c / (m * ${CUSTOM_SKY_RANGE.toFixed(1)}), m);
        return;
    }
${src.over ? `    // Add light to the sky alone. A following fog pass can still read the original surface layer.
    vec4 surface = u_hasSkySource > 0.5 ? texture(u_skySource, v_texCoord) : vec4(0.0);
    if (u_skyGeometryOnly > 0.5) { fragColor = surface; return; }
` : ''}    vec4 src = texture(u_sceneTexture, v_texCoord);
    ivec2 size = textureSize(u_sceneDepth, 0);
    float depth = texelFetch(u_sceneDepth, clamp(ivec2(v_texCoord * vec2(size)), ivec2(0), size - ivec2(1)), 0).r;
    float coverage = ${src.over ? 'u_hasSkySource > 0.5 ? surface.a : src.a' : 'src.a'};
    if (skySurface(ivec2(v_texCoord * vec2(size)), size, coverage, depth, true)) { fragColor = src; return; }
    vec3 dir = esViewRayDirection(v_texCoord);
    esSkyPixel = 0.0;
    if (u_camera.w > 0.5) {
        vec2 stepUV = 1.0 / vec2(size);
        vec3 ray = perspectiveRayPerViewDepth(v_texCoord);
        vec3 dx = perspectiveRayPerViewDepth(v_texCoord + vec2(stepUV.x, 0.0)) - ray;
        vec3 dy = perspectiveRayPerViewDepth(v_texCoord + vec2(0.0, stepUV.y)) - ray;
        // Project the pixel onto the tangent plane of the unit view sphere.
        esSkyPixel = sqrt(abs(dot(cross(dx, dy), dir)) / dot(ray, ray));
    }
    vec3 col = ${src.still ? 'u_skyStillOn > 0.5 ? esStillRadiance(dir) * u_intensity : ' : ''}skyRadiance(dir, sun, sunColor, 0.0) * u_intensity;
    float room = 1.0 - src.a;
${src.over ? `    vec3 foreground = src.rgb;
    if (u_hasSkySource > 0.5) {
        room = 1.0 - surface.a;
        foreground = surface.rgb;
    } else if (u_backgroundSky > 0.5) {
        if (depth >= 1.0) {
            room = 1.0;
            foreground = vec3(0.0);
        }
    } else {
        room = 1.0 - texture(u_sceneColor, v_texCoord).a;
    }
#ifndef ES_LINEAR
    // Add in linear light on the uncovered sky, leaving the encoded surface untouched.
    if (room > 0.0) {
        vec3 skyCodes = max(src.rgb - foreground, vec3(0.0)) / room;
        col = linearToSrgb(max(srgbToLinear(skyCodes) + col, vec3(0.0))) - skyCodes;
    }
#endif
` : `#ifndef ES_LINEAR
    col = linearToSrgb(max(col, vec3(0.0)));
#endif
`}    vec3 combined = esFitHDRComposite(${src.over ? 'foreground' : 'src.rgb'}, src.rgb + room * col);
    fragColor = vec4(combined, src.a > 0.99 ? src.a : 1.0);
}
#pragma end

#pragma fragment wgsl
var<private> esSkyPixel : f32;

${src.wgsl}

${VIEW_RAY_DIRECTION_WGSL}
${SKY_SURFACE_WGSL}
${FIT_HDR_COMPOSITE_WGSL}

fn esSkyPanoramaDir(uv : vec2f) -> vec3f {
    let phi = (uv.x - 0.5) * 6.28318531;
    let theta = (1.0 - uv.y) * 3.14159265;
    let s = sin(theta);
    return vec3f(-s * sin(phi), cos(theta), s * cos(phi));
}

${src.still ? STILL_READ_WGSL : ''}
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
    let found = findSun();
    var sun = vec3f(0.0, 1.0, 0.0);
    if (found.dir.w > 0.5) { sun = found.dir.xyz; }
    var sunColor = found.color.rgb;
#ifndef ES_LINEAR
    sunColor = srgbToLinear(sunColor);
#endif
    sunColor *= found.color.a;
${src.groundShadow ? `    if (mc.u_cloudShadowPass > 0.5) {
        let inTile = (v.v_texCoord - mc.u_cloudShadowRect.xy) / mc.u_cloudShadowRect.z;
        if (any(inTile < vec2f(0.0)) || any(inTile > vec2f(1.0))) { discard; }
        let inv = mat4x4f(mc.u_cloudShadowInv0, mc.u_cloudShadowInv1, mc.u_cloudShadowInv2, mc.u_cloudShadowInv3);
        let at = inv * vec4f(inTile * 2.0 - 1.0, 0.5, 1.0);
        return vec4f(1.0, 1.0, 1.0, clamp(skyShadow(at.xyz / at.w + frame.renderOrigin.xyz, sun), 0.0, 1.0));
    }
` : ''}    if (mc.u_skyCapture > 0.5) {
        esSkyPixel = 3.14159265 / ${CUSTOM_SKY_HEIGHT.toFixed(1)};
        let c = clamp(skyRadiance(esSkyPanoramaDir(v.v_texCoord), sun, sunColor, 1.0) * mc.u_intensity, vec3f(0.0), vec3f(${CUSTOM_SKY_RANGE.toFixed(1)}));
        var m = clamp(max(max(c.r, c.g), max(c.b, 1e-6)) / ${CUSTOM_SKY_RANGE.toFixed(1)}, 1.0 / 255.0, 1.0);
        m = ceil(m * 255.0) / 255.0;
        return vec4f(c / (m * ${CUSTOM_SKY_RANGE.toFixed(1)}), m);
    }
${src.over ? `    var surface = vec4f(0.0);
    if (mc.u_hasSkySource > 0.5) { surface = textureSampleLevel(u_skySource, u_skySource_s, v.v_texCoord, 0.0); }
    if (mc.u_skyGeometryOnly > 0.5) { return surface; }
` : ''}    let src = textureSampleLevel(t1, s1, v.v_texCoord, 0.0);
    let size = vec2i(textureDimensions(t7, 0));
    let depth = textureLoad(t7, clamp(vec2i(v.v_texCoord * vec2f(size)), vec2i(0), size - vec2i(1)), 0);
    let coverage = ${src.over ? 'select(src.a, surface.a, mc.u_hasSkySource > 0.5)' : 'src.a'};
    if (skySurface(vec2i(v.v_texCoord * vec2f(size)), size, coverage, depth, true)) { return src; }
    let dir = esViewRayDirection(v.v_texCoord);
    esSkyPixel = 0.0;
    if (frame.camera.w > 0.5) {
        let stepUV = 1.0 / vec2f(size);
        let ray = perspectiveRayPerViewDepth(v.v_texCoord);
        let dx = perspectiveRayPerViewDepth(v.v_texCoord + vec2f(stepUV.x, 0.0)) - ray;
        let dy = perspectiveRayPerViewDepth(v.v_texCoord + vec2f(0.0, stepUV.y)) - ray;
        esSkyPixel = sqrt(abs(dot(cross(dx, dy), dir)) / dot(ray, ray));
    }
    ${src.still ? `var col : vec3f;
    if (mc.u_skyStillOn > 0.5) { col = esStillRadiance(dir) * mc.u_intensity; } else { col = skyRadiance(dir, sun, sunColor, 0.0) * mc.u_intensity; }` : 'var col = skyRadiance(dir, sun, sunColor, 0.0) * mc.u_intensity;'}
    var a = 1.0;
    if (src.a > 0.99) { a = src.a; }
    var room = 1.0 - src.a;
${src.over ? `    var foreground = src.rgb;
    if (mc.u_hasSkySource > 0.5) {
        room = 1.0 - surface.a;
        foreground = surface.rgb;
    } else if (mc.u_backgroundSky > 0.5) {
        if (depth >= 1.0) {
            room = 1.0;
            foreground = vec3f(0.0);
        }
    } else {
        room = 1.0 - textureSampleLevel(u_sceneColor, u_sceneColor_s, v.v_texCoord, 0.0).a;
    }
#ifndef ES_LINEAR
    if (room > 0.0) {
        let skyCodes = max(src.rgb - foreground, vec3f(0.0)) / room;
        col = linearToSrgb(max(srgbToLinear(skyCodes) + col, vec3f(0.0))) - skyCodes;
    }
#endif
` : `#ifndef ES_LINEAR
    col = linearToSrgb(max(col, vec3f(0.0)));
#endif
`}    let combined = esFitHDRComposite(${src.over ? 'foreground' : 'src.rgb'}, src.rgb + room * col);
    return vec4f(combined, a);
}
#pragma end
`;
}

/**
 * Registers a sky a project wrote: an effect of `type` a PostProcessVolume can carry, with Brightness and Light the
 * Scene beside the sky's own params. One per type; defining a type again replaces it.
 */
export function defineSkyEffect(src: SkyEffectSource): void {
    let shader: ShaderHandle | null = null;
    skyTypes.set(src.type, src.over === true);
    if (src.still) {
        let bake: ShaderHandle | null = null;
        stillSkies.set(src.type, () => (bake ??= Material.compileShader(skyStillBakeSource(src))));
    } else {
        stillSkies.delete(src.type);
    }
    registerEffect({
        type: src.type,
        label: src.label,
        qualityGroup: 'sky',
        factory: () => (shader ??= Material.compileShader(skyEffectSource(src))),
        uniforms: [
            { name: 'u_intensity', label: 'Brightness', min: 0, max: 8, step: 0.01, defaultValue: 1 },
            { name: 'u_lightScene', label: 'Light the Scene', min: 0, max: 1, step: 1, defaultValue: 0, neutralValue: 0 },
            ...(src.uniforms ?? []),
        ],
        colors: src.colors,
        builtinTextures: src.textures,
    });
}

/**
 * The capture as a panorama of linear radiance, top row the zenith (Panorama's layout): the RGBM pixels decoded and the
 * readback's bottom-up rows turned over.
 */
export function decodeSkyCapture(rgba: Uint8Array, width: number, height: number): { width: number; height: number; rgb: Float32Array } {
    const rgb = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) {
        const from = (height - 1 - y) * width;
        for (let x = 0; x < width; x++) {
            const i = (from + x) * 4;
            const m = (rgba[i + 3]! / 255) * CUSTOM_SKY_RANGE;
            const o = (y * width + x) * 3;
            rgb[o] = (rgba[i]! / 255) * m;
            rgb[o + 1] = (rgba[i + 1]! / 255) * m;
            rgb[o + 2] = (rgba[i + 2]! / 255) * m;
        }
    }
    return { width, height, rgb };
}
