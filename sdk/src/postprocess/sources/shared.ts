// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    shared.ts
 * @brief   The GLSL/WGSL fragments more than one post-process effect's shader is built from.
 */

import { FIT_HDR_TARGET_GLSL, PERIODIC_NOISE2D_GLSL, SCENE_FULL_COVERAGE_ALPHA } from '../../render/shaderLib';
import { PUDDLE_NOISE, WET_SPOT_NOISE, surfaceNoiseGlsl, surfaceNoiseParams } from '../surfaceNoise';

export { FIT_HDR_TARGET_GLSL, FIT_HDR_TARGET_WGSL } from '../../render/shaderLib';

export const SKY_SUN_HORIZON_PARAMS = `#pragma param u_skyHorizonWeight float default(0) ui(hidden)
#pragma param u_skyHorizonFallbackWeight float default(0) ui(hidden)
#pragma param u_skyHorizonAlignedWeight float default(0) ui(hidden)
#pragma param u_skyHorizonSunX float default(0) ui(hidden)
#pragma param u_skyHorizonSunY float default(0) ui(hidden)
#pragma param u_skyHorizonSunZ float default(0) ui(hidden)
#pragma param u_skyUpX float default(0) ui(hidden)
#pragma param u_skyUpY float default(1) ui(hidden)
#pragma param u_skyUpZ float default(0) ui(hidden)
#pragma param u_skyHorizonMin float default(0) ui(hidden)
#pragma param u_skyHorizonMax float default(0) ui(hidden)`;

export const SKY_SUN_HORIZON_GLSL = `float skySunHorizonWeight(vec4 sceneSun) {
    if (sceneSun.w <= 0.5) return u_skyHorizonFallbackWeight;
    if (u_skyHorizonAlignedWeight > 0.0) {
        vec3 authored = vec3(u_skyHorizonSunX, u_skyHorizonSunY, u_skyHorizonSunZ);
        if (all(lessThanEqual(abs(sceneSun.xyz - authored), vec3(1e-5)))) return u_skyHorizonAlignedWeight;
    }
    return u_skyHorizonWeight;
}

float skySunVisibility(vec3 sun, float weight, float transmission) {
    if (weight <= 0.0) return 1.0;
    float height = dot(sun, vec3(u_skyUpX, u_skyUpY, u_skyUpZ));
    float visible = smoothstep(u_skyHorizonMin, u_skyHorizonMax, height);
    // Apply horizon and sky attenuation together so the retained background is counted only once.
    return mix(1.0, visible * transmission, weight);
}`;

export const SCENE_ALPHA_COVERAGE_PARAM = '#pragma param u_sceneAlphaIsCoverage float default(0) ui(hidden)';

// Only the scene awaiting sky composition carries fractional surface coverage.
// A subsurface marker represents a full pixel, and additive light covers none of it.
export function sceneCoverageGlsl(alpha: string): string {
    return `(u_sceneAlphaIsCoverage > 0.5 && ${alpha} < ${SCENE_FULL_COVERAGE_ALPHA} ? ${alpha} : 1.0)`;
}

export const EXPOSURE_COVERAGE_GLSL = `float exposureCoverage(float alpha) {
    // Resolved edges carry premultiplied colour. Only the renderer can identify
    // coverage, and zero-alpha light can still be additive.
    return u_sceneAlphaIsCoverage > 0.5 && alpha > 0.0 && alpha < 1.0 ? alpha : 1.0;
}`;

export const EXPOSURE_LUMINANCE_GLSL = `float exposureLuminance(vec3 colour) {
#ifndef ES_LINEAR
    // A gamma frame holds codes. Meter the light that those codes represent.
    colour = srgbToLinear(colour);
#endif
    return dot(colour, vec3(0.2126, 0.7152, 0.0722));
}`;

export const EXPOSURE_GAIN_GLSL = `vec3 applyExposureGain(vec3 colour, float coverage, float gain) {
#ifdef ES_LINEAR
    return colour * gain;
#else
    return linearToSrgb(srgbToLinear(colour / coverage) * gain) * coverage;
#endif
}`;

/**
 * Depth-reading helpers the three SSAO passes share, in both languages. One
 * definition each: a fix that reached only the first of three copies compiled
 * fine and drew a black screen.
 */
