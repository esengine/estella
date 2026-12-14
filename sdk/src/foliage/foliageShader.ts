// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  foliageShader.ts
 * @brief The Foliage built-in shader: plants that sway in the wind.
 *
 * The shader source lives with the module that installs it, not in the core's list of built-in shaders: a package that does not install the module carries none of it.
 */
import { makeBuiltinShaderTemplate } from '../render/builtinShaders';
import { WIND_FIELD_FRAME, WIND_FIELD_GLSL, WIND_FIELD_PARAMS, WIND_FIELD_WGSL } from '../render/windFieldShader';
import { PACK_NORMAL_GLSL, SCENE_LOG_DEPTH_GLSL, VIEW_PLANE_PIXEL_GLSL, VIEW_PLANE_PIXEL_WGSL, VIEW_SPECULAR_AA_GLSL } from '../render/shaderLib';
import { AREA_MAP_GLSL } from '../render/areaMapShader';
import { FOLIAGE_GUST_SCALE, VEGETATION_WIND_PARAMS } from '../render/vegetationWind';
import { SURFACE_UP_GLSL, SURFACE_UP_PARAM } from '../render/planetUp';


// A blade narrower on screen than u_strandMinPx pixels is drawn that wide and its coverage cut to the width it has (the thinning's
// widening counted), so a far blade fades instead of breaking into dashes the samples miss.
const STRAND_GLSL = `${VIEW_PLANE_PIXEL_GLSL}
float foliageHalfWidth(float v, float wider) { return u_bladeWidth * 0.5 * (1.0 - v * 0.85) * (1.0 + wider); }
`;
const STRAND_WGSL = `${VIEW_PLANE_PIXEL_WGSL}
fn foliageHalfWidth(v : f32, wider : f32) -> f32 { return mc.u_bladeWidth * 0.5 * (1.0 - v * 0.85) * (1.0 + wider); }
`;

