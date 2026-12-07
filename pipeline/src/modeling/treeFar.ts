// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    treeFar.ts
 * @brief   A tree for the far distance: two cards crossed through its trunk and one laid across its crown, and the picture they show.
 *
 * @details A wood a kilometre off is thousands of trees a few pixels tall, and the cheapest mesh of each is still dozens of triangles
 *          with a crown that is one smooth body. Here the tree itself is drawn from the front, from the side and from above into one
 *          picture, its leaves cut out as the engine cuts them. Two upright cards crossed at the trunk show the first two, and a
 *          level card across the crown the third: twenty-six triangles with the tree's own outline, branches and sky between them,
 *          from along the ground and from the air.
 *
 *          The picture holds the tree's colours as its material would multiply them (the leaf's own green, the bark's grain), a little
 *          darker where the sky does not reach. A second picture holds which way the tree faces at every pixel, as a normal map in
 *          each card's own frame, so the scene's sun lights a crown on its sunward side and leaves the other in shade, as it does
 *          the tree the card stands for. An upright card is two faces back to back, each drawn from its own side: the tree seen
 *          from behind is the same picture, lit as its far side. The cards carry what the wind reads, so a far wood leans with the near one.
 */
import { cross, normalize, sub, type Face, type PolyMesh, type Vec3 } from './polyMesh';

/** Pixels a side of one view, and how many times finer it is drawn before it is brought down to that. */
const CELL = 256, FINER = 2;
/** How dark what the sky does not reach is drawn, against what faces it: the hollows of a crown, which the sun's light alone leaves flat. */
const SHADE = 0.82;
/** What a crown's own leaves keep from one another: a card takes no shadow from itself, and without this a far wood is lighter than the near. */
const SELF_SHADE = 0.9;
/** The least a pixel's facing leans toward its card's own: a leaf turned away from the view still shows, and is lit as one seen edge on. */
const LEAST_FACING = 0.15;
/** Each view's frame, as its card has it: the way its picture's u runs, the way its v runs, and the way it faces. */
const FRAMES: readonly (readonly [Vec3, Vec3, Vec3])[] = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]], [[1, 0, 0], [0, 0, -1], [0, 1, 0]]];
/** How many bands a card has up its height: what lets it bend as a trunk does. */
const ROWS = 3;

export interface TreeFarCards {
    /** The two cards, their corners mapped into the picture and told to the wind. */
    poly: PolyMesh;
    width: number;
    height: number;
    /** Linear RGBA, row by row from the top: the view from +z upper left, from +x upper right, from above lower left. */
    rgba: Uint8Array;
    /** Which way the tree faces at each pixel of the same picture, in its card's frame: a normal map, x and y in red and green. */
    normal: Uint8Array;
}

const decode = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * Draws @p poly from the front and the side and stands two cards for it. @p picture is the tree's own (its leaves' cut-out and its
 * bark), @p pictureSize a side, and a leaf under @p cutoff of its alpha is a hole, as its material has it. Null for what has no size.
 */
