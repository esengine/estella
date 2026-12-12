// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  waterShader.ts
 * @brief The Water built-in shader: waves, refraction, reflection, caustics, foam.
 *
 * The shader source lives with the module that installs it, not in the core's list of built-in shaders: a package that does not install the module carries none of it.
 */
import { makeBuiltinShaderTemplate } from '../render/builtinShaders';
import { CAUSTICS_GLSL, CAUSTIC_PARAMS, CAUSTIC_FIELD_PARAMS, WATER_ZONE_LAYER_GLSL, WATER_ZONE_LAYER_WGSL, WATER_ZONE_SHORE_GLSL, WATER_ZONE_SHORE_WGSL,
    waterReceiverNormalGlsl } from '../render/waterCaustics';
import { WATER_DETAIL_TILES, WATER_FOAM_NOISE_WIDTH, WATER_FOAM_TILE, WATER_GUST_WIDE_FACTOR, WATER_NOISE_PERIOD, WATER_RIPPLE_DEFAULTS } from '../render/waterTiling';
import { MOST_WATER_CAUSTIC_LAYERS, MOST_WATER_REFLECTION_STEPS } from '../render/qualitySettings/water';

const REFLECTION_GROWTH = 1.25;
const MOST_REFLECTION_GROWTH = 4;

export function waterReflectionGrowth(steps: number): number {
    const reach = (g: number, n: number): number => (g ** n - 1) / (g - 1);
    const want = reach(REFLECTION_GROWTH, MOST_WATER_REFLECTION_STEPS);
    if (steps >= MOST_WATER_REFLECTION_STEPS) return REFLECTION_GROWTH;
    if (steps <= 1 || reach(MOST_REFLECTION_GROWTH, steps) <= want) return MOST_REFLECTION_GROWTH;
    let lo = REFLECTION_GROWTH, hi = MOST_REFLECTION_GROWTH;
    for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (reach(mid, steps) < want) lo = mid; else hi = mid;
    }
    return hi;
}
import { WAVE_SET, WAVE_SET_SIZE } from './waves';
import { FIT_HDR_TARGET_GLSL, PIXEL_FOOTPRINT_GLSL, SCENE_COPY_GLSL, SCENE_FULL_COVERAGE_ALPHA, SCENE_LOG_DEPTH_GLSL, SURFACE_SUN_VISIBILITY_GLSL, VIEW_SPECULAR_AA_GLSL, WATER_SURFACE_GLSL } from '../render/shaderLib';
import { WAVELET_DIRECTIONS, WAVELET_READ_GLSL } from './waveletGrid';

// These lookups take XZ relative to the baked zone corner, in world units.
const WATER_ZONE_AT_GLSL = `float waterOceanHeight(vec2 reference) {
    return (u_oceanLevel - reference.x) + (u_oceanLevelLow - reference.y);
}
vec4 waterZoneAt(vec2 p, vec2 reference) {
    vec2 uv = p / max(u_zoneSize, vec2(1e-4));
    bool inside = all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)));
    ivec2 size = textureSize(u_zoneHeights, 0);
    vec2 f = clamp(uv, 0.0, 1.0) * vec2(size - 1);
    ivec2 i = min(ivec2(floor(f)), max(size - 2, ivec2(0)));
    vec2 t = f - vec2(i);
    vec4 a = texelFetch(u_zoneHeights, i, 0), b = texelFetch(u_zoneHeights, i + ivec2(1, 0), 0);
    vec4 c = texelFetch(u_zoneHeights, i + ivec2(0, 1), 0), d = texelFetch(u_zoneHeights, i + ivec2(1, 1), 0);
    vec4 ha = vec4(a.r * 65280.0 + a.g * 255.0, b.r * 65280.0 + b.g * 255.0, c.r * 65280.0 + c.g * 255.0, d.r * 65280.0 + d.g * 255.0) / 65535.0;
    float h = mix(mix(ha.x, ha.y, t.x), mix(ha.z, ha.w, t.x), t.y);
    // The depth is stored as its square root, so the shallows (where it draws the shore) are fine: squared before blending.
    vec2 da = mix(mix(a.ba * vec2(a.b, 1.0), b.ba * vec2(b.b, 1.0), t.x), mix(c.ba * vec2(c.b, 1.0), d.ba * vec2(d.b, 1.0), t.x), t.y);
    // The weather (u_waveHeight) raises a body's waves only as far as the wind has room to: w is that share, and z is put so that
    // u_waveHeight times it is the waves' height there.
    float e = textureLod(u_zoneExposure, waterZoneTexelUv(uv, vec2(textureSize(u_zoneExposure, 0))), 0.0).r;
    float height = (u_zoneHeight.x - reference.x) + (u_zoneHeightLow - reference.y) + h * u_zoneHeight.y;
    vec4 zone = vec4(height, da.x * u_zoneRange.w, da.y * u_zoneRange.y * mix(1.0, u_waveHeight, e) / max(u_waveHeight, 1e-3), e);
    return !inside && u_oceanOn > 0.5 ? vec4(waterOceanHeight(reference), 1e6, u_oceanWaves, 1.0) : zone;
}`;
const WATER_ZONE_AT_WGSL = `fn waterOceanHeight(reference : vec2f) -> f32 {
    return (mc.u_oceanLevel - reference.x) + (mc.u_oceanLevelLow - reference.y);
}
fn waterZoneAt(p : vec2f, reference : vec2f) -> vec4f {
    let uv = p / max(mc.u_zoneSize, vec2f(1e-4));
    let inside = all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
    let size = vec2i(textureDimensions(u_zoneHeights, 0));
    let f = clamp(uv, vec2f(0.0), vec2f(1.0)) * vec2f(size - vec2i(1));
    let i = min(vec2i(floor(f)), max(size - vec2i(2), vec2i(0)));
    let t = f - vec2f(i);
    let a = textureLoad(u_zoneHeights, i, 0);
    let b = textureLoad(u_zoneHeights, i + vec2i(1, 0), 0);
    let c = textureLoad(u_zoneHeights, i + vec2i(0, 1), 0);
    let d = textureLoad(u_zoneHeights, i + vec2i(1, 1), 0);
    let ha = vec4f(a.r * 65280.0 + a.g * 255.0, b.r * 65280.0 + b.g * 255.0, c.r * 65280.0 + c.g * 255.0, d.r * 65280.0 + d.g * 255.0) / 65535.0;
    let h = mix(mix(ha.x, ha.y, t.x), mix(ha.z, ha.w, t.x), t.y);
    // The depth is stored as its square root, so the shallows (where it draws the shore) are fine: squared before blending.
    let da = mix(mix(a.ba * vec2f(a.b, 1.0), b.ba * vec2f(b.b, 1.0), t.x), mix(c.ba * vec2f(c.b, 1.0), d.ba * vec2f(d.b, 1.0), t.x), t.y);
    let e = textureSampleLevel(u_zoneExposure, u_zoneExposure_s, waterZoneTexelUv(uv, vec2f(textureDimensions(u_zoneExposure, 0))), 0.0).r;
    if (!inside && mc.u_oceanOn > 0.5) { return vec4f(waterOceanHeight(reference), 1e6, mc.u_oceanWaves, 1.0); }
    let height = (mc.u_zoneHeight.x - reference.x) + (mc.u_zoneHeightLow - reference.y) + h * mc.u_zoneHeight.y;
    return vec4f(height, da.x * mc.u_zoneRange.w,
                 da.y * mc.u_zoneRange.y * mix(1.0, mc.u_waveHeight, e) / max(mc.u_waveHeight, 1e-3), e);
}`;
export const WATER_ZONE_FIELD_GLSL = `${WATER_ZONE_SHORE_GLSL}
vec4 waterZoneField(vec2 p) {
    vec2 uv = p / max(u_zoneSize, vec2(1e-4));
    vec4 f = waterZoneLayer(uv, 0.0);
    bool inside = all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)));
    if (!inside) return u_oceanOn > 0.5 ? vec4(1e6, 0.0, 0.0, 1.0) : vec4(-1.0, 0.0, 0.0, 0.0);
    return vec4(waterZoneShore(uv, f.r, u_zoneSize, u_zoneRange.x), (f.gb - 0.5) * 2.0 * u_zoneRange.z, f.a);
}`;
export const WATER_ZONE_FIELD_WGSL = `${WATER_ZONE_SHORE_WGSL}
fn waterZoneField(p : vec2f) -> vec4f {
    let uv = p / max(mc.u_zoneSize, vec2f(1e-4));
    let f = waterZoneLayer(uv, 0.0);
    let inside = all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
    if (!inside) {
        if (mc.u_oceanOn > 0.5) { return vec4f(1e6, 0.0, 0.0, 1.0); }
        return vec4f(-1.0, 0.0, 0.0, 0.0);
    }
    return vec4f(waterZoneShore(uv, f.r, mc.u_zoneSize, mc.u_zoneRange.x), (f.gb - vec2f(0.5)) * 2.0 * mc.u_zoneRange.z, f.a);
}`;
export const WATER_ZONE_SURF_GLSL = `float waterZoneSurf(vec2 p) {
    vec2 uv = p / max(u_zoneSize, vec2(1e-4));
    bool inside = all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)));
    float e = (textureLod(u_zoneExposure, waterZoneTexelUv(uv, vec2(textureSize(u_zoneExposure, 0))), 0.0).g - 0.5) * 2.0;
    return inside ? e * abs(e) * u_zoneRange.x : u_oceanOn > 0.5 ? 1e6 : -1.0;
}`;
export const WATER_ZONE_SURF_WGSL = `fn waterZoneSurf(p : vec2f) -> f32 {
    let uv = p / max(mc.u_zoneSize, vec2f(1e-4));
    let inside = all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
    let e = (textureSampleLevel(u_zoneExposure, u_zoneExposure_s, waterZoneTexelUv(uv, vec2f(textureDimensions(u_zoneExposure, 0))), 0.0).g - 0.5) * 2.0;
    if (inside) { return e * abs(e) * mc.u_zoneRange.x; }
    if (mc.u_oceanOn > 0.5) { return 1e6; }
    return -1.0;
}`;
export const WATER_ZONE_STILL_GLSL = `float waterZoneStill(vec2 p) {
    vec2 uv = p / max(u_zoneSize, vec2(1e-4));
    return textureLod(u_zoneExposure, waterZoneTexelUv(uv, vec2(textureSize(u_zoneExposure, 0))), 0.0).b;
}`;
export const WATER_ZONE_STILL_WGSL = `fn waterZoneStill(p : vec2f) -> f32 {
    let uv = p / max(mc.u_zoneSize, vec2f(1e-4));
    return textureSampleLevel(u_zoneExposure, u_zoneExposure_s, waterZoneTexelUv(uv, vec2f(textureDimensions(u_zoneExposure, 0))), 0.0).b;
}`;
const WATER_ZONE_STEEP_GLSL = `float waterZoneSteep(vec2 p) {
    vec2 uv = p / max(u_zoneSize, vec2(1e-4));
    return textureLod(u_zoneExposure, waterZoneTexelUv(uv, vec2(textureSize(u_zoneExposure, 0))), 0.0).a;
}`;
const WATER_ZONE_STEEP_WGSL = `fn waterZoneSteep(p : vec2f) -> f32 {
    let uv = p / max(mc.u_zoneSize, vec2f(1e-4));
    return textureSampleLevel(u_zoneExposure, u_zoneExposure_s, waterZoneTexelUv(uv, vec2f(textureDimensions(u_zoneExposure, 0))), 0.0).a;
}`;
export const WATER_SURF_GLSL = `vec3 waterSurf(float phase, float shore, float height, float time, float depth) {
    if (height <= 0.0 || u_surfLength <= 0.0) return vec3(0.0);
    float reach = u_surfLength * 4.0;
    if (shore > reach || shore < -reach * 0.05) return vec3(0.0);
    float celerity = sqrt(u_waveGravity * u_surfLength / 6.2831853) * u_surfSpeed;
    float u = fract(phase / u_surfLength + celerity * time / u_surfLength);
    float g = u > 0.8 ? smoothstep(0.0, 1.0, (u - 0.8) / 0.2) : 1.0 - smoothstep(0.0, 1.0, u / 0.8);
    float shoal = 1.0 - smoothstep(0.0, 1.0, (shore - reach * 0.25) / (reach * 0.75));
    float runUp = shore >= 0.0 ? 1.0 : 1.0 - smoothstep(0.0, 1.0, -shore / (reach * 0.05));
    float env = shoal * runUp;
    // A wave breaks only when it is steep for its length: a lake's small surf laps, the sea's breaks white.
    float steep = smoothstep(0.012, 0.045, height / u_surfLength);
    // Over ground whose depth is known the wave is the water's: it grows as the water shoals (Green's law, from half a length deep,
    // by a half at most), breaks where it would stand taller than 0.78 of the depth and runs on as a bore no taller than that, to a
    // sheet at the waterline. broken is how much of it the breaking has taken, none seaward of where it breaks.
    bool sounded = depth < u_zoneRange.w * 0.99;
    float d = max(depth, 0.0);
    float lifted = height * clamp(pow(u_surfLength / max(2.0 * d, 1e-4 * u_surfLength), 0.25), 1.0, 1.5);
    float held = 0.78 * d;
    float broken = sounded && lifted > held ? 1.0 - held / lifted : 0.0;
    float crest = sounded ? max(min(lifted, held), 0.18 * height) : height;
    // Unsounded, it breaks in the inner third of its reach, as it always did.
    float breaking = sounded ? smoothstep(0.0, 0.2, broken) : 1.0 - smoothstep(reach * 0.15, reach * 0.4, shore);
    // The crest whitens as it breaks, and the water behind it stays white a while.
    float white = breaking * steep * max(smoothstep(0.75, 1.0, g), (1.0 - smoothstep(0.0, 0.35, u)) * 0.8) * env;
    // Inshore of the break the surf is white water behind each bore,
    // thick just behind the bore, and thinning fast: by the time the next one comes a tenth of it is left, the bubbles having burst.
    float bore = steep * smoothstep(0.05, 0.5, broken) * (0.1 + 0.9 * exp(-5.0 * u)) * env;
    float swash = (1.0 - smoothstep(0.0, 0.18 * u_surfLength, shore)) * (1.0 - smoothstep(0.22, 0.65, u));
    // x how high it stands here, y how white it is, z how much of that white is water the breaking has churned (a bore's, which is
    // foam through and through, where a crest about to break is white only along its lip).
    return vec3(crest * g * g * env, max(max(white, bore), swash * steep * env * 0.74), smoothstep(0.05, 0.5, broken));
}
// The most the surf's sheet ever stands over the ground at shore (below zero: past the waterline), whatever its phase: the surface is
// held there, so that when the water has run back the ground it wetted is still under it and can be drawn wet (the fragment tells
// water from the film it leaves).
float waterSwashLift(float shore, float height, float depth) {
    if (height <= 0.0 || u_surfLength <= 0.0 || shore >= 0.0) return 0.0;
    return (depth < u_zoneRange.w * 0.99 ? 0.18 : 1.0) * height * (1.0 - smoothstep(0.0, 1.0, -shore / (u_surfLength * 0.2)));
}`;
export const WATER_SURF_WGSL = `fn waterSurf(phase : f32, shore : f32, height : f32, time : f32, depth : f32) -> vec3f {
    if (height <= 0.0 || mc.u_surfLength <= 0.0) { return vec3f(0.0); }
    let reach = mc.u_surfLength * 4.0;
    if (shore > reach || shore < -reach * 0.05) { return vec3f(0.0); }
    let celerity = sqrt(mc.u_waveGravity * mc.u_surfLength / 6.2831853) * mc.u_surfSpeed;
    let u = fract(phase / mc.u_surfLength + celerity * time / mc.u_surfLength);
    var g = 1.0 - smoothstep(0.0, 1.0, u / 0.8);
    if (u > 0.8) { g = smoothstep(0.0, 1.0, (u - 0.8) / 0.2); }
    let shoal = 1.0 - smoothstep(0.0, 1.0, (shore - reach * 0.25) / (reach * 0.75));
    var runUp = 1.0;
    if (shore < 0.0) { runUp = 1.0 - smoothstep(0.0, 1.0, -shore / (reach * 0.05)); }
    let env = shoal * runUp;
    let steep = smoothstep(0.012, 0.045, height / mc.u_surfLength);
    let sounded = depth < mc.u_zoneRange.w * 0.99;
    let d = max(depth, 0.0);
    let lifted = height * clamp(pow(mc.u_surfLength / max(2.0 * d, 1e-4 * mc.u_surfLength), 0.25), 1.0, 1.5);
    let held = 0.78 * d;
    var broken = 0.0;
    if (sounded && lifted > held) { broken = 1.0 - held / lifted; }
    var crest = height;
    if (sounded) { crest = max(min(lifted, held), 0.18 * height); }
    var breaking = 1.0 - smoothstep(reach * 0.15, reach * 0.4, shore);
    if (sounded) { breaking = smoothstep(0.0, 0.2, broken); }
    let white = breaking * steep * max(smoothstep(0.75, 1.0, g), (1.0 - smoothstep(0.0, 0.35, u)) * 0.8) * env;
    let bore = steep * smoothstep(0.05, 0.5, broken) * (0.1 + 0.9 * exp(-5.0 * u)) * env;
    let swash = (1.0 - smoothstep(0.0, 0.18 * mc.u_surfLength, shore)) * (1.0 - smoothstep(0.22, 0.65, u));
    return vec3f(crest * g * g * env, max(max(white, bore), swash * steep * env * 0.74), smoothstep(0.05, 0.5, broken));
}
fn waterSwashLift(shore : f32, height : f32, depth : f32) -> f32 {
    if (height <= 0.0 || mc.u_surfLength <= 0.0 || shore >= 0.0) { return 0.0; }
    var share = 1.0;
    if (depth < mc.u_zoneRange.w * 0.99) { share = 0.18; }
    return share * height * (1.0 - smoothstep(0.0, 1.0, -shore / (mc.u_surfLength * 0.2)));
}`;
// Where the water ahead of a breaker's crest goes as its lip goes over. It is laid along the profile of a plunging wave: from the crest
// forward and down round the outside of a tube to the lip's tip, then back along the inside of the tube, down its back wall to its
// foot, and out to where the water lay. over is how far the lip has gone, 0 a face only hollowed and 1 a lip come right round; the
// tube's width is what makes the crest's height with the lip's thickness. The water it is made of is all that lies within a third of
// the surf's length ahead of the crest, the flat water in front of the wave with its face, spread evenly along the profile: a curve
// drawn with the few points the face alone has is a row of corners, and the flat water needs none of its own.
// The water is carried to the profile no faster than the lip goes over (w): the profile is hollow from the first, and a wave only
// beginning to break given the whole of it showed the underside of the water through triangles of the mesh turned over.
// leaned is how far the water here is carried on by the lean, leanedCrest the crest's. xy: how much further on, how far up; zw: which way
// the surface faces there, in the same two directions (on, up): out from the tube's middle round its outside, in toward it round its inside.
const WATER_CURL_GLSL = `vec4 waterCurl(float ahead, float height, float crest, float over, float leaned, float leanedCrest) {
    if (ahead <= 0.0 || over <= 0.0 || crest <= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
    float skin = 0.15 * crest, r = (crest - 0.94 * skin) / 1.94;
    float start = 1.9199, tip = start - 2.4435 * over, foot = 4.3633;
    vec2 c = vec2(leanedCrest - (r + skin) * cos(start), crest - (r + skin) * sin(start));
    float t = clamp(ahead / (0.35 * u_surfLength), 0.0, 1.0);
    float outer = (start - tip) * (r + 0.5 * skin), inner = (foot - tip) * r;
    float along = min(t / 0.85, 1.0) * (outer + inner);
    vec2 here = vec2(ahead + leaned, height), to, faces;
    if (along < outer) {
        float k = along / max(outer, 1e-6), a = mix(start, tip, k);
        faces = vec2(cos(a), sin(a));
        to = c + (r + skin * (1.0 - k)) * faces;
    } else {
        float a = mix(tip, foot, (along - outer) / max(inner, 1e-6));
        faces = -vec2(cos(a), sin(a));
        to = c - r * faces;
    }
    float past = t > 0.85 ? smoothstep(0.0, 1.0, (t - 0.85) / 0.15) : 0.0, w = smoothstep(0.0, 1.0, over);
    faces = mix(vec2(0.0, 1.0), faces, w * (1.0 - past));
    float l = length(faces);
    return vec4((mix(to, here, past) - here) * w, l > 1e-3 ? faces / l : vec2(1.0, 0.0));
}`;
const WATER_CURL_WGSL = `fn waterCurl(ahead : f32, height : f32, crest : f32, over : f32, leaned : f32, leanedCrest : f32) -> vec4f {
    if (ahead <= 0.0 || over <= 0.0 || crest <= 0.0) { return vec4f(0.0, 0.0, 0.0, 1.0); }
    let skin = 0.15 * crest;
    let r = (crest - 0.94 * skin) / 1.94;
    let start = 1.9199;
    let tip = start - 2.4435 * over;
    let foot = 4.3633;
    let c = vec2f(leanedCrest - (r + skin) * cos(start), crest - (r + skin) * sin(start));
    let t = clamp(ahead / (0.35 * mc.u_surfLength), 0.0, 1.0);
    let outer = (start - tip) * (r + 0.5 * skin);
    let inner = (foot - tip) * r;
    let along = min(t / 0.85, 1.0) * (outer + inner);
    let here = vec2f(ahead + leaned, height);
    var to = here;
    var faces = vec2f(0.0, 1.0);
    if (along < outer) {
        let k = along / max(outer, 1e-6);
        let a = mix(start, tip, k);
        faces = vec2f(cos(a), sin(a));
        to = c + (r + skin * (1.0 - k)) * faces;
    } else {
        let a = mix(tip, foot, (along - outer) / max(inner, 1e-6));
        faces = -vec2f(cos(a), sin(a));
        to = c - r * faces;
    }
    var past = 0.0;
    if (t > 0.85) { past = smoothstep(0.0, 1.0, (t - 0.85) / 0.15); }
    let w = smoothstep(0.0, 1.0, over);
    faces = mix(vec2f(0.0, 1.0), faces, w * (1.0 - past));
    let l = length(faces);
    if (l > 1e-3) { faces = faces / l; } else { faces = vec2f(1.0, 0.0); }
    return vec4f((mix(to, here, past) - here) * w, faces);
}`;
export const WATER_BEND_GLSL = `vec4 waterBend(vec2 p, float span) {
    vec2 q = p / span;
    return vec4(p.x + span * 0.45 * sin(q.y * 0.73 + 1.3), p.y + span * 0.45 * sin(q.x * 0.61 + 2.7),
                0.3285 * cos(q.y * 0.73 + 1.3), 0.2745 * cos(q.x * 0.61 + 2.7));
}`;
const WATER_BEND_WGSL = `fn waterBend(p : vec2f, span : f32) -> vec4f {
    let q = p / span;
    return vec4f(p.x + span * 0.45 * sin(q.y * 0.73 + 1.3), p.y + span * 0.45 * sin(q.x * 0.61 + 2.7),
                 0.3285 * cos(q.y * 0.73 + 1.3), 0.2745 * cos(q.x * 0.61 + 2.7));
}`;