export const SSAO_GLSL = `/// A texel of the pass's uv, which runs up the screen on both backends. Its inverse round-trips through that uv.
ivec2 screenTexel(vec2 uv, ivec2 size) {
    return clamp(ivec2(uv * vec2(size)), ivec2(0), size - ivec2(1));
}
vec2 uvOfTexel(ivec2 t, ivec2 size) {
    return (vec2(t) + 0.5) / vec2(size);
}
/// The one place the row order matters: GL numbers rows from the BOTTOM, so a
/// screen texel is already the row.
float depthAt(ivec2 t, ivec2 size) {
    ivec2 q = clamp(t, ivec2(0), size - ivec2(1));
    return texelFetch(u_sceneDepth, q, 0).r;
}
vec3 worldAt(ivec2 t, ivec2 size) {
    ivec2 q = clamp(t, ivec2(0), size - ivec2(1));
    return worldFromDepth(uvOfTexel(q, size), depthAt(q, size));
}
/// World distance per unit of window depth at this pixel, extrapolated in screen-linear reciprocal view depth.
float screenDepthDelta(float sampleDepth, float centreDepth) {
    if (u_perspectiveClipPlanes.z <= 0.5) return sampleDepth - centreDepth;
    float span = log2(u_perspectiveClipPlanes.y) - log2(u_perspectiveClipPlanes.x);
    return 1.0 - exp2((centreDepth - sampleDepth) * span);
}
/// One derivative here replaces an un-projection per tap. Measured rather than
/// assumed, so it holds for both projections.
float worldPerDepth(vec2 uv, float d, vec3 P) {
    if (u_perspectiveClipPlanes.z > 0.5) {
        // The derivative of distance with respect to relative reciprocal depth
        // at the centre of the tap is the distance to that centre.
        return max(length(P - u_camera.xyz), 1e-6);
    }
    float e = max((1.0 - d) * 0.01, 1e-5);
    // Signed so the probe stays inside the depth range at the far plane.
    float de = d + e > 1.0 ? -e : e;
    return length(worldFromDepth(uv, d + de) - P) / abs(de);
}`;

export const SURFACE_DEPTH_GLSL = `${SSAO_GLSL}
/// One positive texel step along a surface, following the local depth slope across a crease.
/// At a viewport edge only the inward neighbour is real. The clamped tap would always
/// win with a zero depth difference and make the reconstructed normal degenerate.
vec3 surfaceTexelStep(ivec2 c, ivec2 axis, ivec2 size, float d, vec3 P) {
    float lo = depthAt(c - axis, size);
    float hi = depthAt(c + axis, size);
    bool first = c.x < axis.x || c.y < axis.y;
    bool last = c.x + axis.x >= size.x || c.y + axis.y >= size.y;
    float dl = screenDepthDelta(lo, d);
    float dh = screenDepthDelta(hi, d);
    bool ahead = first || (!last && abs(dh) < abs(dl));
    // At a crease the nearer depth can belong to the other face. Only when the
    // two slopes disagree, test which side extrapolates back to this texel.
    // Ordinary window depth and relative reciprocal depth are both planar.
    float span = max(abs(dl), abs(dh));
    // Ignore sub-percent slope changes and a few depth codes of quantization.
    float noise = u_perspectiveClipPlanes.z > 0.5 ? 1e-5 : 4.0 / 16777216.0;
    if (abs(dl + dh) > max(0.01 * span, noise) && lo < 1.0 && hi < 1.0
            && c.x >= 2 * axis.x && c.y >= 2 * axis.y
            && c.x + 2 * axis.x < size.x && c.y + 2 * axis.y < size.y) {
        float left = depthAt(c - 2 * axis, size);
        float right = depthAt(c + 2 * axis, size);
        float el = abs(screenDepthDelta(left, d) - 2.0 * dl);
        float eh = abs(screenDepthDelta(right, d) - 2.0 * dh);
        // A thin feature may have no continuation on either side. Keep the
        // nearest neighbour unless one side fits the centre substantially better.
        if (right < 1.0 && eh < 0.125 * span && eh < 0.5 * el) ahead = true;
        if (left < 1.0 && el < 0.125 * span && el < 0.5 * eh) ahead = false;
    }
    ivec2 tap = ahead ? c + axis : c - axis;
    float z = ahead ? hi : lo;
    // A one-texel dimension or a missing surface still has a pixel span at the centre depth.
    vec3 neighbour = worldFromDepth(uvOfTexel(tap, size), (first || last) && z >= 1.0 ? d : z);
    return ahead ? neighbour - P : P - neighbour;
}`;

export const OBJECT_MOTION_DEPTH_GLSL = `bool objectMotionMatchesDepth(vec4 velocity, float sceneDepth) {
    // Velocity stores full-precision window depth. Allow a few 24-bit depth steps for rasterization
    // and depth-buffer rounding. A wider tolerance lets hidden objects drive motion at distant pixels.
    return velocity.a > 0.5 && abs(velocity.b - sceneDepth) <= 4.0 / 16777216.0;
}`;

