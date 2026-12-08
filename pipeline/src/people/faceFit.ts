// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  faceFit.ts — the template's face sliders from points marked on photographs.
 *
 *        A photograph gives where the corners of the eyes, the tip of the nose and the rest fall in the picture. The
 *        template has a vertex for each, and a slider moves those vertices a known way, so the sliders that put the
 *        vertices where the picture has them are a least-squares answer, found in turn with where each camera stood.
 *
 *        One picture from the front fixes widths and heights and says nothing of depth: how far a nose stands out is
 *        left where the template has it. A second from the side fixes that. Any number of pictures are fitted
 *        together, each with a camera of its own.
 *
 *        A camera here is far enough away that nearer things are no larger (weak perspective): a scale, a turn, and a
 *        place in the picture. A picture's x runs right and its y runs down; the person faces +z with their left at +x,
 *        so their left is on the picture's right. `yaw` 0 is a face square to the camera and 90 is a profile looking
 *        to the picture's right.
 */
import type { MakeHumanData, Modifier } from './makehumanData';

/** The template vertex each named point is. The `L` and `R` are the person's own left and right. */
export const FACE_LANDMARKS: Readonly<Record<string, number>> = {
    forehead: 244, glabella: 227, nasion: 132, noseTip: 5054, subnasale: 5072, upperLipTop: 455, lipsMid: 520, lowerLipBottom: 496, chinFront: 5211, chinBottom: 747,
    eyeOuterL: 6870, eyeOuterR: 86, eyeInnerL: 6851, eyeInnerR: 67, lidUpperL: 6786, lidUpperR: 2, lidLowerL: 6827, lidLowerR: 43,
    mouthCornerL: 7249, mouthCornerR: 500, noseWingL: 7098, noseWingR: 336,
    browInnerL: 6983, browInnerR: 208, browMidL: 7002, browMidR: 229, browOuterL: 7031, browOuterR: 262,
    cheekL: 12032, cheekR: 5433, jawL: 7596, jawR: 894, jawFrontL: 10365, jawFrontR: 3697,
};

/**
 * How much each point is believed, where it is not 1. The outline of a face is found by a detector as an edge in the
 * picture, which is not one place on a head, so those count for less.
 */
export const FACE_LANDMARK_TRUST: Readonly<Record<string, number>> = {
    cheekL: 0.4, cheekR: 0.4, jawL: 0.4, jawR: 0.4, jawFrontL: 0.4, jawFrontR: 0.4, forehead: 0.5, browInnerL: 0.6, browInnerR: 0.6, browMidL: 0.6, browMidR: 0.6, browOuterL: 0.6, browOuterR: 0.6,
};

/** Which of the 478 points of a MediaPipe face mesh each named point is. Its "left" is the person's own, as here. */
export const MEDIAPIPE_FACE_LANDMARKS: Readonly<Record<string, number>> = {
    forehead: 151, glabella: 9, nasion: 168, noseTip: 4, subnasale: 2, upperLipTop: 0, lipsMid: 13, lowerLipBottom: 17, chinFront: 199, chinBottom: 152,
    eyeOuterL: 263, eyeOuterR: 33, eyeInnerL: 362, eyeInnerR: 133, lidUpperL: 386, lidUpperR: 159, lidLowerL: 374, lidLowerR: 145,
    mouthCornerL: 291, mouthCornerR: 61, noseWingL: 358, noseWingR: 129,
    browInnerL: 336, browInnerR: 107, browMidL: 334, browMidR: 105, browOuterL: 300, browOuterR: 70,
    cheekL: 454, cheekR: 234, jawL: 397, jawR: 172, jawFrontL: 379, jawFrontR: 150,
};

/** The points down the middle of a face, which are what a profile shows. */
export const PROFILE_LANDMARKS: readonly string[] = ['forehead', 'glabella', 'nasion', 'noseTip', 'subnasale', 'upperLipTop', 'lipsMid', 'lowerLipBottom', 'chinFront', 'chinBottom'];

/**
 * The named points of a detected face mesh, in pixels. A picture from the side keeps the middle of the face and the
 * near side of it: what is on the far side of a profile is guessed by a detector, not seen.
 */
