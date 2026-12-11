// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    waveletGrid.ts
 * @brief   The swell meeting what stands in the water: a grid of wave amplitudes by place, heading and length about the eye, stepped on the
 *          GPU, after Jeschke et al., "Water Surface Wavelets" (SIGGRAPH 2018).
 *
 * @details The summed waves (waves.ts) cross rocks and run up cliffs as if they were not there. Here each summed wave is a band, and each
 *          band keeps an amplitude per cell for each of `WAVELET_DIRECTIONS` headings, the first its own (so the open sea is that wave
 *          alone, at its height, and nothing else). Each frame the amplitudes move along their heading at the band's group velocity (half
 *          its phase speed, deep water). Where a cell is land the amplitude is gone; where a heading is traced back into land it came off
 *          that shore, from the heading the shore's normal mirrors into it, times how steep the shore is (a cliff gives it back, a beach takes
 *          it). Amplitude spreads across a heading's crests (D = c_g / 2k, which widens a shadow edge as the square root of the distance
 *          times the wave length, as diffraction does) and a little between headings. The window's edges take the open sea.
 *
 *          What the water is drawn with is the difference this makes, W(A) - W(open sea), W summing each heading's wave at its amplitude
 *          with the very shape and bent coordinates of the summed waves: 0 wherever nothing stood in the way, and inside the grid the
 *          surface the amplitudes describe. It is baked into the wave field (waveField.ts) beside the summed heights, and its slope into the
 *          channels the Water shader adds to its own.
 *
 *          Waters.sample reads the zone's settled grid back (waveletSurface): once settled it is the sea the zone's shores make, the same on
 *          every machine whatever the camera, and a floating body rides the difference as the water is drawn with it.
 */
import type { EngineApi } from '../ecs/bridge/engineApi';
import { Material } from '../render/material';
import { Renderer } from '../render/renderer';
import { RenderTexture, type RenderTextureHandle } from '../render/renderTexture';
import { captureTargetPixels, canCaptureTargetPixels } from '../render/framePixels';
import { WAVE_SET, WAVE_SET_SIZE, waterGravity, waveBend, waveCount, waveFade, type WaveParams } from './waves';
import { WATER_ZONE_LAYER_GLSL, WATER_ZONE_SHORE_GLSL } from '../render/waterCaustics';

/** Cells along the grid's side. */
export const WAVELET_CELLS = 128;
/** Headings each band keeps, every 360 / this degrees from its own wave's. */
export const WAVELET_DIRECTIONS = 16;
const WAVELET_HEADING_STEP = ((2 * Math.PI) / WAVELET_DIRECTIONS).toFixed(9);
/** Tiles of the state to a row: a band is WAVELET_DIRECTIONS / 4 tiles of four headings, one to a channel. */
export const WAVELET_COLUMNS = 8;

/** Where the grid lies this frame. */
export interface WaveletPlan {
    /** World units a cell. */
    cell: number;
    cells: number;
    /** The window's corner, a whole number of cells. */
    x: number;
    z: number;
    /** Bands: the summed waves, longest first. */
    bands: number;
}

/** The grid about an eye at (x, z) for the waves of `length`, `count` summed: a cell half the shortest of them, the window about the eye. */
export function waveletPlan(length: number, count: number, x: number, z: number, cells = WAVELET_CELLS): WaveletPlan {
    const bands = Math.min(Math.max(Math.floor(count), 1), WAVE_SET_SIZE);
    const cell = (Math.max(length, 1e-3) * WAVE_SET[bands - 1]![1]) / 2;
    return { cell, cells, bands, x: Math.round(x / cell - cells / 2) * cell, z: Math.round(z / cell - cells / 2) * cell };
}

/** The state's size in texels: four headings to a texel, WAVELET_COLUMNS tiles to a row. */
export function waveletExtent(plan: WaveletPlan): [number, number] {
    const tiles = (plan.bands * WAVELET_DIRECTIONS) / 4;
    return [Math.min(tiles, WAVELET_COLUMNS) * plan.cells, Math.ceil(tiles / WAVELET_COLUMNS) * plan.cells];
}

/**
 * The open sea's amplitude of band `b` in heading `j`, per unit of the waves' height (u_waveHeight): its wave's share in its own heading,
 * nothing in any other. Amplitudes are kept per unit so the weather's height scales them as it does the summed waves, and a grid settled
 * under one sky holds under another.
 */
export function waveletAmbient(b: number, j: number): number {
    return j === 0 ? WAVE_SET[b]![2] : 0;
}

