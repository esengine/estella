// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    shaderLib.ts
 * @brief   Shader helpers more than one built-in shader is written with, each in GLSL and WGSL.
 *
 * One definition of each: a copy pasted into each shader drifts, and a fix that reaches one copy of an encoding (the normal a
 * pass writes, the noise a ray-marched effect is dithered with) leaves the shaders that read it disagreeing. A shader splices
 * the constant in place of the function. Plain strings, so an unused one is dropped from a bundle.
 */

/** An opaque pixel can reserve this alpha to opt into screen-space subsurface scattering. */
export const SCENE_SUBSURFACE_ALPHA = 0.996;
/** Fully covered depth-writing pixels include the subsurface marker, after target quantization. */
export const SCENE_FULL_COVERAGE_ALPHA = 0.995;

const HDR_TARGET_MAX = '65504.0';

/** Keep finite linear HDR results representable when the pass writes a half-float target. */
const hdrTargetScale = (declarePeak: string) => `
    // One scale for all signed channels keeps their ratios for later grading and tone mapping.
    ${declarePeak} = max(abs(colour.r), max(abs(colour.g), abs(colour.b)));
    if (peak > ${HDR_TARGET_MAX}) { return ${HDR_TARGET_MAX} / peak; }
    return 1.0;
`;

export const FIT_HDR_TARGET_GLSL = `float esHDRTargetScale(vec3 colour) {
#ifdef ES_LINEAR
${hdrTargetScale('float peak')}
#else
    return 1.0;
#endif
}
vec3 esFitHDRTarget(vec3 colour) {
    return colour * esHDRTargetScale(colour);
}`;

export const FIT_HDR_TARGET_WGSL = `fn esHDRTargetScale(colour : vec3f) -> f32 {${hdrTargetScale('let peak')}}
fn esFitHDRTarget(colour : vec3f) -> vec3f {
    return colour * esHDRTargetScale(colour);
}`;

/** Fit an added HDR layer without changing the base colour held by another pass. */
const fitHDRComposite = (vec: string, declare: (name: string) => string) => `
#ifdef ES_LINEAR
    if (max(abs(combined.r), max(abs(combined.g), abs(combined.b))) > ${HDR_TARGET_MAX}) {
        ${declare('addition')} = combined - base;
        ${declare('room')} = max(${vec}(${HDR_TARGET_MAX}) - sign(addition) * base, ${vec}(0.0));
        ${declare('fit')} = room / max(abs(addition), ${vec}(1e-20));
        return base + addition * min(1.0, min(fit.r, min(fit.g, fit.b)));
    }
#endif
    return combined;`;

export const FIT_HDR_COMPOSITE_GLSL = `vec3 esFitHDRComposite(vec3 base, vec3 combined) {${fitHDRComposite('vec3', (name) => `vec3 ${name}`)}
}`;
export const FIT_HDR_COMPOSITE_WGSL = `fn esFitHDRComposite(base : vec3f, combined : vec3f) -> vec3f {${fitHDRComposite('vec3f', (name) => `let ${name}`)}
}`;

/** Height above a split world altitude, in a frame drawn relative to the camera's render origin. */
export const WORLD_HEIGHT_GLSL = `float heightAboveWorldLevel(float localY, float level, float levelLow) {
    // With no rebasing, localY itself can be as large as level. Cancel those
    // terms before adding the low parts. Clamps keep the sums in this order.
    float high = clamp(u_renderOrigin.y - level, -1e30, 1e30);
    float relative = clamp(high + localY, -1e30, 1e30);
    return relative + (u_renderOriginLow.y - levelLow);
}`;

/** World units per pixel in the camera plane. A perspective pixel grows with view depth. */
export const VIEW_PLANE_PIXEL_GLSL = `
highp float viewPlaneWorldPerPixel(highp vec3 at) {
    highp float sy = length(vec3(u_projection[0][1], u_projection[1][1], u_projection[2][1]));
    highp float depth = u_camera.w > 0.5 ? max((u_projection * vec4(at, 1.0)).w, 1e-3) : 1.0;
    return 2.0 * depth / max(sy * u_viewport.y, 1e-6);
}
`;

export const VIEW_PLANE_PIXEL_WGSL = `
fn viewPlaneWorldPerPixel(at : vec3f) -> f32 {
    let sy = length(vec3f(frame.projection[0][1], frame.projection[1][1], frame.projection[2][1]));
    var depth = 1.0;
    if (frame.camera.w > 0.5) { depth = max((frame.projection * vec4f(at, 1.0)).w, 1e-3); }
    return 2.0 * depth / max(sy * tc.u_viewport.y, 1e-6);
}
`;