export function landmarksFromFaceMesh(points: ArrayLike<{ x: number; y: number }>, width: number, height: number, seen: 'front' | 'left' | 'right' = 'front'): Record<string, [number, number]> {
    const out: Record<string, [number, number]> = {};
    for (const [name, index] of Object.entries(MEDIAPIPE_FACE_LANDMARKS)) {
        // A face looking to the picture's right shows the person's right side.
        if (seen === 'right' && name.endsWith('L')) continue;
        if (seen === 'left' && name.endsWith('R')) continue;
        const p = points[index];
        if (!p) throw new Error(`face mesh has ${points.length} points, and "${name}" is point ${index}`);
        // A detector gives 0..1 of the picture.
        out[name] = [p.x * width, p.y * height];
    }
    return out;
}

export interface FaceView {
    /** Where each named point is in this picture, in pixels, y down. Points the picture does not show are left out. */
    landmarks: Readonly<Record<string, readonly [number, number]>>;
    /** About how far the head is turned, in degrees: 0 a face square on, 90 a profile looking right. Found if not given. */
    yaw?: number;
    /**
     * Keep the turn at `yaw` and do not solve for it. For a picture whose points cannot say: a profile marked only down the
     * middle of the face, where every point is in one plane and a smaller turn looks the same as a narrower face.
     */
    holdYaw?: boolean;
    /** The camera, known: used as it is and not solved for. */
    camera?: FaceCamera;
    /** The camera as it is on a body shaped so: asked for each time a fit starts, and used as it is. Takes the place of `camera`. */
    cameraOn?: (positions: Float32Array) => FaceCamera;
}

export interface FaceCamera {
    /** Pixels per metre. */
    scale: number;
    /** Degrees. */
    yaw: number;
    pitch: number;
    roll: number;
    offset: [number, number];
    /** How far the fitted points are from the marked ones, root mean square, as a fraction of the face's size in the picture. */
    error: number;
}

export interface FaceSolveOptions {
    /** How strongly a slider is held at 0. Larger gives a blander face that follows noisy points less. Default 0.0001. */
    regularize?: number;
    /** Rounds of camera, then sliders. Default 30. */
    iterations?: number;
}

export interface FaceSlider {
    /** What each end does to each landmark, three per landmark, in metres per whole slider. Null where there is no such end. */
    positive: Float64Array | null;
    negative: Float64Array | null;
}

export interface FaceSolution {
    /** One per slider, -1..1. */
    values: number[];
    cameras: FaceCamera[];
}

const RAD = Math.PI / 180;

/** The two rows of a turn that a picture sees: x across, and y down. */
export function pictureRows(yaw: number, pitch: number, roll: number): number[] {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    // R = Rz(roll) Rx(pitch) Ry(yaw), rows 0 and 1.
    const r0 = [cr * cy - sr * sp * sy, -sr * cp, cr * sy + sr * sp * cy];
    const r1 = [sr * cy + cr * sp * sy, cr * cp, sr * sy - cr * sp * cy];
    return [r0[0]!, r0[1]!, r0[2]!, -r1[0]!, -r1[1]!, -r1[2]!];
}

interface ViewData {
    /** Index into the landmark list, the marked pixel, and how much it is believed. */
    at: number[];
    px: Float64Array;
    trust: Float64Array;
    /** The spread of the marked points: the face's size in this picture. */
    size: number;
    /** The turn is the one given, and is not solved for. */
    holdYaw: boolean;
}

