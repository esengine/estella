// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ShaderHeadersWGSL.cpp
 * @brief   The WGSL twins of the injected headers.
 */
#include "ShaderHeaders.hpp"

namespace esengine::resource {

// Engine-owned frame block (u_time / u_viewport), binding 3 — the GLSL
// kTimeHeader's twin. Injected into every WGSL stage; the device's explicit
// layouts make a declared-but-unused block legal, same as GL.
const char* const kFrameHeaderWGSL =
    "fn flatPlaneZ() -> f32 {\n"
    "    return -(frame.renderOrigin.z + frame.renderOriginLow.z);\n"
    "}\n"
    "fn planePosition(p : vec2f) -> vec3f { return vec3f(p, flatPlaneZ()); }\n"
    "fn viewDirection(worldPos : vec3f) -> vec3f {\n"
    "    if (frame.camera.w > 0.5) { return normalize(frame.camera.xyz - worldPos); }\n"
    "    return frame.camera.xyz;\n"
    "}\n"
    "fn distanceToEye(worldPos : vec3f) -> f32 {\n"
    "    if (frame.camera.w > 0.5) { return length(worldPos - frame.camera.xyz); }\n"
    "    let eyePlane = frame.inverseViewProjection * vec4f(0.0, 0.0, 0.5 * (frame.raster.w + 1.0), 1.0);\n"
    "    return dot(eyePlane.xyz / eyePlane.w - worldPos, frame.camera.xyz);\n"
    "}\n"
    "fn sceneUv(worldPos : vec3f) -> vec2f {\n"
    "    let clip = frame.projection * vec4f(worldPos, 1.0);\n"
    "    let w = max(clip.w, 1e-4);\n"
    "    return clamp(clip.xy / w * 0.5 + 0.5, vec2f(0.001), vec2f(0.999));\n"
    "}\n"
    "const ES_SCENE_DISTANCE_SCALE : f32 = 65536.0;\n"
    "fn sceneDistanceBase(halves : vec2f) -> f32 {\n"
    "    return select(halves.y * ES_SCENE_DISTANCE_SCALE, halves.x, abs(halves.x) < 65000.0);\n"
    "}\n"
    "fn packSceneDistance(eyeDistance : f32) -> vec4f {\n"
    "    let distance = clamp(eyeDistance, -65504.0 * ES_SCENE_DISTANCE_SCALE, 65504.0 * ES_SCENE_DISTANCE_SCALE);\n"
    "    let halves = unpack2x16float(pack2x16float(clamp(vec2f(distance, distance / ES_SCENE_DISTANCE_SCALE), vec2f(-65504.0), vec2f(65504.0))));\n"
    "    let base = sceneDistanceBase(halves);\n"
    "    return vec4f(halves.x, 0.0, halves.y, 0.5 + (distance - base) / (max(abs(base), 1.0) / 256.0));\n"
    "}\n"
    "fn sceneDistance(texel : vec4f) -> f32 {\n"
    "    let base = sceneDistanceBase(texel.rb);\n"
    "    return base + (texel.a - 0.5) * (max(abs(base), 1.0) / 256.0);\n"
    "}\n";

const char* const kTimeHeaderWGSL =
    "struct TimeConstants { u_time : vec4f, u_viewport : vec4f, u_quality : vec4f, u_shadowTaps : array<vec4f, 61> };\n"
    "@group(0) @binding(3) var<uniform> tc : TimeConstants;\n";

// The WGSL twin of kLitHeader; layouts match renderer/LightConstants.hpp. Mip 0 is sampled explicitly to stay
// legal in non-uniform control flow.
const char* const kColorHelpersWGSL = R"(fn srgbToLinear(c : vec3f) -> vec3f {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3f(2.4)), step(vec3f(0.04045), c));
}
fn linearToSrgb(c : vec3f) -> vec3f {
    return mix(c * 12.92, 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, step(vec3f(0.0031308), c));
}
fn acesFilmic(color : vec3f) -> vec3f {
    let x = max(color, vec3f(0.0));
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
fn pbrNeutral(color : vec3f) -> vec3f {
    let startCompression = 0.8 - 0.04;
    let desaturation = 0.15;
    var c = max(color, vec3f(0.0));
    let x = min(c.r, min(c.g, c.b));
    var offset = 0.04;
    if (x < 0.08) { offset = x - 6.25 * x * x; }
    c = c - vec3f(offset);
    let peak = max(c.r, max(c.g, c.b));
    if (peak < startCompression) { return c; }
    let d = 1.0 - startCompression;
    let newPeak = 1.0 - d * d / (peak + d - startCompression);
    c = c * (newPeak / peak);
    let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
    return mix(c, vec3f(newPeak), g);
}
)";

// Lit materials and lit fullscreen passes read the same packed light block and shadow atlas.
const char* const kLightConstantsWGSL = R"(struct Light { posDir : vec4f, color : vec4f, spot : vec4f, shadow : vec4f, shadowMap : vec4f, falloff : vec4f };
struct LightConstants {
    u_ambient : vec4f,
    u_lights : array<Light, 16>,
    u_mask2DRect : vec4f,
    u_shadowMatrix : array<mat4x4f, 16>,
    u_shadowTile : array<vec4f, 16>,
    u_shadowParams : vec4f,
    u_envIrradiance : array<vec4f, 9>,
    u_envParams : vec4f,
    u_envTint : vec4f,
    u_reflParams : vec4f,
    u_reflBox : array<vec4f, 30>,
    u_bakedTint : vec4f,
    tiledLights : array<Light, 96>,
    tileMask : array<vec4u, 192>,
    tileSlice : array<vec4u, 7>,
    tileInfo : vec4f,
    u_ambientGround : vec4f,
    u_tileView : mat4x4f,
    u_waterRect : vec4f,
    u_waterDepth : vec4f,
    u_waterSun : vec4f,
    u_shadowProjection : array<vec4f, 16>,
    u_waterPatternPhase : vec4f,
    u_bakedLights : vec4u,
};
@group(0) @binding(2) var<uniform> lc : LightConstants;
// Which lights are near a point: see the GLSL twin.
fn lightCellAt(uv : vec2f, clip : vec4f) -> vec4f {
    var depth = clip.z;
    if ((u32(lc.tileInfo.w) & 4u) == 0u) { depth = log2(max(clip.w, 1e-6)); }
    return vec4f(uv, depth * lc.tileInfo.y + lc.tileInfo.z, clip.w);
}
fn lightCell(p : vec3f) -> vec4f {
    let clip = lc.u_tileView * vec4f(p, 1.0);
    return lightCellAt(clip.xy / max(clip.w, 1e-4) * 0.5 + 0.5, clip);
}
fn lightCellSeen(cell : vec4f) -> bool {
    return cell.w > 1e-4 && cell.x >= 0.0 && cell.x <= 1.0 && cell.y >= 0.0 && cell.y <= 1.0;
}
fn lightTile(uv : vec2f, grid : vec2i) -> i32 {
    let t = clamp(vec2i(floor(uv * vec2f(grid))), vec2i(0), grid - vec2i(1));
    return t.y * grid.x + t.x;
}
fn lightSlice(depth : f32, slices : i32) -> i32 {
    return i32(clamp(floor(1.0 + f32(slices - 1) * depth), 0.0, f32(slices - 1)));
}
fn loopLightsInSpace(cell : vec4f) -> u32 {
    if ((u32(lc.tileInfo.w) & 2u) == 0u || !lightCellSeen(cell)) { return 0xFFFFu; }
    return (lc.tileMask[lightTile(cell.xy, vec2i(16, 12))].w & lc.tileSlice[lightSlice(cell.z, 7)].w) >> 16u;
}
fn loopLightsInPlane(cell : vec4f) -> u32 {
    if ((u32(lc.tileInfo.w) & 1u) == 0u || !lightCellSeen(cell)) { return 0xFFFFu; }
    return lc.tileMask[lightTile(cell.xy, vec2i(16, 12))].w & 0xFFFFu;
}
struct GridLights { baked : array<vec4u, 8>, lights : array<Light, 1024> };
@group(0) @binding(10) var<storage, read> gridLights : GridLights;
@group(0) @binding(11) var<storage, read> gridCells : array<u32, 194832>;
var<private> g_gridCell : u32 = 0u;
var<private> g_gridWord : u32 = 0u;
var<private> g_gridWords : u32 = 0u;
var<private> g_gridBits : u32 = 0u;
var<private> g_gridBaked : bool = false;
fn tiledLightsNear(cell : vec4f, inPlane : bool, baked : bool) {
    var at = lightSlice(cell.z, 24) * 192 + lightTile(cell.xy, vec2i(16, 12));
    if (inPlane) { at = 4608 + lightTile(cell.xy, vec2i(48, 27)); }
    g_gridCell = u32(at * (1 + (i32(lc.tileInfo.x) + 31) / 32));
    g_gridWords = gridCells[g_gridCell];
    g_gridBits = 0u;
    g_gridBaked = baked;
}
fn nextTiledLight() -> i32 {
    while (g_gridBits == 0u) {
        if (g_gridWords == 0u) { return -1; }
        g_gridWord = firstTrailingBit(g_gridWords);
        g_gridWords = g_gridWords & (g_gridWords - 1u);
        g_gridBits = gridCells[g_gridCell + 1u + g_gridWord];
        if (g_gridBaked) { g_gridBits = g_gridBits & ~gridLights.baked[g_gridWord >> 2u][g_gridWord & 3u]; }
    }
    let place = firstTrailingBit(g_gridBits);
    g_gridBits = g_gridBits & (g_gridBits - 1u);
    return i32(g_gridWord * 32u + place);
}
fn tiledLight(k : i32) -> Light { return gridLights.lights[k]; }
)";

const char* const kShadowCascadeWeightWGSL = R"(fn shadowCascadeWeight(t : i32, proj : vec3f, uv : vec2f) -> f32 {
    let projection = lc.u_shadowProjection[t];
    if (projection.w < 0.5) { return 1.0; }
    // Measure the nearest edge in tile texels, converting depth to the tile's XY scale.
    let texels = lc.u_shadowTile[t].z / lc.u_shadowParams.y;
    // Fade over the overlap of both snap positions. Keep texture sampling on the stable grid.
    let margin = select(0.0, 1.0, projection.z < 0.0);
    let bits = u32(max(-projection.z - 1.0, 0.0));
    let phase = vec2f(vec2u(bits & 4095u, bits >> 12u)) / 4095.0;
    let p = uv * texels - phase;
    let edge = min(p, vec2f(texels - margin) - p);
    let xy = min(edge.x, edge.y);
    let z = min(proj.z, 1.0 - proj.z) * projection.x / (2.0 * max(projection.y, 1e-9));
    return smoothstep(0.0, 1.0, min(xy / max(projection.w - margin, 1.0), z / projection.w));
}
)";

const char* const kCloudShadowWGSL = R"(// Integrate the smoothstep fades in atmosphere.ts and normalize by the full column.
// The tile stores only total extinction, so lower-deck noise is averaged over height.
fn cloudColumnFraction(h : f32, topFade : f32, baseFade : f32) -> f32 {
    let u = min(vec2f(h, 1.0 - h) / vec2f(topFade, baseFade), vec2f(1.0));
    let area = u * u * u * (1.0 - 0.5 * u);
    let middle = clamp(h - topFade, 0.0, 1.0 - topFade - baseFade);
    return (topFade * area.x + middle + baseFade * (0.5 - area.y)) / (1.0 - 0.5 * (topFade + baseFade));
}
fn cloudShadow3D(worldPos : vec3f, t : i32) -> f32 {
    let lookup = lc.u_shadowMatrix[t];
    let point = (lookup * vec4f(worldPos, 1.0)).xyz;
    let uv = point.xy * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return 1.0; }
    // The view owns the visible edge. The atlas covers extra space so the
    // shadow can fade at the same place before and after an atlas swap.
    let coverage = lc.u_shadowProjection[t];
    let fromCenter = abs(point.xy - coverage.xy);
    let distance = max(fromCenter.x, fromCenter.y);
    if (distance >= coverage.z) { return 1.0; }
    let weight = 1.0 - smoothstep(coverage.z * 0.875, coverage.z, distance);
    let bounds = vec4f(lookup[0].w, lookup[1].w, lookup[2].w, lookup[3].w);
    let layered = bounds.y > bounds.x;
    if (layered && point.z >= max(bounds.y, bounds.w)) { return 1.0; }
    let rect = lc.u_shadowTile[t];
    let texel = lc.u_shadowParams.y;
    let p = (rect.xy + uv * rect.z) / texel - 0.5;
    let f = fract(p);
    let at = (floor(p) + 0.5) * texel;
    let lo = rect.xy + texel * 0.5;
    let hi = rect.xy + rect.z - texel * 0.5;
    let a = textureSampleLevel(t2, s2, clamp(at, lo, hi), 0.0);
    let b = textureSampleLevel(t2, s2, clamp(at + vec2f(texel, 0.0), lo, hi), 0.0);
    let c = textureSampleLevel(t2, s2, clamp(at + vec2f(0.0, texel), lo, hi), 0.0);
    let d = textureSampleLevel(t2, s2, clamp(at + vec2f(texel), lo, hi), 0.0);
    let shadow = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    if (!layered || point.z <= min(bounds.x, bounds.z)) { return mix(1.0, shadow.a, weight); }
    var above = clamp((bounds.yw - point.z) / max(bounds.yw - bounds.xz, vec2f(1e-5)), vec2f(0.0), vec2f(1.0));
    if (shadow.r < 1.0 && above.x > 0.0 && above.x < 1.0) {
        above.x = cloudColumnFraction(above.x, 0.45, 0.14);
    }
    if (shadow.g < 1.0 && above.y > 0.0 && above.y < 1.0) {
        above.y = cloudColumnFraction(above.y, 0.5, 0.3);
    }
    let transmit = pow(max(shadow.rg, vec2f(1.0 / 255.0)), above);
    return 1.0 - weight * shadow.b * (1.0 - transmit.x * transmit.y);
}
)";

