// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  cloth.ts — the `cloth` step: clothes cut as flat panels, sewn, and let fall onto the body they are for.
 *
 *        A loose garment is not a shell stood off a body: its folds, its hang and the way one front lies over the other
 *        come from flat cloth meeting gravity. So this is made the way a garment is. Each panel is an outline in its
 *        own plane, stood in front of or behind the body; seams name the edges that are sewn; and the cloth is then let
 *        go, keeping every thread the length the flat panel gave it, pulled together along its seams, and kept outside
 *        whatever is already there.
 *
 *        The cloth is points joined by threads (position-based dynamics): quick, and it settles where it is told to
 *        stop. It does not push against itself. A panel on a higher `layer` is held a little further off the body, which
 *        is what keeps one front over the other where both lie on it.
 */
import { TriangleTree, trianglesOf } from './triangleTree';
import { selectFaces, type Face, type FaceSelector, type PolyMesh, type Vec3 } from './polyMesh';

export interface ClothPanel {
    name: string;
    /** The outline, in metres in the panel's own plane, [across, up], counter-clockwise seen from outside. */
    points: readonly (readonly [number, number])[];
    /** Where the plane's [0, 0] stands. */
    at: Vec3;
    /** The plane's across and up in the world. Default [1, 0, 0] and [0, 1, 0]: a panel in front of a body facing +z. */
    right?: Vec3;
    up?: Vec3;
    /** A panel behind the body: the same outline seen from the front, with its outside to the back. */
    back?: boolean;
    /** In place of a flat plane: the line the panel's `up` is laid along, from its bottom to its top, as a scarf over a shoulder. */
    along?: readonly Vec3[];
    /** How many cloths it lies outside of where they share the body. Default 0. */
    layer?: number;
}

/** A run of a panel's outline, from one of its points forward round to another. */
export interface SeamRun {
    panel: string;
    from: number;
    to: number;
}

export interface ClothSeam {
    a: SeamRun;
    b: SeamRun;
    /** Sewn end to start: `a`'s first point meets `b`'s last. */
    reverse?: boolean;
}

/** One stitch: a corner of one panel's outline held to a corner of another's, as the tip of a front is tied at the side. */
export interface ClothTack {
    a: { panel: string; point: number };
    b: { panel: string; point: number };
}

/** A drawstring or a belt: the cloth in a band is gathered, as by elastic, until what is inside it stops it. */
export interface ClothTie {
    /** A point on the band. */
    at: Vec3;
    /** The way the band is thin. Default [0, 1, 0]: a waist, an ankle. */
    axis?: Vec3;
    /** How thick the band is. Default 0.04. */
    width?: number;
    /** Only cloth this near `at`, measured in the plane its panel was drawn in: a cuff on one arm. Default all of the band. */
    radius?: number;
    /** What the band is drawn in to, as a share of the cloth there: 0.5 gathers it to half. Default 0.5. */
    tight?: number;
}

export interface ClothParams {
    panels: readonly ClothPanel[];
    seams?: readonly ClothSeam[];
    tacks?: readonly ClothTack[];
    ties?: readonly ClothTie[];
    /** What it falls onto. Default everything there. */
    over?: FaceSelector;
    /** How far apart its points are. Default 0.02; finer shows smaller folds and takes longer. */
    cell?: number;
    /** How long it is left to fall. Default 300. */
    steps?: number;
    /** How far it keeps off what it lies on. Default 0.005. */
    gap?: number;
    /** How easily it bends, 0..1: 0 is stiff as card, 1 is silk. Default 0.7. */
    soft?: number;
    /** How much it grips what it lies on, 0..1. Default 0.5. */
    grip?: number;
    /** The cloth's thickness: its inside is that far in. Default 0.002. */
    thickness?: number;
    color?: readonly number[];
    tag?: string;
}

const MAX_POINTS = 60000;

function insideOutline(outline: readonly (readonly [number, number])[], x: number, y: number): boolean {
    let inside = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        const [xi, yi] = outline[i]!, [xj, yj] = outline[j]!;
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

function distanceToOutline(outline: readonly (readonly [number, number])[], x: number, y: number): number {
    let best = Infinity;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        const [ax, ay] = outline[j]!, [bx, by] = outline[i]!;
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
    }
    return best;
}

/**
 * Delaunay triangles over points in a plane (Bowyer-Watson, swept across x so a finished triangle is not looked at
 * again). Returns corner indices, three per triangle, counter-clockwise.
 */
