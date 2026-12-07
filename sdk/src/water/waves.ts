// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    waves.ts
 * @brief   The height of the water, in one formula the CPU and the Water shader share.
 *
 * @details A set of peaked sines (`exp(sin(theta) - 1)`: a crest narrower than its trough) spread about the wind, each with its own length,
 *          height and speed. The shader's `waterWaveHeight` and `waveSlope` are the same arithmetic in GLSL and WGSL, written out FROM the
 *          table below when the shader's source is assembled (waterShader.ts), so what a floating object reads here is what is drawn there
 *          and there is one place to change a wave.
 *
 *          Each wave is taken at a place bent off the true one (`waveBend`). Straight sines a few directions apart add up to crests
 *          that are long parallel lines, which is how a sea of them looked from above: scored with diagonal strokes, turning with the
 *          wind.
 *
 *          Everything here is in the body's own space: x and z along its surface, the height along its up.
 */

import { worldGravity, worldUnitsPerMeter } from '../ecs/worldUnits';

/** Gravitational acceleration in the project's length units per second squared: the project's gravity (its 3D physics'). */
export function waterGravity(): number {
    return worldGravity() * worldUnitsPerMeter();
}

/** How many waves a sea is the sum of at most. */
export const WAVE_SET_SIZE = 8;
/** How far to either side of the wind the waves head, in degrees. */
const SPREAD = 65;
/** Each wave's length as a share of the one before it. */
const SHORTER = 0.78;
/** What the heights of the whole set add up to, as a share of the body's height: the most a crest can stand above the rest plane. */
export const WAVE_SET_HEIGHT = 2;

/**
 * The set a sea is summed from, longest first: the first heads with the wind, each after it is shorter by the same share, lower as nearly as
 * much (a wind sea's waves are about as steep at every length) and off the wind by a golden-ratio step, so no two headings are near and no
 * two lengths share a multiple. Every wave travels at the speed its length gives deep water.
 */
function buildWaveSet(): readonly (readonly [number, number, number, number])[] {
    const raw: [number, number, number, number][] = [];
    for (let i = 0; i < WAVE_SET_SIZE; i++) {
        const length = SHORTER ** i;
        const turn = i * 0.6180339887;
        raw.push([i === 0 ? 0 : SPREAD * ((turn - Math.floor(turn)) * 2 - 1), length, length ** 0.9, 1]);
    }
    const total = raw.reduce((sum, w) => sum + w[2], 0);
    const round = (v: number, digits: number): number => Number(v.toFixed(digits));
    return raw.map(([heading, length, height, speed]) => [round(heading, 1), round(length, 4), round(height * WAVE_SET_HEIGHT / total, 4), speed] as const);
}

/** Each wave of the set: its heading off the base direction (degrees), its length and its height as shares of the body's, and its speed share. */
export const WAVE_SET: readonly (readonly [number, number, number, number])[] = buildWaveSet();

/** What shapes the waves: a WaterZone's and its bodies' heights, and the parameters of the Water material they are written to. */
export interface WaveParams {
    /** Half of the most a crest stands above the rest plane (the set's heights add up to twice this), in world units. */
    height: number;
    /** Length of the longest wave. */
    length: number;
    /** A multiplier on how fast they travel. */
    speed: number;
    /** The base heading, in degrees. */
    direction: number;
    /** How many of the set's waves are summed, longest first (the quality level's); all of them when absent. */
    count?: number;
    /**
     * How far the water is drawn toward each crest along the way its wave runs (Gerstner's horizontal motion): 0 none, 1 as far as the
     * wave is tall. Crests come out sharper and troughs wider; where several crests meet the surface is squeezed until it folds, which
     * is where it breaks white ({@link waveChopAt}). None when absent.
     */
    chop?: number;
}

const TAU = Math.PI * 2;


/** How far a crest is bent, as a share of the longest wave. Its slope is this times the bend's frequency, about 0.33 at most. */
const BEND = 0.45;

