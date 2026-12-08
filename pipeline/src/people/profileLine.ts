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

/**
 * The profile in @p box of a picture. @p facing is the way the nose points: -1 toward the picture's left, 1 its right.
 * The box wants the whole head in it with background round it, at least before the face. Throws when it finds no edge.
 */
export function profileLine(rgba: Uint8Array, width: number, height: number, box: readonly number[], facing: -1 | 1): ProfileLine {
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
            if (run === 3) { front[r] = x + 2 * facing; break; }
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
    const has = (r: number): boolean => r >= 0 && r < rows && !Number.isNaN(forward[r]!);
    // The tip of the nose: the furthest forward the edge gets, away from the top and bottom of the box where a brim or a collar is.
    let tip = -1;
    for (let r = Math.round(rows * 0.2); r < Math.round(rows * 0.8); r++) if (has(r) && (tip < 0 || forward[r]! > forward[tip]!)) tip = r;
    if (tip < 0) throw new Error('no edge of a head against a plain background was found in the box: give a box with background before the face');

    // The furthest back, or forward, the edge gets between two rows.
    const extreme = (from: number, to: number, back: boolean): number => {
        let best = -1;
        for (let r = Math.max(0, Math.round(Math.min(from, to))); r <= Math.min(rows - 1, Math.round(Math.max(from, to))); r++) {
            if (has(r) && (best < 0 || (back ? forward[r]! < forward[best]! : forward[r]! > forward[best]!))) best = r;
        }
        return best;
    };
    const at = (r: number): [number, number] => [forward[r]! * facing, y0 + r];
    const landmarks: Record<string, [number, number]> = { noseTip: at(tip) };
    // Each place is looked for in the stretch of the edge a face keeps it in, measured in lengths of this face's own nose:
    // the dip between the eyes above the tip, then down from it the dip under the nose, the lips, the fold, the chin.
    const nasion = extreme(tip - rows * 0.3, tip - rows * 0.05, true);
    let last = tip;
    if (nasion >= 0 && nasion < tip) {
        const nose = tip - nasion;
        landmarks.nasion = at(nasion);
            const under = extreme(tip + 2, tip + nose * 0.4, true);
        if (under >= 0) {
            landmarks.subnasale = at(under);
            last = under;
            // Under the chin the edge runs back toward the neck. Where it has gone back half a nose's length behind the dip
            // under the nose, below the mouth, the face has ended: the lips and the chin between are told by the line, not named,
            // since which rise of the edge is a lip and which the chin is not to be had from the edge alone.
            for (let r = Math.round(under + nose * 0.9); r < rows && r < under + nose * 3; r++) {
                if (!has(r)) continue;
                if (forward[r]! < forward[under]! - nose * 0.45) { landmarks.chinBottom = at(r); last = r; break; }
            }
        }
    }
    // The line: from above the brow's dip to a little under the chin, where the edge is still the face's.
    const top = Math.max(0, nasion), bottom = Math.min(rows - 1, last);
    const line: [number, number][] = [];
    for (let r = Math.max(0, Math.round(top)); r <= bottom; r++) if (has(r)) line.push(at(r));
    return { line, landmarks };
}