export function triangulatePoints(points: Float64Array): number[] {
    const n = points.length / 2;
    if (n < 3) return [];
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => points[a * 2]! - points[b * 2]! || points[a * 2 + 1]! - points[b * 2 + 1]!);
    let lox = Infinity, loy = Infinity, hix = -Infinity, hiy = -Infinity;
    for (let i = 0; i < n; i++) {
        lox = Math.min(lox, points[i * 2]!); hix = Math.max(hix, points[i * 2]!);
        loy = Math.min(loy, points[i * 2 + 1]!); hiy = Math.max(hiy, points[i * 2 + 1]!);
    }
    const span = Math.max(hix - lox, hiy - loy) || 1;
    const mx = (lox + hix) / 2, my = (loy + hiy) / 2;
    // Three points far outside, which every real point is inside of.
    const all = new Float64Array(points.length + 6);
    all.set(points);
    all.set([mx - 20 * span, my - span, mx + 20 * span, my - span, mx, my + 20 * span], points.length);
    interface Tri { a: number; b: number; c: number; x: number; y: number; r2: number }
    const circle = (a: number, b: number, c: number): Tri => {
        const ax = all[a * 2]!, ay = all[a * 2 + 1]!, bx = all[b * 2]! - ax, by = all[b * 2 + 1]! - ay, cx = all[c * 2]! - ax, cy = all[c * 2 + 1]! - ay;
        const d = 2 * (bx * cy - by * cx);
        const ux = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d;
        const uy = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d;
        return { a, b, c, x: ax + ux, y: ay + uy, r2: ux * ux + uy * uy };
    };
    let open: Tri[] = [circle(n, n + 1, n + 2)];
    const done: Tri[] = [];
    const edges = new Map<number, [number, number]>();
    for (const p of order) {
        const px = all[p * 2]!, py = all[p * 2 + 1]!;
        edges.clear();
        const kept: Tri[] = [];
        for (const t of open) {
            const dx = px - t.x;
            // The sweep has passed this circle: no later point can be inside it.
            if (dx > 0 && dx * dx > t.r2) { done.push(t); continue; }
            const dy = py - t.y;
            if (dx * dx + dy * dy > t.r2) { kept.push(t); continue; }
            for (const [u, v] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as const) {
                const key = u < v ? u * (n + 3) + v : v * (n + 3) + u;
                // An edge two removed triangles share is inside the hole, and goes.
                if (edges.has(key)) edges.delete(key); else edges.set(key, [u, v]);
            }
        }
        for (const [u, v] of edges.values()) kept.push(circle(u, v, p));
        open = kept;
    }
    const out: number[] = [];
    for (const t of [...done, ...open]) {
        if (t.a >= n || t.b >= n || t.c >= n) continue;
        const cross = (all[t.b * 2]! - all[t.a * 2]!) * (all[t.c * 2 + 1]! - all[t.a * 2 + 1]!) - (all[t.b * 2 + 1]! - all[t.a * 2 + 1]!) * (all[t.c * 2]! - all[t.a * 2]!);
        if (cross > 0) out.push(t.a, t.b, t.c); else if (cross < 0) out.push(t.a, t.c, t.b);
    }
    return out;
}

interface PanelMesh {
    /** [across, up] of each point in the panel's plane. */
    flat: Float64Array;
    triangles: number[];
    /** The points along each seam run of this panel, by the seam's place in `seams` and which side of it. */
    runs: Map<string, number[]>;
    /** The point each corner of the outline became. */
    corners: Map<number, number>;
}

/** The points of a run of the outline: `count` + 1 of them, evenly spaced along it. */
function alongRun(outline: readonly (readonly [number, number])[], from: number, to: number, count: number): [number, number][] {
    const corners: (readonly [number, number])[] = [];
    for (let i = from; ; i = (i + 1) % outline.length) { corners.push(outline[i]!); if (i === to) break; }
    const lengths = [0];
    for (let i = 1; i < corners.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(corners[i]![0] - corners[i - 1]![0], corners[i]![1] - corners[i - 1]![1]));
    const total = lengths[lengths.length - 1]!;
    const out: [number, number][] = [];
    let seg = 1;
    for (let k = 0; k <= count; k++) {
        const want = (total * k) / count;
        while (seg < corners.length - 1 && lengths[seg]! < want) seg++;
        const span = lengths[seg]! - lengths[seg - 1]!;
        const t = span > 0 ? (want - lengths[seg - 1]!) / span : 0;
        out.push([corners[seg - 1]![0] + (corners[seg]![0] - corners[seg - 1]![0]) * t, corners[seg - 1]![1] + (corners[seg]![1] - corners[seg - 1]![1]) * t]);
    }
    return out;
}

