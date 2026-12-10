

import { GROUND_NORMAL_DECODE_GLSL, GROUND_NORMAL_DECODE_WGSL } from './groundNormal';

// Functions more than one of this file's shaders is written with, once each in both languages.
const tnValueNoiseGlsl = (name: string, period?: number): string => `float ${name}(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);${period ? `
    // Wrap the lattice corners, not the interpolation. Keep small signed cells unchanged.
    i = mod(i + ${period / 2}.0, ${period}.0) - ${period / 2}.0;
    vec2 next = i + 1.0 - step(vec2(${period / 2 - 1}.0), i) * ${period}.0;` : '\n    vec2 next = i + 1.0;'}
    return mix(mix(tnHash(i), tnHash(vec2(next.x, i.y)), f.x), mix(tnHash(vec2(i.x, next.y)), tnHash(next), f.x), f.y);
}`;
export const TN_NOISE_GLSL = tnValueNoiseGlsl('tnNoise');
export const TN_NOISE_WGSL = `fn tnNoise(p : vec2f) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(tnHash(i), tnHash(i + vec2f(1.0, 0.0)), f.x), mix(tnHash(i + vec2f(0.0, 1.0)), tnHash(i + vec2f(1.0, 1.0)), f.x), f.y);
}`;

// Let a side fade in from the tap cutoff. Redistribute its missing weight so
// the sum stays one even when the material is too close to flat for a side read.
export const TN_PROJECTION_WEIGHTS_GLSL = `vec3 tnProjectionWeights(vec3 planes) {
    vec2 fade = smoothstep(vec2(0.02), vec2(0.04), planes.xz);
    vec3 weights = planes * vec3(fade.x, 1.0, fade.y);
    return weights / dot(weights, vec3(1.0));
}`;
export const TN_PROJECTION_WEIGHTS_WGSL = `fn tnProjectionWeights(planes : vec3f) -> vec3f {
    let fade = smoothstep(vec2f(0.02), vec2f(0.04), planes.xz);
    let weights = planes * vec3f(fade.x, 1.0, fade.y);
    return weights / dot(weights, vec3f(1.0));
}`;
// Hash integer cell coordinates before converting to floats. A sine-based hash amplified differences in GPU trig into different tiles.
export const TN_HASH2_GLSL = `vec2 tnHash2Cell(ivec2 p) {
    uvec2 cell = uvec2(p);
    uint seed = cell.x * 0x9e3779b9u + cell.y * 0x85ebca6bu;
    uvec2 h = uvec2(seed, seed + 0x68bc21ebu);
    h = (h ^ (h >> uvec2(16u))) * 0x85ebca6bu;
    h = (h ^ (h >> uvec2(13u))) * 0xc2b2ae35u;
    h = h ^ (h >> uvec2(16u));
    return vec2(h >> uvec2(8u)) * (1.0 / 16777216.0);
}
vec2 tnHash2(vec2 p) { return tnHash2Cell(ivec2(p)); }`;
export const TN_HASH2_WGSL = `fn tnHash2Cell(p : vec2i) -> vec2f {
    let cell = bitcast<vec2u>(p);
    let seed = cell.x * 0x9e3779b9u + cell.y * 0x85ebca6bu;
    var h = vec2u(seed, seed + 0x68bc21ebu);
    h = (h ^ (h >> vec2u(16u))) * 0x85ebca6bu;
    h = (h ^ (h >> vec2u(13u))) * 0xc2b2ae35u;
    h = h ^ (h >> vec2u(16u));
    return vec2f(h >> vec2u(8u)) * (1.0 / 16777216.0);
}
fn tnHash2(p : vec2f) -> vec2f { return tnHash2Cell(vec2i(p)); }`;
// The three neighbouring cells and the weights from the same lattice in every hex-tiling shader.
const tnHexCellsGlsl = (skew: string): string => `    vec2 skewed = ${skew};
    vec2 base = floor(skewed);
    vec3 f = vec3(fract(skewed), 0.0);
    f.z = 1.0 - f.x - f.y;
    float s = step(0.0, -f.z), s2 = 2.0 * s - 1.0;
    vec3 w = vec3(-f.z * s2, s - f.y * s2, s - f.x * s2);`;
const tnHexCellsWgsl = (skew: string): string => `    let skewed = ${skew};
    let base = floor(skewed);
    let fr = fract(skewed);
    let fz = 1.0 - fr.x - fr.y;
    let s = step(0.0, -fz);
    let s2 = 2.0 * s - 1.0;
    var w = vec3f(-fz * s2, s - fr.y * s2, s - fr.x * s2);`;
export const TN_HEX_CELLS_GLSL = tnHexCellsGlsl('mat2(1.0, 0.0, -0.57735027, 1.15470054) * (uv * 3.4641016)');
export const TN_HEX_CELLS_WGSL = tnHexCellsWgsl('mat2x2f(1.0, 0.0, -0.57735027, 1.15470054) * (uv * 3.4641016)');

// The packed flat-terrain shader carries the world cell separately from the
// small local coordinate. Keep the cell integral through hashing and turn
// the texture around that cell so the rotation cannot discard texels.
export const GROUND_HEX_X = 2 * Math.sqrt(3);
export const GROUND_HEX_BLOCK = 256;
export const TN_GROUND_HEX_CELLS_GLSL = tnHexCellsGlsl(`vec2(uv.x * ${GROUND_HEX_X} - 2.0 * uv.y, 4.0 * uv.y) + phase`);
export const TN_GROUND_HEX_CELLS_WGSL = tnHexCellsWgsl(`vec2f(uv.x * ${GROUND_HEX_X} - 2.0 * uv.y, 4.0 * uv.y) + phase`);
// The third component records whether the block crossed the hash's 32-bit range.
export const TN_GROUND_HEX_GLSL = `ivec3 tnGroundHexCell(ivec3 block, ivec2 offset) {
    return ivec3(ivec2(uvec2(block.xy) + uvec2(offset)), block.z);
}
vec2 tnGroundHexUv(vec2 skew) {
    return vec2((skew.x + 0.5 * skew.y) / ${GROUND_HEX_X}, skew.y * 0.25);
}
vec2 tnGroundHexTap(vec2 uv, vec2 skew, ivec3 cell, mat2 turn, vec2 shift) {
    // Keep existing texture placement near the world origin, where the
    // original pivot has enough precision. Fade its influence per cell.
    vec2 center = cell.z == 0 ? tnGroundHexUv(vec2(cell.xy)) : vec2(0.0);
    vec2 relative = tnGroundHexUv(skew) + center * (1.0 - smoothstep(64.0, 256.0, length(center)));
    return uv + (turn * relative - relative) + shift;
}`;
export const TN_GROUND_HEX_WGSL = `fn tnGroundHexCell(block : vec3i, offset : vec2i) -> vec3i {
    return vec3i(bitcast<vec2i>(bitcast<vec2u>(block.xy) + bitcast<vec2u>(offset)), block.z);
}
fn tnGroundHexUv(skew : vec2f) -> vec2f {
    return vec2f((skew.x + 0.5 * skew.y) / ${GROUND_HEX_X}, skew.y * 0.25);
}
fn tnGroundHexTap(uv : vec2f, skew : vec2f, cell : vec3i, turn : mat2x2f, shift : vec2f) -> vec2f {
    let center = select(vec2f(0.0), tnGroundHexUv(vec2f(cell.xy)), cell.z == 0);
    let relative = tnGroundHexUv(skew) + center * (1.0 - smoothstep(64.0, 256.0, length(center)));
    return uv + (turn * relative - relative) + shift;
}`;
// The original terrain weights luminance, while layer materials weight the mask height.
// The fixed seventh power needs only multiplies.
export const tnHexWeightsGLSL = (samples: string): string => `    vec3 hexWeight = max(w * mix(vec3(1.0), 0.4 + ${samples}, strength), vec3(1e-4));
    vec3 hexWeight2 = hexWeight * hexWeight;
    w = (hexWeight2 * hexWeight2) * (hexWeight2 * hexWeight);
    w /= dot(w, vec3(1.0));`;
