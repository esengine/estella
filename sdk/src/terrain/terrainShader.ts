// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  terrainShader.ts
 * @brief The Terrain built-in shader: four texture layers weighted by the Terrain component.
 *
 * The shader source lives with the module that installs it, not in the core's list of built-in shaders: a package that does not install the module carries none of it.
 */
import { makeBuiltinShaderTemplate } from '../render/builtinShaders';
import {
    layerParams, layerBlendParams, layerMacroNoise, layerMacroParams, layerNoisePhase, layerRepeatParams, layerRepeatPhaseGlsl,
    layerSurfaceGlsl, legacyLayerBlendSpan, legacyLayerNoiseParams, LAYER_RELIEF_FADE_END, LAYER_RELIEF_MIN_PIXELS,
    TN_PERIODIC_GROUND_NOISE_GLSL, TN_PERIODIC_GROUND_NOISE_WGSL, TN_HASH2_GLSL, TN_HASH2_WGSL,
    TN_PROJECTION_WEIGHTS_GLSL, TN_PROJECTION_WEIGHTS_WGSL, tnHexWeightsGLSL, tnHexWeightsWGSL,
    TN_HEX_BLEND_GLSL, TN_HEX_BLEND_WGSL, TN_NEAR_FAR_GLSL, TN_NEAR_FAR_WGSL, groundHexBlock, groundHexPhase, groundHexParams,
    TN_GROUND_HEX_CELLS_GLSL, TN_GROUND_HEX_CELLS_WGSL, TN_GROUND_HEX_GLSL, TN_GROUND_HEX_WGSL,
    DEFAULT_STRATA_SPAN, LEGACY_TERRAIN_TILES, STRATA_DETAIL_SCALE,
    LAYER_WIDE_BLEND_START, LAYER_WIDE_BLEND_END, LAYER_HEX_BLEND_END, SURFACE_VIEW_DISTANCE_FRACTION,
} from './layerSurfaceShader';
import { GROUND_NORMAL_DECODE_GLSL, GROUND_NORMAL_DECODE_WGSL, GROUND_NORMAL_ENCODE_GLSL } from './groundNormal';
import { PAGE_HEIGHT_GLSL, PAGE_HEIGHT_WGSL } from './pageHeightShader';
import { GROUND_EDGE_BAND_GLSL, GROUND_EDGE_BAND_WGSL } from './groundEdgeBand';
import { PAGE_JOIN_LEVEL_MASK, PAGE_JOIN_SHADE_ONLY, OVERVIEW_CONTINUE_START, OVERVIEW_CONTINUE_END, OVERVIEW_JOIN,
    TERRAIN_JOIN_CLIP_HIGH, TERRAIN_JOIN_CLIP_LOW, TERRAIN_JOIN_RECORDS } from './pageJoins';
import { SURFACE_FADE_ENCODING, SURFACE_FADE_STEPS, SURFACE_PERSPECTIVE_SLOT } from './surfaceCache';
import { LOD_MORPH_GLSL, LOD_MORPH_WGSL } from './lodMorphShader';
import { TERRAIN_CORNER_ENCODING, TERRAIN_EDGE_ENCODING, TERRAIN_LEVEL_ENCODING } from './quadtree';
import {
    PACK_NORMAL_GLSL, PACK_NORMAL_WGSL, PIXEL_FOOTPRINT_GLSL, PIXEL_FOOTPRINT_WGSL,
    NORMAL_SPECULAR_AA_GLSL, NORMAL_SPECULAR_AA_WGSL, VIEW_SPECULAR_AA_GLSL, VIEW_SPECULAR_AA_WGSL,
    SCENE_LOG_DEPTH_GLSL, SCENE_LOG_DEPTH_WGSL, SCENE_SURFACE_OUT_WGSL,
} from '../render/shaderLib';
import { AREA_MAP_GLSL, AREA_MAP_WGSL } from '../render/areaMapShader';
import { BRUSH_PARAMS, BRUSH_GLSL, BRUSH_WGSL } from './brushPreview';

// Component maps cover the terrain's bounds, while material maps keep their authored rectangle.
const TERRAIN_COMPONENT_MAP_PARAMS = `// Which maps the component lays over the terrain bounds (x colour, y occlusion).
#pragma param u_componentAreaMaps vec2 default(0,0)
// How much the ground's horizon hides the sun (the Terrain's horizonShadow). The occlusion map's green, blue and alpha are how high
// the ground stands toward east, south-east and south, as the sine of the angle; the horizon map holds south-west, west, north-west
// and north, and north-east is what the occlusion's red leaves over.
#pragma param u_horizonShadow float default(0) range(0,1)
#pragma param u_horizonMap texture default(black) texel(data)
`;
const TERRAIN_AREA_MAP_PARAMS = `// A picture laid over the whole ground and mixed into the ground colour by its alpha.
#pragma param u_colorMap texture default(white)
#pragma param u_colorMapStrength float default(0) range(0,1) ui(slider)
// The corner and size in terrain-local x and z. The first image row lies along the area's least z.
#pragma param u_colorMapArea vec4 default(0,0,1,1)
#pragma param u_colorMapPatchCorner vec2 default(0,0) ui(hidden)
#pragma param u_colorMapRenderCorner vec3 default(0,0,0) ui(hidden)
#pragma param u_componentMapRenderArea vec4 default(0,0,0,0) ui(hidden)
${TERRAIN_COMPONENT_MAP_PARAMS}// The red channel controls ambient occlusion. Direct sunlight uses the horizon data.
#pragma param u_occlusionMap texture default(white) texel(data)
#pragma param u_occlusionStrength float default(0) range(0,1) ui(slider)
// Beds of rock seen on the faces: how high one bed is (0 none), what the darker beds multiply the ground by, how far the beds
// rise per unit along x and z, and the slope in degrees from which ground counts as a face. Drawn from the height in the world,
// so a sheer face shows them as sharp as level ground, which no picture laid from above can.
#pragma param u_bedHeight float default(0) range(0,100000) unit(length)
#pragma param u_bedColor color default(0.55,0.5,0.45,1)
#pragma param u_bedTilt vec2 default(0,0)
#pragma param u_bedSlope float default(40) range(0,90) ui(slider)
// Ground brighter than this (linear, after its layers) keeps its own colour: snow on a steep face is not rock.
#pragma param u_bedBrightest float default(0.45) range(0,1) ui(slider)
`;
// How much the darker bed shows at a place, 0 to 1. Beds come by turns, each its own shade, their boundaries waving gently; where
// a bed is thinner than the pixels that see it (`span`, beds a pixel) they are all one mean shade and do not shimmer.
const BED_SHADE = {
    glsl: `float tnBedShade(float at, float span) {
    float bed = floor(at), edge = clamp(span, 0.12, 1.0), t = smoothstep(1.0 - edge, 1.0, at - bed);
    float a = mod(bed, 2.0) * 0.65 + fract(sin(bed * 91.7) * 43758.5453) * 0.35;
    float b = mod(bed + 1.0, 2.0) * 0.65 + fract(sin((bed + 1.0) * 91.7) * 43758.5453) * 0.35;
    return mix(mix(a, b, t), 0.5, smoothstep(0.35, 1.0, span));
}
vec3 tnBeds(vec3 colour, vec3 world, vec3 N) {
    float height = max(u_bedHeight, 1e-4);
    vec2 q = world.xz / height;
    float at = (world.y - dot(u_bedTilt, world.xz)) / height + 0.15 * sin(q.x / 9.0) + 0.12 * sin(q.y / 7.0 + 1.7)
        + 0.045 * sin(q.x * 1.9 + 2.3 * sin(q.y * 1.3)) + 0.025 * sin(q.y * 4.3 + 1.9 * sin(q.x * 3.7));
    float span = fwidth(at);
    if (u_bedHeight <= 0.0) return colour;
    float face = 1.0 - smoothstep(cos(radians(min(u_bedSlope + 8.0, 90.0))), cos(radians(max(u_bedSlope - 8.0, 0.0))), N.y);
    face *= 1.0 - smoothstep(u_bedBrightest - 0.1, u_bedBrightest + 0.1, dot(colour, vec3(0.2126, 0.7152, 0.0722)));
    return colour * mix(vec3(1.0), u_bedColor.rgb, tnBedShade(at, span) * face);
}`,
    wgsl: `fn tnBedShade(at : f32, span : f32) -> f32 {
    let bed = floor(at);
    let edge = clamp(span, 0.12, 1.0);
    let t = smoothstep(1.0 - edge, 1.0, at - bed);
    let a = (bed - 2.0 * floor(bed / 2.0)) * 0.65 + fract(sin(bed * 91.7) * 43758.5453) * 0.35;
    let b = ((bed + 1.0) - 2.0 * floor((bed + 1.0) / 2.0)) * 0.65 + fract(sin((bed + 1.0) * 91.7) * 43758.5453) * 0.35;
    return mix(mix(a, b, t), 0.5, smoothstep(0.35, 1.0, span));
}
fn tnBeds(colour : vec3f, world : vec3f, N : vec3f) -> vec3f {
    let height = max(mc.u_bedHeight, 1e-4);
    let q = world.xz / height;
    let at = (world.y - dot(mc.u_bedTilt, world.xz)) / height + 0.15 * sin(q.x / 9.0) + 0.12 * sin(q.y / 7.0 + 1.7)
        + 0.045 * sin(q.x * 1.9 + 2.3 * sin(q.y * 1.3)) + 0.025 * sin(q.y * 4.3 + 1.9 * sin(q.x * 3.7));
    let span = fwidth(at);
    if (mc.u_bedHeight <= 0.0) { return colour; }
    var face = 1.0 - smoothstep(cos(radians(min(mc.u_bedSlope + 8.0, 90.0))), cos(radians(max(mc.u_bedSlope - 8.0, 0.0))), N.y);
    face = face * (1.0 - smoothstep(mc.u_bedBrightest - 0.1, mc.u_bedBrightest + 0.1, dot(colour, vec3f(0.2126, 0.7152, 0.0722))));
    return colour * mix(vec3f(1.0), mc.u_bedColor.rgb, vec3f(tnBedShade(at, span) * face));
}`,
};
const TERRAIN_AREA_MAP_GLSL = `${AREA_MAP_GLSL}
${BED_SHADE.glsl}
AreaMapProjection tnAreaMap(vec2 localXZ, vec3 dpx, vec3 dpy, float componentMap) {
    bool paged = u_terrainPages > 0.5;
    vec4 bounds = u_colorMapArea;
    if (componentMap > 0.5) {
        vec4 terrain = paged ? u_terrainPatchBounds : u_terrainBounds;
        bounds = vec4(terrain.xy, terrain.zw - terrain.xy);
    } else if (paged) {
        bounds = vec4(u_colorMapPatchCorner, bounds.zw);
    }
    if (!paged && u_colorMapRenderCorner.z > 0.5) {
        vec4 area = componentMap > 0.5 ? u_componentMapRenderArea : vec4(u_colorMapRenderCorner.xy, bounds.zw);
        return projectAreaMap(localXZ, dpx.xz, dpy.xz, area);
    }
    if (!paged) localXZ = (localXZ + u_renderOrigin.xz) - u_terrainOrigin.xz;
    return projectAreaMap(localXZ, dpx.xz, dpy.xz, bounds);
}
vec4 tnApplyAreaMaps(vec3 colour, vec2 localXZ, vec3 dpx, vec3 dpy) {
    bool hasColour = u_colorMapStrength > 0.0, hasOcclusion = u_occlusionStrength > 0.0;
    if (!hasColour && !hasOcclusion) return vec4(colour, 1.0);
    vec2 componentMaps = u_componentAreaMaps;
    AreaMapProjection area = tnAreaMap(localXZ, dpx, dpy, hasColour ? componentMaps.x : componentMaps.y);
    if (hasColour && area.inside) {
        vec4 wash = textureGrad(u_colorMap, area.uv, area.dx, area.dy);
        colour = mix(colour, wash.rgb, wash.a * u_colorMapStrength);
    }
    float open = 1.0;
    if (hasOcclusion) {
        if (hasColour && componentMaps.x != componentMaps.y) area = tnAreaMap(localXZ, dpx, dpy, componentMaps.y);
        if (area.inside) open = mix(1.0, textureGrad(u_occlusionMap, area.uv, area.dx, area.dy).r, u_occlusionStrength);
    }
    return vec4(colour, open);
}
// The horizon at a place, for the light to hide a sun lower than it: east, south-east, south, south-west, then (rest) west,
// north-west, north, north-east. None where the map says none.
struct TnHorizon { vec4 first; vec4 rest; };
TnHorizon tnHorizon(vec2 localXZ, vec3 dpx, vec3 dpy) {
    if (u_horizonShadow <= 0.0) return TnHorizon(vec4(0.0), vec4(0.0));
    AreaMapProjection area = tnAreaMap(localXZ, dpx, dpy, u_componentAreaMaps.y);
    if (!area.inside) return TnHorizon(vec4(0.0), vec4(0.0));
    vec4 a = textureGrad(u_occlusionMap, area.uv, area.dx, area.dy), b = textureGrad(u_horizonMap, area.uv, area.dx, area.dy);
    float last = clamp(8.0 * (1.0 - a.r) - a.g - a.b - a.a - b.r - b.g - b.b - b.a, 0.0, 1.0);
    return TnHorizon(vec4(a.g, a.b, a.a, b.r), vec4(b.g, b.b, b.a, last));
}
`;
const TERRAIN_AREA_MAP_WGSL = `${AREA_MAP_WGSL}
${BED_SHADE.wgsl}
fn tnAreaMap(localXZ : vec2f, dpx : vec3f, dpy : vec3f, componentMap : f32) -> AreaMapProjection {
    let paged = mc.u_terrainPages > 0.5;
    var bounds = mc.u_colorMapArea;
    if (componentMap > 0.5) {
        let terrain = select(mc.u_terrainBounds, mc.u_terrainPatchBounds, paged);
        bounds = vec4f(terrain.xy, terrain.zw - terrain.xy);
    } else if (paged) {
        bounds = vec4f(mc.u_colorMapPatchCorner, bounds.zw);
    }
    if (!paged && mc.u_colorMapRenderCorner.z > 0.5) {
        let area = select(vec4f(mc.u_colorMapRenderCorner.xy, bounds.zw), mc.u_componentMapRenderArea, componentMap > 0.5);
        return projectAreaMap(localXZ, dpx.xz, dpy.xz, area);
    }
    let position = select((localXZ + frame.renderOrigin.xz) - mc.u_terrainOrigin.xz, localXZ, paged);
    return projectAreaMap(position, dpx.xz, dpy.xz, bounds);
}
fn tnApplyAreaMaps(colour : vec3f, localXZ : vec2f, dpx : vec3f, dpy : vec3f) -> vec4f {
    let hasColour = mc.u_colorMapStrength > 0.0;
    let hasOcclusion = mc.u_occlusionStrength > 0.0;
    if (!hasColour && !hasOcclusion) { return vec4f(colour, 1.0); }
    let componentMaps = mc.u_componentAreaMaps;
    var area = tnAreaMap(localXZ, dpx, dpy, select(componentMaps.y, componentMaps.x, hasColour));
    var result = colour;
    if (hasColour && area.inside) {
        let wash = textureSampleGrad(u_colorMap, u_colorMap_s, area.uv, area.dx, area.dy);
        result = mix(colour, wash.rgb, vec3f(wash.a * mc.u_colorMapStrength));
    }
    var open = 1.0;
    if (hasOcclusion) {
        if (hasColour && componentMaps.x != componentMaps.y) { area = tnAreaMap(localXZ, dpx, dpy, componentMaps.y); }
        if (area.inside) { open = mix(1.0, textureSampleGrad(u_occlusionMap, u_occlusionMap_s, area.uv, area.dx, area.dy).r, mc.u_occlusionStrength); }
    }
    return vec4f(result, open);
}
struct TnHorizon { first : vec4f, rest : vec4f };
fn tnHorizon(localXZ : vec2f, dpx : vec3f, dpy : vec3f) -> TnHorizon {
    if (mc.u_horizonShadow <= 0.0) { return TnHorizon(vec4f(0.0), vec4f(0.0)); }
    let area = tnAreaMap(localXZ, dpx, dpy, mc.u_componentAreaMaps.y);
    if (!area.inside) { return TnHorizon(vec4f(0.0), vec4f(0.0)); }
    let a = textureSampleGrad(u_occlusionMap, u_occlusionMap_s, area.uv, area.dx, area.dy);
    let b = textureSampleGrad(u_horizonMap, u_horizonMap_s, area.uv, area.dx, area.dy);
    let last = clamp(8.0 * (1.0 - a.r) - a.g - a.b - a.a - b.r - b.g - b.b - b.a, 0.0, 1.0);
    return TnHorizon(vec4f(a.g, a.b, a.a, b.r), vec4f(b.g, b.b, b.a, last));
}
`;