// Reduced AO texel centres can land exactly between scene depth texels. Resolve
// that tie identically when drawing the gather and when reconstructing its taps.
export const AO_GRID_GLSL = `ivec2 aoDepthTexel(vec2 uv, ivec2 size) {
    return screenTexel(uv + vec2(2e-7), size);
}
float aoDepthPlaneGap(float sampleDepth, float centreDepth, float planeDelta) {
    if (u_perspectiveClipPlanes.z <= 0.5) return sampleDepth - (centreDepth + planeDelta);
    return screenDepthDelta(sampleDepth, centreDepth) - planeDelta;
}
/// Depth change per texel along the surface. A strand a texel wide has no plane
/// to continue when its two neighbours are both past the limit and disagree.
float depthSlope(ivec2 c, ivec2 axis, ivec2 size, float d, float limit) {
    float ahead = screenDepthDelta(depthAt(c + axis, size), d);
    float behind = -screenDepthDelta(depthAt(c - axis, size), d);
    float nearer = abs(ahead) < abs(behind) ? ahead : behind;
    return abs(nearer) > limit && abs(ahead - behind) > limit ? 0.0 : nearer;
}`;

/**
 * Where puddles lie, in both languages: a value-noise field over the ground's world xz, cut at a level the
 * coverage sets. A function of the WORLD position alone, so the rain effect (which darkens a puddle and
 * rings it) and the reflections effect (which makes it a mirror) draw the same puddles by being given the
 * same two numbers, and neither has to tell the other where they are.
 */
export const WET_SURFACE_PHASE_PARAMS = `${surfaceNoiseParams(PUDDLE_NOISE)}
${surfaceNoiseParams(WET_SPOT_NOISE)}`;

const PUDDLE_GLSL = `
float puddleMask(vec2 xz, float coverage) {
    if (coverage <= 0.0) return 0.0;
    float n = ${surfaceNoiseGlsl(PUDDLE_NOISE, 'xz')};
    float t = 0.78 - coverage * 0.42;
    return smoothstep(t - 0.03, t + 0.03, n);
}`;

/**
 * The wet ground map (wetGround.ts) read, for the rain and the reflections effects: they declare `u_wetMap` and the four window values. wetGroundAt(xz) is
 * (wetness, depth of standing water, hollow, 1) inside the map and w 0 past it. wetSpots turns a surface wetting toward `target` into the drops'
 * dark spots running together: all of it once it is as wet as the weather says, or drying from wetter. pixel is how far a pixel reaches
 * on the surface, which blurs spots it cannot hold into their share.
 */
const WET_MAP_GLSL = `
vec4 wetGroundAt(vec2 xz) {
    if (u_wetMapSize <= 0.0) return vec4(0.0);
    vec2 uv = (xz - vec2(u_wetMapX, u_wetMapZ)) / u_wetMapSize;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec4(0.0);
    vec4 m = textureLod(u_wetMap, uv, 0.0);
    return vec4(m.rg, m.a, 1.0);
}
float wetSpots(vec2 xz, float wet, float target, float pixel) {
    float share = wet / max(max(target, wet), 1e-4);
    if (share >= 0.999) return wet;
    // Drops a few centimetres across, a little more of them in patches a third of a metre across that the rain finds first.
    float drop = ${WET_SPOT_NOISE.layers[0]!.scale} * u_wetMapMetre;
    float n = ${surfaceNoiseGlsl(WET_SPOT_NOISE, 'xz')};
    // Two octaves of value noise gather about a half: spread back out near evenly, so as much of the ground is in spots as it is wet.
    n = clamp((n - 0.5) * 3.2 + 0.5, 0.0, 1.0);
    // A place is in a spot once the ground is as much wet as its noise: none of it at 0, all of it at 1.
    float spots = smoothstep(0.9 * n, 0.9 * n + 0.1, share);
    return max(target, wet) * mix(spots, share, smoothstep(0.5, 2.0, pixel / drop));
}
// How much of a place a pool covers, from how deep the water stands there (world units): all of it from a centimetre.
float wetPoolCoverage(float depth) {
    return clamp(depth / (0.01 * u_wetMapMetre), 0.0, 1.0);
}`;

export const WET_SURFACE_GLSL = `${PERIODIC_NOISE2D_GLSL}
${PUDDLE_GLSL}
${WET_MAP_GLSL}`;

/**
 * Where water gathers. Standing water collects in the low places of a surface and is gone from its crowns, so the
 * coverage the author asked for is not the same everywhere: it is measured against the ground around, three rings of eight
 * depth taps whose reach is the size of a pool. A point lower than what surrounds it (by up to a rim's height) holds
 * more of the water, one that stands above it holds less, and flat ground keeps the coverage it was given — where the
 */