export const tnHexWeightsWGSL = (samples: string): string => `    let hexWeight = max(w * mix(vec3f(1.0), vec3f(0.4) + ${samples}, vec3f(strength)), vec3f(1e-4));
    let hexWeight2 = hexWeight * hexWeight;
    w = (hexWeight2 * hexWeight2) * (hexWeight2 * hexWeight);
    w = w / dot(w, vec3f(1.0));`;
// The hex weights change how the randomized samples blend with one another. Fade their
// result into the plain tile separately as the camera approaches the end of the hex range.
const HEX_BLEND = 'smoothstep(0.01, 0.15, strength)';
export const TN_HEX_BLEND_GLSL = `float tnHexBlend(float strength) { return ${HEX_BLEND}; }`;
export const TN_HEX_BLEND_WGSL = `fn tnHexBlend(strength : f32) -> f32 { return ${HEX_BLEND}; }`;
// The blend into the wider tile and the fade out of hex tiling are measured in repeats of the sampled layer.
const HEX_DISTANCE_BLEND = '(1.0 - smoothstep(scale * 20.0, scale * 45.0, eye)) * antiTile';
const WIDE_DISTANCE_BLEND = 'smoothstep(scale * 6.0, scale * 40.0, eye) * 0.65';
export const TN_NEAR_FAR_GLSL = `vec2 tnNearFar(float eye, float scale, float antiTile) {
    return vec2(${HEX_DISTANCE_BLEND}, ${WIDE_DISTANCE_BLEND});
}`;
export const TN_NEAR_FAR_WGSL = `fn tnNearFar(eye : f32, scale : f32, antiTile : f32) -> vec2f {
    return vec2f(${HEX_DISTANCE_BLEND}, ${WIDE_DISTANCE_BLEND});
}`;
// At most two of the three normalized weights can fall below this threshold.
const HEX_TAP_WEIGHT_MIN = 1 / 65536;
// 0.193^7 < 1e-5, below the colour/normal cutoff even before normalizing the mask weights.
const HEX_MASK_RATIO = 0.193;
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  layerSurfaceShader.ts
 * @brief The ground's layers as one piece of shader code, shared by every shader that draws ground from layer files (Terrain Layers, Planet).
 *
 * What a pixel of ground is made of, from its paint: each layer's weight (broken up by noise of its own and sharpened), the layers read
 * without repeat near the eye and on a wider tile far off, projected on the planes the ground faces, then blended by the layers' heights.
 * Only the four layers with the most weight at a pixel are read: past four the rest are a sliver of the blend, and reading all eight cost
 * every pixel of ground the textures of all eight.
 *
 * A shader that uses it declares the params `layerParams` writes (its own defaults keep its own look), puts `LAYER_SURFACE_GLSL` /
 * `LAYER_SURFACE_WGSL` in its fragment, and calls `tnLayers`. The vertex stage and the lighting stay the shader's own.
 */

/** The defaults a shader gives the shared params: how a ground drawn with it looks before a material says otherwise. */
export interface LayerParamDefaults {
    sharpness: number;
    heightBlend: number;
    blendNoise: number;
    antiTile: number;
}

export const DEFAULT_LAYER_SHADER_TILE = 4;
export const DEFAULT_LAYER_FAR_SCALE = 4.3;
export const LEGACY_TERRAIN_TILES = [2400, 2400, 2400, 4000] as const;

/** The `#pragma param` lines of the layers, with this shader's defaults. */
export function layerParams(d: LayerParamDefaults): string {
    return `#pragma param u_albedoLayers textureArray default(white)
#pragma param u_normalLayers textureArray default(flatnormal) texel(data)
#pragma param u_maskLayers textureArray default(white) texel(data)
// How many layers there are, and how many world units one repeat of each covers (layers 1 to 4, then 5 to 8).
#pragma param u_layerCount float default(0) range(0,8) ui(slider)
#pragma param u_tiles0 vec4 default(${DEFAULT_LAYER_SHADER_TILE},${DEFAULT_LAYER_SHADER_TILE},${DEFAULT_LAYER_SHADER_TILE},${DEFAULT_LAYER_SHADER_TILE})
#pragma param u_tiles1 vec4 default(${DEFAULT_LAYER_SHADER_TILE},${DEFAULT_LAYER_SHADER_TILE},${DEFAULT_LAYER_SHADER_TILE},${DEFAULT_LAYER_SHADER_TILE})
// Each layer's own height blend (below zero: the material's u_heightBlend), written from the layer files.
#pragma param u_heightBlends0 vec4 default(-1,-1,-1,-1)
#pragma param u_heightBlends1 vec4 default(-1,-1,-1,-1)
// How much a layer with more weight takes over from the others at the seam: 1 is a plain blend, higher a harder edge.
#pragma param u_sharpness float default(${d.sharpness}) range(1,8) ui(slider)
// How much the seams follow the layers' heights (their masks' blue): rock shows through the gaps in the grass before the grass gives
// way, and sand fills the low places between stones. 0 is a plain blend of the weights.
#pragma param u_heightBlend float default(${d.heightBlend}) range(0,1) ui(slider)
// How much each layer's weight is broken up by slow noise of its own before the strongest wins.
#pragma param u_blendNoise float default(${d.blendNoise}) range(0,1) ui(slider)
// From the middle distance on, each layer is also read on a tile u_farScale times as wide and mixed in, so its repeat is lost far off.
#pragma param u_farScale float default(${DEFAULT_LAYER_FAR_SCALE}) range(1,32) ui(slider)
// How strongly each layer is read without repeat near the eye (hex tiling), so no tile is seen.
#pragma param u_antiTile float default(${d.antiTile}) range(0,1) ui(slider)
// How far round a cell may be turned (1 any way, 0 shifted only): a layer with a grain, sand in ripples or rock in beds, turned cell by
// cell is lit cell by cell, and shows the hexagons.
#pragma param u_antiTileTurn float default(1) range(0,1) ui(slider)
// How much of a wall is read on the wider tile even close to. The ground at your feet is seen a few tiles at a time; a cliff is seen
// whole, a hundred tiles of it at once, and its sides are read plain (no hex tiling, which would turn a rock's beds), so the same tile
// stands in rows and columns up a face unless a second, wider reading breaks it. 0 leaves a wall one tile repeated.
#pragma param u_wallBreak float default(0.4) range(0,1) ui(slider)
// How deep the layers' relief stands near the eye, as a share of a layer's repeat: each layer is read where the eye's line meets its
// height (its mask's blue), so stones stand out of the ground and hide what lies behind them. 0 reads the layers flat.
#pragma param u_layerRelief float default(0) range(0,0.2) ui(slider)
`;
}

/** Layer parallax has completely faded by this many tile repeats from the eye. */
export const LAYER_RELIEF_FADE_END = 14;
/** Disable orthographic parallax below half a pixel of offset. */
export const LAYER_RELIEF_MIN_PIXELS = 0.5;

