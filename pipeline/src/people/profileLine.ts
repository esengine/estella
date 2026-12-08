// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  profileLine.ts — the line of a face seen from the side, read off the picture itself.
 *
 *        A face-landmark detector is made for faces it can see both eyes of. Shown a profile it draws a face half turned,
 *        and the points it gives down the middle of that face are millimetres off the edge they should lie on. But a
 *        profile's edge is the plainest thing in the picture: where the head stops and the background starts. This reads
 *        that edge, row by row, and finds on it the places that can be told from an edge alone: the tip of the nose, the
 *        dip above it and below it, and where the chin ends. The lips and the chin between are in the line itself.
 *
 *        It wants a plain background, as a design sheet or a studio picture has. Hair across the brow hides the brow from
 *        it, and it says no more of the brow than the line it found.
 */

export interface ProfileLine {
    /** The edge from the brow down to under the chin, a point a row, in the picture's pixels. */
    line: [number, number][];
    /** The places on it a profile is known by, by the names a face fit uses. Those it could not tell are left out. */
    landmarks: Record<string, [number, number]>;
}

/** The rows of an edge at which the places a profile is known by lie: -1 where one could not be told. */
export interface ProfilePlaces { tip: number; nasion: number; under: number; chin: number }

/**
 * The places on an edge, given how far forward it is at each row in the rows' own unit (so a slope of one is forty-five
 * degrees), NaN where there is no edge. The same reading is made of a picture's edge and of a head's own, so a place found on
 * one is the same place on the other. Null when the edge has no nose to start from.
 */
export function profilePlaces(forward: Float64Array): ProfilePlaces | null {
    const rows = forward.length;
    const has = (r: number): boolean => r >= 0 && r < rows && !Number.isNaN(forward[r]!);
    // The tip of the nose: the furthest forward the edge gets, away from the top and bottom where a brim or a collar is.
    let tip = -1;
    for (let r = Math.round(rows * 0.2); r < Math.round(rows * 0.8); r++) if (has(r) && (tip < 0 || forward[r]! > forward[tip]!)) tip = r;
    if (tip < 0) return null;
    // The furthest back, or forward, the edge gets between two rows.
    const extreme = (from: number, to: number, back: boolean): number => {
        let best = -1;
        for (let r = Math.max(0, Math.round(Math.min(from, to))); r <= Math.min(rows - 1, Math.round(Math.max(from, to))); r++) {
            if (has(r) && (best < 0 || (back ? forward[r]! < forward[best]! : forward[r]! > forward[best]!))) best = r;
        }
        return best;
    };
    // Each place is looked for in the stretch of the edge a face keeps it in: the dip between the eyes above the tip, the dip
    // under the nose below it, measured in lengths of this face's own nose.
    const nasion = extreme(tip - rows * 0.3, tip - rows * 0.05, true);
    if (nasion < 0 || nasion >= tip) return { tip, nasion: -1, under: -1, chin: -1 };
    const nose = tip - nasion;
    const under = extreme(tip + 2, tip + nose * 0.4, true);
    let chin = -1;
    if (under >= 0) {
        // Under the chin the edge runs back toward the neck. Where it first goes back faster than it goes down, below the mouth
        // and for long (a third of the nose's length: the fold under a full lower lip goes back as fast, but not as far), the
        // face has ended; the place is a little into that stretch, where the chin's front has become its underside.
        const span = Math.max(3, Math.round(nose * 0.35));
        for (let r = Math.round(under + nose * 0.9); r + span < rows && r < under + nose * 3; r++) {
            if (!has(r) || !has(r + span)) continue;
            if (forward[r]! - forward[r + span]! > span) { chin = r + Math.round(span * 0.6); break; }
        }
    }
    return { tip, nasion, under, chin };
}

/**
 * A head's own profile, read as a picture's is: how far forward (+z) its skin reaches at each height, a row every @p step
 * metres from its top down, in rows. @p triangles are the head's skin, three vertices each.
 */
export function headProfile(positions: Float32Array, triangles: readonly number[], step = 0.00025): { forward: Float64Array; top: number; step: number } {
    let top = -Infinity, bottom = Infinity;
    for (const v of triangles) { top = Math.max(top, positions[v * 3 + 1]!); bottom = Math.min(bottom, positions[v * 3 + 1]!); }
    const rows = Math.max(1, Math.ceil((top - bottom) / step) + 1);
    const forward = new Float64Array(rows).fill(NaN);
    for (let t = 0; t < triangles.length; t += 3) {
        // Each side of the triangle, walked down the rows it crosses: the furthest forward any side reaches is the edge.
        for (let e = 0; e < 3; e++) {
            const a = triangles[t + e]! * 3, b = triangles[t + (e + 1) % 3]! * 3;
            const ya = positions[a + 1]!, yb = positions[b + 1]!, za = positions[a + 2]!, zb = positions[b + 2]!;
            const from = Math.ceil((top - Math.max(ya, yb)) / step), to = Math.floor((top - Math.min(ya, yb)) / step);
            for (let r = Math.max(0, from); r <= Math.min(rows - 1, to); r++) {
                const y = top - r * step, share = Math.abs(yb - ya) < 1e-12 ? 0 : (y - ya) / (yb - ya);
                const z = (za + (zb - za) * Math.min(1, Math.max(0, share))) / step;
                if (Number.isNaN(forward[r]!) || z > forward[r]!) forward[r] = z;
            }
        }
    }
    return { forward, top, step };
}

