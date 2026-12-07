// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  skinTexels.ts — which texels of a skin's picture the body uses, and the rest filled from them.
 *
 *        A picture is read between its texels and from smaller copies of itself, so a texel no face uses is read all the
 *        same wherever it lies beside one that is used: at every seam of the mapping, and round the hole the mouth leaves in
 *        it. Left the page's colour, it shows on the body as a pale line along the seam.
 */
import type { BaseMesh } from './makehumanData';

/** One byte a texel of a square picture @p size a side: 1 where a face of the body's skin covers the texel's middle. */
export function usedTexels(base: BaseMesh, size: number): Uint8Array {
    const used = new Uint8Array(size * size);
    for (const face of base.faces) {
        if (face.group !== 'body' || face.uv.length !== face.v.length) continue;
        for (let k = 1; k + 1 < face.v.length; k++) {
            const tri = [0, k, k + 1];
            const u = tri.map((c) => base.uvs[face.uv[c]! * 2]! * size), v = tri.map((c) => (1 - base.uvs[face.uv[c]! * 2 + 1]!) * size);
            const area = (u[1]! - u[0]!) * (v[2]! - v[0]!) - (u[2]! - u[0]!) * (v[1]! - v[0]!);
            if (Math.abs(area) < 1e-9) continue;
            const x0 = Math.max(0, Math.floor(Math.min(u[0]!, u[1]!, u[2]!))), x1 = Math.min(size - 1, Math.ceil(Math.max(u[0]!, u[1]!, u[2]!)));
            const y0 = Math.max(0, Math.floor(Math.min(v[0]!, v[1]!, v[2]!))), y1 = Math.min(size - 1, Math.ceil(Math.max(v[0]!, v[1]!, v[2]!)));
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const cx = x + 0.5, cy = y + 0.5;
                    const w0 = ((u[1]! - cx) * (v[2]! - cy) - (u[2]! - cx) * (v[1]! - cy)) / area;
                    const w1 = ((u[2]! - cx) * (v[0]! - cy) - (u[0]! - cx) * (v[2]! - cy)) / area;
                    if (w0 >= 0 && w1 >= 0 && 1 - w0 - w1 >= 0) used[y * size + x] = 1;
                }
            }
        }
    }
    return used;
}

/**
 * Fills the texels @p used does not mark from the used ones beside them, in place, @p reach texels outward: each takes the
 * mean of its filled neighbours. Default reach is a sixty-fourth of the side, which a picture can be halved five times over
 * before a seam reads past it.
 */
export function padTexels(rgba: Uint8Array, used: Uint8Array, size: number, reach = Math.ceil(size / 64)): void {
    const filled = Uint8Array.from(used);
    let edge: number[] = [];
    for (let i = 0; i < size * size; i++) if (!filled[i]) edge.push(i);
    for (let pass = 0; pass < reach && edge.length > 0; pass++) {
        const now: number[] = [], later: number[] = [];
        for (const texel of edge) {
            const x = texel % size, y = (texel - x) / size;
            let from = 0, r = 0, g = 0, b = 0;
            for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= size || ny >= size || !filled[ny * size + nx]) continue;
                const at = (ny * size + nx) * 4;
                from++; r += rgba[at]!; g += rgba[at + 1]!; b += rgba[at + 2]!;
            }
            if (from > 0) now.push(texel, Math.round(r / from), Math.round(g / from), Math.round(b / from));
            else later.push(texel);
        }
        for (let i = 0; i < now.length; i += 4) {
            const texel = now[i]!;
            rgba[texel * 4] = now[i + 1]!; rgba[texel * 4 + 1] = now[i + 2]!; rgba[texel * 4 + 2] = now[i + 3]!;
            filled[texel] = 1;
        }
        edge = later;
    }
}