export const BASIN_GLSL = `
float basinCoverage(ivec2 c, ivec2 size, vec3 P, float coverage, float scale) {
    if (coverage <= 0.0) return 0.0;
    // How big a pixel is in the world here, which says how many of them a pool's reach is.
    float pixel = length(worldAt(c + ivec2(1, 0), size) - P);
    float reach = scale * 1.2;
    float r = clamp(reach / max(pixel, 1e-3), 3.0, 80.0);
    // A rise this high is a rim: more than that is a wall or a prop, which is not what water gathers against.
    float rim = reach * 0.12;
    float sum = 0.0;
    // Three rings, so a rise of any width between here and the edge of the reach has taps on it.
    for (int k = 1; k <= 3; ++k) {
        float rk = r * float(k) / 3.0;
        for (int i = 0; i < 8; ++i) {
            float a = (float(i) + 0.5 * float(k)) * 0.7853982;
            ivec2 t = clamp(c + ivec2(floor(vec2(cos(a), sin(a)) * rk + 0.5)), ivec2(0), size - ivec2(1));
            float depth = texelFetch(u_sceneDepth, t, 0).r;
            if (depth >= 1.0) continue;
            float rise = worldFromDepth(uvOfTexel(t, size), depth).y - P.y;
            sum += clamp(rise, -rim, rim) * step(abs(rise), reach);
        }
    }
    float basin = clamp(sum / (24.0 * rim) * 3.0, -1.0, 1.0);
    return clamp(coverage * (1.0 + 2.2 * basin), 0.0, 1.0);
}`;

/**
 * Reading the scene's surface record, in both languages: what each pixel IS, as the scene's own shaders
 * wrote it beside the colour — octahedral normal in rg, roughness in b, metalness in a (a is 0 where nothing
 * wrote, and 0.75 + 0.25 * metalness where something did, so that an edge multisampling averaged with an
 * unwritten pixel — at most 0.5 — is told from a surface; water's 0.72 is one rain leaves dry). An effect that wants it says `#pragma gbuffer`,
 */
export const GBUFFER_GLSL = `
struct Surface { vec3 normal; float roughness; float metallic; bool known; bool water; };
Surface readSurface(ivec2 t) {
    vec4 g = texelFetch(u_gbuffer, t, 0);
    Surface s;
    s.known = g.a > 0.7;
    s.water = g.a > 0.7 && g.a < 0.735;
    vec2 f = g.rg * 2.0 - 1.0;
    vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
    float k = clamp(-n.z, 0.0, 1.0);
    n.xy += vec2(n.x >= 0.0 ? -k : k, n.y >= 0.0 ? -k : k);
    s.normal = normalize(n);
    s.roughness = g.b;
    s.metallic = clamp((g.a - 0.75) / 0.25, 0.0, 1.0);
    return s;
}`;

/**
 * Environment sampling for effects (GLSL and WGSL), mirroring the engine's envRadiance and ReflectionStore's
 * probe rule; change both together.
 */
