// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  planetShader.ts
 * @brief The Planet built-in shader: ground on a sphere, from the pages of its quadtree nodes, painted by four layer colours.
 *
 * Every node is the one shared patch (terrain/patch.ts) as flat ground is, and its instance says which node it is: the tint holds the page's corner in the
 * atlas (x and y), the depth below the root and the face (z: depth + 1 + 16 * face), and the node's place on its face (w: ix * 2048 + iz + 1, exact in a float for up to eleven levels
 * a side). The model is the node's box in the planet's space, which is only what culling reads. The vertex stage works the point out from that: the direction
 * on the cube face, pushed out to the radius plus the page's height; it hands the fragment stage the page and the face to find its normal and paint by.
 */
import { makeBuiltinShaderTemplate } from '../render/builtinShaders';
import { ORTHOGRAPHIC_LOD_DISTANCE_GLSL } from '../render/lodDistance';
import { layerParams, layerRepeatParams, layerSurfaceGlsl, TN_PROJECTION_WEIGHTS_GLSL } from './layerSurfaceShader';
import { GROUND_NORMAL_DECODE_GLSL } from './groundNormal';
import { PAGE_HEIGHT_GLSL } from './pageHeightShader';
import { LOD_MORPH_GLSL } from './lodMorphShader';
import { GROUND_EDGE_BAND_GLSL } from './groundEdgeBand';
import { PLANET_JOIN_CONTINUE_END, PLANET_JOIN_CONTINUE_START } from './planetPageJoins';
import { FACES, MAX_PLANET_TREE_LEVELS } from './sphere';
import { NORMAL_SPECULAR_AA_GLSL, PACK_NORMAL_GLSL, SCENE_LOG_DEPTH_GLSL, VIEW_SPECULAR_AA_GLSL } from '../render/shaderLib';

export const PLANET_MACRO_HASH_SCALE = [0.1031, 0.1030, 0.0973] as const;
export const PLANET_MACRO_FINE_SCALE = 4.1;
export const PLANET_MACRO_FINE_OFFSET = 7;

// Use the same cube axes for page sampling on the CPU and rendering on the GPU.
function faceAxisGlsl(name: string, axis: keyof typeof FACES[number]): string {
    const vector = (values: readonly number[]) => `vec3(${values.map(value => value.toFixed(1)).join(', ')})`;
    const branches = FACES.slice(0, -1).map((face, i) => `    if (f == ${i}) return ${vector(face[axis])};`);
    return `vec3 ${name}(int f) {
${branches.join('\n')}
    return ${vector(FACES[FACES.length - 1]![axis])};
}`;
}

const PN_A_GLSL = faceAxisGlsl('pnA', 'a');
const PN_B_GLSL = faceAxisGlsl('pnB', 'b');
const PN_ANCHOR_PARAMS = FACES.map((_, face) => `#pragma param u_planetAnchorFace${face} vec4 default(0,0,0,0) ui(hidden)`).join('\n');
const PN_ANCHOR_FACE_GLSL = `vec4 pnAnchorFace(int face) {
${FACES.slice(0, -1).map((_, i) => `    if (face == ${i}) return u_planetAnchorFace${i};`).join('\n')}
    return u_planetAnchorFace${FACES.length - 1};
}`;

