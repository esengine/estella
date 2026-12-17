// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  profileLine.ts
 * @brief Reads a face's profile edge from a picture against a plain background, and finds nose tip, nasion, subnasale and chin.
 *
 * Landmark detectors place profile midline points millimetres off the edge; the edge itself is exact. Needs a plain
 * background; hair across the brow hides the brow.
 */

export interface ProfileLine {
    /** The edge from the nasion down to the chin (or the lowest landmark found), one point per row, in picture pixels. */
    line: [number, number][];
    /** Landmarks found on it, by the names a face fit uses; missing ones are left out. */
    landmarks: Record<string, [number, number]>;
}

/** The edge rows of the profile landmarks; -1 where one was not found. */
export interface ProfilePlaces { tip: number; nasion: number; under: number; chin: number }

/**
 * Landmarks on an edge given its forward reach per row, in row units (slope 1 is 45 degrees), NaN where there is no edge.
 * Used on both a picture's edge and a head's own, so places match. Null when there is no nose.
 */
export function profilePlaces(forward: Float64Array): ProfilePlaces | null {
    const rows = forward.length;
    const has = (r: number): boolean => r >= 0 && r < rows && !Number.isNaN(forward[r]!);
    // Nose tip: the most forward row in the middle 60%, away from brims and collars.
    let tip = -1;
    for (let r = Math.round(rows * 0.2); r < Math.round(rows * 0.8); r++) if (has(r) && (tip < 0 || forward[r]! > forward[tip]!)) tip = r;
    if (tip < 0) return null;
    const extreme = (from: number, to: number, back: boolean): number => {
        let best = -1;
        for (let r = Math.max(0, Math.round(Math.min(from, to))); r <= Math.min(rows - 1, Math.round(Math.max(from, to))); r++) {
            if (has(r) && (best < 0 || (back ? forward[r]! < forward[best]! : forward[r]! > forward[best]!))) best = r;
        }
        return best;
    };
    // Nasion is searched above the tip, subnasale below it, in units of this face's nose length.
    const nasion = extreme(tip - rows * 0.3, tip - rows * 0.05, true);
    if (nasion < 0 || nasion >= tip) return { tip, nasion: -1, under: -1, chin: -1 };
    const nose = tip - nasion;
    const under = extreme(tip + 2, tip + nose * 0.4, true);
    let chin = -1;
    if (under >= 0) {
        // The chin ends where the edge first recedes faster than it descends over a third of a nose length (a lower-lip fold
        // recedes as fast, but not as far); the landmark is a little into that stretch.
        const span = Math.max(3, Math.round(nose * 0.35));
        for (let r = Math.round(under + nose * 0.9); r + span < rows && r < under + nose * 3; r++) {
            if (!has(r) || !has(r + span)) continue;
            if (forward[r]! - forward[r + span]! > span) { chin = r + Math.round(span * 0.6); break; }
        }
    }
    return { tip, nasion, under, chin };
}

/** A head's own profile: its forward (+z) reach per row, one row per @p step metres from the top, in row units. */
export function headProfile(positions: Float32Array, triangles: readonly number[], step = 0.00025): { forward: Float64Array; top: number; step: number } {
    let top = -Infinity, bottom = Infinity;
    for (const v of triangles) { top = Math.max(top, positions[v * 3 + 1]!); bottom = Math.min(bottom, positions[v * 3 + 1]!); }
    const rows = Math.max(1, Math.ceil((top - bottom) / step) + 1);
    const forward = new Float64Array(rows).fill(NaN);
    for (let t = 0; t < triangles.length; t += 3) {
        // Rasterize each triangle edge across rows, keeping the most forward z.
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
 * The profile inside @p box, which must hold the whole head with background before the face. @p facing: -1 nose left, 1
 * right. With @p skin, an edge much darker just inside is hair or a brim, not the face, and is skipped. Throws when no edge
 * is found.
 */
export function profileLine(rgba: Uint8Array, width: number, height: number, box: readonly number[], facing: -1 | 1, skin?: readonly number[]): ProfileLine {
    const [x0, y0, x1, y1] = [Math.max(0, Math.floor(box[0]!)), Math.max(0, Math.floor(box[1]!)), Math.min(width, Math.ceil(box[2]!)), Math.min(height, Math.ceil(box[3]!))];
    if (!(x1 - x0 > 16 && y1 - y0 > 16)) throw new Error(`the box ${box.join(',')} is too small to hold a profile`);
    // Background: the median of the box's column before the face.
    const edge = facing < 0 ? x0 : x1 - 1;
    const middle = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
    const back = [0, 1, 2].map((k) => middle(Array.from({ length: y1 - y0 }, (_, i) => rgba[((y0 + i) * width + edge) * 4 + k]!)));
    const apart = (x: number, y: number): number => { const at = (y * width + x) * 4; return Math.max(Math.abs(rgba[at]! - back[0]!), Math.abs(rgba[at + 1]! - back[1]!), Math.abs(rgba[at + 2]! - back[2]!)); };
    // Each row's first departure from background, needing three pixels in a row so a speck is not an edge.
    const rows = y1 - y0;
    const front = new Float64Array(rows).fill(NaN);
    for (let r = 0; r < rows; r++) {
        let run = 0;
        for (let i = 0; i < x1 - x0; i++) {
            const x = facing < 0 ? x0 + i : x1 - 1 - i;
            run = apart(x, y0 + r) > 28 ? run + 1 : 0;
            if (run === 3) {
                const first = x + 2 * facing;
                // A hair fringe before the brow is an edge too: sample three steps (a fiftieth of the box each) inside,
                // past the pale wisps, and reject it if darker than half the skin.
                if (skin) {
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
    // Forward reach per row (larger is toward the nose), smoothed over a few rows.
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
    const top = Math.max(0, nasion), bottom = Math.min(rows - 1, last);
    const line: [number, number][] = [];
    for (let r = Math.max(0, Math.round(top)); r <= bottom; r++) if (has(r)) line.push(at(r));
    return { line, landmarks };
}
