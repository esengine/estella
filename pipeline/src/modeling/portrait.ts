// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  portrait.ts
 * @brief A stylised head, drawn around the bridge of the nose. The eyelids, eye paint, lashes and lips follow the same
 *        curved facial surface as the controls change.
 */
import { MAX_FACES } from './modelOps';
import { add, faceArea, faceNormal, normalize, scale, type Face, type PolyMesh, type Vec3 } from './polyMesh';
import { clamp01 } from '../../../sdk/src/math/scalar';

export const portraitDefaults = {
    eyeWidth: 0,
    eyeHeight: 0,
    eyeTilt: 0,
    eyeSpacing: 0,
    iris: 0,
    pupil: 0,
    brow: 0,
    cheeks: 0,
    jaw: 0,
    chin: 0,
    nose: 0,
    mouthWidth: 0,
    smile: 0,
    blush: 0,
    lipColor: 0,
    irisTone: 0,
    eyeArc: 0,
    lowerLid: 0,
    gazeX: 0,
    gazeY: 0,
    eyeliner: 0,
    glint: 0,
    noseBridge: 0,
    noseWidth: 0,
    noseLength: 0,
    tipWidth: 0,
    nostril: 0,
    faceSoftness: 0,
    mouthY: 0,
    upperLip: 0,
    lowerLip: 0,
    cupidBow: 0,
    lipDepth: 0,
    lipPart: 0,
    smileBias: 0,
    lipEdge: 0,
    lipGloss: 0,
    lipLine: 0,
    neckWidth: 0,
    browArch: 0,
    skinGloss: 0,
    eyeballs: 0,
    makeup: 0,
};

export type PortraitParams = Partial<typeof portraitDefaults> & {
    /** Internal target pose. The open and shut poses share every vertex. */
    closed?: boolean;
    /** A neck under the head, 0..1 of its full length (about half the head's height). Default 0: none, for a head that sits on a neck of its own. */
    neck?: number;
    /**
     * 0..1 from the drawn face this head came from toward a person's: the eyes up to the middle of the head and the nose
     * and chin longer below them, a smaller iris in a narrower eye, a brow ridge, cheekbones, a receding forehead and a
     * wider jaw, and natural lips and cheeks. The other controls still apply on top. Default 0.
     */
    realism?: number;
    at?: Vec3;
    height?: number;
    tag?: string;
    skin?: readonly number[];
    irisColor?: readonly number[];
};
type Color = NonNullable<Face['color']>;
type Sample = (u: number, v: number) => Vec3;
type Paint = (u: number, v: number) => Color;
export function checkPortrait(p: PortraitParams): string | null {
    if (p.at !== undefined && (!Array.isArray(p.at) || p.at.length !== 3 || !p.at.every(Number.isFinite)))
        return 'at needs three finite coordinates';
    if (p.tag !== undefined && typeof p.tag !== 'string') return 'tag must be a string';
    if (p.height !== undefined && !(Number.isFinite(p.height) && p.height > 0)) return 'height must be positive';
    if (p.neck !== undefined && !(Number.isFinite(p.neck) && p.neck >= 0 && p.neck <= 1)) return 'neck must be in 0..1';
    if (p.realism !== undefined && !(Number.isFinite(p.realism) && p.realism >= 0 && p.realism <= 1)) return 'realism must be in 0..1';
    for (const k of Object.keys(portraitDefaults) as (keyof typeof portraitDefaults)[]) {
        const v = p[k];
        if (v !== undefined && (!Number.isFinite(v) || v < -1 || v > 1)) return k + ' must be in -1..1';
    }
    for (const k of ['skin', 'irisColor'] as const) {
        const v = p[k];
        if (v !== undefined && (!Array.isArray(v) || v.length !== 3 || v.some((c) => !Number.isFinite(c) || c < 0 || c > 1)))
            return k + ' needs three linear values in 0..1';
    }
    return null;
}

export function portrait(mesh: PolyMesh, p: PortraitParams): PolyMesh {
    const head = buildPortrait(p);
    if (mesh.faces.length + head.faces.length > MAX_FACES) throw new Error('too many faces after portrait');
    const offset = mesh.positions.length;
    return {
        positions: mesh.positions.concat(head.positions),
        faces: mesh.faces.concat(head.faces.map((f) => ({ ...f, v: f.v.map((i) => i + offset) }))),
    };
}