const TERRAIN_JOIN_GLSL = `
// The page's samples outside the terrain already hold the edge's value.
// In an interval cut by the edge, filter over the shorter world-space span.
vec2 tnPageSampleOffset(vec2 at, vec2 low, vec2 high, float samples) {
    vec2 grid = at * samples;
    vec2 start = floor(grid);
    vec2 cellLow = max(start, low * samples);
    vec2 cellHigh = min(start + 1.0, high * samples);
    return start + (grid - cellLow) / max(cellHigh - cellLow, vec2(1e-6));
}

ivec4 tnJoinRecord(vec2 page, int record) {
    float side = u_pageTexels + 3.0;
    int perRow = int(floor(u_atlasTexels / side)), width = int(u_atlasTexels);
    ivec2 own = ivec2(floor(page / side));
    int index = (own.y * perRow + own.x) * ${TERRAIN_JOIN_RECORDS} + record;
    ivec2 pos = ivec2(index % width, int(u_terrainPageJoins) + index / width);
    return ivec4(round(texelFetch(u_heightPages, pos, 0) * 255.0));
}
vec2 tnJoinOffset(ivec4 info) {
    return vec2(info.w & 15, info.w >> 4) - 4.0;
}
vec2 tnJoinPage(ivec4 info) {
    float side = u_pageTexels + 3.0;
    int perRow = int(floor(u_atlasTexels / side));
    int slot = info.x | (info.y << 8);
    return vec2(slot % perRow, slot / perRow) * side + 1.0;
}
${GROUND_EDGE_BAND_GLSL}
vec2 tnJoinEdge(vec2 at, int side) {
    if (side < 2) at.x = float(side);
    else at.y = float(side - 2);
    return at;
}
vec2 tnOverviewBand(vec2 page, vec2 grid, out ivec4 info) {
    float cells = u_patchCells;
    vec2 inset = min(grid, vec2(cells) - grid);
    if (min(inset.x, inset.y) >= 4.0) return vec2(0.0);
    vec2 band = groundEdgeBand(grid, cells);
    int edge = int(band.x);
    info = tnJoinRecord(page, edge);
    if ((info.z & ${OVERVIEW_JOIN}) == 0) {
        edge = edge < 2 ? 2 + int(grid.y > cells * 0.5) : int(grid.x > cells * 0.5);
        if ((edge < 2 ? inset.x : inset.y) >= 4.0) return vec2(0.0);
        info = tnJoinRecord(page, edge);
        band = vec2(float(edge), 0.0);
    }
    if ((info.z & ${OVERVIEW_JOIN}) == 0) return vec2(0.0);
    float along = edge < 2 ? grid.y : grid.x;
    int flag = along > cells * 0.5 ? ${OVERVIEW_CONTINUE_END} : ${OVERVIEW_CONTINUE_START};
    if ((info.z & flag) != 0) band.y = 1.0 - smoothstep(0.0, 4.0, edge < 2 ? inset.x : inset.y);
    return band;
}
`;

const TERRAIN_JOIN_WGSL = `
fn tnPageSampleOffset(at : vec2f, low : vec2f, high : vec2f, samples : f32) -> vec2f {
    let grid = at * samples;
    let start = floor(grid);
    let cellLow = max(start, low * samples);
    let cellHigh = min(start + vec2f(1.0), high * samples);
    return start + (grid - cellLow) / max(cellHigh - cellLow, vec2f(1e-6));
}

fn tnJoinRecord(page : vec2f, record : i32) -> vec4i {
    let side = mc.u_pageTexels + 3.0;
    let perRow = i32(floor(mc.u_atlasTexels / side));
    let width = i32(mc.u_atlasTexels);
    let own = vec2i(floor(page / side));
    let index = (own.y * perRow + own.x) * ${TERRAIN_JOIN_RECORDS} + record;
    let pos = vec2i(index % width, i32(mc.u_terrainPageJoins) + index / width);
    return vec4i(round(textureLoad(u_heightPages, pos, 0) * 255.0));
}
fn tnJoinOffset(info : vec4i) -> vec2f {
    return vec2f(f32(info.w & 15), f32(info.w >> 4)) - vec2f(4.0);
}
fn tnJoinPage(info : vec4i) -> vec2f {
    let side = mc.u_pageTexels + 3.0;
    let perRow = i32(floor(mc.u_atlasTexels / side));
    let slot = info.x | (info.y << 8);
    return vec2f(f32(slot % perRow), f32(slot / perRow)) * side + vec2f(1.0);
}
${GROUND_EDGE_BAND_WGSL}
fn tnJoinEdge(at : vec2f, side : i32) -> vec2f {
    if (side < 2) { return vec2f(f32(side), at.y); }
    return vec2f(at.x, f32(side - 2));
}
fn tnOverviewBand(page : vec2f, grid : vec2f, info : ptr<function, vec4i>) -> vec2f {
    let cells = mc.u_patchCells;
    let inset = min(grid, vec2f(cells) - grid);
    if (min(inset.x, inset.y) >= 4.0) { return vec2f(0.0); }
    var band = groundEdgeBand(grid, cells);
    var edge = i32(band.x);
    *info = tnJoinRecord(page, edge);
    if (((*info).z & ${OVERVIEW_JOIN}) == 0) {
        edge = select(select(0, 1, grid.x > cells * 0.5), select(2, 3, grid.y > cells * 0.5), edge < 2);
        if (select(inset.y, inset.x, edge < 2) >= 4.0) { return vec2f(0.0); }
        *info = tnJoinRecord(page, edge);
        band = vec2f(f32(edge), 0.0);
    }
    if (((*info).z & ${OVERVIEW_JOIN}) == 0) { return vec2f(0.0); }
    let along = select(grid.x, grid.y, edge < 2);
    let flag = select(${OVERVIEW_CONTINUE_START}, ${OVERVIEW_CONTINUE_END}, along > cells * 0.5);
    if (((*info).z & flag) != 0) { band.y = 1.0 - smoothstep(0.0, 4.0, select(inset.y, inset.x, edge < 2)); }
    return band;
}
`;

// Reuse one lookup for the filtered normal and both banks of paint in the transition band.
const TERRAIN_JOIN_SAMPLE_GLSL = `
${TERRAIN_JOIN_GLSL}
vec4 tnPageClip(vec2 page) {
    ivec4 high = tnJoinRecord(page, ${TERRAIN_JOIN_CLIP_HIGH});
    // Unclipped pages leave both records blank.
    if (all(equal(high, ivec4(0)))) return vec4(0.0, 0.0, 1.0, 1.0);
    ivec4 low = tnJoinRecord(page, ${TERRAIN_JOIN_CLIP_LOW});
    return vec4(low.x + 256 * low.y, low.z + 256 * low.w, high.x + 256 * high.y, high.z + 256 * high.w) / 65535.0;
}
vec3 tnOverviewSample(vec2 uv) {
    if (u_terrainPageJoins < 0.5) return vec3(0.0);
    float side = u_pageTexels + 3.0;
    vec2 texel = uv * u_atlasTexels;
    vec2 page = floor(texel / side) * side + 1.0;
    vec2 sampleOffset = texel - page - 0.5;
    vec2 grid = sampleOffset * (u_patchCells / u_pageTexels);
    vec2 inset = min(grid, vec2(u_patchCells) - grid);
    // Cropping can shift a sample by up to one texel near a page edge.
    if (min(inset.x, inset.y) >= 4.0 + u_patchCells / u_pageTexels) return vec3(0.0);
    vec4 clip = tnPageClip(page);
    vec2 cell = floor(sampleOffset) / u_pageTexels;
    vec2 at = clamp(mix(max(cell, clip.xy), min(cell + 1.0 / u_pageTexels, clip.zw), fract(sampleOffset)), clip.xy, clip.zw);
    ivec4 info;
    vec2 band = tnOverviewBand(page, at * u_patchCells, info);
    if (band.y <= 0.0) return vec3(0.0);
    int edge = int(band.x);
    vec2 otherAt = (tnJoinEdge(at, edge) + tnJoinOffset(info)) / exp2(float(info.z & ${PAGE_JOIN_LEVEL_MASK}));
    vec2 other = tnJoinPage(info);
    vec4 otherClip = tnPageClip(other);
    vec2 offset = tnPageSampleOffset(clamp(otherAt, otherClip.xy, otherClip.zw), otherClip.xy, otherClip.zw, u_pageTexels);
    return vec3((other + offset + 0.5) / u_atlasTexels, band.y);
}
vec2 tnOverviewNormal(vec3 overview, vec2 nxz) {
    if (overview.z <= 0.0) return nxz;
    vec2 coarse = decodeGroundNormalAxes(textureLod(u_heightPages, overview.xy, 0.0).ba);
    return mix(nxz, coarse, overview.z);
}
vec2 tnPageNormal(vec2 pageUv, vec2 lo, vec2 hi, vec3 overview) {
    // The principal axis of J*transpose(J) follows the texel footprint even when both screen derivatives
    // span the slope; its eigenvalue gap is the extra squared width beyond the short axis. Subtract at least
    // one texel for bilinear filtering, so a round footprint needs no direction.
    vec2 dx = dFdx(pageUv) * u_atlasTexels, dy = dFdy(pageUv) * u_atlasTexels;
    vec2 diagonal = dx * dx + dy * dy;
    vec2 skew = vec2(diagonal.x - diagonal.y, 2.0 * (dx.x * dx.y + dy.x * dy.y));
    float spread = length(skew);
    float extent2 = 0.5 * (diagonal.x + diagonal.y + spread);
    float excess = min(extent2 - 1.0, spread);
    vec2 axes = textureLod(u_heightPages, pageUv, 0.0).ba;
    if (excess > 1e-4) {
        // Use the longer eigenvector form to avoid cancellation. Take the
        // midpoint of each third of the span, capped at 2.5 texels per side.
        vec2 major = vec2(spread + abs(skew.x), skew.y);
        vec2 axis = skew.x < 0.0 ? major.yx : major;
        vec2 stepUv = axis * (sqrt(min(excess / 9.0, 6.25) / dot(axis, axis)) / u_atlasTexels);
        vec2 a = textureLod(u_heightPages, clamp(pageUv - stepUv, lo, hi), 0.0).ba;
        vec2 b = textureLod(u_heightPages, clamp(pageUv + stepUv, lo, hi), 0.0).ba;
        axes = (a + b + axes) / 3.0;
    }
    return tnOverviewNormal(overview, decodeGroundNormalAxes(axes));
}
`;

const TERRAIN_JOIN_SAMPLE_WGSL = `
${TERRAIN_JOIN_WGSL}
fn tnPageClip(page : vec2f) -> vec4f {
    let high = tnJoinRecord(page, ${TERRAIN_JOIN_CLIP_HIGH});
    // Unclipped pages leave both records blank.
    if (all(high == vec4i(0))) { return vec4f(0.0, 0.0, 1.0, 1.0); }
    let low = tnJoinRecord(page, ${TERRAIN_JOIN_CLIP_LOW});
    return vec4f(f32(low.x + 256 * low.y), f32(low.z + 256 * low.w), f32(high.x + 256 * high.y), f32(high.z + 256 * high.w)) / 65535.0;
}
fn tnOverviewSample(uv : vec2f) -> vec3f {
    if (mc.u_terrainPageJoins < 0.5) { return vec3f(0.0); }
    let side = mc.u_pageTexels + 3.0;
    let texel = uv * mc.u_atlasTexels;
    let page = floor(texel / side) * side + vec2f(1.0);
    let sampleOffset = texel - page - vec2f(0.5);
    let grid = sampleOffset * (mc.u_patchCells / mc.u_pageTexels);
    let inset = min(grid, vec2f(mc.u_patchCells) - grid);
    // Cropping can shift a sample by up to one texel near a page edge.
    if (min(inset.x, inset.y) >= 4.0 + mc.u_patchCells / mc.u_pageTexels) { return vec3f(0.0); }
    let clip = tnPageClip(page);
    let cell = floor(sampleOffset) / mc.u_pageTexels;
    let at = clamp(mix(max(cell, clip.xy), min(cell + vec2f(1.0 / mc.u_pageTexels), clip.zw), fract(sampleOffset)), clip.xy, clip.zw);
    var info : vec4i;
    let band = tnOverviewBand(page, at * mc.u_patchCells, &info);
    if (band.y <= 0.0) { return vec3f(0.0); }
    let edge = i32(band.x);
    let otherAt = (tnJoinEdge(at, edge) + tnJoinOffset(info)) / exp2(f32(info.z & ${PAGE_JOIN_LEVEL_MASK}));
    let other = tnJoinPage(info);
    let otherClip = tnPageClip(other);
    let offset = tnPageSampleOffset(clamp(otherAt, otherClip.xy, otherClip.zw), otherClip.xy, otherClip.zw, mc.u_pageTexels);
    return vec3f((other + offset + vec2f(0.5)) / mc.u_atlasTexels, band.y);
}
fn tnOverviewNormal(overview : vec3f, nxz : vec2f) -> vec2f {
    if (overview.z <= 0.0) { return nxz; }
    let coarse = decodeGroundNormalAxes(textureSampleLevel(u_heightPages, u_heightPages_s, overview.xy, 0.0).ba);
    return mix(nxz, coarse, overview.z);
}
`;