/** A camera for points @p x (three each) seen at @p view's pixels, starting from @p start. Levenberg-Marquardt over six numbers. */
function solveCamera(x: Float64Array, view: ViewData, start: number[]): { params: number[]; cost: number } {
    const n = view.at.length;
    const residual = (q: readonly number[], out: Float64Array): number => {
        const rows = pictureRows(q[1]!, q[2]!, q[3]!);
        const s = Math.exp(q[0]!);
        let cost = 0;
        for (let i = 0; i < n; i++) {
            const a = view.at[i]! * 3;
            const w = view.trust[i]!;
            const u = s * (rows[0]! * x[a]! + rows[1]! * x[a + 1]! + rows[2]! * x[a + 2]!) + q[4]! - view.px[i * 2]!;
            const v = s * (rows[3]! * x[a]! + rows[4]! * x[a + 1]! + rows[5]! * x[a + 2]!) + q[5]! - view.px[i * 2 + 1]!;
            out[i * 2] = u * w; out[i * 2 + 1] = v * w;
            cost += u * u * w * w + v * v * w * w;
        }
        return cost;
    };
    let q = [...start];
    const r = new Float64Array(n * 2), probe = new Float64Array(n * 2);
    let cost = residual(q, r);
    let damping = 1e-3;
    // Steps for the numeric slope: the scale is a log, the turns radians, the offset pixels.
    const step = [1e-5, 1e-5, 1e-5, 1e-5, 1e-3, 1e-3];
    const jac = new Float64Array(n * 2 * 6);
    for (let iteration = 0; iteration < 40; iteration++) {
        for (let k = 0; k < 6; k++) {
            const moved = [...q];
            moved[k] = moved[k]! + step[k]!;
            residual(moved, probe);
            // A turn that is held has no slope to follow.
            for (let i = 0; i < n * 2; i++) jac[i * 6 + k] = k === 1 && view.holdYaw ? 0 : (probe[i]! - r[i]!) / step[k]!;
        }
        const jtj = new Float64Array(36), jtr = new Float64Array(6);
        for (let i = 0; i < n * 2; i++) for (let a = 0; a < 6; a++) {
            jtr[a] = jtr[a]! + jac[i * 6 + a]! * r[i]!;
            for (let b = 0; b < 6; b++) jtj[a * 6 + b] = jtj[a * 6 + b]! + jac[i * 6 + a]! * jac[i * 6 + b]!;
        }
        let improved = false;
        for (let attempt = 0; attempt < 8 && !improved; attempt++) {
            const m = Float64Array.from(jtj);
            // Points all in one plane leave a turn about it unfixed; the damping holds that turn where it started.
            for (let a = 0; a < 6; a++) m[a * 6 + a] = m[a * 6 + a]! * (1 + damping) + 1e-9;
            const delta = solveLinear(m, Float64Array.from(jtr, (v) => -v), 6);
            if (!delta) { damping *= 10; continue; }
            const moved = q.map((v, k) => v + delta[k]!);
            const next = residual(moved, probe);
            if (next < cost) { q = moved; cost = next; r.set(probe); damping = Math.max(1e-7, damping / 3); improved = true; } else damping *= 10;
        }
        if (!improved) break;
    }
    return { params: q, cost };
}

/** Gaussian elimination with pivoting, for the few unknowns a camera has. Null when the system is singular. */
function solveLinear(m: Float64Array, b: Float64Array, n: number): Float64Array | null {
    for (let c = 0; c < n; c++) {
        let pivot = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(m[r * n + c]!) > Math.abs(m[pivot * n + c]!)) pivot = r;
        if (Math.abs(m[pivot * n + c]!) < 1e-14) return null;
        if (pivot !== c) {
            for (let k = 0; k < n; k++) { const t = m[c * n + k]!; m[c * n + k] = m[pivot * n + k]!; m[pivot * n + k] = t; }
            const t = b[c]!; b[c] = b[pivot]!; b[pivot] = t;
        }
        for (let r = c + 1; r < n; r++) {
            const f = m[r * n + c]! / m[c * n + c]!;
            if (f === 0) continue;
            for (let k = c; k < n; k++) m[r * n + k] = m[r * n + k]! - f * m[c * n + k]!;
            b[r] = b[r]! - f * b[c]!;
        }
    }
    const x = new Float64Array(n);
    for (let r = n - 1; r >= 0; r--) {
        let sum = b[r]!;
        for (let k = r + 1; k < n; k++) sum -= m[r * n + k]! * x[k]!;
        x[r] = sum / m[r * n + r]!;
    }
    return x;
}

/** Where a camera would start: the given turn, a scale from how spread the points are, and the middles laid together. */
function startCamera(x: Float64Array, view: ViewData, yaw: number): number[] {
    const rows = pictureRows(yaw, 0, 0);
    const n = view.at.length;
    let mu = 0, mv = 0, mx = 0, my = 0;
    const proj = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
        const a = view.at[i]! * 3;
        proj[i * 2] = rows[0]! * x[a]! + rows[1]! * x[a + 1]! + rows[2]! * x[a + 2]!;
        proj[i * 2 + 1] = rows[3]! * x[a]! + rows[4]! * x[a + 1]! + rows[5]! * x[a + 2]!;
        mu += proj[i * 2]!; mv += proj[i * 2 + 1]!; mx += view.px[i * 2]!; my += view.px[i * 2 + 1]!;
    }
    mu /= n; mv /= n; mx /= n; my /= n;
    let spread = 0;
    for (let i = 0; i < n; i++) spread += (proj[i * 2]! - mu) ** 2 + (proj[i * 2 + 1]! - mv) ** 2;
    const s = view.size / Math.max(1e-9, Math.sqrt(spread / n));
    return [Math.log(s), yaw, 0, 0, mx - s * mu, my - s * mv];
}

