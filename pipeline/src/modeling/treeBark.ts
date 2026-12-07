// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    treeBark.ts
 * @brief   Lays a tree's bark over wood that was skinned as one body.
 *
 * @details A tree grown by `shape` has no rings to lay bark by: its trunk and limbs are one skin drawn round their chains, and its
 *          faces lie as the skin's grid left them. Bark laid face by face over that shows the grid twice: where a limb leaves the
 *          trunk, as a stair of faces between one limb's bark and the other's, and where the band the bark is read from comes round
 *          again, as a row of faces drawn out across its edge. So the skin is cut first, along the line where one limb's surface
 *          gives way to another's and along every place the band starts again, and then each piece lies whole on one limb and
 *          inside one crossing of the band. What is cut is shared: a face beside a cut one takes the same new corners on the edge
 *          between them, so the skin stays closed.
 */
import type { OrganicPart } from './organic';
import type { Face, PolyMesh, Vec3 } from './polyMesh';
import { BARK_AT, BARK_INSET, BARK_STEP, reads } from './treeLayout';

/** A stretch of a limb between two of its chain's points, with the frame the way round it is measured in. */
interface Stretch { a: Vec3; d: Vec3; len2: number; len: number; ra: number; rb: number; from: number; side: Vec3; over: Vec3 }

/**
 * How many times the band goes round the trunk, and round anything thinner: the way a tree grown by its branches reads the same
 * bark (treeGrowth.ts). Each time round it is read a third of the picture further along (BARK_STEP), so both are multiples of three.
 */
const ROUND = 6, ROUND_THIN = 3;
/** A face is cut by which limb it lies on this many times at most: where three limbs meet, and no deeper. */
const DEEPEST = 3;

/**
 * @p wood is the chains the skin was drawn from, @p off where the tree stands, @p h its height: the picture's width is a fifth of
 * that along a limb, running on past the picture's side where it comes round again.
 */