function runLength(outline: readonly (readonly [number, number])[], from: number, to: number): number {
    let total = 0;
    for (let i = from; i !== to; i = (i + 1) % outline.length) {
        const a = outline[i]!, b = outline[(i + 1) % outline.length]!;
        total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return total;
}

/** A panel as points and triangles: its outline at `cell` apart, a seam's run at the count the seam gives it, and a grid inside. */
function meshPanel(panel: ClothPanel, cell: number, sewn: readonly { key: string; from: number; to: number; count: number }[]): PanelMesh {
    const outline = panel.points;
    const n = outline.length;
    const startsAt = new Map(sewn.map((s) => [s.from, s]));
    const covered = new Set<number>();
    for (const s of sewn) {
        for (let i = s.from; i !== s.to; i = (i + 1) % n) {
            if (covered.has(i)) throw new Error(`panel "${panel.name}": two seams take the edge from point ${i}`);
            covered.add(i);
        }
    }
    const flat: number[] = [];
    const runs = new Map<string, number[]>();
    const cornerAt = new Map<number, number>();
    const boundary: [number, number][] = [];
    const push = (p: readonly [number, number]): number => { flat.push(p[0], p[1]); boundary.push([p[0], p[1]]); return flat.length / 2 - 1; };
    const corner = (i: number): number => {
        let at = cornerAt.get(i);
        if (at === undefined) cornerAt.set(i, at = push(outline[i]!));
        return at;
    };
    // Start where no seam is under way, so each run is walked whole.
    let first = 0;
    while (first < n && covered.has((first - 1 + n) % n)) first++;
    if (first === n) first = sewn[0]!.from;
    for (let walked = 0, i = first; walked < n;) {
        const seam = startsAt.get(i);
        if (seam) {
            const points = alongRun(outline, seam.from, seam.to, seam.count);
            const ids = [corner(seam.from)];
            for (let k = 1; k < points.length - 1; k++) ids.push(push(points[k]!));
            ids.push(corner(seam.to));
            runs.set(seam.key, ids);
            const edgesInRun = (seam.to - seam.from + n) % n || n;
            walked += edgesInRun;
            i = seam.to;
            continue;
        }
        const next = (i + 1) % n;
        const points = alongRun(outline, i, next, Math.max(1, Math.round(Math.hypot(outline[next]![0] - outline[i]![0], outline[next]![1] - outline[i]![1]) / cell)));
        corner(i);
        for (let k = 1; k < points.length - 1; k++) push(points[k]!);
        corner(next);
        walked++;
        i = next;
    }
    // A corner in the middle of a seam's run was spaced out with the rest of it: the point nearest stands for it.
    for (let i = 0; i < n; i++) {
        if (cornerAt.has(i)) continue;
        let best = 0;
        for (let k = 1; k < boundary.length; k++) if (Math.hypot(boundary[k]![0] - outline[i]![0], boundary[k]![1] - outline[i]![1]) < Math.hypot(boundary[best]![0] - outline[i]![0], boundary[best]![1] - outline[i]![1])) best = k;
        cornerAt.set(i, best);
    }
    // Inside, rows offset by half a step: every thread is about the same length whichever way it runs.
    let lox = Infinity, loy = Infinity, hix = -Infinity, hiy = -Infinity;
    for (const [x, y] of outline) { lox = Math.min(lox, x); hix = Math.max(hix, x); loy = Math.min(loy, y); hiy = Math.max(hiy, y); }
    const rise = cell * Math.sqrt(3) / 2;
    for (let row = 0, y = loy + rise / 2; y < hiy; y += rise, row++) {
        for (let x = lox + (row % 2 ? cell / 2 : 0) + cell * 0.25; x < hix; x += cell) {
            if (insideOutline(boundary, x, y) && distanceToOutline(boundary, x, y) > cell * 0.55) flat.push(x, y);
        }
    }
    const points = Float64Array.from(flat);
    const triangles: number[] = [];
    const all = triangulatePoints(points);
    for (let t = 0; t < all.length; t += 3) {
        const [a, b, c] = [all[t]!, all[t + 1]!, all[t + 2]!];
        // The hull of the points covers every notch of the outline; a triangle lying in one is not cloth.
        if (insideOutline(boundary, (points[a * 2]! + points[b * 2]! + points[c * 2]!) / 3, (points[a * 2 + 1]! + points[b * 2 + 1]! + points[c * 2 + 1]!) / 3)) triangles.push(a, b, c);
    }
    if (triangles.length === 0) throw new Error(`panel "${panel.name}" has no area: its outline has to go round counter-clockwise, and be wider than \`cell\``);
    return { flat: points, triangles, runs, corners: cornerAt };
}

/** Where a place in the panel's plane starts in the world. */
function place(panel: ClothPanel, x: number, y: number, low: number, high: number): Vec3 {
    const right = panel.right ?? [1, 0, 0];
    if (panel.along) {
        const line = panel.along;
        const lengths = [0];
        for (let i = 1; i < line.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1], line[i]![2] - line[i - 1]![2]));
        const want = ((y - low) / (high - low || 1)) * lengths[lengths.length - 1]!;
        let seg = 1;
        while (seg < line.length - 1 && lengths[seg]! < want) seg++;
        const span = lengths[seg]! - lengths[seg - 1]!;
        const t = span > 0 ? (want - lengths[seg - 1]!) / span : 0;
        const a = line[seg - 1]!, b = line[seg]!;
        return [a[0] + (b[0] - a[0]) * t + right[0] * x, a[1] + (b[1] - a[1]) * t + right[1] * x, a[2] + (b[2] - a[2]) * t + right[2] * x];
    }
    const up = panel.up ?? [0, 1, 0];
    return [panel.at[0] + right[0] * x + up[0] * y, panel.at[1] + right[1] * x + up[1] * y, panel.at[2] + right[2] * x + up[2] * y];
}