const TERRAIN_PAGE_HEIGHT_GLSL = `
vec4 tnPatchBounds(vec2 corner, float size) {
    // Unbounded pages keep their full patch and sampling border.
    if (u_terrainUnbounded > 0.5) return vec4(-1.0, -1.0, 2.0, 2.0);
    return (u_terrainPatchBounds - corner.xyxy) / size;
}
float tnRangeFloat(ivec2 at) {
    highp uvec4 b = uvec4(round(texelFetch(u_heightPages, at, 0) * 255.0));
    return uintBitsToFloat(b.x | (b.y << 8u) | (b.z << 16u) | (b.w << 24u));
}
vec2 tnPageRange(vec2 page) {
    if (u_terrainPageRanges < 0.5) return u_heightRange;
    float side = u_pageTexels + 3.0;
    ivec2 cell = ivec2(floor(page / side));
    int slot = cell.x + cell.y * int(floor(u_atlasTexels / side));
    ivec2 at = ivec2(2 * slot, int(u_atlasTexels) - 1);
    return vec2(tnRangeFloat(at), tnRangeFloat(at + ivec2(1, 0)));
}
// The node's height above the terrain base, decoded texel by texel and blended (a filtered pair of bytes is no number).
${PAGE_HEIGHT_GLSL}
float tnPageHeight(vec2 texel, vec2 heights) {
    return heights.x + samplePageHeight(texel) * heights.y;
}
// A streamed page can use different height data from its coarser neighbor.
${TERRAIN_JOIN_GLSL}
vec4 tnReadJoin(ivec4 info, vec2 at, vec2 corner, float size) {
    if ((info.z & ${PAGE_JOIN_LEVEL_MASK}) == 0 || (info.z & ${PAGE_JOIN_SHADE_ONLY}) != 0) return vec4(-1.0);
    vec2 offset = tnJoinOffset(info);
    float scale = exp2(float(info.z & ${PAGE_JOIN_LEVEL_MASK}));
    vec2 otherAt = (at + offset) / scale;
    if (any(lessThan(otherAt, vec2(-1e-6))) || any(greaterThan(otherAt, vec2(1.000001)))) return vec4(-1.0);
    vec2 other = tnJoinPage(info);
    vec4 limits = tnPatchBounds(corner - offset * size, size * scale);
    vec2 sampleAt = clamp(otherAt, max(limits.xy, vec2(0.0)), min(limits.zw, vec2(1.0)));
    return vec4(other + tnPageSampleOffset(sampleAt, limits.xy, limits.zw, u_pageTexels) + 0.5, other);
}
vec4 tnVertexSample(vec2 page, vec2 texel, vec2 grid, vec2 at, vec2 corner, float size) {
    if (u_terrainPageJoins < 0.5) return vec4(texel, page);
    int x = grid.x <= 0.0 ? 0 : (grid.x >= u_patchCells ? 1 : -1);
    int z = grid.y <= 0.0 ? 2 : (grid.y >= u_patchCells ? 3 : -1);
    vec4 joined = vec4(-1.0);
    if (x >= 0 && z >= 0) joined = tnReadJoin(tnJoinRecord(page, 4 + x + (z - 2) * 2), at, corner, size);
    if (joined.x < 0.0 && x >= 0) joined = tnReadJoin(tnJoinRecord(page, x), at, corner, size);
    if (joined.x < 0.0 && z >= 0) joined = tnReadJoin(tnJoinRecord(page, z), at, corner, size);
    return joined.x >= 0.0 ? joined : vec4(texel, page);
}
vec4 tnOverviewTransition(vec2 page, vec2 grid, vec2 at, vec2 corner, float size, uint edges, out float weight) {
    weight = 0.0;
    if (u_terrainPageJoins < 0.5 || (edges & 170u) == 0u) return vec4(-1.0);
    ivec4 info;
    vec2 band = tnOverviewBand(page, grid, info);
    int side = int(band.x);
    float across = side < 2 ? grid.x : grid.y;
    if (band.y <= 0.0 || across <= 0.0 || across >= u_patchCells) return vec4(-1.0);
    vec4 edgeRead = tnReadJoin(info, tnJoinEdge(at, side), corner, size);
    if (edgeRead.x >= 0.0) weight = band.y;
    return edgeRead;
}
`;

// The layers' own height under a vertex, for ground that stands up out of its plane close to: each painted layer's mask height read at
// the mip whose texels are as wide as the vertices are apart (so a coarse node reads the layer's mean and stands flat, and two levels
// that share an edge read it alike), weighed by the paint as the fragment sharpens it. About the middle height, in repeats of the layer.
const TERRAIN_DISPLACE_GLSL = `precision highp sampler2DArray;
${TN_HASH2_GLSL}
${TN_HEX_BLEND_GLSL}
${TN_GROUND_HEX_GLSL}
float tnVertexPick(vec4 v, int i) { return i == 0 ? v.x : (i == 1 ? v.y : (i == 2 ? v.z : v.w)); }
float tnVertexHexHeight(vec2 uv, vec2 skew, float layer, ivec3 cell, float lod) {
    vec2 r = tnHash2Cell(cell.xy);
    float a = r.x * 6.2831853 * u_antiTileTurn;
    vec2 c = vec2(cos(a), sin(a));
    return textureLod(u_maskLayers, vec3(tnGroundHexTap(uv, skew, cell, mat2(c.x, -c.y, c.y, c.x), r), layer), lod).b;
}
float tnVertexLayerHeight(vec2 uv, vec2 regularUv, int i, float lod) {
    float strength = u_antiTile;
    // Share the surface shader's fade into the randomized tile.
    float blend = tnHexBlend(strength);
    float layer = float(i);
    if (blend <= 0.0) return textureLod(u_maskLayers, vec3(regularUv, layer), lod).b;
    vec2 phase = ${groundHexPhase(false, 'tnVertexPick')};
    ivec3 block = ${groundHexBlock(false, 'tnVertexPick')};
${TN_GROUND_HEX_CELLS_GLSL}
    vec2 c1 = base + vec2(s, s), c2 = base + vec2(s, 1.0 - s), c3 = base + vec2(1.0 - s, s);
    vec3 h = vec3(tnVertexHexHeight(regularUv, skewed - c1, layer, tnGroundHexCell(block, ivec2(c1)), lod),
                  tnVertexHexHeight(regularUv, skewed - c2, layer, tnGroundHexCell(block, ivec2(c2)), lod),
                  tnVertexHexHeight(regularUv, skewed - c3, layer, tnGroundHexCell(block, ivec2(c3)), lod));
${tnHexWeightsGLSL('h')}
    float randomized = dot(h, w);
    if (blend >= 1.0) return randomized;
    return mix(textureLod(u_maskLayers, vec3(regularUv, layer), lod).b, randomized, blend);
}
float tnVertexLayerDisplace(vec2 terrainAt, int i, float tile, float spacingTexels) {
    float lod = max(log2(spacingTexels / tile), 0.0);
    vec2 uv = terrainAt / tile;
    vec2 regularUv = uv + ${layerRepeatPhaseGlsl(8, 'Near', ['X', 'Z'], 'tnVertexPick')};
    return (tnVertexLayerHeight(uv, regularUv, i, lod) - 0.5) * tile;
}
float tnVertexDisplace(vec2 terrainAt, vec4 paintA, vec4 paintB, float spacing) {
    int count = int(u_layerCount + 0.5);
    float spacingTexels = spacing * float(textureSize(u_maskLayers, 0).x);
    float sum = 0.0, total = 0.0;
    for (int i = 0; i < 8; i++) {
        if (i >= count) break;
        float raw = i < 4 ? tnVertexPick(paintA, i) : tnVertexPick(paintB, i - 4);
        if (raw <= 0.0) continue;
        float weight = pow(raw, u_sharpness);
        float tile = i < 4 ? tnVertexPick(u_tiles0, i) : tnVertexPick(u_tiles1, i - 4);
        total += weight * tnVertexLayerDisplace(terrainAt, i, tile, spacingTexels);
        sum += weight;
    }
    if (sum > 0.0) return total / sum;
    // The fragment uses the first packed layer where no paint reaches the ground.
    return count > 0 ? tnVertexLayerDisplace(terrainAt, 0, u_tiles0.x, spacingTexels) : 0.0;
}
`;
const TERRAIN_DISPLACE_WGSL = `${TN_HASH2_WGSL}
${TN_HEX_BLEND_WGSL}
${TN_GROUND_HEX_WGSL}
fn tnVertexPick(v : vec4f, i : i32) -> f32 {
    if (i == 0) { return v.x; }
    if (i == 1) { return v.y; }
    if (i == 2) { return v.z; }
    return v.w;
}
fn tnVertexHexHeight(uv : vec2f, skew : vec2f, layer : i32, cell : vec3i, lod : f32) -> f32 {
    let r = tnHash2Cell(cell.xy);
    let a = r.x * 6.2831853 * mc.u_antiTileTurn;
    let c = vec2f(cos(a), sin(a));
    return textureSampleLevel(u_maskLayers, u_maskLayers_s, tnGroundHexTap(uv, skew, cell, mat2x2f(c.x, -c.y, c.y, c.x), r), layer, lod).b;
}
fn tnVertexLayerHeight(uv : vec2f, regularUv : vec2f, i : i32, lod : f32) -> f32 {
    let strength = mc.u_antiTile;
    let blend = tnHexBlend(strength);
    if (blend <= 0.0) { return textureSampleLevel(u_maskLayers, u_maskLayers_s, regularUv, i, lod).b; }
    let phase = ${groundHexPhase(true, 'tnVertexPick')};
    let block = ${groundHexBlock(true, 'tnVertexPick')};
${TN_GROUND_HEX_CELLS_WGSL}
    let c1 = base + vec2f(s, s);
    let c2 = base + vec2f(s, 1.0 - s);
    let c3 = base + vec2f(1.0 - s, s);
    let h = vec3f(tnVertexHexHeight(regularUv, skewed - c1, i, tnGroundHexCell(block, vec2i(c1)), lod),
                  tnVertexHexHeight(regularUv, skewed - c2, i, tnGroundHexCell(block, vec2i(c2)), lod),
                  tnVertexHexHeight(regularUv, skewed - c3, i, tnGroundHexCell(block, vec2i(c3)), lod));
${tnHexWeightsWGSL('h')}
    let randomized = dot(h, w);
    if (blend >= 1.0) { return randomized; }
    return mix(textureSampleLevel(u_maskLayers, u_maskLayers_s, regularUv, i, lod).b, randomized, blend);
}
fn tnVertexLayerDisplace(terrainAt : vec2f, i : i32, tile : f32, spacingTexels : f32) -> f32 {
    let lod = max(log2(spacingTexels / tile), 0.0);
    let phase = vec2f(select(tnVertexPick(mc.u_groundNearX1, i - 4), tnVertexPick(mc.u_groundNearX0, i), i < 4),
                      select(tnVertexPick(mc.u_groundNearZ1, i - 4), tnVertexPick(mc.u_groundNearZ0, i), i < 4));
    let uv = terrainAt / tile;
    return (tnVertexLayerHeight(uv, uv + phase, i, lod) - 0.5) * tile;
}
fn tnVertexDisplace(terrainAt : vec2f, paintA : vec4f, paintB : vec4f, spacing : f32) -> f32 {
    let count = i32(mc.u_layerCount + 0.5);
    let spacingTexels = spacing * f32(textureDimensions(u_maskLayers).x);
    var sum = 0.0;
    var total = 0.0;
    for (var i = 0; i < 8; i++) {
        if (i >= count) { break; }
        var raw = 0.0;
        var tile = 1.0;
        if (i < 4) { raw = tnVertexPick(paintA, i); tile = tnVertexPick(mc.u_tiles0, i); } else { raw = tnVertexPick(paintB, i - 4); tile = tnVertexPick(mc.u_tiles1, i - 4); }
        if (raw <= 0.0) { continue; }
        let weight = pow(raw, mc.u_sharpness);
        total += weight * tnVertexLayerDisplace(terrainAt, i, tile, spacingTexels);
        sum += weight;
    }
    if (sum > 0.0) { return total / sum; }
    if (count > 0) { return tnVertexLayerDisplace(terrainAt, 0, mc.u_tiles0.x, spacingTexels); }
    return 0.0;
}
`;

// The ground's vertices from its pages (pages.ts), shared by both terrain shaders: a node's patch placed and sized by its instance, its
// heights read from the atlas, and each vertex slid onto the coarser level's grid toward the end of its range.
const TERRAIN_LAYER_PAINT_GLSL = `
struct TnPaint { vec4 a; vec4 b; };
TnPaint tnReadLayerPaint(vec2 uv) {
    vec4 b = vec4(0.0);
    if (u_pairedPaint > 0.5) {
        uv.y *= 0.5;
        b = textureLod(u_paintPages, uv + vec2(0.0, 0.5), 0.0);
    }
    return TnPaint(textureLod(u_paintPages, uv, 0.0), b);
}
TnPaint tnLayerPaint(vec2 uv, vec3 overview) {
    TnPaint detail = tnReadLayerPaint(uv);
    if (overview.z <= 0.0) return detail;
    TnPaint coarse = tnReadLayerPaint(overview.xy);
    return TnPaint(mix(detail.a, coarse.a, overview.z), mix(detail.b, coarse.b, overview.z));
}
`;

const TERRAIN_LAYER_PAINT_WGSL = `
struct TnPaint { a : vec4f, b : vec4f };
fn tnReadLayerPaint(uv : vec2f) -> TnPaint {
    var at = uv;
    var b = vec4f(0.0);
    if (mc.u_pairedPaint > 0.5) {
        at.y *= 0.5;
        b = textureSampleLevel(u_paintPages, u_paintPages_s, at + vec2f(0.0, 0.5), 0.0);
    }
    return TnPaint(textureSampleLevel(u_paintPages, u_paintPages_s, at, 0.0), b);
}
fn tnLayerPaint(uv : vec2f, overview : vec3f) -> TnPaint {
    let detail = tnReadLayerPaint(uv);
    if (overview.z <= 0.0) { return detail; }
    let coarse = tnReadLayerPaint(overview.xy);
    return TnPaint(mix(detail.a, coarse.a, overview.z), mix(detail.b, coarse.b, overview.z));
}
`;