/** The GLSL that reads the state: band b, heading j (any integer, wrapped), at world point p; and the open sea's amplitude. */
export const WAVELET_READ_GLSL = `const vec4 WAVELET_SET[${WAVE_SET_SIZE}] = vec4[${WAVE_SET_SIZE}](${WAVE_SET.map(([a, b, c, d]) => `vec4(${a.toFixed(6)}, ${b.toFixed(6)}, ${c.toFixed(6)}, ${d.toFixed(6)})`).join(', ')});
// u_waveletAt: (window corner x, z, cell, cells); u_waveletTiles: (state texels wide, high, bands, tiles to a row). The state is filtered
// linearly: one read gives four headings, between cell centres.
float waveletAmbient(int b, int j) {
    return j == 0 ? WAVELET_SET[b].z : 0.0;
}
vec4 waveletAmbient4(int b, int q) {
    return q == 0 ? vec4(WAVELET_SET[b].z, 0.0, 0.0, 0.0) : vec4(0.0);
}
// Texel origin for band b's headings 4q to 4q + 3 in the state atlas.
vec2 waveletTileOrigin(vec4 tiles, int b, int q, float n) {
    int tile = b * ${WAVELET_DIRECTIONS / 4} + q;
    int columns = int(tiles.w);
    return vec2(float(tile % columns), float(tile / columns)) * n;
}
// What lies past the grid being read: the zone's settled sea (u_waveletFar, baked over the whole zone) where it lies, else the open sea.
vec4 waveletOpen4(int b, int q, vec2 p) {
#ifndef WAVELET_SETTLING
    if (u_waveletFarTiles.z > 0.5) {
        float n = u_waveletFarAt.w;
        vec2 f = (p - u_waveletFarAt.xy) / u_waveletFarAt.z;
        if (all(greaterThanEqual(f, vec2(0.5))) && all(lessThanEqual(f, vec2(n - 0.5)))) {
            vec2 uv = (waveletTileOrigin(u_waveletFarTiles, b, q, n) + f) / u_waveletFarTiles.xy;
            return textureLod(u_waveletFar, uv, 0.0);
        }
    }
#endif
    return waveletAmbient4(b, q);
}
// Band b's headings 4q to 4q + 3 at p, in the state u_waveletState laid on the window \`at\`; what lies past it beyond.
vec4 waveletReadTile4(vec4 at, int b, int q, vec2 p, vec2 origin, bool interior) {
    float n = at.w;
    vec2 f = (p - at.xy) / at.z;
    if (!interior) {
        // Between the edge and the first cell's middle is past the grid too: clamped to that cell, the first cell read itself, so a wave
        // that lost height on its way in (shoaling) never took up the open sea again, and the loss ran down the whole grid.
        if (any(lessThan(f, vec2(0.5))) || any(greaterThan(f, vec2(n - 0.5)))) return waveletOpen4(b, q, p);
    }
    vec2 uv = (origin + f) / u_waveletTiles.xy;
    return textureLod(u_waveletState, uv, 0.0);
}
vec4 waveletRead4(vec4 at, int b, int q, vec2 p) {
    return waveletReadTile4(at, b, q, p, waveletTileOrigin(u_waveletTiles, b, q, at.w), false);
}
float waveletBandAngle(int b) {
    return radians(u_waveDirection + WAVELET_SET[b].x);
}
// Band b's heading j, as the summed waves name a heading: (sin, cos) of the wind's direction plus the wave's own turn plus j steps.
vec2 waveletHeading(int b, int j) {
    float a = waveletBandAngle(b) + float(j) * ${WAVELET_HEADING_STEP};
    return vec2(sin(a), cos(a));
}`;

/**
 * What the grid reads of the zone (the step shader, and the foam the swell leaves, foamGrid.ts): how far from the shore, how steep, how
 * deep, how high the waves stand, and a band's wave number and group velocity there. Needs WATER_ZONE_LAYER_GLSL and the zone's uniforms.
 */
export const WAVELET_SHORE_GLSL = `${WATER_ZONE_SHORE_GLSL}
// How far p is from the shore (the zone's shore distance, as the Water shader decodes it): 0 or less is land, whatever made it (ground,
// an island, a volume that keeps the water out), and it climbs toward the water. Past the zone the open sea, or land where there is none.
float waveletDepth(vec2 p) {
    if (u_zoneOn < 0.5) return 1e6;
    vec2 uv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return u_oceanOn > 0.5 ? 1e6 : -1.0;
    float encoded = waterZoneLayer(uv, 0.0).r;
    // Within half a cell of the shore is land to the grid: what stands in the water takes at least a cell, however thin, or the cells
    // would step over it.
    return waterZoneShore(uv, encoded, u_zoneSize, u_zoneRange.x) - 0.5 * u_waveletAt.z;
}
// How much a shore at p gives back: 1 a cliff, 0 a beach (the zone's steepness).
float waveletShore(vec2 p) {
    vec2 uv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    return textureLod(u_zoneExposure, waterZoneTexelUv(uv, vec2(textureSize(u_zoneExposure, 0))), 0.0).a;
}
// How deep the water is at p (the zone's depth, as the Water shader decodes it); past the zone, and where the zone holds no ground, deep.
float waveletWaterDepth(vec2 p) {
    if (u_zoneOn < 0.5) return 1e6;
    vec2 uv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return 1e6;
    float t = textureLod(u_zoneHeights, waterZoneTexelUv(uv, vec2(textureSize(u_zoneHeights, 0))), 0.0).b;
    // The top of the encoding is no ground under the water, or deeper than its range (zoneField.ts measure), which is deep water for
    // every wave the set draws: the open sea's, not a sea as deep as the range.
    if (t > 254.5 / 255.0) return 1e6;
    return t * t * u_zoneRange.w;
}
// How high the waves stand at p for one unit of amplitude: the weather's height times the body's there (waterZoneAt's z, times
// u_waveHeight); the open sea past the zone, the weather's alone.
float waveletWaveHeightAt(vec2 p) {
    vec2 uv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    if (u_zoneOn < 0.5 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return u_waveHeight;
    float e = textureLod(u_zoneExposure, waterZoneTexelUv(uv, vec2(textureSize(u_zoneExposure, 0))), 0.0).r;
    return textureLod(u_zoneHeights, waterZoneTexelUv(uv, vec2(textureSize(u_zoneHeights, 0))), 0.0).a * u_zoneRange.y * mix(1.0, u_waveHeight, e);
}
// A band's wave number where the water is d deep, its frequency held: omega^2 = g k tanh(k d) with omega^2 = g k0 in deep water, so
// k tanh(k d) = k0 (Newton's method from the shallow-water guess). Deep water, k0 itself.
float waveletLocalK(float k0, float d) {
    if (k0 * d > 4.0) return k0;
    float k = k0 / sqrt(max(tanh(k0 * max(d, 1e-3)), 1e-4));
    for (int i = 0; i < 4; ++i) {
        float t = tanh(k * d);
        k -= (k * t - k0) / max(t + k * d * (1.0 - t * t), 1e-6);
    }
    return max(k, k0);
}
// The group velocity's share of the phase velocity: a half in deep water, all of it in shallow.
float waveletGroupShare(float k, float d) {
    float x = min(2.0 * k * d, 40.0);
    return 0.5 * (1.0 + x / max(sinh(x), 1e-6));
}`;

