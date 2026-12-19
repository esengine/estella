// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    planetSea.ts
 * @brief   A planet's sea: a lit, translucent sphere at sea level with grouped wave slopes, chop and a shore foam line.
 * @details No displacement, ripples or caustics.
 */
import { MeshChannel, MeshChannelType, packChannels, type MeshData } from '../asset/meshFormat';
import { HASH13_GLSL, SCENE_COPY_GLSL, SCENE_LOG_DEPTH_GLSL, VIEW_SPECULAR_AA_GLSL, WATER_DETAIL_VISIBILITY_GLSL, WATER_SURFACE_GLSL } from '../render/shaderLib';
import type { Vec3, Vec4 } from '../types';
import { lakeTangents, type PlanetLake } from './planetProvider';

const TAU = 2 * Math.PI;
const SEA_WARP_LENGTHS = [2.7, 3.1, 2.3] as const;
const SEA_FOAM_LENGTH = 0.45;
export const SEA_FOAM_DEPTH_FRACTION = 0.22;
const SEA_FOAM_DIRECTION = [0.37, 0.29, 0.41] as const;
const SEA_WAVES = [
    { direction: [0.82, 0.21, 0.53], length: 1.0, strength: 1.0, speed: 0.9, phase: 0.0, bend: [1.3, 0.8, -1.0, 2.1], swell: [0.7, -1.2, 0.8, 3.0] },
    { direction: [-0.44, 0.62, 0.65], length: 0.61, strength: 0.8, speed: 1.15, phase: 1.3, bend: [-1.3, 1.7, 1.1, -3.3], swell: [-1.1, 0.6, 1.2, -2.4] },
    { direction: [0.31, -0.74, 0.6], length: 0.37, strength: 0.36, speed: 1.5, phase: 2.9, bend: [2.2, -1.7, 1.9, 4.2], swell: [1.3, 1.0, -0.7, 2.7] },
].map(wave => {
    const length = Math.hypot(...wave.direction);
    return { ...wave, direction: wave.direction.map(value => Math.fround(value / length)) };
});

/**
 * The chop between the waves: noise, not more trains, as a short train shows its many even crests side by side however it is bent.
 * `size` is a lattice cell, as a share of the longest wave.
 */
const SEA_CHOP = { size: 0.17, strength: 0.95, drift: [0.12, -0.09, 0.1] } as const;

/**
 * The small ripples over the waves: layers of noise on a lattice fixed to the sea, each drifting its own way. `size` is a lattice cell, as a
 * share of the longest wave, and `drift` how many of them it goes in a second.
 */
const SEA_RIPPLES = [
    { size: 0.06, strength: 1.0, drift: [0.21, 0.13, -0.17] },
    { size: 0.023, strength: 0.75, drift: [-0.37, 0.19, 0.29] },
    { size: 0.0085, strength: 0.55, drift: [0.33, -0.61, 0.47] },
] as const;
/** Cells after which a lattice repeats, so its phase at the render origin is a small number. */
const SEA_LATTICE_PERIOD = 128;
/** How much sooner than flat water's detail the sea's normals fade as the pixel grows over them. */
const SEA_NORMAL_MINIFICATION = 1.8;
/**
 * The groups the waves come in: noise on a lattice of `size` times the longest wave, which bends each train's crests and raises and lays it
 * its own way. Trains of one height with straight crests cross in a lattice, plain to see in the sun's glint from high up.
 */
const SEA_GROUPS = { size: 2.1, drift: [0.011, -0.007, 0.009] } as const;