// The return trip for the frame that planetPages.ts encodes into its height atlas.
const PN_SURFACE_NORMAL_GLSL = `vec3 pnSurfaceNormal(vec3 a, vec3 up, vec2 tangent) {
    vec3 eu = normalize(a - up * dot(a, up));
    vec3 ev = cross(up, eu);
    float radial = sqrt(max(1.0 - dot(tangent, tangent), 0.0));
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
#pragma param u_planetMacroCoarseUv vec4 default(0,0,0,0) ui(hidden)
#pragma param u_planetMacroCoarseHash vec4 default(0,0,0,0) ui(hidden)
#pragma param u_planetMacroFineUv vec4 default(0,0,0,0) ui(hidden)
#pragma param u_planetMacroFineHash vec4 default(0,0,0,0) ui(hidden)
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
#pragma param u_planetPageJoins float default(0)
#pragma param u_atlasTexels float default(2048) range(1,16384) ui(slider)
#pragma param u_pageTexels float default(64) range(1,1024) ui(slider)
#pragma param u_patchCells float default(32) range(1,512) ui(slider)
#pragma param u_planetRadius float default(4000) range(1,100000000) ui(slider)
#pragma param u_planetLevels float default(8) range(1,${MAX_PLANET_TREE_LEVELS}) ui(slider)
#pragma param u_heightRange vec2 default(0,1)
#pragma param u_lodRange0 float default(100) range(0,1000000) ui(slider)
#pragma param u_terrainLodRadius float default(0)
#pragma param u_planetCenter vec4 default(0,0,0,0)
#pragma param u_terrainEye vec4 default(0,0,0,0)
#pragma param u_planetAnchor vec4 default(0,0,0,0) ui(hidden)
#pragma param u_planetAnchorPosition vec4 default(0,0,0,0) ui(hidden)
${PN_ANCHOR_PARAMS}
// Fraction of each repeat between the planet centre and the draw origin, packed by layer.
${layerRepeatParams(4)}

#pragma feature ES_VERTEX_WORLD_POSITION

#pragma vertexoffset
${faceAxisGlsl('pnN', 'normal')}
${PN_A_GLSL}
${PN_B_GLSL}
const float PN_QUARTER_PI = 0.78539816;
// The direction from the planet's centre to the point (u, v) of a face: the cube point, its coordinates spread by tangent, normalised.
vec3 pnDirection(vec3 faceNormal, vec3 axisU, vec3 axisV, float u, float v) {
    return normalize(faceNormal + tan(u * PN_QUARTER_PI) * axisU + tan(v * PN_QUARTER_PI) * axisV);
}
${GROUND_NORMAL_DECODE_GLSL}
${PN_SURFACE_NORMAL_GLSL}
// The node's page: its height decoded texel by texel and blended (a filtered pair of bytes is no number).
${PAGE_HEIGHT_GLSL}
${LOD_MORPH_GLSL}
float pnPageHeight(vec2 texel) {
    return u_heightRange.x + samplePageHeight(texel) * u_heightRange.y;
}
float pnEdgeGrid(float cell, float morphed, float mode, float direction) {
    if (mode < 0.5) return morphed;
    if (mode < 1.5) return cell;
    float stepSize = min(exp2(mode - 1.0), u_patchCells);
    float group = cell / stepSize;
    return (direction < 0.0 ? floor(group) : ceil(group)) * stepSize;
}
${PN_ANCHOR_FACE_GLSL}
vec3 pnShell(int face, vec3 faceNormal, vec3 axisU, vec3 axisV, vec2 corner, vec2 offset, vec2 slope, vec3 dir, float cubeLength) {
    vec3 shell = u_planetCenter.xyz + dir * u_planetRadius;
    if (u_planetAnchor.w < 0.5) return shell;
    vec3 anchor = u_planetAnchor.xyz;
    float projection = dot(anchor, faceNormal);
    if (projection <= 0.5) return shell;

    // Subtract face coordinates before adding the vertex offset. The angular
    // difference then retains the bits that would be lost by adding it first.
    vec4 base = pnAnchorFace(face);
    vec2 deltaUV = (corner - base.xy) + (offset - base.zw);
    // Away from the anchor the unshifted sphere has enough precision. Limit
    // the tangent subtraction to angles well clear of its singularities.
    float faceDistance = max(abs(deltaUV.x), abs(deltaUV.y));
    if (faceDistance >= 0.5) return shell;
    float anchorLength = 1.0 / projection;
    vec2 anchorSlope = vec2(dot(anchor, axisU), dot(anchor, axisV)) * anchorLength;
    vec2 deltaSlope = tan(deltaUV * PN_QUARTER_PI) * (1.0 + slope * anchorSlope);
    vec3 deltaCube = deltaSlope.x * axisU + deltaSlope.y * axisV;

    // Difference of the two normalized cube directions, with their length
    // difference evaluated as a difference of squares to avoid cancellation.
    float deltaLength = dot(2.0 * anchor * anchorLength + deltaCube, deltaCube) / (cubeLength + anchorLength);
    vec3 delta = (deltaCube - anchor * deltaLength) * (u_planetRadius / cubeLength);
    return mix(u_planetAnchorPosition.xyz + delta, shell, smoothstep(0.25, 0.5, faceDistance));
}
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    if (u_planetPages < 0.5) return;
    vec4 tint = esInstanceTint();
    mat4 model = esInstanceModel();
    vec3 boxSize = vec3(max(model[0][0], 1e-6), max(model[1][1], 1e-6), max(model[2][2], 1e-6));
    float node = mod(tint.z - 1.0, 128.0);
    float edges = floor((tint.z - 1.0) / 128.0);
    float face = floor(node / 16.0);
    float depth = node - face * 16.0;
    float level = u_planetLevels - 1.0 - depth;
    float at = tint.w - 1.0;
    float ix = floor(at / 2048.0);
    float iz = at - ix * 2048.0;
    float span = 2.0 / exp2(depth);
    float u0 = -1.0 + ix * span, v0 = -1.0 + iz * span;
    int f = int(face + 0.5);
    vec3 faceNormal = pnN(f), axisU = pnA(f), axisV = pnB(f);
    // The tint holds the page's corner plus half a texel (so it is never zero); its first sample is one texel in, past the border.
    vec2 page = tint.xy * u_atlasTexels + 0.5;
    // Toward the end of its level's range a vertex slides onto the grid of the level above, so where two levels meet they share an edge.
    vec2 originalTexel = page + uv * u_pageTexels + 0.5;
    float h0 = pnPageHeight(originalTexel);
    // Selection measures the reference shell rather than the vertex's actual height.
    vec3 p0 = pnDirection(faceNormal, axisU, axisV, u0 + uv.x * span, v0 + uv.y * span) * u_terrainLodRadius;
    float k = groundLodMorph(level, u_planetLevels, u_lodRange0, distance(u_terrainEye.xyz, p0));
    // Across cube faces the same world axis may run in opposite UV directions.
    // Collapse toward its negative end on both faces so their shared vertices follow the same path.
    vec2 snapDirection = -vec2(dot(axisU, vec3(1.0)), dot(axisV, vec3(1.0)));
    vec2 grid = uv * u_patchCells;
    vec2 g = groundLodGrid(grid, snapDirection, k);
    // The coarse side stays on its own grid while the fine side collapses to it, even if
    // the distance would start morphing the coarse side or leaves the fine side unmorphed.
    if (uv.x == 0.0) g.y = pnEdgeGrid(grid.y, g.y, mod(edges, 8.0), snapDirection.y);
    if (uv.x == 1.0) g.y = pnEdgeGrid(grid.y, g.y, mod(floor(edges / 8.0), 8.0), snapDirection.y);
    if (uv.y == 0.0) g.x = pnEdgeGrid(grid.x, g.x, mod(floor(edges / 64.0), 8.0), snapDirection.x);
    if (uv.y == 1.0) g.x = pnEdgeGrid(grid.x, g.x, floor(edges / 512.0), snapDirection.x);
    vec2 q = g / u_patchCells;
    vec2 texel = page + q * u_pageTexels + 0.5;
    float h = h0;
    if (any(notEqual(texel, originalTexel))) h = pnPageHeight(texel);
    vec2 corner = vec2(u0, v0);
    vec2 offset = q * span;
    vec2 slope = tan((corner + offset) * PN_QUARTER_PI);
    vec3 cube = faceNormal + slope.x * axisU + slope.y * axisV;
    float cubeLength = length(cube);
    vec3 dir = cube / cubeLength;
    vec3 shell = pnShell(f, faceNormal, axisU, axisV, corner, offset, slope, dir, cubeLength);
    vec3 relief = dir * h;
    // Adjacent patches have different culling boxes. Keep their edge vertices in the same space.
#ifdef ES_VERTEX_WORLD_POSITION
    es_vertexWorldPosition = vec4(shell + relief, 1.0);
#else
    local = ((shell - model[3].xyz) + relief) / boxSize;
#endif
    vec2 nxz = decodeGroundNormalAxes(textureLod(u_heightPages, texel / u_atlasTexels, 0.0).ba);
    vec3 n = pnSurfaceNormal(axisU, dir, nxz);
    // The normal goes through the inverse transpose of the node's scale: put in what comes out as n.
    localNormal = n * boxSize;
    // Carry height separately so subtracting large radii cannot round away the horizon dip.
    es_vertexColor = vec4(texel / u_atlasTexels, face + 8.0 * edges, h - u_heightRange.x) / tint;
}
#pragma end

#pragma fragment
precision highp float;
precision highp sampler2DArray;

${VIEW_SPECULAR_AA_GLSL}
${NORMAL_SPECULAR_AA_GLSL}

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
${layerSurfaceGlsl(4)}
${TN_PROJECTION_WEIGHTS_GLSL}
${ORTHOGRAPHIC_LOD_DISTANCE_GLSL}
${GROUND_EDGE_BAND_GLSL}
float pnBlendPageEdge(vec2 uv, vec3 up, uint edges, inout vec4 paint, inout vec3 normal) {
    const uint coarseMask = 6u | (6u << 3u) | (6u << 6u) | (6u << 9u);
    if (u_planetPageJoins < 0.5 || (edges & coarseMask) == 0u) return 0.0;
    vec2 texel = uv * u_atlasTexels;
    float side = u_pageTexels + 3.0;
    vec2 page = floor(texel / side);
    vec2 at = clamp((texel - page * side - 1.5) / u_pageTexels, 0.0, 1.0);
    vec2 grid = at * u_patchCells;
    vec2 band = groundEdgeBand(grid, u_patchCells);
    int nearest = int(band.x);
    int perpendicular = nearest < 2 ? 2 + int(at.y > 0.5) : int(at.x > 0.5);
    uint nearestMode = (edges >> uint(nearest * 3)) & 7u;
    int edge = nearestMode >= 2u ? nearest : perpendicular;
    uint mode = (edges >> uint(edge * 3)) & 7u;
    if (mode < 2u) return 0.0;
    float distance = edge < 2 ? min(grid.x, u_patchCells - grid.x) : min(grid.y, u_patchCells - grid.y);
    float weight = edge == nearest ? band.y : 0.0;
    int beside = edge == nearest ? perpendicular : nearest;
    bool sameLevelBeside = ((edges >> uint(beside * 3)) & 7u) == 0u;
    if (distance >= 4.0 || (weight <= 0.0 && !sameLevelBeside)) return 0.0;
    int perRow = int(floor(u_atlasTexels / side)), width = int(u_atlasTexels);
    int index = (int(page.y) * perRow + int(page.x)) * 4 + edge;
    ivec2 recordAt = ivec2(index % width, int(u_planetPageJoins) + index / width);
    ivec4 record = ivec4(round(texelFetch(u_heightPages, recordAt, 0) * 255.0));
    int delta = (record.z >> 3) & 7;
    if (delta == 0) return 0.0;
    int adjacentEdge = record.z & 3;
    float t = edge < 2 ? at.y : at.x;
    int continuation = t > 0.5 ? ${PLANET_JOIN_CONTINUE_END} : ${PLANET_JOIN_CONTINUE_START};
    if ((record.z & continuation) != 0) weight = 1.0 - smoothstep(0.0, 4.0, distance);
    if (weight <= 0.0) return 0.0;
    if ((record.z & 4) != 0) t = 1.0 - t;
    t = (float(record.w & 31) + t) / exp2(float(delta));
    vec2 coarseAt = adjacentEdge < 2 ? vec2(float(adjacentEdge), t) : vec2(t, float(adjacentEdge - 2));
    int slot = record.x | (record.y << 8);
    vec2 coarse = (vec2(slot % perRow, slot / perRow) * side + 1.5 + coarseAt * u_pageTexels) / u_atlasTexels;
    paint = mix(paint, textureLod(u_paintPages, coarse, 0.0), weight);
    vec2 coarseAxes = decodeGroundNormalAxes(textureLod(u_heightPages, coarse, 0.0).ba);
    normal = normalize(mix(normal, pnSurfaceNormal(pnA(record.w >> 5), up, coarseAxes), weight));
    return groundEdgeSoftness(weight);
}
// Value noise in three dimensions: a planet has no plane to lay a flat noise on.
float pnHash(vec3 p, vec3 hashPhase) {
    p = fract(p * vec3(${PLANET_MACRO_HASH_SCALE.join(', ')}) + hashPhase);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
}
float pnNoise(vec3 p, vec3 hashPhase) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(mix(pnHash(i, hashPhase), pnHash(i + vec3(1, 0, 0), hashPhase), f.x),
        mix(pnHash(i + vec3(0, 1, 0), hashPhase), pnHash(i + vec3(1, 1, 0), hashPhase), f.x), f.y);
    float b = mix(mix(pnHash(i + vec3(0, 0, 1), hashPhase), pnHash(i + vec3(1, 0, 1), hashPhase), f.x),
        mix(pnHash(i + vec3(0, 1, 1), hashPhase), pnHash(i + vec3(1, 1, 1), hashPhase), f.x), f.y);
    return mix(a, b, f.z);
}

vec3 pnPaintTint(vec4 paint, float softness) {
    vec4 w = max(paint, vec4(0.0));
    float peak = max(max(w.x, w.y), max(w.z, w.w));
    // Match the layer sampler's first-layer fallback when no paint reaches this point.
    if (peak <= 0.0) return u_tint0.rgb;
    w = pow(w / peak, vec4(mix(u_sharpness, 1.0, softness)));
    w /= dot(w, vec4(1.0));
    return u_tint0.rgb * w.x + u_tint1.rgb * w.y + u_tint2.rgb * w.z + u_tint3.rgb * w.w;
}

void main() {
#ifdef MESH_NORMALS
    highp vec3 P = v_worldXYZ;
#else
    highp vec3 P = vec3(v_worldPos.x, 0.0, v_worldPos.y);
#endif
    vec3 viewDir = viewDirection(P);
    float specularKernel = viewSpecularKernel(viewDir);
${SCENE_LOG_DEPTH_GLSL}
    vec3 up = normalize(P - u_planetCenter.xyz);
    uint faceEdges = uint(round(v_color.z));
    int f = int(faceEdges & 7u);
    vec4 paint = texture(u_paintPages, v_color.xy);
    vec2 nxz = decodeGroundNormalAxes(texture(u_heightPages, v_color.xy).ba);
    vec3 N = pnSurfaceNormal(pnA(f), up, nxz);
    float softness = pnBlendPageEdge(v_color.xy, up, faceEdges >> 3u, paint, N);
    // A parallel camera has a constant view direction, but a curved surface still turns across the pixel.
    specularKernel = min(specularKernel + normalSpecularKernel(dFdx(N), dFdy(N)), 0.18);

    vec3 albedo;
    vec3 rel = P - u_planetCenter.xyz;
    float open = 1.0;
    float roughness = u_roughness;
    if (u_layerCount > 0.5) {
        // Each layer on the three planes of the world's axes, those the ground faces by how much it does.
        vec3 axis = pow(abs(N), vec3(6.0));
        axis = tnProjectionWeights(axis / dot(axis, vec3(1.0)), true);
        // Mesh LOD uses the shared terrain eye. Texture detail follows the view drawing this fragment.
        float eye = u_camera.w > 0.5 ? length(u_camera.xyz - P) : orthographicLodDistance(u_projection);
        TnSurface layers = tnLayers(paint, vec4(0.0), rel, P, dFdx(P), dFdy(P), N, axis, eye, vec3(0.0), 0.0, softness);
        albedo = layers.albedo;
        if (u_tintLayers != 0.0) albedo = mix(albedo, albedo * pnPaintTint(paint, softness), u_tintLayers);
        N = normalize(N + layers.slope);
        open = layers.mask.r;
        roughness = layers.mask.g;
    } else albedo = pnPaintTint(paint, softness);
    if (u_macroVariation != 0.0) {
        // Interpolate in a small frame-local cell. Its hash is still seeded from the planet's lattice.
        vec3 q = P / u_macroScale;
        float coarse = pnNoise(q + u_planetMacroCoarseUv.xyz, u_planetMacroCoarseHash.xyz);
        float fine = pnNoise(q * ${PLANET_MACRO_FINE_SCALE} + u_planetMacroFineUv.xyz, u_planetMacroFineHash.xyz);
        albedo *= mix(1.0, 0.7 + 0.6 * (coarse * 0.6 + fine * 0.4), u_macroVariation);
    }

    SurfaceExt ext = surfaceExtNone(N);
    // The lowest possible terrain defines an inscribed sphere. Its tangent
    // masks distant directional light even when the shadow map cannot reach it.
    float groundRadius = u_planetRadius + u_heightRange.x;
    if (u_planetPages > 0.5 && groundRadius > 0.0) {
        float height = max(v_color.w, 0.0);
        float ratio = height / (groundRadius + height);
        ext.sphereHorizon = vec4(up, -sqrt(ratio * (2.0 - ratio)));
    }
    roughness = viewFilteredRoughness(roughness, specularKernel);
    vec3 lit = applyLightingSurface(albedo, N, P, viewDir, 0.0, roughness, 0.5, open, ext);
    fragColor = vec4(lit, 1.0);
#ifdef ES_GBUFFER
    fragSurface = vec4(packNormal(N), roughness, 0.75);
    fragAlbedo = vec4(albedo, 1.0);
#endif
}
#pragma end
`;

export const PLANET_SHADER_TEMPLATE = makeBuiltinShaderTemplate('planet', 'Planet',
    'Ground on a sphere, from the pages of a Planet component\'s quadtree nodes, painted by four layer colours.', PLANET);