/**
 * The step: one texel of the state, four headings of one band. u_bakeA = (dt, or 0 with cells a step per band in y, 0, 0); u_bakeB the
 * window the state read was stepped on (corner x, z, cell, cells).
 */
export const WAVELET_STEP_SHADER = `#pragma shader "Water Wavelets"
#pragma version 300 es
#pragma domain PostProcess
#pragma switch WAVELET_SETTLING
#pragma param u_waveletState texture default(black) texel(data)
#pragma param u_waveletAt vec4 default(0,0,1,128)
#pragma param u_waveletTiles vec4 default(1024,512,8,8)
#pragma param u_waveletFar texture default(black) texel(data)
#pragma param u_waveletFarAt vec4 default(0,0,1,128)
#pragma param u_waveletFarTiles vec4 default(1,1,0,8)
#pragma param u_waveLength float default(1600)
#pragma param u_waveHeight float default(1)
#pragma param u_waveDirection float default(0)
#pragma param u_waveSpeed float default(1)
#pragma param u_waveGravity float default(981)
#pragma param u_zoneSurfaceData texture default(white) texel(data)
#pragma param u_zoneHeights texture default(white) texel(data)
#pragma param u_zoneExposure texture default(white) texel(data)
#pragma param u_zoneOrigin vec2 default(0,0)
#pragma param u_zoneSize vec2 default(1,1)
#pragma param u_zoneRange vec4 default(16,1,1,16)
#pragma param u_zoneOn float default(0)
#pragma param u_oceanOn float default(0)
#pragma param u_bakeA vec4 default(0,0,0,0)
#pragma param u_bakeB vec4 default(0,0,0,0)
#pragma fragment
precision highp float;
out vec4 fragColor;
${WAVELET_READ_GLSL}
${WATER_ZONE_LAYER_GLSL}
${WAVELET_SHORE_GLSL}
// The reflected wave from the two headings either side of the one mirrored into this: their energy (the square) shared, not their amplitude,
// which lost what (1 - f)^2 + f^2 falls short of 1, near half a swell's reflection where the mirrored heading falls between two.
// A packed texel already holds the next heading unless this one is in its last lane.
float waveletReflected(int b, int j, float fraction, vec2 p) {
    j = (j % ${WAVELET_DIRECTIONS} + ${WAVELET_DIRECTIONS}) % ${WAVELET_DIRECTIONS};
    int lane = j % 4;
    vec4 a = waveletRead4(u_bakeB, b, j / 4, p);
    float next = lane < 3 ? a[lane + 1] : waveletRead4(u_bakeB, b, ((j + 1) % ${WAVELET_DIRECTIONS}) / 4, p)[0];
    return sqrt(max(mix(a[lane] * a[lane], next * next, fraction), 0.0));
}
// How fast heading j of band b turns where it is (radians a second): a crest turns toward the shallows, the end of it in shallower water
// running slower (rays: d theta / dt = -(1/k) d omega / d depth, along the crest). k0 and omega its deep-water wave number and frequency.
float waveletTurn(int b, int j, vec2 p, float k0, float omega, float d) {
    vec2 h = waveletHeading(b, j);
    vec2 side = vec2(h.y, -h.x);
    float cell = u_waveletAt.z;
    // Depths past this band's deep water (k0 d = 4) all run it at one speed: held there, so neither the open sea nor the jump to the deep
    // sea past the zone's edge turns it (a gradient of a million units there turned every heading a step, and sent swell back out to sea).
    float deep = 4.0 / k0;
    float slope = (min(waveletWaterDepth(p + side * cell), deep) - min(waveletWaterDepth(p - side * cell), deep)) / (2.0 * cell);
    float k = waveletLocalK(k0, d);
    float sech = 1.0 / cosh(min(k * d, 40.0));
    float omegaByDepth = omega * omega / k0 * k * k * sech * sech / (2.0 * omega);
    return -omegaByDepth / k * slope;
}
// Whether this cell lies near enough a shore that a reflected wave may start from it (main sets it): only there is the shore looked for upstream.
bool g_nearShore = false;
// Band b's amplitude in heading j arriving at p this step.
float waveletArrive(int b, int q, int lane, vec2 p, vec2 tileOrigin, vec2 d, float base, float speed, float dt, float spread, bool interior) {
    int j = q * 4 + lane;
    float k = 6.2831853 / (u_waveLength * WAVELET_SET[b].y);
    // Where the water is shallow the waves slow or, at middling depths, run a little faster (the group velocity at the local wave number,
    // a share of the deep water's), and what comes in from elsewhere stands as tall as the energy it carries across a crest says
    // (shoaling: A^2 c_g kept along the ray). speed * dt is how far a deep-water crest goes this step.
    float depth = waveletWaterDepth(p);
    float kHere = waveletLocalK(k, depth);
    float share = 2.0 * k / kHere * waveletGroupShare(kHere, depth);
    float travel = speed * dt;
    vec2 from = p - d * travel * share;
    float cell = u_waveletAt.z;
    float landAt = waveletDepth(from);
    // A shore within two cells upstream makes this a cell the reflected wave starts from, not only one whose step lands ashore: a long wave
    // steps a fraction of a cell, so no cell's step reached land, and what it read upstream was the land's nothing (a cliff gave a long swell
    // back none of it).
    if (landAt > 0.0 && g_nearShore) {
        vec2 probe = p - d * max(travel * share, 2.0 * u_waveletAt.z);
        float probeAt = waveletDepth(probe);
        if (probeAt <= 0.0) { from = probe; landAt = probeAt; }
    }
    if (landAt <= 0.0) {
        // Off the shore: the heading its normal mirrors into this one, read here, as much as the shore gives back.
        vec2 g = vec2(waveletDepth(from + vec2(cell, 0.0)) - waveletDepth(from - vec2(cell, 0.0)),
                      waveletDepth(from + vec2(0.0, cell)) - waveletDepth(from - vec2(0.0, cell)));
        if (dot(g, g) < 1e-12) return 0.0;
        vec2 n = normalize(g);
        // How steep the shore is where the water meets it, back along its normal from where the trace landed: a step may land a cell or two
        // inland, on a cliff's flat top, whose own steepness is a beach's (none), and the cliff gave nothing back.
        vec2 shoreline = from - n * (landAt + 0.5 * cell);
        // And how steeply the bed drops from it: the water a cell out over that cell (a sheer cliff some times one, a beach a few hundredths).
        // The zone's steepness, smoothed over a few of its texels, made a cliff one texel wide a beach six tenths of the way. Only where the
        // zone holds ground: water with none under it (an exclusion volume in the open sea) is as steep as the zone says.
        float seaward = waveletWaterDepth(shoreline + n * cell);
        float drop = seaward < 1e5 ? smoothstep(0.25, 0.8, seaward / cell) : 0.0;
        float reflection = max(max(waveletShore(from), waveletShore(shoreline)), drop);
        if (reflection == 0.0) return 0.0;
        vec2 incoming = d - 2.0 * dot(d, n) * n;
        float turn = atan(incoming.x, incoming.y) - base;
        float step = turn / ${WAVELET_HEADING_STEP};
        float j0 = floor(step);
        float w = step - j0;
        float a = waveletReflected(b, int(j0), w, p);
        return a * reflection;
    }
    // Spread across the crests (diffraction: D = c_g / 2k) and a little between headings.
    vec2 across = vec2(d.y, -d.x) * cell;
    vec4 amplitudes = waveletReadTile4(u_bakeB, b, q, from, tileOrigin, interior);
    float here = amplitudes[lane];
    // Land beside a crest takes nothing from it: a neighbour ashore counts as this cell (no flux), or an oblique crest meeting a beach
    // would leak its height into the land it runs along. Shallow water spreads it by its own D = c_g / 2k.
    float left = waveletDepth(from + across) > 0.0 ? waveletReadTile4(u_bakeB, b, q, from + across, tileOrigin, interior)[lane] : here;
    float right = waveletDepth(from - across) > 0.0 ? waveletReadTile4(u_bakeB, b, q, from - across, tileOrigin, interior)[lane] : here;
    float sides = left + right - 2.0 * here;
    // Only across the crests: an open swell of one heading does not spread into others, and spreading what a shore took (a deficit) into
    // the headings beside it made amplitudes below nothing that ran on into the open water and cancelled it. None is ever below nothing.
    float a = max(here + min(spread * share * k / kHere, 0.25) * sides, 0.0);
    float depthFrom = waveletWaterDepth(from);
    if (depthFrom < 1e5 || depth < 1e5) {
        float kFrom = waveletLocalK(k, depthFrom);
        a *= sqrt(max(2.0 * k / kFrom * waveletGroupShare(kFrom, depthFrom), 1e-6) / max(share, 1e-6));
        // Refraction: the share of each heading that turns into the next this step, upwind (at most half of it a step). How far a heading
        // turns is set by the distance it runs (the rate over the deep group speed, omega / 2k, times the distance), whatever the speed.
        float omega = sqrt(u_waveGravity * k);
        float seconds = travel * share / max(omega / (2.0 * k) * share, 1e-6);
        float out_ = clamp(waveletTurn(b, j, p, k, omega, depth) * seconds / ${WAVELET_HEADING_STEP}, -0.5, 0.5);
        float fromBelow = clamp(waveletTurn(b, j - 1, p, k, omega, depth) * seconds / ${WAVELET_HEADING_STEP}, -0.5, 0.5);
        float fromAbove = clamp(waveletTurn(b, j + 1, p, k, omega, depth) * seconds / ${WAVELET_HEADING_STEP}, -0.5, 0.5);
        int jb = (j + ${WAVELET_DIRECTIONS - 1}) % ${WAVELET_DIRECTIONS}, ja = (j + 1) % ${WAVELET_DIRECTIONS};
        float below = lane > 0 ? amplitudes[lane - 1] : waveletRead4(u_bakeB, b, jb / 4, from)[jb % 4];
        float above = lane < 3 ? amplitudes[lane + 1] : waveletRead4(u_bakeB, b, ja / 4, from)[ja % 4];
        // Energy (the square) moves between headings, not amplitude: splitting an amplitude between two headings lost what (1 - f)^2 + f^2
        // falls short of 1, a tenth of an oblique swell's height by 2 m deep.
        a = sqrt(a * a * (1.0 - abs(out_)) + max(fromBelow, 0.0) * below * below + max(-fromAbove, 0.0) * above * above);
        // Breaking: the crests of all the bands stand at most 0.78 of the depth, each band its share of that.
        a = min(a, WAVELET_SET[b].z * 0.39 * depth / max(waveletWaveHeightAt(p), 1e-3));
    }
    return a;
}

// Headings are stored as (sin, cos). Rotate the first heading by a fixed lane offset.
vec2 waveletRotateHeading(vec2 first, vec2 offset) {
    return vec2(first.x * offset.y + first.y * offset.x, first.y * offset.y - first.x * offset.x);
}

void main() {
    int n = int(u_waveletAt.w);
    ivec2 texel = ivec2(gl_FragCoord.xy);
    int columns = int(u_waveletTiles.w);
    ivec2 tileAt = texel / n;
    int tile = tileAt.y * columns + tileAt.x;
    int b = tile / ${WAVELET_DIRECTIONS / 4};
    if (b >= int(u_waveletTiles.z)) { fragColor = vec4(0.0); return; }
    ivec2 cellAt = texel - tileAt * n;
    vec2 p = u_waveletAt.xy + (vec2(cellAt) + 0.5) * u_waveletAt.z;
    float shoreHere = waveletDepth(p);
    if (shoreHere <= 0.0) { fragColor = vec4(0.0); return; }
    int q = tile % ${WAVELET_DIRECTIONS / 4};
    vec2 tileOrigin = vec2(tileAt) * u_bakeB.w;
#ifndef WAVELET_SETTLING
    // With no travel or diffraction, all four headings stay at the same wet point.
    // The old window can still move relative to the eye, so keep its edge and far-grid lookup.
    if (u_bakeA.y <= 0.0 && (u_bakeA.x == 0.0 || u_waveSpeed == 0.0 || u_waveGravity == 0.0)) {
        fragColor = max(waveletReadTile4(u_bakeB, b, q, p, tileOrigin, false), vec4(0.0));
        return;
    }
#endif
    float k = 6.2831853 / (u_waveLength * WAVELET_SET[b].y);
    float cell = u_waveletAt.z;
#ifdef WAVELET_SETTLING
    // The steady grid steps by distance, even when playback speed is zero.
    float speed = 1.0;
    float dt = min(u_bakeA.y, 0.5 * k * cell) * cell;
#else
    float speed;
    float dt;
    if (u_bakeA.y > 0.0) {
        // The steady grid steps by distance. Cancel the wave speed before dividing,
        // so stationary waves still get a settled shoreline and its diffraction.
        speed = 1.0;
        dt = min(u_bakeA.y, 0.5 * k * cell) * cell;
    } else {
        speed = 0.5 * sqrt(u_waveGravity * k) * u_waveSpeed * WAVELET_SET[b].w / k;
        dt = u_bakeA.x;
    }
#endif
    float spread = min((speed / (2.0 * k)) * dt / (cell * cell), 0.25);
    // Each component of a unit heading is at most one. Bound both offsets with
    // a little headroom for rotation rounding and keep the same order of world-space additions as the samples.
    // Over middling depths the group velocity runs up to a fifth past the deep water's (waveletArrive): a quarter's headroom.
    vec2 travel = vec2(abs(speed * dt) * 1.25);
    vec2 side = vec2(cell * 1.01);
    vec2 lo = (p - travel - side - u_bakeB.xy) / u_bakeB.z;
    vec2 hi = (p + travel + side - u_bakeB.xy) / u_bakeB.z;
    bool interior = all(greaterThanEqual(lo, vec2(0.5))) && all(lessThanEqual(hi, vec2(u_bakeB.w - 0.5)));
    // How far waveletArrive looks upstream for a shore: the farthest step or two cells.
    g_nearShore = shoreHere <= max(travel.x, 2.0 * cell) + 1e-3 * cell;
    float base = waveletBandAngle(b);
    vec2 first = waveletHeading(b, q * 4);
    fragColor = vec4(${[0, 1, 2, 3].map(lane => {
        const angle = lane * (2 * Math.PI / WAVELET_DIRECTIONS);
        const direction = lane === 0 ? 'first' : `waveletRotateHeading(first, vec2(${Math.sin(angle).toFixed(9)}, ${Math.cos(angle).toFixed(9)}))`;
        return `waveletArrive(b, q, ${lane}, p, tileOrigin, ${direction}, base, speed, dt, spread, interior)`;
    }).join(',\n                     ')});
}
#pragma end
`;