/**
 * Where the waves are read for the true place (x, z), bent by a span of `length`: a slow sine of z moves x and one of x moves z, at
 * frequencies that share no multiple, repeating every 8.6 and 10.3 lengths. Each axis depends only on the other, so the two terms a slope needs (how x's bend changes along z,
 * z's along x) are all of its Jacobian. The shader's `waterBend` is the same arithmetic.
 *
 * @returns x and z to read at, then dx/dz and dz/dx.
 */
export function waveBend(x: number, z: number, length: number): [number, number, number, number] {
    const u = x / length, v = z / length;
    return [
        x + length * BEND * Math.sin(v * 0.73 + 1.3),
        z + length * BEND * Math.sin(u * 0.61 + 2.7),
        BEND * 0.73 * Math.cos(v * 0.73 + 1.3),
        BEND * 0.61 * Math.cos(u * 0.61 + 2.7),
    ];
}

/**
 * How much of a wave a mesh of `cell`-sized cells can draw: none below three cells to a wavelength, all of it from six. The shader applies the
 * same ramp per vertex with the cell size of the ring the vertex is in, so a coarse far ring does not alias; `cell` 0 draws every wave.
 */
export function waveFade(length: number, cell: number): number {
    if (cell <= 0) return 1;
    return Math.min(Math.max((length / cell - 3) / 3, 0), 1);
}

/** How many waves of the set a body sums: its count, held to the set. */
export function waveCount(p: WaveParams): number {
    return Math.min(Math.max(Math.round(p.count ?? WAVE_SET.length), 1), WAVE_SET.length);
}

/** The surface's height above the body's rest plane at (x, z), `time` seconds in. */
export function waveHeight(p: WaveParams, x: number, z: number, time: number, cell = 0): number {
    let height = 0;
    const base = p.direction * Math.PI / 180;
    const gravity = waterGravity();
    const [bx, bz] = waveBend(x, z, p.length);
    let used = waveCount(p);
    for (const [heading, lengthShare, heightShare, speedShare] of WAVE_SET) {
        if (used-- <= 0) break;
        const length = p.length * lengthShare;
        const k = TAU / length;
        const a = base + heading * Math.PI / 180;
        const omega = Math.sqrt(gravity * k) * p.speed * speedShare;
        const theta = k * (Math.sin(a) * bx + Math.cos(a) * bz) - omega * time;
        height += p.height * heightShare * Math.exp(Math.sin(theta) - 1) * waveFade(length, cell);
    }
    return height;
}

/** The slope of the surface at (x, z): how fast its height changes along x and along z. `cell` fades the waves as {@link waveHeight} does. */
export function waveSlope(p: WaveParams, x: number, z: number, time: number, cell = 0): [number, number] {
    let sx = 0, sz = 0;
    const base = p.direction * Math.PI / 180;
    const gravity = waterGravity();
    const [bx, bz, xAlongZ, zAlongX] = waveBend(x, z, p.length);
    let used = waveCount(p);
    for (const [heading, lengthShare, heightShare, speedShare] of WAVE_SET) {
        if (used-- <= 0) break;
        const length = p.length * lengthShare;
        const k = TAU / length;
        const a = base + heading * Math.PI / 180;
        const dx = Math.sin(a), dz = Math.cos(a);
        const omega = Math.sqrt(gravity * k) * p.speed * speedShare;
        const theta = k * (dx * bx + dz * bz) - omega * time;
        const rise = p.height * heightShare * Math.exp(Math.sin(theta) - 1) * Math.cos(theta) * k * waveFade(length, cell);
        sx += dx * rise;
        sz += dz * rise;
    }
    return [sx + sz * zAlongX, sz + sx * xAlongZ];
}

/**
 * How the chop moves the water that rests at (x, z): each wave carries it `chop` times its height along the way the wave runs, most on
 * the wave's flanks and none on its crest or in its trough, toward the crest ahead (exp(sin) - 1 is the wave's height; its horizontal
 * motion is a quarter turn behind it, as a Gerstner wave's). The shader's `waterChop` and `waveSlopeFold` are the same arithmetic.
 *
 * @returns how far it moves along x and z, then the Jacobian of the move as rows (d/dx, d/dz of the x move; then of the z move), the
 *          identity added: where its determinant falls toward 0 the surface is squeezed to a fold.
 */