// Fullscreen effects read the directional light selected by the frame.
const char* const kPostLightHeaderWGSL = R"(fn unpackDepth(c : vec3f) -> f32 {
    return dot(c, vec3f(1.0, 1.0 / 255.0, 1.0 / 65025.0));
}
// The first directional light that shines: xyz = where it stands in the sky, w = 1 (0 = none),
// color = its colour and strength, tiles = x first atlas tile, y how many.
struct Sun { dir : vec4f, color : vec4f, tiles : vec2i };
fn findSun() -> Sun {
    var s : Sun;
    s.dir = vec4f(0.0);
    s.color = vec4f(0.0);
    s.tiles = vec2i(0, 0);
    let slot = i32(lc.u_shadowParams.z) - 1;
    if (slot >= 0) {
        let l = lc.u_lights[slot];
        s.dir = vec4f(-normalize(vec3f(l.posDir.x, l.posDir.y, l.posDir.w)), 1.0);
        s.color = l.color;
        s.tiles = vec2i(i32(l.shadowMap.x), i32(l.shadowMap.y % 8.0));
    }
    return s;
}
)";

// One depth tap per contributing cascade for lightweight directional shadow queries.
const char* const kSunVisibilityWGSL = R"(
fn sunVisibilityWithBias(worldPos : vec3f, first : i32, count : i32, bias : f32) -> f32 {
    if (lc.u_shadowParams.x < 0.5 || count <= 0) { return 1.0; }
    var obscured = 0.0;
    var remaining = 1.0;
    for (var k = 0; k < 16; k++) {
        if (k >= count) { break; }
        let t = first + k;
        let m = lc.u_shadowMatrix[t];
        let c = m * vec4f(worldPos, 1.0);
        if (c.w <= 0.0) { continue; }
        let proj = c.xyz / c.w;
        let uv = proj.xy * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || proj.z < 0.0 || proj.z > 1.0) { continue; }
        let rect = lc.u_shadowTile[t];
        let at = rect.xy + uv * rect.z;
        let lo = rect.xy + lc.u_shadowParams.y * 0.5;
        let hi = rect.xy + rect.z - lc.u_shadowParams.y * 0.5;
        let d = unpackDepth(textureSampleLevel(t2, s2, clamp(at, lo, hi), 0.0).rgb);
        let share = shadowCascadeWeight(t, proj, uv);
        obscured += remaining * share * select(0.0, 1.0, d < clamp(proj.z * 0.5 + 0.5, 0.0, 1.0) - bias);
        if (share >= 1.0) { break; }
        remaining *= 1.0 - share;
    }
    return 1.0 - obscured;
}
fn sunVisibility(worldPos : vec3f, first : i32, count : i32) -> f32 {
    return sunVisibilityWithBias(worldPos, first, count, 0.0025);
}
fn sunVisibilityInMedium(worldPos : vec3f, first : i32, count : i32) -> f32 {
    return sunVisibilityWithBias(worldPos, first, count, 2.0 / 16581375.0);
}
)";

const char* const kLitHeaderWGSL = R"(struct ProbeConstants { u_probeIrradiance : array<vec4f, 1000>, u_probeTail : vec4f };
@group(0) @binding(7) var<uniform> pc : ProbeConstants;
// The frame's screen layers on unit 17 (see the GLSL twin): loaded texel for texel, so no sampler binds under it.
@group(1) @binding(34) var t17 : texture_2d_array<f32>;
fn frameScreenTexel(uv : vec2f, layer : i32) -> vec4f {
    let size = vec2i(textureDimensions(t17, 0));
    let t = clamp(vec2i(uv * vec2f(size)), vec2i(0), size - vec2i(1));
    return textureLoad(t17, t, layer, 0);
}
// The screen-space ambient occlusion at a lit point (see the GLSL twin).
fn screenOcclusion(worldPos : vec3f) -> f32 {
    if (frame.raster.z < 0.5) { return 1.0; }
    let clip = frame.projection * vec4f(worldPos, 1.0);
    if (clip.w <= 0.0) { return 1.0; }
    return frameScreenTexel(clip.xy / clip.w * 0.5 + 0.5, i32(frame.raster.z) - 1).r;
}
#ifdef ES_SURFACE_3D
#ifndef MESH_LIGHTMAP
// The frame's probe atlas, a volume of bricks read per pixel, on the bake's unit: only resident 3D surfaces carry probe runs,
// and a variant reading a bake has that unit's 2D atlas instead.
@group(1) @binding(5) var t5 : texture_3d<f32>;
@group(1) @binding(13) var s5 : sampler;
#endif
#endif
struct PlanarConstants { planarProjection : mat4x4f, planarParams : vec4f };
@group(0) @binding(9) var<uniform> planar : PlanarConstants;
// Which run of that block this fragment's instance reads. WGSL has no module
// varying, so the entry point hands it over — the GLSL twin reads the varying
// straight, which is the one place the two stages differ in shape.
var<private> g_probeSlot : f32 = 0.0;
// Set by a hair shader before it lights: how much of the light a layer of strands takes, per world unit along it (0 = a surface, a hard compare).
var<private> g_hairShadow : f32 = 0.0;
// Set by a shader that lights a surface the sun seldom shadows (the sea) before it lights: the shadow is read as an edge a source with no size
// throws, nine taps, and not as the penumbra of the sun's size, a search and a filter of up to sixty-four.
var<private> g_shadowHard : f32 = 0.0;
// The GLSL twin's v_lightmap, handed over by the entry point like the slot above.
var<private> g_lightmap : vec3f = vec3f(0.0);
// Where the surface being lit stands, for a volume read per pixel: set by whatever lights it (the BRDF, envRadiance).
var<private> g_probePos : vec3f = vec3f(0.0);
// The mesh's own tangent frame, handed over by the entry point like the slot above; zero where the shader never sets it, which
// is what sends perturbNormal back to deriving a frame per pixel.
var<private> g_worldTangent : vec4f = vec4f(0.0);
fn packDepth(d : f32) -> vec3f {
    let enc = fract(d * vec3f(1.0, 255.0, 65025.0));
    return enc - enc.yzz * vec3f(1.0 / 255.0, 1.0 / 255.0, 0.0);
}
fn unpackDepth(c : vec3f) -> f32 {
    return dot(c, vec3f(1.0, 1.0 / 255.0, 1.0 / 65025.0));
}
fn stepFor(texel : f32, slope : f32, reach : f32) -> f32 {
    // How far toward the light a lookup has to ask from: one texel of doubt about where
    // the map sampled this surface, plus whatever `reach` texels of it are worth at the
    // angle it stands.
    return texel * (1.5 * (1.0 + slope) + reach * slope);
}
fn shadowDepth(m : mat4x4f, p : vec3f) -> f32 {
    let c = m * vec4f(p, 1.0);
    return clamp(c.z / max(c.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);
}
fn shadowTap(at : vec2f, lo : vec2f, hi : vec2f, here : f32) -> f32 {
#ifdef ES_RECEIVE_SHADOW
    // A tap that leaves its tile reads another map entirely — a neighbouring cube face,
    // which is the least related depth in the atlas.
    let d = unpackDepth(textureSampleLevel(t2, s2, clamp(at, lo, hi), 0.0).rgb);
    return select(1.0, 0.0, d < here);
#else
    // The map's sampler is only declared where a shader receives one.
    return 1.0;
#endif
}
fn diskTap(i : i32, n : i32, radius : f32) -> vec2f {
    // A spiral, not a table: the golden angle spreads any number of taps evenly over a
    // disc, so the pattern follows the count instead of being pasted in beside it.
    let a = f32(i) * 2.3999632;
    // Turned over in v for the reason the tile's rect is: an offset in texture space
    // follows the axis the texture is sampled along, and this backend's runs the other
    // way. A spiral is not its own mirror, so without this the two average other points.
    return radius * sqrt((f32(i) + 0.5) / f32(n)) * vec2f(cos(a), -sin(a));
}
// The same spiral turned by `spin` radians: a disc wider than the taps can cover without gaps between them bands where the same spiral
// lands on every pixel, and turning it by an angle that differs from one point of the surface to the next makes that grain instead.
fn diskTapSpun(i : i32, n : i32, radius : f32, spin : f32) -> vec2f {
    let a = f32(i) * 2.3999632 + spin;
    return radius * sqrt((f32(i) + 0.5) / f32(n)) * vec2f(cos(a), -sin(a));
}
// A turn for the spiral, fixed to the point of the surface (so it does not crawl as the camera moves).
// The pixel being shaded, set at the top of the fragment entry (ShaderParser: exposeFragCoordWGSL).
var<private> es_fragCoord : vec2f;
// Interleaved gradient noise over the pixel. It was a hash of the position, which is chaotic: the last bits a rebase rounds
// differently turned every point, and every penumbra grained anew. A position worked back from the frame rounds too, and only the
// rasteriser's own pixel holds still. worldPos stays in the signature for the callers.
fn shadowSpin(worldPos : vec3f) -> f32 {
    return 6.2831853 * fract(52.9829189 * fract(dot(floor(es_fragCoord), vec2f(0.06711056, 0.00583715))));
}
// One of a tent's three weights by a computed index: see the GLSL twin.
fn tentWeight(w : vec3f, i : i32) -> f32 {
    return select(select(w.z, w.y, i == 1), w.x, i == 0);
}
// One edge, as smooth as the map allows: a tent over the 3x3 texels around the point, weighted by where it falls among them.
// Equal weights step at every texel and the map's grid shows along the edge; a 2x2 still stair-steps it.
fn shadowTent(at0 : vec2f, lo : vec2f, hi : vec2f, depth : f32) -> f32 {
    let texelUv = lc.u_shadowParams.y;
    let f = at0 / texelUv - 1.0;
    let c = (floor(f) + 0.5) * texelUv;
    let t = fract(f);
    let wx = vec3f((1.0 - t.x) * 0.5, 0.5, t.x * 0.5);
    let wy = vec3f((1.0 - t.y) * 0.5, 0.5, t.y * 0.5);
    var lit = 0.0;
    for (var y = 0; y < 3; y++) {
        for (var x = 0; x < 3; x++) {
            lit += tentWeight(wx, x) * tentWeight(wy, y) * shadowTap(c + vec2f(f32(x), f32(y)) * texelUv, lo, hi, depth);
        }
    }
    return lit;
}
)"
// Split again for the same cap; the WGSL is unchanged.
R"(// Filter one shadow tile. See the GLSL twin.
#ifdef ES_RECEIVE_SHADOW
fn sampleShadowTile3D(t : i32, m : mat4x4f, lcp : vec4f, proj : vec3f, worldPos : vec3f,
                      N : vec3f, L : vec3f, source : vec2f, NoL : f32) -> f32 {
    let rect = lc.u_shadowTile[t];
    let biasTexels = floor(rect.w);
    let bias = vec2f(biasTexels * (1.0 / 64.0), rect.w - biasTexels);
    let slope = sqrt(1.0 - NoL * NoL) / max(NoL, bias.y);
    // One texel of this tile in WORLD units where this fragment stands: the matrix's
    // x scale is clip per world, w how far away this is (1 where the map has no eye),
    // and the rect over one atlas texel how many texels the square holds.
    let projection = lc.u_shadowProjection[t];
    let texel = 2.0 * lcp.w / projection.x;
    // A step in world units toward the light, not a shifted answer, so one expression serves a cascade and a cone - but only as far
    // as a slope of 1.2 asks, the rest of the clearance along the normal: all of it toward the light is eleven texels on a wall the
    // sun grazes, further than a ceiling is thick where a texel is coarse, and the wall's top came out lit.
    let lean = min(slope, 1.2);
    let biasStep = texel * bias.x;
    let aside = worldPos + N * (biasStep * max(sqrt(1.0 - NoL * NoL) - lean * NoL, 0.0));
    let lcq = m * vec4f(aside, 1.0);
    let uvq = lcq.xy / max(lcq.w, 1e-6) * 0.5 + 0.5;
    let here = shadowDepth(m, aside + L * (biasStep * (1.0 + lean)));
    let at0 = rect.xy + uvq * rect.z;
    let lo = rect.xy + lc.u_shadowParams.y * 0.5;
    let hi = rect.xy + rect.z - lc.u_shadowParams.y * 0.5;
    // How wide the source is in the unit this map measures depth in: world units
    // where its w varies with position, so it has an eye to measure them from, and
    // the tangent of the angle it subtends where its w is 1 everywhere.
    let hasEye = projection.z > 0.5;
    let src = select(source.y, source.x, hasEye);
#ifndef ES_LIGHT_DIRECT
    // Hair: layers of strand cards a few millimetres apart are not a wall. The light left after a depth of them falls off with that depth, from the
    // nearest card (what the map holds) to this one, the way a deep shadow map reads it. A blocker within a couple of texels toward the light is
    // this card's own surface and does not count.
    if (g_hairShadow > 0.0) {
        let reachHair = shadowDepth(m, worldPos + L * stepFor(texel, slope, 2.0));
        var sumHair = 0.0;
        var hitsHair = 0.0;
        for (var i = 0; i < 8; i++) {
            let at = clamp(at0 + diskTap(i, 8, 2.0) * lc.u_shadowParams.y, lo, hi);
            let d = unpackDepth(textureSampleLevel(t2, s2, at, 0.0).rgb);
            if (d < reachHair) { sumHair += d; hitsHair += 1.0; }
        }
        if (hitsHair < 0.5) { return 1.0; }
        let Ah = projection.y;
        let zbh = 2.0 * (sumHair / hitsHair) - 1.0;
        var spanHair = (proj.z - zbh) / max(Ah, 1e-9);
        if (hasEye) { spanHair = lcp.w - lcp.w * (Ah - proj.z) / max(Ah - zbh, 1e-6); }
        return mix(1.0, exp(-g_hairShadow * max(spanHair, 0.0)), hitsHair * 0.125);
    }
#endif
    // A source with no size throws one edge.
#ifdef ES_LIGHT_DIRECT
    return shadowTent(at0, lo, hi, here);
#else
    if (src <= 0.0 || g_shadowHard > 0.5) {
        return shadowTent(at0, lo, hi, here);
    }
    // Blockers over the whole penumbra disc; each tap's depth bias grows with its distance, so a box touching the
    // floor does not leak light round its foot.
    let spin = shadowSpin(worldPos);
    let turn = vec2f(cos(spin), sin(spin));
    // See the GLSL twin: the matrix is applied to the direction once, and each tap moves the clip position along it.
    let toLight = m * vec4f(L, 0.0);
    // The taps are round the moved point: the same step as it took, and what each tap's own distance is worth.
    let stepBase = biasStep * (1.0 + lean);
    let stepPer = texel * slope;
    var sum = 0.0;
    var hits = 0.0;
    // See the GLSL twin: round the point itself, the nine texels a tent weighs, read once and kept; then the sparse wide disc.
    let texelUv = lc.u_shadowParams.y;
    let tf = at0 / texelUv - 1.0;
    let tc0 = (floor(tf) + 0.5) * texelUv;
    let tt = fract(tf);
    let twx = vec3f((1.0 - tt.x) * 0.5, 0.5, tt.x * 0.5);
    let twy = vec3f((1.0 - tt.y) * 0.5, 0.5, tt.y * 0.5);
    var nearD : array<f32, 9>;
    var tentHere = 0.0;
    for (var j = 0; j < 9; j++) {
        let y = j / 3;
        let x = j - y * 3;
        let at = clamp(tc0 + vec2f(f32(x), f32(y)) * texelUv, lo, hi);
        let d = unpackDepth(textureSampleLevel(t2, s2, at, 0.0).rgb);
        nearD[j] = d;
        tentHere += tentWeight(twx, x) * tentWeight(twy, y) * select(1.0, 0.0, d < here);
        let cr = lcq + toLight * (stepBase + max(length(at - at0) / texelUv, 1.0) * stepPer);
        let reach = clamp(cr.z / max(cr.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);
        let hit = select(0.0, 1.0, d < reach);
        sum += d * hit;
        hits += hit;
    }
    let fewBlockers = tc.u_quality.y > 0.0 && tc.u_quality.y < 12.0;
    let disc = select(24.0, max(tc.u_quality.w, 0.5), tc.u_quality.w > 0.0);
    let discTaps = select(16, 8, fewBlockers);
    let spiralAt = select(13, 5, fewBlockers);
    for (var n = 0; n < discTaps; n++) {
        let tap = tc.u_shadowTaps[spiralAt + n].xyz;
        let off = disc * vec2f(tap.x * turn.x - tap.y * turn.y, tap.x * turn.y + tap.y * turn.x);
        let at = clamp(at0 + off * lc.u_shadowParams.y, lo, hi);
        let d = unpackDepth(textureSampleLevel(t2, s2, at, 0.0).rgb);
        let cr = lcq + toLight * (stepBase + max(tap.z * disc, 1.0) * stepPer);
        let reach = clamp(cr.z / max(cr.w, 1e-6) * 0.5 + 0.5, 0.0, 1.0);
        let hit = select(0.0, 1.0, d < reach);
        sum += d * hit;
        hits += hit;
    }
    if (hits < 0.5) { return tentHere; }
    if (hits > select(24.5, 16.5, fewBlockers)) { return 0.0; }
    // How far the receiver stands beyond what blocks it, and how far from the light
    // that blocker is. A is the length of the map's depth row, and each kind of map
    // inverts its own with it: hyperbolic where it has an eye, linear where w is 1.
    let A = projection.y;
    let zb = 2.0 * (sum / hits) - 1.0;
    var dbw = 1.0;
    var span = (proj.z - zb) / max(A, 1e-9);
    if (hasEye) {
        dbw = lcp.w * (A - proj.z) / max(A - zb, 1e-6);
        span = lcp.w - dbw;
    }
    // A source subtending src/dbw at the blocker throws that much penumbra across the
    // span beyond it — which is why a shadow hardens as its caster nears what it
    // falls on, and why a sun's angle and a lamp's size are the same expression.
    let radius = clamp(src * span / max(dbw * texel, 1e-4), 0.5, disc);
    let wide = shadowDepth(m, aside + L * (biasStep * (1.0 + lean) + texel * radius * slope));
    // See the GLSL twin: a penumbra narrower than the map can draw is one edge, drawn as a sizeless source's is.
    let narrow = 1.0 - clamp(radius - 1.5, 0.0, 1.0);
    var tentWide = 0.0;
    if (narrow > 0.0) {
        for (var j = 0; j < 9; j++) {
            let y = j / 3;
            tentWide += tentWeight(twx, j - y * 3) * tentWeight(twy, y) * select(1.0, 0.0, nearD[j] < wide);
        }
    }
    if (narrow >= 1.0) { return tentWide; }
    var soft = 0.0;
    let few = tc.u_quality.z > 0.0 && tc.u_quality.z < 12.0;
    let some = !few && (radius < 4.0 || (tc.u_quality.z > 0.0 && tc.u_quality.z < 24.0));
    let softTaps = select(select(32, 16, some), 8, few);
    let softAt = select(select(29, 13, some), 5, few);
    for (var n = 0; n < softTaps; n++) {
        let p = tc.u_shadowTaps[softAt + n].xy;
        let off = radius * vec2f(p.x * turn.x - p.y * turn.y, p.x * turn.y + p.y * turn.x);
        soft += shadowTap(at0 + off * lc.u_shadowParams.y, lo, hi, wide);
    }
    soft /= f32(softTaps);
    if (narrow > 0.0) { return mix(soft, tentWide, narrow); }
    return soft;
#endif
}
#endif
)"
R"(fn shadowFactor3D(worldPos : vec3f, N : vec3f, L : vec3f, source : vec2f,
                  first : i32, count : i32) -> f32 {
#ifndef ES_RECEIVE_SHADOW
    return 1.0;
#else
    if (lc.u_shadowParams.x < 0.5) { return 1.0; }
    let NoL = clamp(dot(N, L), 0.0, 1.0);
    var obscured = 0.0;
    var remaining = 1.0;
    for (var k = 0; k < 16; k++) {
        if (k >= count) { break; }
        let t = first + k;
        let m = lc.u_shadowMatrix[t];
        let lcp = m * vec4f(worldPos, 1.0);
        // Behind a perspective light or past a tile's depth range, the receiver has no sample.
        if (lcp.w <= 0.0) { continue; }
        let proj = lcp.xyz / lcp.w;
        let uv = proj.xy * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0
            || proj.z < 0.0 || proj.z > 1.0) { continue; }
        let visibility = sampleShadowTile3D(t, m, lcp, proj, worldPos, N, L, source, NoL);
        // The next cascade takes up the remaining weight; open light takes up any
        // part no tile covers. Individual hair layers keep their dedicated lookup.
        let share = select(shadowCascadeWeight(t, proj, uv), 1.0, g_hairShadow > 0.0);
        obscured += remaining * share * (1.0 - visibility);
        if (share >= 1.0) { break; }
        remaining *= 1.0 - share;
    }
    return 1.0 - obscured;