export const ENV_GLSL = `
vec3 envDirection(vec3 d) {
    float a = -u_envTint.a;
    float s = sin(a);
    float c = cos(a);
    return vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
}
vec2 envOctahedral(vec3 d) {
    vec2 p = d.xz / max(abs(d.x) + abs(d.y) + abs(d.z), 1e-6);
    if (d.y < 0.0) {
        p = (1.0 - abs(p.yx)) * vec2(p.x >= 0.0 ? 1.0 : -1.0, p.y >= 0.0 ? 1.0 : -1.0);
    }
    return p * 0.5 + 0.5;
}
// One mip of one column: 0 the sky, which turns with the environment; a probe's, baked in world space, does not.
vec3 envColumnMip(vec3 R, float mip, float column) {
    float face = u_envParams.w;
    float size = face * exp2(-mip);
    float yOff = 2.0 * face * (1.0 - exp2(-mip)) + 2.0 * mip;
    float col = face + 2.0;
    float atlasW = col * u_reflParams.x;
    float atlasH = 2.0 * face * (1.0 - exp2(-(u_envParams.z + 1.0))) + 2.0 * (u_envParams.z + 1.0);
    vec2 uv = envOctahedral(column < 0.5 ? envDirection(R) : R);
    vec2 lo = vec2(column * col + 0.5, yOff + 0.5);
    vec2 hi = vec2(column * col + size + 1.5, yOff + size + 1.5);
    vec2 px = clamp(vec2(column * col + 1.0 + uv.x * size, yOff + 1.0 + uv.y * size), lo, hi);
    vec4 t = textureLod(u_environment, px / vec2(atlasW, atlasH), 0.0);
    return t.rgb * t.rgb * (t.a * t.a * u_envParams.y);
}
vec3 envSkyMip(vec3 R, float mip) {
    return envColumnMip(R, mip, 0.0);
}
/// The reflection probe a point stands in, as the meshes are given theirs: the smallest box that holds it; 0, the sky, outside
/// every one. Column i's box is u_reflBox[2i - 2] to [2i - 1]; a column no probe holds has an empty box.
float envColumnAt(vec3 P) {
    float best = 0.0, bestSize = 0.0;
    for (int i = 0; i < 15; ++i) {
        if (float(i) >= u_reflParams.x - 1.0) break;
        vec3 lo = u_reflBox[i * 2].xyz, hi = u_reflBox[i * 2 + 1].xyz;
        vec3 e = hi - lo;
        float size = e.x * e.y * e.z;
        if (size <= 0.0 || any(lessThan(P, lo)) || any(greaterThan(P, hi))) continue;
        if (best < 0.5 || size < bestSize) { best = float(i + 1); bestSize = size; }
    }
    return best;
}
/// Where the reflected ray leaves the probe's box, aimed from its middle: what makes a reflection slide across a wall as the eye
/// moves instead of being painted onto it.
vec3 envProbeDirection(vec3 R, vec3 P, float column) {
    int i = int(column) * 2 - 2;
    vec3 lo = u_reflBox[i].xyz, hi = u_reflBox[i + 1].xyz;
    vec3 d = max(abs(R), vec3(1e-6)) * (step(vec3(0.0), R) * 2.0 - 1.0);
    vec3 far = max((hi - P) / d, (lo - P) / d);
    float t = min(min(far.x, far.y), far.z);
    if (!(t > 0.0)) return R;
    return (P + R * t) - (lo + hi) * 0.5;
}
/// The sky's reflection along a direction at a roughness: two mips of the atlas blended, and tinted by the ambient
/// light that owns the environment — what the mesh shaders add to the flat ambient term for a reflection.
vec3 envSky(vec3 R, float roughness) {
    float lod = clamp(roughness, 0.0, 1.0) * u_envParams.z;
    float lo = floor(lod);
    vec3 a = envSkyMip(R, lo);
    vec3 b = envSkyMip(R, min(lo + 1.0, u_envParams.z));
    return mix(a, b, lod - lo) * u_envTint.rgb;
}
/// What a surface at P reflects along R where the screen holds nothing: its reflection probe's bake, toned as the weather says
/// (the baked columns hold all the light that reached the probe, sky and bounces alike), or the sky outside every probe.
vec3 envReflection(vec3 R, float roughness, vec3 P) {
    float column = envColumnAt(P);
    if (column < 0.5) return envSky(R, roughness);
    vec3 dir = envProbeDirection(R, P, column);
    float lod = clamp(roughness, 0.0, 1.0) * u_envParams.z;
    float lo = floor(lod);
    vec3 baked = mix(envColumnMip(dir, lo, column), envColumnMip(dir, min(lo + 1.0, u_envParams.z), column), lod - lo);
    float grey = dot(baked, vec3(0.2126, 0.7152, 0.0722));
    return mix(vec3(grey), baked, u_reflParams.z) * u_reflParams.y;
}`;

/** The start of a depth-buffer ray and the origin of a camera ray. For orthographic cameras both are on the camera plane (mid-depth). */
export const RAY_START_GLSL = `float rayStartDepth() { return u_camera.w > 0.5 ? 0.0 : 0.5; }
vec3 rayStart(vec2 uv) { return worldFromDepth(uv, rayStartDepth()); }
vec3 viewRayOrigin(vec2 uv) { return u_camera.w > 0.5 ? u_camera.xyz : rayStart(uv); }`;

/**
 * Sky Atmosphere and custom skies share the coverage rule. Hardware
 * alpha-to-coverage can store its input alpha in samples that already survived
 * the mask. In that case keep the depth-neighbour guard against foliage halos.
 */
export const SKY_SURFACE_GLSL = `
bool skyDepthCovers(ivec2 t, ivec2 size) {
    float d = texelFetch(u_sceneDepth, clamp(t, ivec2(0), size - ivec2(1)), 0).r;
    return d > 0.0 && d < 1.0;
}
bool skySurface(ivec2 pixel, ivec2 size, float alpha, float depth, bool covered) {
    if (!(depth < 1.0)) return false;
    if (!covered || alpha >= ${SCENE_FULL_COVERAGE_ALPHA}) return true;
    if (u_sceneAlphaIsCoverage > 0.5) return false;
    return skyDepthCovers(pixel + ivec2(1, 0), size)
        && skyDepthCovers(pixel + ivec2(-1, 0), size)
        && skyDepthCovers(pixel + ivec2(0, 1), size)
        && skyDepthCovers(pixel + ivec2(0, -1), size);
}`;