const terrainVertex = (surface: boolean): string => `#pragma depthinput u_heightPages
${surface ? '#pragma depthinput u_paintPages\n#pragma depthinput u_maskLayers\n' : ''}#pragma vertexoffset
${GROUND_NORMAL_DECODE_GLSL}
${TERRAIN_PAGE_HEIGHT_GLSL}
${LOD_MORPH_GLSL}${surface ? TERRAIN_DISPLACE_GLSL + TERRAIN_LAYER_PAINT_GLSL : ''}
// A node is the shared patch (0 to 1 in x and z) placed and sized by its instance: its model is its square (x and z) and its box
// (y, from its page's least height to its most), and its tint names its page (x and y, the page's corner in the atlas) and level (z).
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    if (u_terrainPages < 0.5) return;
    vec4 tint = esInstanceTint();
    mat4 model = esInstanceModel();
    float size = model[0][0], rise = max(model[1][1], 1e-6);
    vec3 corner = model[3].xyz;
    // The patch chart keeps the corner and its clipping bounds close together.
    vec3 terrainFrameOrigin = u_terrainFrameOrigin.xyz;
    vec2 cornerOnPatch = corner.xz - u_terrainLayerFrame;
    float patchInfo = tint.z * ${TERRAIN_LEVEL_ENCODING}.0;
    float level = floor(patchInfo + 0.5) - 1.0;
    // The tint holds the page's corner plus half a texel (so it is never zero); its first sample is one texel in, past the border.
    vec2 page = tint.xy * u_atlasTexels + 0.5;
    // Toward the end of its level's range a vertex slides onto the grid of the level above, so where two levels meet they share an edge.
    // Selection measures the patch's height range, so a valley does not morph ahead of its selected level.
    vec2 offset = (corner.xz - u_terrainFrameEye) + uv * size;
    float dist = length(vec3(offset, u_terrainLodHeight));
    float k = groundLodMorph(level, u_terrainLevels, u_lodRange0, dist);
    float edgeInfo = fract(patchInfo) * ${TERRAIN_EDGE_ENCODING}.0;
    uint edges = uint(round(edgeInfo));
    uint edge = 0u;
    if (uv.x <= 0.0) edge = edges & 3u;
    else if (uv.x >= 1.0) edge = (edges >> 2u) & 3u;
    if (edge == 0u && uv.y <= 0.0) edge = (edges >> 4u) & 3u;
    else if (edge == 0u && uv.y >= 1.0) edge = (edges >> 6u) & 3u;
    if (edge != 0u) k = float(edge - 1u);
    vec2 g = groundLodGrid(uv * u_patchCells, vec2(-1.0), k);
    // Clip the mesh here so colour, depth and shadows rasterize the same footprint.
    vec4 bounds = tnPatchBounds(cornerOnPatch, size);
    vec2 low = bounds.xy, high = bounds.zw;
    vec2 at = clamp(g / u_patchCells, low, high);
    vec2 texel = page + tnPageSampleOffset(at, low, high, u_pageTexels) + 0.5;
    vec4 vertexRead = tnVertexSample(page, texel, g, at, cornerOnPatch, size);
    float h = tnPageHeight(vertexRead.xy, tnPageRange(vertexRead.zw));
    vec2 nxz = decodeGroundNormalAxes(textureLod(u_heightPages, vertexRead.xy / u_atlasTexels, 0.0).ba);
    float overviewWeight;
    vec4 overview = tnOverviewTransition(page, g, at, cornerOnPatch, size, edges, overviewWeight);
    if (overviewWeight > 0.0) {
        h = mix(h, tnPageHeight(overview.xy, tnPageRange(overview.zw)), overviewWeight);
        nxz = mix(nxz, decodeGroundNormalAxes(textureLod(u_heightPages, overview.xy / u_atlasTexels, 0.0).ba), overviewWeight);
    }
    vec3 n = vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y);${surface ? `
    float displacement = 0.0;
    // Ground that faces up is lifted by its layers' height; a wall's layers are read from its sides, and it stays where it is.
    if (u_layerDisplace > 0.0) {
        TnPaint paint = tnLayerPaint(vertexRead.xy / u_atlasTexels, vec3(overview.xy / u_atlasTexels, overviewWeight));
        float footprintMorph = mix(k, 1.0, overviewWeight);
        // An odd edge vertex can collapse onto the corner during the morph.
        if ((g.x <= 0.0 || g.x >= u_patchCells) && (g.y <= 0.0 || g.y >= u_patchCells)) {
            uint index = uint(g.x >= u_patchCells) + 2u * uint(g.y >= u_patchCells);
            uint corners = uint(round(fract(tint.w) * ${TERRAIN_CORNER_ENCODING}.0));
            uint cornerLevel = (corners >> (2u * index)) & 3u;
            if (cornerLevel != 0u) footprintMorph = float(cornerLevel - 1u);
        }
        // Use the same pattern origin as the surface. Remove it before adding the small vertex offset.
        vec2 layerAt = cornerOnPatch + at * size;
        displacement = tnVertexDisplace(layerAt,
            paint.a, paint.b, size / u_patchCells * exp2(footprintMorph)) * u_layerDisplace * n.y * n.y;
        h += displacement;
    }` : ''}
    local = vec3(at.x, ((terrainFrameOrigin.y - corner.y) + h) / rise, at.y);
    // The normal goes through the inverse transpose of the node's scale: put in what comes out as n.
    localNormal = vec3(n.x * size, n.y * rise, n.z * size);${surface ? `
    // Paged layers recover their smooth normal from the atlas in the fragment.
    // Carry the interpolated vertical displacement in worldNormal.y for their slope correction.
    if (u_layerDisplace > 0.0) localNormal.y = displacement * rise;` : ''}
    // The fragment reads the page where the vertex is: the colour carries it, divided by the tint it is multiplied by on the way.${surface ? `
    // And where the baked surface is (tint w is 2 + its slot; 1 none). Keep the node's LOD in the integer part of the atlas V.
    vec2 surf = vec2(-1.0);
    float slot = floor(tint.w + 0.5) - 2.0;
    bool perspectivePage = u_surfacePageProjection > 0.5 && slot >= ${SURFACE_PERSPECTIVE_SLOT}.0;
    if (perspectivePage) slot -= ${SURFACE_PERSPECTIVE_SLOT}.0;
    if (u_surfaceOn > 0.5 && slot >= 0.0) {
        float row = floor(slot / u_surfacePerRow), col = slot - row * u_surfacePerRow;
        vec2 start = max(low, vec2(0.0)), end = min(high, vec2(1.0));
        vec2 surfaceUV = (at - start) / max(end - start, vec2(1e-6));
        surf = (vec2(col * 2.0, row) * (u_surfaceTexels + 2.0) + 1.0 + surfaceUV * u_surfaceTexels) / u_surfaceAtlas.xy;
        // Keep the fade in the integer part of atlas U, separately from the level in V.
        surf.x += round((edgeInfo - float(edges)) * ${SURFACE_FADE_ENCODING}.0);
        surf.y += level + (perspectivePage ? ${TERRAIN_LEVEL_ENCODING}.0 : 0.0);
    }
    es_vertexColor = vec4(texel / u_atlasTexels, surf) / tint;` : `
    // Keep the first border texel centre constant across this patch for the relief derivatives.
    es_vertexColor = vec4(texel, page - 0.5) / u_atlasTexels / tint;`}
}
#pragma end

#pragma vertexoffset wgsl
${LOD_MORPH_WGSL}${surface ? TERRAIN_DISPLACE_WGSL + TERRAIN_LAYER_PAINT_WGSL : ''}
fn tnPatchBounds(corner : vec2f, size : f32) -> vec4f {
    if (mc.u_terrainUnbounded > 0.5) { return vec4f(-1.0, -1.0, 2.0, 2.0); }
    return (mc.u_terrainPatchBounds - corner.xyxy) / size;
}
fn tnRangeFloat(at : vec2i) -> f32 {
    let b = vec4u(round(textureLoad(u_heightPages, at, 0) * 255.0));
    return bitcast<f32>(b.x | (b.y << 8u) | (b.z << 16u) | (b.w << 24u));
}
fn tnPageRange(page : vec2f) -> vec2f {
    if (mc.u_terrainPageRanges < 0.5) { return mc.u_heightRange; }
    let side = mc.u_pageTexels + 3.0;
    let cell = vec2i(floor(page / side));
    let slot = cell.x + cell.y * i32(floor(mc.u_atlasTexels / side));
    let at = vec2i(2 * slot, i32(mc.u_atlasTexels) - 1);
    return vec2f(tnRangeFloat(at), tnRangeFloat(at + vec2i(1, 0)));
}
${GROUND_NORMAL_DECODE_WGSL}
${PAGE_HEIGHT_WGSL}
fn tnPageHeight(texel : vec2f, heights : vec2f) -> f32 {
    return heights.x + samplePageHeight(texel) * heights.y;
}
${TERRAIN_JOIN_WGSL}
fn tnReadJoin(info : vec4i, at : vec2f, corner : vec2f, size : f32) -> vec4f {
    if ((info.z & ${PAGE_JOIN_LEVEL_MASK}) == 0 || (info.z & ${PAGE_JOIN_SHADE_ONLY}) != 0) { return vec4f(-1.0); }
    let offset = tnJoinOffset(info);
    let scale = exp2(f32(info.z & ${PAGE_JOIN_LEVEL_MASK}));
    let otherAt = (at + offset) / scale;
    if (any(otherAt < vec2f(-1e-6)) || any(otherAt > vec2f(1.000001))) { return vec4f(-1.0); }
    let other = tnJoinPage(info);
    let limits = tnPatchBounds(corner - offset * size, size * scale);
    let sampleAt = clamp(otherAt, max(limits.xy, vec2f(0.0)), min(limits.zw, vec2f(1.0)));
    return vec4f(other + tnPageSampleOffset(sampleAt, limits.xy, limits.zw, mc.u_pageTexels) + vec2f(0.5), other);
}
fn tnVertexSample(page : vec2f, texel : vec2f, grid : vec2f, at : vec2f, corner : vec2f, size : f32) -> vec4f {
    if (mc.u_terrainPageJoins < 0.5) { return vec4f(texel, page); }
    let x = select(select(-1, 1, grid.x >= mc.u_patchCells), 0, grid.x <= 0.0);
    let z = select(select(-1, 3, grid.y >= mc.u_patchCells), 2, grid.y <= 0.0);
    var joined = vec4f(-1.0);
    if (x >= 0 && z >= 0) { joined = tnReadJoin(tnJoinRecord(page, 4 + x + (z - 2) * 2), at, corner, size); }
    if (joined.x < 0.0 && x >= 0) { joined = tnReadJoin(tnJoinRecord(page, x), at, corner, size); }
    if (joined.x < 0.0 && z >= 0) { joined = tnReadJoin(tnJoinRecord(page, z), at, corner, size); }
    if (joined.x >= 0.0) { return joined; }
    return vec4f(texel, page);
}
fn tnOverviewTransition(page : vec2f, grid : vec2f, at : vec2f, corner : vec2f, size : f32, edges : u32, weight : ptr<function, f32>) -> vec4f {
    *weight = 0.0;
    if (mc.u_terrainPageJoins < 0.5 || (edges & 170u) == 0u) { return vec4f(-1.0); }
    var info : vec4i;
    let band = tnOverviewBand(page, grid, &info);
    let side = i32(band.x);
    let across = select(grid.y, grid.x, side < 2);
    if (band.y <= 0.0 || across <= 0.0 || across >= mc.u_patchCells) { return vec4f(-1.0); }
    let edgeRead = tnReadJoin(info, tnJoinEdge(at, side), corner, size);
    if (edgeRead.x >= 0.0) { *weight = band.y; }
    return edgeRead;
}
fn esMaterialVertex(local : ptr<function, vec3f>, localNormal : ptr<function, vec3f>, uv : vec2f) {
    if (mc.u_terrainPages < 0.5) { return; }
    let tint = esInstanceTint();
    let model = esInstanceModel();
    let size = model[0][0];
    let rise = max(model[1][1], 1e-6);
    let corner = model[3].xyz;
    let terrainFrameOrigin = mc.u_terrainFrameOrigin.xyz;
    let cornerOnPatch = corner.xz - mc.u_terrainLayerFrame;
    let patchInfo = tint.z * ${TERRAIN_LEVEL_ENCODING}.0;
    let level = floor(patchInfo + 0.5) - 1.0;
    let page = tint.xy * mc.u_atlasTexels + vec2f(0.5);
    let offset = (corner.xz - mc.u_terrainFrameEye) + uv * size;
    let dist = length(vec3f(offset, mc.u_terrainLodHeight));
    var k = groundLodMorph(level, mc.u_terrainLevels, mc.u_lodRange0, dist);
    let edgeInfo = fract(patchInfo) * ${TERRAIN_EDGE_ENCODING}.0;
    let edges = u32(round(edgeInfo));
    var edge = 0u;
    if (uv.x <= 0.0) { edge = edges & 3u; }
    else if (uv.x >= 1.0) { edge = (edges >> 2u) & 3u; }
    if (edge == 0u && uv.y <= 0.0) { edge = (edges >> 4u) & 3u; }
    else if (edge == 0u && uv.y >= 1.0) { edge = (edges >> 6u) & 3u; }
    if (edge != 0u) { k = f32(edge - 1u); }
    let g = groundLodGrid(uv * mc.u_patchCells, vec2f(-1.0), k);
    let bounds = tnPatchBounds(cornerOnPatch, size);
    let low = bounds.xy;
    let high = bounds.zw;
    let at = clamp(g / mc.u_patchCells, low, high);
    let texel = page + tnPageSampleOffset(at, low, high, mc.u_pageTexels) + vec2f(0.5);
    let vertexRead = tnVertexSample(page, texel, g, at, cornerOnPatch, size);
    var h = tnPageHeight(vertexRead.xy, tnPageRange(vertexRead.zw));
    var nxz = decodeGroundNormalAxes(textureSampleLevel(u_heightPages, u_heightPages_s, vertexRead.xy / mc.u_atlasTexels, 0.0).ba);
    var overviewWeight: f32;
    let overview = tnOverviewTransition(page, g, at, cornerOnPatch, size, edges, &overviewWeight);
    if (overviewWeight > 0.0) {
        h = mix(h, tnPageHeight(overview.xy, tnPageRange(overview.zw)), overviewWeight);
        nxz = mix(nxz, decodeGroundNormalAxes(textureSampleLevel(u_heightPages, u_heightPages_s, overview.xy / mc.u_atlasTexels, 0.0).ba), overviewWeight);
    }
    let n = vec3f(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y);
${surface ? `    var displacement = 0.0;
    if (mc.u_layerDisplace > 0.0) {
        let paint = tnLayerPaint(vertexRead.xy / mc.u_atlasTexels, vec3f(overview.xy / mc.u_atlasTexels, overviewWeight));
        var footprintMorph = mix(k, 1.0, overviewWeight);
        if ((g.x <= 0.0 || g.x >= mc.u_patchCells) && (g.y <= 0.0 || g.y >= mc.u_patchCells)) {
            let index = select(0u, 1u, g.x >= mc.u_patchCells) + select(0u, 2u, g.y >= mc.u_patchCells);
            let corners = u32(round(fract(tint.w) * ${TERRAIN_CORNER_ENCODING}.0));
            let cornerLevel = (corners >> (2u * index)) & 3u;
            if (cornerLevel != 0u) { footprintMorph = f32(cornerLevel - 1u); }
        }
        let layerAt = cornerOnPatch + at * size;
        displacement = tnVertexDisplace(layerAt,
            paint.a, paint.b, size / mc.u_patchCells * exp2(footprintMorph)) * mc.u_layerDisplace * n.y * n.y;
        h += displacement;
    }
` : ''}    *local = vec3f(at.x, ((terrainFrameOrigin.y - corner.y) + h) / rise, at.y);
    *localNormal = vec3f(n.x * size, n.y * rise, n.z * size);
${surface ? `    if (mc.u_layerDisplace > 0.0) { (*localNormal).y = displacement * rise; }
    var surf = vec2f(-1.0);
    var slot = floor(tint.w + 0.5) - 2.0;
    let perspectivePage = mc.u_surfacePageProjection > 0.5 && slot >= ${SURFACE_PERSPECTIVE_SLOT}.0;
    if (perspectivePage) { slot -= ${SURFACE_PERSPECTIVE_SLOT}.0; }
    if (mc.u_surfaceOn > 0.5 && slot >= 0.0) {
        let row = floor(slot / mc.u_surfacePerRow);
        let col = slot - row * mc.u_surfacePerRow;
        let start = max(low, vec2f(0.0));
        let end = min(high, vec2f(1.0));
        let surfaceUV = (at - start) / max(end - start, vec2f(1e-6));
        surf = (vec2f(col * 2.0, row) * (mc.u_surfaceTexels + 2.0) + 1.0 + surfaceUV * mc.u_surfaceTexels) / mc.u_surfaceAtlas.xy;
        surf.x += round((edgeInfo - f32(edges)) * ${SURFACE_FADE_ENCODING}.0);
        surf.y += level + select(0.0, ${TERRAIN_LEVEL_ENCODING}.0, perspectivePage);
    }
    es_vertexColor = vec4f(texel / mc.u_atlasTexels, surf) / tint;` : `
    es_vertexColor = vec4f(texel, page - vec2f(0.5)) / mc.u_atlasTexels / tint;`}
}
#pragma end

`;

// Ground painted by four layers (grass, dirt, snow, rock), their weights read from the Terrain's paint pages (or, on a plain mesh, its
// vertex colour). Each layer is a texture laid by world position without repeat, and the rock is projected from three sides on a cliff.
const TERRAIN_WETNESS_PARAMS = `// Ground darkens and shines near the waterline. A band of 0 disables wetness.
#pragma param u_wetLevel float default(0) range(-100000,100000) ui(slider) unit(length)
#pragma param u_wetBand float default(0) range(0,100000) ui(slider) unit(length)
#pragma param u_terrainWetLevelBias float default(0) ui(hidden)
`;

const TERRAIN_WETNESS_GLSL = `
float tnWetness(float frameY) {
    if (u_wetBand <= 0.0) return 0.0;
    float waterline = clamp(u_wetLevel - u_renderOrigin.y, -1e30, 1e30) + u_terrainWetLevelBias;
    return 1.0 - smoothstep(0.0, u_wetBand, frameY - waterline);
}
`;

const TERRAIN_WETNESS_WGSL = `
fn tnWetness(frameY : f32) -> f32 {
    if (mc.u_wetBand <= 0.0) { return 0.0; }
    let waterline = clamp(mc.u_wetLevel - frame.renderOrigin.y, -1e30, 1e30) + mc.u_terrainWetLevelBias;
    return 1.0 - smoothstep(0.0, mc.u_wetBand, frameY - waterline);
}
`;