/** Phases at the render origin in the sea's own coordinates, reduced before conversion to float uniforms. */
export function planetSeaWavePhases(relativeCentre: Vec3, waveLength: number): { warpFoam: Vec4; waves: Vec4; ripples: Vec4[]; groups: Vec4; chop: Vec4 } {
    const length = Math.fround(Math.max(waveLength, 1e-3));
    const span = (scale: number): number => Math.fround(length * Math.fround(scale));
    const phase = (distance: number, period: number): number => ((distance % period) / period) * TAU;
    const along = ([x, y, z]: readonly number[]): number => -(
        x! * relativeCentre.x + y! * relativeCentre.y + z! * relativeCentre.z);
    const lattice = (size: number): Vec4 => {
        const cell = span(size), cells = (value: number): number => {
            const at = (-value / cell) % SEA_LATTICE_PERIOD;
            return at < 0 ? at + SEA_LATTICE_PERIOD : at;
        };
        return { x: cells(relativeCentre.x), y: cells(relativeCentre.y), z: cells(relativeCentre.z), w: 0 };
    };
    const [first, second, third] = SEA_WAVES.map(wave => phase(along(wave.direction), span(wave.length)));
    return {
        warpFoam: {
            x: phase(-relativeCentre.z, span(SEA_WARP_LENGTHS[0]) * TAU),
            y: phase(-relativeCentre.x, span(SEA_WARP_LENGTHS[1]) * TAU),
            z: phase(-relativeCentre.y, span(SEA_WARP_LENGTHS[2]) * TAU),
            w: phase(along(SEA_FOAM_DIRECTION.map(Math.fround)), span(SEA_FOAM_LENGTH) * TAU),
        },
        waves: { x: first!, y: second!, z: third!, w: 0 },
        ripples: SEA_RIPPLES.map(({ size }) => lattice(size)),
        groups: lattice(SEA_GROUPS.size),
        chop: lattice(SEA_CHOP.size),
    };
}

/** A unit sphere mesh, with optional extra latitude bands between its north pole and first latitude. */
export function buildSphereMesh(rings: number, segments: number, capRings = 1): MeshData {
    const r = Math.max(2, Math.floor(rings)), s = Math.max(3, Math.floor(segments));
    const cap = Math.max(1, Math.floor(capRings)), bands = r + cap - 1;
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
        { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
    ]);
    const count = (bands + 1) * (s + 1);
    const vertices = new Uint8Array(count * vertexStride);
    const view = new DataView(vertices.buffer);
    const [pos, uv, color, normal] = channels.map((c) => c.offset) as [number, number, number, number];
    for (let j = 0; j <= bands; j++) {
        // Near the pole, concentrate the first rings where the chord error matters most.
        const latitude = (j <= cap ? (j / cap) ** 2 : j - cap + 1) / r;
        const theta = latitude * Math.PI, sin = Math.sin(theta), cos = Math.cos(theta);
        for (let i = 0; i <= s; i++) {
            const phi = (i / s) * Math.PI * 2;
            const x = sin * Math.cos(phi), y = cos, z = sin * Math.sin(phi);
            const base = (j * (s + 1) + i) * vertexStride;
            view.setFloat32(base + pos, x, true); view.setFloat32(base + pos + 4, y, true); view.setFloat32(base + pos + 8, z, true);
            view.setFloat32(base + uv, i / s, true); view.setFloat32(base + uv + 4, latitude, true);
            for (let k = 0; k < 4; k++) view.setUint8(base + color + k, 255);
            view.setFloat32(base + normal, x, true); view.setFloat32(base + normal + 4, y, true); view.setFloat32(base + normal + 8, z, true);
        }
    }
    const indices = new Uint32Array(bands * s * 6);
    let at = 0;
    for (let j = 0; j < bands; j++) for (let i = 0; i < s; i++) {
        const a = j * (s + 1) + i, b = a + 1, c = a + s + 1, d = c + 1;
        // Counter-clockwise from outside: down the band, then along it.
        indices.set([a, b, c, b, d, c], at);
        at += 6;
    }
    return { channels, vertexStride, vertexCount: count, vertices, indices, aabbMin: [-1, -1, -1], aabbMax: [1, 1, 1] };
}

/** How many rings a lake's surface has from its middle to its shore. */
const LAKE_RINGS = 8;