export const LAYER_REPEAT_AXES = ['X', 'Y', 'Z'] as const;
export const LAYER_REPEAT_BANDS = ['Near', 'Wide'] as const;
export const LAYER_HEX_FIELDS = ['BlockX', 'BlockZ', 'PhaseX', 'PhaseZ', 'Folded'] as const;
const LAYER_BLEND_OCTAVES = [
    { span: 2.3, weight: 0.5, seedStep: 11, seed: 3 },
    { span: 0.45, weight: 0.3, seedStep: 7, seed: 17 },
    { span: 0.11, weight: 0.2, seedStep: 5, seed: 29 },
] as const;
// Over this many cells both multipliers in the hash make whole turns.
export const GROUND_NOISE_PERIOD = 10000;
export const TN_PERIODIC_GROUND_NOISE_GLSL = tnValueNoiseGlsl('tnPeriodicGroundNoise', GROUND_NOISE_PERIOD);
export const TN_PERIODIC_GROUND_NOISE_WGSL = `fn tnPeriodicGroundNoise(p : vec2f) -> f32 {
    let halfPeriod = ${GROUND_NOISE_PERIOD / 2}.0;
    let period = ${GROUND_NOISE_PERIOD}.0;
    var i = floor(p);
    let f = smoothstep(vec2f(0.0), vec2f(1.0), fract(p));
    i = i - floor((i + halfPeriod) / period) * period;
    let next = i + 1.0 - step(vec2f(halfPeriod - 1.0), i) * period;
    return mix(mix(tnHash(i), tnHash(vec2f(next.x, i.y)), f.x), mix(tnHash(vec2f(i.x, next.y)), tnHash(next), f.x), f.y);
}`;
export const DEFAULT_STRATA_SPAN = 4000;
export const STRATA_DETAIL_SCALE = 0.31;

export function layerRepeatParams(count: 4 | 8): string {
    return LAYER_REPEAT_BANDS.flatMap(band => LAYER_REPEAT_AXES.flatMap(axis =>
        Array.from({ length: count / 4 }, (_, group) =>
            `#pragma param u_ground${band}${axis}${group} vec4 default(0,0,0,0) ui(hidden)\n`))).join('');
}

/** Select the requested axes of layer i's repeat phase without dynamic vector indexing. */
export function layerRepeatPhaseGlsl(count: 4 | 8, band: 'Near' | 'Wide',
                                     axes: readonly (typeof LAYER_REPEAT_AXES)[number][] = LAYER_REPEAT_AXES, pick = 'tnPick'): string {
    return `vec${axes.length}(${axes.map(axis => count === 8
        ? `(i < 4 ? ${pick}(u_ground${band}${axis}0, i) : ${pick}(u_ground${band}${axis}1, i - 4))`
        : `${pick}(u_ground${band}${axis}0, i)`).join(', ')})`;
}

export const groundHexParams = LAYER_HEX_FIELDS.flatMap(field => [0, 1].map(group =>
    `#pragma param u_groundHex${field}${group} vec4 default(0,0,0,0) ui(hidden)\n`)).join('');

export const layerBlendFields = LAYER_BLEND_OCTAVES.flatMap(({ span }, octave) =>
    (['X', 'Z'] as const).map(axis => ({ axis, span, name: `u_groundBlend${octave}${axis}` })));
export const legacyLayerBlendSpan = LAYER_BLEND_OCTAVES[0].span;
export const legacyLayerBlendFields = layerBlendFields.slice(0, 2);

const LAYER_MACRO_OCTAVES = [{ span: 7.3, weight: 0.6, seed: 0 }, { span: 29, weight: 0.4, seed: 5 }] as const;
export const layerMacroFields = LAYER_MACRO_OCTAVES.flatMap(({ span }, octave) =>
    (['X', 'Z'] as const).map(axis => ({ axis, span, name: `u_groundMacro${octave}${axis}` })));
function noisePhaseParams(fields: readonly { name: string }[], groups: readonly number[]): string {
    return fields.flatMap(({ name }) => groups.map(group =>
        `#pragma param ${name}${group} vec4 default(0,0,0,0) ui(hidden)\n`)).join('');
}
export const layerBlendParams = noisePhaseParams(layerBlendFields, [0, 1]);
export const layerMacroParams = noisePhaseParams(layerMacroFields, [0, 1]);
export const legacyLayerNoiseParams = noisePhaseParams([...legacyLayerBlendFields, ...layerMacroFields], [0]);

export function layerNoisePhase(prefix: string, octave: number, count: 4 | 8, wgsl = false): string {
    const components = ['X', 'Z'].map(axis => {
        const uniform = `${wgsl ? 'mc.' : ''}${prefix}${octave}${axis}`;
        const first = `tnPick(${uniform}0, i)`;
        if (count === 4) return first;
        const second = `tnPick(${uniform}1, i - 4)`;
        return wgsl ? `select(${second}, ${first}, i < 4)` : `(i < 4 ? ${first} : ${second})`;
    });
    return `${wgsl ? 'vec2f' : 'vec2'}(${components.join(', ')})`;
}

function layerBlendNoiseGlsl(local: boolean): string {
    return LAYER_BLEND_OCTAVES.map(({ span, weight, seedStep, seed }, octave) => {
        const worldPhase = local ? ` + ${layerNoisePhase('u_groundBlend', octave, 8)}` : '';
        return `${local ? 'tnPeriodicGroundNoise' : 'tnNoise'}(${local ? 'localAt' : 'at'}.xz / (tileSize * ${span})${worldPhase} + float(i) * ${seedStep}.0 + ${seed}.0) * ${weight}`;
    }).join('\n                             + ');
}

export function layerMacroNoise(count: 4 | 8, wgsl = false): string {
    return LAYER_MACRO_OCTAVES.map(({ span, weight, seed }, octave) =>
        `tnPeriodicGroundNoise(localAt.xz / (tile * ${span.toFixed(1)}) + ${layerNoisePhase('u_groundMacro', octave, count, wgsl)} + ${seed}.0) * ${weight}`
    ).join('\n                        + ');
}

function groundHexValue(field: (typeof LAYER_HEX_FIELDS)[number], wgsl: boolean, pick: string): string {
    const uniform = `u_groundHex${field}`;
    return wgsl ? `select(${pick}(mc.${uniform}1, i - 4), ${pick}(mc.${uniform}0, i), i < 4)`
        : `(i < 4 ? ${pick}(${uniform}0, i) : ${pick}(${uniform}1, i - 4))`;
}

export function groundHexPhase(wgsl = false, pick = 'tnPick'): string {
    return `${wgsl ? 'vec2f' : 'vec2'}(${groundHexValue('PhaseX', wgsl, pick)}, ${groundHexValue('PhaseZ', wgsl, pick)})`;
}

export function groundHexBlock(wgsl = false, pick = 'tnPick'): string {
    const x = groundHexValue('BlockX', wgsl, pick);
    const z = groundHexValue('BlockZ', wgsl, pick);
    const cells = `${wgsl ? `vec2i(vec2f(${x}, ${z}))` : `ivec2(${x}, ${z})`} * ${GROUND_HEX_BLOCK}`;
    const folded = `${wgsl ? 'i32' : 'int'}(${groundHexValue('Folded', wgsl, pick)})`;
    return `${wgsl ? 'vec3i' : 'ivec3'}(${cells}, ${folded})`;
}

