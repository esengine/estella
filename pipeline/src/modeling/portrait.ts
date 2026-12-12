// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** A stylised head, drawn around the bridge of the nose. The eyelids, eye paint,
 * lashes and lips follow the same curved facial surface as the controls change. */
import { MAX_FACES } from './modelOps';
import type { Face, PolyMesh, Vec3 } from './polyMesh';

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
};

export type PortraitParams = Partial<typeof portraitDefaults> & {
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
const clamp = (t: number) => min(1, max(0, t));
const c = (r: number, g: number, b: number): Color => [r, g, b, 1];
function blend(a: Color, b: Color, t: number): Color {
    const k = clamp(t);
    return c(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
}
// Vertical station, half breadth, ear plane, front and rear depths, bridge relief and spread.
// The drawing's crown is at station 29, the eyes at 98.13 and the chin at 148.6.
const guide = [
    [29, 0, 751, 751, 751, 0, 6],
    [30, 10, 751, 764, 739, 0, 6],
    [33, 19, 751, 777, 728, 0, 6],
    [39, 29.5, 752, 792, 715, 0, 6],
    [48, 38.5, 753, 804, 703, 0, 6],
    [60, 44.5, 754, 813, 695, 0, 6],
    [74, 46.4, 755, 816, 692, 0, 6],
    [84, 44.8, 756, 816.3, 693, 0, 6],
    [89, 43.8, 757, 815.8, 694, 0.6, 7],
    [95, 42.35, 758, 815, 696, 1.7, 6.3],
    [100, 41.6, 759, 814.7, 698, 3.7, 5.7],
    [105, 40.7, 760, 815.4, 702, 6.25, 5],
    [110, 40.22, 761, 816.35, 706, 9.7, 4.55],
    [113, 39.66, 762, 817, 710, 10.78, 5.18],
    [115, 39.16, 763, 817.5, 713, 9.43, 5.14],
    [117, 38.4, 764, 817.95, 716, 7.21, 4.78],
    [119, 37.68, 765, 818.3, 720, 4.25, 4.38],
    [121, 36.7, 766, 818.52, 724, 2.14, 4.45],
    [124, 34.56, 767, 818.75, 730, 0.55, 4.3],
    [128, 31.91, 769, 818.52, 738, 0, 4.3],
    [132, 28.27, 772, 817.98, 745, 0, 4.3],
    [136, 23.69, 776.4, 817.19, 752, 0, 4.3],
    [140, 18.55, 783, 816.24, 762, 0, 4],
    [144, 12.71, 792, 815.3, 775, 0, 4],
    [146.5, 8.6, 799, 813.55, 788, 0, 4],
    [148, 5.1, 804, 809.95, 797, 0, 4],
    [148.6, 0, 805, 805, 805, 0, 4],
];
export function buildPortrait(p: PortraitParams = {}): PolyMesh {
    const issue = checkPortrait(p);
    if (issue) throw new Error(issue);
    const q = { ...portraitDefaults, ...p };
    const [ox, oy, oz] = p.at ?? [0, 0, 0];
    const unit = (p.height ?? 0.21) / 119.6;
    const skin = p.skin ? c(p.skin[0]!, p.skin[1]!, p.skin[2]!) : c(1, 0.708, 0.584);
    function section(d: number) {
        let i = 0;
        while (i + 2 < guide.length && guide[i + 1][0] < d) i++;
        const A = guide[max(0, i - 1)],
            B = guide[i],
            C = guide[i + 1],
            D = guide[min(i + 2, guide.length - 1)];
        const h = C[0] - B[0],
            t = (d - B[0]) / h,
            a = t * t * (3 - 2 * t);
        return B.map(
            (b, k) =>
                b +
                (C[k] - b) * a +
                t * (1 - t) * h * (((1 - t) * (C[k] - A[k])) / (C[0] - A[0]) - (t * (D[k] - b)) / (D[0] - B[0])),
        );
    }
    function front(x: number, d: number, sec = section(d)) {
        x = abs(x);
        const [, w, side, anterior, , bridge, spread] = sec,
            p = min(1, x / w);
        const sphere = side + (anterior - side) * sqrt(max(0, 1 - p ** (2.32 + 0.19 * G(d - 117, 23))));
        const lids = -2.13 * G(x - 17, 13.3) * G(d - 97, 6.95) + 0.48 * G(x - 18, 13) * G(d - 88, 4);
        const cheeks = (2.07 + 1.9 * q.cheeks) * G(x - 22, 11) * G(d - 108, 10) - 0.33 * G(x - 22, 10) * G(d - 122, 9);
        const nose = (1 + q.nose * 0.4) * bridge * G(x, spread + 0.62) + 0.92 * G(x - 4.9, 2.09) * G(d - 116.95, 2.28);
        const mouth =
            1.03 * G(x, 11) * G(d - 128, 5.96) + 0.4 * G(x - 1.95, 1.6) * G(d - 123, 2) - 0.15 * G(x, 5.8) * G(d - 136, 2.6);
        return sphere + (lids + cheeks + nose + mouth) * min(1, (1 - p) * 6);
    }
    function complexion(x: number, d: number) {
        const cheek = 0.355 * G(x - 24, 12.6) * G(d - 108.17, 7.76);
        const shade = 0.37 * G(d - 95, 7.6) * G(x - 20, 12.4);
        const tint =
            0.49 * G(x, 6.6) * G(d - 116, 4.2) +
            0.24 * G(x - 5.3, 1.41) * G(d - 116.5, 2.54) +
            0.32 * G(x, 9) * G(d - 129, 4);
        const rosy = blend(skin, c(0.94, 0.23, 0.254), cheek * (1 + q.blush) + shade + tint);
        const socket = 0.48 * G(x - 20, 13) * G(d - 93, 4.45) + 0.095 * G(x - 26, 17) * G(d - 84, 14);
        const shaded = blend(rosy, c(0.29, 0.067, 0.048), socket + 0.32 * G(d - 54, 10) * G(x, 36));
        return blend(shaded, c(1, 0.92, 0.84), 0.56 * G(x, 1.65) * G(d - 113, 1.52));
    }

    const positions: Vec3[] = [],
        faces: Face[] = [];
    const centerDepth = front(0, 98.13);
    const v = (x: number, d: number, s: number) => {
        const width = 1 + (0.138 * q.cheeks * G(d - 114, 19) + 0.171 * q.jaw * G(d - 129, 15)) * (1 - G(x, 16));
        const down = d + q.chin * 4.2 * clamp((d - 130) / 18.6) ** 1.45;
        return positions.push([ox + x * width * unit, oy + (98.13 - down) * unit, oz + (s - centerDepth) * unit]) - 1;
    };
    function f(ids: number[], tag: string, color: Color, rev = false) {
        const smoothColor = tag === 'face' || tag === 'ear' || tag === 'eyelid' || tag === 'lips' || tag === 'brow';
        faces.push({ v: rev ? ids.reverse() : ids, tag: p.tag ? p.tag + '.' + tag : tag, color, smooth: true, smoothColor });
    }
    function rings(A: number[], B: number[], tag: string, col: Color | ((i: number) => Color), reverse = false) {
        for (let i = 0; i < A.length; i++) {
            const n = (i + 1) % A.length;
            f([A[i], B[i], B[n], A[n]], tag, typeof col === 'function' ? col(i) : col, reverse);
        }
    }
    const levels = [
        29.5, 30, 31, 32, 34, 36, 39, 42, 46, 51, 56, 61, 66, 71, 75, 79, 82, 84, 86, 88, 90, 92, 94, 96, 98, 100, 102, 104,
        106, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 124, 125, 126, 127, 128, 129, 130,
        131, 132, 133, 134, 135, 136, 138, 140, 142, 144, 145, 146, 147, 148, 148.4,
    ];
    const sides = 28,
        nape = 20,
        N = 2 * sides + nape;
    let prev: number[] | undefined,
        prevD = 0;
    for (const d of levels) {
        const sec = section(d),
            [, w, s, , back] = sec;
        const row: number[] = [];
        for (let i = 0; i < N; i++) {
            if (i <= 2 * sides) {
                const a = (i - sides) / sides,
                    phi = a * 0.59 + 0.41 * a * abs(a);
                const x = w * sin((phi * Math.PI) / 2);
                row.push(v(x, d, front(x, d, sec)));
            } else {
                const a = ((i - 2 * sides) / nape) * Math.PI;
                row.push(v(w * cos(a), d, s + (back - s) * sin(a)));
            }
        }
        if (prev)
            rings(prev, row, 'face', (i) =>
                i >= sides * 2
                    ? skin
                    : complexion(
                          abs((positions[row[i]][0] + positions[row[i + 1]][0] - 2 * ox) / (2 * unit)),
                          (d + prevD) / 2,
                      ),
            );
        else {
            const top = v(0, 29, 751);
            for (let i = 0; i < N; i++) f([top, row[i], row[(i + 1) % N]], 'face', skin);
        }
        prev = row;
        prevD = d;
    }
    const chin = v(0, 148.6, 805);
    for (let i = 0; i < N; i++) f([chin, prev![(i + 1) % N], prev![i]], 'face', skin);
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
        const centerX = 17.22 + q.eyeSpacing * 2.25,
            centerD = 97.64,
            span = 18.85 * (1 + 0.17 * q.eyeWidth),
            inner = centerX - span * 0.486;
        function lid(u: number, upper: boolean) {
            const h = sin(Math.PI * u) ** 0.65 * (1 + 0.32 * q.eyeHeight);
            const edge = 99.78 - 2.76 * u + 0.74 * u ** 6 - 2.35 * q.eyeTilt * (u - 0.5);
            return edge + (upper ? -3.86 * (0.93 + 0.15 * u) : 3.64 * (1.04 - 0.08 * u)) * h;
        }
        function eyeDepth(x: number, d: number) {
            const q = (x - inner) / span;
            return front(x, d) + 0.24 + max(0, sin(Math.PI * q)) * (1.08 - 0.025 * (d - 98) ** 2);
        }
        function ray(i: number) {
            const q = i / countEye,
                u = abs(1 - 2 * q);
            const dx = inner + span * u - centerX,
                dy = lid(u, q < 0.5) - centerD,
                r = hypot(dx, dy);
            return { dx: dx / r, dy: dy / r, r };
        }
        const hue = p.irisColor ? c(p.irisColor[0]!, p.irisColor[1]!, p.irisColor[2]!) : c(0.047, 0.56, 0.625);
        const deep = blend(c(0.004, 0.008, 0.019), hue, 0.017 + 0.014 * q.irisTone),
            sea = blend(deep, hue, 0.355 + 0.21 * q.irisTone);
        const aqua = blend(deep, hue, 0.81 + 0.19 * q.irisTone),
            sun = blend(aqua, c(0.74, 0.986, 0.961), 0.24 + 0.14 * q.irisTone);
        const irisRadius = 4.89 * (1 + 0.21 * q.iris);
        const pupil = v(side * centerX, centerD, eyeDepth(centerX, centerD));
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
                row.push(v(x * side, d, eyeDepth(x, d)));
                const k = 0.5 - 0.5 * sin(a),
                    spark = 0.16 * sin(31 * a) + 0.07 * sin(17 * a + 0.2) + 0.045 * cos(9 * a);
                const fiber = blend(deep, blend(sea, aqua, k + 0.09), k + 0.08 + spark * 0.33);
                const innerRing = blend(fiber, sun, (0.63 + spark) * k);
                const rim = blend(deep, sea, 0.76 * k);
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
                    c(0.946, 0.876, 0.817),
                    c(0.36, 0.238, 0.25),
                    0.81 * G(d - lid(u, true), 3.07) + 0.39 * ((x - 18) / 10) ** 2,
                );
                tones.push(pigment ?? (r < irisRadius ? rim : white));
            }
            if (last) rings(last, row, 'eyes', (i) => tones[i], side < 0);
            else for (let i = 0; i < countEye; i++) f([pupil, row[i], row[(i + 1) % countEye]], 'eyes', tones[i], side < 0);
            last = row;
        }
        const gloss = (x: number, d: number) => eyeDepth(x, d) + 0.23;
        spot('catchlight', centerX - 1.82 * side, 96.5, 1.02, 0.94, gloss, c(0.998, 0.992, 1), side, 14);
        spot('catchlight', centerX - 2.87 * side, 97.82, 0.24, 0.23, gloss, c(0.87, 0.96, 1), side, 9);
        spot('catchlight', centerX + 1.96 * side, 99.72, 0.32, 0.31, gloss, c(0.91, 0.98, 1), side, 8);
        for (const upper of [true, false]) {
            const sign = upper ? -1 : 1;
            function margin(u: number) {
                const x = inner + span * u,
                    h = 0.035 + 0.965 * sin(Math.PI * u) ** 0.68;
                return [x, lid(u, upper), h];
            }
            // Spread the eyelid planes into the brow bone and cheek with a soft eased fold.
            panel(
                'eyelid',
                36,
                6,
                (u, w) => {
                    const [x, b, h] = margin(u),
                        d = b + sign * w * (0.75 + h * (upper ? 3.65 : 3.33));
                    const z = (eyeDepth(x, b) - front(x, b)) * (1 - w * w * (3 - 2 * w));
                    return [
                        x,
                        d,
                        front(x, d) + z + 0.06 * cos(Math.PI * w) + 0.1 * sin(2 * Math.PI * w) * h * (upper ? 1 : 0.09),
                    ];
                },
                (u, w) => {
                    const [x, b, h] = margin(u),
                        base = complexion(x, b + (upper ? -3.7 : 3.3) * w * h);
                    return blend(base, c(0.36, 0.087, 0.054), (upper ? 0.58 : 0.25) * G(w, 0.62) * (0.64 + 0.36 * h));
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
                        d = b + sign * (w - 0.32) * h * (upper ? 0.83 + 1.73 * u : 0.23 + 0.31 * u);
                    return [x, d, eyeDepth(x, b) + 0.234 + 0.06 * sin(Math.PI * w) * h];
                },
                (u, w) =>
                    upper
                        ? blend(lash, c(0.32, 0.085, 0.065), 0.64 * G(u, 0.15) + 0.12 * w)
                        : blend(c(0.64, 0.297, 0.255), c(0.22, 0.07, 0.075), u ** 4),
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
                    y = lid(0.88, true) + 1.83 * u - 2.31 * u ** 3;
                return [
                    x,
                    y + (w - 0.33) * (1.63 - 0.56 * u) * (1 - u * 0.99),
                    eyeDepth(inner + span - 2.5, 0.5 + y) + 1.35 * u,
                ];
            },
            lash,
            side,
        );
        for (const [i, q] of [0.675, 0.739, 0.794, 0.84, 0.88, 0.913, 0.949].entries()) {
            const x = inner + q * span,
                d = lid(q, true),
                base = eyeDepth(x, d) + 0.32;
            panel(
                'lash',
                5,
                1,
                (u, w) => [
                    x + (0.67 + 0.36 * i) * u,
                    d - (1.78 + 0.86 * sin(3.2 * i) + 0.12 * i) * u ** 1.44 - 0.61 * (1 - u * 0.95) * (1 - w),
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
                        3.12 * sin(Math.PI * u) -
                        0.44 * u +
                        (w - 0.5) * (0.09 + 2.53 * sin(u * Math.PI) ** 0.61 * (1.28 - 0.74 * u));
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
            1,
            (u, w) => {
                const x = 2.78 + 2.41 * u,
                    d = 118.39 - 0.43 * sin(u * Math.PI) - 0.81 * u + 0.78 * w * (0.068 + sin(Math.PI * u));
                return [x, d, front(x, d) + 0.22];
            },
            (u) => blend(c(0.49, 0.127, 0.112), skin, 0.51 * abs(2 * u - 1)),
            side,
        );
    }
    // Slightly parted lips. The bow and the two lobes of the lower lip
    // follow the upper and lower profile contours independently.
    function lip(u: number) {
        const x = (11.65 + 2.7 * q.mouthWidth) * (2 * u - 1),
            a = abs(2 * u - 1),
            r = max(0.023, 1 - a * a);
        const line = 128.88 - 0.16 * G(x, 1.94) + 0.16 * G(abs(x) - 3, 1.2) - (2.04 + 2.82 * q.smile) * a ** 2.27;
        return [x, r, line, 0.13 + 0.26 * r ** 2.22];
    }
    panel(
        'mouth',
        34,
        2,
        (u, w) => {
            const [x, r, line, gap] = lip(u),
                d = line + (w - 0.5) * gap * 2.21;
            return [x, d, front(x, d) + 0.285 + r * 0.5];
        },
        (u, w) => blend(c(0.282, 0.036, 0.042), c(0.954, 0.337, 0.272), (0.28 - 0.14 * w) * G((u - 0.5) ** 2, 0.028)),
    );
    function lipPos(u: number, w: number, sign: number): Vec3 {
        const [x, r, line, gap] = lip(u);
        const lobes = G(abs(x) - 2.23, 1.7);
        const height = sign < 0 ? 2.21 + 0.92 * lobes - 0.26 * G(x, 1.26) : 3.74 + 0.35 * lobes;
        const d = line + sign * (gap + w * height * r ** 1.14);
        const rise = (0.267 + r * 0.53) * (1 - w) + r * (sign < 0 ? 0.52 : 0.57) * sin(Math.PI * w);
        return [x, d, front(x, d) + rise + 0.118];
    }
    for (const sign of [-1, 1]) {
        panel(
            'lips',
            34,
            6,
            (u, w) => lipPos(u, w, sign),
            (u, w) => {
                const a = 2 * abs(u - 0.5);
                const tint = sign < 0 ? c(0.73, 0.101, 0.102) : c(0.978, 0.207, 0.202);
                const stain = blend(tint, q.lipColor > 0 ? c(0.55, 0.029, 0.086) : skin, abs(q.lipColor) * 0.65);
                const color = blend(stain, skin, w ** 3 * 0.8 + 0.24 * a);
                return blend(color, c(0.36, 0.054, 0.061), (0.12 + 0.23 * a) * G(w, 0.2));
            },
            1,
            sign > 0,
        );
    }
    for (const x0 of [-2.34, -0.92, 1.23]) {
        panel(
            'lipLight',
            6,
            1,
            (u, w) => {
                const q = (x0 + (u - 0.5) * (x0 < 0 ? 0.82 : 1.55)) / 23.3 + 0.5;
                const [x, d, z] = lipPos(q, 0.48 + 0.14 * (w - 0.5) * (0.15 + sin(Math.PI * u)), 1);
                return [x, d, z + 0.075];
            },
            c(1, 0.508, 0.457),
        );
    }
    return { positions, faces };
}
