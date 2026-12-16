// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  lashPicture.ts — the picture a person's upper lashes are cut from: single hairs on a clear ground.
 *
 *        The lash cards are mapped with u along the lid, inner corner to outer, and v from the root to the tip (the person
 *        step lays them out so). Each hair rises from the root, tapers to nothing, and leans toward the outer corner the
 *        further out it grows, as lashes are combed; a few gather in clumps, as mascara gathers them. Alpha is the hair, so
 *        a cutout material draws hairs and not the card. The roots crowd into a solid line along the lid.
 */

export interface LashPicture {
    width: number;
    height: number;
    /** Four bytes a pixel, rows from the top: the root along the top row, the tips toward the bottom. */
    rgba: Uint8Array;
}

/** Lashes, @p density of them across the lid, drawn into a picture @p width by @p height. */
export function lashPicture(density = 120, width = 512, height = 128, seed = 7): LashPicture {
    if (!(Number.isInteger(density) && density >= 10 && density <= 400)) throw new Error(`lashes.density ${density} must be a whole number of lashes, 10..400`);
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) { rgba[i * 4] = 255; rgba[i * 4 + 1] = 255; rgba[i * 4 + 2] = 255; }
    let state = seed >>> 0 || 1;
    const random = (): number => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967296; };
    const alpha = new Float32Array(width * height);
    for (let n = 0; n < density; n++) {
        // Spread evenly with a little jitter, fewer and shorter at the inner corner, longest past the middle.
        const u = (n + 0.2 + random() * 0.6) / density;
        const long = 0.55 + 0.45 * Math.sin(Math.min(1, u * 1.15) * Math.PI * 0.62) * (0.8 + random() * 0.2);
        const lean = (u - 0.25) * 0.42 + (random() - 0.5) * 0.06;
        const root = 0.8 + random() * 0.6;
        const steps = Math.ceil(long * height * 1.5);
        for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            // A curve: the lean grows with the square of how far out, so the root stands and the tip sweeps.
            const x = (u + lean * t * t) * width, y = t * long * (height - 1);
            const half = root * (1 - t) ** 1.3 + 0.35;
            const x0 = Math.max(0, Math.floor(x - half - 1)), x1 = Math.min(width - 1, Math.ceil(x + half + 1));
            const row = Math.round(y);
            if (row < 0 || row >= height) continue;
            for (let px = x0; px <= x1; px++) {
                const cover = Math.max(0, Math.min(1, half + 0.5 - Math.abs(px + 0.5 - x)));
                const k = row * width + px;
                alpha[k] = Math.max(alpha[k]!, cover * (t > 0.9 ? (1 - t) / 0.1 : 1));
            }
        }
    }
    // The roots crowd into a dark line along the lid, as they do on a real lid, before the hairs part.
    for (let y = 0; y < height; y++) {
        const t = y / (height - 1), band = 1 - Math.max(0, Math.min(1, (t - 0.03) / 0.06));
        for (let x = 0; x < width; x++) alpha[y * width + x] = Math.max(alpha[y * width + x]!, band);
    }
    for (let i = 0; i < width * height; i++) rgba[i * 4 + 3] = Math.round(alpha[i]! * 255);
    return { width, height, rgba };
}