export function waveChopAt(p: WaveParams, x: number, z: number, time: number, cell = 0): [number, number, number, number, number, number] {
    const chop = p.chop ?? 0;
    if (!(chop > 0)) return [0, 0, 1, 0, 0, 1];
    let mx = 0, mz = 0, sxx = 0, sxz = 0, szz = 0;
    const base = p.direction * Math.PI / 180;
    const gravity = waterGravity();
    const [bx, bz, xAlongZ, zAlongX] = waveBend(x, z, p.length);
    let used = waveCount(p);
    for (const [heading, lengthShare, heightShare, speedShare] of WAVE_SET) {
        if (used-- <= 0) break;
        const length = p.length * lengthShare;
        const fade = waveFade(length, cell);
        if (fade <= 0) continue;
        const k = TAU / length;
        const a = base + heading * Math.PI / 180;
        const dx = Math.sin(a), dz = Math.cos(a);
        const omega = Math.sqrt(gravity * k) * p.speed * speedShare;
        const theta = k * (dx * bx + dz * bz) - omega * time;
        const s = Math.sin(theta), c = Math.cos(theta);
        const e = Math.exp(s - 1) * chop * p.height * heightShare * fade;
        mx += dx * e * c;
        mz += dz * e * c;
        // d(e cos)/d theta = e (cos^2 - sin), and theta moves k along the heading per unit of the bent place.
        const turn = e * k * (c * c - s);
        sxx += turn * dx * dx;
        sxz += turn * dx * dz;
        szz += turn * dz * dz;
    }
    // Through the bend (waveBend): the bent place's x moves xAlongZ per unit of z, its z zAlongX per unit of x.
    return [mx, mz, 1 + sxx + sxz * zAlongX, sxx * xAlongZ + sxz, sxz + szz * zAlongX, 1 + sxz * xAlongZ + szz];
}

/**
 * Where the water now at (x, z) rested before the chop moved it: the point whose move lands on (x, z), by Newton's steps through the move's
 * Jacobian (where the surface is nearly folded, and that is no guide, a plain step back by the move instead).
 */
export function waveRestOf(p: WaveParams, x: number, z: number, time: number, cell = 0): [number, number] {
    if (!((p.chop ?? 0) > 0)) return [x, z];
    let rx = x, rz = z;
    const tolerance = 1e-6 * Math.max(p.length, 1e-3);
    for (let i = 0; i < 12; i++) {
        const [mx, mz, a, b, c, d] = waveChopAt(p, rx, rz, time, cell);
        const ex = rx + mx - x, ez = rz + mz - z;
        if (Math.hypot(ex, ez) < tolerance) break;
        const det = a * d - b * c;
        if (det > 0.1) {
            rx -= (d * ex - b * ez) / det;
            rz -= (a * ez - c * ex) / det;
        } else {
            rx = x - mx;
            rz = z - mz;
        }
    }
    return [rx, rz];
}

/**
 * The slope of the chopped surface, given `slope` (how fast the height changes along x and z of the place it rested) and the move's
 * Jacobian `jacobian` from {@link waveChopAt}: the height's gradient carried through the inverse transpose of the move.
 */
export function chopSlope(slope: readonly [number, number], jacobian: readonly number[]): [number, number] {
    const [, , a, b, c, d] = jacobian as [number, number, number, number, number, number];
    const det = a * d - b * c;
    if (!(Math.abs(det) > 1e-4)) return [slope[0], slope[1]];
    return [(d * slope[0] - c * slope[1]) / det, (-b * slope[0] + a * slope[1]) / det];
}