export const SKY_SURFACE_WGSL = `
fn skyDepthCovers(t : vec2i, size : vec2i) -> bool {
    let d = textureLoad(t7, clamp(t, vec2i(0), size - vec2i(1)), 0);
    return d > 0.0 && d < 1.0;
}
fn skySurface(pixel : vec2i, size : vec2i, alpha : f32, depth : f32, covered : bool) -> bool {
    if (!(depth < 1.0)) { return false; }
    if (!covered || alpha >= ${SCENE_FULL_COVERAGE_ALPHA}) { return true; }
    if (mc.u_sceneAlphaIsCoverage > 0.5) { return false; }
    return skyDepthCovers(pixel + vec2i(1, 0), size)
        && skyDepthCovers(pixel + vec2i(-1, 0), size)
        && skyDepthCovers(pixel + vec2i(0, 1), size)
        && skyDepthCovers(pixel + vec2i(0, -1), size);
}`;

export const EXPOSURE_SKY_LAYER_PARAMS = `#pragma param u_skySource texture default(black)
#pragma param u_hasSkySource float default(0) ui(hidden)`;

export const SKY_GEOMETRY_PASS_PARAMS = `${EXPOSURE_SKY_LAYER_PARAMS}
#pragma param u_skyGeometryOnly float default(0) ui(hidden)`;

/** Preserve the surface share when a lens effect adds light equally to each covered sample. */
export const ADDITIVE_SKY_LAYER_GLSL = `${FIT_HDR_TARGET_GLSL}
bool skipAdditiveSkySurface(vec2 uv, out vec4 surface) {
    surface = vec4(0.0);
    if (u_skyGeometryOnly <= 0.5) return false;
    surface = texture(u_skySource, uv);
    return surface.a <= 0.0;
}
vec4 compositeAdditiveSky(vec4 scene, vec4 surface, vec3 glow) {
    vec3 combined = scene.rgb + glow;
    float fit = esHDRTargetScale(combined);
    if (u_skyGeometryOnly > 0.5) {
        float coverage = surface.a >= ${SCENE_FULL_COVERAGE_ALPHA} ? 1.0 : surface.a;
        return vec4((surface.rgb + glow * coverage) * fit, surface.a);
    }
    return vec4(combined * fit, scene.a);
}`;

/** Use the same resolved coverage rule for both exposure effects as for the sky. */
export const EXPOSURE_SKY_LAYER_GLSL = `${SKY_SURFACE_GLSL}
bool exposureSkyMix(vec2 uv, float coverage) {
    if (coverage <= 0.0 || coverage >= ${SCENE_FULL_COVERAGE_ALPHA}) return false;
    // A coverage resolve already tells us which samples still show the sky.
    if (u_sceneAlphaIsCoverage > 0.5) return true;
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 pixel = clamp(ivec2(uv * vec2(size)), ivec2(0), size - 1);
    float depth = texelFetch(u_sceneDepth, pixel, 0).r;
    return !skySurface(pixel, size, coverage, depth, true);
}

bool exposureSkyLayers(vec2 uv, vec4 composed, out vec4 surface, out vec3 sky) {
    surface = vec4(0.0);
    sky = vec3(0.0);
    if (u_hasSkySource < 0.5 || composed.a < ${SCENE_FULL_COVERAGE_ALPHA}) return false;
    surface = textureLod(u_skySource, uv, 0.0);
    if (!exposureSkyMix(uv, surface.a)) return false;
    sky = max(composed.rgb - surface.rgb, vec3(0.0));
    return true;
}`;

/** Beer–Lambert opacity, retaining the small difference from one in thin media. */
export const FOG_OPACITY_GLSL = `float fogOpacity(float tau, float transmission) {
    return tau < 1e-3 ? tau * (1.0 - 0.5 * tau) : 1.0 - transmission;
}`;

export const FOG_VIEW_DEPTH_GLSL = `ivec2 fogDepthTexel(vec2 uv, ivec2 size) {
    // Resolve the same full-resolution texel when a reduced-resolution ray lands on an edge.
    return clamp(ivec2((uv + vec2(2e-7)) * vec2(size)), ivec2(0), size - ivec2(1));
}
float readFogDepth(vec2 uv) {
    if (u_hasSceneDepth < 0.5) return 1.0;
    ivec2 size = textureSize(u_sceneDepth, 0);
    return texelFetch(u_sceneDepth, fogDepthTexel(uv, size), 0).r;
}`;