/** A grid's state and where it lies: what another grid or the wave field reads past its own window. */
export interface WaveletInputState {
    texture: number;
    plan: WaveletPlan;
}

/** Points `material`'s u_waveletFar at `settled` (the zone's settled grid), or at nothing (the open sea). */
export function setSettled(material: number, settled: WaveletInputState | null): void {
    if (settled) {
        const [w, h] = waveletExtent(settled.plan);
        Material.setUniform(material, 'u_waveletFar', Material.tex(settled.texture));
        Material.setUniform(material, 'u_waveletFarAt', { x: settled.plan.x, y: settled.plan.z, z: settled.plan.cell, w: settled.plan.cells });
        Material.setUniform(material, 'u_waveletFarTiles', { x: w, y: h, z: settled.plan.bands, w: WAVELET_COLUMNS });
    } else {
        Material.setUniform(material, 'u_waveletFarTiles', { x: 1, y: 1, z: 0, w: WAVELET_COLUMNS });
    }
}

/** The most cells along a settled zone grid's side: 256 keeps its state at 2048 by 1024, inside what every WebGL2 device takes. */
export const WAVELET_ZONE_CELLS = 256;

/**
 * The grid a zone settles over: its whole rectangle from (x, z), `size` on its longer side, cells of half the shortest wave summed or as
 * many as WAVELET_ZONE_CELLS allow, whichever is coarser.
 */