/** The layers in GLSL: helpers, then `tnLayers`. Needs `precision highp sampler2DArray`. */
export function layerSurfaceGlsl(repeatLayers: 0 | 4 | 8 = 0): string {
    const localRepeats = repeatLayers !== 0;
    const flatTerrain = repeatLayers === 8;
    const hexExtra = flatTerrain ? ', regularUv, skewed, block' : '';
    const tileUv = (plane: string): string => localRepeats ? `localRepeat.${plane}` : `at.${plane} / tile`;
    const wideUv = (plane: string, scale: string): string => localRepeats ? `wideRepeat.${plane}` : `at.${plane} / ${scale}`;
    return `${GROUND_NORMAL_DECODE_GLSL}
float tnHash(vec2 p) {
    p = fract(p * vec2(0.1031, 0.1030));
    p += dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x);
}
${TN_NOISE_GLSL}
${flatTerrain ? TN_PERIODIC_GROUND_NOISE_GLSL : ''}
${TN_HASH2_GLSL}
${TN_HEX_BLEND_GLSL}
${flatTerrain ? TN_GROUND_HEX_GLSL : ''}
// A vector's component by a number known only as the shader runs. Never v[i]: ANGLE's D3D11 backend (Chrome and Edge on Windows)
// fails to recompile a pixel shader that indexes a vector by a loop counter or a uniform and loses the WebGL context (issue 253).
float tnPick(vec4 v, int i) { return i == 0 ? v.x : (i == 1 ? v.y : (i == 2 ? v.z : v.w)); }
int tnPickId(ivec4 v, int i) { return i == 0 ? v.x : (i == 1 ? v.y : (i == 2 ? v.z : v.w)); }
float tnTile(int i) { return i < 4 ? tnPick(u_tiles0, i) : tnPick(u_tiles1, i - 4); }
float tnHeightBlend(int i) { float b = i < 4 ? tnPick(u_heightBlends0, i) : tnPick(u_heightBlends1, i - 4); return b < 0.0 ? u_heightBlend : b; }

// One layer read at uv (in repeats) on one plane: its albedo, its tangent normal's slope (x, y) and its mask, from the gradients given.
struct TnTap { vec3 albedo; vec2 slope; vec3 mask; };
vec2 tnNormalSlope(vec3 packedNormal) {
    vec3 n = decodeGroundNormal(packedNormal);
    // Keep grazing normals finite at the packed equator.
    return n.xy / max(n.z, 1.0 / 255.0);
}
struct TnWideTap { vec3 albedo; vec3 mask; };
TnWideTap tnWide(vec2 uv, float layer, vec2 gx, vec2 gy) {
    vec3 at = vec3(uv, layer);
    return TnWideTap(textureGrad(u_albedoLayers, at, gx, gy).rgb,
                     textureGrad(u_maskLayers, at, gx, gy).rgb);
}
TnTap tnPlain(vec2 uv, float layer, vec2 gx, vec2 gy) {
    vec3 at = vec3(uv, layer);
    TnTap t;
    t.albedo = textureGrad(u_albedoLayers, at, gx, gy).rgb;
    t.slope = tnNormalSlope(textureGrad(u_normalLayers, at, gx, gy).rgb);
    t.mask = textureGrad(u_maskLayers, at, gx, gy).rgb;
    return t;
}
// Read the mask first: the height sets the weight before we need the colour or the normal.
struct TnHexRead { vec2 uv; vec2 rotation; vec3 mask; };
mat2 tnHexTurn(vec2 r) { return mat2(r.x, -r.y, r.y, r.x); }
TnHexRead tnHexMask(vec2 uv, float layer, vec2 cell, vec2 gx, vec2 gy${flatTerrain ? ', vec2 regularUv, vec2 skewed, ivec3 block' : ''}) {
    ${flatTerrain ? 'ivec3 worldCell = tnGroundHexCell(block, ivec2(cell));\n    ' : ''}vec2 r = ${flatTerrain ? 'tnHash2Cell(worldCell.xy)' : 'tnHash2(cell)'};
    float a = r.x * 6.2831853 * u_antiTileTurn;
    vec2 rotation = vec2(cos(a), sin(a));
    mat2 turn = tnHexTurn(rotation);
    vec2 at = ${flatTerrain ? 'tnGroundHexTap(regularUv, skewed - cell, worldCell, turn, r)' : 'turn * uv + r'};
    return TnHexRead(at, rotation, textureGrad(u_maskLayers, vec3(at, layer), turn * gx, turn * gy).rgb);
}
void tnHexAccumulate(TnHexRead cell, float layer, vec2 gx, vec2 gy, float weight, inout TnTap t) {
    mat2 turn = tnHexTurn(cell.rotation);
    vec2 dx = turn * gx, dy = turn * gy;
    vec3 at = vec3(cell.uv, layer);
    vec3 colour = textureGrad(u_albedoLayers, at, dx, dy).rgb;
    vec2 slope = tnNormalSlope(textureGrad(u_normalLayers, at, dx, dy).rgb);
    t.albedo += colour * weight;
    t.slope += (slope * turn) * weight;
}
// A layer read without repeat (hex tiling, Mikkelsen 2022): three cells about a point blended by nearness, the higher reading winning.
TnTap tnHex(vec2 uv, float layer, vec2 gx, vec2 gy, float strength${flatTerrain ? ', vec2 regularUv, vec2 phase, ivec3 block' : ''}) {
${flatTerrain ? TN_GROUND_HEX_CELLS_GLSL : TN_HEX_CELLS_GLSL}
#ifdef GL_ES
    // Some Adreno GLES drivers return different mask values when these explicit-gradient array reads run conditionally.
    TnHexRead c1 = tnHexMask(uv, layer, base + vec2(s, s), gx, gy${hexExtra});
    TnHexRead c2 = tnHexMask(uv, layer, base + vec2(s, 1.0 - s), gx, gy${hexExtra});
    TnHexRead c3 = tnHexMask(uv, layer, base + vec2(1.0 - s, s), gx, gy${hexExtra});
#else
    // Packed mask heights are in [0, 1]. Use the greatest possible height multiplier here and the least for the strongest cell.
    // A cell below this bound cannot contribute enough to need a colour/normal tap, and changes a mask channel by less than 1e-5.
    float minWeight = strength <= 1.0 ? max(w.x, max(w.y, w.z)) * mix(1.0, 0.4, strength) * ${HEX_MASK_RATIO} / mix(1.0, 1.4, strength) : 0.0;
    TnHexRead empty = TnHexRead(vec2(0.0), vec2(1.0, 0.0), vec3(0.0));
    TnHexRead c1 = empty, c2 = empty, c3 = empty;
    if (w.x >= minWeight) c1 = tnHexMask(uv, layer, base + vec2(s, s), gx, gy${hexExtra}); else w.x = 0.0;
    if (w.y >= minWeight) c2 = tnHexMask(uv, layer, base + vec2(s, 1.0 - s), gx, gy${hexExtra}); else w.y = 0.0;
    if (w.z >= minWeight) c3 = tnHexMask(uv, layer, base + vec2(1.0 - s, s), gx, gy${hexExtra}); else w.z = 0.0;
#endif
    vec3 h = vec3(c1.mask.b, c2.mask.b, c3.mask.b);
${tnHexWeightsGLSL('h')}
    TnTap t = TnTap(vec3(0.0), vec2(0.0), c1.mask * w.x + c2.mask * w.y + c3.mask * w.z);
    // Renormalize the colour and slope weights so flat textures stay flat.
    vec3 significant = w * step(vec3(${HEX_TAP_WEIGHT_MIN}), w);
    significant /= dot(significant, vec3(1.0));
    if (significant.x > 0.0) tnHexAccumulate(c1, layer, gx, gy, significant.x, t);
    if (significant.y > 0.0) tnHexAccumulate(c2, layer, gx, gy, significant.y, t);
    if (significant.z > 0.0) tnHexAccumulate(c3, layer, gx, gy, significant.z, t);
    return t;
}
// Where the eye's line meets a layer's relief: uv moved back along the line, five steps down from the layer's top, to where the
// layer first stands as high as the line. lean: how far the line runs across the layer, in repeats, as it sinks the whole depth.
// Under hex tiling the height is the nearest cell's, turned and shifted as that cell is: one read a step.
vec2 tnRelief(vec2 uv, float layer, vec2 gx, vec2 gy, bool hex, vec2 lean${flatTerrain ? ', vec2 regularUv, vec2 phase, ivec3 block' : ''}) {
    mat2 turn = mat2(1.0, 0.0, 0.0, 1.0);
    ${flatTerrain ? 'vec2 probe = regularUv;' : 'vec2 shift = vec2(0.0);'}
    if (hex) {
${flatTerrain ? TN_GROUND_HEX_CELLS_GLSL : TN_HEX_CELLS_GLSL}
        vec2 cell = base + (w.x >= w.y && w.x >= w.z ? vec2(s, s) : (w.y >= w.z ? vec2(s, 1.0 - s) : vec2(1.0 - s, s)));
        ${flatTerrain ? 'ivec3 worldCell = tnGroundHexCell(block, ivec2(cell));\n        vec2 shift = tnHash2Cell(worldCell.xy);' : 'shift = tnHash2(cell);'}
        float a = shift.x * 6.2831853 * u_antiTileTurn;
        turn = tnHexTurn(vec2(cos(a), sin(a)));${flatTerrain ? '\n        probe = tnGroundHexTap(regularUv, skewed - cell, worldCell, turn, shift);' : ''}
    }
    vec2 hx = turn * gx, hy = turn * gy;
    // A crest can intersect the ray at its origin, before it enters a lower texel.
    float reached = 0.0, over = 1.0 - textureGrad(u_maskLayers, vec3(${flatTerrain ? 'probe' : 'turn * uv + shift'}, layer), hx, hy).b;
    if (over <= 0.0) return uv;
    for (int n = 1; n <= 5; n++) {
        float next = float(n) * 0.2;
        float gap = (1.0 - next) - textureGrad(u_maskLayers, vec3(${flatTerrain ? 'probe - turn * lean * next' : 'turn * (uv - lean * next) + shift'}, layer), hx, hy).b;
        if (gap <= 0.0) return uv - lean * mix(reached, next, over / max(over - gap, 1e-4));
        reached = next; over = gap;
    }
    return uv - lean;
}
// Project the texture-plane slope onto the surface. An axis pointing out of
// the surface contributes less as its projected length shrinks.
vec3 tnBend(vec2 slope, vec3 T, vec3 B, vec3 N) {
    vec3 detail = slope.x * T + slope.y * B;
    return detail - N * dot(N, detail);
}
${TN_NEAR_FAR_GLSL}

// What the layers make of a pixel: its colour, the slope its normal maps add, and its mask (occlusion, roughness, height).
struct TnSurface { vec3 albedo; vec3 slope; vec3 mask; };
// paintA / paintB: the weights of layers 1 to 4 and 5 to 8. at: where the ground is, as its layers are laid (the top plane reads at.xz,
// the sides (at.z, at.y) and (at.x, at.y)); dpx / dpy its gradients across the screen. N: the ground's normal. planes: how much of each
// plane is read (x, top, z), summing to one. eye: its distance, which softens each layer's repeat. toEye: the unit way to the eye (zero: no relief).
// orthoFootprint: world units per pixel across its widest axis in a parallel view (zero for a perspective view or bake).
TnSurface tnLayers(vec4 paintA, vec4 paintB, ${flatTerrain ? '' : 'vec3 at, '}${localRepeats ? 'vec3 localAt, ' : ''}vec3 dpx, vec3 dpy, vec3 N, vec3 planes, float eye, vec3 toEye, float orthoFootprint, float overviewSoftness) {
    float blendNoise = u_blendNoise * (1.0 - overviewSoftness);
    float sharpness = mix(u_sharpness, 1.0, overviewSoftness);
    int count = int(u_layerCount + 0.5);
    // Each painted layer's say, broken up by noise of its own so where two meet the edge is ragged, not the paint's gradient. Three
    // octaves: the slow one moves where the edge runs, the two finer break it up at the size of a paint texel and below. The four with
    // the most say are kept, heaviest first.
    vec4 wt = vec4(0.0);
    ivec4 id = ivec4(0);
    vec4 activeA = max(sign(paintA), vec4(0.0)) * step(vec4(1.0, 2.0, 3.0, 4.0), vec4(float(count)));
    vec4 activeB = max(sign(paintB), vec4(0.0)) * step(vec4(5.0, 6.0, 7.0, 8.0), vec4(float(count)));
    // A lone painted layer stays at weight 1 after noise, sharpening and height blending.
    bool single = dot(activeA + activeB, vec4(1.0)) == 1.0
        && blendNoise >= 0.0 && blendNoise <= 1.0 && sharpness > 0.0;
    if (single) {
        id.x = int(dot(activeA, vec4(0.0, 1.0, 2.0, 3.0)) + dot(activeB, vec4(4.0, 5.0, 6.0, 7.0)));
        wt.x = 1.0;
    } else {
        for (int i = 0; i < 8; i++) {
            if (i >= count) break;
            float raw = i < 4 ? tnPick(paintA, i) : tnPick(paintB, i - 4);
            if (raw <= 0.0) continue;
            float v = raw;
            if (blendNoise != 0.0) {
                float tileSize = tnTile(i);
                float wander = ${layerBlendNoiseGlsl(flatTerrain)};
                v *= mix(1.0, 0.35 + 1.3 * wander, blendNoise);
            }
            if (v > wt.w) {
                if (v > wt.x) { wt = vec4(v, wt.xyz); id = ivec4(i, id.xyz); }
                else if (v > wt.y) { wt = vec4(wt.x, v, wt.yz); id = ivec4(id.x, i, id.yz); }
                else if (v > wt.z) { wt = vec4(wt.xy, v, wt.z); id = ivec4(id.xy, i, id.z); }
                else { wt.w = v; id.w = i; }
            }
        }
        // Ground no layer here has a say in (paint that names only layers that are not packed yet, or none at all) is the first
        // layer's: it is drawn as ground, where with no weight at all it was black.
        if (wt.x <= 0.0) { wt.x = 1.0; }
        // Keep the strongest weight at one through sharpening so even blends keep their brightness.
        wt = pow(wt / wt.x, vec4(sharpness));
        wt /= dot(wt, vec4(1.0));
    }

    vec3 albedo[4];
    vec3 bend[4];
    vec3 mask[4];
    for (int k = 0; k < 4; k++) {
        albedo[k] = vec3(0.0); bend[k] = vec3(0.0); mask[k] = vec3(1.0, 1.0, 0.0);
        if (tnPick(wt, k) <= 1e-3) continue;
        int i = tnPickId(id, k);
        float layer = float(i), tile = tnTile(i);
        vec2 nearFar = tnNearFar(eye, tile, u_antiTile);${localRepeats ? `
        vec3 localRepeat = localAt / tile + ${layerRepeatPhaseGlsl(repeatLayers, 'Near')};
        vec3 wideRepeat = localAt / (tile * u_farScale) + ${layerRepeatPhaseGlsl(repeatLayers, 'Wide')};` : ''}
        if (planes.y > 0.0) {
            vec2 uv = ${tileUv('xz')}, gx = dpx.xz / tile, gy = dpy.xz / tile;
            float hexBlend = tnHexBlend(nearFar.x);
            // Relief is for the ground at your feet: past a dozen repeats it is under a pixel, and a line that only grazes the
            // ground is held to three times its depth across, or it would smear. The line leans as the ground itself faces it, slope and all.
            float relief = u_layerRelief * (1.0 - smoothstep(tile * 6.0, tile * ${LAYER_RELIEF_FADE_END}.0, eye));
            float facing = dot(N, toEye);
            vec2 lean = vec2(0.0);
            if (relief > 0.0 && facing > 0.0) {
                lean = (toEye - N * facing).xz / max(facing, 0.35) * relief;
                if (orthoFootprint > 0.0) {
                    float pixels = length(lean) * tile / orthoFootprint;
                    lean *= smoothstep(${LAYER_RELIEF_MIN_PIXELS}, 1.5, pixels);
                }
            }
            // Each tiling reads a different height field. Blend their shaded samples, including their own relief.
            bool parallax = dot(lean, lean) > 0.0;
            TnTap plain, top;
            if (hexBlend < 1.0) {
                vec2 plainUV = parallax ? tnRelief(uv, layer, gx, gy, false, lean${flatTerrain ? ', uv, vec2(0.0), ivec3(0)' : ''}) : uv;
                plain = tnPlain(plainUV, layer, gx, gy);
            }
            if (hexBlend > 0.0) {
                ${flatTerrain ? `vec2 phase = ${groundHexPhase()};
                ivec3 block = ${groundHexBlock()};
                vec2 hexOrigin = localAt.xz / tile;
                vec2 hexUV = parallax ? tnRelief(hexOrigin, layer, gx, gy, true, lean, uv, phase, block) : hexOrigin;
                top = tnHex(hexUV, layer, gx, gy, nearFar.x, uv + (hexUV - hexOrigin), phase, block);` : `${localRepeats ? 'vec2 hexOrigin = at.xz / tile;\n                ' : ''}vec2 hexUV = parallax ? tnRelief(${localRepeats ? 'hexOrigin' : 'uv'}, layer, gx, gy, true, lean) : ${localRepeats ? 'hexOrigin' : 'uv'};
                top = tnHex(hexUV, layer, gx, gy, nearFar.x);`}
                if (hexBlend < 1.0) {
                    top.albedo = mix(plain.albedo, top.albedo, hexBlend);
                    top.slope = mix(plain.slope, top.slope, hexBlend);
                    top.mask = mix(plain.mask, top.mask, hexBlend);
                }
            } else top = plain;
            if (nearFar.y > 0.01) {
                float big = tile * u_farScale;
                TnWideTap wide = tnWide(${wideUv('xz', 'big')} + 0.21, layer, dpx.xz / big, dpy.xz / big);
                top.albedo = mix(top.albedo, wide.albedo, nearFar.y);
                top.mask = mix(top.mask, wide.mask, nearFar.y);
            }
            albedo[k] = top.albedo * planes.y;
            mask[k] = top.mask * planes.y;
            bend[k] = tnBend(top.slope, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), N) * planes.y;
        } else {
            mask[k] = vec3(0.0);
        }
        // A wall's second reading: the wider tile, by as much as the distance asks for or u_wallBreak, whichever is more.
        float wallWide = max(nearFar.y, u_wallBreak);
        float wallTile = tile * u_farScale;
        if (planes.x > 0.0) {
            TnTap x = tnPlain(${tileUv('zy')}, layer, dpx.zy / tile, dpy.zy / tile);
            if (wallWide > 0.01) {
                TnWideTap wide = tnWide(${wideUv('zy', 'wallTile')} + 0.37, layer, dpx.zy / wallTile, dpy.zy / wallTile);
                x.albedo = mix(x.albedo, wide.albedo, wallWide);
                x.mask = mix(x.mask, wide.mask, wallWide);
            }
            albedo[k] += x.albedo * planes.x; mask[k] += x.mask * planes.x;
            bend[k] += tnBend(x.slope, vec3(0.0, 0.0, 1.0), vec3(0.0, 1.0, 0.0), N) * planes.x;
        }
        if (planes.z > 0.0) {
            TnTap z = tnPlain(${tileUv('xy')}, layer, dpx.xy / tile, dpy.xy / tile);
            if (wallWide > 0.01) {
                TnWideTap wide = tnWide(${wideUv('xy', 'wallTile')} + 0.61, layer, dpx.xy / wallTile, dpy.xy / wallTile);
                z.albedo = mix(z.albedo, wide.albedo, wallWide);
                z.mask = mix(z.mask, wide.mask, wallWide);
            }
            albedo[k] += z.albedo * planes.z; mask[k] += z.mask * planes.z;
            bend[k] += tnBend(z.slope, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), N) * planes.z;
        }
${flatTerrain ? `
        // Each layer keeps its own world-anchored colour variation through the height blend.
        if (u_macroVariation != 0.0) {
            float broad = ${layerMacroNoise(8)};
            albedo[k] *= mix(1.0, 0.7 + 0.6 * broad, u_macroVariation);
        }` : ''}
#ifndef GL_ES
        if (single) return TnSurface(albedo[0], bend[0], mask[0]);
#endif
    }
    // An early return inside the sampling loop was slower on the WebGL/GLES path.
#ifdef GL_ES
    if (single) return TnSurface(albedo[0], bend[0], mask[0]);
#endif
    // Then by height: each layer stands as high as its mask says, and where two meet the higher one shows. How much height decides is
    // each layer's own say, weighted by how much of that layer is here, so grass into sand blends by the paint and stones standing
    // through grass by their heights, with no one number for the whole ground.
    float byHeight = 0.0;
    for (int k = 0; k < 4; k++) {
        float w = tnPick(wt, k);
        if (w > 1e-3) byHeight += w * tnHeightBlend(tnPickId(id, k));
    }
    byHeight *= 1.0 - overviewSoftness;
    vec4 weights = wt;
    if (byHeight != 0.0) {
        bvec4 painted = greaterThan(wt, vec4(1e-3));
        vec4 heights = vec4(mask[0].b, mask[1].b, mask[2].b, mask[3].b) + wt * 1.5;
        heights = mix(vec4(-1.0), heights, painted);
        float top = max(max(heights.x, heights.y), max(heights.z, heights.w));
        vec4 hw = mix(vec4(0.0), max(heights - (top - 0.35), vec4(0.0)), painted);
        float hsum = hw.x + hw.y + hw.z + hw.w;
        weights = mix(wt, hw / max(hsum, 1e-4), byHeight);
    }
    TnSurface s;
    s.albedo = vec3(0.0); s.slope = vec3(0.0); s.mask = vec3(0.0);
    for (int k = 0; k < 4; k++) {
        float f = tnPick(weights, k);
        s.albedo += albedo[k] * f; s.slope += bend[k] * f; s.mask += mask[k] * f;
    }
    return s;
}
`;
}