/**
 * The sliders and cameras that put @p rest's landmarks (three each, in metres) where each view marks them.
 * @p names lists the landmarks in the order of @p rest, and each slider says how it moves them.
 */
export function solveFace(names: readonly string[], rest: Float64Array, sliders: readonly FaceSlider[], views: readonly FaceView[], options: FaceSolveOptions = {}): FaceSolution {
    if (views.length === 0) throw new Error('fitting a face needs at least one picture');
    const lambda = options.regularize ?? 1e-4;
    const iterations = options.iterations ?? 30;
    if (!(lambda >= 0)) throw new Error(`regularize ${lambda} must be 0 or more`);
    const indexOf = new Map(names.map((n, i) => [n, i]));
    const data: ViewData[] = views.map((view, v) => {
        const at: number[] = [], px: number[] = [], trust: number[] = [];
        for (const [name, p] of Object.entries(view.landmarks)) {
            const i = indexOf.get(name);
            if (i === undefined) throw new Error(`picture ${v + 1} marks "${name}", which is not a point the template has. It has: ${names.join(', ')}`);
            if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new Error(`picture ${v + 1}: "${name}" is at ${JSON.stringify(p)}`);
            at.push(i); px.push(p[0], p[1]); trust.push(FACE_LANDMARK_TRUST[name] ?? 1);
        }
        // Fewer leaves a camera's six numbers with nothing to spare for the face.
        // A turn that is held leaves less to find: a profile's few points down the middle of the face are enough for the rest.
        const least = view.camera ? 0 : view.holdYaw === true && view.yaw !== undefined ? 3 : 6;
        if (at.length < least) throw new Error(`picture ${v + 1} marks ${at.length} points, and a camera needs at least ${least}`);
        let mx = 0, my = 0;
        for (let i = 0; i < at.length; i++) { mx += px[i * 2]!; my += px[i * 2 + 1]!; }
        mx /= at.length; my /= at.length;
        let spread = 0;
        for (let i = 0; i < at.length; i++) spread += (px[i * 2]! - mx) ** 2 + (px[i * 2 + 1]! - my) ** 2;
        const size = at.length === 0 ? 1 : Math.sqrt(spread / at.length);
        // A picture that brings its camera and marks no point asks nothing of the sliders: its size is not measured, and is one.
        if (!(size > 0)) throw new Error(`picture ${v + 1}: every point is at the same place`);
        return { at, px: Float64Array.from(px), trust: Float64Array.from(trust), size, holdYaw: view.holdYaw === true && view.yaw !== undefined };
    });

    const values = sliders.map(() => 0);
    const shaped = Float64Array.from(rest);
    const reshape = (): void => {
        shaped.set(rest);
        sliders.forEach((s, k) => {
            const v = values[k]!;
            const d = v > 0 ? s.positive : v < 0 ? s.negative : null;
            if (!d) return;
            const w = Math.abs(v);
            for (let i = 0; i < shaped.length; i++) shaped[i] = shaped[i]! + d[i]! * w;
        });
    };

    // A camera for each picture on the template as it is: the turn given, or the best of a few.
    const given = (v: number): { params: number[]; cost: number } | null => {
        const c = views[v]!.camera;
        return c ? { params: [Math.log(c.scale), c.yaw * RAD, c.pitch * RAD, c.roll * RAD, c.offset[0], c.offset[1]], cost: 0 } : null;
    };
    let cameras = data.map((view, v) => {
        const known = given(v);
        if (known) return known;
        const hint = views[v]!.yaw;
        const tries = hint === undefined ? [0, 45, -45, 90, -90] : [hint];
        let best: { params: number[]; cost: number } | null = null;
        for (const yaw of tries) {
            const found = solveCamera(shaped, view, startCamera(shaped, view, yaw * RAD));
            if (!best || found.cost < best.cost) best = found;
        }
        return best!;
    });

    const rows = data.reduce((sum, view) => sum + view.at.length * 2, 0);
    const residual = new Float64Array(rows);
    /** Each slider end as the residuals see it: pixels over the face's size in that picture. */
    const column = (d: Float64Array | null): Float64Array | null => {
        if (!d) return null;
        const out = new Float64Array(rows);
        let row = 0, any = false;
        data.forEach((view, v) => {
            const q = cameras[v]!.params;
            const m = pictureRows(q[1]!, q[2]!, q[3]!);
            const s = Math.exp(q[0]!) / view.size;
            for (let i = 0; i < view.at.length; i++) {
                const a = view.at[i]! * 3;
                const w = view.trust[i]! * s;
                out[row] = w * (m[0]! * d[a]! + m[1]! * d[a + 1]! + m[2]! * d[a + 2]!);
                out[row + 1] = w * (m[3]! * d[a]! + m[4]! * d[a + 1]! + m[5]! * d[a + 2]!);
                if (out[row] !== 0 || out[row + 1] !== 0) any = true;
                row += 2;
            }
        });
        return any ? out : null;
    };
    const dot = (a: Float64Array, b: Float64Array): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };
    // The hold on a slider grows with how much there is to fit, so it means the same for one picture or three.
    const hold = lambda * rows;

    for (let iteration = 0; iteration < iterations; iteration++) {
        if (iteration > 0) cameras = data.map((view, v) => given(v) ?? solveCamera(shaped, view, cameras[v]!.params));
        // The residuals with every slider at 0, and each slider's part in them.
        let row = 0;
        data.forEach((view, v) => {
            const q = cameras[v]!.params;
            const m = pictureRows(q[1]!, q[2]!, q[3]!);
            const s = Math.exp(q[0]!);
            for (let i = 0; i < view.at.length; i++) {
                const a = view.at[i]! * 3;
                const w = view.trust[i]! / view.size;
                residual[row] = w * (s * (m[0]! * rest[a]! + m[1]! * rest[a + 1]! + m[2]! * rest[a + 2]!) + q[4]! - view.px[i * 2]!);
                residual[row + 1] = w * (s * (m[3]! * rest[a]! + m[4]! * rest[a + 1]! + m[5]! * rest[a + 2]!) + q[5]! - view.px[i * 2 + 1]!);
                row += 2;
            }
        });
        const positive = sliders.map((s) => column(s.positive));
        const negative = sliders.map((s) => column(s.negative));
        const squared = (c: Float64Array | null): number => (c ? dot(c, c) : 0);
        const pp = positive.map(squared), nn = negative.map(squared);
        sliders.forEach((_, k) => {
            const v = values[k]!;
            const c = v > 0 ? positive[k] : v < 0 ? negative[k] : null;
            if (!c) { values[k] = 0; return; }
            for (let i = 0; i < rows; i++) residual[i] = residual[i]! + c[i]! * Math.abs(v);
        });
        // One slider at a time, each to its best with the rest held: a slider's two ends move the face differently, so
        // each end is tried and the better kept.
        for (let sweep = 0; sweep < 60; sweep++) {
            let moved = 0;
            for (let k = 0; k < sliders.length; k++) {
                const now = values[k]!;
                const current = now > 0 ? positive[k] : now < 0 ? negative[k] : null;
                if (current) for (let i = 0; i < rows; i++) residual[i] = residual[i]! - current[i]! * Math.abs(now);
                let best = 0, gain = 0;
                const up = positive[k], down = negative[k];
                if (up) {
                    const t = Math.min(1, Math.max(0, -dot(up, residual) / (pp[k]! + hold)));
                    // The cost falls by this much from having the slider at 0.
                    const g = -(2 * t * dot(up, residual) + t * t * (pp[k]! + hold));
                    if (g > gain) { gain = g; best = t; }
                }
                if (down) {
                    const t = Math.min(1, Math.max(0, -dot(down, residual) / (nn[k]! + hold)));
                    const g = -(2 * t * dot(down, residual) + t * t * (nn[k]! + hold));
                    if (g > gain) { gain = g; best = -t; }
                }
                values[k] = best;
                const next = best > 0 ? up : best < 0 ? down : null;
                if (next) for (let i = 0; i < rows; i++) residual[i] = residual[i]! + next[i]! * Math.abs(best);
                moved = Math.max(moved, Math.abs(best - now));
            }
            if (moved < 1e-5) break;
        }
        reshape();
    }
    cameras = data.map((view, v) => given(v) ?? solveCamera(shaped, view, cameras[v]!.params));
    return {
        values,
        cameras: cameras.map((c, v) => {
            const view = data[v]!;
            let trust = 0;
            for (const t of view.trust) trust += t * t;
            return {
                scale: Math.exp(c.params[0]!), yaw: c.params[1]! / RAD, pitch: c.params[2]! / RAD, roll: c.params[3]! / RAD,
                offset: [c.params[4]!, c.params[5]!],
                error: Math.sqrt(c.cost / trust) / view.size,
            };
        }),
    };
}