/** The nearest point of triangle abc to p, written to @p out. */
function nearestOnTriangle(c: Float64Array, t: number, px: number, py: number, pz: number, out: Float64Array): void {
    const ax = c[t]!, ay = c[t + 1]!, az = c[t + 2]!, bx = c[t + 3]!, by = c[t + 4]!, bz = c[t + 5]!, cx = c[t + 6]!, cy = c[t + 7]!, cz = c[t + 8]!;
    const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return; }
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { out[0] = bx; out[1] = by; out[2] = bz; return; }
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); out[0] = ax + abx * v; out[1] = ay + aby * v; out[2] = az + abz * v; return; }
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) { out[0] = cx; out[1] = cy; out[2] = cz; return; }
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); out[0] = ax + acx * w; out[1] = ay + acy * w; out[2] = az + acz * w; return; }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); out[0] = bx + (cx - bx) * w; out[1] = by + (cy - by) * w; out[2] = bz + (cz - bz) * w; return; }
    const k = 1 / (va + vb + vc), v = vb * k, w = vc * k;
    out[0] = ax + abx * v + acx * w; out[1] = ay + aby * v + acy * w; out[2] = az + abz * v + acz * w;
}

/** How far a point is looked for round the cloth: past this, what is there is not in its way. */
const REACH = 0.045;
/** The furthest a point moves of itself in one step. */
const STRIDE = 0.005;
/** How far each step lets a point fall when nothing holds it. */
const FALL = 0.0007;