// The waves, written into the shader from the one table the CPU sums (waves.ts).
const num = (v: number): string => v.toFixed(6);
const WAVE_ROWS = WAVE_SET.map(([heading, length, height, speed]) => `(${num(heading)}, ${num(length)}, ${num(height)}, ${num(speed)})`);
const WAVES_GLSL = `const vec4 SET[${WAVE_SET_SIZE}] = vec4[${WAVE_SET_SIZE}](${WAVE_ROWS.map((r) => `vec4${r}`).join(', ')});`;
const WAVES_WGSL = `var wave = array<vec4f, ${WAVE_SET_SIZE}>(${WAVE_ROWS.map((r) => `vec4f${r}`).join(', ')});`;
/** One wave's arguments to `peakedWave`: its turn off the wind, its frequency and its speed as multiples of the longest's, its share of the height. */
const waveArgs = ([heading, length, height, speed]: readonly [number, number, number, number]): string => {
    const a = heading * Math.PI / 180;
    return `${num(Math.cos(a))}, ${num(Math.sin(a))}, ${num(1 / length)}, ${num(speed / Math.sqrt(length))}, ${num(height)}`;
};
const SLOPES_GLSL = WAVE_SET.map((w, i) => i === 0
    ? `    vec3 sum = peakedWave(bend.xy, along, k, run, far, ${waveArgs(w)}, squeeze);\n    float weightSum = ${num(w[2])};`
    : `    if (u_waveCount > ${i}.5) { sum += peakedWave(bend.xy, along, k, run, far, ${waveArgs(w)}, squeeze); weightSum += ${num(w[2])}; }`).join('\n');

/** Where in the ripple atlas (rippleGpu.ts RippleAtlas) a grid's uv is read: kept a texel inside its column, so a neighbour's read never
 *  takes from the grid beside it. */
const RIPPLE_AT_GLSL = `vec2 rippleAt(vec2 uv, vec4 rect, float texel) {
    return rect.xy + clamp(uv, vec2(0.5 * texel), vec2(1.0 - 0.5 * texel)) * rect.zw;
}
vec2 rippleWindowPoint(vec2 local, vec2 high, vec2 low, vec2 windowHigh, vec2 windowLow) {
    return local + ((high - windowHigh) + (low - windowLow));
}`;
const RIPPLE_AT_WGSL = `fn rippleAtVertex(uv : vec2f, rect : vec4f, texel : f32) -> vec2f {
    return rect.xy + clamp(uv, vec2f(0.5 * texel), vec2f(1.0 - 0.5 * texel)) * rect.zw;
}`;

const WATER_RIPPLE_HEIGHT_GLSL = `// The height the ripples lift the surface by at p, fading out toward the edge of their window as the shading's slope does. A mesh of
// cell-sized cells draws them as the waves are drawn (waveFade): their shortest, four grid cells, not at all below three mesh cells to it
// and wholly from six; a coarser ring keeps them in its shading only, where a ring too coarse for them would fold into faces turned away.
float waterRippleHeight(vec2 windowPoint, float cell) {
    if (u_rippleOn < 0.5) return 0.0;
    vec2 ru = windowPoint / max(u_rippleSize, 1e-4);
    vec2 edge = min(ru, 1.0 - ru);
    if (min(edge.x, edge.y) <= 0.0) return 0.0;
    float fade = cell > 0.0 ? clamp((4.0 * u_rippleSize * u_rippleTexel / cell - 3.0) / 3.0, 0.0, 1.0) : 1.0;
    if (fade <= 0.0) return 0.0;
    return textureLod(u_rippleMap, rippleAt(ru, u_rippleRect, u_rippleTexel), 0.0).r * smoothstep(0.0, 0.15, min(edge.x, edge.y)) * fade;
}`;

/**
 * How many of a level's texels stand for one cell of what reads it: a level keeps the waves a cell of WAVE_FIELD_OVERSAMPLE of its texels
 * can hold, so they are sampled that many times finer than they are drawn and linear filtering does not shave the crests (waveField.ts).
 */
export const WAVE_FIELD_OVERSAMPLE = 2;
/** A band fades in from three to six cells per wavelength. */
export const WAVE_FADE_CELLS = 3;

// The waves as the wave field holds them (waveField.ts): a stack of square levels about the eye, each twice the one inside it, laid as
// tiles of the surface atlas (u_rippleMap) from its corner, u_waveField.w to a row. u_waveField: (atlas u a level is wide, atlas v a level
// is high, levels, levels to a row); u_waveFieldAt: (the eye x and z the field was baked about, level 0's texel in world units, texels
// along a level's side); u_waveFieldPhase.xy: a vertex of the mesh, whose lattice every level's texel centres lie on;
// u_waveFieldPhase.z: the index of the shared calm tile, or past the last level if no calm tile is needed.
const WATER_MESH_MODE_GLSL = `#ifdef WATER_STATIC_MESH
const bool waterManagedSurface = false;
#else
const bool waterManagedSurface = true;
#endif
`;

const WAVE_FIELD_GLSL = `${WATER_MESH_MODE_GLSL}// Where level l starts (its first texel's corner): the eye snapped to the level's texels on the mesh's lattice, so they stay where they
// are as the eye moves and a vertex finds the texel centred on it.
vec2 waveFieldOrigin(float l) {
    float c = u_waveFieldAt.z * exp2(l);
    return floor((u_waveFieldAt.xy - u_waveFieldPhase.xy) / c) * c + u_waveFieldPhase.xy - (0.5 * u_waveFieldAt.w + 0.5) * c;
}
vec4 waveFieldLevel(vec2 p, float l) {
    float tileLevel = min(l, u_waveFieldPhase.z);
    float c = u_waveFieldAt.z * exp2(l);
    float n = u_waveFieldAt.w;
    vec2 uv = clamp((p - waveFieldOrigin(l)) / (c * n), vec2(0.5 / n), vec2(1.0 - 0.5 / n));
    vec2 tile = vec2(mod(tileLevel, u_waveField.w), floor(tileLevel / u_waveField.w));
    return textureLod(u_rippleMap, (tile + uv) * u_waveField.xy, 0.0);
}
/// The waves at p for a mesh cell of \`cell\`, read from the level made for it (a level holds only the waves at least three of its
/// cells long, fading in to six) or the first after it that holds p: height, the slope along x and z, and how tall the swell stands there
/// over the open sea's (1 where nothing in the water acts). Past the field the water is calm.
vec4 waveField(vec2 p, float cell) {
    if (!waterManagedSurface || u_waveFieldOn < 0.5) return vec4(0.0, 0.0, 0.0, 1.0);
    float top = u_waveField.z - 1.0;
    vec2 d = abs(p - u_waveFieldAt.xy);
    // How many levels out p lies: level l holds p while this is under l (a texel of margin each side).
    float reach = log2(max(max(d.x, d.y) / ((0.5 * u_waveFieldAt.w - 2.0) * u_waveFieldAt.z), 1e-6));
    float l = max(log2(max(cell, 1e-6) / (${WAVE_FIELD_OVERSAMPLE}.0 * u_waveFieldAt.z)), max(reach, -1.0) + 1.0);
    l = max(l, 0.0);
    if (l > top) {
        if (reach > top) return vec4(0.0, 0.0, 0.0, 1.0);
        return waveFieldLevel(p, top);
    }
    float l0 = floor(l);
    vec4 a = waveFieldLevel(p, l0);
    float f = l - l0;
    return f < 1e-3 || l0 >= top ? a : mix(a, waveFieldLevel(p, l0 + 1.0), f);
}`;

/**
 * The pass that bakes one level of the wave field: u_bakeA = (level origin x, z, texel in world units, its tile's first atlas texel x),
 * u_bakeB.x its first atlas texel y.
 * The waves are the set Waters.sample sums (waves.ts), each faded out where it is shorter than six texels and gone under three, as the mesh
 * fades what its cells cannot hold: what a level holds is what a footprint of its texel can show.
 */
export const WAVE_FIELD_SHADER = `#pragma shader "Water Wave Field"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_waveLength float default(1600)
#pragma param u_waveHeight float default(1)
#pragma param u_waveDirection float default(0)
#pragma param u_waveSpeed float default(1)
#pragma param u_waveGravity float default(981)
#pragma param u_waveCount float default(${WAVE_SET_SIZE})
#pragma param u_waveletState texture default(black) texel(data)
#pragma param u_waveletAt vec4 default(0,0,1,128)
#pragma param u_waveletTiles vec4 default(1024,512,8,8)
#pragma param u_waveletFar texture default(black) texel(data)
#pragma param u_waveletFarAt vec4 default(0,0,1,128)
#pragma param u_waveletFarTiles vec4 default(1,1,0,8)
#pragma param u_waveletOn float default(0)
#pragma param u_bakeA vec4 default(0,0,1,0)
#pragma param u_bakeB vec4 default(0,0,0,0)
#pragma fragment
precision highp float;
out vec4 fragColor;
${WATER_BEND_GLSL}
${WAVELET_READ_GLSL}
void main() {
    if (u_bakeB.y > 0.5) { fragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    vec2 texel = gl_FragCoord.xy - vec2(u_bakeA.w, u_bakeB.x);
    float cell = u_bakeA.z;
    vec2 p = u_bakeA.xy + texel * cell;
    vec4 bend = waterBend(p, u_waveLength);
    float time = u_time.x;
    ${WAVES_GLSL}
    float base = radians(u_waveDirection);
    float height = 0.0;
    for (int i = 0; i < ${WAVE_SET_SIZE}; ++i) {
        if (float(i) >= u_waveCount) break;
        float length_ = u_waveLength * SET[i].y;
        float fade = clamp((length_ / (${WAVE_FIELD_OVERSAMPLE}.0 * cell) - ${WAVE_FADE_CELLS}.0) / ${WAVE_FADE_CELLS}.0, 0.0, 1.0);
        if (fade > 0.0) {
            float k = 6.2831853 / length_;
            float a = base + radians(SET[i].x);
            vec2 d = vec2(sin(a), cos(a));
            float theta = k * dot(d, bend.xy) - sqrt(u_waveGravity * k) * u_waveSpeed * SET[i].w * time;
            float e = exp(sin(theta) - 1.0);
            height += u_waveHeight * SET[i].z * e * fade;
        }
    }
    // What stands in the water makes of the waves (waveletGrid.ts): each band's headings at their amplitudes, less the open sea's, with the
    // same shape and bent place as the waves summed above. Near the eye the live grid, past it the zone's settled one where it has been
    // baked; nothing past them, fading out over the last tenth. Alpha: how tall the swell stands here over the open sea's, the square root of
    // its energy over the open sea's in the bands this level holds (1 where nothing acts), which the Water fragment calms the small
    // ripples the wind raises by: behind a breakwater the water is still, not only lower.
    float moreHeight = 0.0;
    vec2 more = vec2(0.0);
    float share = 1.0;
    if (u_waveletOn > 0.5) {
        bool settled = u_waveletFarTiles.z > 0.5;
        vec2 rel = (p - (settled ? u_waveletFarAt.xy : u_waveletAt.xy)) / (settled ? u_waveletFarAt.z * u_waveletFarAt.w : u_waveletAt.z * u_waveletAt.w);
        float inside = min(min(rel.x, rel.y), min(1.0 - rel.x, 1.0 - rel.y));
        if (inside > 0.0) {
            float edge = smoothstep(0.0, 0.1, inside);
            float energy = 0.0, openEnergy = 0.0;
            for (int b = 0; b < ${WAVE_SET_SIZE}; ++b) {
                if (float(b) >= min(u_waveCount, u_waveletTiles.z)) break;
                float length_ = u_waveLength * SET[b].y;
                float fade = clamp((length_ / (${WAVE_FIELD_OVERSAMPLE}.0 * cell) - ${WAVE_FADE_CELLS}.0) / ${WAVE_FADE_CELLS}.0, 0.0, 1.0);
                if (fade <= 0.0) break; // The remaining bands are shorter still.
                float k = 6.2831853 / length_;
                float omega = sqrt(u_waveGravity * k) * u_waveSpeed * SET[b].w;
                for (int q = 0; q < ${WAVELET_DIRECTIONS / 4}; ++q) {
                    vec4 open = waveletAmbient4(b, q);
                    vec4 here = waveletRead4(u_waveletAt, b, q, p);
                    energy += dot(here, here);
                    openEnergy += dot(open, open);
                    vec4 a = (here - open) * u_waveHeight;
                    if (dot(a, a) < 1e-10 * u_waveHeight * u_waveHeight) continue;
                    for (int c = 0; c < 4; ++c) {
                        vec2 d = waveletHeading(b, q * 4 + c);
                        float theta = k * dot(d, bend.xy) - omega * time;
                        float e = exp(sin(theta) - 1.0);
                        moreHeight += a[c] * e * fade;
                        more += d * (a[c] * e * cos(theta) * k * fade);
                    }
                }
            }
            moreHeight *= edge;
            more *= edge;
            share = mix(1.0, sqrt(energy / max(openEnergy, 1e-12)), edge * step(1e-12, openEnergy));
        }
    }
    // Read at the bent place: the slope at the true one is the chain rule through the bend (waves.ts waveBend). The summed waves' slope is
    // the Water shader's own; green and blue carry only what the wavelets add to it.
    fragColor = vec4(height + moreHeight, more.x + more.y * bend.w, more.y + more.x * bend.z, share);
}
#pragma end
`;

// Select the source inside the function so the WGSL twin gives the call one name in both variants.
const WAVE_HEIGHT = `float waterWaveHeight(vec2 p, float time, float cell) {
#ifdef WATER_ANALYTIC_WAVES
    vec2 at = waterBend(p, u_waveLength).xy;
    ${WAVES_GLSL}
    float height = 0.0;
    float base = radians(u_waveDirection);
    for (int i = 0; i < ${WAVE_SET_SIZE}; ++i) {
        if (float(i) >= u_waveCount) break;
        float length_ = u_waveLength * SET[i].y;
        float k = 6.2831853 / length_;
        float a = base + radians(SET[i].x);
        vec2 d = vec2(sin(a), cos(a));
        float omega = sqrt(u_waveGravity * k) * u_waveSpeed * SET[i].w;
        float fade = cell > 0.0 ? clamp((length_ / cell - ${WAVE_FADE_CELLS}.0) / ${WAVE_FADE_CELLS}.0, 0.0, 1.0) : 1.0;
        height += u_waveHeight * SET[i].z * exp(sin(k * dot(d, at) - omega * time) - 1.0) * fade;
    }
    return height;
#else
    return waveField(p, cell).r;
#endif
}`;

// How far the chop moves the water resting at p (waves.ts waveChopAt), each wave faded as the mesh fades its height for a cell of \`cell\`.
const WATER_CHOP = `vec2 waterChop(vec2 p, float time, float cell) {
    if (u_waveChop <= 0.0) return vec2(0.0);
    vec2 at = waterBend(p, u_waveLength).xy;
    ${WAVES_GLSL}
    vec2 carry = vec2(0.0);
    float base = radians(u_waveDirection);
    for (int i = 0; i < ${WAVE_SET_SIZE}; ++i) {
        if (float(i) >= u_waveCount) break;
        float length_ = u_waveLength * SET[i].y;
        float fade = cell > 0.0 ? clamp((length_ / cell - ${WAVE_FADE_CELLS}.0) / ${WAVE_FADE_CELLS}.0, 0.0, 1.0) : 1.0;
        if (fade <= 0.0) continue;
        float k = 6.2831853 / length_;
        float a = base + radians(SET[i].x);
        vec2 d = vec2(sin(a), cos(a));
        float theta = k * dot(d, at) - sqrt(u_waveGravity * k) * u_waveSpeed * SET[i].w * time;
        carry += d * (SET[i].z * exp(sin(theta) - 1.0) * cos(theta) * fade);
    }
    return carry * (u_waveHeight * u_waveChop);
}`;
const WATER_CHOP_WGSL = `fn waterChop(p : vec2f, time : f32, cell : f32) -> vec2f {
    if (mc.u_waveChop <= 0.0) { return vec2f(0.0); }
    let at = waterBend(p, mc.u_waveLength).xy;
    ${WAVES_WGSL}
    var carry = vec2f(0.0);
    let base = radians(mc.u_waveDirection);
    for (var i : i32 = 0; i < ${WAVE_SET_SIZE}; i = i + 1) {
        if (f32(i) >= mc.u_waveCount) { break; }
        let spec = wave[i];
        let span = mc.u_waveLength * spec.y;
        var fade = 1.0;
        if (cell > 0.0) { fade = clamp((span / cell - ${WAVE_FADE_CELLS}.0) / ${WAVE_FADE_CELLS}.0, 0.0, 1.0); }
        if (fade <= 0.0) { continue; }
        let k = 6.2831853 / span;
        let a = base + radians(spec.x);
        let d = vec2f(sin(a), cos(a));
        let theta = k * dot(d, at) - sqrt(mc.u_waveGravity * k) * mc.u_waveSpeed * spec.w * time;
        carry = carry + d * (spec.z * exp(sin(theta) - 1.0) * cos(theta) * fade);
    }
    return carry * (mc.u_waveHeight * mc.u_waveChop);
}`;