/** Mesh-shadow weight of the directional light selected in the frame's light block. */
export const SUN_MESH_SHADOW_GLSL = `float sunMeshShadowStrength(ivec2 tiles) {
    int sun = int(u_shadowParams.z) - 1;
    if (sun < 0 || u_shadowParams.x < 0.5 || tiles.y <= 0) return 0.0;
    return u_lights[sun].falloff.z;
}`;

/** Directional visibility for lit water and spray, including the light's mesh-shadow strength. */
export const SURFACE_SUN_VISIBILITY_GLSL = `${SUN_MESH_SHADOW_GLSL}
float sunSurfaceVisibility(vec3 worldPos, ivec2 tiles) {
#ifdef ES_RECEIVE_SHADOW
    float strength = sunMeshShadowStrength(tiles);
    if (strength > 0.0) {
        return 1.0 - strength * (1.0 - sunVisibility(worldPos, tiles.x, tiles.y));
    }
#endif
    return 1.0;
}`;

/** Sample the scene copy at the projected pixel. Its depth stores a discrete receiver and sky flag. */
export const SCENE_COPY_GLSL = `vec2 sceneCopyUv(vec3 worldPos) {
    vec4 clip = u_projection * vec4(worldPos, 1.0);
    return clamp(clip.xy / max(clip.w, 1e-4) * 0.5 + 0.5, vec2(0.0), vec2(1.0));
}
vec4 sceneDepthAt(vec2 uv) {
    ivec2 size = textureSize(u_sceneDepthMap, 0);
    return texelFetch(u_sceneDepthMap, clamp(ivec2(uv * vec2(size)), ivec2(0), size - ivec2(1)), 0);
}`;

/** Broaden sharp specular lobes over the change of the unperturbed normal within a pixel. */
export const NORMAL_SPECULAR_AA_GLSL = `float normalSpecularKernel(highp vec3 dndx, highp vec3 dndy) {
    float variance = 0.25 * (dot(dndx, dndx) + dot(dndy, dndy));
    return min(2.0 * variance, 0.18);
}`;

export const NORMAL_SPECULAR_AA_WGSL = `fn normalSpecularKernel(dndx : vec3f, dndy : vec3f) -> f32 {
    let variance = 0.25 * (dot(dndx, dndx) + dot(dndy, dndy));
    return min(2.0 * variance, 0.18);
}`;

/** Broaden sharp specular lobes over the directions a perspective pixel sees. Use before fragment discards. */
export const VIEW_SPECULAR_AA_GLSL = `float viewSpecularKernel(vec3 viewDir) {
    // Near the peak, the half-vector moves about half as far as the view direction.
    vec3 dx = dFdx(viewDir), dy = dFdy(viewDir);
    return min(0.125 * (dot(dx, dx) + dot(dy, dy)), 0.18);
}
float viewFilteredRoughness(float roughness, float kernel) {
    float alpha = roughness * roughness;
    return sqrt(sqrt(min(alpha * alpha + kernel, 1.0)));
}`;

export const VIEW_SPECULAR_AA_WGSL = `fn viewSpecularKernel(viewDir : vec3f) -> f32 {
    let dx = dpdx(viewDir);
    let dy = dpdy(viewDir);
    return min(0.125 * (dot(dx, dx) + dot(dy, dy)), 0.18);
}
fn viewFilteredRoughness(roughness : f32, kernel : f32) -> f32 {
    let alpha = roughness * roughness;
    return sqrt(sqrt(min(alpha * alpha + kernel, 1.0)));
}`;

/** Length along the longest axis of the surface spanned by one pixel. */
export const PIXEL_FOOTPRINT_GLSL = `float pixelFootprintMajorAxis(vec3 dx, vec3 dy) {
    float xx = dot(dx, dx), yy = dot(dy, dy), xy = dot(dx, dy);
    return sqrt(0.5 * (xx + yy + length(vec2(xx - yy, 2.0 * xy))));
}`;

export const PIXEL_FOOTPRINT_WGSL = `fn pixelFootprintMajorAxis(dx : vec3f, dy : vec3f) -> f32 {
    let xx = dot(dx, dx);
    let yy = dot(dy, dy);
    let xy = dot(dx, dy);
    return sqrt(0.5 * (xx + yy + length(vec2f(xx - yy, 2.0 * xy))));
}`;

/** Octahedral normal encoding: a unit vector in two [0, 1] channels, which is what an 8-bit target can hold. Every pass that writes the surface target (normal + roughness) encodes with this, and every effect that reads it decodes the inverse, so there is one copy. */
export const PACK_NORMAL_GLSL = `vec2 packNormal(vec3 n) {
    n /= (abs(n.x) + abs(n.y) + abs(n.z));
    vec2 sgn = vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    vec2 e = n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * sgn;
    return e * 0.5 + 0.5;
}`;