export const FOG_ORTHO_OFFSET_GLSL = `vec3 fogOrthoOffset(vec2 ndc) {
    mat4 inv = u_inverseViewProjection;
    return (inv[0].xyz * ndc.x + inv[1].xyz * ndc.y) / inv[3].w;
}`;

export const FOG_RAY_SPAN_GLSL = `${FOG_VIEW_DEPTH_GLSL}
// Reconstruct the displacement itself. Adding it to a distant eye and
// subtracting the eye again can lose whole metres of the fog path.
vec3 fogRaySpan(vec2 uv, float depth) {
    if (u_camera.w > 0.5) return perspectiveRayPerViewDepth(uv) * sceneViewDepth(uv, depth);
    mat4 inv = u_inverseViewProjection;
    return inv[2].xyz * ((depth - rayStartDepth()) * (1.0 - sceneClipNearZ()) / inv[3].w);
}`;

export const SKY_FOG_LAYERS_PARAMS = `#pragma param u_skySource texture default(black)
#pragma param u_skyDepthGuide texture default(black)
#pragma param u_hasSkySource float default(0) ui(hidden)
#pragma param u_sceneAlphaIsCoverage float default(0) ui(hidden)
#pragma param u_sampledDepthResolve float default(0) ui(hidden)
#pragma param u_skyGeometryOnly float default(0) ui(hidden)`;

/** Recover a surface depth when a multisample resolve selected a clear sample. */
export function fogDepthAtSilhouetteGlsl(guide: string): string {
    return `bool matchingFogBlend(ivec2 at, ivec2 size, vec4 centre) {
    if (any(lessThan(at, ivec2(0))) || any(greaterThanEqual(at, size))) return false;
    if (texelFetch(u_sceneDepth, at, 0).r < 1.0) return false;
    vec4 sampleColour = texelFetch(${guide}, at, 0);
    return all(lessThanEqual(abs(sampleColour - centre), vec4(1.0 / 255.0)));
}

bool continuousFogBlend(ivec2 pixel, ivec2 size, vec4 centre) {
    // A single row of equal coverage can be a real silhouette. Look for an
    // entire 2x2 patch of the same premultiplied colour with no depth writes.
    for (int x = -1; x <= 1; x += 2) {
        ivec2 side = pixel + ivec2(x, 0);
        if (!matchingFogBlend(side, size, centre)) continue;
        for (int y = -1; y <= 1; y += 2) {
            ivec2 stepY = ivec2(0, y);
            if (matchingFogBlend(pixel + stepY, size, centre) && matchingFogBlend(side + stepY, size, centre)) return true;
        }
    }
    return false;
}

float depthAtSilhouette(vec2 uv, ivec2 pixel, ivec2 size) {
    // GL may resolve a clear sample even though colour has covered samples.
    // Compare the unfogged surface colours, removing coverage before comparing neighbours.
    vec4 centre = texture(${guide}, uv);
    if (centre.a <= 0.0) return 1.0;
    // At native depth resolution, opaque 2x, 4x and 8x MSAA silhouettes
    // cover whole eighths. Allow an 8-bit resolve step. Other opacities can
    // come from blending, even when the adjacent wall has the same colour.
    bool aligned = all(equal(textureSize(${guide}, 0), size));
    if (aligned) {
        float eighths = floor(centre.a * 8.0 + 0.5);
        if (eighths < 1.0 || eighths > 7.0 || abs(centre.a - eighths * 0.125) > 1.0 / 255.0) return 1.0;
    }
    vec3 colour = centre.rgb / centre.a;
    float depth = 1.0;
    float best = 0.25;
    const float matchTolerance = 1e-4;
    for (int i = 0; i < 8; ++i) {
        // A diagonal may match the surface better than a nearby slope of similar colour.
        if (i == 4 && depth < 1.0 && best <= matchTolerance) break;
        ivec2 offset;
        if (i < 4) {
            offset = i < 2 ? ivec2(i * 2 - 1, 0) : ivec2(0, i * 2 - 5);
        } else {
            offset = ivec2(i % 2, (i - 4) / 2) * 2 - 1;
        }
        ivec2 tap = clamp(pixel + offset, ivec2(0), size - 1);
        float candidate = texelFetch(u_sceneDepth, tap, 0).r;
        if (candidate <= rayStartDepth() || candidate >= 1.0) continue;
        vec4 neighbour = texture(${guide}, (vec2(tap) + 0.5) / vec2(size));
        if (neighbour.a <= 0.0) continue;
        vec3 other = neighbour.rgb / neighbour.a;
        vec3 delta = colour - other;
        float difference = dot(delta, delta) / max(dot(colour, colour) + dot(other, other), 1e-4);
        if (difference > best + matchTolerance) continue;
        depth = difference + matchTolerance < best ? candidate : min(depth, candidate);
        best = min(best, difference);
    }
    // Some blend weights also match an exact sample count. Only check
    // continuity when a nearby surface would otherwise supply its depth.
    if (aligned && depth < 1.0 && continuousFogBlend(pixel, size, centre)) return 1.0;
    return depth;
}`;
}