/**
 * The steps a zone's grid takes to settle: twice across it for the band that moves the fewest cells a step (two, or k cell / 2 for a long
 * wave, as the step shader takes them).
 */
export function waveletSettleSteps(plan: WaveletPlan, length: number): number {
    let least = 2;
    for (let b = 0; b < plan.bands; b++) least = Math.min(least, (0.5 * 2 * Math.PI * plan.cell) / (Math.max(length, 1e-3) * WAVE_SET[b]![1]));
    return Math.ceil((2 * plan.cells) / Math.max(least, 0.05));
}

export function waveletZonePlan(length: number, count: number, x: number, z: number, size: number): WaveletPlan {
    const bands = Math.min(Math.max(Math.floor(count), 1), WAVE_SET_SIZE);
    const fine = (Math.max(length, 1e-3) * WAVE_SET[bands - 1]![1]) / 2;
    const cell = Math.max(fine, size / WAVELET_ZONE_CELLS);
    return { cell, cells: Math.min(WAVELET_ZONE_CELLS, Math.max(16, Math.ceil(size / cell))), bands, x, z };
}

/** The names the step reads from the zone's Water instance, copied to its own material each frame (the Water material has no texture unit to spare). */
const COPIED = ['u_waveLength', 'u_waveHeight', 'u_waveDirection', 'u_waveSpeed', 'u_waveGravity', 'u_zoneSurfaceData', 'u_zoneHeights', 'u_zoneExposure', 'u_zoneOrigin',
    'u_zoneSize', 'u_zoneRange', 'u_zoneOn', 'u_oceanOn'] as const;