/** Weight of a water pattern whose cells or crests are crossed by the pixel. */
export const WATER_DETAIL_VISIBILITY_GLSL = `float waterDetailVisibility(float repeatsPerPixel) {
    return 1.0 - smoothstep(0.12, 0.45, repeatsPerPixel);
}`;

/** Surface record written by water when the frame asks for a G-buffer. */
export const WATER_SURFACE_GLSL = `${PACK_NORMAL_GLSL}
vec4 packWaterSurface(vec3 normal, float roughness) {
    return vec4(packNormal(normal), roughness, 0.72);
}`;

export const SCENE_LOG_DEPTH_GLSL = `#ifdef ES_LOG_SCENE_DEPTH
    gl_FragDepth = u_perspectiveClipPlanes.z > 0.5
        ? sceneFragmentLogDepth(1.0 / gl_FragCoord.w, u_perspectiveClipPlanes.xy, false)
        : gl_FragCoord.z;
#endif`;

export const SCENE_SURFACE_OUT_WGSL = `#if defined(ES_GBUFFER) || defined(ES_LOG_SCENE_DEPTH)
struct FragOut {
    @location(0) color : vec4f,
#ifdef ES_GBUFFER
    @location(1) surface : vec4f,
    @location(2) albedo : vec4f,
#endif
#ifdef ES_LOG_SCENE_DEPTH
    @builtin(frag_depth) depth : f32,
#endif
};
#endif`;

export const SCENE_LOG_DEPTH_WGSL = `#ifdef ES_LOG_SCENE_DEPTH
    frag.depth = v.pos.z;
    if (frame.perspectiveClipPlanes.z > 0.5) {
        frag.depth = sceneFragmentLogDepth(1.0 / v.pos.w, frame.perspectiveClipPlanes.xy, false);
    }
#endif`;

/** {@link PACK_NORMAL_GLSL} in WGSL. */
export const PACK_NORMAL_WGSL = `fn packNormal(n : vec3f) -> vec2f {
    let a = n / (abs(n.x) + abs(n.y) + abs(n.z));
    let sgn = vec2f(select(-1.0, 1.0, a.x >= 0.0), select(-1.0, 1.0, a.y >= 0.0));
    var e = a.xy;
    if (a.z < 0.0) { e = (vec2f(1.0) - abs(a.yx)) * sgn; }
    return e * 0.5 + 0.5;
}`;
/**
 * How a strand of hair is lit, one definition for the Strands shader's ribbons and the Hair shader's baked cards, so both look alike.
 * strandNormal: across the strand toward the eye, turned `across` (-1..1) round it; strandRootShade and strandOcclusion: how much
 * darker, and how occluded, a strand is at `t` (0 the root, 1 the tip).
 */
export const STRAND_LOOK_GLSL = `highp vec3 strandNormal(highp vec3 T, highp vec3 viewDir, float across) {
    highp vec3 N = viewDir - T * dot(viewDir, T);
    N = dot(N, N) > 1e-8 ? normalize(N) : cross(T, abs(T.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0));
    highp vec3 B = normalize(cross(T, N));
    return normalize(N * sqrt(max(1.0 - across * across, 0.0)) + B * across);
}
float strandRootShade(float t, float rootDark) { return mix(1.0, 0.35 + 0.65 * t, rootDark); }
float strandOcclusion(float t) { return mix(0.6, 1.0, t); }`;

/** Interleaved gradient noise (Jimenez 2014): a per-pixel dither in [0, 1) from a pixel coordinate, the jitter behind every ray-marched effect. */
export const IGN_GLSL = `float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}`;
/** {@link IGN_GLSL} in WGSL. */
export const IGN_WGSL = `fn ign(p : vec2f) -> f32 {
    return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}`;
/** A hash from a 3D point to [0, 1) (Dave Hoskins, "hash without sine"): stable across GPUs, unlike the sin hashes. */
export const HASH13_GLSL = `float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}`;
/** {@link HASH13_GLSL} in WGSL. */
export const HASH13_WGSL = `fn hash13(p0 : vec3f) -> f32 {
    var p = fract(p0 * 0.1031);
    p = p + dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}`;
/** Smooth 3D value noise in [0, 1). Calls hash13, so include HASH13 before it. */
export const VALUE_NOISE3_GLSL = `float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x);
    float b = mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x);
    float c = mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x);
    float d = mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}`;