/**
 * The surf: waves that run in across the last `4 * length` of water, break on the shore and run up past it. `shore` is the distance to
 * the shore (above zero on the water), `height` a breaker's most; the crests are lines of `phase` (a zone's is the shore's, smoothed,
 * so they come in straight). Each has a steep face shoreward and a long back, at a deep-water wave's speed for their length times
 * `speed`. Where the ground's `depth` under it is known it shoals and breaks by that depth ({@link surfCrest}). The Water shader draws the same.
 */
export function surfHeight(shore: number, height: number, length: number, speed: number, time: number, phase = shore, depth = Infinity): number {
    if (height <= 0 || length <= 0) return 0;
    const reach = length * 4;
    if (shore > reach || shore < -reach * 0.05) return 0;
    const u = surfPhase(phase, length, speed, time);
    // Seaward of a crest the water falls away slowly; shoreward its face is steep.
    const face = 0.2;
    const g = u > 1 - face ? smooth01((u - (1 - face)) / face) : 1 - smooth01(u / (1 - face));
    return surfCrest(height, length, depth) * g * g * surfEnvelope(shore, reach);
}

/** The share of the depth a wave can stand: taller, it breaks (McCowan's 0.78). */
export const SURF_BREAKS_AT = 0.78;

/**
 * How tall a breaker of `height` stands in water `depth` deep: it grows as the water shoals (Green's law, from half a length deep, by a
 * half at most), breaks where it would stand taller than {@link SURF_BREAKS_AT} of the depth and runs on as a bore no taller than that,
 * down to a sheet at the waterline. Over ground whose depth is not known (`Infinity`) it is `height`, as it always was.
 */
export function surfCrest(height: number, length: number, depth: number): number {
    if (!Number.isFinite(depth)) return height;
    const d = Math.max(depth, 0);
    const lifted = height * Math.min(Math.max(Math.pow(length / Math.max(2 * d, 1e-4 * length), 0.25), 1), 1.5);
    return Math.max(Math.min(lifted, SURF_BREAKS_AT * d), 0.18 * height);
}

/** How much of a breaker of `height` the breaking has taken where the water is `depth` deep: none seaward of where it breaks, all at the waterline. */
export function surfBroken(height: number, length: number, depth: number): number {
    if (!Number.isFinite(depth)) return 0;
    const d = Math.max(depth, 0);
    const lifted = height * Math.min(Math.max(Math.pow(length / Math.max(2 * d, 1e-4 * length), 0.25), 1), 1.5);
    return lifted > SURF_BREAKS_AT * d ? 1 - (SURF_BREAKS_AT * d) / lifted : 0;
}

/** The shore-distance phase of the rendered breaker, zero at its crest. */
export function surfPhase(distance: number, length: number, speed: number, time: number): number {
    return fract((distance + Math.sqrt(waterGravity() * length / TAU) * speed * time) / length);
}

/** Air entrainment in a breaking crest. A gentle swell or deep water carries no whitewater. */
export function breakingCrest(shore: number, height: number, length: number, phase: number): number {
    if (height <= 0 || length <= 0 || shore <= 0) return 0;
    const face = phase > 0.8 ? smooth01((phase - 0.8) / 0.2) : 1 - smooth01(phase / 0.8);
    return smooth01((height / length - 0.012) / 0.033) * smooth01((face - 0.92) / 0.08)
        * smooth01(shore / (0.18 * length)) * (1 - smooth01((shore / length - 0.6) / 1.0));
}

/** How much of the surf stands at `shore`: none out past its reach, rising as the water shoals, and dying as it runs up the ground. */
export function surfEnvelope(shore: number, reach: number): number {
    const shoal = 1 - smooth01((shore - reach * 0.25) / (reach * 0.75));
    const runUp = shore >= 0 ? 1 : 1 - smooth01(-shore / (reach * 0.05));
    return shoal * runUp;
}

function fract(x: number): number {
    return x - Math.floor(x);
}

function smooth01(t: number): number {
    const c = Math.min(Math.max(t, 0), 1);
    return c * c * (3 - 2 * c);
}