/** The parts of the face whose sliders a fit may move. */
export const FACE_GROUPS: readonly string[] = ['head', 'forehead', 'eyebrows', 'eyes', 'nose', 'mouth', 'chin', 'cheek'];

export interface FaceFitOptions extends FaceSolveOptions {
    /** Both sides of the face take the same value. Default true: a real face is nearly so, and marked points are not exact. */
    symmetric?: boolean;
    /** Which folders of sliders may move. Default {@link FACE_GROUPS}. */
    groups?: readonly string[];
}

export interface FaceFit {
    /** Sliders by name, for a shape's `details`. Those left at 0 are not listed. */
    details: Record<string, number>;
    cameras: FaceCamera[];
}

/**
 * The face sliders that put the template's landmarks where @p views mark them. @p positions is the template shaped
 * by everything but the face: sex, age and origin change a face more than any slider, and are chosen before this.
 */
export function fitFace(data: MakeHumanData, positions: Float32Array, views: readonly FaceView[], options: FaceFitOptions = {}): FaceFit {
    views = views.map((view) => (view.cameraOn ? { ...view, camera: view.cameraOn(positions) } : view));
    const names = Object.keys(FACE_LANDMARKS);
    const slot = new Map<number, number>();
    const rest = new Float64Array(names.length * 3);
    names.forEach((name, i) => {
        const v = FACE_LANDMARKS[name]!;
        if (v * 3 + 2 >= positions.length) throw new Error(`the template has no vertex ${v}, which "${name}" is: this is not the hm08 base mesh`);
        slot.set(v, i);
        for (let k = 0; k < 3; k++) rest[i * 3 + k] = positions[v * 3 + k]!;
    });
    const at = (target: string | undefined, into: Float64Array | null): Float64Array | null => {
        if (!target) return into;
        const t = data.target(target);
        if (!t) return into;
        let out = into;
        for (let i = 0; i < t.indices.length; i++) {
            const s = slot.get(t.indices[i]!);
            if (s === undefined) continue;
            out ??= new Float64Array(names.length * 3);
            for (let k = 0; k < 3; k++) out[s * 3 + k] = out[s * 3 + k]! + t.deltas[i * 3 + k]!;
        }
        return out;
    };
    const symmetric = options.symmetric ?? true;
    const groups = new Set(options.groups ?? FACE_GROUPS);
    const modifiers = data.modifiers().filter((m) => groups.has(m.group));
    const sliderNames: string[] = [];
    const sliders: FaceSlider[] = [];
    const add = (name: string, parts: readonly Modifier[]): void => {
        let positive: Float64Array | null = null, negative: Float64Array | null = null;
        for (const m of parts) { positive = at(m.positive, positive); negative = at(m.negative, negative); }
        // A slider that moves no landmark cannot be told from a picture, and stays where it is.
        if (!positive && !negative) return;
        sliderNames.push(name);
        sliders.push({ positive, negative });
    };
    const byName = new Map(modifiers.map((m) => [m.name, m]));
    for (const m of modifiers) {
        // A slider that carries the nose or the mouth to one side has no twin to balance it: in a face meant to be even it stays where
        // it is, or one picture taken a little from the side is answered by a crooked face.
        if (symmetric && !m.side && /-in-out$/.test(m.name)) continue;
        if (!symmetric || !m.side) { add(m.name, [m]); continue; }
        if (m.side === 'right') continue;
        const slash = m.name.indexOf('/');
        const twin = byName.get(`${m.name.slice(0, slash + 1)}r-${m.name.slice(slash + 3)}`);
        if (twin) add(`${m.name.slice(0, slash + 1)}${m.name.slice(slash + 3)}`, [m, twin]); else add(m.name, [m]);
    }
    const solved = solveFace(names, rest, sliders, views, options);
    const details: Record<string, number> = {};
    solved.values.forEach((v, k) => { if (Math.abs(v) >= 0.005) details[sliderNames[k]!] = v; });
    return { details, cameras: solved.cameras };
}