export const LAYER_SURFACE_GLSL = layerSurfaceGlsl();

/** The same in WGSL, under the engine's conventions (params as `mc.<name>`, textures with their `_s` samplers). */
export const LAYER_SURFACE_WGSL = `${GROUND_NORMAL_DECODE_WGSL}
fn tnHash(p0 : vec2f) -> f32 {
    var p = fract(p0 * vec2f(0.1031, 0.1030));
    p = p + dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x);
}
${TN_NOISE_WGSL}
${TN_HASH2_WGSL}
${TN_HEX_BLEND_WGSL}
fn tnTile(i : i32) -> f32 {
    if (i < 4) { return mc.u_tiles0[i]; }
    return mc.u_tiles1[i - 4];
}
fn tnHeightBlend(i : i32) -> f32 {
    var b = 0.0;
    if (i < 4) { b = mc.u_heightBlends0[i]; } else { b = mc.u_heightBlends1[i - 4]; }
    if (b < 0.0) { return mc.u_heightBlend; }
    return b;
}
struct TnTap { albedo : vec3f, slope : vec2f, mask : vec3f };
fn tnNormalSlope(packedNormal : vec3f) -> vec2f {
    let n = decodeGroundNormal(packedNormal);
    return n.xy / max(n.z, 1.0 / 255.0);
}
struct TnWideTap { albedo : vec3f, mask : vec3f };
fn tnWide(uv : vec2f, layer : i32, gx : vec2f, gy : vec2f) -> TnWideTap {
    return TnWideTap(textureSampleGrad(u_albedoLayers, u_albedoLayers_s, uv, layer, gx, gy).rgb,
                     textureSampleGrad(u_maskLayers, u_maskLayers_s, uv, layer, gx, gy).rgb);
}
fn tnPlain(uv : vec2f, layer : i32, gx : vec2f, gy : vec2f) -> TnTap {
    var t : TnTap;
    t.albedo = textureSampleGrad(u_albedoLayers, u_albedoLayers_s, uv, layer, gx, gy).rgb;
    t.slope = tnNormalSlope(textureSampleGrad(u_normalLayers, u_normalLayers_s, uv, layer, gx, gy).rgb);
    t.mask = textureSampleGrad(u_maskLayers, u_maskLayers_s, uv, layer, gx, gy).rgb;
    return t;
}
struct TnHexRead { uv : vec2f, rotation : vec2f, mask : vec3f };
fn tnHexTurn(r : vec2f) -> mat2x2f { return mat2x2f(r.x, -r.y, r.y, r.x); }
fn tnHexMask(uv : vec2f, layer : i32, cell : vec2f, gx : vec2f, gy : vec2f) -> TnHexRead {
    let r = tnHash2(cell);
    let a = r.x * 6.2831853 * mc.u_antiTileTurn;
    let rotation = vec2f(cos(a), sin(a));
    let turn = tnHexTurn(rotation);
    let at = turn * uv + r;
    return TnHexRead(at, rotation, textureSampleGrad(u_maskLayers, u_maskLayers_s, at, layer, turn * gx, turn * gy).rgb);
}
fn tnHexAccumulate(cell : TnHexRead, layer : i32, gx : vec2f, gy : vec2f, weight : f32, t : ptr<function, TnTap>) {
    let turn = tnHexTurn(cell.rotation);
    let dx = turn * gx;
    let dy = turn * gy;
    let colour = textureSampleGrad(u_albedoLayers, u_albedoLayers_s, cell.uv, layer, dx, dy).rgb;
    let slope = tnNormalSlope(textureSampleGrad(u_normalLayers, u_normalLayers_s, cell.uv, layer, dx, dy).rgb);
    (*t).albedo += colour * weight;
    (*t).slope += (slope * turn) * weight;
}
fn tnHex(uv : vec2f, layer : i32, gx : vec2f, gy : vec2f, strength : f32) -> TnTap {
${TN_HEX_CELLS_WGSL}
    // Same conservative bound as the GLSL twin, using the range of the packed mask heights.
    var minWeight = 0.0;
    if (strength <= 1.0) {
        minWeight = max(w.x, max(w.y, w.z)) * mix(1.0, 0.4, strength) * ${HEX_MASK_RATIO} / mix(1.0, 1.4, strength);
    }
    let empty = TnHexRead(vec2f(0.0), vec2f(1.0, 0.0), vec3f(0.0));
    var c1 = empty;
    var c2 = empty;
    var c3 = empty;
    if (w.x >= minWeight) { c1 = tnHexMask(uv, layer, base + vec2f(s, s), gx, gy); } else { w.x = 0.0; }
    if (w.y >= minWeight) { c2 = tnHexMask(uv, layer, base + vec2f(s, 1.0 - s), gx, gy); } else { w.y = 0.0; }
    if (w.z >= minWeight) { c3 = tnHexMask(uv, layer, base + vec2f(1.0 - s, s), gx, gy); } else { w.z = 0.0; }
    let h = vec3f(c1.mask.b, c2.mask.b, c3.mask.b);
${tnHexWeightsWGSL('h')}
    var t = TnTap(vec3f(0.0), vec2f(0.0), c1.mask * w.x + c2.mask * w.y + c3.mask * w.z);
    var significant = w * step(vec3f(${HEX_TAP_WEIGHT_MIN}), w);
    significant /= dot(significant, vec3f(1.0));
    if (significant.x > 0.0) { tnHexAccumulate(c1, layer, gx, gy, significant.x, &t); }
    if (significant.y > 0.0) { tnHexAccumulate(c2, layer, gx, gy, significant.y, &t); }
    if (significant.z > 0.0) { tnHexAccumulate(c3, layer, gx, gy, significant.z, &t); }
    return t;
}
fn tnRelief(uv : vec2f, layer : i32, gx : vec2f, gy : vec2f, hex : bool, lean : vec2f) -> vec2f {
    var turn = mat2x2f(1.0, 0.0, 0.0, 1.0);
    var shift = vec2f(0.0);
    if (hex) {
${TN_HEX_CELLS_WGSL}
        var cell = base + vec2f(1.0 - s, s);
        if (w.x >= w.y && w.x >= w.z) { cell = base + vec2f(s, s); } else if (w.y >= w.z) { cell = base + vec2f(s, 1.0 - s); }
        shift = tnHash2(cell);
        let a = shift.x * 6.2831853 * mc.u_antiTileTurn;
        turn = tnHexTurn(vec2f(cos(a), sin(a)));
    }
    let hx = turn * gx;
    let hy = turn * gy;
    var reached = 0.0;
    var over = 1.0 - textureSampleGrad(u_maskLayers, u_maskLayers_s, turn * uv + shift, layer, hx, hy).b;
    if (over <= 0.0) { return uv; }
    for (var n = 1; n <= 5; n = n + 1) {
        let next = f32(n) * 0.2;
        let gap = (1.0 - next) - textureSampleGrad(u_maskLayers, u_maskLayers_s, turn * (uv - lean * next) + shift, layer, hx, hy).b;
        if (gap <= 0.0) { return uv - lean * mix(reached, next, over / max(over - gap, 1e-4)); }
        reached = next;
        over = gap;
    }
    return uv - lean;
}
fn tnBend(slope : vec2f, T : vec3f, B : vec3f, N : vec3f) -> vec3f {
    let detail = slope.x * T + slope.y * B;
    return detail - N * dot(N, detail);
}
${TN_NEAR_FAR_WGSL}
struct TnSurface { albedo : vec3f, slope : vec3f, mask : vec3f };
fn tnLayers(paintA : vec4f, paintB : vec4f, at : vec3f, dpx : vec3f, dpy : vec3f, N : vec3f, planes : vec3f, eye : f32, toEye : vec3f, orthoFootprint : f32, overviewSoftness : f32) -> TnSurface {
    let blendNoise = mc.u_blendNoise * (1.0 - overviewSoftness);
    let sharpness = mix(mc.u_sharpness, 1.0, overviewSoftness);
    let count = i32(mc.u_layerCount + 0.5);
    var wt = vec4f(0.0);
    var id = vec4i(0);
    let activeA = max(sign(paintA), vec4f(0.0)) * step(vec4f(1.0, 2.0, 3.0, 4.0), vec4f(f32(count)));
    let activeB = max(sign(paintB), vec4f(0.0)) * step(vec4f(5.0, 6.0, 7.0, 8.0), vec4f(f32(count)));
    let single = dot(activeA + activeB, vec4f(1.0)) == 1.0
        && blendNoise >= 0.0 && blendNoise <= 1.0 && sharpness > 0.0;
    if (single) {
        id.x = i32(dot(activeA, vec4f(0.0, 1.0, 2.0, 3.0)) + dot(activeB, vec4f(4.0, 5.0, 6.0, 7.0)));
        wt.x = 1.0;
    } else {
        for (var i = 0; i < 8; i = i + 1) {
            if (i >= count) { break; }
            var raw = 0.0;
            if (i < 4) { raw = paintA[i]; } else { raw = paintB[i - 4]; }
            if (raw <= 0.0) { continue; }
            var v = raw;
            if (blendNoise != 0.0) {
                let tileSize = tnTile(i);
                let wander = tnNoise(at.xz / (tileSize * 2.3) + vec2f(f32(i) * 11.0 + 3.0)) * 0.5
                           + tnNoise(at.xz / (tileSize * 0.45) + vec2f(f32(i) * 7.0 + 17.0)) * 0.3
                           + tnNoise(at.xz / (tileSize * 0.11) + vec2f(f32(i) * 5.0 + 29.0)) * 0.2;
                v *= mix(1.0, 0.35 + 1.3 * wander, blendNoise);
            }
            if (v > wt.w) {
                if (v > wt.x) { wt = vec4f(v, wt.xyz); id = vec4i(i, id.xyz); }
                else if (v > wt.y) { wt = vec4f(wt.x, v, wt.yz); id = vec4i(id.x, i, id.yz); }
                else if (v > wt.z) { wt = vec4f(wt.xy, v, wt.z); id = vec4i(id.xy, i, id.z); }
                else { wt.w = v; id.w = i; }
            }
        }
        // See the GLSL twin: ground no layer has a say in is the first layer's.
        if (wt.x <= 0.0) { wt.x = 1.0; }
        wt = pow(wt / wt.x, vec4f(sharpness));
        wt = wt / dot(wt, vec4f(1.0));
    }

    var albedo : array<vec3f, 4>;
    var bend : array<vec3f, 4>;
    var mask : array<vec3f, 4>;
    for (var k = 0; k < 4; k = k + 1) {
        albedo[k] = vec3f(0.0);
        bend[k] = vec3f(0.0);
        mask[k] = vec3f(1.0, 1.0, 0.0);
        if (wt[k] <= 1e-3) { continue; }
        let i = id[k];
        let tile = tnTile(i);
        let nearFar = tnNearFar(eye, tile, mc.u_antiTile);
        if (planes.y > 0.0) {
            let uv = at.xz / tile;
            let gx = dpx.xz / tile;
            let gy = dpy.xz / tile;
            let hexBlend = tnHexBlend(nearFar.x);
            let relief = mc.u_layerRelief * (1.0 - smoothstep(tile * 6.0, tile * ${LAYER_RELIEF_FADE_END}.0, eye));
            let facing = dot(N, toEye);
            var lean = vec2f(0.0);
            if (relief > 0.0 && facing > 0.0) {
                lean = (toEye - N * facing).xz / max(facing, 0.35) * relief;
                if (orthoFootprint > 0.0) {
                    let pixels = length(lean) * tile / orthoFootprint;
                    lean *= smoothstep(${LAYER_RELIEF_MIN_PIXELS}, 1.5, pixels);
                }
            }
            let parallax = dot(lean, lean) > 0.0;
            var plain : TnTap;
            var top : TnTap;
            if (hexBlend < 1.0) {
                var plainUV = uv;
                if (parallax) { plainUV = tnRelief(uv, i, gx, gy, false, lean); }
                plain = tnPlain(plainUV, i, gx, gy);
            }
            if (hexBlend > 0.0) {
                var hexUV = uv;
                if (parallax) { hexUV = tnRelief(uv, i, gx, gy, true, lean); }
                top = tnHex(hexUV, i, gx, gy, nearFar.x);
                if (hexBlend < 1.0) {
                    top.albedo = mix(plain.albedo, top.albedo, vec3f(hexBlend));
                    top.slope = mix(plain.slope, top.slope, vec2f(hexBlend));
                    top.mask = mix(plain.mask, top.mask, vec3f(hexBlend));
                }
            } else { top = plain; }
            if (nearFar.y > 0.01) {
                let big = tile * mc.u_farScale;
                let wide = tnWide(at.xz / big + vec2f(0.21), i, dpx.xz / big, dpy.xz / big);
                top.albedo = mix(top.albedo, wide.albedo, vec3f(nearFar.y));
                top.mask = mix(top.mask, wide.mask, vec3f(nearFar.y));
            }
            albedo[k] = top.albedo * planes.y;
            mask[k] = top.mask * planes.y;
            bend[k] = tnBend(top.slope, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), N) * planes.y;
        } else {
            mask[k] = vec3f(0.0);
        }
        let wallWide = max(nearFar.y, mc.u_wallBreak);
        let wallTile = tile * mc.u_farScale;
        if (planes.x > 0.0) {
            var x = tnPlain(at.zy / tile, i, dpx.zy / tile, dpy.zy / tile);
            if (wallWide > 0.01) {
                let wide = tnWide(at.zy / wallTile + vec2f(0.37), i, dpx.zy / wallTile, dpy.zy / wallTile);
                x.albedo = mix(x.albedo, wide.albedo, vec3f(wallWide));
                x.mask = mix(x.mask, wide.mask, vec3f(wallWide));
            }
            albedo[k] = albedo[k] + x.albedo * planes.x;
            mask[k] = mask[k] + x.mask * planes.x;
            bend[k] = bend[k] + tnBend(x.slope, vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), N) * planes.x;
        }
        if (planes.z > 0.0) {
            var z = tnPlain(at.xy / tile, i, dpx.xy / tile, dpy.xy / tile);
            if (wallWide > 0.01) {
                let wide = tnWide(at.xy / wallTile + vec2f(0.61), i, dpx.xy / wallTile, dpy.xy / wallTile);
                z.albedo = mix(z.albedo, wide.albedo, vec3f(wallWide));
                z.mask = mix(z.mask, wide.mask, vec3f(wallWide));
            }
            albedo[k] = albedo[k] + z.albedo * planes.z;
            mask[k] = mask[k] + z.mask * planes.z;
            bend[k] = bend[k] + tnBend(z.slope, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), N) * planes.z;
        }
        if (single) { return TnSurface(albedo[0], bend[0], mask[0]); }
    }
    var byHeight = 0.0;
    for (var k = 0; k < 4; k = k + 1) {
        if (wt[k] > 1e-3) { byHeight = byHeight + wt[k] * tnHeightBlend(id[k]); }
    }
    byHeight *= 1.0 - overviewSoftness;
    var weights = wt;
    if (byHeight != 0.0) {
        let painted = wt > vec4f(1e-3);
        let heights = select(vec4f(-1.0), vec4f(mask[0].b, mask[1].b, mask[2].b, mask[3].b) + wt * 1.5, painted);
        let top = max(max(heights.x, heights.y), max(heights.z, heights.w));
        let hw = select(vec4f(0.0), max(heights - (top - 0.35), vec4f(0.0)), painted);
        let hsum = hw.x + hw.y + hw.z + hw.w;
        weights = mix(wt, hw / max(hsum, 1e-4), vec4f(byHeight));
    }
    var s : TnSurface;
    s.albedo = vec3f(0.0);
    s.slope = vec3f(0.0);
    s.mask = vec3f(0.0);
    for (var k = 0; k < 4; k = k + 1) {
        let f = weights[k];
        s.albedo = s.albedo + albedo[k] * f;
        s.slope = s.slope + bend[k] * f;
        s.mask = s.mask + mask[k] * f;
    }
    return s;
}
`;