const SURFACE_WAVES = `float waterPixelFootprint(vec4 axes) {
    // The longest projected direction can lie between the screen axes when the camera rolls.
    return pixelFootprintMajorAxis(vec3(axes.xy, 0.0), vec3(axes.zw, 0.0));
}

vec2 waterTiledUv(vec2 world, vec2 local, vec2 drift, float tile, vec4 phase) {
    vec2 worldUv = (world + drift) / tile;
    vec2 localUv = (local + drift) / tile + phase.xy;
    return vec2(phase.z > 0.5 ? localUv.x : worldUv.x, phase.w > 0.5 ? localUv.y : worldUv.y);
}
float waterHash(vec2 p) {
    // The hash coefficients are integer fractions of a common period.
    // Keep the lattice seed identical on either side of the period, including negative cells.
    ivec2 cell = ivec2(mod(p, ${WATER_NOISE_PERIOD}.0));
    p = vec2((cell * ivec2(1031, 1030)) % ${WATER_NOISE_PERIOD}) / ${WATER_NOISE_PERIOD}.0;
    p += dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x);
}
float waterNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(waterHash(i), waterHash(i + vec2(1.0, 0.0)), f.x),
               mix(waterHash(i + vec2(0.0, 1.0)), waterHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// The normal map mips describe mean slopes. Keep the variance lost to
// filtering in the specular lobe. Integrate three bands in each tile over
// the pixel footprint, in the same squared-alpha space as the view filter.
float rippleKernel(float pixel, float shelter) {
    if (u_rippleVariance <= 0.0 || u_rippleStrength <= 0.0 || shelter <= 0.0) return 0.0;
    vec3 span = u_rippleLength * u_rippleTile * vec3(1.0, u_rippleFineSize, u_rippleWideSize);
    vec3 width = vec3(pixel) / max(span, vec3(1e-4));
    vec3 loss = 0.25 * smoothstep(vec3(0.005), vec3(0.025), width)
              + 0.50 * smoothstep(vec3(0.02), vec3(0.1), width)
              + 0.25 * smoothstep(vec3(0.1), vec3(0.5), width);
    vec3 weights = vec3(u_rippleWeight, u_rippleFineWeight, u_rippleWideWeight);
    float rms = u_rippleVariance * u_rippleStrength * shelter;
    return min(0.18, rms * rms * dot(loss, weights * weights));
}
/// The slope of the ripples the wind raises at p: three reads of the ripple map (u_detailMap: the engine's own, default(ripples), unless a material
/// gives another) at sizes that share no multiple, each carried its own way downwind, so no one size's repeat shows; and gusts, slow patches where
/// the wind ruffles the water and slicks where it does not (u_rippleGusts). px is how far p moves a pixel right and up: the map's mips flatten what a pixel cannot hold.
vec2 rippleSlope(vec2 p, vec2 local, float time, vec4 px) {
    float tile = u_rippleLength * u_rippleTile;
    float fine = tile * u_rippleFineSize;
    float wide = tile * u_rippleWideSize;
    vec3 repeats = vec3(tile, fine, wide);
    float footprint = waterPixelFootprint(px);
    // The longest built-in ripple spans half a repeat. Fade the slope between
    // two pixels per wave and one, so RGBA8 mip rounding leaves no constant tilt.
    vec3 weights = vec3(u_rippleWeight, u_rippleFineWeight, u_rippleWideWeight)
        * (1.0 - smoothstep(repeats * 0.25, repeats * 0.5, vec3(footprint)));
    if (u_rippleStrength == 0.0 || all(equal(weights, vec3(0.0)))) return vec2(0.0);

    float base = radians(u_waveDirection);
    float turn = radians(u_rippleTurn);
    vec2 along = vec2(sin(base), cos(base));
    vec2 aside = vec2(sin(base + turn), cos(base + turn));
    // Each layer is carried at the speed deep water gives the waves it mostly holds, a quarter of its repeat long.
    vec3 run = sqrt(u_waveGravity * repeats / 25.1327412) * (u_waveSpeed * time);
    vec2 uvA = waterTiledUv(p, local, -along * run.x, tile, vec4(u_ripplePhase.xy, u_rippleWidePhase.zw));
    vec2 uvB = waterTiledUv(p.yx, local.yx, -aside.yx * run.y, fine, vec4(u_ripplePhase.zw, u_rippleWidePhase.zw)) + 0.4;
    vec2 uvC = waterTiledUv(p, local, aside * run.z, wide, u_rippleWidePhase) + 0.7;
    vec2 a = textureGrad(u_detailMap, uvA, px.xy / tile, px.zw / tile).rg * 2.0 - 1.0;
    vec2 b = textureGrad(u_detailMap, uvB, px.yx / fine, px.wz / fine).ba * 2.0 - 1.0;
    vec2 c = textureGrad(u_detailMap, uvC, px.xy / wide, px.zw / wide).ba * 2.0 - 1.0;
    vec2 slope = a / sqrt(max(1.0 - dot(a, a), 0.0625)) * weights.x + (b / sqrt(max(1.0 - dot(b, b), 0.0625))).yx * weights.y
        + c / sqrt(max(1.0 - dot(c, c), 0.0625)) * weights.z;
    float gust = 1.0;
    if (u_rippleGusts > 0.0) {
        vec2 gustPoint = local / u_gustSize + u_rippleGustPhase.xy;
        vec2 broadGustPoint = local / (u_gustSize * ${WATER_GUST_WIDE_FACTOR}) + u_rippleGustPhase.zw;
        float paws = waterNoise(gustPoint + along * (time * 0.11)) * 0.6 + waterNoise(broadGustPoint - aside * (time * 0.03)) * 0.4;
        gust = mix(1.0, mix(u_gustCalm, u_gustRuffle, smoothstep(0.3, 0.7, paws)), u_rippleGusts);
    }
    return slope * (u_rippleStrength * gust);
}

/// The slope of the water's surface at p (d height / d x, d height / d z) and how near the waves are to a crest, 0 to 1.
/// The set's waves, each a peaked sine (exp(sin - 1)) whose crests are narrower than its troughs. Summed per pixel, not read from the wave
/// field: a far pixel lies only in a coarse level, whose texel is many times what the pixel spans across, and the crests seen low toward
/// the horizon would be filtered out (waveField.ts). The field holds the heights the mesh is lifted by.
// One of them: xy its slope, without its height; z its crest. fold gains how the chop squeezes the water along its heading (waves.ts
// waveChopAt), without the chop or the height: d (x) d times the turn of e cos theta, k a unit of the bent place.
vec3 peakedWave(vec2 at, vec2 along, float k, float run, float far, float turnCos, float turnSin, float perLength, float perRun, float share,
                inout vec3 fold) {
    vec2 d = vec2(along.x * turnCos + along.y * turnSin, along.y * turnCos - along.x * turnSin);
    float theta = k * perLength * dot(d, at) - run * perRun;
    float s = sin(theta), c = cos(theta);
    float e = exp(s - 1.0);
    // A wave much shorter than a pixel is noise, not a wave: it fades out with distance.
    float near = share * e * k * perLength * clamp(1.0 - far * perLength, 0.0, 1.0);
    fold += vec3(d.x * d.x, d.x * d.y, d.y * d.y) * (near * (c * c - s));
    return vec3(d * (near * c), e * share);
}
// The slope at p as waveSlope gives it, and the chop's move's Jacobian less the identity (rows: d/dx, d/dz of the x move, then of the z
// move), per unit of u_waveHeight's waves: waves.ts waveChopAt.
vec2 waveSlopeFold(vec2 p, float time, float far, out float crest, out vec4 fold) {
    float base = radians(u_waveDirection);
    vec2 along = vec2(sin(base), cos(base));
    vec4 bend = waterBend(p, u_waveLength);
    float k = 6.2831853 / u_waveLength;
    float run = sqrt(u_waveGravity * k) * u_waveSpeed * time;
    vec3 squeeze = vec3(0.0);
${SLOPES_GLSL}
    vec2 slope = sum.xy * u_waveHeight;
    crest = sum.z / weightSum;
    squeeze *= u_waveHeight * u_waveChop;
    fold = vec4(squeeze.x + squeeze.y * bend.w, squeeze.x * bend.z + squeeze.y, squeeze.y + squeeze.z * bend.w, squeeze.y * bend.z + squeeze.z);
    return vec2(slope.x + slope.y * bend.w, slope.y + slope.x * bend.z);
}
vec2 waveSlope(vec2 p, float time, float waveSpan, out float crest) {
    vec4 fold;
    return waveSlopeFold(p, time, waveSpan, crest, fold);
}
// The slope of the chopped surface from the slope where its water rested: through the inverse transpose of the move (I + fold), whose
// determinant is how much of its area the surface keeps there (below 1 squeezed, at 0 folded over).
vec2 waterChopSlope(vec2 slope, vec4 fold, out float area) {
    float a = 1.0 + fold.x, b = fold.y, c = fold.z, d = 1.0 + fold.w;
    area = a * d - b * c;
    if (abs(area) < 1e-4) return slope;
    return vec2(d * slope.x - c * slope.y, a * slope.y - b * slope.x) / area;
}

// Each normal layer has its own tile and drift. Explicit gradients let mips flatten details smaller than a pixel.
vec2 detailSlope(vec2 p, vec2 local, float time, vec4 px) {
    vec2 slope = vec2(0.0);
    if (u_detailStrength0 > 0.0) {
        vec2 uv = waterTiledUv(p, local, u_detailFlow0 * time, u_detailTile0, u_waterDetailPhase0);
        vec2 n = textureGrad(u_detailMap, uv, px.xy / u_detailTile0, px.zw / u_detailTile0).rg * 2.0 - 1.0;
        slope += n / sqrt(max(1.0 - dot(n, n), 0.0625)) * u_detailStrength0;
    }
    if (u_detailStrength1 > 0.0) {
        vec2 uv = waterTiledUv(p, local, u_detailFlow1 * time, u_detailTile1, u_waterDetailPhase1);
        vec2 n = textureGrad(u_detailMap, uv, px.xy / u_detailTile1, px.zw / u_detailTile1).ba * 2.0 - 1.0;
        slope += n / sqrt(max(1.0 - dot(n, n), 0.0625)) * u_detailStrength1;
    }
    return slope;
}

/// The slope of the surface at p and how near it is to a crest: the waves, amp times as high as u_waveHeight says, and the ripples they carry,
/// calm of their strength, flattened with distance.
/// What stands in the water makes of the waves at p (waveletGrid.ts), as the wave field holds it: xy the slope it adds, z how tall the swell
/// stands over the open sea's. Outside the grid nothing, and the open sea's swell.
vec3 waveletSlope(vec2 p, vec4 px) {
    if (!waterManagedSurface || u_waveletRect.w < 0.5) return vec3(0.0, 0.0, 1.0);
    vec2 rel = (p - u_waveletRect.xy) / u_waveletRect.z;
    if (any(lessThan(rel, vec2(0.0))) || any(greaterThan(rel, vec2(1.0)))) return vec3(0.0, 0.0, 1.0);
    return waveField(p, 0.5 * min(length(px.xy), length(px.zw))).gba;
}
vec2 waterSurface(vec2 p, vec2 ripplePoint, float time, float waveSpan, vec4 px, float amp, float calm, out float crest, out float area) {
    vec3 wavelet = waveletSlope(p, px);
    vec4 fold;
    vec2 slope = (waveSlopeFold(p, time, waveSpan, crest, fold) + wavelet.xy) * amp;
    slope = waterChopSlope(slope, fold * amp, area);
    // Where something stands in the swell's way, the ripples on it and its crests go with it: the water in a breakwater's shadow is still,
    // not only lower. Where the shallows lift the swell they stay as the open sea's.
    float sheltered = calm * clamp(wavelet.z, 0.0, 1.0);
    // The normalized wave phase still has peaks when the local wave height is zero.
    crest *= u_waveHeight * amp > 0.0 ? sheltered : 0.0;
    area = 1.0 - (1.0 - area) * sheltered;
    return slope + rippleSlope(p, ripplePoint, time, px) * sheltered;
}`;

const waterZoneSample = (heightReference: string) => `    vec2 zoneUv = zonePoint / max(u_zoneSize, vec2(1e-4));
    bool zoneIn = all(greaterThanEqual(zoneUv, vec2(0.0))) && all(lessThanEqual(zoneUv, vec2(1.0)));
    bool zoneOn = waterManagedSurface && u_zoneOn > 0.5 && u_waveSpace > 0.5;
    bool zoneRead = zoneOn && (zoneIn || u_oceanOn < 0.5);
    vec4 zoneTex = vec4(0.5, 0.5, 0.5, 1.0);
    vec4 zone = vec4(waterOceanHeight(${heightReference}), 1e6, u_oceanWaves, 1.0);
    if (zoneRead) {
        zoneTex = waterZoneLayer(zoneUv, 0.0);
        zone = waterZoneAt(zonePoint, ${heightReference});
    }
    float shoreDist = !zoneOn ? 1e6 : zoneIn ? waterZoneShore(zoneUv, zoneTex.r, u_zoneSize, u_zoneRange.x) : u_oceanOn > 0.5 ? 1e6 : -1.0;
    float shoreDepth = zoneOn ? zone.y : 1e6;
    // How high the waves stand (a multiple of u_waveHeight), and the share of them kept toward the shore, which calms the small ripples and the crests too.
    float calm = !zoneOn ? 1.0 : zoneIn ? zoneTex.a : 1.0;
    float damp = zoneOn ? zone.z * calm : 1.0;
    vec2 flow = zoneOn && zoneIn ? (zoneTex.gb - 0.5) * 2.0 * u_zoneRange.z : vec2(0.0);`;

const SURFACE_SLOPE = `// How far the two copies a current carries have gone (x, y, in seconds of the current) and how much of the first is seen (z).
vec3 waterFlowPhase(float time) {
    float cycle = max(u_flowCycle, 0.1);
    float ph0 = fract(time / cycle);
    return vec3(ph0 * cycle, fract(time / cycle + 0.5) * cycle, 1.0 - abs(2.0 * ph0 - 1.0));
}
vec2 surfaceSlope(vec2 wp, vec2 waterPoint, vec2 zonePoint, vec2 local, vec2 high, vec2 low,
                  float time, float waveSpan, vec4 px, vec4 zone, bool zoneOn, bool zoneRead, float shoreDist, vec2 flow,
                  vec4 flowPx, float damp, float calm, float surfStep, out float crest, out float ripFoam, out vec3 surf, out vec2 toSea,
                  out float rainNear, out float area) {
    // The surf: its height across the shore distance gives its slope along the way to the shore, and where it breaks it is white.
    float still = zoneRead ? waterZoneStill(zonePoint) : 1.0;
    float surfH = zoneOn ? u_surfHeight * u_waveHeight * zone.z * zone.w * still : 0.0;
    toSea = vec2(0.0);
    surf = vec3(0.0);
    float surfRise = 0.0;
    // The surf's reach (waterSurf), a step wider for the two reads of its rise: further from the shore it is nothing, and takes no reads to say so.
    float surfReach = u_surfLength * 4.0;
    if (zoneRead && surfH > 0.0 && u_surfLength > 0.0 && shoreDist <= surfReach + surfStep && shoreDist >= -surfReach * 0.05 - surfStep) {
        float surfDist = waterZoneSurf(zonePoint);
        toSea = vec2(waterZoneSurf(zonePoint + vec2(surfStep, 0.0)) - waterZoneSurf(zonePoint - vec2(surfStep, 0.0)),
                     waterZoneSurf(zonePoint + vec2(0.0, surfStep)) - waterZoneSurf(zonePoint - vec2(0.0, surfStep))) / (2.0 * surfStep);
        // A distance to the shore climbs one unit a unit everywhere but on the ridge between two shores, where it turns back: there the way to
        // the shore is no one way, and the surf's slope fades out rather than flipping on a line.
        toSea *= smoothstep(0.55, 0.9, length(toSea));
        surf = waterSurf(surfDist, shoreDist, surfH, time, zone.y);
        surfRise = (waterSurf(surfDist + surfStep * 0.5, shoreDist + surfStep * 0.5, surfH, time, zone.y).x
                  - waterSurf(surfDist - surfStep * 0.5, shoreDist - surfStep * 0.5, surfH, time, zone.y).x) / surfStep;
    }
    vec2 ripSlope = vec2(0.0);
    ripFoam = 0.0;
    vec2 rainSlope = vec2(0.0);
    rainNear = 0.0;
    // The distant water's program (WATER_FAR) is drawn only past both windows below, which follow the eye (the plugin keeps them inside
    // its near tiles): it carries none of their reads, and a phone's compiler holds no registers for code no pixel there takes.
#ifndef WATER_FAR
    // The ripples at this pixel: their height on four sides gives the slope they add, and the foam is what they left.
    vec2 ripUv = rippleWindowPoint(local, high, low, u_rippleOrigin, u_rippleOriginLow) / max(u_rippleSize, 1e-4);
    bool ripIn = waterManagedSurface && u_rippleOn > 0.5 && u_waveSpace > 0.5 && all(greaterThanEqual(ripUv, vec2(0.0))) && all(lessThanEqual(ripUv, vec2(1.0)));
    if (ripIn) {
        float ripCell = max(u_rippleSize * u_rippleTexel, 1e-5);
        float ripL = textureLod(u_rippleMap, rippleAt(ripUv - vec2(u_rippleTexel, 0.0), u_rippleRect, u_rippleTexel), 0.0).r;
        float ripR = textureLod(u_rippleMap, rippleAt(ripUv + vec2(u_rippleTexel, 0.0), u_rippleRect, u_rippleTexel), 0.0).r;
        float ripD = textureLod(u_rippleMap, rippleAt(ripUv - vec2(0.0, u_rippleTexel), u_rippleRect, u_rippleTexel), 0.0).r;
        float ripU = textureLod(u_rippleMap, rippleAt(ripUv + vec2(0.0, u_rippleTexel), u_rippleRect, u_rippleTexel), 0.0).r;
        // The window follows the camera: its edge fades out, so where it ends the ripples thin away instead of stopping on a line.
        vec2 ripEdge = min(ripUv, 1.0 - ripUv);
        float ripFade = smoothstep(0.0, 0.15, min(ripEdge.x, ripEdge.y));
        ripSlope = vec2(ripR - ripL, ripU - ripD) / (2.0 * ripCell) * ripFade;
        ripFoam = textureLod(u_rippleMap, rippleAt(ripUv, u_rippleRect, u_rippleTexel), 0.0).g * ripFade;
    }
    // The rain's rings near the eye: drops that landed in a fine grid of their own (the rain's GpuRipples, its column of u_rippleMap), spread by the
    // wave equation, so rings that meet add and cancel and run on through each other. Where a pixel covers more than a couple of its cells
    // the rings are finer than it can show (they would shimmer): there rainNear falls to 0 and the roughness takes the rain over.
    vec2 rainUv = rippleWindowPoint(local, high, low, u_rainRippleOrigin, u_rainRippleOriginLow) / max(u_rainRippleSize, 1e-4);
    if (waterManagedSurface && u_rainRippleOn > 0.5 && all(greaterThanEqual(rainUv, vec2(0.0))) && all(lessThanEqual(rainUv, vec2(1.0)))) {
        float rainCell = max(u_rainRippleSize * u_rainRippleTexel, 1e-5);
        float footprint = waterPixelFootprint(px);
        vec2 rainEdge = min(rainUv, 1.0 - rainUv);
        rainNear = smoothstep(0.0, 0.15, min(rainEdge.x, rainEdge.y)) * (1.0 - smoothstep(1.0, 3.0, footprint / rainCell));
        if (rainNear > 0.0) {
            float rainL = textureLod(u_rippleMap, rippleAt(rainUv - vec2(u_rainRippleTexel, 0.0), u_rainRippleRect, u_rainRippleTexel), 0.0).r;
            float rainR = textureLod(u_rippleMap, rippleAt(rainUv + vec2(u_rainRippleTexel, 0.0), u_rainRippleRect, u_rainRippleTexel), 0.0).r;
            float rainD = textureLod(u_rippleMap, rippleAt(rainUv - vec2(0.0, u_rainRippleTexel), u_rainRippleRect, u_rainRippleTexel), 0.0).r;
            float rainU = textureLod(u_rippleMap, rippleAt(rainUv + vec2(0.0, u_rainRippleTexel), u_rainRippleRect, u_rainRippleTexel), 0.0).r;
            rainSlope = vec2(rainR - rainL, rainU - rainD) / (2.0 * rainCell) * rainNear;
        }
    }
#endif
    // A current blends two copies carried downstream over alternating phases. Keep one sampling
    // body so drivers that inline the waves and ripples don't compile one copy per phase plus a still-water copy.
    bool flowing = dot(flow, flow) > 1e-6;
    vec3 phase = flowing ? waterFlowPhase(time) : vec3(0.0);
    int samples = flowing ? 2 : 1;
    vec2 slope = vec2(0.0);
    crest = 0.0;
    area = 1.0;
    for (int i = 0; i < samples; ++i) {
        float drift = i == 0 ? phase.x : phase.y;
        vec2 shift = flow * drift;
        vec2 at = wp - shift;
        // The footprint travels with the texture, including changes in current across a pixel.
        vec4 footprint = px - flowPx * drift;
        float sampleCrest, sampleArea;
        vec2 samplePoint = waterPoint - shift;
        vec2 sampleSlope = waterSurface(at, samplePoint, time, waveSpan, footprint, damp, calm, sampleCrest, sampleArea)
                         + detailSlope(at, samplePoint, time, footprint) * calm;
        if (i == 0) {
            slope = sampleSlope;
            crest = sampleCrest;
            area = sampleArea;
        } else {
            slope = mix(sampleSlope, slope, phase.z);
            crest = mix(sampleCrest, crest, phase.z);
            area = mix(sampleArea, area, phase.z);
        }
    }
    slope += ripSlope + rainSlope + toSea * (surfRise * u_geoWaves);
    return slope;
}`;

