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
 *          Not yet: shallow water's slowing and turning of the waves (shoaling, refraction), and Waters.sample of the difference.
 */
import { Material } from '../render/material';
import { Renderer } from '../render/renderer';
import { RenderTexture, type RenderTextureHandle } from '../render/renderTexture';
import { WAVE_SET, WAVE_SET_SIZE } from './waves';
import { WATER_ZONE_LAYER_GLSL } from '../render/waterCaustics';

/** Cells along the grid's side. */
export const WAVELET_CELLS = 128;
/** Headings each band keeps, every 360 / this degrees from its own wave's. */
export const WAVELET_DIRECTIONS = 16;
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

/** The open sea's amplitude of band `b` in heading `j`: its wave's height in its own heading, nothing in any other. `height` is u_waveHeight. */
export function waveletAmbient(b: number, j: number, height: number): number {
    return j === 0 ? height * WAVE_SET[b]![2] : 0;
}

/** The GLSL that reads the state: band b, heading j (any integer, wrapped), at world point p; and the open sea's amplitude. */
export const WAVELET_READ_GLSL = `const vec4 WAVELET_SET[${WAVE_SET_SIZE}] = vec4[${WAVE_SET_SIZE}](${WAVE_SET.map(([a, b, c, d]) => `vec4(${a.toFixed(6)}, ${b.toFixed(6)}, ${c.toFixed(6)}, ${d.toFixed(6)})`).join(', ')});
// u_waveletAt: (window corner x, z, cell, cells); u_waveletTiles: (state texels wide, high, bands, tiles to a row). The state is filtered
// linearly: one read gives four headings, between cell centres.
float waveletAmbient(int b, int j) {
    return j == 0 ? u_waveHeight * WAVELET_SET[b].z : 0.0;
}
vec4 waveletAmbient4(int b, int q) {
    return q == 0 ? vec4(u_waveHeight * WAVELET_SET[b].z, 0.0, 0.0, 0.0) : vec4(0.0);
}
// Band b's headings 4q to 4q + 3 at p, in the state u_waveletState laid on the window \`at\`; the open sea past it.
vec4 waveletRead4(vec4 at, int b, int q, vec2 p) {
    float n = at.w;
    vec2 f = (p - at.xy) / at.z;
    if (any(lessThan(f, vec2(0.0))) || any(greaterThan(f, vec2(n)))) return waveletAmbient4(b, q);
    f = clamp(f, vec2(0.5), vec2(n - 0.5));
    int tile = b * ${WAVELET_DIRECTIONS / 4} + q;
    int columns = int(u_waveletTiles.w);
    vec2 corner = vec2(float(tile % columns), float(tile / columns)) * n;
    return textureLod(u_waveletState, (corner + f) / u_waveletTiles.xy, 0.0);
}
// Heading j of band b (any integer, wrapped round).
float waveletRead(vec4 at, int b, int j, vec2 p) {
    j = (j % ${WAVELET_DIRECTIONS} + ${WAVELET_DIRECTIONS}) % ${WAVELET_DIRECTIONS};
    return waveletRead4(at, b, j / 4, p)[j % 4];
}
// Band b's heading j, as the summed waves name a heading: (sin, cos) of the wind's direction plus the wave's own turn plus j steps.
vec2 waveletHeading(int b, int j) {
    float a = radians(u_waveDirection + WAVELET_SET[b].x) + float(j) * ${(2 * Math.PI / WAVELET_DIRECTIONS).toFixed(9)};
    return vec2(sin(a), cos(a));
}`;