/**
 * A read-back amplitude's byte for its band's open-sea amplitude: exactly that, so the open sea reads back as itself and adds nothing; up to
 * 255 / 64, near four times it (a cliff doubles it, the shallows lift it more).
 */
export const WAVELET_READ_OPEN = 64;

/** Packs a grid's state into bytes for reading back: each amplitude WAVELET_READ_OPEN to its band's open sea. */
const WAVELET_PACK_SHADER = `#pragma shader "Water Wavelet Pack"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_waveletState texture default(black) texel(data)
#pragma param u_waveletAt vec4 default(0,0,1,128)
#pragma param u_waveletTiles vec4 default(1024,512,8,8)
#pragma fragment
precision highp float;
out vec4 fragColor;
const float WAVELET_SHARE[${WAVE_SET_SIZE}] = float[${WAVE_SET_SIZE}](${WAVE_SET.map(([, , h]) => h.toFixed(6)).join(', ')});
void main() {
    ivec2 texel = ivec2(gl_FragCoord.xy);
    int n = int(u_waveletAt.w);
    ivec2 tileAt = texel / n;
    int b = min((tileAt.y * int(u_waveletTiles.w) + tileAt.x) / ${WAVELET_DIRECTIONS / 4}, ${WAVE_SET_SIZE - 1});
    fragColor = clamp(texelFetch(u_waveletState, texel, 0) / WAVELET_SHARE[b] * ${(WAVELET_READ_OPEN / 255).toFixed(9)}, 0.0, 1.0);
}
#pragma end
`;

/** A grid's state packed into bytes on the GPU, to be read back on a later frame. */
export interface WaveletPacked {
    target: RenderTextureHandle;
    width: number;
    height: number;
    plan: WaveletPlan;
    ticket: number;
}

/** A settled grid read back: its state in bytes (rows from the window's -z edge, four headings a texel), and where it lies. */
export interface WaveletReadback {
    bytes: Uint8Array;
    width: number;
    height: number;
    plan: WaveletPlan;
}

/**
 * What the grid makes of the waves at (x, z), `time` seconds in, as the wave field bakes it for the mesh (waterShader.ts): the height and
 * slope each band's headings add at their read-back amplitudes, less the open sea's, faded as the summed waves are for a mesh of `cell`
 * (waveHeight). Nothing outside the grid, fading out over its last tenth. Amplitudes are per unit of `p.height`, as the waves' are.
 */