export function barked(mesh: PolyMesh, wood: readonly OrganicPart[], off: readonly number[], h: number): PolyMesh {
    const limbs: Stretch[][] = [], rounds: number[] = [];
    let trunk = 1;
    for (const part of wood) {
        const pts = part.points ?? [], limb: Stretch[] = [];
        let run = 0, side: Vec3 | null = null;
        for (let i = 0; i + 1 < pts.length; i++) {
            const a: Vec3 = [pts[i]![0]! + off[0]!, pts[i]![1]! + off[1]!, pts[i]![2]! + off[2]!];
            const d: Vec3 = [pts[i + 1]![0]! - pts[i]![0]!, pts[i + 1]![1]! - pts[i]![1]!, pts[i + 1]![2]! - pts[i]![2]!];
            const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], len = Math.sqrt(len2);
            if (len < 1e-6) continue;
            const ax: Vec3 = [d[0] / len, d[1] / len, d[2] / len];
            // The way round is carried from one stretch to the next, turned no more than the limb bends: a frame chosen afresh
            // for each would start the bark again at every bend.
            const pick: Vec3 = side ?? (Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
            let s: Vec3 = side ? [pick[0] - ax[0] * (pick[0] * ax[0] + pick[1] * ax[1] + pick[2] * ax[2]), pick[1] - ax[1] * (pick[0] * ax[0] + pick[1] * ax[1] + pick[2] * ax[2]), pick[2] - ax[2] * (pick[0] * ax[0] + pick[1] * ax[1] + pick[2] * ax[2])]
                : [ax[1] * pick[2] - ax[2] * pick[1], ax[2] * pick[0] - ax[0] * pick[2], ax[0] * pick[1] - ax[1] * pick[0]];
            let sl = Math.hypot(s[0], s[1], s[2]);
            if (sl < 1e-6) { const other: Vec3 = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]; s = [ax[1] * other[2] - ax[2] * other[1], ax[2] * other[0] - ax[0] * other[2], ax[0] * other[1] - ax[1] * other[0]]; sl = Math.hypot(s[0], s[1], s[2]); }
            side = [s[0] / sl, s[1] / sl, s[2] / sl];
            limb.push({ a, d, len2, len, ra: pts[i]![3]!, rb: pts[i + 1]![3]!, from: run, side, over: [ax[1] * side[2] - ax[2] * side[1], ax[2] * side[0] - ax[0] * side[2], ax[0] * side[1] - ax[1] * side[0]] });
            run += len;
        }
        if (!limb.length) continue;
        // The trunk is measured above its foot, where it has stopped flaring; a limb where it leaves.
        const thick = limbs.length === 0 ? (pts[1] ?? pts[0]!)[3]! : pts[0]![3]!;
        if (limbs.length === 0) trunk = thick;
        rounds.push(thick > trunk * 0.75 ? ROUND : ROUND_THIN);
        limbs.push(limb);
    }
    if (limbs.length === 0) return mesh;

    const positions = mesh.positions.slice();
    /** Where a place is on a limb: how far out of its surface, how far along it, and how far round it in turns. */
    const measure = (q: Vec3, limb: readonly Stretch[]): { out: number; run: number; turn: number } => {
        let out = Infinity, run = 0, turn = 0;
        for (const s of limb) {
            const px = q[0] - s.a[0], py = q[1] - s.a[1], pz = q[2] - s.a[2];
            const t = Math.min(Math.max((px * s.d[0] + py * s.d[1] + pz * s.d[2]) / s.len2, 0), 1);
            const ox = px - s.d[0] * t, oy = py - s.d[1] * t, oz = pz - s.d[2] * t;
            const d = Math.sqrt(ox * ox + oy * oy + oz * oz) - (s.ra + (s.rb - s.ra) * t);
            if (d >= out) continue;
            out = d;
            run = s.from + s.len * t;
            turn = Math.atan2(ox * s.over[0] + oy * s.over[1] + oz * s.over[2], ox * s.side[0] + oy * s.side[1] + oz * s.side[2]) / (Math.PI * 2);
        }
        return { out, run, turn };
    };
    const outs = new Map<number, Float64Array>();
    const outOf = (v: number): Float64Array => {
        let o = outs.get(v);
        if (!o) { o = new Float64Array(limbs.length); for (let i = 0; i < limbs.length; i++) o[i] = measure(positions[v]!, limbs[i]!).out; outs.set(v, o); }
        return o;
    };
    const nearest = (o: Float64Array): number => { let best = 0; for (let i = 1; i < o.length; i++) if (o[i]! < o[best]!) best = i; return best; };
    const middle = (loop: readonly number[]): Vec3 => {
        let x = 0, y = 0, z = 0;
        for (const v of loop) { const p = positions[v]!; x += p[0]; y += p[1]; z += p[2]; }
        return [x / loop.length, y / loop.length, z / loop.length];
    };

    // A corner a cut makes on a line between two corners is the same corner for both faces on that line, whether the line is an
    // edge the skin had or one an earlier cut drew: it is kept by the line and by how far along it lies, and every piece with a
    // side on that line takes it.
    const onLine = new Map<number, { lo: number; hi: number; t: number }>();
    const cuts = new Map<string, { t: number; v: number }[]>();
    const shared = (x: number, y: number): { lo: number; hi: number; tx: number; ty: number } => {
        const ex = onLine.get(x), ey = onLine.get(y);
        if (ex && ey && ex.lo === ey.lo && ex.hi === ey.hi) return { lo: ex.lo, hi: ex.hi, tx: ex.t, ty: ey.t };
        if (ex && (y === ex.lo || y === ex.hi)) return { lo: ex.lo, hi: ex.hi, tx: ex.t, ty: y === ex.lo ? 0 : 1 };
        if (ey && (x === ey.lo || x === ey.hi)) return { lo: ey.lo, hi: ey.hi, tx: x === ey.lo ? 0 : 1, ty: ey.t };
        return { lo: Math.min(x, y), hi: Math.max(x, y), tx: x < y ? 0 : 1, ty: x < y ? 1 : 0 };
    };
    const between = (x: number, y: number, w: number): number => {
        const line = shared(x, y), t = line.tx + (line.ty - line.tx) * w, key = `${line.lo}|${line.hi}`;
        let list = cuts.get(key);
        if (!list) cuts.set(key, list = []);
        for (const c of list) if (Math.abs(c.t - t) < 1e-5) return c.v;
        const p = positions[line.lo]!, q = positions[line.hi]!;
        positions.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
        const v = positions.length - 1;
        onLine.set(v, { lo: line.lo, hi: line.hi, t });
        list.push({ t, v });
        return v;
    };
    /** A loop cut where @p f passes nothing: what lies under and what lies over, a corner on the line itself in both. */
    const cut = (loop: readonly number[], f: readonly number[], slack: number): [number[], number[]] => {
        const under: number[] = [], over: number[] = [];
        for (let i = 0; i < loop.length; i++) {
            const j = (i + 1) % loop.length, a = f[i]!, b = f[j]!;
            if (a <= slack) under.push(loop[i]!);
            if (a >= -slack) over.push(loop[i]!);
            if ((a < -slack && b > slack) || (a > slack && b < -slack)) {
                const v = between(loop[i]!, loop[j]!, a / (a - b));
                under.push(v); over.push(v);
            }
        }
        return [under, over];
    };
    const whole = (loop: readonly number[]): boolean => new Set(loop).size >= 3;

    // Which limb a piece lies on is the one whose surface its middle is nearest; a corner that is clearly on another's has the
    // piece cut along the line where the two are as near.
    const slack = h * 1e-5;
    const placed = (loop: number[], depth: number): { loop: number[]; limb: number }[] => {
        const mid = middle(loop), o = new Float64Array(limbs.length);
        for (let i = 0; i < limbs.length; i++) o[i] = measure(mid, limbs[i]!).out;
        const limb = nearest(o);
        if (depth < DEEPEST) {
            for (const v of loop) {
                const at = outOf(v), other = nearest(at);
                if (other === limb || at[limb]! - at[other]! <= slack * 10) continue;
                const [mine, theirs] = cut(loop, loop.map((c) => outOf(c)[limb]! - outOf(c)[other]!), slack);
                if (!whole(mine) || !whole(theirs)) break;
                return [...placed(mine, depth + 1), ...placed(theirs, depth + 1)];
            }
        }
        return [{ loop, limb }];
    };

    const along = h * 0.2, band = BARK_AT[3] - BARK_INSET * 2;
    const laid: { face: Face; loop: number[]; limb: number; crossing: number; about: number }[] = [];
    for (const face of mesh.faces) {
        if (face.tag !== 'bark') continue;
        for (const piece of placed(face.v.slice(), 0)) {
            const limb = limbs[piece.limb]!, ROUNDS = rounds[piece.limb]!, about = measure(middle(piece.loop), limb).turn;
            // The way round each corner as the piece's middle has it: a corner just past where the turn starts again is beside it.
            const round = (v: number): number => {
                const t = measure(positions[v]!, limb).turn;
                return (t - about > 0.5 ? t - 1 : t - about < -0.5 ? t + 1 : t) * ROUNDS;
            };
            let rest = piece.loop, values = rest.map(round);
            const low = Math.min(...values), high = Math.max(...values);
            // A face over the end of a limb has every way round in it and none to be cut by: it is left as it is.
            if (high - low < ROUNDS * 0.5) {
                for (let k = Math.floor(low) + 1; k < high; k++) {
                    const [under, over] = cut(rest, values.map((value) => value - k), 1e-6);
                    if (!whole(under) || !whole(over)) continue;
                    laid.push({ face, loop: under, limb: piece.limb, crossing: k - 1, about });
                    rest = over; values = rest.map(round);
                }
            }
            laid.push({ face, loop: rest, limb: piece.limb, crossing: Math.floor(values.reduce((sum, value) => sum + value, 0) / values.length), about });
        }
    }

    // Every piece takes the corners its neighbours' cuts left on its edges.
    const closed = (loop: readonly number[]): number[] => {
        const out: number[] = [];
        for (let i = 0; i < loop.length; i++) {
            const x = loop[i]!, y = loop[(i + 1) % loop.length]!;
            out.push(x);
            const edge = shared(x, y), list = cuts.get(`${edge.lo}|${edge.hi}`);
            if (!list) continue;
            const lo = Math.min(edge.tx, edge.ty), hi = Math.max(edge.tx, edge.ty);
            const inside = list.filter((c) => c.t > lo + 1e-5 && c.t < hi - 1e-5 && c.v !== x && c.v !== y).sort((p, q) => (edge.tx < edge.ty ? p.t - q.t : q.t - p.t));
            for (const c of inside) out.push(c.v);
        }
        return out;
    };
    const lay = (piece: typeof laid[number]): Face => {
        const limb = limbs[piece.limb]!, loop = closed(piece.loop);
        // Which time round this is, counted from where the turn starts: as many times on as the band goes round is the first again.
        const times = rounds[piece.limb]!, time = ((piece.crossing % times) + times) % times;
        return {
            ...piece.face,
            v: loop,
            cornerUvs: loop.map((v) => {
                const m = measure(positions[v]!, limb);
                const turn = m.turn - piece.about > 0.5 ? m.turn - 1 : m.turn - piece.about < -0.5 ? m.turn + 1 : m.turn;
                return reads(m.run / along + time * BARK_STEP, BARK_AT[1] + BARK_INSET + Math.min(Math.max(turn * rounds[piece.limb]! - piece.crossing, 0), 1) * band);
            }),
        };
    };
    const faces: Face[] = [];
    let next = 0;
    for (const face of mesh.faces) {
        if (face.tag !== 'bark') {
            // A leaf beside the wood shares its edge too: a solid crown, whose every corner reads the one white place.
            const loop = face.cornerNormals || face.cornerSway ? face.v : closed(face.v);
            faces.push(loop.length === face.v.length ? face : { ...face, v: loop, ...(face.cornerUvs ? { cornerUvs: loop.map(() => face.cornerUvs![0]!) } : {}) });
            continue;
        }
        while (next < laid.length && laid[next]!.face === face) faces.push(lay(laid[next++]!));
    }
    return { ...mesh, positions, faces };
}