#endif
}
)"
// Split again for the same cap; the WGSL is unchanged.
R"(fn cutoutMipBias(cutoff : f32) -> f32 {
    return select(0.0, frame.raster.y, cutoff > 0.0);
}
fn cutoutCoverage(a : f32, cutoff : f32, edge : f32) -> f32 {
    if (frame.raster.x > 0.5) { return step(cutoff, a); }
    return (a - cutoff) / max(edge, 1e-4) + 0.5;
}
fn sampleNormal(map : texture_2d<f32>, samp : sampler, uv : vec2f) -> vec3f {
    let xy = textureSampleLevel(map, samp, uv, 0.0).xy * 2.0 - 1.0;
    return vec3f(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
}
// Through the mip chain, with gradients the caller took before any branch.
fn sampleNormalGrad(map : texture_2d<f32>, samp : sampler, uv : vec2f,
                    ddx : vec2f, ddy : vec2f) -> vec3f {
    let xy = textureSampleGrad(map, samp, uv, ddx, ddy).xy * 2.0 - 1.0;
    return vec3f(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
}
fn scaleNormal(normal : vec3f, scale : f32) -> vec3f {
    let n = normal * vec3f(scale, scale, 1.0);
    if (dot(n, n) < 1e-12) { return vec3f(0.0, 0.0, 1.0); }
    return normalize(n);
}
fn perturbNormal(N : vec3f, worldPos : vec3f, uv : vec2f, tangentNormal : vec3f) -> vec3f {
    // The derivatives first: they are only valid in uniform control flow, and the choice below depends on a variable.
    let dp1 = dpdx(worldPos);
    // A target's rows are bottom-up here as in GL, so dpdy is GLSL's dFdy.
    let dp2 = dpdy(worldPos);
    let duv1 = dpdx(uv);
    let duv2 = dpdy(uv);
    let dp2perp = cross(dp2, N);
    let dp1perp = cross(N, dp1);
    let T = dp2perp * duv1.x + dp1perp * duv2.x;
    let B = dp2perp * duv1.y + dp1perp * duv2.y;
    let m = max(dot(T, T), dot(B, B));
    let scale = max(dot(dp1, dp1), dot(dp2, dp2)) * max(dot(duv1, duv1), dot(duv2, duv2));
    // Each axis to unit length on its own: a texture stretched more along one axis than the other (a face unwrapped into an atlas) has
    // a short T beside a long B, and scaling both by the longer one would leave the normal map flat along the short one.
    let derived = select(N, normalize(mat3x3f(T * inverseSqrt(max(dot(T, T), 1e-20)), B * inverseSqrt(max(dot(B, B), 1e-20)), N) * tangentNormal),
                         m > scale * 1e-6);
    // The frame the normal map was baked in, when the geometry carries it: the tangent made square to the interpolated normal.
    // Chosen by select, not by returning early: behind a branch Metal sinks the derivatives above into it, where a quad the
    // triangle only partly covers has lost its helpers, and every pixel along an edge lost its normal map (skin-detail).
    let Tg = normalize(g_worldTangent.xyz - N * dot(N, g_worldTangent.xyz));
    let Bg = cross(N, Tg) * g_worldTangent.w;
    let baked = normalize(mat3x3f(Tg, Bg, N) * tangentNormal);
    return select(derived, baked, dot(g_worldTangent.xyz, g_worldTangent.xyz) > 1e-8);
}
// Where a world point lands in this camera's part of a screen-space mask: on the Z = 0
// plane, which is the plane a 2D occluder hides things in, and through this same camera
// so the landing agrees. Negative x = nothing to read.
fn mask2DUv(worldPos : vec2f) -> vec2f {
    let clip = frame.projection * vec4f(worldPos, 0.0, 1.0);
    if (clip.w <= 0.0) { return vec2f(-1.0, -1.0); }
    let ndc = clip.xy / clip.w * 0.5 + 0.5;
    return lc.u_mask2DRect.xy + ndc * lc.u_mask2DRect.zw;
}
fn mask2DChannel(m : vec4f, channel : f32) -> f32 {
    if (channel < 0.5) { return m.r; }
    if (channel < 1.5) { return m.g; }
    if (channel < 2.5) { return m.b; }
    return m.a;
}
fn shadowFactor2D(channel : f32, worldPos : vec2f) -> f32 {
    if (channel < 0.0 || lc.u_mask2DRect.z <= 0.0) { return 1.0; }
    let uv = mask2DUv(worldPos);
    if (uv.x < 0.0) { return 1.0; }
    // Channels 4 to 7 live in the second mask, which takes the shape mask's unit in a frame with no cookie.
    var hidden = 0.0;
    if (channel < 3.5) { hidden = mask2DChannel(frameScreenTexel(uv, 0), channel); }
    else { hidden = mask2DChannel(frameScreenTexel(uv, 1), channel - 4.0); }
    return 1.0 - min(hidden, 1.0);
}
// What the light's own SHAPE covers here — its cookie, drawn into the shape mask at the
// light's place. A light with no shape keeps the whole circle it always had.
fn shapeFactor2D(channel : f32, worldPos : vec2f) -> f32 {
    if (channel < 0.0 || lc.u_mask2DRect.z <= 0.0) { return 1.0; }
    let uv = mask2DUv(worldPos);
    if (uv.x < 0.0) { return 1.0; }
    return min(mask2DChannel(frameScreenTexel(uv, 1), channel), 1.0);
}
)"
// Split, not restructured: MSVC caps ONE string literal at 16380 bytes
// and this twin passed it. Adjacent literals concatenate with no cap, so
// the WGSL is byte-for-byte what it was.
R"(fn distributionGGX(NdotH : f32, a : f32) -> f32 {
    let a2 = a * a;
    let d = NdotH * NdotH * (a2 - 1.0) + 1.0;
    return a2 / max(3.14159265 * d * d, 1e-7);
}
fn geometrySmith(NdotV : f32, NdotL : f32, roughness : f32) -> f32 {
    let k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
    return (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
}
// Smith's masking-shadowing for GGX, height-correlated, folded with the 1 / (4 NdotV NdotL) of the microfacet BRDF (the visibility term),
// at alpha = roughness^2: what the environment term above integrates and what Blender's GGX uses. The Schlick-GGX k = (r + 1)^2 / 8 it
// replaces shadows too much at a grazing view and a high roughness, which left the rim of a rough metal a quarter darker under a lamp.
fn visibilitySmithGGX(NdotV : f32, NdotL : f32, a : f32) -> f32 {
    let a2 = a * a;
    let gv = NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2);
    let gl = NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2);
    return 0.5 / max(gv + gl, 1e-5);
}
fn fresnelSchlick(VdotH : f32, F0 : vec3f) -> vec3f {
    return F0 + (vec3f(1.0) - F0) * pow(1.0 - VdotH, 5.0);
}
// How much of the environment's reflection an occluded point still sees (see the GLSL twin). 1 where nothing occludes.
fn specularOcclusion(NdotV : f32, ao : f32, roughness : f32) -> f32 {
    return clamp(pow(NdotV + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0);
}
// The split-sum environment term of GGX (height-correlated Smith, alpha = roughness^2): the scale and bias of F0 over the hemisphere,
// fitted to the integral by tools/gen-dfg-fit.py (worst 3%, mean under 0.6%; Karis' fit before it was 21% low for a metal at roughness 0.5).
fn envBRDFApprox(NdotV : f32, roughness : f32) -> vec2f {
    let tx = (2.0 * (clamp(NdotV, 0.02, 1.0) - 0.02) / 0.98 - 1.0);
    let ty = 2.0 * clamp(roughness, 0.0, 1.0) - 1.0;
    let px0 = 1.0;
    let px1 = tx;
    let px2 = (3.0 * tx * px1 - 1.0 * px0) / 2.0;
    let px3 = (5.0 * tx * px2 - 2.0 * px1) / 3.0;
    let px4 = (7.0 * tx * px3 - 3.0 * px2) / 4.0;
    let px5 = (9.0 * tx * px4 - 4.0 * px3) / 5.0;
    let px6 = (11.0 * tx * px5 - 5.0 * px4) / 6.0;
    let py0 = 1.0;
    let py1 = ty;
    let py2 = (3.0 * ty * py1 - 1.0 * py0) / 2.0;
    let py3 = (5.0 * ty * py2 - 2.0 * py1) / 3.0;
    let py4 = (7.0 * ty * py3 - 3.0 * py2) / 4.0;
    let py5 = (9.0 * ty * py4 - 4.0 * py3) / 5.0;
    let py6 = (11.0 * ty * py5 - 5.0 * py4) / 6.0;
    let g = 1.0 / (clamp(NdotV, 0.02, 1.0) + 0.1);
    let sumMetal = (0.7771111 - 0.2780760 * py1 - 0.0654304 * py2 - 0.0705640 * py3 + 0.0859185 * py4 + 0.0016314 * py5 - 0.0014479 * py6) + px1 * (0.0048182 - 0.1346961 * py1 - 0.1342442 * py2 + 0.1115811 * py3 - 0.0497620 * py4 - 0.0098451 * py5 - 0.0004214 * py6) + px2 * (0.0004797 + 0.0654544 * py1 + 0.0215100 * py2 - 0.0948616 * py3 + 0.0774489 * py4 + 0.0139819 * py5 - 0.0151021 * py6) + px3 * (0.0022918 - 0.0244567 * py1 + 0.0056279 * py2 + 0.0393924 * py3 - 0.0613759 * py4 + 0.0099383 * py5 + 0.0092971 * py6) + px4 * (-0.0025728 + 0.0085869 * py1 - 0.0069877 * py2 - 0.0115072 * py3 + 0.0327063 * py4 - 0.0167796 * py5 + 0.0019107 * py6) + px5 * (0.0018089 - 0.0031015 * py1 + 0.0047701 * py2 + 0.0018675 * py3 - 0.0134691 * py4 + 0.0139776 * py5 - 0.0087024 * py6) + px6 * (-0.0008609 + 0.0010956 * py1 - 0.0024048 * py2 + 0.0005262 * py3 + 0.0035639 * py4 - 0.0080487 * py5 + 0.0080563 * py6) + g * (0.0220605 + 0.0049886 * py1 - 0.0108884 * py2 + 0.0359254 * py3 - 0.0336876 * py4);
    let sumDielectric = (0.1105178 - 0.1470108 * py1 + 0.0706290 * py2 - 0.0048613 * py3 - 0.0190413 * py4 + 0.0038142 * py5 - 0.0002643 * py6) + px1 * (-0.1400053 + 0.2220226 * py1 - 0.1204309 * py2 + 0.0033027 * py3 + 0.0348652 * py4 - 0.0115348 * py5 + 0.0015711 * py6) + px2 * (0.0993738 - 0.1696809 * py1 + 0.1055418 * py2 - 0.0166890 * py3 - 0.0245166 * py4 + 0.0153020 * py5 - 0.0048468 * py6) + px3 * (-0.0363361 + 0.0724203 * py1 - 0.0631513 * py2 + 0.0261354 * py3 + 0.0041759 * py4 - 0.0092203 * py5 + 0.0054510 * py6) + px4 * (0.0046882 - 0.0144579 * py1 + 0.0238812 * py2 - 0.0200861 * py3 + 0.0078934 * py4 - 0.0001779 * py5 - 0.0024009 * py6) + px5 * (0.0013258 - 0.0006506 * py1 - 0.0049831 * py2 + 0.0084229 * py3 - 0.0075026 * py4 + 0.0046720 * py5 - 0.0007627 * py6) + px6 * (-0.0005364 + 0.0008141 * py1 + 0.0002790 * py2 - 0.0016584 * py3 + 0.0027280 * py4 - 0.0028646 * py5 + 0.0010557 * py6) + g * (-0.0075790 + 0.0243928 * py1 - 0.0212081 * py2 + 0.0063496 * py3 + 0.0036408 * py4);
    let scale = (sumMetal - sumDielectric) / 0.96;
    return vec2f(scale, sumMetal - scale);
}
// One authority for the environment's orientation: every direction that asks the
// environment anything comes through here, so a turned sky cannot disagree with a
// turned reflection. The query turns the other way, the world under it.
fn envDirection(d : vec3f) -> vec3f {
    let a = -lc.u_envTint.a;
    let s = sin(a);
    let c = cos(a);
    return vec3f(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
}
fn shIrradiance(sh : array<vec4f, 9>, N : vec3f) -> vec3f {
    return sh[0].rgb * 0.282095
        + sh[1].rgb * (0.488603 * N.y)
        + sh[2].rgb * (0.488603 * N.z)
        + sh[3].rgb * (0.488603 * N.x)
        + sh[4].rgb * (1.092548 * N.x * N.y)
        + sh[5].rgb * (1.092548 * N.y * N.z)
        + sh[6].rgb * (0.315392 * (3.0 * N.z * N.z - 1.0))
        + sh[7].rgb * (1.092548 * N.x * N.z)
        + sh[8].rgb * (0.546274 * (N.x * N.x - N.y * N.y));
}
fn ambientFacing(dir : vec3f) -> vec3f {
    return lc.u_ambient.rgb + lc.u_ambientGround.rgb * (0.5 - 0.5 * dir.y);
}
fn envIrradiance(Nw : vec3f) -> vec3f {
    // Read in place, not passed: an array handed to a function is copied, all nine, for every pixel.
    let N = envDirection(Nw);
    let sh = lc.u_envIrradiance[0].rgb * 0.282095
        + lc.u_envIrradiance[1].rgb * (0.488603 * N.y)
        + lc.u_envIrradiance[2].rgb * (0.488603 * N.z)
        + lc.u_envIrradiance[3].rgb * (0.488603 * N.x)
        + lc.u_envIrradiance[4].rgb * (1.092548 * N.x * N.y)
        + lc.u_envIrradiance[5].rgb * (1.092548 * N.y * N.z)
        + lc.u_envIrradiance[6].rgb * (0.315392 * (3.0 * N.z * N.z - 1.0))
        + lc.u_envIrradiance[7].rgb * (1.092548 * N.x * N.z)
        + lc.u_envIrradiance[8].rgb * (0.546274 * (N.x * N.x - N.y * N.y));
    var lit = max(sh, vec3f(0.0)) * lc.u_envTint.rgb;
    // The ground before a face turned from the sun is in that face's own shadow: its bounce, which the nine hold as one lit
    // floor, is taken off it by u_envIrradiance[0].w (Environment::groundShade). The ground's light is what faces straight down.
    let sunSlot = i32(lc.u_shadowParams.z) - 1;
    if (lc.u_envIrradiance[0].w > 0.0 && sunSlot >= 0) {
        // Up and the light from straight below it ride in the w of the next six (LightStore::setEnvironmentGroundShade):
        // a planet's ground is not level away from its pole.
        let aim = lc.u_lights[sunSlot].posDir;
        let up = vec3f(lc.u_envIrradiance[1].w, lc.u_envIrradiance[2].w, lc.u_envIrradiance[3].w);
        var towardSun = -vec3f(aim.x, aim.y, aim.w);
        towardSun -= up * dot(towardSun, up);
        var away = 0.0;
        if (dot(towardSun, towardSun) > 1e-8) { away = smoothstep(0.0, 0.5, -dot(Nw - up * dot(Nw, up), normalize(towardSun))); }
        let below = vec3f(lc.u_envIrradiance[4].w, lc.u_envIrradiance[5].w, lc.u_envIrradiance[6].w);
        lit = max(lit - below * lc.u_envTint.rgb * ((0.5 - 0.5 * dot(Nw, up)) * away * lc.u_envIrradiance[0].w), vec3f(0.0));
    }
    return ambientFacing(Nw) + lit;
}
// The GLSL twin's indirectIrradiance: a volume replaces the environment, because a
// surface has one indirect term and a volume already holds every light and bounce
// that reached the point.
#ifdef MESH_LIGHTMAP
fn bakedIrradiance() -> vec3f {
    let c = textureSampleLevel(t5, s5, g_lightmap.xy, 0.0).rgb;
    return c * c * 8.0;
}
// The Stationary lights the bake kept apart: see the GLSL twin.
fn bakedLamps() -> vec3f {
#ifdef ES_SURFACE_3D
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    let patches = pc.u_probeIrradiance[base].y;
    if (patches < 0.5) { return vec3f(0.0); }
    let at = pc.u_probeIrradiance[base + 7];
    var share = textureSampleLevel(t5, s5, g_lightmap.xy + at.xy, 0.0).rgb;
    share *= share;
    var sum = pc.u_probeIrradiance[base + 1].rgb * share.r + pc.u_probeIrradiance[base + 2].rgb * share.g
        + pc.u_probeIrradiance[base + 3].rgb * share.b;
    if (patches > 1.5) {
        share = textureSampleLevel(t5, s5, g_lightmap.xy + at.zw, 0.0).rgb;
        share *= share;
        sum += pc.u_probeIrradiance[base + 4].rgb * share.r + pc.u_probeIrradiance[base + 5].rgb * share.g
            + pc.u_probeIrradiance[base + 6].rgb * share.b;
    }
    return sum;
#else
    return vec3f(0.0);
#endif
}
#endif
#ifdef ES_SURFACE_3D
#ifndef MESH_LIGHTMAP
// See the GLSL twin: the grid itself, at P, through its indirection cell and the brick that names.
fn probeGridIrradiance(N : vec3f, P : vec3f) -> vec4f {
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    let a = pc.u_probeIrradiance[base + 1];
    let b = pc.u_probeIrradiance[base + 2];
    let c = pc.u_probeIrradiance[base + 3];
    let d = pc.u_probeIrradiance[base + 4];
    let last = vec3f(a.w, b.w, c.w);
    let g = clamp((P - a.xyz) * b.xyz, vec3f(0.0), last);
    let cell = min(floor(g * 0.25), max(ceil(last * 0.25) - 1.0, vec3f(0.0)));
    let brick = textureLoad(t5, vec3i(c.xyz + cell + 0.5), 0);
    let first = floor(cell / brick.w) * brick.w;
    let uvw = (brick.xyz + (g - first * 4.0) / brick.w + 0.5) * d.xyz;
    var basis = array<f32, 9>(0.282095, 0.488603 * N.y, 0.488603 * N.z, 0.488603 * N.x,
                              1.092548 * N.x * N.y, 1.092548 * N.y * N.z, 0.315392 * (3.0 * N.z * N.z - 1.0),
                              1.092548 * N.x * N.z, 0.546274 * (N.x * N.x - N.y * N.y));
    var sum = vec4f(0.0);
    for (var i = 0; i < 9; i = i + 1) {
        sum += textureSampleLevel(t5, s5, uvw + vec3f(f32(i) * d.w * d.x, 0.0, 0.0), 0.0) * basis[i];
    }
    return sum;
}
#endif
#endif
// See the GLSL twin: how much of the sky a probe sees toward d, 1 where nothing was baked of it.
fn skyOcclusion(d : vec3f) -> f32 {
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    let sky = pc.u_probeIrradiance[base + 9];
    var v = 1.0;
    if (sky.z >= 0.5) {
#ifdef ES_SURFACE_3D
#ifndef MESH_LIGHTMAP
        if (pc.u_probeIrradiance[base].w > 1.5) {
            v = probeGridIrradiance(d, g_probePos).a;
        } else
#endif
#endif
        {
            v = sky.y * 0.282095
                + pc.u_probeIrradiance[base + 1].w * (0.488603 * d.y)
                + pc.u_probeIrradiance[base + 2].w * (0.488603 * d.z)
                + pc.u_probeIrradiance[base + 3].w * (0.488603 * d.x)
                + pc.u_probeIrradiance[base + 4].w * (1.092548 * d.x * d.y)
                + pc.u_probeIrradiance[base + 5].w * (1.092548 * d.y * d.z)
                + pc.u_probeIrradiance[base + 6].w * (0.315392 * (3.0 * d.z * d.z - 1.0))
                + pc.u_probeIrradiance[base + 7].w * (1.092548 * d.x * d.z)
                + pc.u_probeIrradiance[base + 8].w * (0.546274 * (d.x * d.x - d.y * d.y));
        }
    }
    return clamp(v, 0.0, 1.0);
}
// See the GLSL twin: one exit, for the shape the two share.
)"
R"(fn indirectIrradiance(N : vec3f) -> vec3f {
    var result : vec3f;
#ifdef ES_SURFACE_3D
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    let mode = pc.u_probeIrradiance[base].w;
#ifndef MESH_LIGHTMAP
    if (mode > 1.5) {
        let grid = probeGridIrradiance(N, g_probePos);
        let sky = step(0.5, pc.u_probeIrradiance[base + 9].z);
        result = max(grid.rgb, vec3f(0.0)) * lc.u_bakedTint.rgb + envIrradiance(N) * (clamp(grid.a, 0.0, 1.0) * sky);
    } else
#endif
    if (mode > 0.5) {
        var sh : array<vec4f, 9>;
        for (var i = 0; i < 9; i = i + 1) { sh[i] = pc.u_probeIrradiance[base + i]; }
        let sky = step(0.5, pc.u_probeIrradiance[base + 9].z);
        result = max(shIrradiance(sh, N), vec3f(0.0)) * lc.u_bakedTint.rgb + envIrradiance(N) * (skyOcclusion(N) * sky);
    } else {
        result = envIrradiance(N);
    }
#else
    result = envIrradiance(N);
#endif
#ifdef MESH_LIGHTMAP
    if (g_lightmap.z > 0.5) { result = (bakedIrradiance() + bakedLamps()) * lc.u_bakedTint.rgb; }
#endif
    return result;
}
// Which column of the atlas this instance reflects, from the run its own index
// names. Zero — an instance inside no probe, or a draw that carries no run at all
// — is the environment, which is what every surface reflected before probes.
fn reflectionColumn() -> f32 {
    let base = clamp(i32(g_probeSlot), 0, 99) * 10;
    return pc.u_probeIrradiance[base + 9].x;
}
fn octEncode(d : vec3f) -> vec2f {
    var p = d.xz / max(abs(d.x) + abs(d.y) + abs(d.z), 1e-6);
    if (d.y < 0.0) {
        p = (1.0 - abs(vec2f(p.y, p.x)))
          * vec2f(select(-1.0, 1.0, p.x >= 0.0), select(-1.0, 1.0, p.y >= 0.0));
    }
    return p * 0.5 + 0.5;
}
fn envSampleColumn(R : vec3f, mip : f32, column : f32) -> vec3f {
#ifndef ES_ENV_MAP
    return vec3f(0.0);
#else
    let face = lc.u_envParams.w;
    let size = face * exp2(-mip);
    let yOff = 2.0 * face * (1.0 - exp2(-mip)) + 2.0 * mip;
    let col = face + 2.0;
    let atlasW = col * lc.u_reflParams.x;
    let atlasH = 2.0 * face * (1.0 - exp2(-(lc.u_envParams.z + 1.0)))
               + 2.0 * (lc.u_envParams.z + 1.0);
    // The sky turns with the environment; a baked column does not — it was solved
    // in world space, and turning it would spin a room about its own middle.
    let uv = octEncode(select(R, envDirection(R), column < 0.5));
    // Kept inside this column's own face, border ring included: a tap that leaves
    // it reads whatever the sampler's wrap mode says, and the two backends do not
    // answer that alike — one repeats to the far edge, the other clamps.
    let lo2 = vec2f(column * col + 0.5, yOff + 0.5);
    let hi2 = vec2f(column * col + size + 1.5, yOff + size + 1.5);
    let px = clamp(vec2f(column * col + 1.0 + uv.x * size, yOff + 1.0 + uv.y * size), lo2, hi2);
    let t = textureSampleLevel(t3, s3, px / vec2f(atlasW, atlasH), 0.0);
    return t.rgb * t.rgb * (t.a * t.a * lc.u_envParams.y);
#endif
}
fn envSampleMip(R : vec3f, mip : f32) -> vec3f { return envSampleColumn(R, mip, 0.0); }
// Where the reflected ray LEAVES this column's box, aimed from there rather than
// from infinitely far: what makes a reflection slide across a wall as the eye moves
// instead of being painted onto it.
fn reflectionDirection(R : vec3f, P : vec3f, column : f32) -> vec3f {
    if (column < 0.5) { return R; }
    let i = i32(column) * 2 - 2;
    let lo = lc.u_reflBox[i].xyz;
    let hi = lc.u_reflBox[i + 1].xyz;
    // Never zero, so a ray parallel to a face divides to an infinity the min
    // discards rather than to the NaN that would blacken the pixel.
    let d = max(abs(R), vec3f(1e-6)) * (step(vec3f(0.0), R) * 2.0 - vec3f(1.0));
    let t = min(min(max((hi.x - P.x) / d.x, (lo.x - P.x) / d.x),
                    max((hi.y - P.y) / d.y, (lo.y - P.y) / d.y)),
                    max((hi.z - P.z) / d.z, (lo.z - P.z) / d.z));
    if (!(t > 0.0)) { return R; }
    return (P + R * t) - (lo + hi) * 0.5;
}
fn envRadiance(R : vec3f, roughness : f32, column : f32, P : vec3f) -> vec3f {
    g_probePos = P;
#ifdef ES_ENV_MAP
    if (planar.planarParams.x > 0.5) {
        let clip = planar.planarProjection * vec4f(P, 1.0);
        if (clip.w <= 0.0) { return vec3f(0.0); }
        let uv = clip.xy / clip.w * vec2f(0.5, 0.5 * planar.planarParams.y) + vec2f(0.5);
        if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec3f(0.0); }
        // A small roughness-scaled blur (not prefiltered GGX): nine taps, at least 1.5 px wide, round on screen.
        let reach = max(planar.planarParams.z * 1.5, roughness * roughness * 0.04);
        let r = vec2f(reach, reach * planar.planarParams.w / planar.planarParams.z);
        let d = r * 0.7071;
        let seen = textureSampleLevel(t3, s3, uv, 0.0).rgb * 0.2
            + (textureSampleLevel(t3, s3, clamp(uv + vec2f(r.x, 0.0), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv - vec2f(r.x, 0.0), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv + vec2f(0.0, r.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv - vec2f(0.0, r.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv + d, vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv - d, vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv + vec2f(d.x, -d.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb
            + textureSampleLevel(t3, s3, clamp(uv + vec2f(-d.x, d.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb) * 0.1;
        // A reflected sun or a sky's hot spot is far brighter than any picture holds, and a mirror shows all of it: the colour is
        // brought under a soft ceiling of 1.5 by its brightest channel (a knee from 0.75, so no edge shows where it starts), so a burning orange stays orange instead of clipping toward white.
        let peak = max(seen.r, max(seen.g, seen.b));
        let held = select(0.75 + 0.75 * (1.0 - exp(-(peak - 0.75) / 0.75)), peak, peak <= 0.75);
        return seen * (held / max(peak, 1e-4));
    }
#endif
    if (lc.u_envParams.x < 0.5) { return ambientFacing(R); }
    let dir = reflectionDirection(R, P, column);
    let lod = clamp(roughness, 0.0, 1.0) * lc.u_envParams.z;
    let lo = floor(lod);
    let a = envSampleColumn(dir, lo, column);
    let b = envSampleColumn(dir, min(lo + 1.0, lc.u_envParams.z), column);
    // A baked column is the WHOLE radiance that reached its probe — the sky, the
    // ambient and every bounce. Adding the flat term or the sky's tint on top
    // would count the light the capture already saw a second time.
    if (column >= 0.5) {
        let baked = mix(a, b, lod - lo);
        // What the bake saw, as the weather now says it looks: dimmer, and with less of its colour.
        let grey = dot(baked, vec3f(0.2126, 0.7152, 0.0722));
        return mix(vec3f(grey), baked, lc.u_reflParams.z) * lc.u_reflParams.y;
    }
    return (lc.u_ambient.rgb + mix(a, b, lod - lo) * lc.u_envTint.rgb) * skyOcclusion(R);
}
// Which definition of "where is the light" this surface is shaded with. One with a
// real third coordinate measures against the light's own; a sprite has no depth to
// measure against, so a positional light goes on hovering its radius above it.
#ifdef ES_SURFACE_3D
fn lightVector(pd : vec4f, sh : vec4f, worldPos : vec3f) -> vec3f {
    return vec3f(pd.xy, sh.z) - worldPos;
}
fn lightDistance(toLight : vec3f) -> f32 { return length(toLight); }
fn spotCone(sp : vec4f, sh : vec4f, toLight : vec3f, dist : f32) -> f32 {
    let axis = normalize(vec3f(sp.xy, sh.w));
    var toFrag = axis;
    if (dist > 0.0001) { toFrag = -toLight / dist; }
    return smoothstep(sp.w, sp.z, dot(axis, toFrag));
}
#else
fn lightVector(pd : vec4f, sh : vec4f, worldPos : vec3f) -> vec3f {
    return vec3f(pd.xy - worldPos.xy, max(pd.w, 1.0));
}
fn lightDistance(toLight : vec3f) -> f32 { return length(toLight.xy); }
fn spotCone(sp : vec4f, sh : vec4f, toLight : vec3f, dist : f32) -> f32 {
    // A cone aimed out of the plane has no axis IN it, and this half of the shading
    // has nowhere else to read one — so it lights the way an unrotated spot always has.
    var axis = vec2f(0.0, -1.0);
    if (dot(sp.xy, sp.xy) > 1e-8) { axis = normalize(sp.xy); }
    var toFrag = axis;
    if (dist > 0.0001) { toFrag = -toLight.xy / dist; }
    return smoothstep(sp.w, sp.z, dot(axis, toFrag));
}
#endif
fn towardLight(toLight : vec3f, N : vec3f) -> vec3f {
    if (dot(toLight, toLight) > 1e-8) { return normalize(toLight); }
    return N;
}
// The ramp from a light's reach down to nothing. fo.x holds it at full out to its own
// radius; fo.y shapes what is left. The exponent is floored because pow(0, 0) is 1 —
// a light that reaches nowhere would light everything.
fn distanceFalloff(dist : f32, reach : f32, fo : vec4f) -> f32 {
    let ramp = clamp((reach - dist) / max(reach - fo.x, 1e-4), 0.0, 1.0);
    let shaped = pow(ramp, max(fo.y, 1e-3));
    // See the GLSL twin: fo.y < 0 is an inverse-square light, -fo.y world units to the metre.
    let metres = dist / max(-fo.y, 1e-4);
    let q = dist / max(reach, 1e-4);
    let w = clamp(1.0 - q * q * q * q, 0.0, 1.0);
    return select(shaped, w * w / max(metres * metres, 0.01), fo.y < 0.0);
}
)"
// Split again for the same reason: the surface layers and the lighting that reads them.
R"(struct SurfaceExt { coat : vec4f, coatN : vec4f, sheen : vec4f, aniso : vec4f, scatter : vec4f, trans : vec4f, film : vec4f, misc : vec4f, strand : vec4f, horizon : vec4f, horizonRest : vec4f, horizonStrength : f32, sphereHorizon : vec4f };
fn surfaceExtNone(N : vec3f) -> SurfaceExt {
    return SurfaceExt(vec4f(0.0), vec4f(N, 0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0),
                      vec4f(0.04, 0.0, 0.0, 0.0), vec4f(0.6, 0.0, 0.0, 0.0), vec4f(0.0), vec4f(0.0), 1.0, vec4f(0.0));
}
fn horizonSun(horizon : vec4f, rest : vec4f, L : vec3f) -> f32 {
    if (dot(horizon + rest, vec4f(1.0)) <= 0.0) { return 1.0; }
    let horizontal = length(L.xz);
    // Vertical light has no azimuth to compare with the terrain horizon.
    if (horizontal < 1e-4) { return step(0.0, L.y); }
    // An octant lies between its major cardinal axis and the quadrant's diagonal.
    // Interpolate across that arc so a ridge next to an open bearing cannot shade it.
    let axis = abs(L.xz);
    let east = L.x >= 0.0;
    let south = L.z >= 0.0;
    let cardinal = select(select(rest.z, horizon.z, south), select(rest.x, horizon.x, east), axis.x >= axis.y);
    let diagonal = select(select(rest.y, rest.w, east), select(horizon.w, horizon.y, east), south);
    let angle = atan(min(axis.x, axis.y) / max(axis.x, axis.y));
    let rise = mix(cardinal, diagonal, angle * 1.27323954);
    return smoothstep(rise - 0.03, rise + 0.03, L.y);
}
fn distributionCharlie(NdotH : f32, a : f32) -> f32 {
    let invA = 1.0 / max(a, 1e-3);
    let sin2 = max(1.0 - NdotH * NdotH, 0.0078125);
    return (2.0 + invA) * pow(sin2, invA * 0.5) / 6.28318531;
}
fn visibilityNeubelt(NdotV : f32, NdotL : f32) -> f32 {
    return 1.0 / max(4.0 * (NdotL + NdotV - NdotL * NdotV), 1e-4);
}
fn distributionGGXAniso(at : f32, ab : f32, ToH : f32, BoH : f32, NoH : f32) -> f32 {
    let a2 = at * ab;
    let d = vec3f(ab * ToH, at * BoH, a2 * NoH);
    let b2 = a2 / max(dot(d, d), 1e-7);
    return a2 * b2 * b2 / 3.14159265;
}
fn visibilityGGXAniso(at : f32, ab : f32, ToV : f32, BoV : f32, ToL : f32, BoL : f32, NoV : f32, NoL : f32) -> f32 {
    let lambdaV = NoL * length(vec3f(at * ToV, ab * BoV, NoV));
    let lambdaL = NoV * length(vec3f(at * ToL, ab * BoL, NoL));
    return 0.5 / max(lambdaV + lambdaL, 1e-5);
}
fn filmFresnel(F : vec3f, cosTheta : f32, film : vec4f) -> vec3f {
    let sinT2 = (1.0 - cosTheta * cosTheta) / (film.y * film.y);
    let cosT = sqrt(max(1.0 - sinT2, 0.0));
    let opd = 2.0 * film.y * film.z * cosT;
    let tint = vec3f(0.5) + vec3f(0.5) * cos(vec3f(6.28318531 * opd) / vec3f(650.0, 510.0, 475.0));
    return clamp(F * mix(vec3f(1.0), tint * 2.0, vec3f(film.x)), vec3f(0.0), vec3f(1.0));
}
// ES_LIGHT_MOBILE (lighting: mobile): the GLSL twin's small-GPU composition. The sun's shadow is its first cascade holding the point,
// four taps; other lights add diffuse only; the environment is nine-term irradiance and one reflection mip.
#ifdef ES_LIGHT_MOBILE
fn mobileSunShadow(worldPos : vec3f, NoL : f32, first : i32, count : i32) -> f32 {
#ifndef ES_RECEIVE_SHADOW
    return 1.0;
#else
    for (var k = 0; k < 4; k++) {
        if (k >= count) { break; }
        let t = first + k;
        let c = lc.u_shadowMatrix[t] * vec4f(worldPos, 1.0);
        if (c.w <= 0.0) { continue; }
        let proj = c.xyz / c.w;
        let uv = proj.xy * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || proj.z < 0.0 || proj.z > 1.0) { continue; }
        let rect = lc.u_shadowTile[t];
        let texelUv = lc.u_shadowParams.y;
        let lo = rect.xy + texelUv * 0.5;
        let hi = rect.xy + rect.z - texelUv * 0.5;
        let here = clamp(proj.z * 0.5 + 0.5, 0.0, 1.0) - 0.0015 * (1.0 + 2.0 * sqrt(1.0 - NoL * NoL) / max(NoL, 0.2));
        let f = (rect.xy + uv * rect.z) / texelUv - 0.5;
        let base = (floor(f) + 0.5) * texelUv;
        let w = fract(f);
        let s00 = shadowTap(base, lo, hi, here);
        let s10 = shadowTap(base + vec2f(texelUv, 0.0), lo, hi, here);
        let s01 = shadowTap(base + vec2f(0.0, texelUv), lo, hi, here);
        let s11 = shadowTap(base + vec2f(texelUv), lo, hi, here);
        return mix(mix(s00, s10, w.x), mix(s01, s11, w.x), w.y);
    }
    return 1.0;
#endif
}
fn mobileEnvRadiance(R : vec3f, roughness : f32) -> vec3f {
    if (lc.u_envParams.x < 0.5) { return ambientFacing(R); }
    let mip = floor(clamp(roughness, 0.0, 1.0) * lc.u_envParams.z + 0.5);
    return lc.u_ambient.rgb + envSampleColumn(R, mip, 0.0) * lc.u_envTint.rgb;
}
fn mobileEnvIrradiance(Nw : vec3f) -> vec3f {
    let N = envDirection(Nw);
    let sh = lc.u_envIrradiance[0].rgb * 0.282095
        + lc.u_envIrradiance[1].rgb * (0.488603 * N.y)
        + lc.u_envIrradiance[2].rgb * (0.488603 * N.z)
        + lc.u_envIrradiance[3].rgb * (0.488603 * N.x)
        + lc.u_envIrradiance[4].rgb * (1.092548 * N.x * N.y)
        + lc.u_envIrradiance[5].rgb * (1.092548 * N.y * N.z)
        + lc.u_envIrradiance[6].rgb * (0.315392 * (3.0 * N.z * N.z - 1.0))
        + lc.u_envIrradiance[7].rgb * (1.092548 * N.x * N.z)
        + lc.u_envIrradiance[8].rgb * (0.546274 * (N.x * N.x - N.y * N.y));
    return ambientFacing(Nw) + max(sh, vec3f(0.0)) * lc.u_envTint.rgb;
}
#endif
)"
// Split again: the composition below would carry the literal past MSVC's cap.
R"(// See the GLSL twin.
#ifdef ES_BAKED_SIMPLE
fn bakedSurface(albedo : vec3f, N : vec3f, worldPos : vec3f, roughness : f32, specular : f32) -> vec3f {
    let V = viewDirection(worldPos);
    let ab = envBRDFApprox(max(dot(N, V), 1e-4), roughness);
    return albedo * ((bakedIrradiance() + bakedLamps()) * lc.u_bakedTint.rgb)
        + mobileEnvRadiance(reflect(-V, N), roughness) * (specular * (0.04 * ab.x + ab.y));
}
#endif
fn applyLightingSurfaceBRDF(diffuse : vec3f, F0 : vec3f, N : vec3f, worldPos : vec3f, V : vec3f,
                            roughness : f32, specular : f32, materialAO : f32, ext : SurfaceExt) -> vec3f {
#ifdef ES_SURFACE_ONLY
    return diffuse;
#else
    g_probePos = worldPos;
#ifdef ES_LIGHT_MOBILE
    let a = max(roughness * roughness, 1e-3);
    let NdotV = max(dot(N, V), 1e-4);
    var lit = mobileEnvIrradiance(N) * materialAO;
#ifdef MESH_LIGHTMAP
    if (g_lightmap.z > 0.5) { lit = (bakedIrradiance() + bakedLamps()) * lc.u_bakedTint.rgb * materialAO; }
#endif
    var gloss = vec3f(0.0);
    var coatGloss = vec3f(0.0);
    // The lights this pixel leaves out, baked or out of reach of its screen tile: see the GLSL twin.
#ifndef ES_NO_DIRECT_LIGHT
    var leftOut = 0u;
#ifdef MESH_LIGHTMAP
    if (g_lightmap.z > 0.5) { leftOut = lc.u_bakedLights.x; }
#endif
#ifdef ES_SURFACE_3D
    if ((u32(lc.tileInfo.w) & 2u) != 0u) { leftOut = leftOut | ~loopLightsInSpace(lightCell(worldPos)); }
#endif
    let sunSlot = i32(lc.u_shadowParams.z) - 1;
    if (sunSlot >= 0 && (leftOut & (1u << u32(sunSlot))) == 0u) {
        let sun = lc.u_lights[sunSlot];
        let L = normalize(-vec3f(sun.posDir.xy, sun.posDir.w));
        let ndotl = max(dot(N, L), 0.0);
        if (ndotl > 0.0 && sun.color.a > 0.0) {
            let shadowed = sun.falloff.z;
            let cascades = sun.shadowMap.y % 8.0;
            var vis = 1.0;
            if (cascades * shadowed > 0.0) {
                vis = mix(1.0, mobileSunShadow(worldPos, ndotl, i32(sun.shadowMap.x), i32(cascades)), shadowed);
            }
            let radiance = sun.color.rgb * (sun.color.a * ndotl * vis);
            lit += radiance;
            if (specular > 0.0) {
                let H = normalize(L + V);
                let brdf = distributionGGX(max(dot(N, H), 0.0), a) * visibilitySmithGGX(NdotV, ndotl, a);
                gloss += radiance * fresnelSchlick(max(dot(V, H), 0.0), F0) * (brdf * 3.14159265 * specular);
            }
            // The sun's highlight on a clear coat: see the GLSL twin.
            if (ext.coat.x > 0.0) {
                let Hc = normalize(L + V);
                let VdotH = max(dot(V, Hc), 0.0);
                let coatF0 = select(0.04, ext.coat.z, ext.coat.z > 0.0);
                let Fc = (coatF0 + (1.0 - coatF0) * pow(1.0 - VdotH, 5.0)) * ext.coat.x;
                coatGloss += sun.color.rgb * (sun.color.a * vis * max(dot(ext.coatN.xyz, L), 0.0))
                    * (distributionGGX(max(dot(ext.coatN.xyz, Hc), 0.0), max(ext.coat.y * ext.coat.y, 1e-3))
                       * (0.25 / max(VdotH * VdotH, 1e-4)) * Fc * 3.14159265);
            }
        }
    }
    let lightCount = i32(lc.u_ambient.a);
    for (var i = 0; i < 16; i++) {
        if (i >= lightCount) { break; }
        if (i == sunSlot || (leftOut & (1u << u32(i))) != 0u) { continue; }
        let lamp = lc.u_lights[i];
        if (lamp.color.a <= 0.0) { continue; }
        var Lv : vec3f;
        var att = 1.0;
        if (lamp.posDir.z > 0.5 && lamp.posDir.z < 1.5) {
            Lv = normalize(-vec3f(lamp.posDir.xy, lamp.posDir.w));
        } else {
            let toL = lightVector(lamp.posDir, lamp.shadow, worldPos);
            let dist = length(toL);
            att = distanceFalloff(dist, max(lamp.posDir.w, 0.0001), lamp.falloff);
            Lv = toL / max(dist, 1e-4);
            if (lamp.posDir.z > 1.5) { att *= spotCone(lamp.spot, lamp.shadow, toL, dist); }
        }
        lit += lamp.color.rgb * (lamp.color.a * att * max(dot(N, Lv), 0.0));
    }
#endif
    let ab = envBRDFApprox(NdotV, roughness);
    gloss += mobileEnvRadiance(reflect(-V, N), roughness)
           * (specularOcclusion(NdotV, materialAO, roughness) * specular) * (F0 * ab.x + ab.y);
    var shaded = diffuse * lit + gloss;
    if (ext.coat.x > 0.0) {
        let coatNdotV = max(dot(ext.coatN.xyz, V), 1e-4);
        let cab = envBRDFApprox(coatNdotV, ext.coat.y);
        let Fc = (select(0.04, ext.coat.z, ext.coat.z > 0.0) * cab.x + cab.y) * ext.coat.x;
        shaded = shaded * (1.0 - Fc) + coatGloss + mobileEnvRadiance(reflect(-V, ext.coatN.xyz), ext.coat.y)
               * (specularOcclusion(coatNdotV, materialAO, ext.coat.y) * Fc);
    }
    return shaded;
#else
    let a = max(roughness * roughness, 1e-3);
    let NdotV = max(dot(N, V), 1e-4);
    // The screen's occlusion joins the material's (see the GLSL twin).
    let ao = materialAO * screenOcclusion(worldPos);
    let indirectLight = indirectIrradiance(N) * ao;
    var lit = indirectLight;
    var gloss = vec3f(0.0);
    var extra = vec3f(0.0);
    // As many as are lit: read for a slot nobody uses, a light's six vectors cost more on a phone than the one light shaded.
    let lightCount = i32(lc.u_ambient.a);
    // Which of them can reach this point: see the GLSL twin.
    var reach3D = 0xFFFFu;
    var here = vec4f(0.0);
    if (lc.tileInfo.x > 0.0 || (u32(lc.tileInfo.w) & 2u) != 0u) { here = lightCell(worldPos); }
#ifdef ES_SURFACE_3D
    reach3D = loopLightsInSpace(here);
#endif
    // A surface that draws a lightmap leaves out the lights whose direct light the bake holds: see the GLSL twin.
    var bakedHere = false;
#ifdef MESH_LIGHTMAP
    bakedHere = g_lightmap.z > 0.5;
    if (bakedHere) { reach3D = reach3D & ~lc.u_bakedLights.x; }
#endif
    // The sun through the water, once before the loop: see the GLSL twin.
#ifdef ES_SURFACE_3D
    var waterSunAt = -1;
    var waterSunDirection : vec4f;
    var waterSunColor : vec4f;
    if (lc.u_waterRect.z > 0.0 && !(lc.u_waterDepth.x - worldPos.y < -lc.u_waterDepth.y)
        && lc.u_waterSun.z >= 0.0 && fract(lc.u_waterSun.z) == 0.0 && i32(lc.u_waterSun.z) < lightCount) {
        waterSunAt = i32(lc.u_waterSun.z);
        let waterSunLamp = waterIncidentSun(lc.u_lights[waterSunAt], worldPos);
        waterSunDirection = waterSunLamp.posDir;
        waterSunColor = waterSunLamp.color;
    }
#endif
    for (var i = 0; i < lightCount; i++) {
        if ((reach3D & (1u << u32(i))) == 0u) { continue; }
        var lamp = lc.u_lights[i];
#ifdef ES_SURFACE_3D
        if (i == waterSunAt) {
            lamp.posDir = waterSunDirection;
            lamp.color = waterSunColor;
        }
#endif
        let term = shadeLight(lamp.posDir, lamp.color, lamp.spot, lamp.shadow,
                              lc.u_lights[i].shadowMap, lc.u_lights[i].falloff, N, V, worldPos, a, F0, NdotV, specular, roughness, ext, true);
        lit += term.lit;
        gloss += term.gloss;
        extra += term.extra;
    }
#ifndef ES_LIGHT_DIRECT
    // The lights past the sixteen that are near this point.
    if (lc.tileInfo.x > 0.0) {
        tiledLightsNear(here, false, bakedHere);
        for (var k = nextTiledLight(); k >= 0; k = nextTiledLight()) {
            let lamp = tiledLight(k);
            let term = shadeLight(lamp.posDir, lamp.color, lamp.spot, lamp.shadow, lamp.shadowMap, lamp.falloff,
                                  N, V, worldPos, a, F0, NdotV, specular, roughness, ext, false);
            lit += term.lit;
            gloss += term.gloss;
            extra += term.extra;
        }
    }
#endif
#ifdef ES_LIGHT_RESPONSE
    // A shader that answers for its lights has said all of it: no physical reflection is laid over its answer.
    return diffuse * lit + gloss;
#else
    let ab = envBRDFApprox(NdotV, roughness);
    // The light a rough microfacet surface loses to bounces between its facets, which single-scattering GGX leaves out (a metal at roughness
    // 0.9 came out at half of Blender's brightness): Fdez-Aguera's term for the environment, and the same ratio on the lamps' highlight. What
    // the specular reflects is light the diffuse under it does not get, as in the Principled shader. Hair keeps its own lobes as authored.
    let Ess = ab.x + ab.y;
    let FssEss = F0 * ab.x + vec3f(ab.y);
    var FmsEms = vec3f(0.0);
    var kd = vec3f(1.0);
    if (ext.misc.y <= 0.0 || ext.strand.y > 0.0) {
        let Ems = 1.0 - Ess;
        let Favg = F0 + (vec3f(1.0) - F0) / 21.0;
        FmsEms = FssEss * Favg * Ems / (vec3f(1.0) - Ems * Favg);
        gloss *= vec3f(1.0) + F0 * (1.0 / max(Ess, 0.05) - 1.0);
        kd = max(vec3f(1.0) - (FssEss + FmsEms) * specular, vec3f(0.0));
    }
    var envR = reflect(-V, N);
    if (ext.aniso.w != 0.0 || ext.misc.y > 0.0) {
        let T = ext.aniso.xyz;
        var grain = T;
        if (ext.aniso.w >= 0.0 && ext.misc.y <= 0.0) { grain = cross(N, T); }
        let bent = normalize(cross(cross(grain, V), grain));
        var bendBy = abs(ext.aniso.w);
        if (ext.misc.y > 0.0) { bendBy = 0.55; }
        envR = reflect(-V, normalize(mix(N, bent, vec3f(bendBy))));
    }
    var envF = FssEss + FmsEms;
    if (ext.film.x > 0.0) { envF = filmFresnel(envF, NdotV, ext.film); }
    gloss += envRadiance(envR, roughness, reflectionColumn(), worldPos) * (specularOcclusion(NdotV, ao, roughness) * specular)
           * envF;
    let base = diffuse * lit * kd + gloss;
    var baseScale = 1.0;
    if (ext.coat.x > 0.0) {
        let coatNdotV = max(dot(ext.coatN.xyz, V), 1e-4);
        let cab = envBRDFApprox(coatNdotV, ext.coat.y);
        // coat.z is the coat's reflectance seen straight on; 0 is a varnish's 0.04.
        let coatF0 = select(0.04, ext.coat.z, ext.coat.z > 0.0);
        let Fc = (coatF0 * cab.x + cab.y) * ext.coat.x;
        baseScale *= 1.0 - Fc;
        extra += envRadiance(reflect(-V, ext.coatN.xyz), ext.coat.y, reflectionColumn(), worldPos)
               * (specularOcclusion(coatNdotV, ao, ext.coat.y) * Fc);
    }
    if (dot(ext.sheen.rgb, vec3f(1.0)) > 0.0) {
        let sheenAlbedo = 0.2 + 0.3 * ext.sheen.a;
        baseScale *= 1.0 - max(max(ext.sheen.r, ext.sheen.g), ext.sheen.b) * sheenAlbedo;
        extra += ext.sheen.rgb * (indirectLight * sheenAlbedo);
    }
    return base * baseScale + extra;
#endif
#endif
#endif
}
fn applyLightingSurface(albedo : vec3f, N : vec3f, worldPos : vec3f, V : vec3f, metallic : f32,
                        roughness : f32, specular : f32, ao : f32, ext : SurfaceExt) -> vec3f {
    return applyLightingSurfaceBRDF(albedo * (1.0 - metallic), mix(vec3f(ext.misc.x), albedo, vec3f(metallic)),
                                    N, worldPos, V, roughness, specular, ao, ext);
}
fn applyLightingPBR(albedo : vec3f, N : vec3f, worldPos : vec3f, V : vec3f, metallic : f32,
                    roughness : f32, specular : f32, ao : f32) -> vec3f {
    return applyLightingSurface(albedo, N, worldPos, V, metallic, roughness, specular, ao, surfaceExtNone(N));
}
)"
// Split for MSVC's cap on one string literal, as above: the surface layers, then the lighting that reads them.
R"(struct LightTerm { lit : vec3f, gloss : vec3f, extra : vec3f };
// The layer of the sprite being lit, as its vertex wrote it (the layer plus 129; 0 when the surface has none to test), and whether a light's
// range of layers, which rides in shadowMap.y above the tile count, takes it in. See packLightLayerRange.
var<private> g_surfaceLayer : f32 = 0.0;
// A highlight the 2D lights add up while applyLighting2DSpecular asks for one: its exponent (0 = none asked) and the sum.
var<private> g_gloss2D : f32 = 0.0;
var<private> g_specular2D : vec3f = vec3f(0.0);
fn lightReachesLayer(rangeLane : f32) -> bool {
    if (rangeLane < 8.0 || g_surfaceLayer < 0.5) { return true; }
    let range = floor(rangeLane / 8.0);
    let lo = range % 256.0 - 128.0;
    let hi = 127.0 - floor(range / 256.0);
    let layer = g_surfaceLayer - 129.0;
    return layer >= lo && layer <= hi;
}
fn shadeLight(pd : vec4f, col : vec4f, sp : vec4f, sh : vec4f, sm : vec4f, fo : vec4f, N : vec3f, V : vec3f,
              worldPos : vec3f, a : f32, F0 : vec3f, NdotV : f32, specular : f32, roughness : f32,
              ext : SurfaceExt, shadow3D : bool) -> LightTerm {
    var lit = vec3f(0.0);
    var gloss = vec3f(0.0);
    var extra = vec3f(0.0);
    // A slot nothing lights from adds exactly nothing (see the GLSL twin).
    if (col.a == 0.0 || !lightReachesLayer(sm.y)) { return LightTerm(lit, gloss, extra); }
    {
        var L : vec3f;
        var atten : f32;
        var aim = pd.xy;
        var castShadow = true;
        var reached = 1.0;
        if (pd.z < 0.5) {
            let toL = lightVector(pd, sh, worldPos);
            let dist = lightDistance(toL);
            atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);
            L = towardLight(toL, N);
            reached = atten;
        } else if (pd.z < 1.5) {
            atten = 1.0;
            L = normalize(-vec3f(pd.xy, pd.w));
            var toLight = vec2f(0.0, 0.0);
            if (dot(pd.xy, pd.xy) > 1e-8) { toLight = normalize(-pd.xy); }
            castShadow = sh.y > 0.0 && dot(toLight, toLight) > 0.5;
            aim = worldPos.xy + toLight * sh.y;
            if (sp.x > 0.5) { atten = atten * cloudShadow3D(worldPos, i32(sp.x) - 1); }
            let spherical = ext.sphereHorizon;
            if (dot(spherical.xyz, spherical.xyz) > 0.0) {
                atten *= smoothstep(spherical.w - 0.005, spherical.w + 0.005, dot(spherical.xyz, L));
            } else {
                atten *= mix(1.0, horizonSun(ext.horizon, ext.horizonRest, L), ext.horizonStrength);
            }
        } else {
            let toL = lightVector(pd, sh, worldPos);
            let dist = lightDistance(toL);
            atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);
            L = towardLight(toL, N);
            atten *= spotCone(sp, sh, toL, dist);
            reached = atten;
        }
        // Facing away, with nothing that takes light from behind: nothing from this light, and no shadow to look up (see the GLSL twin).
#ifdef ES_LIGHT_RESPONSE
        if (reached <= 0.0) { return LightTerm(lit, gloss, extra); }
#else
        if (atten <= 0.0 || (dot(N, L) <= 0.0 && ext.misc.y <= 0.0 && ext.coat.x <= 0.0 && ext.scatter.a <= 0.0
            && dot(ext.sheen.rgb, vec3f(1.0)) <= 0.0)) { return LightTerm(lit, gloss, extra); }
#endif
#ifndef ES_LIGHT_DIRECT
        if (col.a > 0.0 && atten > 0.0) {
            atten *= shapeFactor2D(fo.w, worldPos.xy);
#ifdef ES_LIGHT_RESPONSE
            reached *= shapeFactor2D(fo.w, worldPos.xy);
#endif
        }
        if (castShadow && fo.z > 0.0 && col.a > 0.0 && atten > 0.0) {
            atten *= mix(1.0, shadowFactor2D(sm.w, worldPos.xy), fo.z);
        }
#endif
        // A light in the tile mask has no shadow map. See the GLSL twin for the strength check.
        if (shadow3D && (sm.y % 8.0) * fo.z > 0.0 && atten > 0.0) {
            atten *= mix(1.0,
                         shadowFactor3D(worldPos, N, L, vec2f(sh.x, sm.z), i32(sm.x), i32(sm.y % 8.0)),
                         fo.z);
        }
#ifdef ES_LIGHT_RESPONSE
        if (reached <= 0.0) { return LightTerm(lit, gloss, extra); }
        let incident = col.rgb * (col.a * reached);
        let seen = clamp(atten / reached, 0.0, 1.0);
        let facing = dot(N, L);
        lit += incident * lightResponse(L, facing, seen);
        gloss += incident * lightResponseGloss(max(dot(N, normalize(L + V)), 0.0), facing, seen);
#else
        var ndotl = max(dot(N, L), 0.0);
        // Hair (misc.y above zero; aniso.xyz is the strand): Kajiya-Kay diffuse, which lights a strand by how far light is from along it.
        if (ext.misc.y > 0.0) {
            let along = dot(ext.aniso.xyz, L);
            ndotl = mix(ndotl, sqrt(max(1.0 - along * along, 0.0)) * clamp(dot(N, L) * 0.5 + 0.65, 0.0, 1.0), ext.strand.x);
        }
        let radiance = col.rgb * (col.a * ndotl * atten);
        lit += radiance;
        if (specular > 0.0 && ext.misc.y > 0.0 && ext.strand.y <= 0.0) {
            // Two shifted, narrow lobes along the strand: a white one near the surface and a coloured one under it (scatter.rgb).
            let H = normalize(L + V);
            let primaryExp = clamp(2.0 / (a * a), 8.0, 900.0);
            let strandA = normalize(ext.aniso.xyz + N * ext.misc.z);
            let strandB = normalize(ext.aniso.xyz + N * ext.misc.w);
            let h1 = dot(strandA, H);
            let h2 = dot(strandB, H);
            let lobe1 = smoothstep(-1.0, 0.0, h1) * pow(sqrt(max(1.0 - h1 * h1, 0.0)), primaryExp);
            let lobe2 = smoothstep(-1.0, 0.0, h2) * pow(sqrt(max(1.0 - h2 * h2, 0.0)), primaryExp * 0.3);
            let lightOn = col.rgb * (col.a * atten * clamp(dot(N, L) + 0.35, 0.0, 1.0));
            gloss += lightOn * (lobe1 * 0.55 + lobe2 * ext.scatter.rgb * 1.6) * (ext.misc.y * specular);
        } else if (specular > 0.0) {
            let H = normalize(L + V);
            var brdf : f32;
            if (ext.misc.y > 0.0) {
                // Hair shaded as the Principled shader shades a card with an anisotropy (strand.y): GGX stretched along the strand, as Blender
                // stretches it (aspect sqrt(1 - 0.9 anisotropy)). The highlight runs across the strands as a band, the sheen a lock of hair has.
                let T = ext.aniso.xyz;
                let B = cross(N, T);
                let aspect = sqrt(max(1.0 - 0.9 * ext.strand.y, 0.01));
                let at = max(a / aspect, 0.002);
                let ab = max(a * aspect, 0.002);
                brdf = distributionGGXAniso(at, ab, dot(T, H), dot(B, H), max(dot(N, H), 0.0))
                     * visibilityGGXAniso(at, ab, dot(T, V), dot(B, V), dot(T, L), dot(B, L), NdotV, ndotl);
            } else if (ext.aniso.w != 0.0) {
                let T = ext.aniso.xyz;
                let B = cross(N, T);
                let at = max(a * (1.0 + ext.aniso.w), 0.002);
                let ab = max(a * (1.0 - ext.aniso.w), 0.002);
                brdf = distributionGGXAniso(at, ab, dot(T, H), dot(B, H), max(dot(N, H), 0.0))
                     * visibilityGGXAniso(at, ab, dot(T, V), dot(B, V), dot(T, L), dot(B, L), NdotV, ndotl);
            } else {
                brdf = distributionGGX(max(dot(N, H), 0.0), a) * visibilitySmithGGX(NdotV, ndotl, a);
            }
            var F = fresnelSchlick(max(dot(V, H), 0.0), F0);
            if (ext.film.x > 0.0) { F = filmFresnel(F, max(dot(V, H), 0.0), ext.film); }
            gloss += radiance * F
                   * (brdf * 3.14159265 * specular);
        }
        if (col.a > 0.0 && atten > 0.0
            && (ext.coat.x > 0.0 || ext.scatter.a > 0.0 || dot(ext.sheen.rgb, vec3f(1.0)) > 0.0)) {
            let irr = col.rgb * (col.a * atten);
            let Hx = normalize(L + V);
            let VdotH = max(dot(V, Hx), 0.0);
            if (ext.coat.x > 0.0) {
                let coatNdotL = max(dot(ext.coatN.xyz, L), 0.0);
                let coatA = max(ext.coat.y * ext.coat.y, 1e-3);
                let coatF0 = select(0.04, ext.coat.z, ext.coat.z > 0.0);
                let Fc = (coatF0 + (1.0 - coatF0) * pow(1.0 - VdotH, 5.0)) * ext.coat.x;
                extra += irr * coatNdotL
                       * (distributionGGX(max(dot(ext.coatN.xyz, Hx), 0.0), coatA) * (0.25 / max(VdotH * VdotH, 1e-4))
                          * Fc * 3.14159265);
            }
            if (dot(ext.sheen.rgb, vec3f(1.0)) > 0.0) {
                let sheenA = max(ext.sheen.a * ext.sheen.a, 1e-3);
                extra += irr * ndotl * ext.sheen.rgb
                       * (distributionCharlie(max(dot(N, Hx), 0.0), sheenA) * visibilityNeubelt(NdotV, ndotl) * 3.14159265);
            }
            if (ext.scatter.a > 0.0) {
                // The wrap is per channel once trans.w asks for it: red travels furthest, and every channel further where the
                // surface turns sharply (trans.z, a curvature 0..1), as a pre-integrated skin ramp would give.
                let wrapWidth = vec3f(ext.scatter.a) * mix(vec3f(1.0), vec3f(1.0, 0.45, 0.25) * (0.3 + 1.7 * ext.trans.z), ext.trans.w);
                let wrapped = clamp((vec3f(dot(N, L)) + wrapWidth) / (vec3f(1.0) + wrapWidth), vec3f(0.0), vec3f(1.0));
                extra += irr * ext.scatter.rgb * max(wrapped - vec3f(ndotl), vec3f(0.0));
                let Hb = normalize(L + N * 0.3);
                extra += irr * ext.scatter.rgb
                       * (pow(clamp(dot(V, -Hb), 0.0, 1.0), 4.0) * ext.trans.x * (1.0 - ext.trans.y));
            }
        }
#endif
    }
    return LightTerm(lit, gloss, extra);
}
)"
// Split for MSVC's cap on one string literal, as above.
R"(// A lit sprite's light, written out as only what it is (see the GLSL twin): the general model's sums term for term, with the two 2D masks
// read once for the pixel and nothing of the highlight carried along.
fn shadeLight2D(pd : vec4f, col : vec4f, sp : vec4f, sh : vec4f, sm : vec4f, fo : vec4f, N : vec3f, worldPos : vec3f,
                masked : bool, shadowMask : vec4f, shapeMask : vec4f, shadow3D : bool) -> vec3f {
    if (col.a == 0.0 || !lightReachesLayer(sm.y)) { return vec3f(0.0); }
    var L : vec3f;
    var atten = 1.0;
    var castShadow = true;
    if (pd.z < 0.5) {
        let toL = lightVector(pd, sh, worldPos);
        let dist = lightDistance(toL);
        atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);
        L = towardLight(toL, N);
    } else if (pd.z < 1.5) {
        L = normalize(-vec3f(pd.xy, pd.w));
        var toLight = vec2f(0.0, 0.0);
        if (dot(pd.xy, pd.xy) > 1e-8) { toLight = normalize(-pd.xy); }
        castShadow = sh.y > 0.0 && dot(toLight, toLight) > 0.5;
    } else {
        let toL = lightVector(pd, sh, worldPos);
        let dist = lightDistance(toL);
        atten = distanceFalloff(dist, max(pd.w, 0.0001), fo);
        L = towardLight(toL, N);
        atten *= spotCone(sp, sh, toL, dist);
    }