/**
 * A lake's surface: a disc on the sphere at `radius` (the planet's radius plus the lake's level), out to the lake's shore along each of its ways, its
 * places relative to its middle (where the lake's entity stands) so they keep their precision on a large planet, its normals out of the sphere.
 */
export function buildLakeMesh(lake: PlanetLake, radius: number): MeshData {
    const ways = lake.shore.length;
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
        { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
    ]);
    const d = lake.direction, [a, b] = lakeTangents(d);
    const count = 1 + ways * LAKE_RINGS;
    const vertices = new Uint8Array(count * vertexStride);
    const view = new DataView(vertices.buffer);
    const [pos, uv, color, normal] = channels.map((c) => c.offset) as [number, number, number, number];
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const put = (k: number, n: readonly number[], u: number, v: number): void => {
        const base = k * vertexStride;
        for (let c = 0; c < 3; c++) {
            // Relative to the middle, taken before narrowing to float.
            const p = (n[c]! - d[c]!) * radius;
            view.setFloat32(base + pos + c * 4, p, true);
            view.setFloat32(base + normal + c * 4, n[c]!, true);
            min[c] = Math.min(min[c]!, p); max[c] = Math.max(max[c]!, p);
        }
        view.setFloat32(base + uv, u, true); view.setFloat32(base + uv + 4, v, true);
        for (let c = 0; c < 4; c++) view.setUint8(base + color + c, 255);
    };
    put(0, d, 0.5, 0);
    for (let w = 0; w < ways; w++) {
        const t = (w / ways) * Math.PI * 2, c = Math.cos(t), sn = Math.sin(t);
        const way = [a[0] * c + b[0] * sn, a[1] * c + b[1] * sn, a[2] * c + b[2] * sn];
        for (let j = 1; j <= LAKE_RINGS; j++) {
            const angle = (lake.shore[w]! * j / LAKE_RINGS) / radius, along = Math.sin(angle), up = Math.cos(angle);
            put(1 + w * LAKE_RINGS + (j - 1), [d[0] * up + way[0]! * along, d[1] * up + way[1]! * along, d[2] * up + way[2]! * along], w / ways, j / LAKE_RINGS);
        }
    }
    const indices = new Uint32Array(ways * (2 * LAKE_RINGS - 1) * 3);
    let at = 0;
    const ring = (w: number, j: number): number => 1 + (w % ways) * LAKE_RINGS + (j - 1);
    for (let w = 0; w < ways; w++) {
        // Counter-clockwise seen from above the water: the ways turn clockwise about the outward normal.
        indices.set([0, ring(w + 1, 1), ring(w, 1)], at); at += 3;
        for (let j = 1; j < LAKE_RINGS; j++) {
            indices.set([ring(w, j), ring(w + 1, j), ring(w, j + 1), ring(w + 1, j), ring(w + 1, j + 1), ring(w, j + 1)], at); at += 6;
        }
    }
    return { channels, vertexStride, vertexCount: count, vertices, indices, aabbMin: min as [number, number, number], aabbMax: max as [number, number, number] };
}

import { makeBuiltinShaderTemplate } from '../render/builtinShaders';