export function cloth(mesh: PolyMesh, p: ClothParams): PolyMesh {
    const cell = p.cell ?? 0.02;
    const steps = p.steps ?? 300;
    const gap = p.gap ?? 0.005;
    const soft = p.soft ?? 0.7;
    const grip = p.grip ?? 0.5;
    const thickness = p.thickness ?? 0.002;
    if (!(cell >= 0.004 && cell <= 0.2)) throw new Error(`cell ${cell} must be 0.004..0.2`);
    if (!Number.isInteger(steps) || steps < 1 || steps > 4000) throw new Error(`steps ${steps} must be a whole number, 1..4000`);
    if (!(gap >= 0)) throw new Error(`gap ${gap} must be 0 or more`);
    if (!(soft >= 0 && soft <= 1)) throw new Error(`soft ${soft} must be 0..1`);
    if (!(grip >= 0 && grip <= 1)) throw new Error(`grip ${grip} must be 0..1`);
    if (!(thickness > 0)) throw new Error(`thickness ${thickness} must be positive`);
    if (!Array.isArray(p.panels) || p.panels.length === 0) throw new Error('`panels` needs at least one');
    const byName = new Map<string, ClothPanel>();
    for (const panel of p.panels) {
        if (byName.has(panel.name)) throw new Error(`two panels are named "${panel.name}"`);
        if (panel.points.length < 3) throw new Error(`panel "${panel.name}" needs three points or more`);
        if (panel.along && panel.along.length < 2) throw new Error(`panel "${panel.name}": \`along\` needs two points or more`);
        byName.set(panel.name, panel);
    }
    // Each seam's two runs take the same number of points, so they meet one to one.
    const seams = p.seams ?? [];
    const sewnOn = new Map<string, { key: string; from: number; to: number; count: number }[]>(p.panels.map((q) => [q.name, []]));
    seams.forEach((seam, s) => {
        const lengths = ([seam.a, seam.b] as const).map((run, side) => {
            const panel = byName.get(run.panel);
            if (!panel) throw new Error(`seam ${s + 1} names panel "${run.panel}", which is not one of ${[...byName.keys()].join(', ')}`);
            for (const i of [run.from, run.to]) if (!Number.isInteger(i) || i < 0 || i >= panel.points.length) throw new Error(`seam ${s + 1}: panel "${run.panel}" has points 0..${panel.points.length - 1}, not ${i}`);
            if (run.from === run.to) throw new Error(`seam ${s + 1}: a run from point ${run.from} to itself has no length`);
            void side;
            return runLength(panel.points, run.from, run.to);
        });
        const count = Math.max(1, Math.round(Math.max(lengths[0]!, lengths[1]!) / cell));
        sewnOn.get(seam.a.panel)!.push({ key: `${s}a`, from: seam.a.from, to: seam.a.to, count });
        sewnOn.get(seam.b.panel)!.push({ key: `${s}b`, from: seam.b.from, to: seam.b.to, count });
    });

    // Every panel's points in one list.
    const meshes = p.panels.map((panel) => meshPanel(panel, cell, sewnOn.get(panel.name)!));
    const offset: number[] = [];
    let count = 0;
    for (const m of meshes) { offset.push(count); count += m.flat.length / 2; }
    if (count > MAX_POINTS) throw new Error(`${count} points is more cloth than is simulated at once (${MAX_POINTS}): use a larger \`cell\``);
    const x = new Float64Array(count * 3), before = new Float64Array(count * 3);
    const layerGap = new Float64Array(count);
    /** The way each point's panel was stood off the body: a tie's `radius` is measured across it, not along it. */
    const stood = new Float64Array(count * 3);
    const triangles: number[] = [];
    meshes.forEach((m, k) => {
        const panel = p.panels[k]!;
        let low = Infinity, high = -Infinity;
        for (const [, y] of panel.points) { low = Math.min(low, y); high = Math.max(high, y); }
        for (let i = 0; i < m.flat.length / 2; i++) {
            const at = place(panel, m.flat[i * 2]!, m.flat[i * 2 + 1]!, low, high);
            x.set(at, (offset[k]! + i) * 3);
            layerGap[offset[k]! + i] = gap + (panel.layer ?? 0) * (thickness + 0.004);
            if (!panel.along) {
                const r = panel.right ?? [1, 0, 0], u = panel.up ?? [0, 1, 0];
                const n = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]];
                const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
                stood.set([n[0]! / l, n[1]! / l, n[2]! / l], (offset[k]! + i) * 3);
            }
        }
        for (let t = 0; t < m.triangles.length; t += 3) {
            const [a, b, c] = [offset[k]! + m.triangles[t]!, offset[k]! + m.triangles[t + 1]!, offset[k]! + m.triangles[t + 2]!];
            // A back panel is the same outline seen from the front: turned over, its outside is to the back.
            if (panel.back) triangles.push(a, c, b); else triangles.push(a, b, c);
        }
    });
    before.set(x);

    // Threads: every edge at its flat length, and across every pair of triangles so it resists folding.
    const flatOf = (i: number): [number, number] => {
        let k = meshes.length - 1;
        while (offset[k]! > i) k--;
        return [meshes[k]!.flat[(i - offset[k]!) * 2]!, meshes[k]!.flat[(i - offset[k]!) * 2 + 1]!];
    };
    const flatDistance = (a: number, b: number): number => { const [p0, p1] = [flatOf(a), flatOf(b)]; return Math.hypot(p0[0] - p1[0], p0[1] - p1[1]); };
    const threads: number[] = [], threadLength: number[] = [];
    const folds: number[] = [], foldLength: number[] = [];
    const across = new Map<number, number>();
    for (let t = 0; t < triangles.length; t += 3) {
        for (let e = 0; e < 3; e++) {
            const a = triangles[t + e]!, b = triangles[t + (e + 1) % 3]!, c = triangles[t + (e + 2) % 3]!;
            const key = a < b ? a * count + b : b * count + a;
            const other = across.get(key);
            if (other === undefined) { across.set(key, c); threads.push(a, b); threadLength.push(flatDistance(a, b)); }
            else { folds.push(c, other); foldLength.push(flatDistance(c, other)); }
        }
    }
    const pairs: number[] = [];
    /** What each stitch belongs to, to say which seam did not close. */
    const stitchOf: string[] = [];
    seams.forEach((seam, s) => {
        const a = meshes[p.panels.findIndex((q) => q.name === seam.a.panel)]!.runs.get(`${s}a`)!.map((i) => i + offset[p.panels.findIndex((q) => q.name === seam.a.panel)]!);
        const b = meshes[p.panels.findIndex((q) => q.name === seam.b.panel)]!.runs.get(`${s}b`)!.map((i) => i + offset[p.panels.findIndex((q) => q.name === seam.b.panel)]!);
        if (seam.reverse) b.reverse();
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { pairs.push(a[i]!, b[i]!); stitchOf.push(`seam ${s + 1} (${seam.a.panel} ${seam.a.from}-${seam.a.to} to ${seam.b.panel} ${seam.b.from}-${seam.b.to})`); }
    });
    (p.tacks ?? []).forEach((tack, t) => {
        const ends = ([tack.a, tack.b] as const).map((end) => {
            const k = p.panels.findIndex((q) => q.name === end.panel);
            if (k < 0) throw new Error(`tack ${t + 1} names panel "${end.panel}", which is not one of ${[...byName.keys()].join(', ')}`);
            const at = meshes[k]!.corners.get(end.point);
            if (at === undefined) throw new Error(`tack ${t + 1}: panel "${end.panel}" has points 0..${p.panels[k]!.points.length - 1}, not ${end.point}`);
            return at + offset[k]!;
        });
        pairs.push(ends[0]!, ends[1]!);
        stitchOf.push(`tack ${t + 1} (${tack.a.panel} ${tack.a.point} to ${tack.b.panel} ${tack.b.point})`);
    });
    const apart = new Float64Array(pairs.length / 2);
    for (let i = 0; i < apart.length; i++) apart[i] = Math.hypot(x[pairs[i * 2]! * 3]! - x[pairs[i * 2 + 1]! * 3]!, x[pairs[i * 2]! * 3 + 1]! - x[pairs[i * 2 + 1]! * 3 + 1]!, x[pairs[i * 2]! * 3 + 2]! - x[pairs[i * 2 + 1]! * 3 + 2]!);

    // What it falls onto.
    const under = p.over === undefined ? mesh.faces.map((_, i) => i) : selectFaces(mesh, p.over);
    if (p.over !== undefined && under.length === 0) throw new Error(`\`over\` ${JSON.stringify(p.over)} matched no face`);
    const corners = trianglesOf({ positions: mesh.positions, faces: under.map((f) => mesh.faces[f]!).filter((f) => f.card === undefined) });
    const tree = corners.length > 0 ? new TriangleTree(corners) : null;
    const normals = new Float64Array(corners.length / 3);
    for (let t = 0; t < corners.length; t += 9) {
        const ux = corners[t + 3]! - corners[t]!, uy = corners[t + 4]! - corners[t + 1]!, uz = corners[t + 5]! - corners[t + 2]!;
        const vx = corners[t + 6]! - corners[t]!, vy = corners[t + 7]! - corners[t + 1]!, vz = corners[t + 8]! - corners[t + 2]!;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz) || 1;
        normals[t / 3] = nx / l; normals[t / 3 + 1] = ny / l; normals[t / 3 + 2] = nz / l;
    }
    // Which points a tie holds: those in its band as the cloth is first stood.
    const tied = new Float32Array(count);
    for (const tie of p.ties ?? []) {
        const axis = tie.axis ?? [0, 1, 0];
        const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
        const half = (tie.width ?? 0.04) / 2;
        const tight = tie.tight ?? 0.5;
        if (!(tight > 0 && tight <= 1)) throw new Error(`a tie's \`tight\` ${tight} must be more than 0 and at most 1`);
        let any = false;
        for (let i = 0; i < count; i++) {
            const dx = x[i * 3]! - tie.at[0], dy = x[i * 3 + 1]! - tie.at[1], dz = x[i * 3 + 2]! - tie.at[2];
            if (Math.abs((dx * axis[0] + dy * axis[1] + dz * axis[2]) / l) > half) continue;
            if (tie.radius !== undefined) {
                const off = dx * stood[i * 3]! + dy * stood[i * 3 + 1]! + dz * stood[i * 3 + 2]!;
                if (Math.hypot(dx - stood[i * 3]! * off, dy - stood[i * 3 + 1]! * off, dz - stood[i * 3 + 2]! * off) > tie.radius) continue;
            }
            tied[i] = tight; any = true;
        }
        if (!any) throw new Error(`a tie at ${JSON.stringify(tie.at)} holds no cloth: no panel starts within its band`);
    }

    // The plane each point last found under it, for the steps between looking.
    const plane = new Float64Array(count * 6);
    const touching = new Uint8Array(count);
    /** How far each point has been pushed back out this step: how hard it is pressed on what it lies on. */
    const pressed = new Float64Array(count);
    // Room for every triangle there is: a box round a point of a face or a hand holds thousands, and a look that gave up would find nothing in the way.
    const found = new Int32Array(Math.max(16, corners.length / 9)), near = new Float64Array(3);
    const look = (i: number): void => {
        touching[i] = 0;
        if (!tree) return;
        const px = x[i * 3]!, py = x[i * 3 + 1]!, pz = x[i * 3 + 2]!;
        const reach = REACH;
        const held = tree.gather(px - reach, py - reach, pz - reach, px + reach, py + reach, pz + reach, found);
        let best = reach * reach, hit = -1;
        for (let k = 0; k < held; k++) {
            const t = found[k]! * 9;
            nearestOnTriangle(corners, t, px, py, pz, near);
            const d = (px - near[0]!) ** 2 + (py - near[1]!) ** 2 + (pz - near[2]!) ** 2;
            if (d < best) { best = d; hit = t; plane[i * 6] = near[0]!; plane[i * 6 + 1] = near[1]!; plane[i * 6 + 2] = near[2]!; }
        }
        if (hit < 0) return;
        const nx = normals[hit / 3]!, ny = normals[hit / 3 + 1]!, nz = normals[hit / 3 + 2]!;
        const dx = px - plane[i * 6]!, dy = py - plane[i * 6 + 1]!, dz = pz - plane[i * 6 + 2]!;
        const d = Math.sqrt(best);
        // Off an edge of what is under it, the way out is the way to the point; over a face or inside it, the face's own.
        if (dx * nx + dy * ny + dz * nz > 0 && d > 1e-6) { plane[i * 6 + 3] = dx / d; plane[i * 6 + 4] = dy / d; plane[i * 6 + 5] = dz / d; }
        else { plane[i * 6 + 3] = nx; plane[i * 6 + 4] = ny; plane[i * 6 + 5] = nz; }
        touching[i] = 1;
    };
    let hanging = false;
    const keepOut = (i: number): void => {
        if (!touching[i]) return;
        const nx = plane[i * 6 + 3]!, ny = plane[i * 6 + 4]!, nz = plane[i * 6 + 5]!;
        const d = (x[i * 3]! - plane[i * 6]!) * nx + (x[i * 3 + 1]! - plane[i * 6 + 1]!) * ny + (x[i * 3 + 2]! - plane[i * 6 + 2]!) * nz;
        const want = layerGap[i]!;
        if (d < want) {
            const move = want - d;
            x[i * 3] = x[i * 3]! + nx * move; x[i * 3 + 1] = x[i * 3 + 1]! + ny * move; x[i * 3 + 2] = x[i * 3 + 2]! + nz * move;
            pressed[i] = pressed[i]! + move;
        }
        // While it is being sewn and tied the cloth is put where it goes, as by hand: it grips only once it is let hang.
        if (!hanging || pressed[i] === 0) return;
        // What presses on a surface is held by it: the harder it has been pressed this step, by its own weight or by a band drawn
        // tight round a waist, the more of its slide is taken away.
        const sx = x[i * 3]! - before[i * 3]!, sy = x[i * 3 + 1]! - before[i * 3 + 1]!, sz = x[i * 3 + 2]! - before[i * 3 + 2]!;
        const along = sx * nx + sy * ny + sz * nz;
        const tx = sx - nx * along, ty = sy - ny * along, tz = sz - nz * along;
        const slide = Math.hypot(tx, ty, tz);
        if (slide < 1e-12) return;
        const held = Math.min(1, (grip * 2 * pressed[i]!) / slide);
        x[i * 3] = x[i * 3]! - tx * held; x[i * 3 + 1] = x[i * 3 + 1]! - ty * held; x[i * 3 + 2] = x[i * 3 + 2]! - tz * held;
    };
    const pull = (list: readonly number[], lengths: ArrayLike<number>, stiff: number, shrink = 1): void => {
        for (let k = 0; k < list.length; k += 2) {
            const a = list[k]! * 3, b = list[k + 1]! * 3;
            const dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!;
            const d = Math.hypot(dx, dy, dz);
            if (d < 1e-9) continue;
            const f = ((d - lengths[k / 2]! * shrink) / d) * 0.5 * stiff;
            x[a] = x[a]! + dx * f; x[a + 1] = x[a + 1]! + dy * f; x[a + 2] = x[a + 2]! + dz * f;
            x[b] = x[b]! - dx * f; x[b + 1] = x[b + 1]! - dy * f; x[b + 2] = x[b + 2]! - dz * f;
        }
    };
    /** Each thread as it was cut: a tie shortens what it draws, and what is asked after is how the cloth sits against its cut. */
    const cut = Float64Array.from(threadLength);
    const drawn: number[] = [], drawnTo: number[] = [], full: number[] = [];
    for (let k = 0; k < threads.length; k += 2) {
        const a = tied[threads[k]!]!, b = tied[threads[k + 1]!]!;
        if (a > 0 && b > 0) { drawn.push(k / 2); drawnTo.push(Math.min(a, b)); full.push(threadLength[k / 2]!); }
    }
    // The threads across a fold are drawn with the rest, or they hold the band as wide as it was cut.
    const drawnFolds: number[] = [], foldTo: number[] = [], fullFold: number[] = [];
    for (let k = 0; k < folds.length; k += 2) {
        const a = tied[folds[k]!]!, b = tied[folds[k + 1]!]!;
        if (a > 0 && b > 0) { drawnFolds.push(k / 2); foldTo.push(Math.min(a, b)); fullFold.push(foldLength[k / 2]!); }
    }
    // Sewing takes the first part of the time, and the cloth hangs free only once it is sewn.
    const sewing = pairs.length > 0 ? Math.floor(steps * 0.35) : 0;
    const bend = 0.02 + (1 - soft) * 0.6;
    // Sewn, then tied, then let hang: trousers let go before their waist is drawn are on the floor by the time it is.
    const tieFrom = sewing;
    const hangFrom = sewing + (drawn.length > 0 ? 40 : 0);
    for (let step = 0; step < steps; step++) {
        const closed = sewing > 0 ? Math.min(1, step / sewing) : 1;
        // Until it is sewn a panel stays in the air where it was stood: let go sooner, it has fallen past the shoulders before there is a garment to rest on them.
        hanging = step >= hangFrom;
        const fall = hanging ? FALL : 0;
        // A tie is drawn once the garment is sewn: the threads in its band shorten, a little each step.
        if (drawn.length > 0 && step >= tieFrom && step < tieFrom + 40) {
            const by = (step - tieFrom + 1) / 40;
            for (let k = 0; k < drawn.length; k++) threadLength[drawn[k]!] = full[k]! * (1 - (1 - drawnTo[k]!) * by);
            for (let k = 0; k < drawnFolds.length; k++) foldLength[drawnFolds[k]!] = fullFold[k]! * (1 - (1 - foldTo[k]!) * by);
        }
        for (let i = 0; i < count; i++) {
            let mx = (x[i * 3]! - before[i * 3]!) * 0.9, my = (x[i * 3 + 1]! - before[i * 3 + 1]!) * 0.9 - fall, mz = (x[i * 3 + 2]! - before[i * 3 + 2]!) * 0.9;
            // No point goes further in a step than it looks ahead, or a wrist would be passed through between two looks.
            const speed = Math.hypot(mx, my, mz);
            if (speed > STRIDE) { mx *= STRIDE / speed; my *= STRIDE / speed; mz *= STRIDE / speed; }
            before[i * 3] = x[i * 3]!; before[i * 3 + 1] = x[i * 3 + 1]!; before[i * 3 + 2] = x[i * 3 + 2]!;
            x[i * 3] = x[i * 3]! + mx; x[i * 3 + 1] = x[i * 3 + 1]! + my; x[i * 3 + 2] = x[i * 3 + 2]! + mz;
        }
        pressed.fill(0);
        if (step % 2 === 0) for (let i = 0; i < count; i++) look(i);
        for (let round = 0; round < 6; round++) {
            pull(threads, threadLength, 1);
            pull(folds, foldLength, bend);
            pull(pairs, apart, 1, 1 - closed);
            if (round % 2 === 1) for (let i = 0; i < count; i++) keepOut(i);
        }
        // A model stands on y 0, and so does what falls off it.
        for (let i = 0; i < count; i++) if (x[i * 3 + 1]! < gap) { x[i * 3 + 1] = gap; before[i * 3] = x[i * 3]!; before[i * 3 + 2] = x[i * 3 + 2]!; }
    }

    // A seam still open is cloth too short to meet: said, so the panel can be cut larger there.
    const open = new Map<string, number>();
    for (let k = 0; k < pairs.length; k += 2) {
        const d = Math.hypot(x[pairs[k]! * 3]! - x[pairs[k + 1]! * 3]!, x[pairs[k]! * 3 + 1]! - x[pairs[k + 1]! * 3 + 1]!, x[pairs[k]! * 3 + 2]! - x[pairs[k + 1]! * 3 + 2]!);
        if (d > cell) open.set(stitchOf[k / 2]!, Math.max(open.get(stitchOf[k / 2]!) ?? 0, d));
    }
    // Cloth pulled longer than it was cut is cloth that had to reach: threads give here where real ones would not, so it is said.
    const strained = new Map<number, { by: number; at: number }>();
    for (let k = 0; k < threads.length; k += 2) {
        const a = threads[k]!, b = threads[k + 1]!;
        const d = Math.hypot(x[a * 3]! - x[b * 3]!, x[a * 3 + 1]! - x[b * 3 + 1]!, x[a * 3 + 2]! - x[b * 3 + 2]!);
        const by = d / cut[k / 2]!;
        let panel = meshes.length - 1;
        while (offset[panel]! > a) panel--;
        if (by > 1.3 && by > (strained.get(panel)?.by ?? 0)) strained.set(panel, { by, at: a });
    }
    // Sewn points become one.
    const root = Array.from({ length: count }, (_, i) => i);
    const find = (i: number): number => {
        while (root[i] !== i) {
            root[i] = root[root[i]!]!;
            i = root[i]!;
        }
        return i;
    };
    for (let k = 0; k < pairs.length; k += 2) root[find(pairs[k]!)] = find(pairs[k + 1]!);
    const sum = new Float64Array(count * 4);
    for (let i = 0; i < count; i++) {
        const r = find(i);
        sum[r * 4] = sum[r * 4]! + x[i * 3]!; sum[r * 4 + 1] = sum[r * 4 + 1]! + x[i * 3 + 1]!; sum[r * 4 + 2] = sum[r * 4 + 2]! + x[i * 3 + 2]!; sum[r * 4 + 3] = sum[r * 4 + 3]! + 1;
    }
    const out: PolyMesh = { positions: [...mesh.positions], faces: [...mesh.faces] };
    const slot = new Map<number, number>();
    const outer = (i: number): number => {
        const r = find(i);
        let at = slot.get(r);
        if (at === undefined) {
            at = out.positions.length;
            slot.set(r, at);
            out.positions.push([sum[r * 4]! / sum[r * 4 + 3]!, sum[r * 4 + 1]! / sum[r * 4 + 3]!, sum[r * 4 + 2]! / sum[r * 4 + 3]!]);
        }
        return at;
    };
    const tag = p.tag ?? 'cloth';
    const color = p.color ? ([p.color[0]!, p.color[1]!, p.color[2]!, p.color[3] ?? 1] as const) : undefined;
    const made: Face[] = [];
    for (let t = 0; t < triangles.length; t += 3) {
        const v = [outer(triangles[t]!), outer(triangles[t + 1]!), outer(triangles[t + 2]!)];
        if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
        made.push({ v, tag, smooth: true, ...(color ? { color } : {}) });
    }
    // The inside: the same cloth a thickness in, facing the other way, so it is there to see up a sleeve.
    const firstOuter = mesh.positions.length, outerCount = out.positions.length - firstOuter;
    const normal = new Float64Array(outerCount * 3);
    for (const face of made) {
        const [a, b, c] = face.v.map((v) => out.positions[v]!) as [Vec3, Vec3, Vec3];
        const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        for (const v of face.v) { const at = (v - firstOuter) * 3; normal[at] = normal[at]! + nx; normal[at + 1] = normal[at + 1]! + ny; normal[at + 2] = normal[at + 2]! + nz; }
    }
    for (let i = 0; i < outerCount; i++) {
        const l = Math.hypot(normal[i * 3]!, normal[i * 3 + 1]!, normal[i * 3 + 2]!) || 1;
        const q = out.positions[firstOuter + i]!;
        out.positions.push([q[0] - (normal[i * 3]! / l) * thickness, q[1] - (normal[i * 3 + 1]! / l) * thickness, q[2] - (normal[i * 3 + 2]! / l) * thickness]);
    }
    out.faces.push(...made);
    for (const face of made) out.faces.push({ ...face, v: [face.v[0]! + outerCount, face.v[2]! + outerCount, face.v[1]! + outerCount], tag: `${tag}Inside` });
    out.notes = [`cloth: ${count} points, ${made.length} triangles, ${pairs.length / 2} sewn`];
    for (const [panel, worst] of strained) out.notes.push(`cloth: panel "${p.panels[panel]!.name}" is stretched to ${worst.by.toFixed(1)} times its length near [${[0, 1, 2].map((k) => x[worst.at * 3 + k]!.toFixed(2)).join(', ')}]: it is too small to go round what is under it there`);
    for (const [where, gap] of open) out.notes.push(`cloth: ${where} did not close, by ${gap.toFixed(3)}: the panels are too small to meet round what is under them there`);
    return out;
}