/**
 * The profile in @p box of a picture. @p facing is the way the nose points: -1 toward the picture's left, 1 its right.
 * The box wants the whole head in it with background round it, at least before the face. @p skin is the colour the face's
 * skin is in this picture: given, an edge that is much darker than it just inside is hair or a brim before the face and
 * not the face, and is left out. Throws when it finds no edge.
 */
export function profileLine(rgba: Uint8Array, width: number, height: number, box: readonly number[], facing: -1 | 1, skin?: readonly number[]): ProfileLine {
    const [x0, y0, x1, y1] = [Math.max(0, Math.floor(box[0]!)), Math.max(0, Math.floor(box[1]!)), Math.min(width, Math.ceil(box[2]!)), Math.min(height, Math.ceil(box[3]!))];
    if (!(x1 - x0 > 16 && y1 - y0 > 16)) throw new Error(`the box ${box.join(',')} is too small to hold a profile`);
    // The background is what the box's edge before the face is: the middle value of that column of pixels.
    const edge = facing < 0 ? x0 : x1 - 1;
    const middle = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
    const back = [0, 1, 2].map((k) => middle(Array.from({ length: y1 - y0 }, (_, i) => rgba[((y0 + i) * width + edge) * 4 + k]!)));
    const apart = (x: number, y: number): number => { const at = (y * width + x) * 4; return Math.max(Math.abs(rgba[at]! - back[0]!), Math.abs(rgba[at + 1]! - back[1]!), Math.abs(rgba[at + 2]! - back[2]!)); };
    // Where each row first leaves the background, coming from before the face: three pixels running, so a speck is not an edge.
    const rows = y1 - y0;
    const front = new Float64Array(rows).fill(NaN);
    for (let r = 0; r < rows; r++) {
        let run = 0;
        for (let i = 0; i < x1 - x0; i++) {
            const x = facing < 0 ? x0 + i : x1 - 1 - i;
            run = apart(x, y0 + r) > 28 ? run + 1 : 0;
            if (run === 3) {
                const first = x + 2 * facing;
                // A little inside the edge: a fringe of hair standing before the brow is an edge too, and is not the face's.
                if (skin) {
                    // Looked at a few steps in, as far as a fiftieth of the box each: the wisps at a fringe's edge are pale, the hair behind them is not.
                    const step = Math.max(2, (x1 - x0) / 50);
                    let darkest = Infinity;
                    for (let k = 1; k <= 3; k++) {
                        const inside = Math.min(width - 1, Math.max(0, Math.round(first - k * step * facing)));
                        const at = ((y0 + r) * width + inside) * 4;
                        darkest = Math.min(darkest, 0.3 * rgba[at]! + 0.59 * rgba[at + 1]! + 0.11 * rgba[at + 2]!);
                    }
                    if (darkest < 0.5 * (0.3 * skin[0]! + 0.59 * skin[1]! + 0.11 * skin[2]!)) break;
                }
                front[r] = first;
                break;
            }
        }
    }
    // How far forward the edge is, a row: larger is further toward where the nose points. Smoothed over a few rows.
    const span = Math.max(2, Math.round(rows / 90));
    const forward = new Float64Array(rows).fill(NaN);
    for (let r = 0; r < rows; r++) {
        let sum = 0, n = 0;
        for (let k = -span; k <= span; k++) {
            const v = front[r + k];
            if (v !== undefined && !Number.isNaN(v)) {
                sum += v * facing;
                n++;
            }
        }
        if (n > span) forward[r] = sum / n;
    }
    const found = profilePlaces(forward);
    if (!found) throw new Error('no edge of a head against a plain background was found in the box: give a box with background before the face');
    const at = (r: number): [number, number] => [forward[r]! * facing, y0 + r];
    const landmarks: Record<string, [number, number]> = { noseTip: at(found.tip) };
    if (found.nasion >= 0) landmarks.nasion = at(found.nasion);
    if (found.under >= 0) landmarks.subnasale = at(found.under);
    if (found.chin >= 0) landmarks.chinBottom = at(found.chin);
    const has = (r: number): boolean => r >= 0 && r < rows && !Number.isNaN(forward[r]!);
    const nasion = found.nasion, last = found.chin >= 0 ? found.chin : found.under >= 0 ? found.under : found.tip;
    // The line: from above the brow's dip to a little under the chin, where the edge is still the face's.
    const top = Math.max(0, nasion), bottom = Math.min(rows - 1, last);
    const line: [number, number][] = [];
    for (let r = Math.max(0, Math.round(top)); r <= bottom; r++) if (has(r)) line.push(at(r));
    return { line, landmarks };
}