export function bakeTreeFar(poly: PolyMesh, triangles: readonly (readonly [number, number, number])[][], picture: Uint8Array, pictureSize: number, cutoff = 0.35): TreeFarCards | null {
    let reach = 0, lo = Infinity, hi = -Infinity;
    for (const q of poly.positions) { reach = Math.max(reach, Math.abs(q[0]), Math.abs(q[2])); lo = Math.min(lo, q[1]); hi = Math.max(hi, q[1]); }
    if (!(reach > 0) || !(hi > lo)) return null;
    const fine = CELL * FINER, width = CELL * 2, height = CELL * 2, rgba = new Uint8Array(width * height * 4);
    // Flat wherever nothing is drawn: a filtered edge then leans toward the card's own facing.
    const normal = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) normal.set([128, 128, 255, 255], i * 4);
    const hole = cutoff * 255;
    const sample = (u: number, v: number): number => {
        // Bark runs on past the picture's side and comes round again.
        const x = Math.floor((u - Math.floor(u)) * pictureSize) % pictureSize, y = Math.min(Math.max(Math.floor((1 - v) * pictureSize), 0), pictureSize - 1);
        return (y * pictureSize + x) * 4;
    };
    for (let view = 0; view < 3; view++) {
        // From +z the world's x runs to the right; from +x its z runs to the left; from above x runs right and z down the picture.
        const across = (q: Vec3): number => (view === 1 ? -q[2] : q[0]), toward = (q: Vec3): number => (view === 0 ? q[2] : view === 1 ? q[0] : q[1]);
        const down = (q: Vec3): number => (view === 2 ? (q[2] + reach) / (2 * reach) : (hi - q[1]) / (hi - lo));
        const screen = poly.positions.map((q): Vec3 => [(across(q) + reach) / (2 * reach) * fine, down(q) * fine, toward(q)]);
        const cellAt = (Math.floor(view / 2) * CELL * width + (view % 2) * CELL) * 4;
        const colour = new Float32Array(fine * fine * 3), facing = new Float32Array(fine * fine * 3), depth = new Float32Array(fine * fine).fill(-Infinity), solid = new Uint8Array(fine * fine);
        const [alongU, alongV, faced] = FRAMES[view]!;
        triangles.forEach((tris, f) => {
            const face = poly.faces[f]!, tint = face.color ?? [1, 1, 1, 1];
            for (const v of tris) {
                const [a, b, c] = [screen[v[0]]!, screen[v[1]]!, screen[v[2]]!];
                const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
                if (Math.abs(area) < 1e-9) continue;
                const corner = (list: readonly (readonly number[])[] | undefined, i: number): readonly number[] | undefined => list?.[face.v.indexOf(v[i]!)];
                const uvs = [corner(face.cornerUvs, 0), corner(face.cornerUvs, 1), corner(face.cornerUvs, 2)];
                const flat = normalize(cross(sub(poly.positions[v[1]]!, poly.positions[v[0]]!), sub(poly.positions[v[2]]!, poly.positions[v[0]]!)));
                const lit = [corner(face.cornerNormals, 0) ?? flat, corner(face.cornerNormals, 1) ?? flat, corner(face.cornerNormals, 2) ?? flat];
                // A leaf card is cut out by its picture; wood and a solid crown are whole wherever they are.
                const cut = !!face.cornerNormals && !!uvs[0];
                const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(fine - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
                const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(fine - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
                for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
                    const px = x + 0.5, py = y + 0.5;
                    const w0 = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / area, w1 = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / area, w2 = 1 - w0 - w1;
                    if (w0 < 0 || w1 < 0 || w2 < 0) continue;
                    const z = w0 * a[2] + w1 * b[2] + w2 * c[2], at = y * fine + x;
                    if (z <= depth[at]!) continue;
                    let tone = 1;
                    if (uvs[0] && uvs[1] && uvs[2]) {
                        const k = sample(w0 * uvs[0][0]! + w1 * uvs[1][0]! + w2 * uvs[2][0]!, w0 * uvs[0][1]! + w1 * uvs[1][1]! + w2 * uvs[2][1]!);
                        if (cut && picture[k + 3]! < hole) continue;
                        tone = decode(picture[k]! / 255);
                    }
                    const up = w0 * lit[0]![1]! + w1 * lit[1]![1]! + w2 * lit[2]![1]!;
                    // Wood has two sides to this light and a leaf card none: a card is lit as its crown is.
                    const shade = SHADE + (1 - SHADE) * (cut ? Math.max(up, 0) : Math.abs(up));
                    depth[at] = z;
                    solid[at] = 1;
                    for (let k = 0; k < 3; k++) colour[at * 3 + k] = tint[k]! * tone * shade * SELF_SHADE;
                    const n = [0, 1, 2].map((k) => w0 * lit[0]![k]! + w1 * lit[1]![k]! + w2 * lit[2]![k]!);
                    // Wood seen from its other side faces the view; a leaf card is lit as its crown is, whichever way it lies.
                    const turned = !cut && n[0]! * faced[0] + n[1]! * faced[1] + n[2]! * faced[2] < 0 ? -1 : 1;
                    facing[at * 3] = turned * (n[0]! * alongU[0] + n[1]! * alongU[1] + n[2]! * alongU[2]);
                    facing[at * 3 + 1] = turned * (n[0]! * alongV[0] + n[1]! * alongV[1] + n[2]! * alongV[2]);
                    facing[at * 3 + 2] = Math.max(turned * (n[0]! * faced[0] + n[1]! * faced[1] + n[2]! * faced[2]), LEAST_FACING);
                }
            }
        });
        // Brought down to the cell: a pixel's alpha is the share of it the tree covers, its colour that of what covers it.
        for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
            const sum = [0, 0, 0], faces = [0, 0, 0];
            let covered = 0;
            for (let j = 0; j < FINER; j++) for (let i = 0; i < FINER; i++) {
                const at = (y * FINER + j) * fine + x * FINER + i;
                if (!solid[at]) continue;
                covered++;
                for (let k = 0; k < 3; k++) { sum[k]! += colour[at * 3 + k]!; faces[k]! += facing[at * 3 + k]!; }
            }
            const out = cellAt + (y * width + x) * 4;
            if (covered === 0) continue;
            for (let k = 0; k < 3; k++) rgba[out + k] = Math.round(Math.min(sum[k]! / covered, 1) * 255);
            rgba[out + 3] = Math.round(covered / (FINER * FINER) * 255);
            const long = Math.hypot(faces[0]!, faces[1]!, faces[2]!) || 1;
            for (let k = 0; k < 3; k++) normal[out + k] = Math.round((faces[k]! / long * 0.5 + 0.5) * 255);
        }
        // What is clear takes the colour of the tree beside it: a filtered edge then fades to the tree's colour and not to black.
        for (let pass = 0; pass < 3; pass++) {
            const before = rgba.slice();
            for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
                const out = cellAt + (y * width + x) * 4;
                if (before[out + 3]! > 0 || before[out]! + before[out + 1]! + before[out + 2]! > 0) continue;
                const sum = [0, 0, 0];
                let near = 0;
                for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
                    if (x + dx < 0 || x + dx >= CELL || y + dy < 0 || y + dy >= CELL) continue;
                    const from = out + (dy * width + dx) * 4;
                    if (before[from + 3]! === 0 && before[from]! + before[from + 1]! + before[from + 2]! === 0) continue;
                    near++;
                    for (let k = 0; k < 3; k++) sum[k]! += before[from + k]!;
                }
                if (near > 0) for (let k = 0; k < 3; k++) rgba[out + k] = Math.max(Math.round(sum[k]! / near), 1);
            }
        }
    }

    // The cards: one in the plane the front view was drawn on and one in the side view's, each in bands up its height, and one level
    // across the crown where its leaves are, facing the sky.
    const positions: Vec3[] = [], faces: Face[] = [], edge = 0.5 / width;
    for (let view = 0; view < 2; view++) {
        const base = positions.length, corners: (readonly [number, number])[] = [], rides: (readonly [number, number])[] = [];
        for (let row = 0; row <= ROWS; row++) for (const side of [-1, 1]) {
            const t = row / ROWS, y = lo + (hi - lo) * t;
            positions.push(view === 0 ? [side * reach, y, 0] : [0, y, -side * reach]);
            corners.push([view * 0.5 + (side < 0 ? edge : 0.5 - edge), 0.5 + edge + (0.5 - 2 * edge) * t]);
            rides.push([Math.min(Math.max(y / hi, 0), 1), 0]);
        }
        for (let row = 0; row < ROWS; row++) {
            const v = [row * 2, row * 2 + 1, row * 2 + 3, row * 2 + 2];
            // And its other side, the same corners the other way round: each is drawn from where it faces.
            for (const loop of [v, [...v].reverse()]) faces.push({ v: loop.map((i) => base + i), tag: 'far', color: [1, 1, 1, 1], cornerUvs: loop.map((i) => corners[i]!), cornerSway: loop.map((i) => rides[i]!) });
        }
    }
    const leaves = poly.faces.filter((f) => f.tag === 'leaf').flatMap((f) => f.v.map((i) => poly.positions[i]![1]));
    const crown = leaves.length ? leaves.reduce((sum, y) => sum + y, 0) / leaves.length : lo + (hi - lo) * 0.6, base = positions.length;
    const level: (readonly [number, number])[] = [[-1, -1], [-1, 1], [1, 1], [1, -1]];
    for (const [x, z] of level) positions.push([x * reach, crown, z * reach]);
    faces.push({
        v: [base, base + 1, base + 2, base + 3], tag: 'far', color: [1, 1, 1, 1],
        cornerUvs: level.map(([x, z]) => [x < 0 ? edge : 0.5 - edge, z < 0 ? 0.5 - edge : edge]),
        cornerSway: level.map(() => [Math.min(Math.max(crown / hi, 0), 1), 0]),
    });
    return { poly: { positions, faces }, width, height, rgba, normal };
}