// Plants that sway: the vertex hook bends by the weights the Foliage component paints in the vertex colour (red the height up the plant,
// green its own phase, blue how much light reaches it), with a travelling gust and a flutter. Two-sided and translucent.
const FOLIAGE = `#pragma shader "Foliage"
#pragma version 300 es
#pragma domain Lit
#pragma feature ES_LOG_SCENE_DEPTH
#pragma feature SHADOW_ALBEDO_COVERAGE
#pragma feature ES_DEPTH_USES_FRAME_STATE
#pragma feature ES_VERTEX_COVERAGE
// Plants thin out close to the eye (u_nearFade): the scene's depth prepass leaves out the pixels this fragment leaves out.
#pragma feature ES_NEAR_FADE
#pragma param u_baseColor color default(0.14,0.30,0.08,1)
#pragma param u_tipColor color default(0.55,0.72,0.25,1)
// How far up the plant the tip's colour begins: 0 runs from the root (a blade), 0.85 keeps a stem the base colour under a head of the tip's.
#pragma param u_tipFrom float default(0) range(0,0.99) ui(slider)
// A strip of colours each plant takes its tip's colour from, by a number of its own (the Foliage component writes it): a field of one
// mesh and one material in many colours, in the shares the strip gives each.
#pragma param u_palette texture default(white)
#pragma param u_paletteOn float default(0) range(0,1) ui(slider)
// Blend each plant's palette sample with the material tip, including when a field overrides the strip.
#pragma param u_paletteStrength float default(1) range(0,1) ui(slider)
// A texture over the plant (leaves, bark), and whether it is used at all: grass is drawn from the two colours and wants none.
#pragma param u_albedo texture default(white)
#pragma param u_useTexture float default(0) range(0,1) ui(slider)
#pragma param u_alphaCutoff float default(0.5) range(0,1) ui(slider)
#pragma coverage u_alphaCutoff
// A picture over the field that colours the plants by where they stand (the Foliage component writes it): mixed in by its alpha, from
// u_colorMapFrom up the plant, over the area whose corner and size u_colorMapArea is.
// Its first row lies along the area's least z, as the density map's does: a texture is stored last row first, so v is turned.
#pragma param u_colorMap texture default(white)
#pragma param u_colorMapStrength float default(0) range(0,1) ui(slider)
#pragma param u_colorMapFrom float default(0) range(0,1) ui(slider)
#pragma param u_colorMapArea vec4 default(0,0,1,1)
#pragma param u_colorMapFrameCorner vec3 default(0,0,0)
#pragma param u_colorMapAxes vec4 default(1,0,0,1)
#pragma param u_roughness float default(0.8) range(0,1) ui(slider)
// Light that comes through a leaf from behind, and how thick the leaf is.
#pragma param u_translucency float default(0.5) range(0,1) ui(slider)
// The colour of the light that comes through a leaf, times its own: a leaf takes the blue and the red out of what passes it, so it glows
// yellower from behind than it looks from the front. White leaves it the leaf's own colour.
#pragma param u_translucencyColor color default(1,1,1,1)
// How much it mirrors, 0 to 1: the sun's glint and the sky. A field of blades each mirroring a blue sky is greyer than its green.
#pragma param u_specular float default(0.5) range(0,1) ui(slider)
// How much of the sky's light reaches a plant's root, rising to all of it at the tip: the blades round it hide the sky from below, as a
// material's ambient occlusion does. Only the environment's light: the sun and other lights are not dimmed. 1 dims nothing.
#pragma param u_rootOcclusion float default(1) range(0,1) ui(slider)
#pragma param u_thickness float default(0.3) range(0,1) ui(slider)
// Tangent-space leaflet normals (RGB), transmission through veins and stems (A).
// The same UVs and filter as the cutout. Zero keeps untextured blades on their
// geometric normal, without a lookup.
#pragma param u_leafSurface texture default(flatnormal) texel(data)
#pragma param u_leafRelief float default(0) range(0,2) ui(slider)
// How far a plant is lit as the ground it stands on and not as itself: its normal turned toward up, a planet's where it stands on one. Blades lit each by its own
// flat are a thousand facets, half of them turned from the sun and dark over a bright ground; at 1 a meadow takes the light as one
// surface, which is how a painted or stylised field reads. 0 leaves each plant its own shape, as a tree or a bush wants.
#pragma param u_groundNormal float default(0) range(0,1) ui(slider)
${SURFACE_UP_PARAM}// The wind: how hard it blows, how fast it moves, where it comes from (degrees), how long a gust is (the lower, the longer), and how much flutter rides on it.
// The gust is a rate per length, so unset it is as long in metres whatever a world unit is: about three metres from crest to crest.
// How hard it blows and how far it flutters are how far a tip is moved, lengths: two centimetres and four millimetres unset, at any scale.
#pragma param u_windStrength float default(2) range(0,20) ui(slider) unit(length)
#pragma param u_swayWind float default(1)
#pragma param u_windSpeed float default(1.2) range(0,6) ui(slider)
#pragma param u_windDirection float default(40) range(0,360) ui(slider)
#pragma param u_gustScale float default(${FOLIAGE_GUST_SCALE}) range(0.001,0.5) ui(slider) unit(perLength)
#pragma param u_flutter float default(0.4) range(0,4) ui(slider) unit(length)
${VEGETATION_WIND_PARAMS}
// Plants thin with distance, each by its own number (the Foliage component writes these; a thin distance of 0 thins nothing): the share
// drawn falls as a power of the distance so that it is u_thinKeep where the first far version takes over (u_thinDistance), u_thinKeep of
// that u_thinStep times further out, and so on, and none at u_thinEnd. Each far version holds the plants still drawn where it takes over.
#pragma param u_thinDistance float default(0) range(0,1000000) ui(slider)
#pragma param u_thinKeep float default(0.34) range(0.01,1) ui(slider)
#pragma param u_thinStep float default(2) range(1.01,8) ui(slider)
#pragma param u_thinEnd float default(0) range(0,1000000) ui(slider)
// The share of the way to u_thinEnd over which the field melts into the ground: its plants are left out one by one, and grass sinks as it
// goes (u_bladeHeight, a blade's height at scale 1, which the Foliage component writes), so a meadow ends in shorter and shorter grass and
// not on a line where the last blades stand whole. Seen across a valley the last 15% of the way is a line; a third of it is a fade.
#pragma param u_thinFade float default(0.35) range(0.02,1) ui(slider)
// How close to the eye a plant is drawn whole, a length: nearer, fewer and fewer of its pixels are drawn, a fixed pattern over the
// screen, until none are at 0.4 of it. A plant beside a third-person camera then stops hiding the character, as a leaf in front of a
// lens does not. Its shadow stays. 0 draws plants whole at any distance.
#pragma param u_nearFade float default(0) range(0,1000000) ui(slider) unit(length)
#pragma param u_bladeHeight float default(0) range(0,100000) ui(slider)
// How many far versions are layers of their own (0: none are, and a mesh is drawn at any distance): a mesh says which it is in its
// colour's alpha, in thirds, and is drawn from where it takes over to where the next does.
#pragma param u_thinLevels float default(0) range(0,3) ui(slider)
// A mesh plant's head turns to face the eye (the Foliage component writes these): by u_faceEyeNear close to and u_faceEye from
// u_faceEyeBy away, 0 not at all and 1 square on. A head is the vertices whose second uv says where they sit from the plant's axis.
#pragma param u_faceEyeNear float default(0) range(0,1) ui(slider)
// 1 where each plant is drawn as an instance of one shared mesh (the Foliage component writes it): a plant's own number, which the
// copies of a merged cell carry in their vertex colour's green, is then its instance's tint green, and the mesh's green is 1.
#pragma param u_plantNumberFromInstance float default(0) range(0,1) ui(hidden)
// Grass placed by the GPU (the Foliage component writes these): every cell draws one patch of blades the field shares, each blade's root
// in its second uv, and stands it on the ground its cell's grid says (a picture of N by N texels over the cell: height in red and green,
// how many of the blades stand in blue, how tall they are in alpha). u_grassCell is the cell's sides and the height its grid's 0 and 1
// stand for; u_grassTurn turns and mirrors the patch, and u_grassShift slides it round the cell, so no two cells show one pattern.
#pragma param u_grassGridOn float default(0) range(0,1) ui(hidden)
#pragma param u_grassGrid texture default(black) texel(data) ui(hidden)
#pragma param u_grassCell vec4 default(1,1,0,0) ui(hidden)
#pragma param u_grassTurn vec4 default(1,0,0,1) ui(hidden)
#pragma param u_grassShift vec4 default(0,0,0,0) ui(hidden)
// The span of distances from the eye (to the cell's centre) a cell of the near version draws in, where the version is split into curved
// blades near the eye and straight ones past them: [x, y), none set while y is 0.
#pragma param u_grassSpan vec4 default(0,0,0,0) ui(hidden)
#pragma param u_faceEye float default(0) range(0,1) ui(slider)
#pragma param u_faceEyeBy float default(1) range(0.001,1000000) ui(slider)
// Grass: a blade's width at its root (0 for a mesh) and the most it widens. As its neighbours are left out a blade widens by as much as
// they were, along its own width, so the ground the field covers is the same at every distance.
#pragma param u_bladeWidth float default(0) range(0,100000) ui(slider)
#pragma param u_thinGrow float default(2) range(1,16) ui(slider)
// The narrowest a blade is drawn on screen, in pixels: narrower, it is drawn this wide with its coverage cut to match, so a far meadow
// fades rather than breaking into dashes. 0 leaves blades as wide as they are.
#pragma param u_strandMinPx float default(1.2) range(0,4) ui(slider)
// How far a blade of grass turns the flat of itself to the eye, 0 to 1: a blade seen edge on is a line, and a field of blades turned
// every way shows the ground between them from wherever it is seen. 0 leaves each as it was planted.
#pragma param u_bladeFaceEye float default(0) range(0,1) ui(slider)
// How far plants part from what touches them, as a share of its reach. The four contacts are written each frame (a FoliageContact): where each is, and how far it reaches now.
#pragma param u_contactBend float default(0.7) range(0,2) ui(slider)
// The most a contact parts a plant by, a length, so a blade stays inside what its cell's bounds allow for.
#pragma param u_contactMax float default(24) range(0,100000) ui(slider) unit(length)
#pragma param u_contact0 vec4 default(0,0,0,0)
#pragma param u_contact1 vec4 default(0,0,0,0)
#pragma param u_contact2 vec4 default(0,0,0,0)
#pragma param u_contact3 vec4 default(0,0,0,0)
#pragma param u_foliageContactFrame float default(0) ui(hidden)
// How far plants lean in the wake a WindWake body leaves and the front a WindBurst sends out, per world unit a second of the air's push:
// pushed over, back past upright and still within two seconds. The passes and fronts are written each frame (windField.ts).
#pragma param u_wakeBend float default(0.05) range(0,1) ui(slider)
// The most a plant's tip is moved by it, in world units, however hard the air pushes.
#pragma param u_wakeMax float default(24) range(0,100000) ui(slider) unit(length)
${WIND_FIELD_PARAMS}
#pragma param ${WIND_FIELD_FRAME} float default(0) ui(hidden)
// The furthest the hook moves a vertex, which culling grows a cell's box by: a length, as what moves it is.
#pragma param u_vertexReach float default(30) range(0,100000) unit(length)
#pragma depthinput u_grassGrid
#pragma vertexoffset
${WIND_FIELD_GLSL}
// How far one contact parts a vertex: away from it on the ground, most near it and nothing at its reach or far above or below it.
vec2 foliageContactPush(vec4 contact, vec3 at) {
    if (contact.w <= 0.0) return vec2(0.0);
    vec2 away = at.xz - contact.xz;
    float len = length(away);
    float near = clamp(1.0 - len / contact.w, 0.0, 1.0);
    float level = 1.0 - smoothstep(contact.w * 1.2, contact.w * 2.0, abs(at.y - contact.y));
    return len > 1e-4 ? away / len * near * near * (3.0 - 2.0 * near) * level * contact.w : vec2(0.0);
}
${STRAND_GLSL}
void foliageStrandWiden(inout vec3 local, vec3 localNormal, vec2 uv, float wider) {
#ifndef SHADOW_DEPTH
    // LOD has consumed the band in vertex alpha. The colour pass carries the resulting strand coverage there.
    es_vertexColor.a = 1.0;
    if (u_bladeWidth <= 0.0 || u_strandMinPx <= 0.0) return;
    float need = u_strandMinPx * 0.5 * viewPlaneWorldPerPixel((esInstanceModel() * vec4(local, 1.0)).xyz);
    float have = foliageHalfWidth(uv.y, wider);
    // The share unclamped: a blade's width runs straight from root to tip, so the share does too and is right wherever it is read between
    // two vertices. Clamped here, a root wider than a pixel and a thin tip drew the whole blade fainter than it is. The fragment clamps.
    es_vertexColor.a = have / max(need, 1e-6);
    if (have >= need) return;
    vec2 side = normalize(vec2(localNormal.z, -localNormal.x) + vec2(1e-6, 0.0));
    local.xz += side * ((uv.x * 2.0 - 1.0) * (need - have));
#endif
}
// The four texels about a place of a grass grid, each decoded before they are blended: height (0 to 1), share standing, size.
vec3 grassGridAt(vec2 texel) {
    ivec2 last = textureSize(u_grassGrid, 0) - ivec2(1);
    vec2 f = clamp(texel, vec2(0.0), vec2(last));
    ivec2 i = min(ivec2(floor(f)), last);
    ivec2 j = min(i + ivec2(1), last);
    vec2 t = f - vec2(i);
    vec4 a = texelFetch(u_grassGrid, i, 0), b = texelFetch(u_grassGrid, ivec2(j.x, i.y), 0);
    vec4 c = texelFetch(u_grassGrid, ivec2(i.x, j.y), 0), d = texelFetch(u_grassGrid, j, 0);
    vec3 ga = vec3((a.r * 65280.0 + a.g * 255.0) / 65535.0, a.b, a.a);
    vec3 gb = vec3((b.r * 65280.0 + b.g * 255.0) / 65535.0, b.b, b.a);
    vec3 gc = vec3((c.r * 65280.0 + c.g * 255.0) / 65535.0, c.b, c.a);
    vec3 gd = vec3((d.r * 65280.0 + d.g * 255.0) / 65535.0, d.b, d.a);
    return mix(mix(ga, gb, t.x), mix(gc, gd, t.x), t.y);
}
// A number from 0 to 1 that is a blade's own, from where its root is in the patch.
float grassHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}
// Stands a blade of the shared patch where it grows in this cell; false where the cell's grid has none there.
bool grassPlace(inout vec3 local, inout vec3 localNormal, inout float heightAboveRoot) {
    vec2 root = es_vertexUv1;
    mat2 turn = mat2(u_grassTurn.xy, u_grassTurn.zw);
    vec2 size = max(u_grassCell.xy, vec2(1e-3));
    vec2 halfSize = size * 0.5;
    vec2 at = turn * root + u_grassShift.xy + halfSize;
    at -= size * floor(at / size);
    vec3 g = grassGridAt(at / size * vec2(textureSize(u_grassGrid, 0) - ivec2(1)));
    if (grassHash(root) >= g.y || g.z < 0.03) return false;
    vec2 off = turn * (local.xz - root) * g.z;
    heightAboveRoot = local.y * g.z;
    local = vec3(at.x - halfSize.x + off.x, u_grassCell.z + g.x * u_grassCell.w + heightAboveRoot, at.y - halfSize.y + off.y);
    localNormal.xz = turn * localNormal.xz;
    return true;
}
// A plant's own number, 0 to 1: what it is thinned by.
float foliagePlantNumber() {
    return u_plantNumberFromInstance > 0.5 ? es_vertexColor.g * esInstanceTint().g : es_vertexColor.g;
}
// Keep fraction and fade, measured from the scene eye even when projecting into a light's shadow map.
// Keep is 2 when thinning is disabled and -1 outside the distance band for this mesh.
vec2 foliageLod() {
    if (!(u_thinDistance > 0.0 && u_sceneCamera.w > 0.5)) return vec2(2.0, 0.0);
    // Measured from the cell's centre, so every vertex of a blade agrees on whether it is kept.
    vec3 cell = (esInstanceModel() * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float away = max(length(cell - u_sceneCamera.xyz), 1e-3);
    float keep = min(pow(u_thinDistance / (u_thinStep * away), log(1.0 / u_thinKeep) / log(u_thinStep)), 1.0);
    float melt = u_thinEnd > 0.0 ? smoothstep(u_thinEnd * (1.0 - u_thinFade), u_thinEnd, away) : 0.0;
    keep *= 1.0 - melt;
    if (u_thinLevels > 0.5) {
        float level = floor(es_vertexColor.a * 3.0 + 0.5);
        float nearEdge = level < 0.5 ? 0.0 : u_thinDistance * pow(u_thinStep, level - 1.0);
        float farEdge = level > u_thinLevels - 0.5 ? 1e30 : u_thinDistance * pow(u_thinStep, level);
        if (away < nearEdge || away >= farEdge) keep = -1.0;
    }
    if (u_grassSpan.y > 0.0 && (away < u_grassSpan.x || away >= u_grassSpan.y)) keep = -1.0;
    return vec2(keep, melt);
}
void foliageVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv, float heightAboveRoot, vec2 lod) {
    bool headCanFace = u_grassGridOn < 0.5 && dot(es_vertexUv1, es_vertexUv1) > 0.0;
#ifdef SHADOW_DEPTH
    headCanFace = headCanFace && u_camera.w > 0.5;
#endif
    if (headCanFace) {
        // The vertex lies in the head's own plane, so where it sits across the ground says how high it sits too.
        vec3 facing = normalize(localNormal);
        vec3 seat = vec3(es_vertexUv1.x, abs(facing.y) > 0.2 ? -(facing.x * es_vertexUv1.x + facing.z * es_vertexUv1.y) / facing.y : 0.0, es_vertexUv1.y);
        vec3 pivot = local - seat;
        mat4 model = esInstanceModel();
        vec3 worldPivot = (model * vec4(pivot, 1.0)).xyz;
        bool perspective = u_camera.w > 0.5;
        // Use the distance of a 60-degree view with the same half-height.
        float viewDistance = perspective ? length(u_camera.xyz - worldPivot)
            : viewPlaneWorldPerPixel(worldPivot) * u_viewport.y * 0.8660254;
        float turn = mix(u_faceEyeNear, u_faceEye, smoothstep(0.0, u_faceEyeBy, viewDistance));
        vec3 aim = normalize(viewDirection(worldPivot) * mat3(model));
        // A double-sided head can face a parallel view on either side of its plane.
        if (!perspective && dot(facing, aim) < 0.0) aim = -aim;
        vec3 want = normalize(mix(facing, aim, turn));
        // The shortest turn from the way it faced to the way it faces now, of the seat and so of the vertex.
        vec3 axis = cross(facing, want);
        float c = dot(facing, want);
        if (c > -0.999) seat = seat * c + cross(axis, seat) + axis * (dot(axis, seat) / (1.0 + c));
        local = pivot + seat;
        localNormal = want;
    }
    bool faceView = u_bladeWidth > 0.0 && u_bladeFaceEye > 0.0;
#ifdef SHADOW_DEPTH
    // Parallel shadow passes use the light's view, so keep the blade's own shape there.
    faceView = faceView && u_camera.w > 0.5;
#endif
    if (faceView) {
        // Turn about the blade's own middle line. Its uv says where its two edges are.
        vec2 flat2 = normalize(vec2(localNormal.z, -localNormal.x) + vec2(1e-6, 0.0));
        float out2 = (uv.x * 2.0 - 1.0) * u_bladeWidth * 0.5 * (1.0 - uv.y * 0.85);
        mat4 placed = esInstanceModel();
        vec3 mid = local - vec3(flat2.x, 0.0, flat2.y) * out2;
        vec3 eyeAt = viewDirection((placed * vec4(mid, 1.0)).xyz) * mat3(placed);
        // Straight above or below there is no horizontal direction to face.
        if (dot(eyeAt.xz, eyeAt.xz) > dot(eyeAt, eyeAt) * 1e-8) {
            vec2 across = normalize(vec2(eyeAt.z, -eyeAt.x));
            vec2 turned = normalize(mix(flat2, dot(across, flat2) < 0.0 ? -across : across, u_bladeFaceEye));
            local = mid + vec3(turned.x, 0.0, turned.y) * out2;
            float level = length(localNormal.xz);
            localNormal.xz = vec2(-turned.y, turned.x) * level;
        }
    }
    float weight = es_vertexColor.r;
    float plantNumber = foliagePlantNumber();
    float phase = plantNumber * 6.2831853;
    // The wind is in the world, so its phase is by the world's own position, not the render origin's.
    vec3 frameAnchor = (esInstanceModel() * vec4(local, 1.0)).xyz;
    vec3 anchor = frameAnchor + u_renderOrigin.xyz;
    vec3 contactAt = u_foliageContactFrame > 0.5 ? frameAnchor : anchor;
    vec2 parted = foliageContactPush(u_contact0, contactAt) + foliageContactPush(u_contact1, contactAt)
        + foliageContactPush(u_contact2, contactAt) + foliageContactPush(u_contact3, contactAt);
    // Bounded so a blade cannot leave what its cell's bounds allow for; the wind has the rest of that.
    float partedLen = length(parted);
    if (partedLen > 0.0) {
        parted *= min(partedLen * u_contactBend, u_contactMax) / partedLen * weight;
        local.xz += parted;
        local.y -= length(parted) * 0.6 * weight;
    }
    vec2 wake = esWindFieldXZ(${WIND_FIELD_FRAME} > 0.5 ? frameAnchor : anchor) * u_wakeBend;
    float wakeLen = length(wake);
    if (wakeLen > 0.0) {
        // In the world, then into the plant's own space: a placed plant is turned and scaled, and a world unit of lean is not one of its own.
        wake *= min(wakeLen, u_wakeMax) / wakeLen * weight * weight;
        mat4 placedBy = esInstanceModel();
        vec3 moved = vec3(wake.x, -length(wake) * 0.35 * weight, wake.y);
        local += (moved * mat3(placedBy)) / max(dot(placedBy[0].xyz, placedBy[0].xyz), 1e-8);
    }
    float angle = radians(u_windDirection);
    vec2 dir = vec2(sin(angle), cos(angle));
    float t = u_time.x * u_windSpeed;
    bool windInFrame = u_vegetationWindFrame > 0.5;
    float gustAt = windInFrame ? dot(frameAnchor.xz, u_vegetationWindPhase.zw) + u_vegetationWindPhase.x : dot(anchor.xz, dir) * u_gustScale;
    float flutterAt = windInFrame ? frameAnchor.x * 0.7 + u_vegetationWindPhase.y : anchor.x * 0.7;
    float gust = sin(gustAt - t * 1.3) * 0.5 + 0.5;
    float flutter = sin(t * 3.1 + phase + flutterAt) * u_flutter;
    float sway = (gust + 0.25 * sin(t + phase)) * u_windStrength * u_swayWind + flutter * weight;
    float bend = weight * weight * sway;
    local.xz += dir * bend;
    // The length is kept: what the sideways bend takes from the height it gives back by lowering the tip.
    local.y -= abs(bend) * 0.35 * weight;
    float keep = lod.x;
    if (keep != 2.0) {
        // Short blades keep the same fraction of their height as tall ones throughout the fade.
        if (u_bladeWidth > 0.0) local.y -= lod.y * heightAboveRoot * 0.8;
        // Every vertex of a blade left out goes to one point: its triangles have no area and draw nothing.
        float wider = 0.0;
        if (u_bladeWidth > 0.0 && keep > 0.0) {
            // The blade's width runs square to its normal on the ground: its uv says which edge this is and how far up.
            vec2 side = normalize(vec2(localNormal.z, -localNormal.x) + vec2(1e-6, 0.0));
            wider = min(1.0 / keep, u_thinGrow) - 1.0;
            local.xz += side * ((uv.x * 2.0 - 1.0) * u_bladeWidth * 0.5 * (1.0 - uv.y * 0.85) * wider);
        }
        foliageStrandWiden(local, localNormal, uv, wider);
        if (plantNumber > keep) local = vec3(0.0);
    } else {
        foliageStrandWiden(local, localNormal, uv, 0.0);
    }
}
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    float heightAboveRoot = uv.y * u_bladeHeight;
    bool gpuGrass = u_grassGridOn > 0.5;
    if (gpuGrass && !grassPlace(local, localNormal, heightAboveRoot)) { local = vec3(0.0); return; }
    vec2 lod = foliageLod();
    // A blade left out goes to a point without running wind or contact deformation.
    if (gpuGrass && foliagePlantNumber() > lod.x) { local = vec3(0.0); return; }
    foliageVertex(local, localNormal, uv, heightAboveRoot, lod);
}
#pragma end

#pragma vertexoffset wgsl
${WIND_FIELD_WGSL}
fn foliageContactPush(contact : vec4f, at : vec3f) -> vec2f {
    if (contact.w <= 0.0) { return vec2f(0.0); }
    let away = at.xz - contact.xz;
    let len = length(away);
    let near = clamp(1.0 - len / contact.w, 0.0, 1.0);
    let level = 1.0 - smoothstep(contact.w * 1.2, contact.w * 2.0, abs(at.y - contact.y));
    if (len <= 1e-4) { return vec2f(0.0); }
    return away / len * near * near * (3.0 - 2.0 * near) * level * contact.w;
}
${STRAND_WGSL}
fn foliageStrandWiden(local : ptr<function, vec3f>, localNormal : vec3f, uv : vec2f, wider : f32) {
#ifndef SHADOW_DEPTH
    es_vertexColor.a = 1.0;
    if (mc.u_bladeWidth <= 0.0 || mc.u_strandMinPx <= 0.0) { return; }
    let need = mc.u_strandMinPx * 0.5 * viewPlaneWorldPerPixel((esInstanceModel() * vec4f(*local, 1.0)).xyz);
    let have = foliageHalfWidth(uv.y, wider);
    es_vertexColor.a = have / max(need, 1e-6);
    if (have >= need) { return; }
    let side = normalize(vec2f(localNormal.z, -localNormal.x) + vec2f(1e-6, 0.0));
    let wide = side * ((uv.x * 2.0 - 1.0) * (need - have));
    (*local).x = (*local).x + wide.x;
    (*local).z = (*local).z + wide.y;
#endif
}
fn grassGridDecode(c : vec4f) -> vec3f {
    return vec3f((c.r * 65280.0 + c.g * 255.0) / 65535.0, c.b, c.a);
}
fn grassGridAt(texel : vec2f) -> vec3f {
    let last = vec2i(textureDimensions(u_grassGrid, 0)) - vec2i(1);
    let f = clamp(texel, vec2f(0.0), vec2f(last));
    let i = min(vec2i(floor(f)), last);
    let j = min(i + vec2i(1), last);
    let t = f - vec2f(i);
    let ga = grassGridDecode(textureLoad(u_grassGrid, i, 0));
    let gb = grassGridDecode(textureLoad(u_grassGrid, vec2i(j.x, i.y), 0));
    let gc = grassGridDecode(textureLoad(u_grassGrid, vec2i(i.x, j.y), 0));
    let gd = grassGridDecode(textureLoad(u_grassGrid, j, 0));
    return mix(mix(ga, gb, t.x), mix(gc, gd, t.x), t.y);
}
fn grassHash(p : vec2f) -> f32 {
    var q = fract(vec3f(p.x, p.y, p.x) * 0.1031);
    q = q + dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}
fn grassPlace(local : ptr<function, vec3f>, localNormal : ptr<function, vec3f>, heightAboveRoot : ptr<function, f32>) -> bool {
    let root = es_vertexUv1;
    let turn = mat2x2f(mc.u_grassTurn.xy, mc.u_grassTurn.zw);
    let size = max(mc.u_grassCell.xy, vec2f(1e-3));
    let halfSize = size * 0.5;
    var at = turn * root + mc.u_grassShift.xy + halfSize;
    at = at - size * floor(at / size);
    let g = grassGridAt(at / size * vec2f(vec2i(textureDimensions(u_grassGrid, 0)) - vec2i(1)));
    if (grassHash(root) >= g.y || g.z < 0.03) { return false; }
    let off = turn * ((*local).xz - root) * g.z;
    *heightAboveRoot = (*local).y * g.z;
    *local = vec3f(at.x - halfSize.x + off.x, mc.u_grassCell.z + g.x * mc.u_grassCell.w + *heightAboveRoot, at.y - halfSize.y + off.y);
    let turned = turn * (*localNormal).xz;
    (*localNormal).x = turned.x;
    (*localNormal).z = turned.y;
    return true;
}
fn foliagePlantNumber() -> f32 {
    if (mc.u_plantNumberFromInstance > 0.5) { return es_vertexColor.g * esInstanceTint().g; }
    return es_vertexColor.g;
}
fn foliageLod() -> vec2f {
    if (!(mc.u_thinDistance > 0.0 && frame.sceneCamera.w > 0.5)) { return vec2f(2.0, 0.0); }
    let cell = (esInstanceModel() * vec4f(0.0, 0.0, 0.0, 1.0)).xyz;
    let away = max(length(cell - frame.sceneCamera.xyz), 1e-3);
    var keep = min(pow(mc.u_thinDistance / (mc.u_thinStep * away), log(1.0 / mc.u_thinKeep) / log(mc.u_thinStep)), 1.0);
    var melt = 0.0;
    if (mc.u_thinEnd > 0.0) { melt = smoothstep(mc.u_thinEnd * (1.0 - mc.u_thinFade), mc.u_thinEnd, away); }
    keep = keep * (1.0 - melt);
    if (mc.u_thinLevels > 0.5) {
        let level = floor(es_vertexColor.a * 3.0 + 0.5);
        var nearEdge = 0.0;
        if (level > 0.5) { nearEdge = mc.u_thinDistance * pow(mc.u_thinStep, level - 1.0); }
        var farEdge = 1e30;
        if (level < mc.u_thinLevels - 0.5) { farEdge = mc.u_thinDistance * pow(mc.u_thinStep, level); }
        if (away < nearEdge || away >= farEdge) { keep = -1.0; }
    }
    if (mc.u_grassSpan.y > 0.0 && (away < mc.u_grassSpan.x || away >= mc.u_grassSpan.y)) { keep = -1.0; }
    return vec2f(keep, melt);
}
fn foliageVertex(local : ptr<function, vec3f>, localNormal : ptr<function, vec3f>, uv : vec2f, heightAboveRoot : f32, lod : vec2f) {
    var headCanFace = mc.u_grassGridOn < 0.5 && dot(es_vertexUv1, es_vertexUv1) > 0.0;
#ifdef SHADOW_DEPTH
    headCanFace = headCanFace && frame.camera.w > 0.5;
#endif
    if (headCanFace) {
        let facing = normalize(*localNormal);
        var up = 0.0;
        if (abs(facing.y) > 0.2) { up = -(facing.x * es_vertexUv1.x + facing.z * es_vertexUv1.y) / facing.y; }
        var seat = vec3f(es_vertexUv1.x, up, es_vertexUv1.y);
        let pivot = *local - seat;
        let model = esInstanceModel();
        let worldPivot = (model * vec4f(pivot, 1.0)).xyz;
        let perspective = frame.camera.w > 0.5;
        var viewDistance = viewPlaneWorldPerPixel(worldPivot) * tc.u_viewport.y * 0.8660254;
        if (perspective) { viewDistance = length(frame.camera.xyz - worldPivot); }
        let turn = mix(mc.u_faceEyeNear, mc.u_faceEye, smoothstep(0.0, mc.u_faceEyeBy, viewDistance));
        var aim = normalize(viewDirection(worldPivot) * mat3x3f(model[0].xyz, model[1].xyz, model[2].xyz));
        if (!perspective && dot(facing, aim) < 0.0) { aim = -aim; }
        let want = normalize(mix(facing, aim, vec3f(turn)));
        let axis = cross(facing, want);
        let c = dot(facing, want);
        if (c > -0.999) { seat = seat * c + cross(axis, seat) + axis * (dot(axis, seat) / (1.0 + c)); }
        *local = pivot + seat;
        *localNormal = want;
    }
    var faceView = mc.u_bladeWidth > 0.0 && mc.u_bladeFaceEye > 0.0;
#ifdef SHADOW_DEPTH
    faceView = faceView && frame.camera.w > 0.5;
#endif
    if (faceView) {
        let flat2 = normalize(vec2f((*localNormal).z, -(*localNormal).x) + vec2f(1e-6, 0.0));
        let out2 = (uv.x * 2.0 - 1.0) * mc.u_bladeWidth * 0.5 * (1.0 - uv.y * 0.85);
        let placed = esInstanceModel();
        let mid = *local - vec3f(flat2.x, 0.0, flat2.y) * out2;
        let eyeAt = viewDirection((placed * vec4f(mid, 1.0)).xyz) * mat3x3f(placed[0].xyz, placed[1].xyz, placed[2].xyz);
        if (dot(eyeAt.xz, eyeAt.xz) > dot(eyeAt, eyeAt) * 1e-8) {
            var across = normalize(vec2f(eyeAt.z, -eyeAt.x));
            if (dot(across, flat2) < 0.0) { across = -across; }
            let turned = normalize(mix(flat2, across, vec2f(mc.u_bladeFaceEye)));
            *local = mid + vec3f(turned.x, 0.0, turned.y) * out2;
            let level = length((*localNormal).xz);
            (*localNormal).x = -turned.y * level;
            (*localNormal).z = turned.x * level;
        }
    }
    let weight = es_vertexColor.r;
    let plantNumber = foliagePlantNumber();
    let phase = plantNumber * 6.2831853;
    let frameAnchor = (esInstanceModel() * vec4f(*local, 1.0)).xyz;
    let anchor = frameAnchor + frame.renderOrigin.xyz;
    let contactAt = select(anchor, frameAnchor, mc.u_foliageContactFrame > 0.5);
    var parted = foliageContactPush(mc.u_contact0, contactAt) + foliageContactPush(mc.u_contact1, contactAt)
        + foliageContactPush(mc.u_contact2, contactAt) + foliageContactPush(mc.u_contact3, contactAt);
    let partedLen = length(parted);
    if (partedLen > 0.0) {
        parted = parted * min(partedLen * mc.u_contactBend, mc.u_contactMax) / partedLen * weight;
        (*local).x = (*local).x + parted.x;
        (*local).z = (*local).z + parted.y;
        (*local).y = (*local).y - length(parted) * 0.6 * weight;
    }
    var wake = esWindFieldXZ(select(anchor, frameAnchor, mc.${WIND_FIELD_FRAME} > 0.5)) * mc.u_wakeBend;
    let wakeLen = length(wake);
    if (wakeLen > 0.0) {
        // See the GLSL: the lean is a world one, taken into the plant's own space.
        wake = wake * min(wakeLen, mc.u_wakeMax) / wakeLen * weight * weight;
        let placedBy = esInstanceModel();
        let moved = vec3f(wake.x, -length(wake) * 0.35 * weight, wake.y);
        let rot = mat3x3f(placedBy[0].xyz, placedBy[1].xyz, placedBy[2].xyz);
        *local = *local + (moved * rot) / max(dot(placedBy[0].xyz, placedBy[0].xyz), 1e-8);
    }
    let angle = radians(mc.u_windDirection);
    let dir = vec2f(sin(angle), cos(angle));
    let t = tc.u_time.x * mc.u_windSpeed;
    let windInFrame = mc.u_vegetationWindFrame > 0.5;
    let gustAt = select(dot(anchor.xz, dir) * mc.u_gustScale, dot(frameAnchor.xz, mc.u_vegetationWindPhase.zw) + mc.u_vegetationWindPhase.x, windInFrame);
    let flutterAt = select(anchor.x * 0.7, frameAnchor.x * 0.7 + mc.u_vegetationWindPhase.y, windInFrame);
    let gust = sin(gustAt - t * 1.3) * 0.5 + 0.5;
    let flutter = sin(t * 3.1 + phase + flutterAt) * mc.u_flutter;
    let sway = (gust + 0.25 * sin(t + phase)) * mc.u_windStrength * mc.u_swayWind + flutter * weight;
    let bend = weight * weight * sway;
    (*local).x = (*local).x + dir.x * bend;
    (*local).z = (*local).z + dir.y * bend;
    (*local).y = (*local).y - abs(bend) * 0.35 * weight;
    let keep = lod.x;
    if (keep != 2.0) {
        if (mc.u_bladeWidth > 0.0) { (*local).y = (*local).y - lod.y * heightAboveRoot * 0.8; }
        var wider = 0.0;
        if (mc.u_bladeWidth > 0.0 && keep > 0.0) {
            let side = normalize(vec2f((*localNormal).z, -(*localNormal).x) + vec2f(1e-6, 0.0));
            wider = min(1.0 / keep, mc.u_thinGrow) - 1.0;
            let wide = side * ((uv.x * 2.0 - 1.0) * mc.u_bladeWidth * 0.5 * (1.0 - uv.y * 0.85) * wider);
            (*local).x = (*local).x + wide.x;
            (*local).z = (*local).z + wide.y;
        }
        foliageStrandWiden(local, *localNormal, uv, wider);
        if (plantNumber > keep) { *local = vec3f(0.0); }
    } else {
        foliageStrandWiden(local, *localNormal, uv, 0.0);
    }
}
fn esMaterialVertex(local : ptr<function, vec3f>, localNormal : ptr<function, vec3f>, uv : vec2f) {
    var heightAboveRoot = uv.y * mc.u_bladeHeight;
    let gpuGrass = mc.u_grassGridOn > 0.5;
    if (gpuGrass && !grassPlace(local, localNormal, &heightAboveRoot)) { *local = vec3f(0.0); return; }
    let lod = foliageLod();
    if (gpuGrass && foliagePlantNumber() > lod.x) { *local = vec3f(0.0); return; }
    foliageVertex(local, localNormal, uv, heightAboveRoot, lod);
}
#pragma end

#pragma fragment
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
${AREA_MAP_GLSL}
${VIEW_SPECULAR_AA_GLSL}
${SURFACE_UP_GLSL}

void main() {
    float leafTransmission = 1.0;
#ifdef MESH_NORMALS
    highp vec3 P = v_worldXYZ;
    highp vec3 N = normalize(v_worldNormal);
    if (u_leafRelief > 0.0 && u_useTexture > 0.5) {
        vec4 leaf = texture(u_leafSurface, v_texCoord, cutoutMipBias(u_alphaCutoff));
        N = perturbNormal(N, P, v_texCoord, scaleNormal(leaf.xyz * 2.0 - 1.0, u_leafRelief));
        leafTransmission = leaf.a;
    }
    if (!gl_FrontFacing) N = -N;
    N = normalize(mix(N, surfaceUp(P), u_groundNormal));
    // Take derivatives before a cutout discards parts of the quad.
    vec2 mapDx, mapDy;
    if (u_colorMapStrength > 0.0) {
        mapDx = dFdx(P.xz);
        mapDy = dFdy(P.xz);
    }
#else
    highp vec3 P = vec3(v_worldPos, 0.0);
    highp vec3 N = vec3(0.0, 0.0, 1.0);
#endif
    vec3 viewDir = viewDirection(P);
    float roughness = u_roughness;
#ifdef MESH_NORMALS
    if (u_specular > 0.0) roughness = viewFilteredRoughness(roughness, viewSpecularKernel(viewDir));
#endif
    float height = clamp(v_color.r, 0.0, 1.0);
    float light = v_color.b;
    vec4 tex = texture(u_albedo, v_texCoord, cutoutMipBias(u_alphaCutoff));
    // Before the branch: a derivative needs every fragment of its quad.
    float edgeA = fwidth(tex.a);
    vec3 tip = u_tipColor.rgb;
    if (u_paletteOn > 0.5) {
        // Not the number plants thin by, or the far field would be the strip's first colours: one drawn from it. A texel's centre, so two colours never blend.
        float across = float(textureSize(u_palette, 0).x);
        vec3 paletteTip = textureLod(u_palette, vec2((floor(fract(v_color.g * 13.7 + 0.31) * across) + 0.5) / across, 0.5), 0.0).rgb;
        tip = mix(tip, paletteTip, clamp(u_paletteStrength, 0.0, 1.0));
    }
    vec3 albedo = mix(u_baseColor.rgb, tip, clamp((height - u_tipFrom) / (1.0 - u_tipFrom), 0.0, 1.0));
    float alpha = 1.0;
    if (u_useTexture > 0.5) {
        albedo *= tex.rgb;
        alpha = tex.a;
        alpha = cutoutCoverage(alpha, u_alphaCutoff, edgeA);
        if (alpha <= 0.0) discard;
        alpha = min(alpha, 1.0);
    }
    // After every derivative this fragment takes. The depth prepass's Mesh program does the same, pixel for pixel (ES_NEAR_FADE).
    if (u_nearFade > 0.0 && u_camera.w > 0.5) {
        highp float keep = smoothstep(u_nearFade * 0.4, u_nearFade, 1.0 / gl_FragCoord.w);
        if (fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) >= keep) discard;
    }
#if defined(MESH_NORMALS) && defined(ES_VERTEX_COVERAGE)
    alpha *= clamp(v_color.a, 0.0, 1.0);
#endif
#ifdef MESH_NORMALS
    if (u_colorMapStrength > 0.0) {
        vec2 corner = u_colorMapFrameCorner.z > 0.5
            ? u_colorMapFrameCorner.xy : u_colorMapArea.xy - u_renderOrigin.xz;
        vec2 delta = P.xz - corner;
        vec2 axisX = u_colorMapAxes.xy, axisZ = u_colorMapAxes.zw;
        vec2 field = vec2(dot(delta, axisX), dot(delta, axisZ));
        vec2 fieldDx = vec2(dot(mapDx, axisX), dot(mapDx, axisZ));
        vec2 fieldDy = vec2(dot(mapDy, axisX), dot(mapDy, axisZ));
        AreaMapProjection area = projectAreaMap(field, fieldDx, fieldDy, vec4(vec2(0.0), u_colorMapArea.zw));
        if (area.inside) {
            vec4 wash = textureGrad(u_colorMap, area.uv, area.dx, area.dy);
            float up = u_colorMapFrom > 0.0 ? smoothstep(u_colorMapFrom * 0.8, u_colorMapFrom, height) : 1.0;
            albedo = mix(albedo, wash.rgb, wash.a * u_colorMapStrength * up);
        }
    }
#endif
    albedo *= light;
    SurfaceExt ext = surfaceExtNone(N);
    if (u_translucency > 0.0) {
        float through = u_translucency * leafTransmission;
        ext.scatter = vec4(albedo * 1.3 * u_translucencyColor.rgb, through * 0.5);
        ext.trans = vec4(through, u_thickness, 0.0, 0.0);
    }
    vec3 lit = applyLightingSurface(albedo, N, P, viewDir, 0.0, roughness, u_specular, mix(u_rootOcclusion, 1.0, height), ext);
${SCENE_LOG_DEPTH_GLSL}
    fragColor = vec4(lit, alpha);
#ifdef ES_GBUFFER
    fragSurface = vec4(packNormal(N), roughness, 0.75);
    fragAlbedo = vec4(albedo, 1.0);
#endif
}
#pragma end

`;

export const FOLIAGE_SHADER_TEMPLATE = makeBuiltinShaderTemplate('foliage', 'Foliage',
    'Plants that sway in the wind: a vertex bend by painted weights, two-sided and translucent, with an optional cutout texture.', FOLIAGE);