#ifndef ES_LIGHT_DIRECT
    if (masked && col.a > 0.0 && atten > 0.0) {
        if (fo.w >= 0.0) { atten *= min(mask2DChannel(shapeMask, fo.w), 1.0); }
        if (castShadow && fo.z > 0.0 && sm.w >= 0.0 && atten > 0.0) {
            var hidden = 0.0;
            if (sm.w < 3.5) { hidden = mask2DChannel(shadowMask, sm.w); }
            else { hidden = mask2DChannel(shapeMask, sm.w - 4.0); }
            atten *= mix(1.0, 1.0 - min(hidden, 1.0), fo.z);
        }
    }
#endif
    if (shadow3D && (sm.y % 8.0) * fo.z > 0.0 && atten > 0.0) {
        atten *= mix(1.0,
                     shadowFactor3D(worldPos, N, L, vec2f(sh.x, sm.z), i32(sm.x), i32(sm.y % 8.0)),
                     fo.z);
    }
    if (g_gloss2D > 0.0) {
        let NdotH = max(dot(N, normalize(L + vec3f(0.0, 0.0, 1.0))), 1e-4);
        g_specular2D += col.rgb * (col.a * atten * max(dot(N, L), 0.0) * pow(NdotH, g_gloss2D));
    }
    return col.rgb * (col.a * max(dot(N, L), 0.0) * atten);
}
// `reach`: bit i set when loop light i can reach this quad at all (see the GLSL twin); the rest are not worked out.
// The 2D scene's gathered light; see the GLSL twin. A load and not a sample: the unit carries no sampler binding.
#ifndef ES_SURFACE_3D
@group(1) @binding(32) var u_radiance2D : texture_2d<f32>;
fn radiance2D(worldPos : vec2f, N : vec3f) -> vec3f {
    if (lc.u_reflParams.w <= 0.0) { return vec3f(0.0); }
    let clip = frame.projection * vec4f(worldPos, 0.0, 1.0);
    if (clip.w <= 0.0) { return vec3f(0.0); }
    let uv = clip.xy / clip.w / (1.0 + 2.0 * lc.u_ambientGround.w) * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return vec3f(0.0); }
    let full = vec2i(textureDimensions(u_radiance2D, 0));
    let size = vec2i(full.x / 2, full.y);
    let side = vec2i(size.x, 0);
    let q = uv * vec2f(size) - 0.5;
    let lo = clamp(vec2i(floor(q)), vec2i(0), size - vec2i(1));
    let hi = min(lo + vec2i(1), size - vec2i(1));
    let f = clamp(q - vec2f(lo), vec2f(0.0), vec2f(1.0));
    let a = mix(textureLoad(u_radiance2D, lo, 0).rgb, textureLoad(u_radiance2D, vec2i(hi.x, lo.y), 0).rgb, f.x);
    let b = mix(textureLoad(u_radiance2D, vec2i(lo.x, hi.y), 0).rgb, textureLoad(u_radiance2D, hi, 0).rgb, f.x);
    let la = mix(textureLoad(u_radiance2D, lo + side, 0).rg, textureLoad(u_radiance2D, vec2i(hi.x, lo.y) + side, 0).rg, f.x);
    let lb = mix(textureLoad(u_radiance2D, vec2i(lo.x, hi.y) + side, 0).rg, textureLoad(u_radiance2D, hi + side, 0).rg, f.x);
    let facing = max(N.z + dot(N.xy, mix(la, lb, f.y)), 0.0);
    return mix(a, b, f.y) * (lc.u_reflParams.w * facing);
}
#else
fn radiance2D(worldPos : vec2f, N : vec3f) -> vec3f { return vec3f(0.0); }
#endif