/** {@link VALUE_NOISE3_GLSL} in WGSL. */
export const VALUE_NOISE3_WGSL = `fn vnoise(p : vec3f) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    let a = mix(hash13(i), hash13(i + vec3f(1, 0, 0)), f.x);
    let b = mix(hash13(i + vec3f(0, 1, 0)), hash13(i + vec3f(1, 1, 0)), f.x);
    let c = mix(hash13(i + vec3f(0, 0, 1)), hash13(i + vec3f(1, 0, 1)), f.x);
    let d = mix(hash13(i + vec3f(0, 1, 1)), hash13(i + vec3f(1, 1, 1)), f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}`;
/** Henyey-Greenstein phase with g = 0.55: how much light a particle scatters toward the viewer, strongly forward. */
export const PHASE_HG_GLSL = `float phaseHG(float cosine) {
    const float g = 0.55;
    return (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosine, 1e-3), 1.5) * 0.25;
}`;
/** {@link PHASE_HG_GLSL} in WGSL. */
export const PHASE_HG_WGSL = `fn phaseHG(cosine : f32) -> f32 {
    let g = 0.55;
    return (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosine, 1e-3), 1.5) * 0.25;
}`;
/** A sine hash from a number to [0, 1). */
export const HASH11_GLSL = `float hash11(float n) { return fract(sin(n * 127.1) * 43758.5453); }`;
/** {@link HASH11_GLSL} in WGSL. */
export const HASH11_WGSL = `fn hash11(n : f32) -> f32 { return fract(sin(n * 127.1) * 43758.5453); }`;
/** A sine hash from a 2D point to [0, 1). */
export const HASH21_GLSL = `float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`;
/** {@link HASH21_GLSL} in WGSL. */
export const HASH21_WGSL = `fn hash21(p : vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }`;
/** Stable 2D random values from integer cell coordinates. */
export const CELL_HASH_GLSL = `vec2 hash2dCell(highp ivec2 p) {
    highp uvec2 cell = uvec2(p);
    highp uint seed = cell.x * 0x9e3779b9u + cell.y * 0x85ebca6bu;
    highp uvec2 h = uvec2(seed, seed + 0x68bc21ebu);
    h = (h ^ (h >> uvec2(16u))) * 0x85ebca6bu;
    h = (h ^ (h >> uvec2(13u))) * 0xc2b2ae35u;
    h = h ^ (h >> uvec2(16u));
    return vec2(h >> uvec2(8u)) * (1.0 / 16777216.0);
}`;

export const CELL_HASH_WGSL = `fn hash2dCell(p : vec2i) -> vec2f {
    let cell = bitcast<vec2u>(p);
    let seed = cell.x * 0x9e3779b9u + cell.y * 0x85ebca6bu;
    var h = vec2u(seed, seed + 0x68bc21ebu);
    h = (h ^ (h >> vec2u(16u))) * 0x85ebca6bu;
    h = (h ^ (h >> vec2u(13u))) * 0xc2b2ae35u;
    h = h ^ (h >> vec2u(16u));
    return vec2f(h >> vec2u(8u)) * (1.0 / 16777216.0);
}`;

/** The repeat period of smooth, world-anchored 2D noise, in lattice cells. */
export const PERIODIC_NOISE2D_CELLS = 4096;
export const PERIODIC_NOISE2D_GLSL = `${CELL_HASH_GLSL}
float periodicNoise2d(vec2 p) {
    const float period = ${PERIODIC_NOISE2D_CELLS}.0;
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    // Wrap the cell and its neighbour independently to interpolate continuously across the period.
    vec2 cell = mod(floor(p) + period * 0.5, period) - period * 0.5;
    vec2 next = cell + 1.0 - step(vec2(period * 0.5 - 1.0), cell) * period;
    return mix(mix(hash2dCell(ivec2(cell)).x, hash2dCell(ivec2(next.x, cell.y)).x, f.x),
               mix(hash2dCell(ivec2(cell.x, next.y)).x, hash2dCell(ivec2(next)).x, f.x), f.y);
}`;

/** Smooth 2D value noise in [0, 1) over a sine hash (hash2d), the dissolve material's and the material graph's Noise node. */
export const NOISE2D_GLSL = `float hash2d(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float noise2d(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash2d(i), hash2d(i + vec2(1.0, 0.0)), f.x),
               mix(hash2d(i + vec2(0.0, 1.0)), hash2d(i + vec2(1.0, 1.0)), f.x), f.y);
}`;
export const NOISE2D_WGSL = `fn hash2d(p : vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453123); }
fn noise2d(p : vec2f) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash2d(i), hash2d(i + vec2f(1.0, 0.0)), f.x),
               mix(hash2d(i + vec2f(0.0, 1.0)), hash2d(i + vec2f(1.0, 1.0)), f.x), f.y);
}`;