const LEGACY_RELIEF_STEEP_UP = 0.5;
const LEGACY_RELIEF_FULL_UP = 0.6;

const TERRAIN = `#pragma shader "Terrain"
#pragma version 300 es
#pragma domain Lit
#pragma feature ES_MESH_FIRST
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_layer0 texture default(white)
#pragma param u_layer1 texture default(white)
#pragma param u_layer2 texture default(white)
#pragma param u_layer3 texture default(white)
// Each layer's colour, which multiplies its texture, and how many world units one repeat of it covers.
#pragma param u_tint0 color default(0.28,0.46,0.2,1)
#pragma param u_tint1 color default(0.45,0.36,0.24,1)
#pragma param u_tint2 color default(0.93,0.95,0.98,1)
#pragma param u_tint3 color default(0.4,0.38,0.36,1)
${LEGACY_TERRAIN_TILES.map((tile, i) => `#pragma param u_tile${i} float default(${tile}) range(100,80000) ui(slider) unit(length)`).join('\n')}
${layerRepeatParams(4)}${groundHexParams}${legacyLayerNoiseParams}
#pragma param u_groundMeshFrame float default(0) ui(hidden)
#pragma param u_groundMeshRockZ float default(0) ui(hidden)
// How much a layer with more weight takes over from the others at the seam: 1 is a plain blend, higher a harder edge.
#pragma param u_sharpness float default(1.6) range(1,8) ui(slider)
// How much the seams follow the layers' own relief (their brightness): rock shows through the gaps in the grass before the grass gives way,
// and sand fills the low places between stones. 0 is a plain blend of the weights.
#pragma param u_heightBlend float default(0.7) range(0,1) ui(slider)
// How much each layer's weight is broken up by slow noise of its own before the strongest wins: the line where grass meets sand wanders
// instead of following the paint's smooth gradient.
#pragma param u_blendNoise float default(0.5) range(0,1) ui(slider)
// From the middle distance on, each layer is also read on a tile u_farScale times as wide and mixed in, so its repeat is lost far off.
#pragma param u_farScale float default(4.3) range(1,32) ui(slider)
// How strongly each layer is read without repeat near the eye (hex tiling: every hexagonal cell shifted and turned at random), so no tile is seen.
#pragma param u_antiTile float default(0.6) range(0,1) ui(slider)
// How far round a cell may be turned (1 any way, 0 shifted only): a layer with a grain, sand in ripples or rock in beds, turned cell by
// cell is lit cell by cell, and shows the hexagons.
#pragma param u_antiTileTurn float default(1) range(0,1) ui(slider)
// The wide, slow variation in brightness laid over every layer so a big meadow is not one colour.
#pragma param u_macroVariation float default(0.35) range(0,1) ui(slider)
// How deep, in world units, the layers' relief is drawn into the light (their brightness taken as height); 0 leaves the ground smooth.
#pragma param u_relief float default(5) range(0,10000000) ui(slider) unit(length)
${TERRAIN_WETNESS_PARAMS}${TERRAIN_AREA_MAP_PARAMS}
#pragma param u_roughness float default(0.92) range(0,1) ui(slider)
// The ground in pages (pages.ts; the Terrain component writes these): heights and normals, and the paint, in two atlases; heights over
// u_heightRange above u_terrainOrigin; level 0 drawn out to u_lodRange0, each level twice as far; nothing off u_terrainBounds.
// u_terrainEye is the eye the nodes were chosen for: every pass (a shadow's too) slides the vertices by it, so all draw one ground.
#pragma param u_terrainPages float default(0) range(0,1) ui(slider)
#pragma param u_heightPages texture default(white) texel(data)
#pragma param u_paintPages texture default(white) texel(data)
#pragma param u_atlasTexels float default(2048) range(1,16384) ui(slider)
#pragma param u_pageTexels float default(64) range(1,1024) ui(slider)
#pragma param u_patchCells float default(32) range(1,512) ui(slider)
#pragma param u_heightRange vec2 default(0,1)
#pragma param u_terrainPageRanges float default(0)
#pragma param u_terrainPageJoins float default(0) ui(hidden)
#pragma param u_lodRange0 float default(100) range(0,1000000) ui(slider)
#pragma param u_terrainLevels float default(16) range(1,${TERRAIN_LEVEL_ENCODING})
#pragma param u_terrainLodHeight float default(0)
#pragma param u_terrainOrigin vec4 default(0,0,0,0)
#pragma param u_terrainFrameOrigin vec4 default(0,0,0,0)
#pragma param u_terrainLayerFrame vec2 default(0,0) ui(hidden)
#pragma param u_terrainFrameEye vec2 default(0,0) ui(hidden)
#pragma param u_terrainEye vec4 default(0,0,0,0)
#pragma param u_terrainBounds vec4 default(-1000000000,-1000000000,1000000000,1000000000)
#pragma param u_terrainPatchBounds vec4 default(-1000000000,-1000000000,1000000000,1000000000) ui(hidden)
#pragma param u_terrainUnbounded float default(0)

${BRUSH_PARAMS}${terrainVertex(false)}#pragma fragment
precision highp float;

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

${BRUSH_GLSL}
${GROUND_NORMAL_DECODE_GLSL}
${TERRAIN_AREA_MAP_GLSL}
${PIXEL_FOOTPRINT_GLSL}
${VIEW_SPECULAR_AA_GLSL}
${NORMAL_SPECULAR_AA_GLSL}
${TERRAIN_WETNESS_GLSL}
float tnHash(vec2 p) {
    p = fract(p * vec2(0.1031, 0.1030));
    p += dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x);
}
${TN_PERIODIC_GROUND_NOISE_GLSL}
float tnPick(vec4 v, int i) { return i == 0 ? v.x : (i == 1 ? v.y : (i == 2 ? v.z : v.w)); }
float tnBlendWander(vec3 localAt, float tile, int i, float seed) {
    return tnPeriodicGroundNoise(localAt.xz / (tile * ${legacyLayerBlendSpan}) + ${layerNoisePhase('u_groundBlend', 0, 4)} + seed);
}
float tnMacroBrightness(vec3 localAt, float tile, int i) {
    float broad = ${layerMacroNoise(4)};
    return mix(1.0, 0.7 + 0.6 * broad, u_macroVariation);
}
float tnLuma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
// A layer at p on its tile, with the second turned reading mixed in by t. The gradients are the ones taken where every lane runs,
// so a layer can be read only where it is used.
${TN_HASH2_GLSL}
${TN_GROUND_HEX_GLSL}
${TN_PROJECTION_WEIGHTS_GLSL}
${TN_HEX_BLEND_GLSL}
${TN_NEAR_FAR_GLSL}
// One reading of a layer in a hex cell: shifted and turned by the cell's own random numbers (the gradients turn with it).
vec3 tnHexTap(sampler2D layer, vec2 uv, vec2 skew, ivec3 cell, vec2 gx, vec2 gy) {
    vec2 r = tnHash2Cell(cell.xy);
    float a = r.x * 6.2831853 * u_antiTileTurn;
    mat2 turn = mat2(cos(a), -sin(a), sin(a), cos(a));
    return textureGrad(layer, tnGroundHexTap(uv, skew, cell, turn, r), turn * gx, turn * gy).rgb;
}
// A layer read without repeat (hex tiling, Mikkelsen 2022): the plane is cut into hexagons, each takes the layer shifted and turned
// at random, and the three cells about a point are blended by how near it is to each, the brighter reading winning where they meet.
vec3 tnHex(sampler2D layer, vec2 uv, vec2 gx, vec2 gy, float strength, vec2 regularUv, vec2 phase, ivec3 block) {
${TN_GROUND_HEX_CELLS_GLSL}
    vec2 a = base + vec2(s, s), b = base + vec2(s, 1.0 - s), c = base + vec2(1.0 - s, s);
    vec3 c1 = tnHexTap(layer, regularUv, skewed - a, tnGroundHexCell(block, ivec2(a)), gx, gy);
    vec3 c2 = tnHexTap(layer, regularUv, skewed - b, tnGroundHexCell(block, ivec2(b)), gx, gy);
    vec3 c3 = tnHexTap(layer, regularUv, skewed - c, tnGroundHexCell(block, ivec2(c)), gx, gy);
    vec3 lum = vec3(tnLuma(c1), tnLuma(c2), tnLuma(c3));
${tnHexWeightsGLSL('lum')}
    return c1 * w.x + c2 * w.y + c3 * w.z;
}
vec3 tnRead(sampler2D layer, int i, vec2 p, float tile, float eye, vec2 gx, vec2 gy) {
    vec2 local = p / tile, dx = gx / tile, dy = gy / tile;
    vec2 uv = local + ${layerRepeatPhaseGlsl(4, 'Near', ['X', 'Z'])};
    vec2 nearFar = tnNearFar(eye, tile, u_antiTile);
    float hexBlend = tnHexBlend(nearFar.x);
    vec3 c;
    if (hexBlend > 0.0) {
        vec2 phase = ${groundHexPhase()};
        ivec3 block = ${groundHexBlock()};
        c = tnHex(layer, local, dx, dy, nearFar.x, uv, phase, block);
        if (hexBlend < 1.0) c = mix(textureGrad(layer, uv, dx, dy).rgb, c, hexBlend);
    } else c = textureGrad(layer, uv, dx, dy).rgb;
    if (nearFar.y > 0.0) {
        float big = tile * u_farScale;
        vec2 wide = p / big + ${layerRepeatPhaseGlsl(4, 'Wide', ['X', 'Z'])};
        c = mix(c, textureGrad(layer, wide + 0.21, gx / big, gy / big).rgb, nearFar.y);
    }
    return c;
}

${TERRAIN_JOIN_SAMPLE_GLSL}
void main() {
${SCENE_LOG_DEPTH_GLSL}
#ifdef MESH_NORMALS
    highp vec3 P = v_worldXYZ;
    highp vec3 N = normalize(v_worldNormal);
#else
    highp vec3 P = vec3(v_worldPos.x, 0.0, v_worldPos.y);
    highp vec3 N = vec3(0.0, 1.0, 0.0);
#endif
    // The layers, noise and area maps use the same patch frame on paged ground.
    highp vec3 Pw = P + u_renderOrigin.xyz;
    bool meshFrame = u_terrainPages <= 0.5 && u_groundMeshFrame > 0.5;
    vec3 repeatAt = u_terrainPages > 0.5
        ? vec3(P.x - u_terrainLayerFrame.x, P.y - u_terrainFrameOrigin.y, P.z - u_terrainLayerFrame.y) : (meshFrame ? P : Pw);
    vec2 localXZ = u_terrainPages > 0.5 ? repeatAt.xz : P.xz;
    // A paged ground reads its paint and its normal where the vertex said it lies in the page, filtered; off its area there is none.
    vec4 paint = v_color;
    vec3 overview = vec3(0.0);
    if (u_terrainPages > 0.5) {
        // Helper fragments on grazing triangles can extrapolate past the one-texel border.
        vec2 lo = v_color.zw, hi = lo + vec2((u_pageTexels + 2.0) / u_atlasTexels);
        vec2 pageUv = clamp(v_color.xy, lo, hi);
        paint = textureLod(u_paintPages, pageUv, 0.0);
        overview = tnOverviewSample(pageUv);
        if (overview.z > 0.0) paint = mix(paint, textureLod(u_paintPages, overview.xy, 0.0), overview.z);
        vec2 nxz = tnPageNormal(pageUv, lo, hi, overview);
        N = normalize(vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y));
    }
    float softness = groundEdgeSoftness(overview.z);
    // Ground normals turn across a pixel even in an orthographic view.
    float groundKernel = normalSpecularKernel(dFdx(N), dFdy(N));
    vec4 w = max(paint, vec4(0.0));
    // Each layer's say wanders by slow noise of its own, so where two meet the edge is ragged, not the paint's gradient.
    vec4 wander = vec4(tnBlendWander(repeatAt, u_tile0, 0, 3.0), tnBlendWander(repeatAt, u_tile1, 1, 11.0),
                       tnBlendWander(repeatAt, u_tile2, 2, 23.0), tnBlendWander(repeatAt, u_tile3, 3, 37.0));
    w *= mix(vec4(1.0), 0.35 + 1.3 * wander, u_blendNoise * (1.0 - softness));
    // Keep the strongest layer at one during sharpening so an even blend keeps its brightness.
    float peak = max(max(w.x, w.y), max(w.z, w.w));
    if (peak > 0.0) {
        w = pow(w / peak, vec4(mix(u_sharpness, 1.0, softness)));
        // Drop unsampled layers before normalising. Otherwise their missing height
        // carves a groove even between two identical, flat textures.
        w = mix(vec4(0.0), w, greaterThan(w, vec4(dot(w, vec4(1.0)) * 1e-3)));
        w /= dot(w, vec4(1.0));
    }

    // Only the layers the ground has are read, from gradients taken here, where every lane runs. Near the eye each is read a second time
    // and blended by slow noise of its own tile's scale, so no repeat is seen; far off, where a repeat is too small to see, it is not.
    vec3 dpx = dFdx(P), dpy = dFdy(P);
#ifdef ES_TERRAIN_WHITE_LAYERS
    // A skipped layer must still contribute zero to the relief and height blend.
    vec3 s0 = vec3(w.x > 1e-3 ? 1.0 : 0.0);
    vec3 s1 = vec3(w.y > 1e-3 ? 1.0 : 0.0);
    vec3 s2 = vec3(w.z > 1e-3 ? 1.0 : 0.0);
    vec3 s3 = vec3(w.w > 1e-3 ? 1.0 : 0.0);
#else
    float eye = u_camera.w > 0.5 ? length(P - u_camera.xyz) : 0.0;
    vec3 s0 = vec3(0.0), s1 = vec3(0.0), s2 = vec3(0.0), s3 = vec3(0.0);
    if (w.x > 1e-3) s0 = tnRead(u_layer0, 0, repeatAt.xz, u_tile0, eye, dpx.xz, dpy.xz);
    if (w.y > 1e-3) s1 = tnRead(u_layer1, 1, repeatAt.xz, u_tile1, eye, dpx.xz, dpy.xz);
    if (w.z > 1e-3) s2 = tnRead(u_layer2, 2, repeatAt.xz, u_tile2, eye, dpx.xz, dpy.xz);
    if (w.w > 1e-3) {
        // Rock is seen from three sides, in proportion to how the ground faces them, so a sheer face is not stretched; a side that
        // carries almost none of it is not read.
        vec3 axis = pow(abs(N), vec3(4.0));
        axis = tnProjectionWeights(axis / dot(axis, vec3(1.0)), false);
        s3 = tnRead(u_layer3, 3, repeatAt.xz, u_tile3, eye, dpx.xz, dpy.xz) * axis.y;
        vec3 rockUV = repeatAt / u_tile3 + vec3(u_groundNearX0.w, u_groundNearY0.w, u_groundNearZ0.w);
        float sideZ = meshFrame ? repeatAt.z / u_tile3 + u_groundMeshRockZ : rockUV.z;
        if (axis.x > 0.0) s3 += textureGrad(u_layer3, vec2(sideZ, rockUV.y), dpx.zy / u_tile3, dpy.zy / u_tile3).rgb * axis.x;
        if (axis.z > 0.0) s3 += textureGrad(u_layer3, rockUV.xy, dpx.xy / u_tile3, dpy.xy / u_tile3).rgb * axis.z;
    }