/** The step: one texel of the state, four headings of one band. u_bakeA = (dt, 0, 0, 0). */
export const WAVELET_STEP_SHADER = `#pragma shader "Water Wavelets"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_waveletState texture default(black) texel(data)
#pragma param u_waveletAt vec4 default(0,0,1,128)
#pragma param u_waveletBefore vec4 default(0,0,1,128)
#pragma param u_waveletTiles vec4 default(1024,512,8,8)
#pragma param u_waveLength float default(1600)
#pragma param u_waveHeight float default(1)
#pragma param u_waveDirection float default(0)
#pragma param u_waveSpeed float default(1)
#pragma param u_waveGravity float default(981)
#pragma param u_zoneSurfaceData texture default(white) texel(data)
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
// How far p is from the shore (the zone's shore distance, as the Water shader decodes it): 0 or less is land, whatever made it (ground,
// an island, a volume that keeps the water out), and it climbs toward the water. Past the zone the open sea, or land where there is none.
float waveletDepth(vec2 p) {
    if (u_zoneOn < 0.5) return 1e6;
    vec2 uv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return u_oceanOn > 0.5 ? 1e6 : -1.0;
    float e = (waterZoneLayer(uv, 0.0).r - 0.5) * 2.0;
    // Within half a cell of the shore is land to the grid: what stands in the water takes at least a cell, however thin, or the cells
    // would step over it.
    return e * abs(e) * u_zoneRange.x - 0.5 * u_waveletAt.z;
}
// How much a shore at p gives back: 1 a cliff, 0 a beach (the zone's steepness).
float waveletShore(vec2 p) {
    vec2 uv = (p - u_zoneOrigin) / max(u_zoneSize, vec2(1e-4));
    return textureLod(u_zoneExposure, clamp(uv, 0.0, 1.0), 0.0).a;
}
float waveletBefore(int b, int j, vec2 p) {
    return waveletRead(u_waveletBefore, b, j, p);
}
// Band b's amplitude in heading j arriving at p this step.
float waveletArrive(int b, int q, int lane, vec2 p, float dt) {
    int j = q * 4 + lane;
    float k = 6.2831853 / (u_waveLength * WAVELET_SET[b].y);
    float speed = 0.5 * sqrt(u_waveGravity * k) * u_waveSpeed * WAVELET_SET[b].w / k;
    vec2 d = waveletHeading(b, j);
    vec2 from = p - d * speed * dt;
    float cell = u_waveletAt.z;
    if (waveletDepth(from) <= 0.0) {
        // Off the shore: the heading its normal mirrors into this one, read here, as much as the shore gives back.
        vec2 g = vec2(waveletDepth(from + vec2(cell, 0.0)) - waveletDepth(from - vec2(cell, 0.0)),
                      waveletDepth(from + vec2(0.0, cell)) - waveletDepth(from - vec2(0.0, cell)));
        if (dot(g, g) < 1e-12) return 0.0;
        vec2 n = normalize(g);
        vec2 incoming = d - 2.0 * dot(d, n) * n;
        float base = radians(u_waveDirection + WAVELET_SET[b].x);
        float turn = atan(incoming.x, incoming.y) - base;
        float step = turn / ${(2 * Math.PI / WAVELET_DIRECTIONS).toFixed(9)};
        float j0 = floor(step);
        float w = step - j0;
        float a = mix(waveletBefore(b, int(j0), p), waveletBefore(b, int(j0) + 1, p), w);
        return a * waveletShore(from);
    }
    // Spread across the crests (diffraction: D = c_g / 2k) and a little between headings.
    vec2 across = vec2(d.y, -d.x) * cell;
    vec4 amplitudes = waveletRead4(u_waveletBefore, b, q, from);
    float here = amplitudes[lane];
    float spread = (speed / (2.0 * k)) * dt / (cell * cell);
    float sides = waveletBefore(b, j, from + across) + waveletBefore(b, j, from - across) - 2.0 * here;
    // Between headings only what differs from the open sea spreads: the open sea is one heading at its height and must stay so.
    // Adjacent headings in this tile are already in the channels of the same filtered sample.
    float next = lane < 3 ? amplitudes[lane + 1] : waveletBefore(b, j + 1, from);
    float previous = lane > 0 ? amplitudes[lane - 1] : waveletBefore(b, j - 1, from);
    float turns = (next - waveletAmbient(b, (j + 1) % ${WAVELET_DIRECTIONS}))
                + (previous - waveletAmbient(b, (j + ${WAVELET_DIRECTIONS} - 1) % ${WAVELET_DIRECTIONS}))
                - 2.0 * (here - waveletAmbient(b, j));
    return here + min(spread, 0.25) * sides + 0.002 * turns;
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
    if (waveletDepth(p) <= 0.0) { fragColor = vec4(0.0); return; }
    int q = tile % ${WAVELET_DIRECTIONS / 4};
    float dt = u_bakeA.x;
    fragColor = vec4(waveletArrive(b, q, 0, p, dt), waveletArrive(b, q, 1, p, dt), waveletArrive(b, q, 2, p, dt), waveletArrive(b, q, 3, p, dt));
}
#pragma end
`;

/** The names the step reads from the zone's Water instance, copied to its own material each frame (the Water material has no texture unit to spare). */
const COPIED = ['u_waveLength', 'u_waveHeight', 'u_waveDirection', 'u_waveSpeed', 'u_waveGravity', 'u_zoneSurfaceData', 'u_zoneExposure', 'u_zoneOrigin',
    'u_zoneSize', 'u_zoneRange', 'u_zoneOn', 'u_oceanOn'] as const;

/** The amplitude grid: two states it steps between, and the material it steps through. */
export class WaveletGrid {
    private shader = 0;
    private materials: [number, number] = [0, 0];
    private states: [RenderTextureHandle | null, RenderTextureHandle | null] = [null, null];
    private current = 0;
    private size: [number, number] = [0, 0];
    private before: WaveletPlan | null = null;
    private failed = false;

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
     * over the window `plan`. False where it cannot run (no float target), and then for good.
     */
    step(water: number, plan: WaveletPlan, dt: number): boolean {
        if (this.failed || !water) return false;
        const [w, h] = waveletExtent(plan);
        if (!this.shader) this.shader = Material.compileShader(WAVELET_STEP_SHADER);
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
        // A grid made just now holds nothing: the step starts it from the open sea (its window "before" lies far away, so every read is it).
        const before = this.before ?? { ...plan, x: plan.x + 1e9, z: plan.z + 1e9 };
        const from = this.current, to = 1 - this.current;
        const m = this.materials[from]!;
        for (const name of COPIED) {
            const value = Material.getUniform(water, name);
            if (value !== undefined) Material.setUniform(m, name, value);
        }
        Material.setUniform(m, 'u_waveletAt', { x: plan.x, y: plan.z, z: plan.cell, w: plan.cells });
        Material.setUniform(m, 'u_waveletBefore', { x: before.x, y: before.z, z: before.cell, w: before.cells });
        Material.setUniform(m, 'u_waveletTiles', { x: w, y: h, z: plan.bands, w: WAVELET_COLUMNS });
        const ticket = Renderer.bakeMaterial(m, this.shader, this.states[to]!.target, 0, 0, w, h, [Math.min(Math.max(dt, 0), 0.1), 0, 0, 0], [0, 0, 0, 0]);
        if (!ticket) { this.failed = true; return false; }
        this.current = to;
        this.before = plan;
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
        this.shader = 0;
        this.before = null;
        this.failed = false;
    }
}