const { cos, sin, exp, sqrt, abs, max, min, hypot } = Math;
const tau = Math.PI * 2;
const G = (x: number, w: number) => exp(-((x / w) ** 2));
const smoothstep01 = (t: number) => {
    const k = min(1, max(0, t));
    return k * k * (3 - 2 * k);
};
const c = (r: number, g: number, b: number): Color => [r, g, b, 1];
function blend(a: Color, b: Color, t: number): Color {
    const k = clamp01(t);
    return c(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
}
// Vertical station, half breadth, ear plane, front and rear depths, bridge relief and spread.
// The drawing's crown is at station 29, the eyes at 98.13 and the chin at 148.6.
const guide = [
    [29, 0, 751, 751, 751, 0, 6],
    [30, 10, 751, 764, 740, 0, 6],
    [33, 19, 751, 777, 729, 0, 6],
    [39, 29.5, 752, 792, 719, 0, 6],
    [48, 38.5, 753, 804, 712, 0, 6],
    [60, 44.5, 754, 813, 708, 0, 6],
    [74, 46.4, 755, 816, 707, 0, 6],
    [84, 44.8, 756, 816.3, 708, 0, 6],
    [89, 43.8, 757, 815.8, 709, 0.6, 7],
    [95, 42.35, 758, 815, 711, 1.7, 6.3],
    [100, 41.6, 759, 814.7, 714, 3.7, 5.7],
    [105, 40.7, 760, 815.4, 718, 6.25, 5],
    [110, 40.22, 761, 816.35, 723, 9.7, 4.55],
    [113, 39.66, 762, 817, 727, 10.78, 5.18],
    [115, 39.16, 763, 817.5, 731, 9.43, 5.14],
    [117, 38.4, 764, 817.95, 735, 7.21, 4.78],
    [119, 37.68, 765, 818.3, 740, 4.25, 4.38],
    [121, 36.7, 766, 818.52, 745, 2.14, 4.45],
    [124, 34.56, 767, 818.75, 752, 0.55, 4.3],
    [128, 31.91, 769, 818.52, 760, 0, 4.3],
    [132, 28.27, 772, 817.98, 767, 0, 4.3],
    [136, 23.69, 776.4, 817.19, 774, 0, 4.3],
    [140, 18.55, 783, 816.24, 781, 0, 4],
    [144, 12.71, 792, 815.3, 789, 0, 4],
    [146.5, 8.6, 799, 813.55, 796, 0, 4],
    [148, 5.1, 804, 809.95, 802, 0, 4],
    [148.6, 0, 805, 805, 805, 0, 4],
];
export function buildPortrait(p: PortraitParams = {}): PolyMesh {
    const issue = checkPortrait(p);
    if (issue) throw new Error(issue);
    const q = { ...portraitDefaults, ...p };
    // Realism moves the controls it shares with a person's face as far as it goes, and the rest of it is below.
    const real = p.realism ?? 0;
    if (real) {
        const toward: Partial<Record<keyof typeof portraitDefaults, number>> = {
            eyeWidth: -0.25, eyeHeight: -0.15, iris: -0.45, glint: -0.6, blush: -0.85, nose: 0.25, noseBridge: 0.45,
            nostril: 0.45, tipWidth: 0.2, mouthWidth: 0.15, upperLip: 0.2, lowerLip: 0.35, lipColor: -0.5, jaw: 0.15,
            lipEdge: 0.3, lipGloss: -0.3,
        };
        for (const [key, by] of Object.entries(toward) as [keyof typeof portraitDefaults, number][])
            q[key] = max(-1, min(1, q[key] + by * real));
        q.eyeliner *= 1 - real;
    }
    const [ox, oy, oz] = p.at ?? [0, 0, 0];
    const unit = (p.height ?? 0.21) / 119.6;
    const skin = p.skin ? c(p.skin[0]!, p.skin[1]!, p.skin[2]!) : c(1, 0.708, 0.584);
    // How wet a face is, kept in its colours' alpha for a Skin material that reads it (u_vertexGloss): the lips and the line
    // between them, and a little the tip of the nose. Left at one unless asked, as other materials read alpha as coverage.
    const glossy = clamp01(q.skinGloss);
    const wetted = (tone: Color, wet: number): Color => (glossy ? [tone[0], tone[1], tone[2], 1 - glossy * wet] : tone);
    // The traced stations are a little uneven, and where their slope turns sharply the side of the face shades in bands
    // across the cheek. Breadth, ear plane and depths are averaged over a few units of height; the window closes toward the
    // crown and the chin, whose shape is in those last stations, and the nose's own columns are left as traced.
    function section(d: number) {
        const reach = 4 * clamp01((d - 35) / 10) * clamp01((146 - d) / 6);
        const row = traced(d);
        if (reach > 0) {
            const taps = [-1, -0.5, 0.5, 1].map((k) => traced(d + k * reach)),
                weights = [0.12, 0.2, 0.2, 0.12];
            for (let k = 1; k <= 4; k++)
                row[k] = (row[k]! * 0.36 + taps.reduce((sum, tap, j) => sum + tap[k]! * weights[j]!, 0));
        }
        return row;
    }
    function traced(d: number) {
        let i = 0;
        while (i + 2 < guide.length && guide[i + 1][0] < d) i++;
        const A = guide[max(0, i - 1)],
            B = guide[i],
            C = guide[i + 1],
            D = guide[min(i + 2, guide.length - 1)];
        const h = C[0] - B[0],
            t = (d - B[0]) / h,
            a = t * t * (3 - 2 * t);
        const row = B.map(
            (b, k) =>
                b +
                (C[k] - b) * a +
                t * (1 - t) * h * (((1 - t) * (C[k] - A[k])) / (C[0] - A[0]) - (t * (D[k] - b)) / (D[0] - B[0])),
        );
        // A person's forehead leans back from the brow to the hairline; the drawing's stands upright.
        if (real) row[3] -= real * 4.5 * sin(Math.PI * clamp01((84 - d) / 55)) ** 0.8;
        // The drawing's skull is a big one, as drawn faces have: a person's runs less far behind the ears, and its crown is
        // narrower above the brow. Not at the ears, which stand where they are.
        if (real) {
            row[4] = row[2] - (row[2] - row[4]) * (1 - 0.3 * real);
            row[1] *= 1 - 0.1 * real * (1 - smoothstep01((d - 84) / 16));
        }
        // The face below the eyes is longer at realism, so it is wider too, or it reads drawn in; the drawing's pointed chin
        // rounds out toward a person's. On the head's own section, so a neck is not widened.
        if (real) row[1] *= 1 + real * (0.06 * G(d - 116, 18) + 0.13 * G(d - 133, 7) + 0.2 * G(d - 142, 5));
        return row;
    }
    // Move the tip and both alae together while keeping the root at the inner canthi.
    const lengthShift = q.noseLength * 3.15;
    const breadth = 1 + q.noseWidth * 0.28;
    const definition = max(0, q.nostril);
    function nasalStation(d: number) {
        const t = clamp01((d - 96) / 14);
        return d - lengthShift * t * t * (3 - 2 * t);
    }
    const halfLip = 11.65 + 2.7 * q.mouthWidth;
    const across = 48,
        upperRows = 9,
        seamRows = 4,
        lowerRows = 11;
    // Keep the philtrum clear even where a long nose and a raised cupid's
    // bow coincide. Move the entire smile to preserve the sculpted contour.
    let mouthD = 128.86 - 2.44 * q.mouthY;
    let clearance = 0;
    for (let i = 0; i <= across; i++) {
        const { x, centre, halfGap, top } = lipColumn((2 * i) / across - 1);
        if (abs(x) < 6.2 * breadth + (2 * halfLip) / across)
            clearance = max(clearance, 119.86 + lengthShift - (centre - halfGap - top));
    }
    mouthD += clearance;
    function front(x: number, d: number, sec = section(d)) {
        x = abs(x);
        const [, w, side, anterior] = sec,
            p = min(1, x / w);
        const sphere = side + (anterior - side) * sqrt(max(0, 1 - p ** (2.32 + 0.19 * G(d - 117, 23))));
        const lids = -2.13 * (1 + 0.45 * real) * G(x - 17, 13.3) * G(d - 97, 6.95) + 0.48 * G(x - 18, 13) * G(d - 88, 4);
        // The bone a person's face is built on: brow ridge and glabella, cheekbones and the hollow under them, the chin.
        const bone = real
            ? real *
              (1.0 * G(x - 14, 10) * G(d - 88.5, 3.6) +
                  0.6 * G(x, 7) * G(d - 91, 3.5) +
                  1.1 * G(x - 27, 8) * G(d - 104, 6) +
                  1.2 * G(x - 20, 10) * G(d - 116, 9) +
                  3 * G(x, 9) * G(d - 143.5, 4.2) -
                  // The corners of the mouth turn in (the modiolus) and the skin folds in under the lower lip: without them the
                  // lips lie on the face like a sheet laid on it, a flap in three-quarter view.
                  0.8 * G(x - halfLip * 1.06, 1.9) * G(d - mouthD, 2.4) -
                  0.55 * G(x, 7) * G(d - mouthD - 6.6, 2.4) +
                  // The forms light finds on a face: a rounded forehead, the temples' hollow, the bridge rising out of the brow,
                  // the full cheek under the eye and the trough that bounds it.
                  0.9 * G(x, 14) * G(d - 70, 11) -
                  0.9 * G(x - 36, 5) * G(d - 88, 8) +
                  0.7 * G(x, 2.6) * G(d - 99, 5.5) +
                  1.3 * G(x - 18, 6.5) * G(d - 111, 4.5) -
                  0.45 * G(x - 13, 4.5) * G(d - 104, 1.6))
            : 0;
        const cheeks = (2.07 + 1.9 * q.cheeks) * G(x - 22, 11) * G(d - 108, 10) - 0.33 * G(x - 22, 10) * G(d - 122, 9);
        const nd = nasalStation(d);
        const [, , , , , bridge, spread] = lengthShift && d > 96 && d < 133 ? section(nd) : sec;
        const radius = (spread + 0.62) * (1 + 0.38 * q.tipWidth * G(nd - 114, 6));
        const ridge = bridge * (1 + q.nose * 0.4 + 0.51 * q.noseBridge * G(nd - 103, 7));
        const wing = (0.92 + 0.71 * definition) * G(x - 4.9 * breadth, 2.09 * breadth) * G(nd - 116.95, 2.28);
        const nose = ridge * G(x, radius) + wing - definition * 0.41 * G(x - 6.55 * breadth, 0.95) * G(nd - 116, 2.1);
        const mouth =
            (1.03 + 0.37 * q.lipDepth) * G(x, halfLip) * G(d - mouthD + 0.86, 5.96) +
            0.4 * G(x - 1.95, 1.6) * G(d - mouthD + 5.86, 2) -
            0.36 * G(x, 5.8) * G(d - mouthD - 6.1, 2.6);
        return sphere + (lids + bone + cheeks + nose + mouth) * min(1, (1 - p) * 6);
    }
    const leftCorner = lipColumn(-0.94).centre,
        rightCorner = lipColumn(0.94).centre;
    function complexion(x: number, d: number) {
        const cornerD = x < 0 ? leftCorner : rightCorner;
        x = abs(x);
        const nd = nasalStation(d),
            wingX = x / breadth;
        const cheek = 0.355 * G(x - 24, 12.6) * G(d - 108.17, 7.76);
        const shade = 0.37 * G(d - 95, 7.6) * G(x - 20, 12.4);
        const tint =
            (0.49 - 0.13 * definition) * G(wingX, 6.6) * G(nd - 116, 4.2) +
            0.24 * G(wingX - 5.3, 1.41) * G(nd - 116.5, 2.54) +
            0.27 * G(x, halfLip * 0.77) * G(d - mouthD, 4.1) +
            0.23 * G(x - halfLip * 0.9, 1.65) * G(d - cornerD, 1.28);
        const rosy = blend(skin, c(0.94, 0.23, 0.254), (cheek * (1 + q.blush) + shade + tint) * (1 - 0.6 * real));
        const socket = (0.48 * G(x - 20, 13) * G(d - 93, 4.45) + 0.095 * G(x - 26, 17) * G(d - 84, 14)) * (1 - 0.55 * real);
        const eyeRim =
            max(0, q.eyeliner) * (0.16 * G(x - 21, 10) * G(d - 101, 4.1) + 0.15 * G(x - 26, 4.5) * G(d - 98, 5.8));
        // The band under the drawing's fringe is the hair's shadow, which a bare head does not have.
        const shaded = blend(rosy, c(0.29, 0.067, 0.048), socket + eyeRim + 0.32 * (1 - 0.85 * real) * G(d - 54, 10) * G(x, 36));
        const crease = G(wingX - 6.28, 1.1) * G(nd - 116.25, 2.05);
        const base = G(wingX - 3.12, 2.43) * G(nd - 118.3, 1.87) + 0.73 * G(wingX, 2.7) * G(nd - 120.1, 1.86);
        const wing = G(wingX - 4.9, 1.26) * G(nd - 115.6, 1.6);
        const philtrum = G(x, 1.8) * G(nd - 122.9, 1.6);
        const shaped = blend(shaded, c(0.48, 0.094, 0.064), definition * (0.56 * crease + 0.49 * base + 0.15 * philtrum));
        const gleam = (0.56 + 0.42 * definition) * G(x, 1.65 + 0.4 * q.tipWidth) * G(nd - 113, 1.52);
        const ridge = 0.46 * definition * G(x, 2.55) * G(nd - 105.8, 8.85);
        const alarFold = 0.25 * definition * G(wingX - 5.85, 1.95) * G(nd - 114, 3.43);
        const underLip = 0.17 * G(x, halfLip * 0.54) * G(d - mouthD - 5.28, 1.66);
        const plane = blend(shaped, c(0.61, 0.185, 0.123), alarFold + underLip);
        const lit = blend(
            plane,
            c(1, 0.92, 0.84),
            gleam + ridge + 0.51 * definition * wing + 0.61 * definition * G(x, 2.1) * G(d - mouthD + 4.21, 1.27),
        );
        return makeUp(lit, x, d);
    }
    // A soft, wearable make-up, as the faces of drawn and filmed heroines wear it: a rose-brown shadow over the upper lid that
    // deepens to the outer corner, a little pink under the eye and light at its inner corner, blush high on the cheek, light
    // down the bridge, the forehead and the chin, and shade under the cheekbone and beside the nose.
    function makeUp(tone: Color, x: number, d: number): Color {
        const amount = max(0, q.makeup);
        if (!amount) return tone;
        // Each layer tints the skin under it, as make-up does, so it reads the same on any skin tone.
        const layer = (under: Color, tint: readonly [number, number, number], share: number) =>
            blend(under, c(min(1, under[0] * tint[0]), min(1, under[1] * tint[1]), min(1, under[2] * tint[2])), min(1, amount * share * 1.35));
        let out = layer(tone, [0.8, 0.6, 0.58], 0.65 * G(x - 19, 8) * G(d - 94.5, 3.2) + 0.4 * G(x - 25.5, 5) * G(d - 97, 4));
        out = layer(out, [1.04, 0.84, 0.84], 0.4 * G(x - 17, 8) * G(d - 102.5, 2.2));
        out = layer(out, [1.15, 1.1, 1.06], 0.45 * G(x - 9.5, 2.5) * G(d - 98, 2.5));
        out = layer(out, [1.04, 0.76, 0.76], 0.55 * G(x - 21, 8) * G(d - 108, 6));
        out = layer(out, [1.14, 1.12, 1.1], 0.45 * G(x, 2.2) * G(d - 102, 8) + 0.3 * G(x, 9) * G(d - 72, 10) + 0.25 * G(x, 5) * G(d - 143, 3));
        return layer(out, [0.84, 0.76, 0.74], 0.4 * G(x - 33, 6) * G(d - 118, 9) + 0.3 * G(x - 6, 2.5) * G(d - 102, 7));
    }

    const positions: Vec3[] = [],
        faces: Face[] = [];
    const ballUv = new Map<number, readonly [number, number]>();
    const centerDepth = front(0, 98.13);
    // Where each station stands on the head. The drawing puts the eyes 58% of the way down from the crown, with a short
    // nose and chin; a person's are near the middle, with the nose and chin longer. Realism moves the stations, so every
    // feature goes with its own station and none is reshaped.
    const stand = (d: number) => {
        const marks = [29, 98.13, 120, 129, 148.6],
            to = [29, 87.6, 113.9, 122.9, 148.6];
        if (d >= marks[4]!) return d;
        let i = 0;
        while (d > marks[i + 1]!) i++;
        const slope = (k: number) => (to[k + 1]! - to[k]!) / (marks[k + 1]! - marks[k]!);
        // A monotone Hermite curve, its ends meeting the unmoved crown and neck at slope 1.
        const tangent = (k: number) => {
            if (k === 0 || k === 4) return 1;
            const a = slope(k - 1),
                b = slope(k);
            return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
        };
        const h = marks[i + 1]! - marks[i]!,
            t = (d - marks[i]!) / h;
        const moved =
            (2 * t ** 3 - 3 * t ** 2 + 1) * to[i]! +
            (t ** 3 - 2 * t ** 2 + t) * h * tangent(i) +
            (-2 * t ** 3 + 3 * t ** 2) * to[i + 1]! +
            (t ** 3 - t ** 2) * h * tangent(i + 1);
        return d + (moved - d) * real;
    };
    const eyeLine = stand(98.13);
    const project = (x: number, d: number) => {
        const width = 1 + (0.138 * q.cheeks * G(d - 114, 19) + 0.171 * q.jaw * G(d - 129, 15)) * (1 - G(x, 16));
        const down = stand(d) + q.chin * 4.2 * clamp01((d - 130) / 18.6) ** 1.45;
        return [ox + x * width * unit, oy + (eyeLine - down) * unit] as const;
    };
    const v = (x: number, d: number, s: number) => {
        const [px, py] = project(x, d);
        return positions.push([px, py, oz + (s - centerDepth) * unit]) - 1;
    };
    function f(ids: number[], tag: string, color: Color, rev = false) {
        const smoothColor =
            tag === 'face' ||
            tag === 'ear' ||
            tag === 'eyelid' ||
            tag === 'lips' ||
            tag === 'lipLight' ||
            tag === 'mouth' ||
            tag === 'brow' ||
            (tag === 'nostril' && q.nostril !== 0) ||
            (tag === 'eyes' && q.eyeliner > 0);
        faces.push({ v: rev ? ids.reverse() : ids, tag: p.tag ? p.tag + '.' + tag : tag, color, smooth: true, smoothColor });
    }
    function rings(A: number[], B: number[], tag: string, col: Color | ((i: number) => Color), reverse = false) {
        for (let i = 0; i < A.length; i++) {
            const n = (i + 1) % A.length;
            f([A[i], B[i], B[n], A[n]], tag, typeof col === 'function' ? col(i) : col, reverse);
        }
    }
    // The crown is a grid laid over the skull, not rings drawn in to a point: a pole gathers every column into one vertex,
    // pinches the shading there and is the first thing a wire view shows. Rings start at `capLevel`, spread evenly around
    // the head where the grid meets them and turning toward the face's own spacing by `faceLevel`.
    const capLevel = 39,
        faceLevel = 80;
    const sides = 28,
        nape = 20,
        N = 2 * sides + nape,
        cells = N / 4;
    // Where the surface turns fast (the tip and wings of the nose, the lips, the chin) a fixed spacing draws a polyline and
    // shades it as a crease. Rows and the face's columns are placed by error equidistribution: each takes an equal share of
    // the drawn spacing plus the angle the surface turns, so turns get rows and flat cheeks give theirs up.
    function equidistribute(lo: number, hi: number, count: number, density: (t: number) => number): number[] {
        const steps = 800,
            run = [0];
        let prevRho = density(lo);
        for (let k = 1; k <= steps; k++) {
            const rho = density(lo + ((hi - lo) * k) / steps);
            run.push(run[k - 1]! + ((rho + prevRho) / 2) * ((hi - lo) / steps));
            prevRho = rho;
        }
        const out: number[] = [];
        for (let j = 0; j <= count; j++) {
            const want = (run[steps]! * j) / count;
            let k = 1;
            while (k < steps && run[k]! < want) k++;
            const share = run[k]! > run[k - 1]! ? (want - run[k - 1]!) / (run[k]! - run[k - 1]!) : 0;
            out.push(lo + ((hi - lo) * (k - 1 + share)) / steps);
        }
        return out;
    }
    // How fast the surface's normal turns along a line of it, in radians per unit of its parameter.
    const turning = (at: (t: number) => readonly [number, number], t: number, h: number) => {
        const angle = (u: number) => {
            const [a, b] = at(u - h / 2),
                [c, e] = at(u + h / 2);
            return Math.atan2(e - b, c - a);
        };
        let turn = abs(angle(t + h) - angle(t - h));
        if (turn > Math.PI) turn = tau - turn;
        return turn / (2 * h);
    };
    // Rows: the drawn spacing below the brow (a row every unit through the nose, two over the brow and the chin's fall),
    // and the profile's turning at the middle and through the wings of the nose.
    const drawnRow = (d: number) => (d < 106 ? 0.5 : d < 136 ? 1 : d < 144 ? 0.5 : 1);
    const profileTurn = (d: number) =>
        // Measured inside the traced stations: past the chin's last one the section has no breadth to read.
        [0, 5].reduce((sum, x) => sum + turning((t) => [stand(t), front(x, t)], min(147.4, max(81, d)), 0.35), 0) / 2;
    const levels: number[] = [
        39, 42, 46, 51, 56, 61, 66, 71, 75, 79,
        ...equidistribute(80, 148.4, 60, (d) => drawnRow(d) + 2.2 * profileTurn(d)).slice(1),
    ];
    const smooth = (t: number) => {
        const k = clamp01(t);
        return k * k * (3 - 2 * k);
    };
    // Where vertex i lies around a section: 0..1 across the face from its right edge to its left, 1..2 round the back.
    // Columns: the drawn spacing plus the turning through the nose and the lips, in the middle of the face only, so the
    // face's edges keep the spacing that draws their silhouette.
    const drawnTau = (a: number) => (a * 0.59 + 0.41 * a * abs(a) + 1) / 2;
    const columnTurn = (a: number) => {
        const f = sin(((2 * drawnTau(a) - 1) * Math.PI) / 2),
            middle = 1 - smoothstep01((abs(f) - 0.35) / 0.25);
        if (middle <= 0) return 0;
        const across = (d: number) => {
            const w = section(d)[1]!;
            return turning((t) => {
                const x = w * sin(((2 * drawnTau(t) - 1) * Math.PI) / 2);
                return [x, front(x, d)];
            }, a, 0.01);
        };
        return middle * ([104, 112, 115, 118, mouthD - 2, mouthD + 2].reduce((sum, d) => sum + across(d), 0) / 6);
    };
    const columnAs = equidistribute(-1, 1, 2 * sides, (a) => 1 + 0.35 * columnTurn(a));
    const faceTau = (i: number) => {
        if (i > 2 * sides) return 1 + (i - 2 * sides) / nape;
        return drawnTau(columnAs[i]!);
    };
    // At the crown each half is spaced evenly; the face's crowding toward its middle comes in by `faceLevel`. The halves
    // keep their vertices throughout, so no column sweeps across the skull on the way down and shears it.
    const capTau = (i: number) => (i <= 2 * sides ? i / (2 * sides) : 1 + (i - 2 * sides) / nape);
    const tauAt = (i: number, d: number) => capTau(i) + (faceTau(i) - capTau(i)) * smooth((d - capLevel) / (faceLevel - capLevel));
    function around(tau: number, d: number, sec = section(d)): [number, number] {
        const [, w, s, , back] = sec;
        if (tau <= 1) {
            const x = w * sin(((2 * tau - 1) * Math.PI) / 2);
            return [x, front(x, d, sec)];
        }
        const a = (tau - 1) * Math.PI;
        return [w * cos(a), s + (back - s) * sin(a)];
    }
    // The neck is the same skin as the head. Each section under `neckTop` is the head's section and the neck's ellipse
    // joined with a rounded seam, so the back of the skull runs into the nape and the jaw's underside into the throat.
    const neck = p.neck ?? 0,
        neckTop = 112,
        neckBottom = 148.6 + 36 * neck,
        // A slender neck reads young and drawn; a broad one, strong. The depth follows the width less, as a neck is round.
        neckWidth = 25 * (1 + 0.25 * q.neckWidth),
        neckDepth = 26 * (1 + 0.15 * q.neckWidth),
        seam = 5;
    const neckCentre = (d: number) => 768 - 0.16 * (d - neckTop);
    const neckRadius = (d: number, angle: number) => {
        // Flared a little where it meets the shoulders.
        const flare = 1 + 0.1 * smooth((d - neckBottom + 12) / 12);
        return flare / sqrt((cos(angle) / neckWidth) ** 2 + (sin(angle) / neckDepth) ** 2);
    };
    const softMax = (a: number, b: number) => {
        const h = clamp01(0.5 + (a - b) / (2 * seam));
        return b + (a - b) * h + seam * h * (1 - h);
    };
    // How far a ray from the centre reaches the outline, at its farthest crossing; 0 where it misses.
    function reach(outline: readonly (readonly [number, number])[], cx: number, cs: number, angle: number) {
        const ux = cos(angle),
            us = sin(angle);
        let far = 0;
        for (let i = 0; i < outline.length; i++) {
            const [ax, as] = outline[i]!,
                [bx, bs] = outline[(i + 1) % outline.length]!;
            const ex = bx - ax,
                es = bs - as,
                det = ux * -es + us * ex;
            if (abs(det) < 1e-9) continue;
            const t = ((ax - cx) * -es + (as - cs) * ex) / det,
                k = (ux * (as - cs) - us * (ax - cx)) / det;
            if (t > 0 && k >= 0 && k <= 1) far = max(far, t);
        }
        return far;
    }
    const unwrap = (angles: number[]) => {
        for (let i = 1; i < angles.length; i++) {
            while (angles[i]! > angles[i - 1]! + Math.PI) angles[i]! -= tau;
            while (angles[i]! < angles[i - 1]! - Math.PI) angles[i]! += tau;
        }
        return angles;
    };
    // Round the neck the vertices end evenly spaced by length. Across the face they start where the face put them, crowded
    // onto the chin as it narrows; from under the mouth to the top of the neck they slide along each ring toward even spacing,
    // so the skin under the jaw has no fan of edges and no ring where they turn at once.
    const spreadFrom = 134,
        spreadTo = min(158, neckBottom);
    const spreadAt = (d: number) => smooth((d - spreadFrom) / (spreadTo - spreadFrom));
    const evenShare = (i: number) => (i - sides) / N;
    // A ring traced `step` points to each vertex, vertex i at i * step: measured and walked on the fine trace, as vertices
    // placed between the coarse ring's corners would sit inside the curve and dent the skin where rings run close together.
    const lengthsOf = (ring: readonly (readonly [number, number])[]) =>
        ring.map((p, i) => hypot(ring[(i + 1) % ring.length]![0] - p[0], ring[(i + 1) % ring.length]![1] - p[1]));
    // Each vertex's share of the ring's length from the middle of the face, going round as its index does.
    function sharesOf(ring: readonly (readonly [number, number])[], step: number) {
        const lengths = lengthsOf(ring),
            whole = lengths.reduce((a, b) => a + b, 0);
        const out: number[] = new Array(N);
        let run = 0;
        for (let k = 0; k < ring.length; k++) {
            const at = (sides * step + k) % ring.length;
            // Measured the way the even shares are: the face's right half and the back ahead of the middle, its left half behind.
            if (at % step === 0) out[at / step] = run / whole - (at / step < sides ? 1 : 0);
            run += lengths[at]!;
        }
        return out;
    }
    // Points at the given shares of the ring's length from the middle of the face.
    function alongRing(ring: readonly (readonly [number, number])[], shares: readonly number[], step: number) {
        const lengths = lengthsOf(ring),
            whole = lengths.reduce((a, b) => a + b, 0);
        return shares.map((share) => {
            let left = (((share % 1) + 1) % 1) * whole,
                i = sides * step;
            while (left > lengths[i]! && left > 1e-12) {
                left -= lengths[i]!;
                i = (i + 1) % ring.length;
            }
            const t = lengths[i]! > 0 ? min(1, left / lengths[i]!) : 0,
                a = ring[i]!,
                b = ring[(i + 1) % ring.length]!;
            return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as [number, number];
        });
    }
    const spread = (shares: readonly number[], d: number) => shares.map((share, i) => share + (evenShare(i) - share) * spreadAt(d));
    const skinRows: Vec3[][] = [];
    let prev: number[] | undefined,
        prevD = 0,
        jawShares: number[] = [],
        jawAngles: number[] = [];
    const joinRows = (row: number[], d: number, tag: string, faceColour: boolean) => {
        rings(prev!, row, tag, (i) =>
            !faceColour || i >= sides * 2
                ? skin
                : (() => {
                      const x = (positions[row[i]][0] + positions[row[i + 1]][0] - 2 * ox) / (2 * unit),
                          at = (d + prevD) / 2;
                      return wetted(complexion(x, at), 0.35 * G(x, 3) * G(nasalStation(at) - 113, 3));
                  })(),
        );
    };
    for (const d of levels) {
        const sec = section(d);
        const outline = Array.from({ length: N }, (_, i) => around(tauAt(i, d), d, sec));
        let points = outline;
        if (neck && d >= neckTop) {
            const cs = neckCentre(d);
            const natural = unwrap(outline.map(([x, s]) => Math.atan2(s - cs, x)));
            // Unwrapped about the face's middle, as the even spacing is.
            const turn = Math.round((natural[sides]! - Math.PI / 2) / tau) * tau;
            for (let i = 0; i < N; i++) natural[i]! -= turn;
            // Behind the face the vertices turn evenly about the neck, for once the skull has gone the nape is all there is.
            const even = smooth((d - neckTop - 2) / 14),
                first = natural[2 * sides]!,
                last = natural[0]! - tau;
            const angles = natural.map((angle, i) =>
                i > 2 * sides ? angle + (first + ((i - 2 * sides) / nape) * (last - first) - angle) * even : angle,
            );
            angles.push(angles[0]! - tau);
            const pushed = (x: number, s: number): [number, number] => {
                const angle = Math.atan2(s - cs, x),
                    r = softMax(hypot(x, s - cs), neckRadius(d, angle));
                return [r * cos(angle), cs + r * sin(angle)];
            };
            const behind = (angle: number): [number, number] => {
                const r = softMax(reach(outline, 0, cs, angle), neckRadius(d, angle));
                return [r * cos(angle), cs + r * sin(angle)];
            };
            const step = 8,
                trace: [number, number][] = [];
            for (let i = 0; i < N; i++)
                for (let k = 0; k < step; k++) {
                    const t = k / step;
                    if (i < 2 * sides) {
                        const [x, s] = around(tauAt(i, d) + (tauAt(i + 1, d) - tauAt(i, d)) * t, d, sec);
                        trace.push(pushed(x, s));
                    } else if (i === 2 * sides || i === N - 1) {
                        // Next to the face's edges a ray can cross the face again on its far side: these spans are drawn straight.
                        const a = i === 2 * sides ? pushed(outline[i]![0], outline[i]![1]) : behind(angles[i]!),
                            z = i === 2 * sides ? behind(angles[i + 1]!) : pushed(outline[0]![0], outline[0]![1]);
                        trace.push([a[0] + (z[0] - a[0]) * t, a[1] + (z[1] - a[1]) * t]);
                    } else trace.push(behind(angles[i]! + (angles[i + 1]! - angles[i]!) * t));
                }
            // Spread from the shares of the ring under the mouth, not each ring's own: the chin narrows fast, and following it
            // would slide neighbouring rings' vertices far apart and shear the skin between them.
            if (d <= spreadFrom) {
                jawShares = sharesOf(trace, step);
                points = trace.filter((_, k) => k % step === 0);
            } else points = alongRing(trace, spread(jawShares, d), step);
            // Which way each vertex now lies from the neck's middle, for the neck under the chin to go on from.
            jawAngles = unwrap(points.map(([x, s]) => Math.atan2(s - cs, x)));
            const turnBack = Math.round((jawAngles[sides]! - Math.PI / 2) / tau) * tau;
            for (let i = 0; i < N; i++) jawAngles[i]! -= turnBack;
        }
        const row = points.map(([x, s]) => v(x, d, s));
        if (prev) joinRows(row, d, 'face', true);
        else {
            // The crown: a grid of cells by cells whose rim is this first ring, each square inside it one ring further up.
            const crownBreadth = section(capLevel)[1];
            const stationOf = (share: number) => {
                let lo = 29,
                    hi = capLevel;
                for (let k = 0; k < 40; k++) {
                    const mid = (lo + hi) / 2;
                    if (section(mid)[1] < share * crownBreadth) lo = mid;
                    else hi = mid;
                }
                return (lo + hi) / 2;
            };
            // The back half of the ring is one side of the grid, from the corner where the face's right edge meets the back.
            const rimIndex = (k: number) => (k - 1 + N) % N;
            const grid: number[][] = [];
            for (let a = 0; a <= cells; a++) {
                grid.push([]);
                for (let b = 0; b <= cells; b++) {
                    const gx = -1 + (2 * a) / cells,
                        gz = -1 + (2 * b) / cells,
                        size = max(abs(gx), abs(gz));
                    const ux = gx / size,
                        uz = gz / size;
                    // Walked like the ring: up the right side toward the face, across the face, down the left, round the back.
                    const k =
                        ux <= -1 + 1e-9 ? ((uz + 1) / 2) * cells
                        : uz >= 1 - 1e-9 ? cells + ((ux + 1) / 2) * cells
                        : ux >= 1 - 1e-9 ? 2 * cells + ((1 - uz) / 2) * cells
                        : 3 * cells + ((1 - ux) / 2) * cells;
                    if (size >= 1 - 1e-9) grid[a]!.push(row[Math.round(rimIndex(k)) % N]!);
                    else {
                        const station = stationOf(size);
                        const [x, s] = around(capTau(rimIndex(k)), station);
                        grid[a]!.push(v(x, station, s));
                    }
                }
            }
            for (let a = 0; a < cells; a++)
                for (let b = 0; b < cells; b++) f([grid[a]![b]!, grid[a]![b + 1]!, grid[a + 1]![b + 1]!, grid[a + 1]![b]!], 'face', skin);
        }
        skinRows.push(row.slice(0, 2 * sides + 1).map((id) => positions[id]));
        prev = row;
        prevD = d;
    }
    if (!neck) {
        const chin = v(0, 148.6, 805);
        for (let i = 0; i < N; i++) f([chin, prev![(i + 1) % N], prev![i]], 'face', skin);
    } else {
        const evenAngles = Array.from({ length: N }, (_, i) => Math.PI / 2 + ((sides - i) * tau) / N);
        // Under the chin, rings of neck alone: closer together where the jaw's underside turns into the throat.
        const stations = [149.2, 150.4, 152, 154.5].filter((d) => d < neckBottom - 1);
        for (let d = (stations.at(-1) ?? 148.6) + 3.5; d < neckBottom - 1; d += 3.5) stations.push(d);
        stations.push(neckBottom);
        // Each vertex goes on the way it lay under the jaw and turns the rest of the way to even: started afresh, the rings
        // would shear against the last one round the jaw.
        const left = 1 - spreadAt(148.4);
        stations.forEach((d) => {
            const cs = neckCentre(d),
                turn = left > 0 ? (spreadAt(d) - spreadAt(148.4)) / left : 1;
            const row = jawAngles.map((angle, i) => {
                const a = angle + (evenAngles[i]! - angle) * turn,
                    r = neckRadius(d, a);
                return v(r * cos(a), d, cs + r * sin(a));
            });
            joinRows(row, d, 'face', false);
            prev = row;
            prevD = d;
        });
        const base = v(0, neckBottom, neckCentre(neckBottom));
        for (let i = 0; i < N; i++) f([base, prev![(i + 1) % N], prev![i]], 'face', skin);
    }
    // Relative to front screen, x right and d down. All face overlays look toward +Z.
    function panel(
        tag: string,
        nu: number,
        nv: number,
        point: Sample,
        color: Color | Paint,
        mirror = 1,
        outsideDown = true,
    ) {
        const table: number[][] = [];
        for (let j = 0; j <= nv; j++) {
            const row = [];
            for (let i = 0; i <= nu; i++) {
                const [x, d, s] = point(i / nu, j / nv);
                row.push(v(x * mirror, d, s));
            }
            if (j)
                for (let i = 0; i < nu; i++) {
                    const A = table[j - 1],
                        u = (i + 0.5) / nu,
                        w = (j - 0.5) / nv;
                    f(
                        [A[i], row[i], row[i + 1], A[i + 1]],
                        tag,
                        typeof color === 'function' ? color(u, w) : color,
                        mirror < 0 === outsideDown,
                    );
                }
            table.push(row);
        }
    }
    function spot(
        tag: string,
        x: number,
        y: number,
        rx: number,
        ry: number,
        depth: (x: number, y: number) => number,
        color: Color,
        flip = 1,
        k = 10,
    ) {
        const mid = v(x * flip, y, depth(x, y) + 0.04);
        const row = Array.from({ length: k }, (_, i) => {
            const u = x + rx * cos((i * tau) / k),
                d = y - ry * sin((i * tau) / k);
            return v(u * flip, d, depth(u, d));
        });
        for (let i = 0; i < k; i++) f([mid, row[i], row[(i + 1) % k]], tag, color, flip < 0);
    }
    const lash = c(0.033, 0.009, 0.007);
    for (const side of [-1, 1]) {
        // Ear with projected helix, Concha bowl and tucked lower lobe.
        const count = 24;
        const mid = v(side * 43.7, 104, 767);
        let last;
        for (const [a, offset, tone] of [
            [0.28, -0.4, 0.57],
            [0.48, 0.35, 0.41],
            [0.61, 1.3, 0.27],
            [0.73, 1, 0.19],
            [0.85, 3.6, 0.08],
            [0.94, 3.3, 0.04],
            [1, 1.8, 0.08],
            [0.96, -1, 0.12],
            [0.67, -3, 0.1],
        ]) {
            const row = Array.from({ length: count }, (_, i) => {
                const t = (tau * i) / count,
                    h = a * sin(t),
                    b = a * cos(t) * (1 + 0.18 * h);
                return v(
                    side * (43.7 + 4.6 * b + 1.5 * h + offset * 0.85),
                    104 - 10.2 * h,
                    767 - 7.6 * b - 2.6 * h + offset * 0.62,
                );
            });
            const col = blend(skin, c(0.72, 0.18, 0.13), tone);
            if (last) rings(last, row, 'ear', col, side < 0);
            else for (let i = 0; i < count; i++) f([mid, row[i], row[(i + 1) % count]], 'ear', col, side < 0);
            last = row;
        }
        const far = v(side * 40, 104, 764);
        for (let i = 0; i < count; i++) f([far, last![(i + 1) % count], last![i]], 'ear', skin, side < 0);

        // The soft slant comes from the eyelid curves. The iris stays round behind them.
        const socketX = 17.22 + q.eyeSpacing * 2.25,
            centerX = socketX + side * 2.1 * q.gazeX,
            span = 18.85 * (1 + 0.17 * q.eyeWidth),
            inner = socketX - span * 0.486;
        const liner = max(0, q.eyeliner);
        function lid(u: number, upper: boolean) {
            const h = sin(Math.PI * u) ** 0.65 * (1 + 0.32 * q.eyeHeight);
            const edge =
                99.78 -
                2.76 * u +
                0.74 * u ** 6 -
                2.35 * q.eyeTilt * (u - 0.5) +
                liner * (1.54 * (1 - u) ** 3 + 0.52 * u ** 3);
            const arch = -3.86 * (0.93 + 0.15 * u) - q.eyeArc * (1.29 + 0.66 * (u - 0.5));
            const lower = 3.64 * (1.04 - 0.08 * u) - q.lowerLid * (1.28 + 0.9 * (0.5 - u));
            return edge + (upper ? arch : lower) * h;
        }
        // Cast each iris ring from the moving pupil to the fixed rim. Keep a margin
        // at very small openings so that the innermost ring can never turn inside out.
        const gazeU = (centerX - inner) / span;
        const centerD = min(lid(gazeU, false) - 0.88, max(lid(gazeU, true) + 0.88, 97.64 - 1.5 * q.gazeY));
        function eyeDepth(x: number, d: number) {
            const q = (x - inner) / span;
            return front(x, d) + 0.24 + max(0, sin(Math.PI * q)) * max(0, 1.08 - 0.025 * (d - 98) ** 2);
        }
        function ray(i: number) {
            const q = i / countEye,
                u = abs(1 - 2 * q);
            const dx = inner + span * u - centerX,
                dy = lid(u, q < 0.5) - centerD,
                r = hypot(dx, dy);
            return { dx: dx / r, dy: dy / r, r };
        }
        // With no colour given, realism takes the drawing's teal toward a common hazel brown.
        const hue = p.irisColor
            ? c(p.irisColor[0]!, p.irisColor[1]!, p.irisColor[2]!)
            : blend(c(0.047, 0.56, 0.625), c(0.34, 0.2, 0.09), real);
        const deep = blend(c(0.004, 0.008, 0.019), hue, 0.017 + 0.014 * q.irisTone),
            sea = blend(deep, hue, 0.355 + 0.21 * q.irisTone);
        const aqua = blend(deep, hue, 0.81 + 0.19 * q.irisTone),
            sun = blend(aqua, c(0.74, 0.986, 0.961), 0.24 + 0.14 * q.irisTone);
        const irisRadius = 4.89 * (1 + 0.21 * q.iris) * (1 - 0.14 * real);
        // A real eye, for the Eye shader: the opening is the front of a ball behind the lids, its pupil where the gaze falls,
        // mapped as a picture of it seen from in front with the pupil at the middle and the iris 0.21 of the picture across.
        // It keeps under the lids it shows between and over the skin they close on.
        const ball = q.eyeballs > 0,
            ballRadius = irisRadius / 0.42,
            ballFront = eyeDepth(socketX, 97.64);
        const eyeSurface = (x: number, d: number) => {
            if (!ball) return eyeDepth(x, d);
            const sphere = ballFront - ballRadius + sqrt(max(0, ballRadius ** 2 - (x - socketX) ** 2 - (d - 97.64) ** 2));
            return max(front(x, d) + 0.24, min(eyeDepth(x, d), sphere));
        };
        const eyeVertex = (x: number, d: number) => {
            const id = v(x * side, d, eyeSurface(x, d));
            if (ball) ballUv.set(id, [0.5 + (side * (x - centerX)) / (2 * ballRadius), 0.5 - (d - centerD) / (2 * ballRadius)]);
            return id;
        };
        const pupil = eyeVertex(centerX, centerD);
        last = undefined;
        const countEye = 76,
            rays = Array.from({ length: countEye }, (_, i) => ray(i));
        const rP = 0.39 + q.pupil * 0.165;
        const radii = [rP * 0.62, rP, rP + 0.04, rP + 0.108, rP + 0.176, 0.78, 0.86, 0.93, 1].map((v) => v * irisRadius);
        for (let j = 0; j < radii.length + 3; j++) {
            const row: number[] = [],
                tones: Color[] = [];
            for (let i = 0; i < countEye; i++) {
                const { dx, dy, r } = rays[i],
                    a = Math.atan2(-dy, dx);
                const turn = min(irisRadius, r * 0.989);
                const rr =
                    j < radii.length
                        ? min(radii[j], turn - (8 - j) * 0.065)
                        : turn + (r - turn) * [0.22, 0.7, 1][j - radii.length];
                const x = centerX + dx * rr,
                    d = centerD + dy * rr;
                row.push(eyeVertex(x, d));
                const k = 0.5 - 0.5 * sin(a),
                    spark = 0.16 * sin(31 * a) + 0.07 * sin(17 * a + 0.2) + 0.045 * cos(9 * a);
                const fiber = blend(deep, blend(sea, aqua, k + 0.09), k + 0.08 + spark * (0.33 + liner * 0.37));
                const innerRing = blend(fiber, sun, (0.63 + spark) * k);
                const rim = blend(deep, sea, (0.76 - 0.36 * liner) * k);
                const u = max(0, min(1, (x - inner) / span));
                const pigment = [
                    deep,
                    blend(deep, sea, 0.066),
                    blend(deep, fiber, 0.6),
                    innerRing,
                    blend(innerRing, aqua, (spark + 0.22) * k),
                    blend(fiber, aqua, 0.12 + 0.09 * k),
                    fiber,
                    blend(fiber, rim, 0.45),
                    rim,
                ][j];
                const white = blend(
                    c(0.87, 0.803, 0.759),
                    c(0.36, 0.238, 0.25),
                    0.81 * G(d - lid(u, true), 3.39) + 0.44 * ((x - 18) / 10) ** 2,
                );
                const tint = pigment ?? (r < irisRadius ? rim : white);
                const shade = G(d - lid(u, true), 2.13);
                const tearDuct = G(u, 0.086) + G(1 - u, 0.18);
                const warm = blend(tint, c(0.43, 0.097, 0.076), liner * 0.94 * tearDuct);
                tones.push(blend(warm, c(0.025, 0.007, 0.014), liner * (0.59 * shade + 0.31 * tearDuct)));
            }
            // A ball is white under the Eye shader, which draws the iris, pupil and sclera itself.
            const eyeTag = ball ? 'eyeball' : 'eyes',
                tone = (i: number) => (ball ? c(1, 1, 1) : tones[i]!);
            if (last) rings(last, row, eyeTag, tone, side < 0);
            else for (let i = 0; i < countEye; i++) f([pupil, row[i], row[(i + 1) % countEye]], eyeTag, tone(i), side < 0);
            last = row;
        }
        const gloss = (x: number, d: number) => eyeDepth(x, d) + 0.23;
        function reflection(offset: number, down: number, rx: number, ry: number, tint: Color, count: number) {
            const x = centerX + (side * offset * irisRadius) / 4.89;
            // Fit the entire ellipse between both polygonal lid edges, including
            // their slope near a corner when the character looks far to one side.
            let size = 1 + q.glint * 0.72,
                lo = 0,
                hi = 0;
            for (let attempt = 0; attempt < 12; attempt++) {
                lo = -Infinity;
                hi = Infinity;
                for (let i = 0; i < count; i++) {
                    const theta = (tau * i) / count,
                        m = countEye / 2;
                    const t = clamp01((x + rx * size * cos(theta) - inner) / span) * m;
                    const a = min(m - 1, Math.floor(t)),
                        f = t - a;
                    const limit = (upper: boolean) => (1 - f) * lid(a / m, upper) + f * lid((a + 1) / m, upper);
                    const offsetD = ry * size * sin(theta);
                    lo = max(lo, limit(true) + offsetD + 0.11);
                    hi = min(hi, limit(false) + offsetD - 0.11);
                }
                if (hi >= lo) break;
                size *= 0.8;
            }
            const d = min(hi, max(lo, centerD + down));
            spot('catchlight', x, d, rx * size, ry * size, gloss, tint, side, count);
        }
        if (!ball) reflection(-1.82, -1.14, 1.02, 0.94, blend(c(0.998, 0.992, 1), c(0.68, 0.88, 0.97), liner * 0.75), 14);
        if (!ball) {
            reflection(-2.87, 0.18, 0.24, 0.23, c(0.87, 0.96, 1), 9);
            reflection(1.96, 2.08, 0.32, 0.31, c(0.91, 0.98, 1), 8);
        }
        // The upper lid travels farther. Leave the eye and its reflections in
        // place, with a little overlap at the seam to cover the last sliver.
        function rim(u: number, upper: boolean) {
            if (!p.closed) return lid(u, upper);
            const gap = lid(u, false) - lid(u, true);
            return lid(u, true) + gap * (upper ? 0.81 : 0.76);
        }
        function lidSurface(x: number, d: number, w: number) {
            return eyeDepth(x, d) + (p.closed ? 0.69 * (1 - w * w) : 0);
        }
        for (const upper of [true, false]) {
            const sign = upper ? -1 : 1;
            function margin(u: number) {
                const x = inner + span * u,
                    h = 0.035 + 0.965 * sin(Math.PI * u) ** 0.68;
                return [x, rim(u, upper), h];
            }
            // Spread the eyelid planes into the brow bone and cheek with a soft eased fold.
            panel(
                'eyelid',
                36,
                6,
                (u, w) => {
                    const [x, b, h] = margin(u),
                        d = b + (lid(u, upper) - b) * w + sign * w * (0.75 + h * (upper ? 3.65 : 3.33));
                    const z = p.closed ? (lidSurface(x, d, w) - front(x, d)) * (1 - w ** 5)
                        : (eyeDepth(x, b) - front(x, b)) * (1 - w * w * (3 - 2 * w));
                    return [
                        x,
                        d,
                        front(x, d) + z + 0.06 * cos(Math.PI * w) + 0.1 * sin(2 * Math.PI * w) * h * (upper ? 1 : 0.09) +
                            // With realism, the fold of a double lid above the lashes and its crease, and the full roll under the lower lid.
                            real * h * (upper ? 0.3 * G(w - 0.3, 0.13) - 0.22 * G(w - 0.47, 0.07) : 0.42 * G(w - 0.32, 0.2)),
                    ];
                },
                (u, w) => {
                    const [x, b, h] = margin(u),
                        base = complexion(x, b + (upper ? -3.7 : 3.3) * w * h);
                    const crease = upper ? 0.27 * G(w - 0.73, 0.125) : 0.21 * G(w, 0.41);
                    // The fold's crease shades a fine line, and the roll under the eye catches light on top and shades under.
                    const fold = real * h * (upper ? 0.32 * G(w - 0.47, 0.06) : 0.22 * G(w - 0.55, 0.08));
                    const shadow = (upper ? 0.58 : 0.25) * G(w, 0.62) * (0.64 + 0.36 * h) + fold;
                    const tone = blend(
                        base,
                        c(0.36, 0.087, 0.054),
                        (shadow + liner * (crease + 0.43 * u ** 3)) * (1 - liner * w ** (upper ? 4 : 2)),
                    );
                    const roll = upper ? 0 : real * h * 0.18 * G(w - 0.28, 0.12);
                    return blend(tone, c(1, 0.9, 0.82), liner * 0.83 * G(u - 0.046, 0.082) * G(w - 0.42, 0.48) + roll);
                },
                side,
                !upper,
            );
            panel(
                'lash',
                36,
                2,
                (u, w) => {
                    const [x, b, h] = margin(u),
                        d =
                            b +
                            sign * (w - 0.32) * h * (upper ? 0.83 + 1.73 * u : 0.23 + 0.31 * u) * (1 + q.eyeliner * 0.71)
                            * (p.closed ? 0.68 : 1);
                    return [
                        x,
                        d,
                        lidSurface(x, b, 0) + (p.closed && upper ? 0.88 : 0.234) + 0.06 * sin(Math.PI * w) * h + liner * (front(x, d) - front(x, b) + 0.21),
                    ];
                },
                (u, w) =>
                    upper
                        ? blend(lash, c(0.32, 0.085, 0.065), 0.64 * G(u, 0.15) + 0.12 * w + 0.19 * liner * w * w)
                        : blend(c(0.64, 0.297, 0.255), c(0.22, 0.07, 0.075), u ** 4 + liner * 0.26),
                side,
                !upper,
            );
        }
        // Lateral sweep of the liner and a few softer lashes of varying length.
        panel(
            'lash',
            12,
            2,
            (u, w) => {
                const x = inner + span - 2.5 + u * 5.63,
                    y = rim(1 - 2.5 / span, true) - 0.31 * liner + 1.83 * u - 2.31 * u ** 3;
                const taper = 1 - liner * 0.97 * (1 - min(1, u / 0.37)) ** 2;
                return [
                    x,
                    y + (w - 0.33) * (1.63 - 0.56 * u) * (1 - u * 0.99) * (1 + 1.09 * liner) * taper,
                    lidSurface(inner + span - 2.5, 0.5 + y, 0) + 1.35 * u + 0.17,
                ];
            },
            lash,
            side,
        );
        for (const [i, q] of [0.675, 0.739, 0.794, 0.84, 0.88, 0.913, 0.949].entries()) {
            const x = inner + q * span,
                d = rim(q, true),
                base = lidSurface(x, d, 0) + 0.32;
            panel(
                'lash',
                5,
                1,
                (u, w) => [
                    x + (0.67 + 0.36 * i) * u,
                    d -
                        (p.closed ? -0.87 : 1) * (1.78 + 0.86 * sin(3.2 * i) + 0.12 * i) * u ** 1.44 * (1 - 0.28 * liner) -
                        0.61 * (1 - u * 0.95) * (1 - w),
                    base + 1.4 * u,
                ],
                blend(lash, c(0.31, 0.16, 0.15), 0.24),
                side,
            );
        }
        panel(
            'brow',
            28,
            3,
            (u, w) => {
                const x = 6.57 + 23.4 * u,
                    d =
                        88.71 -
                        3.2 * q.brow -
                        // How far the brow bows over the eye: down to nearly straight, a willow brow, or up to a high arch.
                        3.12 * (1 + 0.7 * q.browArch) * sin(Math.PI * u) -
                        0.44 * u +
                        (w - 0.5) * (0.09 + 2.35 * sin(u * Math.PI) ** 0.61 * (1.28 - 0.74 * u)) * (1 + 0.45 * real);
                return [x, d, front(x, d) + 0.23 + 0.089 * sin(Math.PI * w)];
            },
            (u, w) =>
                blend(
                    c(0.096, 0.031, 0.02),
                    skin,
                    0.02 + 0.17 * abs(2 * u - 1) ** 3 + 0.17 * w + 0.21 * abs(2 * w - 1) ** 3,
                ),
            side,
        );
        panel(
            'nostril',
            14,
            5,
            (u, w) => {
                const x = breadth * (3.985 + 2.41 * (u - 0.5) * (1 + 0.38 * q.nostril)),
                    d =
                        118.39 +
                        lengthShift -
                        0.43 * sin(u * Math.PI) -
                        0.81 * u +
                        0.78 * (w + (w - 0.5) * (0.86 * q.nostril + 0.48 * definition)) * (0.068 + sin(Math.PI * u));
                return [x, d, front(x, d) + 0.22];
            },
            (u, w) => {
                const tone = c(0.49 - 0.12 * q.nostril, 0.127 - 0.063 * q.nostril, 0.112 - 0.033 * q.nostril);
                const skinAtRim = blend(skin, complexion(breadth * (2.78 + 2.41 * u), 118 + lengthShift), definition);
                return blend(
                    tone,
                    skinAtRim,
                    0.51 * abs(2 * u - 1) +
                        0.35 * max(0, -q.nostril) +
                        definition * (0.91 * abs(2 * w - 1) ** 1.25 + 0.44 * abs(2 * u - 1) ** 2),
                );
            },
            side,
        );
    }
    // Use a single strip through the upper roll, the line of contact and the
    // lower roll. The glint is pigment on the lower lip, so it cannot float
    // off the profile when the smile or projection changes.
    const lastSeam = upperRows + seamRows;
    const softness = 0.5 + q.lipEdge * 0.5;
    // Realism takes the drawn red toward a lip's own rose.
    // A lip colour asked for keeps its strength: realism softens only the drawing's own red, not a colour laid on.
    const muted = 0.8 * real * (1 - 0.7 * max(0, q.lipColor));
    const upperTone = blend(c(0.79, 0.102, 0.094), c(0.6, 0.25, 0.22), muted),
        lowerTone = blend(c(0.98, 0.22, 0.204), c(0.74, 0.34, 0.3), muted);
    const stain = (tone: Color) => blend(tone, q.lipColor > 0 ? c(0.5, 0.045, 0.075) : skin, abs(q.lipColor) * (q.lipColor > 0 ? 0.9 : 0.62));
    const lineInk = blend(c(0.57, 0.105, 0.092), c(0.176, 0.014, 0.019), (q.lipLine + 1) * 0.5);
    function lipColumn(t: number) {
        const x = t * halfLip,
            a = abs(t);
        // A small pad remains at each corner, even on a very narrow mouth.
        const envelope = 0.075 + 0.925 * (1 - a * a);
        const peak = G(a - 0.22, 0.153);
        const arc = 0.75 * a ** 1.62 + 0.25 * a ** 4;
        const bend = (1.84 + 2.36 * q.smile) * arc + q.smileBias * t * (0.68 + 0.87 * a);
        const centre = mouthD + 0.26 * G(t, 0.185) - 0.075 * peak - bend;
        const halfGap =
            0.137 + 0.192 * G(a - 0.92, 0.11) + (0.265 + 0.19 * q.lipPart + 0.97 * max(0, q.lipPart) ** 2) * envelope ** 2;
        const bow = (0.81 + 0.74 * q.cupidBow) * peak - (0.28 + 0.31 * q.cupidBow) * G(t, 0.13);
        const top = (2.97 + bow) * (1 + 0.44 * q.upperLip) * envelope ** 1.52;
        const bottom = (4.86 - 0.22 * G(t, 0.16)) * (1 + 0.41 * q.lowerLip) * (0.075 + 0.925 * (1 - a ** 2.62)) ** 2.1;
        return { x, centre, halfGap, top, bottom, envelope };
    }
    // Sample the actual triangles of the deformed skin. The continuous
    // design surface alone can leave a visible gap in a side view.
    function skinDepth(x: number, y: number) {
        const j = skinRows.findIndex((row) => row[0][1] <= y);
        const a = skinRows[j - 1],
            b = skinRows[j];
        const v = (y - a[0][1]) / (b[0][1] - a[0][1]);
        const between = (p: Vec3, q: Vec3, k: number) => p[k] + (q[k] - p[k]) * v;
        const i = a.findIndex((p, i) => between(p, b[i], 0) >= x);
        const z = (p: Vec3, q: Vec3) => {
            const mid = between(p, q, 0),
                depth = between(p, q, 2);
            const edge = x < mid ? i - 1 : i;
            const span = between(a[edge], b[edge], 0) - mid;
            return span ? depth + ((x - mid) / span) * (between(a[edge], b[edge], 2) - depth) : depth;
        };
        // Authoring and export may use different diagonals.
        return max(z(a[i - 1], b[i]), z(a[i], b[i - 1]));
    }
    function lipPoint(t: number, row: number) {
        const { x, centre, halfGap, top, bottom, envelope } = lipColumn(t);
        // A person's lips are a volume, fullest in the middle: realism gives the drawn strip that body.
        const fullness = envelope * (1 + 0.56 * q.lipDepth) * (1 - G(1 - abs(t), 0.069)) * (1 + real * 0.9 * (1 - abs(t) ** 2));
        let d, relief;
        if (row < upperRows || row > lastSeam) {
            const upper = row < upperRows;
            const w = upper ? 1 - row / upperRows : (row - lastSeam) / lowerRows;
            d = centre + (upper ? -halfGap - w * top : halfGap + w * bottom);
            const roll = (upper ? 0.74 : 0.89) * sin(Math.PI * w) * (1 - w * w);
            relief = fullness * (0.56 * (1 - w) ** 2 * (1 + 2 * w) + roll);
        } else {
            const w = (2 * (row - upperRows)) / seamRows - 1;
            d = centre + w * halfGap;
            relief = fullness * (0.56 - (0.14 + 0.17 * max(0, q.lipPart)) * (1 - w * w));
        }
        const [px, py] = project(x, d);
        return positions.push([px, py, skinDepth(px, py) + (0.024 + relief) * unit]) - 1;
    }
    function lipPaint(t: number, row: number): [string, Color] {
        const { x, centre, halfGap, top, bottom } = lipColumn(t);
        const a = abs(t);
        const end = clamp01((a - 0.93 + 0.033 * softness) / (0.05 + 0.033 * softness));
        if (row > upperRows && row < lastSeam) {
            const w = (2 * (row - upperRows)) / seamRows - 1;
            const gleam = G(t + 0.024, 0.18) * (0.35 + 0.08 * q.lipGloss);
            const line = blend(lineInk, c(0.92, 0.228, 0.175), gleam + 0.17 * q.smileBias * t);
            const ink = blend(line, stain(w < 0 ? upperTone : lowerTone), 0.32 * w * w);
            return ['mouth', blend(ink, complexion(x, centre), end ** 2)];
        }
        const upper = row < upperRows;
        const w = upper ? 1 - row / upperRows : (row - lastSeam) / lowerRows;
        const d = centre + (upper ? -halfGap - w * top : halfGap + w * bottom);
        // Fade the red into the actual surrounding complexion, including the
        // warm skin beneath the lower lip. A broader fade makes a softer edge.
        const fade = clamp01(1 - (1 - w) / (0.15 + 0.47 * softness));
        const edge = fade * fade * (3 - 2 * fade);
        const ink = stain(upper ? upperTone : lowerTone);
        const fold = (upper ? 0.43 : 0.35) * G(w, 0.28) + 0.39 * G(a - 0.9, 0.094) * G(w, 0.65);
        let tone = blend(ink, lineInk, fold);
        const gleam = G(t - 0.16, 0.25) * G(w - 0.315, 0.177);
        if (!upper) tone = blend(tone, c(1, 0.76, 0.687), (0.33 + 0.33 * q.lipGloss) * gleam);
        const base = complexion(x, d);
        const skinMix = edge + 0.15 * a * a + end ** 2;
        const tag = !upper && gleam > 0.39 ? 'lipLight' : 'lips';
        return [tag, blend(tone, base, skinMix)];
    }
    let previous: number[] | undefined;
    for (let j = 0; j <= lastSeam + lowerRows; j++) {
        const row = Array.from({ length: across + 1 }, (_, i) => lipPoint((2 * i) / across - 1, j));
        if (previous)
            for (let i = 0; i < across; i++) {
                const [tag, tone] = lipPaint((2 * i + 1) / across - 1, j - 0.5);
                f([previous[i], row[i], row[i + 1], previous[i + 1]], tag, wetted(tone, tag === 'lipLight' ? 0.75 : tag === 'mouth' ? 0.4 : 0.6));
            }
        previous = row;
    }
    for (const face of faces)
        if (face.tag.endsWith('eyeball')) face.cornerUvs = face.v.map((i) => ballUv.get(i) ?? [0.5, 0.5]);
    const mesh = { positions, faces };
    if (q.faceSoftness !== 0) softenFeatures(mesh, [ox, oy, oz], unit, q.faceSoftness);
    return mesh;
}

/** Blend the local relief normals towards a broad facial plane in the central
 * part of the face. Positions, the profile and the edge of the jaw stay put. */
function softenFeatures(mesh: PolyMesh, origin: Vec3, unit: number, amount: number) {
    const [ox, oy, oz] = origin;
    const normals: Vec3[] = mesh.positions.map(() => [0, 0, 0]);
    for (const face of mesh.faces) {
        const n = scale(faceNormal(mesh, face), faceArea(mesh, face));
        for (const i of face.v) normals[i] = add(normals[i], n);
    }
    const influence = mesh.positions.map(([x, y, z], i) => {
        const dx = (x - ox) / unit,
            dy = (y - oy) / unit;
        const nose = G(dx, 16) * G(dy + 12, 20);
        const orbit = G(abs(dx) - 18, 15) * G(dy + 1, 12);
        const lips = G(dx, 24) * G(dy + 31, 12);
        const normal = normalize(normals[i]);
        const weight = amount * max(nose, orbit, lips) * clamp01(((z - oz) / unit + 20) / 10)
            * clamp01((normal[2] - 0.05) / 0.2);
        if (weight === 0) return normal;
        const proxy = normalize([dx / 41, (dy + 7) / 83 + 0.13 * G(dx, 4) * G(dy + 9, 8), 1]);
        return normalize(add(scale(normal, 1 - weight), scale(proxy, weight)));
    });
    // Fade the effect per vertex. A depth cutoff per face switches both the
    // normal and the preview lighting model along a jagged line at the jaw.
    for (const face of mesh.faces) face.cornerNormals = face.v.map((i) => influence[i]);
}