fn applyLighting2DReach(albedo : vec3f, N : vec3f, worldPos : vec2f, ao : f32, reach : u32) -> vec3f {
#ifdef ES_SURFACE_ONLY
    return albedo;
#else
    let P = planePosition(worldPos);
    g_probePos = P;
    var lit = indirectIrradiance(N) * ao;
#ifndef ES_LIGHT_DIRECT
    lit += radiance2D(worldPos, N) * ao;
#endif
    var masked = false;
    var shadowMask = vec4f(0.0);
    var shapeMask = vec4f(0.0);
#ifndef ES_LIGHT_DIRECT
    if (lc.u_mask2DRect.z > 0.0) {
        let maskUv = mask2DUv(worldPos);
        if (!(maskUv.x < 0.0)) {
            masked = true;
            shadowMask = frameScreenTexel(maskUv, 0);
            shapeMask = frameScreenTexel(maskUv, 1);
        }
    }
#endif
    // Where this pixel is in the view says which lights can reach it, the loop's own sixteen too (see the GLSL twin).
    var reachBits = reach;
#ifndef ES_LIGHT_DIRECT
    let hasTiled = lc.tileInfo.x > 0.0;
    if (hasTiled || (u32(lc.tileInfo.w) & 1u) != 0u) {
        let here = lightCell(P);
        reachBits = reachBits & loopLightsInPlane(here);
        if (hasTiled) { tiledLightsNear(here, true, false); }
    }
#endif
    let lightCount = i32(lc.u_ambient.a);
    for (var i = 0; i < lightCount; i++) {
        if (((reachBits >> u32(i)) & 1u) == 0u) { continue; }
        lit += shadeLight2D(lc.u_lights[i].posDir, lc.u_lights[i].color, lc.u_lights[i].spot, lc.u_lights[i].shadow,
                            lc.u_lights[i].shadowMap, lc.u_lights[i].falloff, N, P, masked, shadowMask, shapeMask, true);
    }
#ifndef ES_LIGHT_DIRECT
    if (hasTiled) {
        for (var k = nextTiledLight(); k >= 0; k = nextTiledLight()) {
            let lamp = tiledLight(k);
            lit += shadeLight2D(lamp.posDir, lamp.color, lamp.spot, lamp.shadow, lamp.shadowMap, lamp.falloff,
                                N, P, masked, shadowMask, shapeMask, false);
        }
    }
#endif
    return albedo * lit;
#endif
}
fn applyLighting2DAO(albedo : vec3f, N : vec3f, worldPos : vec2f, ao : f32) -> vec3f {
    return applyLighting2DReach(albedo, N, worldPos, ao, 65535u);
}
fn applyLighting2D(albedo : vec3f, N : vec3f, worldPos : vec2f) -> vec3f {
    return applyLighting2DAO(albedo, N, worldPos, 1.0);
}
// The same, for a sprite that knows its layer: layerLane is the varying the vertex stage wrote (v_lightLayer). A negative lane carries,
// above the layer, which lights reach the quad (packSpriteLightLane); the sixteenth light has no bit and is always worked out.
fn applyLighting2DLayer(albedo : vec3f, N : vec3f, worldPos : vec2f, layerLane : f32) -> vec3f {
    let lane = abs(layerLane);
    let reachLane = floor(lane * 0.001953125);
    g_surfaceLayer = lane - reachLane * 512.0;
    var reach = 65535u;
    if (layerLane < 0.0) { reach = u32(reachLane) + 32768u; }
    return applyLighting2DReach(albedo, N, worldPos, 1.0, reach);
}
// See the GLSL twin.
fn applyLighting2DSpecular(albedo : vec3f, N : vec3f, worldPos : vec2f, layerLane : f32, specular : vec3f, gloss : f32) -> vec3f {
    g_gloss2D = max(gloss, 0.0);
    g_specular2D = vec3f(0.0);
    let lit = applyLighting2DLayer(albedo, N, worldPos, layerLane);
    g_gloss2D = 0.0;
    return lit + specular * g_specular2D;
}
)";

}  // namespace esengine::resource