// A horizontal body of water: waves that travel, the scene seen through it bent and tinted by how much water lies in front of it, the sky
// and the lights reflected off it, and foam where it meets what it lies on and on the crests. It reads the picture of the opaque scene
// behind it and how far each pixel of that is from the eye, which the frame takes before it draws a material that declares them, so
// the depth of the water at a pixel is what is measured, not a number the author guessed. Where the device cannot hold the distances
// (no float target) it falls back to `u_fallbackDepth` as the depth everywhere.
/** How much of the light a world unit of water takes out (times each colour's absorption), at the engine's reference of 100 units a
 *  metre: 0.6 a metre, clear coastal sea water (ten metres of it keep about 7% of red, 58% of green and 74% of blue under the default absorption). What the Water shader's `u_density` defaults to, and what a reader of it falls back to. */
export const WATER_DENSITY = 0.006;

const WATER = `#pragma shader "Water"
#pragma version 300 es
#pragma domain Lit
#pragma feature ES_MESH_FIRST
#pragma feature ES_LOG_SCENE_DEPTH
#pragma lighting direct
// The distant tiles' program: the plugin turns it on for its own instance of the material, never an author (see WaterPlugin's tiers).
#pragma switch WATER_FAR
// Standalone mesh water has no managed shore, wave field or displaced vertices.
#pragma switch WATER_STATIC_MESH
// The waves summed in the shader instead of read from the baked field: the plugin's, for a device that cannot bake one.
#pragma switch WATER_ANALYTIC_WAVES
// The colour the water scatters back: lighter where it is shallow, darker where it is deep.
#pragma param u_shallowColor color default(0.10,0.42,0.46,1) group(Colour)
#pragma param u_deepColor color default(0.01,0.08,0.15,1) group(Colour)
// How fast each colour is absorbed along the way through the water (red goes first), and how thick the water is, per world unit.
#pragma param u_absorption color default(0.45,0.09,0.05,1) group(Colour)
#pragma param u_density float default(${WATER_DENSITY}) range(0,0.04) ui(slider) unit(perLength) group(Colour)
// How soon the water's own colour turns from the shallow one to the deep one, as a share of the density: lower keeps a lagoon its shallow colour over deeper water.
#pragma param u_deepening float default(0.5) range(0,4) ui(slider) group(Colour)
// How much the bed is dimmed by the water its light came down through, as well as by the water it is seen through: 1 is what water does
// (a bed ten metres down is lit by what ten metres let through), 0 lights it as if it were dry.
#pragma param u_bedShade float default(1) range(0,1) ui(slider) group(Colour)
// The waves: height, length of the longest, how sharp their crests are drawn, how fast they travel and which way (degrees).
#pragma param u_waveHeight float default(30) range(0,800) unit(length) ui(hidden)
#pragma param u_waveLength float default(1400) range(50,30000) unit(length) ui(hidden)
#pragma param u_waveGravity float default(981) unit(length) ui(hidden)
// The project's world units a metre: what is a raindrop's size whatever the scale.
#pragma param u_metre float default(100) unit(length) ui(hidden)
#pragma param u_waveSpeed float default(1) range(0,4) ui(hidden)
#pragma param u_waveDirection float default(30) range(0,360) ui(hidden)
// How far the water is drawn sideways toward each crest (the zone's Wave Chop, waves.ts WaveParams.chop): 0 none, 1 as far as each wave is tall.
#pragma param u_waveChop float default(0) range(0,3) ui(hidden)
// The small ripples the long waves carry: how steep and how long each is.
#pragma param u_rippleStrength float default(0.3) range(0,1) ui(slider) group(Ripples)
#pragma param u_rippleLength float default(${WATER_RIPPLE_DEFAULTS.length}) range(10,4000) ui(slider) unit(length) group(Ripples)
// The ripples' three layers: the map's repeat in ripple lengths, the fine and the wide layer's size as shares of it, each layer's weight, and how far
// off the wind (degrees) the fine and the wide one run. Then the gusts: how much of them, what a slick and a ruffled patch multiply the ripples by, a patch's size.
#pragma param u_rippleTile float default(${WATER_RIPPLE_DEFAULTS.tile}) range(1,64) ui(slider) group(Ripples)
#pragma param u_rippleFineSize float default(${WATER_RIPPLE_DEFAULTS.fineSize}) range(0.05,1) ui(slider) group(Ripples)
#pragma param u_rippleWideSize float default(${WATER_RIPPLE_DEFAULTS.wideSize}) range(1,16) ui(slider) group(Ripples)
#pragma param u_ripplePhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_rippleWidePhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_rippleGustPhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_rippleWeight float default(1.26) range(0,4) ui(slider) group(Ripples)
#pragma param u_rippleFineWeight float default(0.84) range(0,4) ui(slider) group(Ripples)
#pragma param u_rippleWideWeight float default(0.98) range(0,4) ui(slider) group(Ripples)
#pragma param u_rippleTurn float default(25) range(0,90) ui(slider) group(Ripples)
#pragma param u_rippleGusts float default(0.6) range(0,1) ui(slider) group(Ripples)
// RMS slope per unit ripple weight in the unresolved bands. Zero for maps
// authored with their filtered response already included in roughness.
#pragma param u_rippleVariance float default(0) range(0,0.3) ui(slider) group(Ripples)
#pragma param u_gustCalm float default(0.35) range(0,1) ui(slider) group(Ripples)
#pragma param u_gustRuffle float default(1.45) range(1,3) ui(slider) group(Ripples)
#pragma param u_gustSize float default(${WATER_RIPPLE_DEFAULTS.gustSize}) range(100,100000) ui(slider) unit(length) group(Ripples)
// How much the ripples shade the water's own colour (1: wholly, as a painted surface; 0: not at all, as light from under one), and what the surface
// mirrors seen straight on (water's 0.0204).
#pragma param u_bodyShading float default(0.25) range(0,1) ui(slider) group(Colour)
#pragma param u_reflectance float default(0.0204) range(0,0.2) ui(slider) group(Surface)
// How hard it rains on the water (the weather, or the rain effect while it rains: render/precipitation.ts). Its rings near the eye are a
// grid of their own the GPU steps (rippleGpu.ts, as the zone's ripples), copied beside the zone's into u_rippleMap at u_rainRippleRect: red
// their height in world units; u_rainRippleSize the window's side, u_rainRippleTexel one texel of it. Past the grid the rain only roughens
// the surface.
#pragma param u_rain float default(0) range(0,4) ui(hidden)
#pragma param u_rainRippleOn float default(0) range(0,1) ui(hidden)
#pragma param u_rainRippleOrigin vec2 default(0,0) ui(hidden)
#pragma param u_rainRippleOriginLow vec2 default(0,0) ui(hidden)
#pragma param u_rainRippleSize float default(800) range(0.01,100000) ui(hidden)
#pragma param u_rainRippleTexel float default(0.002) range(0,1) ui(hidden)
#pragma param u_rainRippleRect vec4 default(0,0,1,1) ui(hidden)
#pragma param u_roughness float default(0.04) range(0,1) ui(slider) group(Surface)
// How far what is seen through the water is shifted by its waves, and the depth of water at which that stops growing.
#pragma param u_refractionStrength float default(1) range(0,4) ui(slider) group(Surface)
#pragma param u_distortionRange float default(1200) range(10,20000) ui(slider) unit(length) group(Surface)
// Foam: its colour, how deep the water is where it begins at the shore (world units), and how much of the wave crests carry it.
// Sunlight through the thin top of a wave toward an eye looking into the sun: the crest glows in the shallow colour. 0 draws none.
#pragma param u_crestScatter float default(1) range(0,4) ui(slider) group(Surface)
#pragma param u_foamColor color default(0.95,0.97,1,1) group(Foam)
#pragma param u_foamWidth float default(120) range(0,2000) ui(slider) unit(length) group(Foam)
#pragma param u_foamCrest float default(0.5) range(0,1) ui(slider) group(Foam)
// White water where the chop squeezes the surface toward a fold (the zone's Wave Chop): how much of it shows, and how much of its area
// the surface must have lost there before it starts (0.2: where it keeps 80%; wholly white where it keeps 60%). Both build on the foam's bubbles.
// And how much foam a breaking crest leaves behind it, a second it stays wholly white: the foam about the eye keeps it, carried by the
// current and fading by half every few seconds (foamGrid.ts), so a crest that has broken trails white water. 0 leaves none.
#pragma param u_whitecaps float default(1) range(0,1) ui(slider) group(Foam)
#pragma param u_whitecapSqueeze float default(0.2) range(0.01,0.5) ui(slider) group(Foam)
#pragma param u_whitecapTrail float default(1) range(0,20) ui(slider) group(Foam)
// How deep, in world units, the water is where it has thinned to nothing at its edge: over that last depth the ground behind shows through
// more and more, so the water meets it along a soft line. 0 keeps a hard edge.
#pragma param u_edgeSoftness float default(30) range(0,100000) ui(slider) unit(length) group(Surface)
// The depth taken where the device could not measure one.
#pragma param u_fallbackDepth float default(400) range(0,20000) ui(slider) unit(length) group(Surface)
// Where the waves are measured. 0 is the world's xz plane, which is what a plain mesh of water wants. 1 is the surface a WaterZone draws: the mesh's uv
// is its x and z (plus u_origin, which the zone moves as the mesh follows the camera, so the waves stay put in the world), and the vertices are lifted
// to the zone's water and its waves.
#pragma param u_waveSpace float default(0) range(0,1) ui(hidden)
#pragma param u_origin vec2 default(0,0) ui(hidden)
#pragma param u_waterTileOriginLow vec2 default(0,0) ui(hidden)
// The cell size of the mesh's finest ring: a vertex in a coarser ring (its colour's red says which) fades the waves it cannot draw, those shorter
// than six of its cells. 0 draws every wave at every vertex.
#pragma param u_cellSize float default(0) range(0,100000) ui(hidden)
// A WaterZone's baked water (zone.ts encode): heights texel by texel (rg height over u_zoneHeight, b depth, a waves' height), field filtered
// (r shore distance, 0.5 at it, as a signed square root so it is fine near the shore; gb current; a calm share), over u_zoneRange (shore, waves, current, depth). Below the shore there is no
// water; past the region there is the ocean where u_oceanOn says so.
#pragma param u_zoneOn float default(0) range(0,1) ui(hidden)
#pragma param u_zoneHeights texture default(white) texel(data) ui(hidden)
#pragma param u_zoneSurfaceData texture default(white) texel(data) ui(hidden)
// How open each place's water is to the wind (its fetch), 0 to 1: the weather raises the waves that much of the way. The sea is open.
#pragma param u_zoneExposure texture default(white) texel(data) ui(hidden)
#pragma param u_zoneOrigin vec2 default(0,0) ui(hidden)
#pragma param u_zoneOriginLow vec2 default(0,0) ui(hidden)
#pragma param u_tileZoneOffset vec3 default(0,0,0) ui(hidden)
#pragma param u_zoneSize vec2 default(1,1) ui(hidden)
#pragma param u_zoneHeight vec2 default(0,1) ui(hidden)
#pragma param u_zoneHeightLow float default(0) ui(hidden)
#pragma param u_waterHeightOrigin float default(0) ui(hidden)
#pragma param u_zoneRange vec4 default(16,1,1,16) ui(hidden)
#pragma param u_oceanOn float default(0) range(0,1) ui(hidden)
#pragma param u_oceanLevel float default(0) range(-100000,100000) ui(hidden)
#pragma param u_oceanLevelLow float default(0) ui(hidden)
#pragma param u_oceanWaves float default(1) range(0,100) ui(hidden)
// Each body's own colour where it has one (rgb times its share, alpha one less the share), filtered, so bodies blend where they meet;
// past the region the ocean's own (rgb, a its share: 0 for none).
#pragma param u_oceanLook vec4 default(0,0,0,0) ui(hidden)
// The surf (the WaterZone writes these): how high a breaker stands against its body's waves (with the weather in), how long the surf's waves
// are, and a multiplier on their speed. 0 draws none.
#pragma param u_surfHeight float default(0) range(0,4) ui(hidden)
#pragma param u_surfLength float default(1000) range(10,10000000) unit(length) ui(hidden)
#pragma param u_surfSpeed float default(1) range(0,4) ui(hidden)
// How far a breaker's lip turns over as it breaks: 0 a wave that only leans and whitens, 1 one that throws its crest ahead of its face.
#pragma param u_breakerCurl float default(1) range(0,1.5) ui(slider) group(Foam)
// Extra patches of aerated water between broken crests, confined to the surf zone.
#pragma param u_surfTrail float default(0) range(0,1) ui(slider) group(Foam)
// Breaker entrainment, backwash and longshore drift on the live foam grid.
#pragma param u_surfTransport float default(0) range(0,2) ui(slider) group(Foam)
// Lifetime of entrained air in seconds, the share of the green channel
// describing holes in a dense sheet and the scatter from submerged bubbles.
#pragma param u_foamHalfLife float default(2.5) range(0.1,10) ui(slider) group(Foam)
#pragma param u_foamPorosity float default(0) range(0,1) ui(slider) group(Foam)
#pragma param u_bubbleScatter float default(0.7) range(0,1) ui(slider) group(Foam)
// How long, in seconds, each of the two copies of the surface the shader carries down a current lives before the other takes over.
#pragma param u_flowCycle float default(2) range(0.2,20) ui(slider) group(Ripples)
// How much of the waves lifts the geometry: 0 draws the surface flat and moves it only in the shading (the lite water).
#pragma param u_tileMorph vec4 default(0,1,0,0) ui(hidden)
#pragma param u_tileEye vec2 default(0,0) ui(hidden)
#pragma param u_waterMeshView float default(0) ui(hidden)
#pragma param u_farSurface float default(0) ui(hidden)
#pragma param u_geoWaves float default(1) range(0,1) ui(hidden)
// The net of light the waves throw on what is under the water: how strong it is, how large one cell of it is (world units), and how fast it swims. The Underwater
// effect draws the same one from below, with these numbers, so the two halves of the picture agree.
${CAUSTIC_PARAMS}
// What the quality level allows (the WaterZone writes these): how many of the four waves are summed, whether the surface seen from below mirrors the world under it,
// and whether the sun's web of light is drawn on what lies under the water.
#pragma param u_waveCount float default(${WAVE_SET_SIZE}) range(1,${WAVE_SET_SIZE}) ui(hidden)
#pragma param u_mirror float default(1) range(0,1) ui(hidden)
#pragma param u_causticOn float default(1) range(0,1) ui(hidden)
#pragma param u_reflectSteps float default(${MOST_WATER_REFLECTION_STEPS}) range(1,${MOST_WATER_REFLECTION_STEPS}) ui(hidden)
#pragma param u_reflectGrowth float default(${REFLECTION_GROWTH}) range(1,${MOST_REFLECTION_GROWTH}) ui(hidden)
#pragma param u_causticLayers float default(${MOST_WATER_CAUSTIC_LAYERS}) range(1,${MOST_WATER_CAUSTIC_LAYERS}) ui(hidden)
// The disturbance the water keeps (WaterZone ripples): a window of the xz plane the GPU steps (rippleGpu.ts), red the height of the ripples in
// world units, green the foam they left. The vertices are lifted by the height and the pixels shaded by its slope, from the one texture.
// u_rippleSize is the window's side, u_rippleTexel one texel of it.
#pragma param u_rippleOn float default(0) range(0,1) ui(hidden)
// Two tiled normal maps that scroll over the surface, for the sparkle the sun makes of a water's small slopes, in the one texture a material has room
// for: red and green the first's slope (x and z, 0.5 flat), blue and alpha the second's, read as data. Each is u_detailTile world units to a repeat,
// u_detailStrength times as steep as drawn (0 leaves it out), and slides u_detailFlow world units a second.
#pragma param u_detailMap texture default(ripples) texel(data) group(Detail)
#pragma param u_detailTile0 float default(${WATER_DETAIL_TILES[0]}) range(0.01,100000) ui(slider) group(Detail)
#pragma param u_detailTile1 float default(${WATER_DETAIL_TILES[1]}) range(0.01,100000) ui(slider) group(Detail)
#pragma param u_detailStrength0 float default(0) range(0,8) ui(slider) group(Detail)
#pragma param u_detailStrength1 float default(0) range(0,8) ui(slider) group(Detail)
#pragma param u_detailFlow0 vec2 default(0.05,0.02) group(Detail)
#pragma param u_detailFlow1 vec2 default(-0.03,0.04) group(Detail)
#pragma param u_waterTextureAnchor vec4 default(0,0,0,0) ui(hidden)
#pragma param u_waterDetailPhase0 vec4 default(0,0,0,0) ui(hidden)
#pragma param u_waterDetailPhase1 vec4 default(0,0,0,0) ui(hidden)
#pragma param u_rippleMap texture default(white) texel(data) ui(hidden)
#pragma param u_rippleRect vec4 default(0,0,1,1) ui(hidden)
// The foam the swell leaves (foamGrid.ts): its column of the same atlas, and the window it lies on (corner x, z, cell, cells).
#pragma param u_foamGridOn float default(0) range(0,1) ui(hidden)
#pragma param u_foamGridRect vec4 default(0,0,1,1) ui(hidden)
#pragma param u_foamGridAt vec4 default(0,0,1,128) ui(hidden)
// The wave field the plugin bakes into the same atlas (WAVE_FIELD_GLSL): where its levels lie, about where, and whether one is baked yet.
#pragma param u_waveField vec4 default(1,1,1,1) ui(hidden)
#pragma param u_waveFieldAt vec4 default(0,0,1,256) ui(hidden)
#pragma param u_waveFieldPhase vec4 default(0,0,12,0) ui(hidden)
// The wavelet grid's window (waveletGrid.ts): corner x, z, side, 1 where it adds to the waves.
#pragma param u_waveletRect vec4 default(0,0,1,0) ui(hidden)
#pragma param u_waveFieldOn float default(0) ui(hidden)
#pragma param u_rippleOrigin vec2 default(0,0) ui(hidden)
#pragma param u_rippleOriginLow vec2 default(0,0) ui(hidden)
#pragma param u_rippleSize float default(64) range(0.01,100000) ui(hidden)
#pragma param u_rippleTexel float default(0.0156) range(0,1) ui(hidden)
#pragma param u_sceneColor texture default(white) ui(hidden)
#pragma param u_sceneDepthMap texture default(white) texel(data) ui(hidden)
// What the foam is made of: a tiled texture whose red says how much foam a texel holds where foam is wanted (bubbles, threads, a web),
// u_foamTile world units to a repeat, sliding u_foamFlow world units a second. Read as coverage, so the foam the shore, crests and ripples
// ask for thins out through the texture's own pattern instead of dimming evenly; the default white keeps the foam exactly as computed.
// Declared after every other texture, on purpose: the material units above it were full, and this one takes a unit the water never reads.
#pragma param u_foamMap texture default(white) texel(data) group(Foam)
// How much the foam's surface stands up from the water for the light: 1 is a layer four hundredths of a ripple thick, 0 lights it flat.
#pragma param u_foamRelief float default(1) range(0,4) ui(slider) group(Foam)
// How wet the surf leaves the ground it runs up: 1 darkens it and lays a film that mirrors the sky until it drains; 0 leaves the ground dry.
#pragma param u_wetSand float default(1) range(0,1) ui(slider) group(Foam)
#pragma param u_foamTile float default(${WATER_FOAM_TILE}) range(0.01,100000) ui(slider) group(Foam)
#pragma param u_foamFlow vec2 default(0.04,0.03) group(Foam)
#pragma param u_foamTexturePhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_foamBreakupPhase vec2 default(0,0) ui(hidden)

${CAUSTIC_FIELD_PARAMS}

#pragma vertexbounds 16
#pragma vertexoffset
// Where the waves are read for the true place p, bent by the given span (waves.ts: waveBend): crests of straight sines a few directions apart
// add up to long parallel lines, a sea scored with strokes that turn with the wind. xy to read at; zw dx/dz and dz/dx, for a slope. One
// sine an axis: this runs for every pixel of the water, and with a term more a phone paid 11 ms a frame for it.
${WATER_ZONE_LAYER_GLSL}
${WATER_BEND_GLSL}
${WAVE_FIELD_GLSL}
${WAVE_HEIGHT}
${WATER_CHOP}
// The zone's water at p: its surface's height, its depth and how high its waves stand, each texel decoded before the four about p are blended
// (bytes blended are no number). Past the region: the ocean's, where there is one.
${WATER_ZONE_AT_GLSL}
// The zone's field at p, decoded: the shore distance, the current, and the share of its waves a place keeps. Past the region: the ocean's.
${WATER_ZONE_FIELD_GLSL}
// The distance the surf runs in by at p: the shore's with a river's water taken for land and smoothed over the surf's length, so the crests
// come in as lines that turn to the shore as they near it and run straight across a river's mouth. Past the region: the ocean's.
${WATER_ZONE_SURF_GLSL}
// How much of the surf a current leaves at p: none in a river, and more and more of it away from where the river runs out into open water.
${WATER_ZONE_STILL_GLSL}
// How steep the shore is at p: 0 a gentle beach (waves wash up it), 1 rock or a cliff (they burst white on it).
${WATER_ZONE_STEEP_GLSL}
// The surf (waves.ts surfHeight): its crests are lines of phase (the distance the surf runs in by), and it rises, breaks and runs up by
// shore, the real distance to the shore. x its height, y how broken it is (white water on and behind a breaking crest).
${WATER_SURF_GLSL}
${WATER_CURL_GLSL}
${RIPPLE_AT_GLSL}
${WATER_RIPPLE_HEIGHT_GLSL}
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    if (!waterManagedSurface || u_waveSpace < 0.5) return;
    vec2 heightReference = vec2(u_waterHeightOrigin, 0.0);
    if (u_farSurface > 0.5) { local.y += waterOceanHeight(heightReference); return; }
    vec2 p = uv + u_origin;
    vec2 ripPoint = rippleWindowPoint(uv, u_origin, u_waterTileOriginLow, u_rippleOrigin, u_rippleOriginLow);
    vec2 zonePoint = uv + (u_tileZoneOffset.z > 0.5 ? u_tileZoneOffset.xy : u_origin - u_zoneOrigin);
    float cell = u_cellSize > 0.0 ? u_cellSize * exp2(es_vertexColor.r * 7.0) : 0.0;
    if (u_tileMorph.x > 0.0) {
        cell = u_cellSize * exp2(floor(es_vertexColor.r * 15.0 + 0.5));
        // Shoreline tiles whose parent stays split keep both their position and wave footprint.
        if (es_vertexColor.g > 0.75) {
            float boundary = cell*u_tileMorph.x*u_tileMorph.y;
            float morph = smoothstep(1.4*boundary,2.0*boundary,length(vec3(uv-u_tileEye,u_tileMorph.z)));
            vec2 parent = floor(uv/(2.0*cell)+0.001)*(2.0*cell);
            vec2 shift = (parent-uv)*morph;
            local.xz += shift;
            p += shift;
            zonePoint += shift;
            ripPoint += shift;
            cell *= 1.0+morph;
        }
    }
    // The water's rest height there, how high its body's waves stand (a multiple of u_waveHeight, the weather's) and the share kept toward
    // the shore; and the surf running in on it, which a current carries none of.
    vec4 zone = u_zoneOn > 0.5 ? waterZoneAt(zonePoint, heightReference) : vec4(0.0, 0.0, 1.0, 1.0);
    vec4 field = u_zoneOn > 0.5 ? waterZoneField(zonePoint) : vec4(1e6, 0.0, 0.0, 1.0);
    float still = u_zoneOn > 0.5 ? waterZoneStill(zonePoint) : 1.0;
    float surfMost = u_surfHeight * u_waveHeight * zone.z * zone.w * still;
    float surf = max(waterSurf(u_zoneOn > 0.5 ? waterZoneSurf(zonePoint) : 1e6, field.x, surfMost, u_time.x, zone.y).x, waterSwashLift(field.x, surfMost, zone.y));
    // The apron past the rings (green 0, see waterMesh.ts) is the open sea out to the horizon: an edge vertex that stands over a river on a
    // cliff, or on the land beside one, would lift a strip of sea eighty kilometres long to the river's height.
    float rest = es_vertexColor.g < 0.5 && u_oceanOn > 0.5 ? waterOceanHeight(heightReference) : zone.x;
    float lifted = u_geoWaves * (es_vertexColor.g < 0.5 || u_waterMeshView > 1.5 ? 0.0 : 1.0);
    local.y += rest + (waterWaveHeight(p, u_time.x, cell) * zone.z * field.w + surf + waterRippleHeight(ripPoint, cell)) * lifted;
    // The chop carries the water toward the crests; the shading reads the waves where it rested (v_texCoord), so it needs no undoing.
    local.xz += waterChop(p, u_time.x, cell) * (zone.z * field.w * lifted);
    // A breaker leans as it comes to break: its water is carried toward the shore by as much as it stands, so its face steepens to a
    // wall and its back draws out, where a wave only lifted is the same hump all the way in. None far from breaking (under half the
    // height the depth would break), all of it at the break and on as a bore; and never so much that the face folds over a steep wave
    // (its slope is some ten heights to a length). The shading reads the surf where it rested, as it does under the chop.
    if (surfMost > 0.0 && field.x > 0.0 && u_zoneOn > 0.5 && zone.y < u_zoneRange.w * 0.99) {
        float e = max(cell, u_surfLength * 0.05);
        vec2 toSea = vec2(waterZoneSurf(zonePoint + vec2(e, 0.0)) - waterZoneSurf(zonePoint - vec2(e, 0.0)),
                          waterZoneSurf(zonePoint + vec2(0.0, e)) - waterZoneSurf(zonePoint - vec2(0.0, e))) / (2.0 * e);
        float run = length(toSea);
        if (run > 0.55) {
            vec2 seaward = toSea / run;
            float d = max(zone.y, 1e-4 * u_surfLength);
            float near = smoothstep(0.5, 1.0, surfMost * clamp(pow(u_surfLength / (2.0 * d), 0.25), 1.0, 1.5) / (0.78 * d));
            float leaned = surf > 0.0 ? min(1.0, 0.09 * u_surfLength / surf) * near * surf : 0.0;
            local.xz -= seaward * (leaned * lifted);
            // And as it breaks its lip goes over. Where the wave stands taller than the depth will carry, the water ahead of its
            // crest is laid along a plunging wave's profile (waterCurl): hollowed first, then the crest thrown forward as a lip that
            // comes round into a tube, and inshore of the break the shape dies away as the bore takes over. How far over it is, and
            // how tall, are the crest's own, read where the crest is and not here: every place along one profile has to agree what
            // the profile is. Only on a mesh fine enough to hold it (two cells to the crest's height at the least): on a coarser
            // one a fold is a few long triangles through each other.
            float celerity = sqrt(u_waveGravity * u_surfLength / 6.2831853) * u_surfSpeed;
            float beat = fract(waterZoneSurf(zonePoint) / u_surfLength + celerity * u_time.x / u_surfLength);
            if (u_breakerCurl > 0.0 && beat > 0.65) {
                float ahead = (1.0 - beat) * u_surfLength;
                vec2 at = zonePoint + seaward * ahead;
                vec4 zoneC = waterZoneAt(at, heightReference);
                vec4 fieldC = waterZoneField(at);
                float most = u_surfHeight * u_waveHeight * zoneC.z * zoneC.w * waterZoneStill(at);
                float deep = max(zoneC.y, 1e-4 * u_surfLength);
                float stands = most * clamp(pow(u_surfLength / (2.0 * deep), 0.25), 1.0, 1.5), held = 0.78 * deep;
                float top = waterSurf(0.0, fieldC.x, most, 0.0, zoneC.y).x;
                float over = smoothstep(0.85, 1.0, stands / held) * (1.0 - smoothstep(0.12, 0.4, 1.0 - held / max(stands, 1e-6)))
                           * (1.0 - smoothstep(0.4, 0.7, cell / max(top, 1e-6))) * u_breakerCurl;
                if (over > 0.0 && top > 0.0 && fieldC.x > 0.0 && zoneC.y < u_zoneRange.w * 0.99) {
                    vec4 turned = waterCurl(ahead, surf, top, over, leaned, min(1.0, 0.09 * u_surfLength / top) * smoothstep(0.5, 1.0, stands / held) * top);
                    local.xz -= seaward * (turned.x * lifted);
                    local.y += turned.y * lifted;
                    // The mesh's normal is up everywhere else; here it is the turned surface's, which the shading has no other way to know.
                    if (lifted > 0.0) localNormal = vec3(-seaward.x * turned.z, turned.w, -seaward.y * turned.z);
                }
            }
        }
    }
}
#pragma end

#pragma vertexoffset wgsl
${WATER_ZONE_LAYER_WGSL}
${WATER_BEND_WGSL}
fn waveFieldOrigin(l : f32) -> vec2f {
    let c = mc.u_waveFieldAt.z * exp2(l);
    return floor((mc.u_waveFieldAt.xy - mc.u_waveFieldPhase.xy) / c) * c + mc.u_waveFieldPhase.xy - (0.5 * mc.u_waveFieldAt.w + 0.5) * c;
}
fn waveFieldLevel(p : vec2f, l : f32) -> vec4f {
    let tileLevel = min(l, mc.u_waveFieldPhase.z);
    let c = mc.u_waveFieldAt.z * exp2(l);
    let n = mc.u_waveFieldAt.w;
    let uv = clamp((p - waveFieldOrigin(l)) / (c * n), vec2f(0.5 / n), vec2f(1.0 - 0.5 / n));
    let tile = vec2f(tileLevel - floor(tileLevel / mc.u_waveField.w) * mc.u_waveField.w, floor(tileLevel / mc.u_waveField.w));
    return textureSampleLevel(u_rippleMap, u_rippleMap_s, (tile + uv) * mc.u_waveField.xy, 0.0);
}
// The GLSL waveField (WAVE_FIELD_GLSL), for the vertex stage.
fn waveField(p : vec2f, cell : f32) -> vec4f {
    if (mc.u_waveFieldOn < 0.5) { return vec4f(0.0, 0.0, 0.0, 1.0); }
    let top = mc.u_waveField.z - 1.0;
    let d = abs(p - mc.u_waveFieldAt.xy);
    let reach = log2(max(max(d.x, d.y) / ((0.5 * mc.u_waveFieldAt.w - 2.0) * mc.u_waveFieldAt.z), 1e-6));
    let l = max(max(log2(max(cell, 1e-6) / (${WAVE_FIELD_OVERSAMPLE}.0 * mc.u_waveFieldAt.z)), max(reach, -1.0) + 1.0), 0.0);
    if (l > top) {
        if (reach > top) { return vec4f(0.0, 0.0, 0.0, 1.0); }
        return waveFieldLevel(p, top);
    }
    let l0 = floor(l);
    let a = waveFieldLevel(p, l0);
    let f = l - l0;
    if (f < 1e-3 || l0 >= top) { return a; }
    return mix(a, waveFieldLevel(p, l0 + 1.0), f);
}
fn waterWaveHeight(p : vec2f, time : f32, cell : f32) -> f32 {
#ifdef WATER_ANALYTIC_WAVES
    let at = waterBend(p, mc.u_waveLength).xy;
    ${WAVES_WGSL}
    var height = 0.0;
    let base = radians(mc.u_waveDirection);
    for (var i : i32 = 0; i < ${WAVE_SET_SIZE}; i = i + 1) {
        if (f32(i) >= mc.u_waveCount) { break; }
        let spec = wave[i];
        let span = mc.u_waveLength * spec.y;
        let k = 6.2831853 / span;
        let a = base + radians(spec.x);
        let d = vec2f(sin(a), cos(a));
        let omega = sqrt(mc.u_waveGravity * k) * mc.u_waveSpeed * spec.w;
        var fade = 1.0;
        if (cell > 0.0) { fade = clamp((span / cell - ${WAVE_FADE_CELLS}.0) / ${WAVE_FADE_CELLS}.0, 0.0, 1.0); }
        height = height + mc.u_waveHeight * spec.z * exp(sin(k * dot(d, at) - omega * time) - 1.0) * fade;
    }
    return height;
#else
    return waveField(p, cell).r;
#endif
}
${WATER_CHOP_WGSL}
${WATER_ZONE_AT_WGSL}
${WATER_ZONE_FIELD_WGSL}
// The distance the surf runs in by at p: the shore's with a river's water taken for land and smoothed over the surf's length, so the crests
// come in as lines that turn to the shore as they near it and run straight across a river's mouth. Past the region: the ocean's.
${WATER_ZONE_SURF_WGSL}
// How much of the surf a current leaves at p: none in a river, and more and more of it away from where the river runs out into open water.
${WATER_ZONE_STILL_WGSL}
// How steep the shore is at p: 0 a gentle beach (waves wash up it), 1 rock or a cliff (they burst white on it).
${WATER_ZONE_STEEP_WGSL}
${WATER_SURF_WGSL}
${WATER_CURL_WGSL}
${RIPPLE_AT_WGSL}
fn waterRippleHeight(windowPoint : vec2f, cell : f32) -> f32 {
    if (mc.u_rippleOn < 0.5) { return 0.0; }
    let ru = windowPoint / max(mc.u_rippleSize, 1e-4);
    let edge = min(ru, vec2f(1.0) - ru);
    if (min(edge.x, edge.y) <= 0.0) { return 0.0; }
    var fade = 1.0;
    if (cell > 0.0) { fade = clamp((4.0 * mc.u_rippleSize * mc.u_rippleTexel / cell - 3.0) / 3.0, 0.0, 1.0); }
    if (fade <= 0.0) { return 0.0; }
    return textureSampleLevel(u_rippleMap, u_rippleMap_s, rippleAtVertex(ru, mc.u_rippleRect, mc.u_rippleTexel), 0.0).r * smoothstep(0.0, 0.15, min(edge.x, edge.y)) * fade;
}
fn esMaterialVertex(local : ptr<function, vec3f>, localNormal : ptr<function, vec3f>, uv : vec2f) {
    #ifdef WATER_STATIC_MESH
    return;
    #endif
    if (mc.u_waveSpace < 0.5) { return; }
    let heightReference = vec2f(mc.u_waterHeightOrigin, 0.0);
    if (mc.u_farSurface > 0.5) { (*local).y += waterOceanHeight(heightReference); return; }
    var p = uv + mc.u_origin;
    var ripPoint = uv + ((mc.u_origin - mc.u_rippleOrigin) + (mc.u_waterTileOriginLow - mc.u_rippleOriginLow));
    var zonePoint = uv + select(mc.u_origin - mc.u_zoneOrigin, mc.u_tileZoneOffset.xy, mc.u_tileZoneOffset.z > 0.5);
    var cell = 0.0;
    if (mc.u_cellSize > 0.0) { cell = mc.u_cellSize * exp2(es_vertexColor.r * 7.0); }
    if (mc.u_tileMorph.x > 0.0) {
        cell = mc.u_cellSize * exp2(floor(es_vertexColor.r * 15.0 + 0.5));
        if (es_vertexColor.g > 0.75) {
            let bound = cell*mc.u_tileMorph.x*mc.u_tileMorph.y;
            let morph = smoothstep(1.4*bound,2.0*bound,length(vec3f(uv-mc.u_tileEye,mc.u_tileMorph.z)));
            let parent = floor(uv/(2.0*cell)+0.001)*(2.0*cell);
            let shift = (parent-uv)*morph;
            (*local).x += shift.x; (*local).z += shift.y;
            p += shift; zonePoint += shift; ripPoint += shift; cell *= 1.0+morph;
        }
    }
    var zone = vec4f(0.0, 0.0, 1.0, 1.0);
    var field = vec4f(1e6, 0.0, 0.0, 1.0);
    if (mc.u_zoneOn > 0.5) { zone = waterZoneAt(zonePoint, heightReference); field = waterZoneField(zonePoint); }
    var still = 1.0;
    if (mc.u_zoneOn > 0.5) { still = waterZoneStill(zonePoint); }
    var surfAt = 1e6;
    if (mc.u_zoneOn > 0.5) { surfAt = waterZoneSurf(zonePoint); }
    let surfMost = mc.u_surfHeight * mc.u_waveHeight * zone.z * zone.w * still;
    let surf = max(waterSurf(surfAt, field.x, surfMost, tc.u_time.x, zone.y).x, waterSwashLift(field.x, surfMost, zone.y));
    var rest = zone.x;
    if (es_vertexColor.g < 0.5 && mc.u_oceanOn > 0.5) { rest = waterOceanHeight(heightReference); }
    let lifted = mc.u_geoWaves * select(1.0,0.0,es_vertexColor.g < 0.5 || mc.u_waterMeshView > 1.5);
    (*local).y = (*local).y + rest + (waterWaveHeight(p, tc.u_time.x, cell) * zone.z * field.w + surf + waterRippleHeight(ripPoint, cell)) * lifted;
    let carry = waterChop(p, tc.u_time.x, cell) * (zone.z * field.w * lifted);
    (*local).x += carry.x; (*local).z += carry.y;
    if (surfMost > 0.0 && field.x > 0.0 && mc.u_zoneOn > 0.5 && zone.y < mc.u_zoneRange.w * 0.99) {
        let e = max(cell, mc.u_surfLength * 0.05);
        let toSea = vec2f(waterZoneSurf(zonePoint + vec2f(e, 0.0)) - waterZoneSurf(zonePoint - vec2f(e, 0.0)),
                          waterZoneSurf(zonePoint + vec2f(0.0, e)) - waterZoneSurf(zonePoint - vec2f(0.0, e))) / (2.0 * e);
        let run = length(toSea);
        if (run > 0.55) {
            let seaward = toSea / run;
            let d = max(zone.y, 1e-4 * mc.u_surfLength);
            let near = smoothstep(0.5, 1.0, surfMost * clamp(pow(mc.u_surfLength / (2.0 * d), 0.25), 1.0, 1.5) / (0.78 * d));
            var leaned = 0.0;
            if (surf > 0.0) { leaned = min(1.0, 0.09 * mc.u_surfLength / surf) * near * surf; }
            let lean = seaward * (leaned * lifted);
            (*local).x -= lean.x; (*local).z -= lean.y;
            let celerity = sqrt(mc.u_waveGravity * mc.u_surfLength / 6.2831853) * mc.u_surfSpeed;
            let beat = fract(waterZoneSurf(zonePoint) / mc.u_surfLength + celerity * tc.u_time.x / mc.u_surfLength);
            if (mc.u_breakerCurl > 0.0 && beat > 0.65) {
                let ahead = (1.0 - beat) * mc.u_surfLength;
                let at = zonePoint + seaward * ahead;
                let zoneC = waterZoneAt(at, heightReference);
                let fieldC = waterZoneField(at);
                let most = mc.u_surfHeight * mc.u_waveHeight * zoneC.z * zoneC.w * waterZoneStill(at);
                let deep = max(zoneC.y, 1e-4 * mc.u_surfLength);
                let stands = most * clamp(pow(mc.u_surfLength / (2.0 * deep), 0.25), 1.0, 1.5);
                let held = 0.78 * deep;
                let top = waterSurf(0.0, fieldC.x, most, 0.0, zoneC.y).x;
                let over = smoothstep(0.85, 1.0, stands / held) * (1.0 - smoothstep(0.12, 0.4, 1.0 - held / max(stands, 1e-6)))
                         * (1.0 - smoothstep(0.4, 0.7, cell / max(top, 1e-6))) * mc.u_breakerCurl;
                if (over > 0.0 && top > 0.0 && fieldC.x > 0.0 && zoneC.y < mc.u_zoneRange.w * 0.99) {
                    let turned = waterCurl(ahead, surf, top, over, leaned, min(1.0, 0.09 * mc.u_surfLength / top) * smoothstep(0.5, 1.0, stands / held) * top);
                    let carried = seaward * (turned.x * lifted);
                    (*local).x -= carried.x; (*local).z -= carried.y;
                    (*local).y += turned.y * lifted;
                    if (lifted > 0.0) { *localNormal = vec3f(-seaward.x * turned.z, turned.w, -seaward.y * turned.z); }
                }
            }
        }
    }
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

${WATER_SURFACE_GLSL}
#else
out vec4 fragColor;
#endif

// Where the waves are read for the true place p, bent by the given span (waves.ts: waveBend): crests of straight sines a few directions apart
// add up to long parallel lines, a sea scored with strokes that turn with the wind. xy to read at; zw dx/dz and dz/dx, for a slope. One
// sine an axis: this runs for every pixel of the water, and with a term more a phone paid 11 ms a frame for it.
${WATER_ZONE_LAYER_GLSL}
${WATER_BEND_GLSL}
${SCENE_COPY_GLSL}
${FIT_HDR_TARGET_GLSL}
vec3 waterReceiverAt(vec2 uv, float distance_) {
    vec3 point = worldFromDepth(uv, 0.5);
    return point - viewDirection(point) * (distance_ - distanceToEye(point));
}

vec2 readWaterReceiverDepth(ivec2 pixel) {
    vec4 depth = texelFetch(u_sceneDepthMap, pixel, 0);
    return vec2(sceneDistance(depth), float(depth.g < 0.5 && depth.a < 0.75));
}

${waterReceiverNormalGlsl('readWaterReceiverDepth', 'waterReceiverAt')}

struct WaterColorFootprint { ivec2 lo; ivec2 hi; vec4 weights; };

WaterColorFootprint waterColorFootprint(vec2 uv, ivec2 size) {
    vec2 grid = uv * vec2(size) - 0.5;
    ivec2 start = ivec2(floor(grid));
    vec2 f = fract(grid);
    return WaterColorFootprint(clamp(start, ivec2(0), size - 1), clamp(start + ivec2(1), ivec2(0), size - 1),
        vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y));
}

vec4 filteredWaterColor(vec2 uv, WaterColorFootprint taps, vec4 weights, float total) {
    if (total >= 0.99999) return textureLod(u_sceneColor, uv, 0.0);
    return (texelFetch(u_sceneColor, taps.lo, 0) * weights.x
          + texelFetch(u_sceneColor, ivec2(taps.hi.x, taps.lo.y), 0) * weights.y
          + texelFetch(u_sceneColor, ivec2(taps.lo.x, taps.hi.y), 0) * weights.z
          + texelFetch(u_sceneColor, taps.hi, 0) * weights.w) / total;
}

struct WaterRefractionHit {
    vec3 surface;
    vec3 normal;
    float distance_;
    float depthTolerance;
    bool sky;
};

float waterRefractionWeight(ivec2 pixel, vec2 size, float weight, WaterRefractionHit hit) {
    if (weight <= 0.0) return 0.0;
    vec2 uv = (vec2(pixel) + 0.5) / size;
    vec4 depth = sceneDepthAt(uv);
    if ((depth.g > 0.5) != hit.sky) return 0.0;
    if (hit.sky) return weight;
    float distance_ = sceneDistance(depth);
    if (abs(distance_ - hit.distance_) > hit.depthTolerance) return 0.0;
    return dot(waterReceiverAt(uv, distance_) - hit.surface, hit.normal) > 0.0 ? 0.0 : weight;
}

vec4 waterRefractionColor(vec2 uv, vec2 straightUv, vec3 P, vec3 Ngeo, vec3 receiver, float distance_, bool sky) {
    ivec2 size = textureSize(u_sceneColor, 0);
    WaterColorFootprint taps = waterColorFootprint(uv, size);
    float tolerance = 0.0;
    if (!sky) {
        vec3 nearby = waterReceiverAt(uv + 1.0 / vec2(size), distance_);
        // Allow the expected depth change across a pixel and the depth copy's quantization.
        tolerance = 2.0 * length(nearby - receiver) + max(abs(distance_) / 65536.0, 1e-4);
    }
    WaterRefractionHit hit = WaterRefractionHit(P, Ngeo, distance_, tolerance, sky);
    // One receiver supplies the absorption depth. Keep neighbouring colour from other depth layers out.
    vec4 weights = vec4(
        waterRefractionWeight(taps.lo, vec2(size), taps.weights.x, hit),
        waterRefractionWeight(ivec2(taps.hi.x, taps.lo.y), vec2(size), taps.weights.y, hit),
        waterRefractionWeight(ivec2(taps.lo.x, taps.hi.y), vec2(size), taps.weights.z, hit),
        waterRefractionWeight(taps.hi, vec2(size), taps.weights.w, hit));
    float total = dot(weights, vec4(1.0));
    if (total <= 1e-6) return textureLod(u_sceneColor, straightUv, 0.0);
    return filteredWaterColor(uv, taps, weights, total);
}

bool waterNeedsSky(vec4 depth, vec4 colour) {
    // The depth copy tags clear pixels with 0.25 when scene alpha represents coverage.
    // The scene colour copy halves that coverage.
    return depth.g > 0.5 && (depth.a > 0.375 || colour.a < ${SCENE_FULL_COVERAGE_ALPHA} * 0.5);
}

bool waterUncoveredReceiver(vec3 surface, vec3 normal, inout vec2 uv, inout vec4 depth) {
    ivec2 size = textureSize(u_sceneDepthMap, 0);
    ivec2 centre = clamp(ivec2(uv * vec2(size)), ivec2(0), size - 1);
    // Start with the closest neighbours. An opaque sample in front of the water cannot supply its colour or thickness.
    const ivec2 offsets[8] = ivec2[8](ivec2(-1, 0), ivec2(1, 0), ivec2(0, -1), ivec2(0, 1),
        ivec2(-1, -1), ivec2(1, -1), ivec2(-1, 1), ivec2(1, 1));
    for (int i = 0; i < 8; ++i) {
        ivec2 pixel = centre + offsets[i];
        if (any(lessThan(pixel, ivec2(0))) || any(greaterThanEqual(pixel, size))) continue;
        vec2 candidate = (vec2(pixel) + 0.5) / vec2(size);
        vec4 sampleDepth = sceneDepthAt(candidate);
        if (sampleDepth.a >= 0.75) continue;
        if (sampleDepth.g <= 0.5 && dot(waterReceiverAt(candidate, sceneDistance(sampleDepth)) - surface, normal) > 0.0) continue;
        uv = candidate;
        depth = sampleDepth;
        return true;
    }
    return false;
}

${WAVE_FIELD_GLSL}
// The foam the swell leaves where it loses its energy (foamGrid.ts), from its column of the surface atlas: none outside its window, fading
// out over the window's last twentieth.
vec3 waterWaveFoam(vec2 p) {
    if (u_foamGridOn < 0.5) return vec3(0.0);
    vec2 f = (p - u_foamGridAt.xy) / (u_foamGridAt.z * u_foamGridAt.w);
    float inside = min(min(f.x, f.y), min(1.0 - f.x, 1.0 - f.y));
    if (inside <= 0.0) return vec3(0.0);
    return textureLod(u_rippleMap, u_foamGridRect.xy + f * u_foamGridRect.zw, 0.0).rba * smoothstep(0.0, 0.05, inside);
}
// Two numbers in 0..1 from a cell (Hoskins' hash: no sine, which costs more and repeats on some GPUs' half-precision sin).
vec2 waterFoamHash(vec2 h) {
    vec3 p3 = fract(vec3(h.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
}
// The distance from p to the nearest of a jittered cell's points (Worley F1), read as far as half a cell: every cell past the four about
// p's nearest corner lies at least half a cell away, so those four give it exactly up to there, and past it the foam's density reads 1
// whatever the distance is (waterFoamLace's ramps end by 0.5). Four cells read, not nine.
float waterFoamCells(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 s = step(0.5, f) - 1.0;
    float d1 = 8.0;
    for (int y = 0; y <= 1; ++y) for (int x = 0; x <= 1; ++x) {
        vec2 g = s + vec2(float(x), float(y));
        vec2 r = g + waterFoamHash(i + g) - f;
        d1 = min(d1, dot(r, r));
    }
    return min(sqrt(d1), 0.5);
}
// Smooth value noise, two of it at once (0 to 1), for the foam's own shape.
vec2 waterFoamNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 a = waterFoamHash(i), b = waterFoamHash(i + vec2(1.0, 0.0));
    vec2 c = waterFoamHash(i + vec2(0.0, 1.0)), d = waterFoamHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// How much of the swell's foam shows where it is \`c\` thick (0 to 1). Sea foam is white with round holes where its bubbles burst: as it
// thins the holes grow and run together, and what is left is rounded bands and clumps, never thin lines (cell walls drawn as threads read as
// lightning). So the foam is a density that falls toward each bubble's middle (the distance to the nearest of a jittered cell's points),
// two sizes of bubble one inside the other, bent by noise and patchy at a larger scale; the foam shows where that density is more than
// 1 - c, softly, and a little short of opaque. \`size\` world units a bubble cell, drifting with the foam. Where a cell is smaller than a
// pixel can show (\`pixel\` world units), the density becomes its average, so far foam is an even film rather than a shimmer, and the
// bubbles are not worked out at all once they would be wholly averaged away; nor where the foam is too thin to show.
float waterFoamLace(vec2 p, float time, float size, float pixel, float c) {
    float shows = smoothstep(0.02, 0.2, c) * 0.92;
    if (shows <= 0.0) return 0.0;
    float edge = 1.0 - c;
    float fine = smoothstep(0.12, 0.5, pixel / size);
    float density = 0.45;
    if (fine < 1.0) {
        vec2 q = (p + u_foamFlow * time) / size;
        vec2 shape = waterFoamNoise(q * 0.7);
        vec2 bend = shape - 0.5;
        vec2 w = q + bend * 0.6;
        float big = smoothstep(0.05, 0.5, waterFoamCells(w));
        float small = smoothstep(0.0, 0.42, waterFoamCells(w * 2.7 + 3.7));
        // Patches: thin foam lies in islands and streaks, not evenly.
        float patchy = waterFoamNoise(q * 0.45 + 7.1).x * 0.6 + shape.x * 0.4;
        density = mix((big * 0.65 + small * 0.35) * (0.55 + 0.45 * patchy), 0.45, fine);
    }
    return smoothstep(edge - 0.05, edge + 0.3, density) * shows;
}
${CAUSTICS_GLSL}
${SURFACE_WAVES}
float waterFoamBreakupNoise(vec2 p, float cellsPerPixel) {
    float keep = waterDetailVisibility(cellsPerPixel);
    return keep > 0.0 ? mix(0.5, waterNoise(p), keep) : 0.5;
}
// The zone's water at p: its surface's height, its depth and how high its waves stand, each texel decoded before the four about p are blended
// (bytes blended are no number). Past the region: the ocean's, where there is one.
${WATER_ZONE_AT_GLSL}
// The zone's field at p, decoded: the shore distance, the current, and the share of its waves a place keeps. Past the region: the ocean's.
${WATER_ZONE_FIELD_GLSL}
// The distance the surf runs in by at p: the shore's with a river's water taken for land and smoothed over the surf's length, so the crests
// come in as lines that turn to the shore as they near it and run straight across a river's mouth. Past the region: the ocean's.
${WATER_ZONE_SURF_GLSL}
// How much of the surf a current leaves at p: none in a river, and more and more of it away from where the river runs out into open water.
${WATER_ZONE_STILL_GLSL}
// How steep the shore is at p: 0 a gentle beach (waves wash up it), 1 rock or a cliff (they burst white on it).
${WATER_ZONE_STEEP_GLSL}
// The surf (waves.ts surfHeight): its crests are lines of phase (the distance the surf runs in by), and it rises, breaks and runs up by
// shore, the real distance to the shore. x its height, y how broken it is (white water on and behind a breaking crest).
${WATER_SURF_GLSL}
${WATER_CURL_GLSL}
${RIPPLE_AT_GLSL}
${SURFACE_SLOPE}
/// The first directional light that shines: xyz is where it stands in the sky, w 1 if there is one, color its colour and strength, tiles its place in the shadow atlas.
void waterSun(out vec4 dir, out vec4 color, out ivec2 tiles) {
    dir = vec4(0.0);
    color = vec4(0.0);
    tiles = ivec2(0);
    int slot = int(u_shadowParams.z) - 1;
    if (slot >= 0) {
        Light l = u_lights[slot];
        dir = vec4(-normalize(vec3(l.posDir.x, l.posDir.y, l.posDir.w)), 1.0);
        color = l.color;
        tiles = ivec2(int(l.shadowMap.x), int(mod(l.shadowMap.y, 8.0)));
    }
}

float waterInterfaceFresnel(float cosV, bool below) {
    if (below) {
        // Water-to-air rays outside Snell's window are reflected in full.
        float sinT = WATER_IOR * sqrt(max(1.0 - cosV * cosV, 0.0));
        if (sinT >= 1.0) return 1.0;
        cosV = sqrt(max(1.0 - sinT * sinT, 0.0));
    }
    return u_reflectance + (1.0 - u_reflectance) * pow(1.0 - cosV, 5.0);
}

vec3 waterMediumRadiance(vec3 shallow, vec3 deep) {
    vec4 sunDir, sunCol;
    ivec2 sunTiles;
    waterSun(sunDir, sunCol, sunTiles);
    vec3 skyIn = max(u_ambient.rgb + 0.282095 * u_envIrradiance[0].rgb * u_envTint.rgb, vec3(0.0));
    vec3 sunIn = sunDir.w > 0.5 ? sunCol.rgb * sunCol.a * max(sunDir.y, 0.0) : vec3(0.0);
    return mix(shallow, deep, 0.5) * (skyIn + sunIn);
}

${SURFACE_SUN_VISIBILITY_GLSL}

float waterReflectionWeight(ivec2 pixel, vec2 size, float weight, float hitDist, float thickness) {
    if (weight <= 0.0) return 0.0;
    vec4 depth = sceneDepthAt((vec2(pixel) + 0.5) / size);
    return depth.g < 0.5 && abs(sceneDistance(depth) - hitDist) <= thickness ? weight : 0.0;
}

/// What a ray from p along r meets in the scene copy, with confidence in alpha.
vec4 waterReflect(vec3 p, vec3 r, float eyeDist) {
    bool perspective = u_camera.w > 0.5;
    // In orthographic views the signed depth is relative to the render origin.
    // The vertical projection row gives the inverse world-space half-height.
    float traceScale = perspective ? eyeDist
        : 1.0 / max(length(vec3(u_projection[0][1], u_projection[1][1], u_projection[2][1])), 1e-20);
    float stride = max(traceScale * 0.03, 1e-4);
    float travelled = stride;
    float previousGap = -1.0;
    float previousDepth = 0.0;
    for (int i = 0; i < ${MOST_WATER_REFLECTION_STEPS}; ++i) {
        if (float(i) >= u_reflectSteps) break;
        vec3 q = p + r * travelled;
        vec4 clip = u_projection * vec4(q, 1.0);
        if (clip.w <= 1e-4) break;
        vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
        float qDist = perspective ? length(q - u_camera.xyz) : -dot(q, u_camera.xyz);
        // r how far the picture is, g whether it holds nothing there (the sky, painted after this copy was taken): nothing to meet, and the sky the lighting gave stays.
        vec4 scene = sceneDepthAt(uv);
        float sceneDist = sceneDistance(scene);
        float gap = qDist - sceneDist;
        float thickness = stride * 2.0 + (perspective ? qDist : traceScale) * 0.002;
        bool hit = scene.g < 0.5 && gap > 0.0 && gap < thickness;

        // A growing step can pass through the previous surface and leave its
        // silhouette in the same step. Check between the two samples if the
        // ray was close to entering that surface and now sees farther away.
        if (previousGap >= 0.0 && previousGap < stride && (scene.g >= 0.5 || sceneDist > previousDepth + stride)) {
            vec3 middle = q - r * (stride * 0.5);
            vec4 middleClip = u_projection * vec4(middle, 1.0);
            vec2 middleUv = middleClip.xy / middleClip.w * 0.5 + 0.5;
            vec4 middleScene = sceneDepthAt(middleUv);
            float middleDepth = sceneDistance(middleScene);
            float middleRayDepth = perspective ? length(middle - u_camera.xyz) : -dot(middle, u_camera.xyz);
            float middleGap = middleRayDepth - middleDepth;
            if (middleScene.g < 0.5 && middleGap > 0.0 && middleGap < thickness && abs(middleDepth - previousDepth) < stride) {
                uv = middleUv;
                sceneDist = middleDepth;
                hit = true;
            }
        }
        if (hit) {
            // Reflections fade at the edge of the screen.
            vec2 edge = min(uv, 1.0 - uv);
            // Bilinear colour can otherwise pick up a foreground object beside the depth-tested hit.
            ivec2 size = textureSize(u_sceneColor, 0);
            WaterColorFootprint taps = waterColorFootprint(uv, size);
            vec4 weights = vec4(
                waterReflectionWeight(taps.lo, vec2(size), taps.weights.x, sceneDist, thickness),
                waterReflectionWeight(ivec2(taps.hi.x, taps.lo.y), vec2(size), taps.weights.y, sceneDist, thickness),
                waterReflectionWeight(ivec2(taps.lo.x, taps.hi.y), vec2(size), taps.weights.z, sceneDist, thickness),
                waterReflectionWeight(taps.hi, vec2(size), taps.weights.w, sceneDist, thickness));
            float total = dot(weights, vec4(1.0));
            if (total <= 1e-6) return vec4(0.0);
            return vec4(filteredWaterColor(uv, taps, weights, total).rgb, smoothstep(0.0, 0.08, min(edge.x, edge.y)));
        }
        previousGap = scene.g < 0.5 ? -gap : -1.0;
        previousDepth = sceneDist;
        stride *= u_reflectGrowth;
        travelled += stride;
    }
    return vec4(0.0);
}

${VIEW_SPECULAR_AA_GLSL}

void main() {
${SCENE_LOG_DEPTH_GLSL}
#ifdef MESH_NORMALS
    highp vec3 P = v_worldXYZ;
#else
    highp vec3 P = vec3(v_worldPos.x, 0.0, v_worldPos.y);
#endif
    float time = u_time.x;
    vec3 viewDir = viewDirection(P);
    float viewKernel = viewSpecularKernel(viewDir);
    bool perspective = u_camera.w > 0.5;
    float waterDist = perspective ? length(P - u_camera.xyz) : -dot(P, u_camera.xyz);

    bool managedWaveSpace = waterManagedSurface && u_waveSpace > 0.5;
    bool farSurface = waterManagedSurface && u_farSurface > 0.5 && u_waterMeshView < 0.5;
    bool uvWaves = !farSurface && managedWaveSpace && u_tileMorph.x <= 0.0;
    vec2 waveLocal = uvWaves ? v_texCoord : P.xz;
    // A constant origin does not change the footprint. Differentiate before adding
    // it so moving across a pixel is still visible to the filter far from world zero.
    vec4 px = vec4(dFdx(waveLocal), dFdy(waveLocal));
    float footprint = waterPixelFootprint(px);
    // An orthographic pixel covers the same span at any distance. Its signed
    // depth is relative to the render origin and only used for depth tests.
    float waveSpan = perspective ? waterDist / (u_waveLength * 220.0) : footprint / u_waveLength;
    vec2 waveBaseHigh = uvWaves ? u_origin : u_renderOrigin.xz;
    vec2 waveBaseLow = uvWaves ? u_waterTileOriginLow : u_renderOriginLow.xz;
    vec2 wp = waveLocal + waveBaseHigh;

    // Accumulate the two optical layers as transmitted + lightingWeight * lighting.
    // Keep a single copy of the full lighting loop on drivers that inline it.
    vec3 lightingAlbedo = vec3(0.0);
    vec3 bodyNormal = vec3(0.0, 1.0, 0.0);
    vec3 coatNormal = bodyNormal;
    float coatRoughness = 0.0;
    vec3 transmitted = vec3(0.0);
    float lightingWeight = 1.0;
    float opacity = 1.0;

    // The apron uses the open ocean's colours. It needs no shore field, optical
    // atlas, or reflection trace.
    if (farSurface) {
        vec3 up = vec3(0,1,0);
        float crest;
        vec2 oceanSlope = waveSlope(wp, time, waveSpan, crest) * u_oceanWaves;
        oceanSlope *= 1.0 - smoothstep(0.12 * u_waveLength, 0.35 * u_waveLength, footprint);
        vec3 oceanNormal = normalize(vec3(-oceanSlope.x, 1.0, -oceanSlope.y));
        bool below = viewDir.y < 0.0;
        if (below) oceanNormal = -oceanNormal;
        float roughness = viewFilteredRoughness(u_roughness, viewKernel + rippleKernel(footprint, 1.0));
#ifdef ES_SURFACE_ONLY
        fragColor = vec4(0.0);
#else
        coatNormal = oceanNormal;
        coatRoughness = roughness;
        bodyNormal = below ? -up : up;
        vec3 shallow = mix(u_shallowColor.rgb, u_oceanLook.rgb, u_oceanLook.a);
        vec3 deep = mix(u_deepColor.rgb, u_oceanLook.rgb * u_deepColor.rgb / max(u_shallowColor.rgb, vec3(1e-3)), u_oceanLook.a);
        lightingAlbedo = below ? vec3(0.0) : deep;
        if (below) {
            float fresnel = waterInterfaceFresnel(clamp(dot(oceanNormal, viewDir), 0.0, 1.0), true);
            transmitted += waterMediumRadiance(shallow, deep) * fresnel;
            if (fresnel < 1.0) {
                // The flat apron reads straight through to the opaque scene.
                // The sky behind an empty ray is drawn later, so use its radiance.
                vec2 uv = sceneCopyUv(P);
                bool haveColor = texture(u_sceneColor, vec2(0.5)).a < 0.75;
                bool haveDepth = haveColor && sceneDepthAt(vec2(0.5)).a < 0.75;
                vec3 bent = refract(-viewDir, oceanNormal, WATER_IOR);
                vec4 picture = haveColor ? texture(u_sceneColor, uv) : vec4(0.0);
                vec3 through = picture.rgb;
                bool emptyRay = haveDepth && waterNeedsSky(sceneDepthAt(uv), picture);
                if ((!haveColor || emptyRay) && dot(bent, bent) > 0.5)
                    through = envRadiance(normalize(bent), 0.0, reflectionColumn(), P);
                transmitted += through * (1.0 - fresnel);
            }
        }
#endif
#ifdef ES_SURFACE_ONLY
        fragSurface = packWaterSurface(oceanNormal, roughness);
        fragAlbedo = vec4(0.0);
        return;
#endif
    } else {
        // The surface: the long waves, then the ripples they carry, flattened with distance so the far water is calm rather than aliased.
        // The zone's water at this pixel: how far in from the shore, how deep, how high the waves, the current. The open sea past the region has it all in
        // uniforms, and every read below is one a pixel there does not pay for (these maps have no mips, so a read at level 0 may sit in a branch).
        // Subtract the split origins before adding a pixel's local offset. Forming
        // an absolute float position first would round small lakes into bands.
        vec2 zoneFrame = (u_renderOrigin.xz - u_zoneOrigin) + (u_renderOriginLow.xz - u_zoneOriginLow);
        vec2 zonePoint = uvWaves
            ? v_texCoord + (u_tileZoneOffset.z > 0.5 ? u_tileZoneOffset.xy : u_origin - u_zoneOrigin)
            : P.xz + zoneFrame;
        vec2 heightReference = vec2(u_renderOrigin.y, u_renderOriginLow.y);
        ${waterZoneSample('heightReference')}
        // Take gradients before neighboring fragments branch on flow or discard at shore.
        vec4 flowPx = vec4(dFdx(flow), dFdy(flow));
        // The water's colour: the body's own where it has one (a river browner than the lake it runs into), blended by its share where bodies
        // meet; the material's elsewhere. Deep water darkens the body's colour as the material's deep colour darkens its shallow one.
        vec4 lookTex = zoneOn && zoneIn ? waterZoneLayer(zoneUv, 1.0) : vec4(u_oceanLook.rgb * u_oceanLook.a, 1.0 - u_oceanLook.a);
        float lookOwn = clamp(1.0 - lookTex.a, 0.0, 1.0);
        vec3 lookColor = lookOwn > 1e-3 ? lookTex.rgb / lookOwn : u_shallowColor.rgb;
        vec3 shallowColor = mix(u_shallowColor.rgb, lookColor, lookOwn);
        vec3 deepColor = mix(u_deepColor.rgb, lookColor * u_deepColor.rgb / max(u_shallowColor.rgb, vec3(1e-3)), lookOwn);
        float surfStep = max(u_zoneSize.x / float(textureSize(u_zoneSurfaceData, 0).x), 1e-3);
        float crest, ripFoam, rainNear, area;
        vec3 surf;
        vec2 toSea;
        vec2 waterPoint = rippleWindowPoint(waveLocal, waveBaseHigh, waveBaseLow, u_waterTextureAnchor.xy, u_waterTextureAnchor.zw);
        vec2 slope = surfaceSlope(wp, waterPoint, zonePoint, waveLocal, waveBaseHigh, waveBaseLow,
            time, waveSpan, px, zone, zoneOn, zoneRead, shoreDist, flow, flowPx, damp, calm, surfStep, crest, ripFoam, surf, toSea, rainNear, area);
        // Rain softens the reflection more where its rings are too fine to draw.
        float rainRough = clamp(u_rain, 0.0, 2.0) * mix(0.12, 0.02, rainNear);
        float subpixel = rippleKernel(footprint, calm);
        // The foam on a moving water sheet travels landward on the rise and back with the drawdown.
        float swashTravel = min(0.2 * u_surfLength, 1.25 * surf.x) * (1.0 - smoothstep(0.0, max(0.65 * u_surfLength, 1e-4), shoreDist));
        float foamTile = max(u_foamTile, 1e-4);
        vec3 foamState = waterWaveFoam(wp);
        vec2 foamTravel = u_surfTransport > 0.0 ? foamState.yz : vec2(0.0);
        vec2 swashOffset = toSea * swashTravel - foamTravel;
        vec2 foamUv = waterTiledUv(wp + swashOffset, waterPoint + swashOffset, u_foamFlow * time, foamTile, u_foamTexturePhase);
        vec4 foamPx = (px + vec4(dFdx(swashOffset), dFdy(swashOffset))) / foamTile;
        vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
        vec3 Ngeo = vec3(0.0, 1.0, 0.0);
        // How much of this is a breaker's lip come over (the surface faces down there: the roof of its tube, and the sheet falling from it).
        float lipOver = 0.0;
#ifdef MESH_NORMALS
        if (managedWaveSpace) {
            // The zone's surface: the mesh's normal is up (the hook lifts the vertices and leaves it alone, but for a breaker's lip).
            Ngeo = normalize(v_worldNormal);
            lipOver = 1.0 - smoothstep(-0.25, 0.15, Ngeo.y);
            // The zone's uv runs along x and z, so the ripples' slope needs no tangent frame: it is turned by the turn that takes up to
            // the mesh's normal (none at all but where a breaker's lip has turned it). A frame worked out from how the pixels lie across
            // the surface (perturbNormal) is one answer a triangle on water the hook has lifted under an up normal, and each triangle of
            // a steep face showed as a facet with a straight edge.
            vec3 lying = normalize(vec3(-slope.x, 1.0, -slope.y)), axis = vec3(Ngeo.z, 0.0, -Ngeo.x);
            N = normalize(lying * Ngeo.y + cross(axis, lying) + axis * (dot(axis, lying) / max(1.0 + Ngeo.y, 1e-3)));
        }
#endif
        // Seen from below, the surface turns over, and light goes the other way through it: out of the water, into the air.
        // A near crest can face an eye below its rest tangent. The displaced triangle determines which medium the view ray leaves.
        bool below = managedWaveSpace ? !gl_FrontFacing : dot(viewDir, Ngeo) < 0.0;
        if (below) { N = -N; Ngeo = -Ngeo; }
        // A face turned away from the eye cannot be seen: the steep front of a breaker seen from behind is hidden by its crest, and only the
        // surface's coarseness leaves a sliver of it on screen. Shaded by its own normal it mirrors the sky whole (N.V under zero is Fresnel 1),
        // an even grey line along every breaker; shaded by the surface's own normal it is the crest in front of it.
        if (!below) N = normalize(mix(N, Ngeo, smoothstep(-0.3, 0.1, -dot(N, viewDir))));

        // What is behind the water: the picture and the distance, where the frame took them.
        bool haveColor = texture(u_sceneColor, vec2(0.5)).a < 0.75;
        bool haveDepth = haveColor && sceneDepthAt(vec2(0.5)).a < 0.75;
        bool haveReflectionDepth = haveDepth;
        bool haveReceiverColor = haveColor;
        vec2 straightUv = sceneCopyUv(P);
        vec4 straightDepth = haveDepth ? sceneDepthAt(straightUv) : vec4(0.0);
        float behindDist = haveDepth ? sceneDistance(straightDepth) : waterDist + u_fallbackDepth;
        if (haveDepth && straightDepth.g <= 0.5 && behindDist < waterDist) {
            // The resolved depth can be from foreground geometry at a partially covered MSAA pixel.
            haveDepth = waterUncoveredReceiver(P, Ngeo, straightUv, straightDepth);
            haveReceiverColor = haveDepth;
            behindDist = haveDepth ? sceneDistance(straightDepth) : waterDist + u_fallbackDepth;
        }
        float column0 = max(behindDist - waterDist, 0.0);
        // Past the shore only the surf's film is water: over ground no lower than the water, within its height of the rest level (further off
        // it is the mesh stretched between two waters' heights); the depth test cuts it where the ground rises above it. Asked here, before the
        // waves and the light are worked out for it: a shader that may discard late is not let test depth early, and what leaves here does not pay for them.
        // The surface is held as high as the surf's sheet ever stands there (waterSwashLift): swashLift is that height, surf.x the sheet's now.
        float swashLift = shoreDist < 0.0 && zoneRead ? waterSwashLift(shoreDist, u_surfHeight * u_waveHeight * zone.z * zone.w * waterZoneStill(zonePoint), zone.y) : 0.0;
        float sheetMost = max(surf.x, swashLift);
        bool film = abs(P.y - zone.x) <= sheetMost + u_waveHeight * zone.z + 1e-3;
        // Ground lower than the water there (a dry basin) takes no film. The picture's depth says it of this very pixel; the baked depth only
        // of whole texels (dry is 0 and any wet one beside it raises the blend), which would cut the film in the texels' steps.
        float under = haveDepth ? column0 * abs(viewDir.y) - 2.0 * (sheetMost + u_waveHeight * zone.z) - 1.0 : shoreDepth - 1e-3;
        if (shoreDist < 0.0) {
            // Without the picture's depth there is no telling the water from the ground it has left: only the sheet itself is drawn.
            if ((haveDepth ? sheetMost : surf.x) <= 0.0 || !film) discard;
            // On a surveyed beach an oblique eye ray may see past an entire breaker. Use the ground
            // under this water column; the distant receiver on that ray cannot decide if the beach is wet.
            vec2 ground = zoneRead ? waterZoneLayer(zoneUv, 2.0).ba : vec2(0.0);
            if ((ground.y > 0.5 && ground.x < 0.05) || (ground.y <= 0.5 && under > 0.0)) discard;
        }

        if (waterManagedSurface && u_waterMeshView > 0.5) {
            vec3 bary = vec3(v_color.ba, 1.0-v_color.b-v_color.a);
            vec3 edge = smoothstep(vec3(0.0), max(fwidth(bary),vec3(1e-6))*1.05, bary);
            float line = 1.0-min(edge.x,min(edge.y,edge.z));
            fragColor = vec4(mix(vec3(0.001,0.004,0.006),vec3(0.045,0.57,0.61),line),1.0);
#ifdef ES_GBUFFER
            fragSurface = vec4(0.0);
            fragAlbedo = vec4(0.0);
#endif
            return;
        }
#ifdef ES_SURFACE_ONLY
        // The surface pass's program (DrawList): the record, after the discards that give the colour draw its shape, and nothing of what is
        // seen through the water or off it, which is most of this shader. The foam's roughness is left out with the rest.
        fragColor = vec4(0.0);
        fragSurface = packWaterSurface(normalize(N), viewFilteredRoughness(u_roughness + rainRough, viewKernel + subpixel));
        fragAlbedo = vec4(0.0);
        return;
#endif
        // Bent by the waves: the ray through the tilted surface against the ray through a flat one, over as much water as there is.
        float RATIO = below ? WATER_IOR : 1.0 / WATER_IOR;
        vec3 incident = -viewDir;
        vec3 bentWave = refract(incident, N, RATIO);
        vec3 bentFlat = refract(incident, Ngeo, RATIO);
        if (below) {
            // Only the wave normal decides whether anything gets out of the water.
            if (dot(bentWave, bentWave) < 0.5) bentFlat = bentWave;
            // The flat reference can reflect a ray the wave transmits. Use the original view ray as the offset's reference there.
            else if (dot(bentFlat, bentFlat) < 0.5) bentFlat = incident;
        }
        // How far the bent ray runs in the water before it meets what is behind: the depth over the refracted ray's slope, which is never more than
        // 49 degrees off straight down, not the eye's own line to the bed. Seen low across shallow water that line is many times the depth, and an
        // offset that long threw single pixels of the shallows off the far edge of what they lie on (specks of deep water over the sand).
        float incidence = abs(dot(viewDir, Ngeo));
        float slantIn = sqrt(max(1.0 - incidence * incidence, 0.0)) / WATER_IOR;
        float crossingCos = sqrt(1.0 - slantIn * slantIn);
        float path = below ? column0 : column0 * incidence / crossingCos;
        float reach = min(path, u_distortionRange) * u_refractionStrength;
        // The lateral offset arrives at the opaque receiver. Projecting that offset at the
        // interface instead magnifies it without bound as the camera approaches the water.
        vec3 farPoint = waterReceiverAt(straightUv, behindDist);
        vec4 offset = u_projection * vec4((bentWave - bentFlat) * reach, 0.0);
        float clipW = (u_projection * vec4(farPoint, 1.0)).w + offset.w;
        // Project the change relative to the known straight ray. A zero offset must
        // leave its texel exactly where it was, even when reconstructing farPoint rounded it.
        vec2 uv1 = straightUv + (offset.xy - (straightUv * 2.0 - 1.0) * offset.w) * (0.5 / max(clipW, 1e-4));
        if (clipW <= 0.0 || any(lessThan(uv1, vec2(0.001))) || any(greaterThan(uv1, vec2(0.999)))) uv1 = straightUv;
        vec3 behind = vec3(0.0);
        float column = column0;
        float receiverDepth = column0 * incidence;
        if (haveReceiverColor) {
            vec4 depthSample = haveDepth ? sceneDepthAt(uv1) : vec4(0.0);
            float dist1 = haveDepth ? sceneDistance(depthSample) : behindDist;
            vec3 receiver = farPoint;
            if (haveDepth && any(notEqual(uv1, straightUv))) {
                receiver = waterReceiverAt(uv1, dist1);
                bool sky = depthSample.g > 0.5;
                // The offset lands on a different view ray. Reject receivers on the
                // viewer's side of the local surface, even if their ray is longer.
                if (sky ? straightDepth.g < 0.5 : dot(receiver - P, Ngeo) > 0.0) {
                    uv1 = straightUv;
                    dist1 = behindDist;
                    depthSample = straightDepth;
                    receiver = farPoint;
                }
            }
            vec4 picture = haveDepth && any(notEqual(uv1, straightUv))
                ? waterRefractionColor(uv1, straightUv, P, Ngeo, receiver, dist1, depthSample.g > 0.5)
                : texture(u_sceneColor, uv1);
            behind = picture.rgb;
            // A fully covered backdrop can leave depth clear. Only fall back to the sky
            // along the bent ray when the grab leaves room for it.
            if (below && haveDepth && waterNeedsSky(depthSample, picture) && dot(bentWave, bentWave) > 0.5)
                behind = envRadiance(normalize(bentWave), 0.0, reflectionColumn(), P);
            column = max(dist1 - waterDist, 0.0);
            // The refracted bed lies on a different view ray. Its depth under this
            // surface comes from the reconstructed point, in the surface's normal direction.
            receiverDepth = haveDepth && depthSample.g < 0.5 ? max(dot(P - receiver, Ngeo), 0.0) : column * incidence;
            // The material refracts a scene-colour texel. Its depth belongs to its own view ray:
            // the same point that the underwater pass reconstructs when the lens crosses the surface.
            if (!below && haveDepth && depthSample.g < 0.5 && u_causticOn > 0.5 && u_causticRect.z == 0.0) {
                vec4 sun, sunColor;
                ivec2 tiles;
                waterSun(sun, sunColor, tiles);
                if (sun.w > 0.5) {
                    ivec2 size = textureSize(u_sceneDepthMap, 0);
                    ivec2 pixel = clamp(ivec2(uv1 * vec2(size)), ivec2(0), size - ivec2(1));
                    vec3 receiverDx, receiverDy;
                    vec3 receiverN = waterReceiverNormal(pixel, size, dist1, Ngeo, receiverDx, receiverDy);
                    float depth = zoneOn ? waterZoneAt(receiver.xz + zoneFrame, heightReference).x - receiver.y : dot(P - receiver, Ngeo);
                    vec3 extinction = u_absorption.rgb * u_density;
                    vec3 light = waterReceiverLight(receiver, receiverN, zoneOn ? vec3(0,1,0) : Ngeo, depth, sun.xyz, sunColor, extinction,
                                                    u_causticStrength, time, receiverDx, receiverDy);
                    if (any(greaterThan(light, vec3(0.0)))) behind *= 1.0 + light * sunSurfaceVisibility(receiver, tiles);
                }
            }
        }
        if (haveColor && !haveReceiverColor && dot(bentWave, bentWave) > 0.5) {
            behind = envRadiance(normalize(bentWave), 0.0, reflectionColumn(), P);
        }

        // The water in between takes the light out of it, red first, and gives back its own colour: more of it the deeper it goes.
        // Light bends down as it enters water and is never more than 49 degrees off straight down in it: what it crosses is the depth over that
        // slope, not the eye's own line to the bed, which seen low across the water is many times as long and would turn any sea deep.
        float water = below ? column : receiverDepth / crossingCos;
        vec3 transmit = exp(-u_absorption.rgb * (u_density * water));
        // From below the water between the eye and the surface is the camera's own medium (the underwater effect fogs it), not a column behind the surface.
        if (below) transmit = vec3(1.0);
        float murk = 1.0 - dot(transmit, vec3(1.0 / 3.0));
        vec3 scatterColor = mix(shallowColor, deepColor, 1.0 - exp(-water * u_density * u_deepening));

        // Foam: along the shore, where the water is shallow, broken by noise that moves; and on the crests of the waves.
        // Foam and edge softness belong to this surface point, before refraction.
        // An opaque receiver gives the depth under this pixel even at a grazing angle.
        // Keep the incidence floor only for the estimated depth where the scene copy has no receiver.
        float vertical = haveDepth && straightDepth.g < 0.5
            ? max(dot(P - farPoint, Ngeo), 0.0)
            : column0 * max(incidence, 0.15);
        // On the ground the surf runs up, the surface drawn is the sheet at its highest and the water may stand lower: what is under this
        // pixel is the ground, as far under it as the picture's depth says, and the sheet covers it only if it stands that high now. bare is
        // how far the water has fallen below this ground as a share of how high it ever comes: nothing while it is covered.
        float bare = 0.0;
        if (shoreDist < 0.0 && swashLift > 0.0 && haveDepth) {
            float gap = max(swashLift - surf.x, 0.0);
            bare = clamp((gap - vertical) / max(swashLift, 1e-4), 0.0, 1.0);
            vertical = max(vertical - gap, 0.0);
        }
        float baked = haveDepth ? shoreDist : min(shoreDist, shoreDepth);
        // Most of a sea has none of the foam below, and the noise that breaks it up need not be worked out to find that: the shore's asks for less water than
        // its width (pulse is 1 at most), a crest's for a crest past the line.
        float surfFoam = 0.0;
        float foam = 0.0;
        float crestLine = 1.0 - 0.3 * u_foamCrest;
        // Where the swell broke or a shore took it, a concentration that thickens toward a sheet: 1 - e^-c.
        float waveFoam = 1.0 - exp(-foamState.x);
        // Where the chop squeezes the surface toward a fold the crest breaks: white from u_whitecapSqueeze of its area lost, wholly white from twice that.
        // smoothstep(1 - squeeze, 1 - 2 squeeze, area), written out: smoothstep's edges falling is undefined.
        float whitecapT = clamp((1.0 - u_whitecapSqueeze - area) / max(u_whitecapSqueeze, 1e-3), 0.0, 1.0);
        float whitecap = u_whitecaps * whitecapT * whitecapT * (3.0 - 2.0 * whitecapT);
        waveFoam = max(waveFoam, whitecap);
        if ((u_foamWidth > 0.0 && ((haveDepth && vertical < u_foamWidth) || (zoneOn && baked < u_foamWidth))) || (u_foamCrest > 0.0 && crest > crestLine) || ripFoam > 0.0 || surf.y > 0.0
            || waveFoam > 0.004) {
            float foamScale = 1.0 / (u_rippleLength * ${WATER_FOAM_NOISE_WIDTH});
            vec2 breakupPoint = (waterPoint - foamTravel) * foamScale + u_foamBreakupPhase;
            float foamFootprint = footprint * foamScale;
            float breakup = waterFoamBreakupNoise(breakupPoint + vec2(time * 0.07, time * 0.05), foamFootprint) * 0.6
                          + waterFoamBreakupNoise(breakupPoint * 3.0 - vec2(time * 0.13, 0.0), foamFootprint * 3.0) * 0.4;
            float pulse = 0.65 + 0.35 * sin(time * 0.9 + breakup * 6.0);
            float shore = haveDepth && u_foamWidth > 0.0 ? clamp((1.0 - vertical / (u_foamWidth * pulse)) * 1.25 - breakup * 1.15, 0.0, 1.0) : 0.0;
            // The baked shore foams too, where the depth buffer cannot say (no chain, no float targets) and along the outline the zone traced.
            if (zoneOn && u_foamWidth > 0.0) {
                // With the picture's depth the shallows foam by it, pixel by pixel; the baked depth then adds only the traced outline, not its texels.
                shore = max(shore, clamp((1.0 - baked / (u_foamWidth * pulse)) * 1.25 - breakup * 1.15, 0.0, 1.0));
                if (shore > 0.0) {
                    // How the shore takes its waves: against rock or a cliff they burst white; up a gentle beach they wash in a thin line only; and the
                    // less room the wind has to raise them (a sheltered lake), the less of either.
                    float pound = waterZoneSteep(zonePoint);
                    float swash = 1.0 - smoothstep(0.0, surfStep * 1.5, shoreDist);
                    shore *= mix(swash * 0.6, 1.0, pound) * mix(0.3, 1.0, zone.w);
                }
            }
            float onCrest = u_foamCrest > 0.0 ? smoothstep(crestLine, 1.0, crest) * smoothstep(0.35, 0.75, breakup) : 0.0;
            // A breaker whitens as much on a beach as the waves are big, but bursts whitest on rock.
            if (surf.y > 0.0) {
                float pitch = smoothstep(0.045, 0.17, surf.x / max(u_surfLength, 1e-4));
                // White water is aerated wherever it is: a bore on the gentlest beach as much as a burst on rock.
                float aeration = max(max(pitch, surf.z), zoneOn ? waterZoneSteep(zonePoint) : 1.0);
                surfFoam = surf.y * smoothstep(0.15, 0.6, breakup + surf.y * 0.4) * mix(0.2, 1.0, aeration);
                // A bore's white water is foam as the swell's is: a sheet behind its front, thinning into bands and clumps of bubbles
                // toward the next one, not an even white.
                if (surf.z > 0.0) {
                    // Its bubbles are the surf's own size, a twentieth of a breaker's length: the swell's, sized by the sea's ripples, are
                    // blots a stride across to someone standing in the surf.
                    // And it is drawn out the way the water runs, up the beach and back: read nearer the shore than it lies by four tenths
                    // of the way, a bubble is two thirds longer across the shore than along it, and thinning foam trails in streaks. By the
                    // distance to the shore, which is the same all along a crest, so the pattern does not shear where the shore turns; and
                    // only over the last breaker and a half, past which the way to the shore is too rough a guess to move a pattern by
                    // (it drew rings round every kink in it).
                    vec2 laceAt = wp - toSea * (min(shoreDist, u_surfLength * 1.5) * 0.4);
                    float cell = min(u_rippleLength * 0.8, u_surfLength * 0.05);
                    float cover = surf.y * (0.75 + 0.25 * breakup);
                    // A train of breaking waves leaves larger clumps between crests. Carry them
                    // with the swash, taper them out before the thin film on the sand and use the
                    // same filtered lace sample. surf.z only admits water churned by a real break.
                    if (u_surfTrail > 0.0) {
                        float trail = min(u_surfTrail, 1.0) * smoothstep(0.0, 0.08, surf.y)
                            * smoothstep(0.0, 0.18 * u_surfLength, shoreDist)
                            * (1.0 - smoothstep(u_surfLength, 3.0 * u_surfLength, shoreDist));
                        cover = max(cover, trail * (0.43 + 0.39 * breakup + 0.22 * surf.y));
                        cell = mix(cell, u_surfLength * 0.18, trail);
                        laceAt += swashOffset * trail;
                    }
                    surfFoam = mix(surfFoam, waterFoamLace(laceAt, time, cell, footprint, cover), surf.z);
                }
                // On the beach the moving front is where a real layer of water meets the ground.
                if (haveDepth && shoreDist < 0.0 && u_foamWidth > 0.0) {
                    float edge = 1.0 - smoothstep(0.0, u_foamWidth, vertical);
                    // On a beach, a depth-limited bore can be thinner than
                    // one percent of a wavelength. Track that sheet's actual
                    // leading edge and its own maximum lift as it drains.
                    float rim = smoothstep(0.0, 0.04 * u_surfLength, surf.x);
                    if (u_surfTransport > 0.0 && swashLift > 0.0) {
                        float run = smoothstep(0.05, 0.62, surf.x / swashLift);
                        float head = 1.0 - smoothstep(0.0, max(swashLift * 0.48, 1e-4), vertical);
                        float sheet = smoothstep(0.0, 0.003 * u_surfLength, swashLift);
                        rim = max(rim, run * sheet * (0.24 + 0.76 * head));
                    }
                    surfFoam = max(surfFoam, edge * smoothstep(0.05, 0.65, breakup + surf.y * 0.5) * rim);
                }
            }
            // The swell's foam through its bubbles: a sheet where it is thick, holed into rounded bands and clumps where it thins.
            float bubbleSize = mix(u_rippleLength * 0.8, max(u_rippleLength * 0.8, u_surfLength * 0.12),
                u_foamPorosity * surf.z);
            float waveLace = waterFoamLace(wp - foamTravel, time, bubbleSize, footprint, waveFoam * (0.75 + 0.25 * breakup));
            foam = clamp(max(max(max(max(shore, onCrest * u_foamCrest), ripFoam * (0.55 + 0.45 * breakup)), surfFoam), waveLace), 0.0, 1.0);
        }
        // The texture as coverage: a texel holding c of foam shows where the foam asked for is more than 1 - c, rising to full over the rest,
        // so thin foam keeps only the texture's densest marks and thick foam fills it. c = 1 leaves the foam as it was, and no foam stays none whatever c is.
        if (foam > 0.0) {
            vec2 foamTexel;
            // Foam on a current is carried with it, as the surface is (surfaceSlope).
            if (dot(flow, flow) > 1e-6) {
                vec3 phase = waterFlowPhase(time);
                vec2 along = flow / foamTile;
                vec4 driftPx = flowPx / foamTile;
                vec4 px0 = foamPx - driftPx * phase.x, px1 = foamPx - driftPx * phase.y;
                foamTexel = mix(textureGrad(u_foamMap, foamUv - along * phase.y, px1.xy, px1.zw).rg,
                                textureGrad(u_foamMap, foamUv - along * phase.x, px0.xy, px0.zw).rg, phase.z);
            } else {
                foamTexel = textureGrad(u_foamMap, foamUv, foamPx.xy, foamPx.zw).rg;
            }
            float foamCover = foamTexel.r;
            foam = clamp((foam - (1.0 - foamCover)) / max(foamCover, 1e-3), 0.0, 1.0);
            // Red alone tends to an opaque sheet as the concentration approaches
            // saturation. Green stores the open-water fraction at that limit, so
            // even a dense raft has holes. Its mips preserve their area at range.
            float filled = 1.0 - u_foamPorosity * foamTexel.g;
            foam *= filled;
            surfFoam *= filled;
        }
        // A lip that has come over is water thrown into the air and falling: white through, whatever foam lay on it.
        foam = max(foam, lipOver);
        // Foam floats on top: from under the water it is a thin shadow on the light, not a white sheet.
        if (below) foam *= 0.2;
        // Ground the sheet has left has no water on it to foam (its waterline is where the sheet stands now, not here).
        if (bare > 0.0) { foam = 0.0; surfFoam = 0.0; }
        // Foam stands on the water: a layer some hundredths of a ripple thick where it is a sheet, thinning to nothing at its holes and
        // its edge. Its surface slopes as its cover changes, and the light it takes changes with that slope: lit flat it is white paper
        // laid on the sea. The slope is the cover's own, from one pixel to the next, turned into the world's by how the world lies across
        // those pixels; held to a steep bank's, since a hole's edge a pixel wide would otherwise be a cliff.
        if (foam > 0.0 && !below && u_foamRelief > 0.0) {
            vec2 ax = px.xy, ay = px.zw;
            float det = ax.x * ay.y - ax.y * ay.x;
            if (abs(det) > 1e-10) {
                float fx = dFdx(foam), fy = dFdy(foam);
                vec2 rise = vec2(ay.y * fx - ax.y * fy, ax.x * fy - ay.x * fx) / det * (u_foamRelief * u_rippleLength * 0.04);
                float steepness = length(rise);
                if (steepness > 1.5) rise *= 1.5 / steepness;
                N = normalize(N - vec3(rise.x, 0.0, rise.y) * N.y);
            }
        }

        // Two layers, as water is: the body, lit as what is under the surface (its light does not turn with every ripple, so the ripples do not
        // shade it in dark spots), and the surface over it, a coat of water's own reflectance that mirrors by the ripples' normal.
        vec3 Nbody = normalize(mix(Ngeo, N, u_bodyShading));
        coatNormal = N;
        bodyNormal = Nbody;
        // Under the swell's foam the water holds the bubbles it was churned with: a paler, brighter body that the foam on top lies over.
        float bubbles = below ? 0.0 : waveFoam * u_bubbleScatter;
        vec3 albedo = mix(mix(scatterColor, mix(shallowColor, vec3(0.92, 0.98, 1.0), 0.45), bubbles) * mix(murk, 1.0, bubbles * 0.6), u_foamColor.rgb, foam);
        float roughness = viewFilteredRoughness(mix(u_roughness + rainRough, 0.7, foam), viewKernel + subpixel * (1.0 - foam));
        // The sea is seldom in shadow and its edge is lost in the waves: the sun's shadow is read as one hard edge here, not as a penumbra.
        g_shadowHard = 1.0;
        coatRoughness = roughness;
        lightingAlbedo = albedo;
        float fresnel = waterInterfaceFresnel(clamp(dot(N, viewDir), 0.0, 1.0), below);
        vec3 down = below ? vec3(1.0) : exp(-u_absorption.rgb * (u_density * receiverDepth * u_bedShade));
        vec3 seen = behind * transmit * down * (1.0 - fresnel) * (1.0 - foam);
        // Both sides trace the same scene copy. Keep one call so drivers that inline the ray march only compile it once.
        bool traceMirror = fresnel > (below ? 0.02 : 0.03) && haveReflectionDepth && u_mirror > 0.5;
        vec4 met = vec4(0.0);
        if (traceMirror) {
            vec3 away = reflect(-viewDir, N);
            // Above the surface, turn a ray that points into the water back toward the sky rather than tracing the bed.
            if (!below) away.y = abs(away.y);
            met = waterReflect(P, away, waterDist);
        }
        // From below the surface reflects the light scattered in the water. A screen
        // hit supplies a reflection of the world under it where that is available.
        vec3 mirror = vec3(0.0);
        if (below && fresnel > 0.0) {
            // Use the light from open water for rays the trace misses or skips.
            mirror = mix(waterMediumRadiance(shallowColor, deepColor), met.rgb, met.a);
        }
        seen += mirror * fresnel * (1.0 - foam);
        // Blend screen reflections into the surface lighting before adding
        // transmission, which already accounts for Fresnel reflectance.
        if (!below && traceMirror) {
            float coverage = met.a * fresnel * (1.0 - foam) * 0.9;
            lightingWeight = 1.0 - coverage;
            seen += coverage * met.rgb;
        }
        vec3 color = seen;
        // Light through the crests: a wave's top is thin, and seen against a low sun the light that came through it is the water's own colour,
        // brightest where the eye looks into the sun and across the water (a crest seen from above is all depth), out of the sun's shadow.
        if (!below && u_crestScatter > 0.0 && crest > 0.25) {
            vec4 sunAt, sunLight;
            ivec2 sunTiles;
            waterSun(sunAt, sunLight, sunTiles);
            float toward = max(dot(-viewDir, sunAt.xyz), 0.0);
            if (sunAt.w > 0.5 && toward > 0.0) {
                float glow = toward * toward * toward * toward * smoothstep(0.25, 0.9, crest) * (1.0 - abs(viewDir.y))
                           * (1.0 - fresnel) * (1.0 - foam);
                color += sunLight.rgb * sunLight.a * shallowColor * glow * u_crestScatter * sunSurfaceVisibility(P, sunTiles);
            }
        }
        // At its edge the water thins to nothing: over the last u_edgeSoftness of depth the ground behind shows through more and more, so the
        // water meets the shore along a soft line and not the zone's texel steps. The surf's white stays, riding up the sand.
        if (!below && haveColor && haveDepth && u_edgeSoftness > 0.0) {
            float thin = max(smoothstep(0.0, u_edgeSoftness, vertical), surfFoam);
            vec3 ground = textureLod(u_sceneColor, straightUv, 0.0).rgb;
            // Sand the surf has just left is wet: darker, and for a moment under a film of water that mirrors the sky, which drains as the
            // water falls away from it and is back with the next wave. Toward the top of the run-up, where the sheet barely comes, less of both.
            if (swashLift > 0.0 && shoreDist < 0.0) {
                float reached = smoothstep(0.0, 0.25, swashLift / max(0.18 * u_surfHeight * u_waveHeight * zone.z * zone.w, 1e-4));
                float glaze = 1.0 - smoothstep(0.0, 0.85, bare);
                vec3 wetGround = ground * (1.0 - u_wetSand * 0.3 * reached);
                ground = wetGround;
                thin = mix(thin, 1.0, clamp(fresnel * (0.25 + 0.75 * glaze * glaze), 0.0, 1.0) * reached * u_wetSand);
            }
            color = mix(ground, color, thin);
            lightingWeight *= thin;
        }
        transmitted = color;
        opacity = haveColor ? 1.0 : 0.85;
    }
#ifndef ES_SURFACE_ONLY
    SurfaceExt ext = surfaceExtNone(coatNormal);
    ext.misc.x = 0.0;
    ext.coat = vec4(1.0, coatRoughness, max(u_reflectance, 1e-4), 0.0);
    vec3 lit = applyLightingSurface(lightingAlbedo, bodyNormal, P, viewDir, 0.0, 1.0, 0.0, 1.0, ext);
    fragColor = vec4(esFitHDRTarget(lit * lightingWeight + transmitted), opacity);
#ifdef ES_GBUFFER
    fragSurface = packWaterSurface(normalize(coatNormal), coatRoughness);
    fragAlbedo = vec4(0.0);
#endif
#endif
}
#pragma end

`;