function planetSeaSource(): string {
    const number = (value: number): string => Number.isInteger(value) ? value.toFixed(1) : String(value);
    const waves = SEA_WAVES.map(({ direction, length, strength, speed, phase, bend, swell }, index) => {
        const originPhase = `u_seaWavePhase.${'xyz'[index]}`;
        const group = (by: readonly number[]): string => `dot(group, vec4(${by.map(number).join(', ')}))`;
        return `(${number(strength)} * seaSwell(${group(swell)})) * seaWave(q, vec3(${direction.join(', ')}), L * ${number(length)}, ${speed}, ${number(phase)} + ${originPhase} + ${group(bend)}, dx, dy)`;
    }).join('\n        + ');
    const ripples = SEA_RIPPLES.map(({ size, strength, drift }, index) =>
        `seaRipple(q, L * ${number(size)}, u_seaRipplePhase${index}.xyz + vec3(${drift.join(', ')}) * u_time.x, ${number(strength)}, dx, dy, ripple, lace);`,
    ).join('\n    ');
    return `#pragma shader "Planet Sea"
#pragma version 300 es
#pragma domain Lit
#pragma feature ES_LOG_SCENE_DEPTH
// The sea's colour in deep water, and how much of it there is over what is under it.
#pragma param u_seaColor color default(0.05,0.3,0.45,1)
#pragma param u_seaOpacity float default(0.85) range(0,1) ui(slider)
#pragma param u_seaShallowColor color default(0.17,0.63,0.69,0)
// The sphere's radius, so a place on the sea is the same place wherever the planet stands: the waves are laid on the sphere, not on the world.
#pragma param u_seaRadius float default(4000) range(1,10000000)
// Render-relative centre, with w set for the sphere drawn by the Planet component.
#pragma param u_planetCenter vec4 default(0,0,0,0) ui(hidden)
#pragma param u_seaCapRotation vec4 default(0,0,0,1) ui(hidden)
// 1 while the eye of the view being drawn is under the sphere's sea (set per view by the Planet), when its surface is seen from below.
#pragma param u_seaEyeInside float default(0) ui(hidden)
#pragma param u_seaWarpFoamPhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_seaWavePhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_seaChopPhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_seaGroupPhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_seaRipplePhase0 vec4 default(0,0,0,0) ui(hidden)
#pragma param u_seaRipplePhase1 vec4 default(0,0,0,0) ui(hidden)
#pragma param u_seaRipplePhase2 vec4 default(0,0,0,0) ui(hidden)
// The longest of the waves, crest to crest, in metres, and how steep they are (0 is a mirror).
#pragma param u_waveLength float default(30) range(0.1,10000)
#pragma param u_waveSteepness float default(0.5) range(0,2) ui(slider)
// How choppy the small ripples on them are: they break the sun's glint into sparkles and the sky's reflection into streaks. 0 is glass between the waves.
#pragma param u_ripples float default(0) range(0,2) ui(slider)
// How deep the water is before the bottom is lost to its colour, in metres: shallower, it is clearer and paler, and lines of foam run in over it and break white where it meets the ground.
#pragma param u_shallowDepth float default(8) range(0.01,10000)
#pragma param u_foam float default(0.7) range(0,1) ui(slider)
// What stands behind the sea, where the frame has it: how far through the water the bottom is.
#pragma param u_sceneDepthMap texture default(white) texel(data)
// Request the depth copy even in a view without post-processing effects.
#pragma param u_requiresSceneDepth float default(1) ui(hidden)
#pragma param u_surfaceDepth float default(0) ui(hidden)

#pragma vertexoffset
vec3 seaCapTurn(vec3 p, vec4 rotation) {
    vec3 t = 2.0 * cross(rotation.xyz, p);
    return p + rotation.w * t + cross(rotation.xyz, t);
}
void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    vec4 rotation = u_seaCapRotation;
    if (dot(rotation.xyz, rotation.xyz) > 0.0) {
        local = seaCapTurn(local, rotation);
        localNormal = seaCapTurn(localNormal, rotation);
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
layout(location = 2) out vec4 fragAlbedo;
#else
out vec4 fragColor;
#endif

${SCENE_COPY_GLSL}
${VIEW_SPECULAR_AA_GLSL}
${WATER_SURFACE_GLSL}
${WATER_DETAIL_VISIBILITY_GLSL}
// A footprint along a crest stays in phase. Fade only what the pixel crosses. The sea's normals feed a sharp glint, which folds a pattern
// near a pixel's size into moire before the pattern itself does, so they go sooner than the flat water's detail.
float seaCrestVisibility(vec3 way, float period, vec3 dx, vec3 dy) {
    return waterDetailVisibility(${SEA_NORMAL_MINIFICATION} * length(vec2(dot(way, dx), dot(way, dy))) / period);
}

vec3 seaWave(highp vec3 p, vec3 way, float crest, float speed, float phase, vec3 dx, vec3 dy) {
    float keep = seaCrestVisibility(way, crest, dx, dy);
    return way * (cos((dot(way, p) / crest) * ${TAU} + u_time.x * speed + phase) * keep);
}

${HASH13_GLSL}
float seaCorner(highp vec3 cell) { return hash13(mod(cell, ${SEA_LATTICE_PERIOD}.0)); }
// Value noise (w, 0 to 1) and how it rises (xyz), on a lattice that repeats.
vec4 seaNoise(highp vec3 x) {
    highp vec3 i = floor(x);
    vec3 f = x - i;
    vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    float a = seaCorner(i), b = seaCorner(i + vec3(1.0, 0.0, 0.0)), c = seaCorner(i + vec3(0.0, 1.0, 0.0)), d = seaCorner(i + vec3(1.0, 1.0, 0.0));
    float e = seaCorner(i + vec3(0.0, 0.0, 1.0)), g = seaCorner(i + vec3(1.0, 0.0, 1.0)), h = seaCorner(i + vec3(0.0, 1.0, 1.0)), k = seaCorner(i + vec3(1.0));
    float k1 = b - a, k2 = c - a, k3 = e - a, k4 = a - b - c + d, k5 = a - c - e + h, k6 = a - b - e + g, k7 = -a + b + c - d + e - g - h + k;
    return vec4(du * vec3(k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z, k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x, k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y),
        a + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x + k7 * u.x * u.y * u.z);
}
// How high a train stands in this group, 1 on the mean.
float seaSwell(float at) { return 1.0 + 0.85 * sin(at); }
// One layer of ripples, while the pixel can tell its cells apart. The lace is where the noise crosses its middle: thin lines that join up.
void seaRipple(highp vec3 at, float cell, highp vec3 phase, float strength, vec3 dx, vec3 dy, inout vec3 slope, inout float lace) {
    float keep = waterDetailVisibility(${SEA_NORMAL_MINIFICATION} * max(length(dx), length(dy)) / (cell * 2.0));
    if (keep <= 0.01) return;
    vec4 n = seaNoise(at / cell + phase);
    slope += n.xyz * (strength * keep);
    lace += (0.5 - abs(n.w - 0.5) * 4.0) * strength * keep;
}

float seaReceiverDepth(vec3 position, vec3 up, vec3 view, float through) {
    if (u_planetCenter.w < 0.5) return through * max(dot(up, view), 0.08);
    vec3 fromCenter = position - u_planetCenter.xyz;
    float surfaceRadius = length(fromCenter);
    // Expand the bottom's squared radius along the ray, factoring out the sea radius first.
    // A receiver beyond the far side of the sphere is not a bed. Subtracting two large
    // radii directly would also round away shallow depths on a large planet.
    float radialDelta = (surfaceRadius - u_seaRadius) * (surfaceRadius + u_seaRadius)
        + through * (through - 2.0 * dot(fromCenter, view));
    if (radialDelta > 0.0) return -1.0;
    return -radialDelta / (u_seaRadius + length(fromCenter - view * through));
}

void main() {
${SCENE_LOG_DEPTH_GLSL}
#ifdef MESH_NORMALS
    highp vec3 P = v_worldXYZ;
    highp vec3 up = normalize(v_worldNormal);
#else
    highp vec3 P = vec3(v_worldPos.x, 0.0, v_worldPos.y);
    highp vec3 up = vec3(0.0, 1.0, 0.0);
#endif
    // A Planet binds the phase at the render origin. Standalone materials use their normal and radius as before.
    highp vec3 p = u_planetCenter.w > 0.5 ? P : up * u_seaRadius;
    float L = max(u_waveLength, 1e-3);
    // The trains bend each other a little, or the sea is a grid of straight crests.
    highp vec3 warp = (0.35 * L) * sin(p.zxy / (L * vec3(${SEA_WARP_LENGTHS.join(', ')}))
        + u_seaWarpFoamPhase.xyz + vec3(u_time.x * 0.11, 1.7, u_time.x * 0.07));
    highp vec3 q = p + warp;
    // Differentiate the two terms separately so adding them on a large sphere keeps the small warp gradients.
    highp vec3 dx = dFdx(p) + dFdx(warp), dy = dFdy(p) + dFdy(warp);
    // How the noise rises (xyz) and its value (w), each about 0.
    vec4 group = seaNoise(q / (L * ${number(SEA_GROUPS.size)}) + u_seaGroupPhase.xyz + vec3(${SEA_GROUPS.drift.join(', ')}) * u_time.x) - vec4(0.0, 0.0, 0.0, 0.5);
    vec3 slope = ${waves};
    vec3 ripple = vec3(0.0);
    // What the foam is torn by: lines over the water, 0 on the mean.
    float lace = 0.0, unused = 0.0;
    seaRipple(q, L * ${number(SEA_CHOP.size)}, u_seaChopPhase.xyz + vec3(${SEA_CHOP.drift.join(', ')}) * u_time.x, ${number(SEA_CHOP.strength)}, dx, dy, slope, unused);
    ${ripples}
    // Along the surface only: what of a slope points out of the sphere is height, not lean.
    slope -= up * dot(slope, up);
    ripple -= up * dot(ripple, up);
    // Ripples come in patches, as gusts lay them.
    float gusts = 0.65 + 0.35 * sin((warp.x + 1.7 * warp.y) / (0.35 * L) * 2.2);
    highp vec3 N = normalize(up - slope * (0.22 * u_waveSteepness) - ripple * (0.12 * u_ripples * gusts));
    highp vec3 V = viewDirection(P);
    // Under water: the sky shows through the critical-angle window and the rest mirrors the deep. From above, back
    // faces of the sphere are culled; other geometry keeps its faces.
    if (u_planetCenter.w > 0.5 && dot(V, up) < 0.0 && u_seaEyeInside < 0.5) discard;
    if (u_planetCenter.w > 0.5 && dot(V, up) < 0.0) {
        float facing = -dot(V, up);
        float window = smoothstep(0.62, 0.8, facing);
        vec3 under = u_seaColor.rgb * mix(0.2, 2.4, window);
        fragColor = vec4(under, 1.0);
#ifdef ES_GBUFFER
        fragSurface = packWaterSurface(-up, 0.2);
        fragAlbedo = vec4(0.0);
#endif
        return;
    }
    // The reflected direction changes across a pixel as both the view angle and the sea's normal turn.
    float reflectionKernel = viewSpecularKernel(reflect(-V, N));
    float facing = max(dot(N, V), 0.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);

    // How much water the eye looks through to the bottom: little of it is clear and pale, and where it runs out the sea breaks white.
    float shallow = 0.0;
    float foam = 0.0;
#ifdef MESH_NORMALS
    vec4 bottom = sceneDepthAt(sceneCopyUv(P));
    bool bed = bottom.a < 0.75 && bottom.g < 0.5;
    float through = bed ? sceneDistance(bottom) - distanceToEye(P) : -1.0;
    // At a multisampled silhouette, the resolved receiver can be in front of the visible water samples.
    // Only just in front it is the shore itself, where the water has no depth left: taken for open sea it drew a dark line round every beach.
    float band = max(u_shallowDepth * ${SEA_FOAM_DEPTH_FRACTION}, 1e-3);
    float depth = !bed ? -1.0 : through >= 0.0 ? seaReceiverDepth(P, up, V, through) : through > -0.5 * band ? 0.0 : -1.0;
    float offshore = min(max(depth, 0.0) / band, 1.0);
    // How much of the shore's band one pixel spans. Seen from high up over a gentle beach it is more than the white edge and the lines
    // that run in are deep, so they are drawn as what the pixel holds of them: unfiltered, they fell between pixels and flipped as the eye moved.
    // Taken here, outside the branches, where the neighbouring pixels have it too.
    float spread = min(fwidth(offshore), 1.0);
    float runSpread = fwidth(sqrt(offshore) * 2.6);
    if (bed) {
        if (depth >= 0.0) {
            shallow = exp(-depth / max(u_shallowDepth, 1e-3) * 2.2);
            // Resolve the variation where the pixel can see it and keep the mean foam farther away.
            vec3 foamDirection = vec3(${SEA_FOAM_DIRECTION.join(', ')});
            float foamScale = L * ${SEA_FOAM_LENGTH};
            float keep = seaCrestVisibility(foamDirection, foamScale * ${TAU}, dx, dy);
            float surge = keep * sin(dot(q, foamDirection) / foamScale + u_seaWarpFoamPhase.w + u_time.x * 1.3);
            // The water's own edge is white. Past it the foam is what each wave leaves as it runs in: a line with a sharp front toward the
            // shore and a trail behind, fainter the deeper the water, torn into lace by the ripples.
            float run = fract(sqrt(offshore) * 2.6 + u_time.x * 0.14 + 0.22 * surge);
            float line = smoothstep(0.0, 0.07, run) * (1.0 - smoothstep(0.07, 0.45, run));
            // Lines closer than a pixel apart are their mean over one (0.225 of a run).
            line = mix(0.225, line, 1.0 - smoothstep(0.15, 0.5, runSpread));
            // The edge widened by the pixel's span, and dimmed so the white it adds stays what the pixel holds.
            float edge = (1.0 - smoothstep(-0.5 * spread, 0.055 + 0.5 * spread, offshore - 0.015 * surge))
                * min(1.0, 0.11 / (0.055 + spread));
            float body = max(edge, 0.72 * line * (1.0 - offshore));
            float torn = smoothstep(0.3, 0.8, body + 0.34 * lace);
            foam = mix(0.35 * (1.0 - smoothstep(0.0, 0.6, offshore)), torn, keep) * u_foam;
        }
    }
#endif
    // The water over a shallow bottom: the planet's own colour for it, or with none given (alpha 0) one worked out from the sea's.
    vec3 pale = u_seaShallowColor.a > 0.5 ? u_seaShallowColor.rgb : mix(u_seaColor.rgb, vec3(0.18, 0.62, 0.58), 0.55) * 1.35;
    vec3 water = mix(u_seaColor.rgb, pale, shallow * 0.85);
    vec3 albedo = mix(water, vec3(0.92, 0.95, 0.96), foam);
    // A smooth, shining surface where it is water; foam is rough.
    float roughness = viewFilteredRoughness(mix(0.1, 0.7, foam), reflectionKernel);
    SurfaceExt ext = surfaceExtNone(N);
#ifdef MESH_NORMALS
    // Waves tilt the lighting normal only. The sea is still at its spherical horizon.
    ext.sphereHorizon = vec4(up, 0.0);
#endif
    vec3 lit = applyLightingSurface(albedo, N, P, V, 0.0, roughness, 0.5, 1.0, ext);
    // Seen from above, shallow water is clear; seen along it, the sea is the sky's mirror and nothing shows through.
    float alpha = mix(u_seaOpacity * (1.0 - 0.7 * shallow), 1.0, max(fresnel, foam));
    fragColor = vec4(lit, alpha);
#ifdef ES_GBUFFER
    fragSurface = packWaterSurface(N, roughness);
    fragAlbedo = vec4(0.0);
#endif
}
#pragma end
`;
}

export const PLANET_SEA_SHADER_TEMPLATE = /* @__PURE__ */ makeBuiltinShaderTemplate('planet-sea', 'Planet Sea',
    'The sea of a planet: a lit, translucent surface in a colour.', /* @__PURE__ */ planetSeaSource());