#endif
    // Then by relief: each layer stands as high as it is bright, and where two meet the higher one shows.
    vec4 heights = vec4(tnLuma(s0), tnLuma(s1), tnLuma(s2), tnLuma(s3));
    vec4 stand = heights + w * 1.5;
    float top = max(max(stand.x, stand.y), max(stand.z, stand.w)) - 0.35;
    vec4 hw = max(stand - top, vec4(0.0)) * step(vec4(1e-3), w);
    hw /= max(dot(hw, vec4(1.0)), 1e-4);
    w = mix(w, hw, u_heightBlend);

    // Apply each layer's world-anchored colour variation before mixing by the final paint weights.
    vec4 colourWeight = w;
    if (u_macroVariation != 0.0) {
        if (w.x > 1e-3) colourWeight.x *= tnMacroBrightness(repeatAt, u_tile0, 0);
        if (w.y > 1e-3) colourWeight.y *= tnMacroBrightness(repeatAt, u_tile1, 1);
        if (w.z > 1e-3) colourWeight.z *= tnMacroBrightness(repeatAt, u_tile2, 2);
        if (w.w > 1e-3) colourWeight.w *= tnMacroBrightness(repeatAt, u_tile3, 3);
    }
    vec3 albedo = s0 * u_tint0.rgb * colourWeight.x + s1 * u_tint1.rgb * colourWeight.y
                + s2 * u_tint2.rgb * colourWeight.z + s3 * u_tint3.rgb * colourWeight.w;
    float tile = max(dot(w, vec4(u_tile0, u_tile1, u_tile2, u_tile3)), 1e-4);

    // The relief, as a bump from the screen-space change of its height, faded out before it is finer than a pixel.
    float relief = dot(heights, w) * u_relief;
    float dhx = dFdx(relief), dhy = dFdy(relief);
    vec3 r1 = cross(dpy, N), r2 = cross(N, dpx);
    float det = dot(dpx, r1);
    vec3 surfGrad = sign(det) * (dhx * r1 + dhy * r2);
    float footprint = pixelFootprintMajorAxis(dpx, dpy);
    float fine = 1.0 - smoothstep(0.02, 0.2, footprint / tile);
    // Fade relief before the slope becomes a wall, where stretching would make a bright streak.
    float slopeFade = smoothstep(${LEGACY_RELIEF_STEEP_UP}, ${LEGACY_RELIEF_FULL_UP}, abs(normalize(cross(dpx, dpy)).y));
    if (abs(det) > 1e-12 && u_relief > 0.0 && slopeFade > 0.0) {
        N = normalize(abs(det) * N - surfGrad * (fine * slopeFade));
    }

    vec4 mapped = tnApplyAreaMaps(albedo, localXZ, dpx, dpy);
    albedo = tnBeds(mapped.rgb, Pw, N);
    // Wet at the water: darker, and smooth enough to shine.
    float wet = tnWetness(P.y);
    albedo *= mix(1.0, 0.55, wet);

    SurfaceExt ext = surfaceExtNone(N);
    TnHorizon horizon = tnHorizon(localXZ, dpx, dpy);
    ext.horizon = horizon.first; ext.horizonRest = horizon.rest;
    ext.horizonStrength = u_horizonShadow;
    vec3 viewDir = viewDirection(P);
    float roughness = viewFilteredRoughness(mix(u_roughness, 0.3, wet), min(viewSpecularKernel(viewDir) + groundKernel, 0.18));
    vec3 lit = applyLightingSurface(albedo, N, P, viewDir, 0.0, roughness, 0.5, mapped.a, ext);
    fragColor = vec4(tnBrush(lit, P.xz), 1.0);
#ifdef ES_GBUFFER
    fragSurface = vec4(packNormal(N), roughness, 0.75);
    fragAlbedo = vec4(albedo, 1.0);
#endif
}
#pragma end