export function waveletSurface(r: WaveletReadback, p: WaveParams, x: number, z: number, time: number, cell = 0): [number, number, number] {
    const { plan, bytes, width } = r;
    const n = plan.cells;
    const fx = (x - plan.x) / plan.cell, fz = (z - plan.z) / plan.cell;
    const inside = Math.min(fx, fz, n - fx, n - fz) / n;
    if (!(inside > 0) || fx < 0.5 || fz < 0.5 || fx > n - 0.5 || fz > n - 0.5) return [0, 0, 0];
    const t = Math.min(inside / 0.1, 1);
    const edge = t * t * (3 - 2 * t);
    const ux = fx - 0.5, uz = fz - 0.5;
    const i0 = Math.min(Math.floor(ux), n - 2), k0 = Math.min(Math.floor(uz), n - 2);
    const tx = ux - i0, tz = uz - k0;
    const base = (p.direction * Math.PI) / 180;
    const gravity = waterGravity();
    const [bx, bz, xAlongZ, zAlongX] = waveBend(x, z, p.length);
    const bands = Math.min(plan.bands, waveCount(p));
    let height = 0, sx = 0, sz = 0;
    for (let b = 0; b < bands; b++) {
        const [turn, lengthShare, share, speedShare] = WAVE_SET[b]!;
        const length = p.length * lengthShare;
        const fade = waveFade(length, cell);
        if (fade <= 0) continue;
        const k = (2 * Math.PI) / length;
        const omega = Math.sqrt(gravity * k) * p.speed * speedShare;
        const scale = share / WAVELET_READ_OPEN;
        for (let j = 0; j < WAVELET_DIRECTIONS; j++) {
            const tile = b * (WAVELET_DIRECTIONS / 4) + (j >> 2);
            const ox = (tile % WAVELET_COLUMNS) * n, oz = Math.floor(tile / WAVELET_COLUMNS) * n;
            const at = (i: number, k: number): number => bytes[((oz + k) * width + ox + i) * 4 + (j & 3)]!;
            const a = ((at(i0, k0) * (1 - tx) + at(i0 + 1, k0) * tx) * (1 - tz) + (at(i0, k0 + 1) * (1 - tx) + at(i0 + 1, k0 + 1) * tx) * tz) * scale;
            const more = a - (j === 0 ? share : 0);
            if (more === 0) continue;
            const angle = base + (turn * Math.PI) / 180 + (j * 2 * Math.PI) / WAVELET_DIRECTIONS;
            const dx = Math.sin(angle), dz = Math.cos(angle);
            const theta = k * (dx * bx + dz * bz) - omega * time;
            const e = Math.exp(Math.sin(theta) - 1);
            height += p.height * more * e * fade;
            const rise = p.height * more * e * Math.cos(theta) * k * fade;
            sx += dx * rise;
            sz += dz * rise;
        }
    }
    return [height * edge, (sx + sz * zAlongX) * edge, (sz + sx * xAlongZ) * edge];
}

/** The amplitude grid: two states it steps between, and the material it steps through. */
export class WaveletGrid {
    private shader = 0;
    private packShader = 0;
    private packMaterial = 0;
    private materials: [number, number] = [0, 0];
    private states: [RenderTextureHandle | null, RenderTextureHandle | null] = [null, null];
    private current = 0;
    private size: [number, number] = [0, 0];
    private before: WaveletPlan | null = null;
    private failed = false;

    constructor(private readonly mode: 'live' | 'settling' = 'live') {}

    /** The state the last step ended on, 0 before any. */
    get texture(): number {
        return this.states[this.current]?.texture ?? 0;
    }

    /** The plan the state was last stepped on. */
    get plan(): WaveletPlan | null {
        return this.before;
    }

    /**
     * Queues this frame's step: `dt` seconds of the waves of `water` (the zone's Water instance, whose wave and zone values are copied)
     * over the window `plan`, what lies past it read from `settled` (the zone's settled grid) where given. A grid in settling mode
     * only accepts distance steps. A failed GPU step disables the grid until restart.
     */
    step(water: number, plan: WaveletPlan, dt: number, settled: WaveletInputState | null = null): boolean {
        if (this.mode === 'settling') return false;
        // Not dt's worth of travel: a step of a frame moved a wave a hundredth of a cell, which the half-float state and the filtering's
        // weights round away (open water beside a shoaling beach fell a fifth short). The grid holds an envelope, which is only ever wanted
        // settled (what stands in the water does not move), so each frame takes one settling step, two cells a band, from wherever it is.
        void dt;
        return this.advance(water, plan, [0, 2, 0, 0], settled, 1);
    }

    /**
     * Queues `count` steps toward the sea the zone settles to, each band stepping two cells at a time: the window `plan` stays put, so
     * after enough of them (twice across it, for what a shore sends back to cross it again) it holds the swell as the shores have made it.
     */
    settle(water: number, plan: WaveletPlan, count: number): boolean {
        return this.advance(water, plan, [0, 2, 0, 0], null, count);
    }

