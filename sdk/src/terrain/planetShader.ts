// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  planetShader.ts
 * @brief The Planet built-in shader: ground on a sphere, from the pages of its quadtree nodes, painted by four layer colours.
 *
 * Every node is the one shared patch (terrain/patch.ts) as flat ground is, and its instance says which node it is: the tint holds the page's corner in the
 * atlas (x and y), the level and the face (z: level + 1 + 16 * face), and the node's place on its face (w: ix * 2048 + iz + 1, exact in a float for up to eleven levels
 * a side). The model is the node's box in the planet's space, which is only what culling reads. The vertex stage works the point out from that: the direction
 * on the cube face, pushed out to the radius plus the page's height; it hands the fragment stage the page and the face to find its normal and paint by.
 */
import { makeBuiltinShaderTemplate } from '../render/builtinShaders';
import { layerParams, LAYER_SURFACE_GLSL, LAYER_SURFACE_WGSL } from './layerSurfaceShader';
import { GROUND_NORMAL_DECODE_GLSL, GROUND_NORMAL_DECODE_WGSL } from './groundNormal';
import { PAGE_HEIGHT_GLSL, PAGE_HEIGHT_WGSL } from './pageHeightShader';
import { LOD_MORPH_GLSL, LOD_MORPH_WGSL } from './lodMorphShader';
import { PACK_NORMAL_GLSL, PACK_NORMAL_WGSL, SCENE_LOG_DEPTH_GLSL, SCENE_LOG_DEPTH_WGSL, SCENE_SURFACE_OUT_WGSL } from '../render/shaderLib';

// Functions more than one of this file's shaders is written with, once each in both languages.
const PN_A_GLSL = `vec3 pnA(int f) {
    if (f == 0) return vec3(0.0, 0.0, -1.0);
    if (f == 1) return vec3(0.0, 0.0, 1.0);
    if (f == 2 || f == 3 || f == 4) return vec3(1.0, 0.0, 0.0);
    return vec3(-1.0, 0.0, 0.0);
}`;
const PN_A_WGSL = `fn pnA(f : i32) -> vec3f {
    if (f == 0) { return vec3f(0.0, 0.0, -1.0); }
    if (f == 1) { return vec3f(0.0, 0.0, 1.0); }
    if (f == 2 || f == 3 || f == 4) { return vec3f(1.0, 0.0, 0.0); }
    return vec3f(-1.0, 0.0, 0.0);
}`;
const PN_B_GLSL = `vec3 pnB(int f) {
    if (f == 2) return vec3(0.0, 0.0, -1.0);
    if (f == 3) return vec3(0.0, 0.0, 1.0);
    return vec3(0.0, 1.0, 0.0);
}`;
const PN_B_WGSL = `fn pnB(f : i32) -> vec3f {
    if (f == 2) { return vec3f(0.0, 0.0, -1.0); }
    if (f == 3) { return vec3f(0.0, 0.0, 1.0); }
    return vec3f(0.0, 1.0, 0.0);
}`;

// The return trip for the frame that planetPages.ts encodes into its height atlas.
const PN_SURFACE_NORMAL_GLSL = `vec3 pnSurfaceNormal(int f, vec3 up, vec2 tangent) {
    vec3 a = pnA(f);
    vec3 eu = normalize(a - up * dot(a, up));
    vec3 ev = cross(up, eu);
    float radial = sqrt(max(1.0 - dot(tangent, tangent), 0.0));
    return normalize(tangent.x * eu + radial * up + tangent.y * ev);
}`;
const PN_SURFACE_NORMAL_WGSL = `fn pnSurfaceNormal(f : i32, up : vec3f, tangent : vec2f) -> vec3f {
    let a = pnA(f);
    let eu = normalize(a - up * dot(a, up));
    let ev = cross(up, eu);
    let radial = sqrt(max(1.0 - dot(tangent, tangent), 0.0));
    return normalize(tangent.x * eu + radial * up + tangent.y * ev);
}`;