/** What the sky filled and what the surface covered, for fog compositors that keep those layers separate. */
export const SKY_FOG_LAYERS_GLSL = `${SKY_SURFACE_GLSL}
${fogDepthAtSilhouetteGlsl('u_skyDepthGuide')}
${FIT_HDR_TARGET_GLSL}

bool skyFogLayers(vec2 uv, float depth, out vec4 geometry, out float surfaceDepth) {
    geometry = vec4(0.0);
    surfaceDepth = depth;
    if (u_hasSkySource < 0.5 || u_hasSceneDepth < 0.5) return false;
    geometry = texture(u_skySource, uv);
    if (geometry.a <= 0.0) return false;
    // A blended sprite can cover every sample without writing depth. Keep it in
    // front of the fog just as at partial coverage. A camera clear has no such coverage.
    if (geometry.a >= ${SCENE_FULL_COVERAGE_ALPHA}) return depth >= 1.0 && u_sceneAlphaIsCoverage > 0.5;
    ivec2 size = textureSize(u_sceneDepth, 0);
    ivec2 pixel = fogDepthTexel(uv, size);
    if (skySurface(pixel, size, geometry.a, depth, true)) return false;
    if (depth >= 1.0 && u_sampledDepthResolve > 0.5 && u_sceneAlphaIsCoverage > 0.5) {
        surfaceDepth = depthAtSilhouette(uv, pixel, size);
    }
    return true;
}

// A later filter can mix an opaque texel with sky. Its stored surface must match
// the fogged composite or tone mapping will reveal the pre-fog silhouette.
bool skipSingleLayerFog(vec4 geometry) {
    return u_skyGeometryOnly > 0.5 && geometry.a < ${SCENE_FULL_COVERAGE_ALPHA};
}

vec4 compositeSkyFog(vec3 surface, float coverage, vec3 sky, float alpha) {
    vec3 combined = surface + sky;
    // Keep the geometry and the composite on the same scale so the next effect can subtract the geometry to recover the sky.
    float scale = esHDRTargetScale(combined);
    return u_skyGeometryOnly > 0.5 ? vec4(surface * scale, coverage) : vec4(combined * scale, alpha);
}`;

/** The direction from the eye through the pixel, even when the far point is at infinity. */
export const VIEW_RAY_DIRECTION_GLSL = `vec3 esViewRayDirection(vec2 uv) {
    if (u_camera.w <= 0.5) return -u_camera.xyz;
    return normalize(perspectiveRayPerViewDepth(uv));
}`;
export const VIEW_RAY_DIRECTION_WGSL = `fn esViewRayDirection(uv : vec2f) -> vec3f {
    if (frame.camera.w <= 0.5) { return -frame.camera.xyz; }
    return normalize(perspectiveRayPerViewDepth(uv));
}`;

/** One layer of falling rain streaks over the screen. Needs hash11 and the rain uniforms (u_wind, u_intensity, u_streakLength). */
export const RAIN_STREAKS_GLSL = `float streaks(vec2 uv, float aspect, float cols, float speed, float seed, float T) {
    vec2 q = vec2(uv.x * aspect - uv.y * u_wind, uv.y);
    float cx = floor(q.x * cols);
    float fx = fract(q.x * cols);
    float h1 = hash11(cx + seed);
    float h2 = hash11(cx * 1.7 + seed * 3.1);
    // GL rows run up the screen, so a pattern that falls moves toward lower rows.
    float y = q.y * 4.0 + T * speed * (0.8 + 0.4 * h1) + h2 * 17.0;
    float cell = floor(y);
    float fy = fract(y);
    float here = hash11(cx * 31.0 + cell + seed);
    if (here > u_intensity * 0.5) return 0.0;
    float dx = abs(fx - 0.5 - (hash11(cell + cx) - 0.5) * 0.6);
    float across = 1.0 - smoothstep(0.0, 0.06, dx);
    float along = (1.0 - fy / u_streakLength) * step(fy, u_streakLength);
    return across * along;
}`;