    /**
     * Queues the state the queued steps end on packed into bytes, for {@link readPacked} on a later frame (a target is drawn when the
     * frame's passes run, after this returns): what Waters.sample adds to the waves. Null where the device cannot read a target back.
     */
    pack(api: EngineApi | null): WaveletPacked | null {
        const plan = this.before, state = this.states[this.current];
        if (!plan || !state?.texture || !canCaptureTargetPixels(api)) return null;
        const [width, height] = this.size;
        if (!this.packShader) this.packShader = Material.compileShader(WAVELET_PACK_SHADER);
        if (!this.packShader) return null;
        if (!this.packMaterial) this.packMaterial = Material.create({ shader: this.packShader });
        Material.setUniform(this.packMaterial, 'u_waveletState', Material.tex(state.texture));
        Material.setUniform(this.packMaterial, 'u_waveletAt', { x: plan.x, y: plan.z, z: plan.cell, w: plan.cells });
        Material.setUniform(this.packMaterial, 'u_waveletTiles', { x: width, y: height, z: plan.bands, w: WAVELET_COLUMNS });
        const target = RenderTexture.create({ width, height, depth: false, filter: 'nearest', floatColor: false });
        if (!target?.target) return null;
        const ticket = Renderer.bakeMaterial(this.packMaterial, this.packShader, target.target, 0, 0, width, height, [0, 0, 0, 0], [0, 0, 0, 0]);
        if (!ticket) { RenderTexture.release(target); return null; }
        return { target, width, height, plan, ticket };
    }

    /** Reads a pack queued on an earlier frame back to the CPU, and lets its target go. */
    static async readPacked(api: EngineApi, packed: WaveletPacked): Promise<WaveletReadback | null> {
        try {
            const pixels = await captureTargetPixels(api, packed.target.target, packed.width, packed.height);
            return pixels ? { bytes: pixels.rgba, width: packed.width, height: packed.height, plan: packed.plan } : null;
        } finally {
            RenderTexture.release(packed.target);
        }
    }

    /**
     * Asks for the programs the grid draws with (its step, and the pack a settling grid is read back through), so whoever steps it can
     * wait for them: where shaders compile in the background a pass queued before its program is ready draws nothing, and a step that
     * drew nothing still counts as taken. False if the grid cannot be made.
     */
    prepare(): boolean {
        if (this.failed) return false;
        if (!this.shader) this.shader = Material.compileShader(WAVELET_STEP_SHADER, this.mode === 'settling' ? ['WAVELET_SETTLING'] : []);
        if (!this.shader) { this.failed = true; return false; }
        if (this.mode === 'settling' && !this.packShader) this.packShader = Material.compileShader(WAVELET_PACK_SHADER);
        return true;
    }

    /** Starts again from the boundary state. A valid grid can overwrite its existing targets. */
    restart(): void {
        if (this.failed) this.release();
        else this.before = null;
    }

    private advance(water: number, plan: WaveletPlan, a: [number, number, number, number], settled: WaveletInputState | null, count: number): boolean {
        if (!(count > 0)) return true;
        if (this.failed || !water) return false;
        const [w, h] = waveletExtent(plan);
        if (!this.shader) this.shader = Material.compileShader(WAVELET_STEP_SHADER, this.mode === 'settling' ? ['WAVELET_SETTLING'] : []);
        if (!this.shader) { this.failed = true; return false; }
        if (w !== this.size[0] || h !== this.size[1] || !this.states[0]) {
            this.releaseTargets();
            this.states = [0, 1].map(() => RenderTexture.create({ width: w, height: h, depth: false, filter: 'linear', floatColor: true })) as [RenderTextureHandle | null, RenderTextureHandle | null];
            if (!this.states[0]?.texture || !this.states[1]?.texture) { this.failed = true; this.releaseTargets(); return false; }
            this.size = [w, h];
            this.before = null;
            for (let i = 0; i < 2; i++) {
                if (!this.materials[i]) this.materials[i] = Material.create({ shader: this.shader });
                Material.setUniform(this.materials[i]!, 'u_waveletState', Material.tex(this.states[i]!.texture));
            }
        }
        // Within a batch both ping-pong materials use the same water inputs and destination window.
        const materials = count > 1 ? this.materials : [this.materials[this.current]!];
        for (const name of COPIED) {
            const value = Material.getUniform(water, name);
            if (value !== undefined) for (const material of materials) Material.setUniform(material, name, value);
        }
        const at = { x: plan.x, y: plan.z, z: plan.cell, w: plan.cells };
        const tiles = { x: w, y: h, z: plan.bands, w: WAVELET_COLUMNS };
        for (const material of materials) {
            Material.setUniform(material, 'u_waveletAt', at);
            Material.setUniform(material, 'u_waveletTiles', tiles);
            setSettled(material, settled);
        }
        // Each deferred pass snapshots its source window. A new grid starts from the boundary, with its first source window far away.
        const window: [number, number, number, number] = [plan.x, plan.z, plan.cell, plan.cells];
        let source: typeof window = this.before
            ? [this.before.x, this.before.z, this.before.cell, this.before.cells]
            : [plan.x + 1e9, plan.z + 1e9, plan.cell, plan.cells];
        for (let i = 0; i < count; i++) {
            const to = 1 - this.current;
            const ticket = Renderer.bakeMaterial(this.materials[this.current]!, this.shader, this.states[to]!.target, 0, 0, w, h, a, source);
            if (!ticket) { this.failed = true; return false; }
            this.current = to;
            this.before = plan;
            source = window;
        }
        return true;
    }

    private releaseTargets(): void {
        for (const s of this.states) if (s) RenderTexture.release(s);
        this.states = [null, null];
        this.size = [0, 0];
    }

    release(): void {
        this.releaseTargets();
        for (const m of this.materials) if (m) Material.release(m);
        this.materials = [0, 0];
        if (this.shader) Material.releaseShader(this.shader);
        if (this.packMaterial) Material.release(this.packMaterial);
        if (this.packShader) Material.releaseShader(this.packShader);
        this.shader = this.packShader = this.packMaterial = 0;
        this.before = null;
        this.failed = false;
    }
}