const PLANET = `#pragma shader "Planet"
#pragma version 300 es
#pragma domain Lit
#pragma feature ES_LOG_SCENE_DEPTH
// The four layers' colours: grass, dirt, snow, rock.
#pragma param u_tint0 color default(0.28,0.46,0.2,1)
#pragma param u_tint1 color default(0.45,0.36,0.24,1)
#pragma param u_tint2 color default(0.93,0.95,0.98,1)
#pragma param u_tint3 color default(0.4,0.38,0.36,1)
// Whether the layers' pictures are multiplied by those colours (1) or drawn as they are (0).
#pragma param u_tintLayers float default(0) range(0,1)
// The ground's own wander in brightness, in metres a feature, and how strong it is.
#pragma param u_macroScale float default(90) range(1,100000) ui(slider)
#pragma param u_macroVariation float default(0.35) range(0,1) ui(slider)
// The layers' textures, when the planet has any (the Planet component packs them: layerArrays.ts), each read on the planes of the world's
// axes by how much the ground faces them: the same layer code as the Terrain Layers shader (layerSurfaceShader.ts). Without any, the
// layers are their colours.
${layerParams({ sharpness: 1.6, heightBlend: 0, blendNoise: 0, antiTile: 0 })}#pragma param u_roughness float default(0.92) range(0,1) ui(slider)
// The ground in pages (pages.ts; the Planet component writes these): heights and normals, and the paint, in two atlases; the planet's radius, its centre
// in the world, how many levels its tree has; level 0 drawn out to u_lodRange0, each level twice as far; u_terrainEye is the eye the nodes were chosen for,
// in the planet's space, so every pass (a shadow's too) slides the vertices by it and all draw one ground.
#pragma param u_planetPages float default(0) range(0,1) ui(slider)
#pragma param u_heightPages texture default(white) texel(data)
#pragma param u_paintPages texture default(white) texel(data)
#pragma param u_atlasTexels float default(2048) range(1,16384) ui(slider)
#pragma param u_pageTexels float default(64) range(1,1024) ui(slider)
#pragma param u_patchCells float default(32) range(1,512) ui(slider)
#pragma param u_planetRadius float default(4000) range(1,100000000) ui(slider)
#pragma param u_planetLevels float default(8) range(1,16) ui(slider)
#pragma param u_heightRange vec2 default(0,1)
#pragma param u_lodRange0 float default(100) range(0,1000000) ui(slider)
#pragma param u_terrainLodRadius float default(0)
#pragma param u_planetCenter vec4 default(0,0,0,0)
#pragma param u_terrainEye vec4 default(0,0,0,0)

#pragma feature ES_VERTEX_WORLD_POSITION

#pragma vertexoffset
// The three directions that make a cube face's frame: its normal, and where u and v grow (terrain/sphere.ts, FACES).
vec3 pnN(int f) {
    if (f == 0) return vec3(1.0, 0.0, 0.0);
    if (f == 1) return vec3(-1.0, 0.0, 0.0);
    if (f == 2) return vec3(0.0, 1.0, 0.0);
    if (f == 3) return vec3(0.0, -1.0, 0.0);
    if (f == 4) return vec3(0.0, 0.0, 1.0);
    return vec3(0.0, 0.0, -1.0);
}
${PN_A_GLSL}
${PN_B_GLSL}
// The direction from the planet's centre to the point (u, v) of a face: the cube point, its coordinates spread by tangent, normalised.
vec3 pnDirection(int f, float u, float v) {
    return normalize(pnN(f) + tan(u * 0.78539816) * pnA(f) + tan(v * 0.78539816) * pnB(f));
}
${GROUND_NORMAL_DECODE_GLSL}
${PN_SURFACE_NORMAL_GLSL}
// The node's page: its height decoded texel by texel and blended (a filtered pair of bytes is no number).
${PAGE_HEIGHT_GLSL}
${LOD_MORPH_GLSL}
float pnPageHeight(vec2 texel) {
    return u_heightRange.x + samplePageHeight(texel) * u_heightRange.y;
}
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    if (u_planetPages < 0.5) return;
    vec4 tint = esInstanceTint();
    mat4 model = esInstanceModel();
    vec3 boxSize = vec3(max(model[0][0], 1e-6), max(model[1][1], 1e-6), max(model[2][2], 1e-6));
    float face = floor((tint.z - 1.0) / 16.0);
    float level = tint.z - 1.0 - face * 16.0;
    float at = tint.w - 1.0;
    float ix = floor(at / 2048.0);
    float iz = at - ix * 2048.0;
    float span = 2.0 / exp2(u_planetLevels - 1.0 - level);
    float u0 = -1.0 + ix * span, v0 = -1.0 + iz * span;
    int f = int(face + 0.5);
    // The tint holds the page's corner plus half a texel (so it is never zero); its first sample is one texel in, past the border.
    vec2 page = tint.xy * u_atlasTexels + 0.5;
    vec2 g = uv * u_patchCells;
    // Toward the end of its level's range a vertex slides onto the grid of the level above, so where two levels meet they share an edge.
    vec2 originalTexel = page + uv * u_pageTexels + 0.5;
    float h0 = pnPageHeight(originalTexel);
    // Selection measures the reference shell rather than the vertex's actual height.
    vec3 p0 = pnDirection(f, u0 + uv.x * span, v0 + uv.y * span) * u_terrainLodRadius;
    float k = groundLodMorph(level, u_planetLevels, u_lodRange0, distance(u_terrainEye.xyz, p0));
    g -= fract(g * 0.5) * 2.0 * k;
    vec2 q = g / u_patchCells;
    vec2 texel = page + q * u_pageTexels + 0.5;
    float h = h0;
    if (any(notEqual(texel, originalTexel))) h = pnPageHeight(texel);
    vec3 dir = pnDirection(f, u0 + q.x * span, v0 + q.y * span);
    vec3 P = dir * (u_planetRadius + h);
    // Adjacent patches have different culling boxes. Keep their edge vertices in the same space.
#ifdef ES_VERTEX_WORLD_POSITION
    es_vertexWorldPosition = vec4(u_planetCenter.xyz + P, 1.0);
#else
    local = (u_planetCenter.xyz + P - model[3].xyz) / boxSize;
#endif
    vec2 nxz = decodeGroundNormalAxes(textureLod(u_heightPages, texel / u_atlasTexels, 0.0).ba);
    vec3 n = pnSurfaceNormal(f, dir, nxz);
    // The normal goes through the inverse transpose of the node's scale: put in what comes out as n.
    localNormal = n * boxSize;
    // The fragment reads the page where the vertex is, and the face: the colour carries them, divided by the tint it is multiplied by on the way.
    es_vertexColor = vec4(texel / u_atlasTexels, face, 1.0) / tint;
}
#pragma end

#pragma vertexoffset wgsl
fn pnN(f : i32) -> vec3f {
    if (f == 0) { return vec3f(1.0, 0.0, 0.0); }
    if (f == 1) { return vec3f(-1.0, 0.0, 0.0); }
    if (f == 2) { return vec3f(0.0, 1.0, 0.0); }
    if (f == 3) { return vec3f(0.0, -1.0, 0.0); }
    if (f == 4) { return vec3f(0.0, 0.0, 1.0); }
    return vec3f(0.0, 0.0, -1.0);
}
${PN_A_WGSL}
${PN_B_WGSL}
fn pnDirection(f : i32, u : f32, v : f32) -> vec3f {
    return normalize(pnN(f) + tan(u * 0.78539816) * pnA(f) + tan(v * 0.78539816) * pnB(f));
}
${GROUND_NORMAL_DECODE_WGSL}
${PN_SURFACE_NORMAL_WGSL}
${PAGE_HEIGHT_WGSL}
${LOD_MORPH_WGSL}
fn pnPageHeight(texel : vec2f) -> f32 {
    return mc.u_heightRange.x + samplePageHeight(texel) * mc.u_heightRange.y;
}
fn esMaterialVertex(local : ptr<function, vec3f>, localNormal : ptr<function, vec3f>, uv : vec2f) {
    if (mc.u_planetPages < 0.5) { return; }
    let tint = esInstanceTint();
    let model = esInstanceModel();
    let boxSize = vec3f(max(model[0][0], 1e-6), max(model[1][1], 1e-6), max(model[2][2], 1e-6));
    let face = floor((tint.z - 1.0) / 16.0);
    let level = tint.z - 1.0 - face * 16.0;
    let at = tint.w - 1.0;
    let ix = floor(at / 2048.0);
    let iz = at - ix * 2048.0;
    let span = 2.0 / exp2(mc.u_planetLevels - 1.0 - level);
    let u0 = -1.0 + ix * span;
    let v0 = -1.0 + iz * span;
    let f = i32(face + 0.5);
    let page = tint.xy * mc.u_atlasTexels + vec2f(0.5);
    var g = uv * mc.u_patchCells;
    let originalTexel = page + uv * mc.u_pageTexels + vec2f(0.5);
    let h0 = pnPageHeight(originalTexel);
    let p0 = pnDirection(f, u0 + uv.x * span, v0 + uv.y * span) * mc.u_terrainLodRadius;
    let k = groundLodMorph(level, mc.u_planetLevels, mc.u_lodRange0, distance(mc.u_terrainEye.xyz, p0));
    g = g - fract(g * 0.5) * 2.0 * k;
    let q = g / mc.u_patchCells;
    let texel = page + q * mc.u_pageTexels + vec2f(0.5);
    var h = h0;
    if (any(texel != originalTexel)) { h = pnPageHeight(texel); }
    let dir = pnDirection(f, u0 + q.x * span, v0 + q.y * span);
    let P = dir * (mc.u_planetRadius + h);
#ifdef ES_VERTEX_WORLD_POSITION
    es_vertexWorldPosition = vec4f(mc.u_planetCenter.xyz + P, 1.0);
#else
    *local = (mc.u_planetCenter.xyz + P - model[3].xyz) / boxSize;
#endif
    let nxz = decodeGroundNormalAxes(textureSampleLevel(u_heightPages, u_heightPages_s, texel / mc.u_atlasTexels, 0.0).ba);
    let n = pnSurfaceNormal(f, dir, nxz);
    *localNormal = n * boxSize;
    es_vertexColor = vec4f(texel / mc.u_atlasTexels, face, 1.0) / tint;
}
#pragma end

#pragma fragment
precision highp float;
precision highp sampler2DArray;

in vec4 v_color;
in vec2 v_texCoord;
in highp vec2 v_worldPos;
#ifdef MESH_NORMALS
in highp vec3 v_worldNormal;
in highp vec3 v_worldXYZ;
#endif

#ifdef ES_GBUFFER
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragSurface;
// The surface's diffuse colour, for light an effect adds after this pass (bounce light): alpha 1 is "written".
layout(location = 2) out vec4 fragAlbedo;

${PACK_NORMAL_GLSL}
#else
out vec4 fragColor;
#endif

${PN_A_GLSL}
${PN_SURFACE_NORMAL_GLSL}
${LAYER_SURFACE_GLSL}
// Value noise in three dimensions: a planet has no plane to lay a flat noise on.
float pnHash(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
}
float pnNoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(mix(pnHash(i), pnHash(i + vec3(1, 0, 0)), f.x), mix(pnHash(i + vec3(0, 1, 0)), pnHash(i + vec3(1, 1, 0)), f.x), f.y);
    float b = mix(mix(pnHash(i + vec3(0, 0, 1)), pnHash(i + vec3(1, 0, 1)), f.x), mix(pnHash(i + vec3(0, 1, 1)), pnHash(i + vec3(1, 1, 1)), f.x), f.y);
    return mix(a, b, f.z);
}

vec3 pnPaintTint(vec4 paint) {
    vec4 w = max(paint, vec4(0.0));
    w /= max(dot(w, vec4(1.0)), 1e-4);
    w = pow(w, vec4(u_sharpness));
    w /= max(dot(w, vec4(1.0)), 1e-4);
    return u_tint0.rgb * w.x + u_tint1.rgb * w.y + u_tint2.rgb * w.z + u_tint3.rgb * w.w;
}

void main() {
${SCENE_LOG_DEPTH_GLSL}
#ifdef MESH_NORMALS
    highp vec3 P = v_worldXYZ;
#else
    highp vec3 P = vec3(v_worldPos.x, 0.0, v_worldPos.y);
#endif
    vec3 up = normalize(P - u_planetCenter.xyz);
    int f = int(v_color.z + 0.5);
    vec4 paint = texture(u_paintPages, v_color.xy);
    vec2 nxz = decodeGroundNormalAxes(texture(u_heightPages, v_color.xy).ba);
    vec3 N = pnSurfaceNormal(f, up, nxz);

    vec3 albedo;
    vec3 rel = P - u_planetCenter.xyz;
    float open = 1.0;
    float roughness = u_roughness;
    if (u_layerCount > 0.5) {
        // Each layer on the three planes of the world's axes, those the ground faces by how much it does.
        vec3 axis = pow(abs(N), vec3(6.0));
        axis *= step(0.04 * dot(axis, vec3(1.0)), axis);
        axis /= max(dot(axis, vec3(1.0)), 1e-4);
        TnSurface layers = tnLayers(paint, vec4(0.0), rel, dFdx(rel), dFdy(rel), N, axis, length(rel - u_terrainEye.xyz), vec3(0.0));
        albedo = layers.albedo;
        if (u_tintLayers != 0.0) albedo = mix(albedo, albedo * pnPaintTint(paint), u_tintLayers);
        N = normalize(N + layers.slope);
        open = layers.mask.r;
        roughness = layers.mask.g;
    } else albedo = pnPaintTint(paint);
    vec3 q = rel / u_macroScale;
    float broad = pnNoise(q) * 0.6 + pnNoise(q * 4.1 + 7.0) * 0.4;
    albedo *= mix(1.0, 0.7 + 0.6 * broad, u_macroVariation);

    SurfaceExt ext = surfaceExtNone(N);
    vec3 viewDir = viewDirection(P);
    vec3 lit = applyLightingSurface(albedo, N, P, viewDir, 0.0, roughness, 0.5, open, ext);
    fragColor = vec4(lit, 1.0);
#ifdef ES_GBUFFER
    fragSurface = vec4(packNormal(N), roughness, 0.75);
    fragAlbedo = vec4(albedo, 1.0);
#endif
}
#pragma end

#pragma fragment wgsl
${PN_A_WGSL}
${PN_SURFACE_NORMAL_WGSL}
${LAYER_SURFACE_WGSL}
fn pnHash(p0 : vec3f) -> f32 {
    var p = fract(p0 * vec3f(0.1031, 0.1030, 0.0973));
    p = p + dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
}
fn pnNoise(p : vec3f) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    let a = mix(mix(pnHash(i), pnHash(i + vec3f(1.0, 0.0, 0.0)), f.x), mix(pnHash(i + vec3f(0.0, 1.0, 0.0)), pnHash(i + vec3f(1.0, 1.0, 0.0)), f.x), f.y);
    let b = mix(mix(pnHash(i + vec3f(0.0, 0.0, 1.0)), pnHash(i + vec3f(1.0, 0.0, 1.0)), f.x), mix(pnHash(i + vec3f(0.0, 1.0, 1.0)), pnHash(i + vec3f(1.0, 1.0, 1.0)), f.x), f.y);
    return mix(a, b, f.z);
}

fn pnPaintTint(paint : vec4f) -> vec3f {
    var w = max(paint, vec4f(0.0));
    w = w / max(dot(w, vec4f(1.0)), 1e-4);
    w = pow(w, vec4f(mc.u_sharpness));
    w = w / max(dot(w, vec4f(1.0)), 1e-4);
    return mc.u_tint0.rgb * w.x + mc.u_tint1.rgb * w.y + mc.u_tint2.rgb * w.z + mc.u_tint3.rgb * w.w;
}

${SCENE_SURFACE_OUT_WGSL}
#ifdef ES_GBUFFER
${PACK_NORMAL_WGSL}
#endif

#if defined(ES_GBUFFER) || defined(ES_LOG_SCENE_DEPTH)
@fragment fn fs_main(v : VSOut) -> FragOut {
#else
@fragment fn fs_main(v : VSOut) -> @location(0) vec4f {
#endif
    g_probeSlot = v.v_probeSlot;
#ifdef MESH_LIGHTMAP
    g_lightmap = v.v_lightmap;
#endif
#ifdef MESH_NORMALS
    let P = v.v_worldXYZ;
#else
    let P = vec3f(v.v_worldPos.x, 0.0, v.v_worldPos.y);
#endif
    let up = normalize(P - mc.u_planetCenter.xyz);
    let f = i32(v.v_color.z + 0.5);
    let paint = textureSample(u_paintPages, u_paintPages_s, v.v_color.xy);
    let nxz = decodeGroundNormalAxes(textureSample(u_heightPages, u_heightPages_s, v.v_color.xy).ba);
    let N0 = pnSurfaceNormal(f, up, nxz);

    var albedo : vec3f;
    let rel = P - mc.u_planetCenter.xyz;
    var N = N0;
    var open = 1.0;
    var roughness = mc.u_roughness;
    let dpx = dpdx(rel);
    let dpy = dpdy(rel);
    if (mc.u_layerCount > 0.5) {
        var axis = pow(abs(N0), vec3f(6.0));
        axis = axis * step(vec3f(0.04 * dot(axis, vec3f(1.0))), axis);
        axis = axis / max(dot(axis, vec3f(1.0)), 1e-4);
        let layers = tnLayers(paint, vec4f(0.0), rel, dpx, dpy, N0, axis, length(rel - mc.u_terrainEye.xyz), vec3f(0.0));
        albedo = layers.albedo;
        if (mc.u_tintLayers != 0.0) { albedo = mix(albedo, albedo * pnPaintTint(paint), mc.u_tintLayers); }
        N = normalize(N0 + layers.slope);
        open = layers.mask.r;
        roughness = layers.mask.g;
    } else { albedo = pnPaintTint(paint); }
    let q = rel / mc.u_macroScale;
    let broad = pnNoise(q) * 0.6 + pnNoise(q * 4.1 + vec3f(7.0)) * 0.4;
    albedo = albedo * mix(1.0, 0.7 + 0.6 * broad, mc.u_macroVariation);

    let ext = surfaceExtNone(N);
    let viewDir = viewDirection(P);
    let lit = applyLightingSurface(albedo, N, P, viewDir, 0.0, roughness, 0.5, open, ext);
#if defined(ES_GBUFFER) || defined(ES_LOG_SCENE_DEPTH)
    var frag : FragOut;
    frag.color = vec4f(lit, 1.0);
#ifdef ES_GBUFFER
    frag.surface = vec4f(packNormal(N), roughness, 0.75);
    frag.albedo = vec4f(albedo, 1.0);
#endif
${SCENE_LOG_DEPTH_WGSL}
    return frag;
#else
    return vec4f(lit, 1.0);
#endif
}
#pragma end
`;

export const PLANET_SHADER_TEMPLATE = makeBuiltinShaderTemplate('planet', 'Planet',
    'Ground on a sphere, from the pages of a Planet component\'s quadtree nodes, painted by four layer colours.', PLANET);