#pragma fragment wgsl
${GROUND_NORMAL_DECODE_WGSL}
${BRUSH_WGSL}
${TERRAIN_AREA_MAP_WGSL}
${PIXEL_FOOTPRINT_WGSL}
${VIEW_SPECULAR_AA_WGSL}
${NORMAL_SPECULAR_AA_WGSL}
${TERRAIN_WETNESS_WGSL}
fn tnHash(p0 : vec2f) -> f32 {
    var p = fract(p0 * vec2f(0.1031, 0.1030));
    p = p + dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x);
}
${TN_PERIODIC_GROUND_NOISE_WGSL}
fn tnPick(v : vec4f, i : i32) -> f32 { return select(select(v.w, v.z, i == 2), select(v.y, v.x, i == 0), i < 2); }
fn tnBlendWander(localAt : vec3f, tile : f32, i : i32, seed : f32) -> f32 {
    return tnPeriodicGroundNoise(localAt.xz / (tile * ${legacyLayerBlendSpan}) + ${layerNoisePhase('u_groundBlend', 0, 4, true)} + seed);
}
fn tnMacroBrightness(localAt : vec3f, tile : f32, i : i32) -> f32 {
    let broad = ${layerMacroNoise(4, true)};
    return mix(1.0, 0.7 + 0.6 * broad, mc.u_macroVariation);
}
fn tnLuma(c : vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
${TN_HASH2_WGSL}
${TN_GROUND_HEX_WGSL}
${TN_PROJECTION_WEIGHTS_WGSL}
${TN_HEX_BLEND_WGSL}
${TN_NEAR_FAR_WGSL}
fn tnHexTap(layer : texture_2d<f32>, smp : sampler, uv : vec2f, skew : vec2f, cell : vec3i, gx : vec2f, gy : vec2f) -> vec3f {
    let r = tnHash2Cell(cell.xy);
    let a = r.x * 6.2831853 * mc.u_antiTileTurn;
    let turn = mat2x2f(cos(a), -sin(a), sin(a), cos(a));
    return textureSampleGrad(layer, smp, tnGroundHexTap(uv, skew, cell, turn, r), turn * gx, turn * gy).rgb;
}
fn tnHex(layer : texture_2d<f32>, smp : sampler, uv : vec2f, gx : vec2f, gy : vec2f, strength : f32, regularUv : vec2f, phase : vec2f, block : vec3i) -> vec3f {
${TN_GROUND_HEX_CELLS_WGSL}
    let a = base + vec2f(s, s);
    let b = base + vec2f(s, 1.0 - s);
    let c = base + vec2f(1.0 - s, s);
    let c1 = tnHexTap(layer, smp, regularUv, skewed - a, tnGroundHexCell(block, vec2i(a)), gx, gy);
    let c2 = tnHexTap(layer, smp, regularUv, skewed - b, tnGroundHexCell(block, vec2i(b)), gx, gy);
    let c3 = tnHexTap(layer, smp, regularUv, skewed - c, tnGroundHexCell(block, vec2i(c)), gx, gy);
    let lum = vec3f(tnLuma(c1), tnLuma(c2), tnLuma(c3));
${tnHexWeightsWGSL('lum')}
    return c1 * w.x + c2 * w.y + c3 * w.z;
}
fn tnRead(layer : texture_2d<f32>, smp : sampler, i : i32, p : vec2f, tile : f32, eye : f32, gx : vec2f, gy : vec2f) -> vec3f {
    let local = p / tile;
    let uv = local + vec2f(tnPick(mc.u_groundNearX0, i), tnPick(mc.u_groundNearZ0, i));
    let dx = gx / tile;
    let dy = gy / tile;
    let nearFar = tnNearFar(eye, tile, mc.u_antiTile);
    let hexBlend = tnHexBlend(nearFar.x);
    var c : vec3f;
    if (hexBlend > 0.0) {
        let phase = ${groundHexPhase(true)};
        let block = ${groundHexBlock(true)};
        c = tnHex(layer, smp, local, dx, dy, nearFar.x, uv, phase, block);
        if (hexBlend < 1.0) { c = mix(textureSampleGrad(layer, smp, uv, dx, dy).rgb, c, vec3f(hexBlend)); }
    } else { c = textureSampleGrad(layer, smp, uv, dx, dy).rgb; }
    if (nearFar.y > 0.0) {
        let big = tile * mc.u_farScale;
        let wide = p / big + vec2f(tnPick(mc.u_groundWideX0, i), tnPick(mc.u_groundWideZ0, i));
        c = mix(c, textureSampleGrad(layer, smp, wide + vec2f(0.21), gx / big, gy / big).rgb, vec3f(nearFar.y));
    }
    return c;
}

${SCENE_SURFACE_OUT_WGSL}
#ifdef ES_GBUFFER
${PACK_NORMAL_WGSL}
#endif

${TERRAIN_JOIN_SAMPLE_WGSL}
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
    var N = normalize(v.v_worldNormal);
#else
    let P = vec3f(v.v_worldPos.x, 0.0, v.v_worldPos.y);
    var N = vec3f(0.0, 1.0, 0.0);
#endif
    let Pw = P + frame.renderOrigin.xyz;
    let layerPosition = vec3f(P.x - mc.u_terrainLayerFrame.x, P.y - mc.u_terrainFrameOrigin.y, P.z - mc.u_terrainLayerFrame.y);
    let meshFrame = mc.u_terrainPages <= 0.5 && mc.u_groundMeshFrame > 0.5;
    let repeatAt = select(select(Pw, P, meshFrame), layerPosition, mc.u_terrainPages > 0.5);
    let localXZ = select(P.xz, layerPosition.xz, mc.u_terrainPages > 0.5);
    var paint = v.v_color;
    var overview = vec3f(0.0);
    if (mc.u_terrainPages > 0.5) {
        let lo = v.v_color.zw;
        let hi = lo + vec2f((mc.u_pageTexels + 2.0) / mc.u_atlasTexels);
        let pageUv = clamp(v.v_color.xy, lo, hi);
        paint = textureSampleLevel(u_paintPages, u_paintPages_s, pageUv, 0.0);
        overview = tnOverviewSample(pageUv);
        if (overview.z > 0.0) {
            paint = mix(paint, textureSampleLevel(u_paintPages, u_paintPages_s, overview.xy, 0.0), overview.z);
        }
        let dx = dpdx(pageUv) * mc.u_atlasTexels;
        let dy = dpdy(pageUv) * mc.u_atlasTexels;
        let diagonal = dx * dx + dy * dy;
        let skew = vec2f(diagonal.x - diagonal.y, 2.0 * (dx.x * dx.y + dy.x * dy.y));
        let spread = length(skew);
        let extent2 = 0.5 * (diagonal.x + diagonal.y + spread);
        let excess = min(extent2 - 1.0, spread);
        var axes = textureSampleLevel(u_heightPages, u_heightPages_s, pageUv, 0.0).ba;
        if (excess > 1e-4) {
            let major = vec2f(spread + abs(skew.x), skew.y);
            let axis = select(major, major.yx, skew.x < 0.0);
            let stepUv = axis * (sqrt(min(excess / 9.0, 6.25) / dot(axis, axis)) / mc.u_atlasTexels);
            let a = textureSampleLevel(u_heightPages, u_heightPages_s, clamp(pageUv - stepUv, lo, hi), 0.0).ba;
            let b = textureSampleLevel(u_heightPages, u_heightPages_s, clamp(pageUv + stepUv, lo, hi), 0.0).ba;
            axes = (a + b + axes) / 3.0;
        }
        let pageNormal = tnOverviewNormal(overview, decodeGroundNormalAxes(axes));
        N = normalize(vec3f(pageNormal.x, sqrt(max(1.0 - dot(pageNormal, pageNormal), 0.0)), pageNormal.y));
    }
    let softness = groundEdgeSoftness(overview.z);
    let groundKernel = normalSpecularKernel(dpdx(N), dpdy(N));
    var w = max(paint, vec4f(0.0));
    let wander = vec4f(tnBlendWander(repeatAt, mc.u_tile0, 0, 3.0), tnBlendWander(repeatAt, mc.u_tile1, 1, 11.0),
                        tnBlendWander(repeatAt, mc.u_tile2, 2, 23.0), tnBlendWander(repeatAt, mc.u_tile3, 3, 37.0));
    w = w * mix(vec4f(1.0), vec4f(0.35) + 1.3 * wander, vec4f(mc.u_blendNoise * (1.0 - softness)));
    let peak = max(max(w.x, w.y), max(w.z, w.w));
    if (peak > 0.0) {
        w = pow(w / peak, vec4f(mix(mc.u_sharpness, 1.0, softness)));
        w = select(vec4f(0.0), w, w > vec4f(dot(w, vec4f(1.0)) * 1e-3));
        w = w / dot(w, vec4f(1.0));
    }

    // Derivatives taken here, in uniform control flow; the layers are read only where the ground has them.
    let dpx = dpdx(P);
    let dpy = dpdy(P);
#ifdef ES_TERRAIN_WHITE_LAYERS
    // A skipped layer must still contribute zero to the relief and height blend.
    let s0 = vec3f(select(0.0, 1.0, w.x > 1e-3));
    let s1 = vec3f(select(0.0, 1.0, w.y > 1e-3));
    let s2 = vec3f(select(0.0, 1.0, w.z > 1e-3));
    let s3 = vec3f(select(0.0, 1.0, w.w > 1e-3));
#else
    var eye = 0.0;
    if (frame.camera.w > 0.5) { eye = length(P - frame.camera.xyz); }
    var s0 = vec3f(0.0);
    var s1 = vec3f(0.0);
    var s2 = vec3f(0.0);
    var s3 = vec3f(0.0);
    if (w.x > 1e-3) { s0 = tnRead(u_layer0, u_layer0_s, 0, repeatAt.xz, mc.u_tile0, eye, dpx.xz, dpy.xz); }
    if (w.y > 1e-3) { s1 = tnRead(u_layer1, u_layer1_s, 1, repeatAt.xz, mc.u_tile1, eye, dpx.xz, dpy.xz); }
    if (w.z > 1e-3) { s2 = tnRead(u_layer2, u_layer2_s, 2, repeatAt.xz, mc.u_tile2, eye, dpx.xz, dpy.xz); }
    if (w.w > 1e-3) {
        let axisWeight = pow(abs(N), vec3f(4.0));
        let axis = tnProjectionWeights(axisWeight / dot(axisWeight, vec3f(1.0)));
        s3 = tnRead(u_layer3, u_layer3_s, 3, repeatAt.xz, mc.u_tile3, eye, dpx.xz, dpy.xz) * axis.y;
        let rockUV = repeatAt / mc.u_tile3 + vec3f(mc.u_groundNearX0.w, mc.u_groundNearY0.w, mc.u_groundNearZ0.w);
        let sideZ = select(rockUV.z, repeatAt.z / mc.u_tile3 + mc.u_groundMeshRockZ, meshFrame);
        if (axis.x > 0.0) { s3 = s3 + textureSampleGrad(u_layer3, u_layer3_s, vec2f(sideZ, rockUV.y), dpx.zy / mc.u_tile3, dpy.zy / mc.u_tile3).rgb * axis.x; }
        if (axis.z > 0.0) { s3 = s3 + textureSampleGrad(u_layer3, u_layer3_s, rockUV.xy, dpx.xy / mc.u_tile3, dpy.xy / mc.u_tile3).rgb * axis.z; }
    }
#endif
    let heights = vec4f(tnLuma(s0), tnLuma(s1), tnLuma(s2), tnLuma(s3));
    let stand = heights + w * 1.5;
    let top = max(max(stand.x, stand.y), max(stand.z, stand.w)) - 0.35;
    var hw = max(stand - vec4f(top), vec4f(0.0)) * step(vec4f(1e-3), w);
    hw = hw / max(dot(hw, vec4f(1.0)), 1e-4);
    w = mix(w, hw, vec4f(mc.u_heightBlend));

    var colourWeight = w;
    if (mc.u_macroVariation != 0.0) {
        if (w.x > 1e-3) { colourWeight.x *= tnMacroBrightness(repeatAt, mc.u_tile0, 0); }
        if (w.y > 1e-3) { colourWeight.y *= tnMacroBrightness(repeatAt, mc.u_tile1, 1); }
        if (w.z > 1e-3) { colourWeight.z *= tnMacroBrightness(repeatAt, mc.u_tile2, 2); }
        if (w.w > 1e-3) { colourWeight.w *= tnMacroBrightness(repeatAt, mc.u_tile3, 3); }
    }
    var albedo = s0 * mc.u_tint0.rgb * colourWeight.x + s1 * mc.u_tint1.rgb * colourWeight.y
               + s2 * mc.u_tint2.rgb * colourWeight.z + s3 * mc.u_tint3.rgb * colourWeight.w;
    let tile = max(dot(w, vec4f(mc.u_tile0, mc.u_tile1, mc.u_tile2, mc.u_tile3)), 1e-4);

    let relief = dot(heights, w) * mc.u_relief;
    let dhx = dpdx(relief);
    let dhy = dpdy(relief);
    let r1 = cross(dpy, N);
    let r2 = cross(N, dpx);
    let det = dot(dpx, r1);
    let surfGrad = sign(det) * (dhx * r1 + dhy * r2);
    let footprint = pixelFootprintMajorAxis(dpx, dpy);
    let fine = 1.0 - smoothstep(0.02, 0.2, footprint / tile);
    var Ns = N;
    let slopeFade = smoothstep(${LEGACY_RELIEF_STEEP_UP}, ${LEGACY_RELIEF_FULL_UP}, abs(normalize(cross(dpx, dpy)).y));
    if (abs(det) > 1e-12 && mc.u_relief > 0.0 && slopeFade > 0.0) {
        Ns = normalize(abs(det) * N - surfGrad * (fine * slopeFade));
    }

    let mapped = tnApplyAreaMaps(albedo, localXZ, dpx, dpy);
    albedo = tnBeds(mapped.rgb, Pw, N);
    let wet = tnWetness(P.y);
    albedo = albedo * mix(1.0, 0.55, wet);

    var ext = surfaceExtNone(Ns);
    let horizon = tnHorizon(localXZ, dpx, dpy);
    ext.horizon = horizon.first;
    ext.horizonRest = horizon.rest;
    ext.horizonStrength = mc.u_horizonShadow;
    let viewDir = viewDirection(P);
    let roughness = viewFilteredRoughness(mix(mc.u_roughness, 0.3, wet), min(viewSpecularKernel(viewDir) + groundKernel, 0.18));
    let lit = tnBrush(applyLightingSurface(albedo, Ns, P, viewDir, 0.0, roughness, 0.5, mapped.a, ext), P.xz);
#if defined(ES_GBUFFER) || defined(ES_LOG_SCENE_DEPTH)
    var frag : FragOut;
    frag.color = vec4f(lit, 1.0);
#ifdef ES_GBUFFER
    frag.surface = vec4f(packNormal(Ns), roughness, 0.75);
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

export const TERRAIN_SHADER_TEMPLATE = makeBuiltinShaderTemplate('terrain', 'Terrain',
    'Four texture layers (grass, dirt, snow, rock) weighted by the Terrain component, tiled by world position.', TERRAIN);

// Ground painted by up to eight layers (layers.ts), each an albedo, a normal map and a mask (occlusion, roughness, height) in three
// texture arrays, their weights read from the Terrain's two paint atlases. Where layers meet the higher one shows; near the eye each is
// read without repeat; on a slope it is projected from the sides as well, so a cliff is not stretched.
/** The Terrain Layers shader's params: the bake shader declares the same, and takes the ground's material's values of them by name. */
const TERRAIN_LAYERS_PARAMS = `${layerParams({ sharpness: 1.6, heightBlend: 0.8, blendNoise: 0.5, antiTile: 0.6 })}${layerRepeatParams(8)}${groundHexParams}${layerBlendParams}${layerMacroParams}// The wide, slow variation in brightness laid over every layer so a big meadow is not one colour.
#pragma param u_macroVariation float default(0.25) range(0,1) ui(slider)
// How steep the ground must be (1 minus its normal's up) before the layers are also projected from the sides.
#pragma param u_triplanarFrom float default(0.15) range(0,1) ui(slider)
// A layer seen from the side is read by height, so its beds lie level and dead straight. u_strataWarp is how far they wander up and
// down along a wall, by slow noise u_strataSpan wide; 0 leaves them straight.
#pragma param u_strataWarp float default(0) range(0,100000) ui(slider) unit(length)
#pragma param u_strataSpan float default(${DEFAULT_STRATA_SPAN}) range(1,10000000) ui(slider) unit(length)
#pragma param u_strataPhase vec4 default(0,0,0,0) ui(hidden)
// The ground in pages, as the Terrain shader has them, with the paint of layers 5 to 8 in an atlas of its own.
#pragma param u_terrainPages float default(0) range(0,1) ui(slider)
#pragma param u_heightPages texture default(white) texel(data)
#pragma param u_paintPages texture default(white) texel(data)
#pragma param u_pairedPaint float default(0)
// How far ground close to stands out of its plane by its layers' height, in repeats of the layer (0.02 of a 4 m layer is 8 cm from its
// lowest to its highest). The mesh has to be fine enough to show it: a Terrain's Smooth with a Cell Size of a few centimetres.
#pragma param u_layerDisplace float default(0) range(0,0.1) ui(slider)
#pragma param u_atlasTexels float default(2048) range(1,16384) ui(slider)
#pragma param u_pageTexels float default(64) range(1,1024) ui(slider)
#pragma param u_patchCells float default(32) range(1,512) ui(slider)
#pragma param u_heightRange vec2 default(0,1)
#pragma param u_terrainPageRanges float default(0)
#pragma param u_terrainPageJoins float default(0) ui(hidden)
#pragma param u_lodRange0 float default(100) range(0,1000000) ui(slider)
#pragma param u_terrainLevels float default(16) range(1,${TERRAIN_LEVEL_ENCODING})
#pragma param u_terrainLodHeight float default(0)
#pragma param u_terrainOrigin vec4 default(0,0,0,0)
#pragma param u_terrainFrameOrigin vec4 default(0,0,0,0)
#pragma param u_terrainLayerFrame vec2 default(0,0) ui(hidden)
#pragma param u_terrainFrameEye vec2 default(0,0) ui(hidden)
#pragma param u_terrainEye vec4 default(0,0,0,0)
#pragma param u_terrainBounds vec4 default(-1000000000,-1000000000,1000000000,1000000000)
#pragma param u_terrainPatchBounds vec4 default(-1000000000,-1000000000,1000000000,1000000000) ui(hidden)
#pragma param u_terrainUnbounded float default(0)

`;

/** The params of the baked surface the Terrain Layers shader reads. Not the bake's: it draws into that atlas, and a texture drawn into
 *  and bound to be read in one pass is refused on WebGPU. */
const TERRAIN_SURFACE_PARAMS = `// The ground's surface baked into pages, a runtime virtual texture (the Terrain's virtualTexture writes these): the atlas, whether it is
// read, a page's side in texels and the pages to a row, and the atlas's width and height and the step to a page's second half (u).
#pragma param u_surfacePages texture default(black) texel(data)
#pragma param u_surfaceOn float default(0) range(0,1) ui(slider)
#pragma param u_surfaceTexels float default(256) range(1,4096) ui(slider)
#pragma param u_surfacePerRow float default(1) range(1,64) ui(slider)
// Atlas dimensions, the offset to the second half of a page, and the projection it was baked for (1 perspective).
#pragma param u_surfaceAtlas vec4 default(1,1,0,0)
#pragma param u_surfacePageProjection float default(0) ui(hidden)
// Smallest and largest packed layer repeat. Zero when no layers are packed yet.
#pragma param u_surfaceTileSpan vec2 default(0,0) ui(hidden)
// How far up ground must face (its normal's up) to use its baked page: below this limit the layers are drawn live.
// The page fades in over the next tenth of the normal's upward component.
#pragma param u_surfaceUp float default(0.65) range(0,1) ui(slider)
// The fewest texels of its page a pixel may be given and still be drawn from it: at 0.7, ground seen so close that a page would be
// spread over more pixels than it has texels is drawn from the layers, where a page reads blurred. 0 draws every page.
#pragma param u_surfaceSharp float default(0.7) range(0,2) ui(slider)
`;

// What the ground is at a point before it is lit (its colour, its normal with the layers' maps on it, its roughness and its occlusion),
// from its paint and the normal of its page: what Terrain Layers shades, and what the bake writes into a node's surface page.
const TERRAIN_GROUND_GLSL = `
${GROUND_NORMAL_ENCODE_GLSL}
${TN_PROJECTION_WEIGHTS_GLSL}
// Broad variation can lift a white layer as high as 1.3 before lighting.
const float TN_BAKED_ALBEDO_RANGE = 1.5;
struct TnGround { vec3 colour; vec3 N; float roughness; float ao; };
float tnSideProjection(vec3 N) {
    // Gentle ground reads the top plane alone.
    return smoothstep(u_triplanarFrom, u_triplanarFrom + 0.15, 1.0 - abs(N.y));
}
TnGround tnGround(vec3 localAt, vec3 N, vec4 paintA, vec4 paintB, vec3 dpx, vec3 dpy, float eye, vec3 toEye, float orthoFootprint, float overviewSoftness) {
    float side = tnSideProjection(N);
    vec3 planes = vec3(0.0, 1.0, 0.0);
    if (side > 0.0) {
        vec3 axis = pow(abs(N), vec3(4.0));
        planes = tnProjectionWeights(mix(planes, axis / dot(axis, vec3(1.0)), side), false);
    }
    // Rock beds vary by height on the side projections.
    float bedOffset = 0.0;
    if (u_strataWarp > 0.0 && u_strataSpan > 0.0 && (planes.x > 0.0 || planes.z > 0.0)) {
        float coarse = tnPeriodicGroundNoise(localAt.xz / u_strataSpan + u_strataPhase.xy + 41.0);
        float detail = tnPeriodicGroundNoise(localAt.xz / (u_strataSpan * ${STRATA_DETAIL_SCALE}) + u_strataPhase.zw + 7.0);
        bedOffset = (coarse * 0.65 + detail * 0.35 - 0.5) * 2.0 * u_strataWarp;
    }
    vec3 bed = vec3(0.0, bedOffset, 0.0);
    TnSurface layers = tnLayers(paintA, paintB, localAt + bed, dpx, dpy, N, planes, eye, toEye, orthoFootprint, overviewSoftness);
    TnGround g;
    g.colour = layers.albedo;
    g.N = normalize(N + layers.slope);
    g.roughness = layers.mask.g;
    g.ao = layers.mask.r;
    return g;
}
// A normal in two numbers 0 to 1, folded about the up axis (octahedral): ground faces up, so up gets the finer half of the steps.
vec2 tnOctEncode(vec3 n) {
    n /= abs(n.x) + abs(n.y) + abs(n.z);
    vec2 e = n.y >= 0.0 ? n.xz : (1.0 - abs(n.zx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.z >= 0.0 ? 1.0 : -1.0);
    return encodeGroundNormalAxes(e);
}
vec3 tnOctDecode(vec2 e) {
    e = decodeGroundNormalAxes(e);
    vec3 n = vec3(e.x, 1.0 - abs(e.x) - abs(e.y), e.y);
    if (n.y < 0.0) n.xz = (1.0 - abs(n.zx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.z >= 0.0 ? 1.0 : -1.0);
    return normalize(n);
}
`;

// Up to eight painted layers from texture arrays, height-blended, triplanar on slopes, without repeat near the eye.
// Baked nodes (virtualTexture) read their surface page instead.
const TERRAIN_LAYERS = `#pragma shader "Terrain Layers"
#pragma version 300 es
#pragma domain Lit
#pragma feature ES_MESH_FIRST
#pragma feature ES_LOG_SCENE_DEPTH
${TERRAIN_LAYERS_PARAMS}${TERRAIN_WETNESS_PARAMS}${TERRAIN_AREA_MAP_PARAMS}${TERRAIN_SURFACE_PARAMS}${BRUSH_PARAMS}
${terrainVertex(true)}#pragma fragment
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

${layerSurfaceGlsl(8)}
${TERRAIN_GROUND_GLSL}
${TERRAIN_AREA_MAP_GLSL}
${BRUSH_GLSL}
${PIXEL_FOOTPRINT_GLSL}
${VIEW_SPECULAR_AA_GLSL}
${NORMAL_SPECULAR_AA_GLSL}
${TERRAIN_WETNESS_GLSL}
${TERRAIN_JOIN_SAMPLE_GLSL}
${TERRAIN_LAYER_PAINT_GLSL}
// Albedo is packed with a square root for precision near black. Filter
// in linear light so a blend of dark and bright layers keeps its energy.
vec4 tnSurfaceAlbedoTap(ivec2 texel) {
    vec4 sampleValue = texelFetch(u_surfacePages, texel, 0);
    return vec4(sampleValue.rgb * sampleValue.rgb, sampleValue.a);
}

vec4 tnSurfaceAlbedo(vec2 pageTexel) {
    vec2 at = pageTexel - 0.5;
    ivec2 lo = ivec2(floor(at));
    ivec2 hi = min(lo + 1, ivec2(u_surfaceAtlas.xy) - 1);
    vec2 f = fract(at);
    vec4 bottom = mix(tnSurfaceAlbedoTap(lo), tnSurfaceAlbedoTap(ivec2(hi.x, lo.y)), f.x);
    vec4 top = mix(tnSurfaceAlbedoTap(ivec2(lo.x, hi.y)), tnSurfaceAlbedoTap(hi), f.x);
    return mix(bottom, top, f.y);
}

// Every packed layer can contribute to the page. Compare its distance-dependent tiling
// weights with the weights at the distance baked for the node. Accept nearby distances
// and matching ends of the blend without trading the rest of the page for live shading.
float tnCachedTilingWeight(float bakedEye, float liveEye) {
    float largest = u_surfaceTileSpan.y;
    if (largest > 0.0) {
        float fullWide = u_antiTile > 0.0 ? ${LAYER_HEX_BLEND_END}.0 : ${LAYER_WIDE_BLEND_END}.0;
        if (max(bakedEye, liveEye) <= u_surfaceTileSpan.x * ${LAYER_WIDE_BLEND_START}.0
            || min(bakedEye, liveEye) >= largest * fullWide) return 1.0;
    }
    float mismatch = 0.0;
    int count = largest > 0.0 && largest == u_surfaceTileSpan.x ? 1 : max(1, int(u_layerCount + 0.5));
    for (int layer = 0; layer < 8; layer++) {
        if (layer >= count) break;
        float tile = tnTile(layer);
        vec2 liveTiles = tnNearFar(liveEye, tile, u_antiTile);
        vec2 bakedTiles = tnNearFar(bakedEye, tile, u_antiTile);
        vec2 delta = abs(liveTiles - bakedTiles);
        float hexBlend = abs(tnHexBlend(liveTiles.x) - tnHexBlend(bakedTiles.x));
        mismatch = max(mismatch, max(delta.y, max(delta.x, hexBlend)));
        if (mismatch >= 0.10) return 0.0;
    }
    return 1.0 - smoothstep(0.015, 0.10, mismatch);
}
void main() {
${SCENE_LOG_DEPTH_GLSL}
#ifdef MESH_NORMALS
    highp vec3 P = v_worldXYZ;
    highp vec3 N = normalize(v_worldNormal);
#else
    highp vec3 P = vec3(v_worldPos.x, 0.0, v_worldPos.y);
    highp vec3 N = vec3(0.0, 1.0, 0.0);
#endif
    // The layers and area maps use the same patch frame on paged ground.
    highp vec3 Pw = P + u_renderOrigin.xyz;
    vec3 local = u_terrainPages > 0.5
        ? vec3(P.x - u_terrainLayerFrame.x, P.y - u_terrainFrameOrigin.y, P.z - u_terrainLayerFrame.y) : Pw;
    vec2 localXZ = u_terrainPages > 0.5 ? local.xz : P.xz;
    vec3 overview = vec3(0.0);
    if (u_terrainPages > 0.5) {
        // Layered terrain uses zw for its surface cache, so recover the normal
        // page from the atlas coordinates before bounding the side samples.
        float side = u_pageTexels + 3.0;
        vec2 lo = (floor(v_color.xy * u_atlasTexels / side) * side + 0.5) / u_atlasTexels;
        vec2 hi = lo + vec2((u_pageTexels + 2.0) / u_atlasTexels);
        vec2 pageUv = clamp(v_color.xy, lo, hi);
        overview = tnOverviewSample(pageUv);
        vec2 nxz = tnPageNormal(pageUv, lo, hi, overview);
        N = normalize(vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y));
    }
    // Use the same ground-normal footprint for live layers and cached pages.
    float groundKernel = normalSpecularKernel(dFdx(N), dFdy(N));
    // Gradients taken here, where every lane runs. Near the eye a layer is read without repeat, far off a wider tile is mixed in.
    vec3 dpx = dFdx(P), dpy = dFdy(P);
#ifdef MESH_NORMALS
    vec2 displacementSlope = vec2(0.0);
    if (u_terrainPages > 0.5 && u_layerDisplace > 0.0) {
        vec2 lift = vec2(dFdx(v_worldNormal.y), dFdy(v_worldNormal.y));
        vec2 jacobian = vec2(dpx.x * dpy.z, dpx.z * dpy.x);
        float det = jacobian.x - jacobian.y;
        // Invert the projected ground footprint. An edge-on triangle may have no usable footprint.
        if (abs(det) > max(dot(abs(jacobian), vec2(1e-5)), 1e-20)) {
            displacementSlope = vec2(dot(lift, vec2(dpy.z, -dpx.z)), dot(lift, vec2(-dpy.x, dpx.x))) / det;
        }
    }
#endif
    TnGround g;
    // A node whose surface is baked reads its page (v_color.zw, from the vertex hook), unless the ground is steep there: a page seen
    // from above stretches down a cliff, and the layers are read on the cliff's own planes instead.
    // The atlas may be shared by views. Only sample a page baked for this projection.
    bool perspective = u_camera.w > 0.5;
    // How many texels of its page each pixel covers, along the way the page is spread widest.
    float fadeStepsLeft = floor(v_color.z);
    float pageInfo = floor(v_color.w);
    bool bakedPerspective = u_surfacePageProjection > 0.5
        ? pageInfo >= ${TERRAIN_LEVEL_ENCODING}.0 : u_surfaceAtlas.w > 0.5;
    float surfaceLevel = mod(pageInfo, ${TERRAIN_LEVEL_ENCODING}.0);
    vec2 surfaceUV = vec2(v_color.z - fadeStepsLeft, v_color.w - pageInfo);
    vec2 pageTexel = surfaceUV * u_surfaceAtlas.xy;
    vec2 pageDx = dFdx(pageTexel), pageDy = dFdy(pageTexel);
    bool baked = u_surfaceOn > 0.5 && u_terrainPages > 0.5 && v_color.z >= 0.0 && N.y >= u_surfaceUp
        && perspective == bakedPerspective;
    // Baked normals follow the original slope. Fade to live shading as the mesh eases into the overview.
    float readyBlend = fadeStepsLeft > 0.0 ? 1.0 - fadeStepsLeft / ${SURFACE_FADE_STEPS}.0 : 1.0;
    float cacheBlend = readyBlend * (1.0 - overview.z);
    baked = baked && cacheBlend > 0.0;
    if (baked && u_terrainPageJoins > 0.5) {
        float surfaceSide = u_surfaceTexels + 2.0;
        vec2 surfaceAt = mod(pageTexel, vec2(surfaceSide)) - 1.0;
        vec2 surfaceFar = u_surfaceTexels - surfaceAt;
        vec2 edge = min(surfaceAt, surfaceFar);
        if (min(edge.x, edge.y) < 2.0) {
            float pageSide = u_pageTexels + 3.0;
            vec2 page = floor(v_color.xy * u_atlasTexels / pageSide) * pageSide + 1.0;
            vec4 clip = tnPageClip(page);
            // A baked texel can cover the whole last, shortened source interval.
            // Use live samples at that boundary and fade back into the cache.
            vec4 distance = mix(vec4(2.0), vec4(surfaceAt, surfaceFar),
                                bvec4(greaterThan(clip.xy, vec2(0.0)), lessThan(clip.zw, vec2(1.0))));
            cacheBlend *= smoothstep(1.0, 2.0, min(min(distance.x, distance.z), min(distance.y, distance.w)));
            baked = cacheBlend > 0.0;
        }
    }
    if (baked && u_surfaceUp > 0.0 && u_surfaceUp < 1.0) {
        cacheBlend *= smoothstep(u_surfaceUp, min(1.0, u_surfaceUp + 0.1), N.y);
        baked = cacheBlend > 0.0;
    }
    if (baked) {
        float major = pixelFootprintMajorAxis(vec3(pageDx, 0.0), vec3(pageDy, 0.0));
        // The atlas stores only a base level. Fade to the mip-filtered layers
        // as a pixel starts covering multiple texels, including grazing views.
        cacheBlend *= 1.0 - smoothstep(1.0, 2.0, major);
        if (u_surfaceSharp > 0.0 && cacheBlend > 0.0) {
            // The area is the product of both axes. Keep the live layers when
            // the shortest axis is below the requested density.
            float area = abs(pageDx.x * pageDy.y - pageDx.y * pageDy.x);
            float requiredArea = u_surfaceSharp * max(major, 1e-8);
            cacheBlend *= smoothstep(requiredArea, requiredArea * 1.25, area);
        }
        baked = cacheBlend > 0.0;
    }
    // Side projections sample by world height. Fade to the live layers before they
    // start so displaced strata stay aligned without an abrupt cache boundary.
    if (baked && u_layerDisplace > 0.0 && u_triplanarFrom < 1.0) {
        float topOnly = u_triplanarFrom - (1.0 - abs(N.y));
        cacheBlend *= smoothstep(0.0, clamp(u_triplanarFrom, 1e-6, 0.1), topOnly);
        baked = cacheBlend > 0.0;
    }
    vec3 eyeOffset = u_camera.xyz - P;
    float eyeDistance = perspective ? length(eyeOffset) : 0.0;
    if (baked && perspective) {
        float bakedEye = u_lodRange0 * exp2(surfaceLevel) * ${SURFACE_VIEW_DISTANCE_FRACTION};
        cacheBlend *= tnCachedTilingWeight(bakedEye, eyeDistance);
        baked = cacheBlend > 0.0;
    }
    vec3 viewDir = viewDirection(P);
    float reliefFacing = dot(viewDir, N);
    float orthoFootprint = !perspective && u_layerRelief > 0.0 ? pixelFootprintMajorAxis(dpx, dpy) : 0.0;
    // Layer parallax needs the direction to this view, which a baked page does not carry.
    if (baked && u_layerRelief > 0.0 && reliefFacing > 0.0) {
        vec4 count = vec4(u_layerCount + 0.5);
        vec4 tiles = max(u_tiles0 * step(vec4(1.0, 2.0, 3.0, 4.0), count),
                         u_tiles1 * step(vec4(5.0, 6.0, 7.0, 8.0), count));
        // With no painted layer, the material falls back to the first layer.
        float tile = max(u_tiles0.x, max(max(tiles.x, tiles.y), max(tiles.z, tiles.w)));
        if (perspective) {
            float reliefRange = tile * ${LAYER_RELIEF_FADE_END}.0;
            // Fade to the cache only once relief is gone, over two more tile repeats.
            float cacheRange = reliefRange + 2.0 * tile;
            cacheBlend *= smoothstep(reliefRange * reliefRange, cacheRange * cacheRange, dot(eyeOffset, eyeOffset));
        } else if (orthoFootprint > 0.0) {
            float lean = length((viewDir - N * reliefFacing).xz) / max(reliefFacing, 0.35);
            float pixels = lean * u_layerRelief * tile / orthoFootprint;
            // Move to live layers before any parallax becomes visible.
            cacheBlend *= 1.0 - smoothstep(0.25, ${LAYER_RELIEF_MIN_PIXELS}, pixels);
        }
        baked = cacheBlend > 0.0;
    }
    if (baked) {
        // A multisampled edge can shade a covered sample using attributes extrapolated to an
        // uncovered pixel centre. Use the live layers when that footprint can cross a page
        // border, where the atlas would otherwise filter across unrelated squares.
        float side = u_surfaceTexels + 2.0;
        vec2 texelInPage = mod(pageTexel, vec2(side));
        vec2 edge = min(texelInPage, side - texelInPage);
        vec2 radius = 0.5 * (abs(pageDx) + abs(pageDy));
        baked = all(greaterThanEqual(edge, max(vec2(0.5), radius)));
    }
    if (baked) {
        vec4 b = textureLod(u_surfacePages, surfaceUV + vec2(u_surfaceAtlas.z, 0.0), 0.0);
        // A texel beyond the atlas range marks its bilinear footprint for live shading.
        baked = b.a >= 1.0;
        if (baked) {
            vec4 a = tnSurfaceAlbedo(pageTexel);
            g.colour = a.rgb * TN_BAKED_ALBEDO_RANGE;
            g.roughness = a.a;
            g.N = tnOctDecode(b.xy);
            g.ao = b.z;
        }
    }
    if (!baked || cacheBlend < 1.0) {
        // The baked page already includes the paint; only the live layers need its weights.
        TnPaint paint = TnPaint(v_color, vec4(0.0));
        if (u_terrainPages > 0.5) paint = tnLayerPaint(v_color.xy, overview);
        TnGround live = tnGround(local, N, paint.a, paint.b, dpx, dpy, eyeDistance,
                                 viewDir, orthoFootprint, groundEdgeSoftness(overview.z));
        if (baked) {
            g.colour = mix(live.colour, g.colour, cacheBlend);
            g.N = normalize(mix(live.N, g.N, cacheBlend));
            g.roughness = mix(live.roughness, g.roughness, cacheBlend);
            g.ao = mix(live.ao, g.ao, cacheBlend);
        } else {
            g = live;
        }
    }
#ifdef MESH_NORMALS
    // A vertical offset shears the ground normal by its horizontal gradient. Apply it
    // to the chosen normal so both cached and live detail follow the displaced mesh.
    if (u_terrainPages > 0.5 && u_layerDisplace > 0.0) {
        g.N = normalize(g.N - g.N.y * vec3(displacementSlope.x, 0.0, displacementSlope.y));
    }
#endif
    // Area maps use the frame's gradients even when the material layers came from a cached page.
    vec4 mapped = tnApplyAreaMaps(g.colour, localXZ, dpx, dpy);
    g.colour = tnBeds(mapped.rgb, Pw, g.N);
    g.ao *= mapped.a;
    // The waterline follows the rendered surface, including displacement and LOD morphing.
    // Apply it after choosing the surface so cached and live ground use the same height.
    float wet = tnWetness(P.y);
    g.colour *= mix(1.0, 0.55, wet);
    g.roughness = viewFilteredRoughness(mix(g.roughness, 0.3, wet), min(viewSpecularKernel(viewDir) + groundKernel, 0.18));
    SurfaceExt ext = surfaceExtNone(g.N);
    TnHorizon horizon = tnHorizon(localXZ, dpx, dpy);
    ext.horizon = horizon.first; ext.horizonRest = horizon.rest;
    ext.horizonStrength = u_horizonShadow;
    vec3 lit = applyLightingSurface(g.colour, g.N, P, viewDir, 0.0, g.roughness, 0.5, g.ao, ext);
    fragColor = vec4(tnBrush(lit, P.xz), 1.0);
#ifdef ES_GBUFFER
    fragSurface = vec4(packNormal(g.N), g.roughness, 0.75);
    fragAlbedo = vec4(g.colour, 1.0);
#endif
}
#pragma end

`;

// Bakes a node's unlit surface into its page with the ground's own material. u_bakeA: corner, size, half.
// u_bakeB: page corner, view distance (0 orthographic), side. One texel of border.
const TERRAIN_SURFACE_BAKE = `#pragma shader "Terrain Surface Bake"
#pragma version 300 es
#pragma domain PostProcess
${TERRAIN_LAYERS_PARAMS}#pragma param u_paintPages2 texture default(black) texel(data)
#pragma param u_bakeA vec4 default(0,0,1,0)
#pragma param u_bakeB vec4 default(0,0,0,256)

#pragma fragment
precision highp float;
precision highp sampler2DArray;

in vec2 v_texCoord;
out vec4 fragColor;

${layerSurfaceGlsl(8, true)}
${TERRAIN_GROUND_GLSL}
${TERRAIN_PAGE_HEIGHT_GLSL}
void main() {
    float side = u_bakeB.w;
    // Use the whole page for the visible part of the node. Border texels extend that same sampling interval.
    vec2 surfaceUV = (v_texCoord * (side + 2.0) - 1.0) / side;
    vec4 bounds = tnPatchBounds(u_bakeA.xy, u_bakeA.z);
    vec2 low = bounds.xy, high = bounds.zw;
    vec2 t = mix(max(low, vec2(0.0)), min(high, vec2(1.0)), surfaceUV);
    vec2 texel = u_bakeB.xy + 1.5 + tnPageSampleOffset(clamp(t, low, high), low, high, u_pageTexels);
    vec2 uv = texel / u_atlasTexels;
    vec2 lp = u_bakeA.xy + t * u_bakeA.z;
    float height = tnPageHeight(texel, tnPageRange(u_bakeB.xy));
    vec3 local = vec3(lp.x, height, lp.y);
    vec2 nxz = decodeGroundNormalAxes(textureLod(u_heightPages, uv, 0.0).ba);
    vec3 N = normalize(vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y));
    vec2 paintUV = uv;
    vec4 paintB;
    if (u_pairedPaint > 0.5) {
        paintUV.y *= 0.5;
        paintB = textureLod(u_paintPages, paintUV + vec2(0.0, 0.5), 0.0);
    } else {
        // Authored materials with separate weight maps can use the same bake.
        paintB = textureLod(u_paintPages2, uv, 0.0);
    }
    vec4 paintA = textureLod(u_paintPages, paintUV, 0.0);
    // Use the request's distance even if the live terrain changes LOD range before this draw.
    TnGround g = tnGround(local, N, paintA, paintB, dFdx(local), dFdy(local), u_bakeB.z, vec3(0.0), 0.0, 0.0);
    // The square root retains dark steps in eight bits. Mark colours the atlas cannot represent for live shading.
    if (u_bakeA.w < 0.5) {
        fragColor = vec4(sqrt(clamp(g.colour / TN_BAKED_ALBEDO_RANGE, 0.0, 1.0)), g.roughness);
    } else {
        bool fits = all(greaterThanEqual(g.colour, vec3(0.0))) && all(lessThanEqual(g.colour, vec3(TN_BAKED_ALBEDO_RANGE)));
        fragColor = vec4(tnOctEncode(g.N), g.ao, fits ? 1.0 : 0.0);
    }
}
#pragma end

`;

export const TERRAIN_LAYERS_SHADER_TEMPLATE = makeBuiltinShaderTemplate('terrain-layers', 'Terrain Layers',
    'Up to eight terrain layers (albedo, normal and mask arrays) weighted by the Terrain component, blended by height, projected on slopes.',
    TERRAIN_LAYERS);

export const TERRAIN_SURFACE_BAKE_SHADER_TEMPLATE = makeBuiltinShaderTemplate('terrain-surface-bake', 'Terrain Surface Bake',
    'What Terrain Layers makes of a node of ground before lighting it, drawn into the node\'s page of a runtime virtual texture.',
    TERRAIN_SURFACE_BAKE);