// A texel records the very surface the player sees at this world position. Two channels hold
// its upward normal, two its displaced elevation. The pass is drawn through the zone's own
// material, including its authored normal map, weather, surf, current and disturbances.
const WATER_OPTICAL_FRAGMENT = `precision highp float;
in vec2 v_texCoord;
out vec4 fragColor;
${WATER_ZONE_LAYER_GLSL}
${WATER_ZONE_SHORE_GLSL}
${WATER_BEND_GLSL}
${WAVE_FIELD_GLSL}
${WAVE_HEIGHT}
${WATER_ZONE_AT_GLSL}
${WATER_ZONE_SURF_GLSL}
${WATER_ZONE_STILL_GLSL}
${WATER_SURF_GLSL}
${PIXEL_FOOTPRINT_GLSL}
${SURFACE_WAVES}
${RIPPLE_AT_GLSL}
${SURFACE_SLOPE}
${WATER_RIPPLE_HEIGHT_GLSL}
void main() {
    vec2 offset = v_texCoord * u_bakeA.z;
    vec2 wp = u_bakeA.xy + (u_causticRectLow + offset);
    float time = u_bakeA.w;
    vec4 px = vec4(dFdx(v_texCoord), dFdy(v_texCoord)) * u_bakeA.z;
    vec2 zonePoint = (u_bakeA.xy - u_zoneOrigin) + (u_causticRectLow - u_zoneOriginLow) + offset;
    ${waterZoneSample('vec2(u_waterHeightOrigin, 0.0)')}
    vec4 flowPx = vec4(dFdx(flow), dFdy(flow));
    if (shoreDist < 0.0) { fragColor = vec4(0.0); return; }
    float surfStep = max(u_zoneSize.x / float(textureSize(u_zoneSurfaceData, 0).x), 1e-3);
    float crest, foam, rainNear, area;
    vec3 surf;
    vec2 toSea;
    vec2 waterPoint = rippleWindowPoint(offset, u_bakeA.xy, u_causticRectLow, u_waterTextureAnchor.xy, u_waterTextureAnchor.zw);
    vec2 slope = surfaceSlope(wp, waterPoint, zonePoint, offset, u_bakeA.xy, u_causticRectLow,
                              time, 0.0, px, zone, zoneOn, zoneRead, shoreDist,
                              flow, flowPx, damp, calm, surfStep, crest, foam, surf, toSea, rainNear, area);
    vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));
    // The surface as the mesh's finest ring draws it, and Waters.sample reads it: waves it cannot hold are in the normal only.
    vec2 ripPoint = rippleWindowPoint(offset, u_bakeA.xy, u_causticRectLow, u_rippleOrigin, u_rippleOriginLow);
    float height = zone.x + (waterWaveHeight(wp, time, u_cellSize) * damp + surf.x + waterRippleHeight(ripPoint, u_cellSize)) * u_geoWaves;
    float code = floor(clamp((height - u_bakeB.x) / u_bakeB.y, 0.0, 1.0) * 65535.0 + 0.5);
    fragColor = vec4((normal.xz * 127.0 + 128.0) / 255.0, floor(code / 256.0) / 255.0, mod(code, 256.0) / 255.0);
}
`;

// Keep the types, defaults and order from the surface shader. Select by what the bake reads, including both wave paths.
const opticalInputs = new Set(WATER_OPTICAL_FRAGMENT.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').match(/\bu_\w+\b/g));
const opticalParams = Array.from(WATER.matchAll(/^#pragma param[ 	]+(\w+)[^\n]*/gm))
    .filter(([, name]) => opticalInputs.has(name!))
    .map(([declaration]) => declaration)
    .join('\n');

export const WATER_CAUSTIC_BAKE = `#pragma shader "Water Optical Surface"
#pragma version 300 es
#pragma domain PostProcess
#pragma switch WATER_ANALYTIC_WAVES
${opticalParams}
#pragma param u_bakeA vec4 default(0,0,1,0)
#pragma param u_bakeB vec4 default(0,1,256,0)
#pragma fragment
${WATER_OPTICAL_FRAGMENT}#pragma end
`;

export const WATER_SHADER_TEMPLATE = makeBuiltinShaderTemplate('water', 'Water',
    'Waves, refraction, reflection, depth absorption and foam for a horizontal body of water.', WATER);
