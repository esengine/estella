// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  facePaint.ts — a person's skin as a picture: its tone, and what is put on a face — brows, a line along the lids,
 *        shadow, blush, the lips.
 *
 *        The picture is laid out as the template's own mapping lays it, so it is painted once for any person. Each texel
 *        asks where on the shaped body it is, and everything on the face is drawn there from the person's own landmarks:
 *        brows follow the brow they are on, the lips are the mouth's width whatever the mouth, a wider-set eye carries its
 *        line with it. Each thing drawn is a layer of its own colour and strength, which is what makes it something to
 *        choose and change rather than a picture to repaint.
 */
import { FACE_LANDMARKS } from './faceFit';
import type { BaseMesh } from './makehumanData';
import { padTexels, usedTexels } from './skinTexels';
import { clamp01, smoothstep as smooth } from '../../../sdk/src/math/scalar';

/** Colours here are as a picture stores them (sRGB), 0..1. */
type Rgb = readonly [number, number, number];

export interface FaceLayer {
    color?: Rgb;
    /** How much of it shows, 0..1. 0 leaves it off. */
    strength?: number;
}

export interface SkinPaint {
    /** Pixels along a side. Default 2048. */
    size?: number;
    skin?: Rgb;
    /** How much the tone varies over the body, 0..1. Default 0.5. */
    variation?: number;
    brows?: FaceLayer & { /** Millimetres thick where it starts; it thins to its tail. Default 3.4. */ thickness?: number; /** How far the tail runs past the corner of the eye, in millimetres. Default 7. */ tail?: number; /** How much it arches, in millimetres. Default 1. */ arch?: number; /** How far above the corner of the eye it starts, in millimetres. Default 11. */ height?: number; /** How far its inner end sits below that, in millimetres: a level or lowered brow. Default 1. */ slant?: number };
    liner?: FaceLayer & { /** Millimetres. Default 0.9. */ thickness?: number; /** How far the line runs out past the corner, in millimetres. Default 3. */ wing?: number };
    shadow?: FaceLayer;
    /** Shadow smudged along the lower lash line, darkest under the outer half of the eye. Default off. */
    under?: FaceLayer & { /** Millimetres it spreads below the lid. Default 2.5. */ width?: number };
    blush?: FaceLayer;
    /** The scalp under the hair, in the hair's own colour, so that a thin place in the hair shows hair and not skin. Painted on `scalpFaces`. */
    scalp?: FaceLayer;
    /** The template's faces hair grows from, as indices into the base mesh's faces. */
    scalpFaces?: readonly number[];
    lips?: FaceLayer & { /** How much darker the lips are where they meet, 0..1. Default 0.35. */ depth?: number };
}


/** A repeatable value in 0..1 for a place, smooth between the corners of a grid `cell` across. */
function valueNoise(x: number, y: number, z: number, cell: number): number {
    const hash = (i: number, j: number, k: number): number => {
        let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 2147483647);
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
    };
    const fx = x / cell, fy = y / cell, fz = z / cell;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    const tx = fx - ix, ty = fy - iy, tz = fz - iz;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty), sz = tz * tz * (3 - 2 * tz);
    let out = 0;
    for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        out += hash(ix + i, iy + j, iz + k) * (i ? sx : 1 - sx) * (j ? sy : 1 - sy) * (k ? sz : 1 - sz);
    }
    return out;
}

/** How far [x, y] is from the curve through three points (a quadratic that passes through the middle one), and how far along it, 0..1. */
function nearCurve(x: number, y: number, a: readonly number[], m: readonly number[], b: readonly number[]): [number, number] {
    // The control point that makes the curve pass through m at its middle.
    const cx = 2 * m[0]! - (a[0]! + b[0]!) / 2, cy = 2 * m[1]! - (a[1]! + b[1]!) / 2;
    let best = Infinity, at = 0;
    for (let i = 0; i <= 32; i++) {
        const t = i / 32;
        const px = (1 - t) * (1 - t) * a[0]! + 2 * t * (1 - t) * cx + t * t * b[0]!;
        const py = (1 - t) * (1 - t) * a[1]! + 2 * t * (1 - t) * cy + t * t * b[1]!;
        const d = Math.hypot(x - px, y - py);
        if (d < best) { best = d; at = t; }
    }
    return [best, at];
}

/**
 * The skin's picture for the body @p positions gives the template: RGBA, `size` square, rows from the top. Where the
 * template maps nothing the picture is the skin's own tone, so a seam never shows an empty texel.
 */
export function paintSkin(base: BaseMesh, positions: Float32Array, paint: SkinPaint = {}): { size: number; rgba: Uint8Array; surface: Uint8Array } {
    const size = paint.size ?? 2048;
    if (!Number.isInteger(size) || size < 64 || size > 8192) throw new Error(`size ${size} must be a whole number, 64..8192`);
    const skin = paint.skin ?? [0.86, 0.72, 0.65];
    const variation = paint.variation ?? 0.5;
    const mark = (name: string): [number, number, number] => {
        const v = FACE_LANDMARKS[name]!;
        return [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
    };
    const mm = 0.001;
    const [lipTop, lipMid, lipLow, corner] = [mark('upperLipTop'), mark('lipsMid'), mark('lowerLipBottom'), mark('mouthCornerL')];
    const [eyeIn, eyeOut, lidUp, lidLow] = [mark('eyeInnerL'), mark('eyeOuterL'), mark('lidUpperL'), mark('lidLowerL')];
    const cheek = mark('cheekL'), nose = mark('noseTip'), chin = mark('chinBottom'), forehead = mark('forehead');
    const faceDepth = nose[2] - 0.075;

    const brows = { color: [0.2, 0.17, 0.16] as Rgb, strength: 0.85, thickness: 3.4, tail: 7, arch: 1, height: 11, slant: 1, ...paint.brows };
    const liner = { color: [0.1, 0.07, 0.07] as Rgb, strength: 0.85, thickness: 0.9, wing: 3, ...paint.liner };
    const shadow = { color: [0.62, 0.38, 0.36] as Rgb, strength: 0.3, ...paint.shadow };
    const under = { color: [0.42, 0.28, 0.27] as Rgb, strength: 0, width: 2.5, ...paint.under };
    const blush = { color: [0.9, 0.52, 0.5] as Rgb, strength: 0.16, ...paint.blush };
    const lips = { color: [0.74, 0.36, 0.38] as Rgb, strength: 0.9, depth: 0.35, ...paint.lips };

    /** The colour of the skin at a place on the body. */
    const scalp = { color: [0.4, 0.4, 0.43] as Rgb, strength: 0.85, ...paint.scalp };
    // How much each vertex is under hair: all of it inside the scalp's faces, none outside, and a way between along their edge, so
    // the hairline is a soft edge that crosses faces and not the outline of the faces themselves.
    const haired = new Set(paint.scalpFaces ?? []);
    const hairAt = new Float32Array(positions.length / 3);
    if (haired.size > 0) {
        const touched = new Float32Array(hairAt.length), near: number[][] = Array.from({ length: hairAt.length }, () => []);
        base.faces.forEach((face, faceIndex) => {
            if (face.group !== 'body') return;
            face.v.forEach((v, i) => { touched[v] = touched[v]! + 1; if (haired.has(faceIndex)) hairAt[v] = hairAt[v]! + 1; near[v]!.push(face.v[(i + 1) % face.v.length]!); });
        });
        for (let v = 0; v < hairAt.length; v++) if (touched[v]! > 0) hairAt[v] = hairAt[v]! / touched[v]!;
        for (let pass = 0; pass < 2; pass++) {
            const last = Float32Array.from(hairAt);
            for (let v = 0; v < hairAt.length; v++) {
                if (near[v]!.length === 0) continue;
                let sum = 0;
                for (const j of near[v]!) sum += last[j]!;
                hairAt[v] = (last[v]! + sum / near[v]!.length) / 2;
            }
        }
    }
    // Which vertices are the mouth's hollow: found from well inside it, outward over the skin as far as the lips. Told by depth
    // alone, the cheek beside the mouth is as far back as the hollow behind it, and was painted dark with it.
    const hollowAt = new Uint8Array(positions.length / 3);
    {
        const beside: number[][] = Array.from({ length: hollowAt.length }, () => []);
        for (const face of base.faces) {
            if (face.group !== 'body') continue;
            face.v.forEach((v, i) => { beside[v]!.push(face.v[(i + 1) % face.v.length]!, face.v[(i + face.v.length - 1) % face.v.length]!); });
        }
        const w = corner[0] * 1.02;
        // How far behind the lips' own surface a vertex is, where it is between the corners of the mouth.
        const behindLips = (v: number): number => { const u = Math.abs(positions[v * 3]!) / w; return lipMid[2] - (lipMid[2] - corner[2]) * Math.min(1, u * u) - positions[v * 3 + 2]!; };
        const queue: number[] = [];
        for (let v = 0; v < hollowAt.length; v++) {
            if (beside[v]!.length === 0) continue;
            const deep = lipMid[2] - positions[v * 3 + 2]!;
            // Between the corners and within a few millimetres of the lips' line, the only skin this far behind them is inside the
            // mouth: the hollow is shallow in the middle, a centimetre deep, and deepest out past the corners.
            if (Math.abs(positions[v * 3]!) < w * 0.85 && Math.abs(positions[v * 3 + 1]! - lipMid[1]) < 4 * mm && behindLips(v) > 4 * mm && deep < 45 * mm) { hollowAt[v] = 1; queue.push(v); }
        }
        while (queue.length > 0) {
            for (const next of beside[queue.pop()!]!) {
                if (hollowAt[next]) continue;
                const far = Math.hypot(positions[next * 3]! - lipMid[0], positions[next * 3 + 1]! - lipMid[1], positions[next * 3 + 2]! - lipMid[2]);
                // The lips are where it stops: their surface is under 3 mm back, and anything past them is the face.
                if (behindLips(next) < 3 * mm || far > 0.09) continue;
                hollowAt[next] = 1;
                queue.push(next);
            }
        }
    }
    const shade = (px: number, py: number, pz: number, out: Float32Array, underHair: number, inHollow: number): void => {
        // Tone: broad patches a little warmer or cooler, and a finer mottle, which is what keeps skin from reading as plastic.
        const broad = valueNoise(px, py, pz, 0.06) - 0.5, fine = valueNoise(px, py, pz, 0.004) - 0.5;
        const warm = 1 + broad * 0.07 * variation, mottle = 1 + fine * 0.035 * variation;
        let r = skin[0] * warm * mottle, g = skin[1] * (1 + broad * 0.02 * variation) * mottle, b = skin[2] * (1 - broad * 0.04 * variation) * mottle;
        const lay = (c: Rgb, a: number): void => { r += (c[0] - r) * a; g += (c[1] - g) * a; b += (c[2] - b) * a; };
        if (underHair > 0) lay(scalp.color, scalp.strength * smooth(0.25, 0.75, underHair));
        const x = Math.abs(px);
        // Everything below is on the front of the head, between the chin and the top of the forehead.
        let insideMouth = false;
        const onFace = pz > faceDepth && py > chin[1] - 0.01 && py < forehead[1] + 0.05 ? 1 : 0;
        if (onFace) {
            // Blush over the cheek, and a little of it on the tip of the nose.
            if (blush.strength > 0) {
                const cx = cheek[0] * 0.62, cy = lidLow[1] - 0.026;
                lay(blush.color, blush.strength * Math.exp(-(((x - cx) / 0.02) ** 2 + ((py - cy) / 0.016) ** 2)));
                lay(blush.color, blush.strength * 0.5 * Math.exp(-((px / 0.008) ** 2 + ((py - nose[1]) / 0.007) ** 2)));
            }
            // Shadow on the lid: from the lash line up toward the brow, fading, and out past the corner.
            if (shadow.strength > 0) {
                const [d, t] = nearCurve(x, py, eyeIn, [lidUp[0], lidUp[1] + 1.5 * mm], [eyeOut[0] + 4 * mm, eyeOut[1] + 2.5 * mm]);
                const above = py > lidLow[1] ? 1 : 0;
                lay(shadow.color, shadow.strength * above * (1 - smooth(1 * mm, 6.5 * mm, d)) * (0.45 + 0.55 * t));
            }
            // Under the eye: a smudge along the lower lash line, fading downward, strongest under the outer half.
            if (under.strength > 0) {
                const [d, t] = nearCurve(x, py, [eyeIn[0] + 1 * mm, eyeIn[1]], [lidLow[0], lidLow[1] - 0.4 * mm], [eyeOut[0] + 1.5 * mm, eyeOut[1] + 0.3 * mm]);
                const below = py < lidLow[1] + 0.6 * mm || t > 0.85 ? 1 : 0;
                lay(under.color, under.strength * below * (1 - smooth(0.4 * mm, under.width * mm, d)) * (0.35 + 0.65 * smooth(0.15, 0.7, t)) * (t >= 0.999 ? 0 : 1));
            }
            // The line along the upper lid, thickening outward and running on into a wing.
            if (liner.strength > 0) {
                const end = [eyeOut[0] + liner.wing * mm, eyeOut[1] + liner.wing * 0.55 * mm];
                const [d, t] = nearCurve(x, py, [eyeIn[0], eyeIn[1] + 0.4 * mm], [lidUp[0], lidUp[1] + 0.3 * mm], end);
                const thick = liner.thickness * mm * (0.45 + 0.75 * t) * (t > 0.92 ? (1 - t) / 0.08 : 1);
                lay(liner.color, liner.strength * (1 - smooth(thick * 0.6, thick * 1.5, d)));
                // And faintly under the outer third of the eye.
                const [dl, tl] = nearCurve(x, py, eyeIn, [lidLow[0], lidLow[1] - 0.3 * mm], eyeOut);
                lay(liner.color, liner.strength * 0.35 * smooth(0.55, 0.9, tl) * (1 - smooth(0.3 * mm, 1.1 * mm, dl)));
            }
            // A brow: from above the inner corner, over the arch, to a tail past the brow bone. Its hairs are streaks along it.
            if (brows.strength > 0) {
                // Placed from the eye it is over: a brow sits a finger's width above the lid, whatever the brow bone does.
                const rise = brows.height * mm;
                const a = [eyeIn[0] - 1.5 * mm, eyeIn[1] + rise - brows.slant * mm], m = [lidUp[0] + 3 * mm, lidUp[1] + rise * 0.72 + brows.arch * mm];
                const b = [eyeOut[0] + brows.tail * mm, eyeOut[1] + rise * 0.7];
                const [d, t] = nearCurve(x, py, a, m, b);
                const thick = brows.thickness * mm * (t < 0.12 ? 0.55 + 0.45 * (t / 0.12) : 1 - 0.62 * smooth(0.35, 1, t)) * 0.5;
                const hairs = 0.72 + 0.28 * valueNoise(x * 9 + py * 5, py * 9 - x * 5, 0, 0.0035);
                lay(brows.color, brows.strength * hairs * (1 - smooth(thick * 0.55, thick * 1.35, d)) * (t >= 0.999 || t <= 0.001 ? 0 : 1));
            }
            // The lips: the mouth's own width, a bow in the upper, fuller below, darker where they meet.
            {
                const w = corner[0] * 1.02, u = x / w;
                // Behind the lips is the inside of the mouth, dark whatever is on them: left the skin's colour it shows as a pale line where
                // they part. The lips fall back toward the corners, so how far behind is measured from their surface at this width: the
                // crease where they meet darkens from just behind it, and all is dark 3 mm in.
                const behind = lipMid[2] - (lipMid[2] - corner[2]) * u * u - pz;
                // The hollow itself, wherever it lies: taller than the crease, and running out past the corners inside the cheeks.
                const hollow = inHollow > 0.5;
                const dark = hollow ? 1 : u < 0.95 && Math.abs(py - lipMid[1]) < 3 * mm && behind < 30 * mm ? smooth(0.8 * mm, 3 * mm, behind) : 0;
                if (dark < 1 && u < 1 && lips.strength > 0) {
                    const up = (lipTop[1] - lipMid[1]) * (1 - u ** 2.4) * (1 - 0.2 * Math.exp(-((u / 0.2) ** 2)));
                    const low = (lipMid[1] - lipLow[1]) * 0.92 * (1 - u ** 2) ** 0.75;
                    const dy = py - lipMid[1];
                    const edge = 0.5 * mm;
                    const inside = dy >= 0 ? 1 - smooth(up - edge, up + edge, dy) : 1 - smooth(low - edge, low + edge, -dy);
                    const meet = 1 - lips.depth * Math.exp(-((dy / (1.1 * mm)) ** 2));
                    lay([lips.color[0] * meet, lips.color[1] * meet, lips.color[2] * meet], lips.strength * inside * (1 - smooth(0.9, 1, u)));
                }
                // Over whatever is on the lips: the crease is dark on a painted mouth and a bare one alike.
                if (dark > 0) { lay([0.2, 0.07, 0.07], dark); insideMouth = dark > 0.3; }
            }
        }
        out[0] = clamp01(r); out[1] = clamp01(g); out[2] = clamp01(b);
        // How rough: skin is duller than it looks, the lips are wet, the nose and brow shine a little, and under the hair nothing shines.
        let rough = 0.58 + (valueNoise(px, py, pz, 0.012) - 0.5) * 0.08;
        if (onFace) {
            rough -= 0.1 * Math.exp(-((px / 0.014) ** 2 + ((py - nose[1]) / 0.03) ** 2));
            const w = corner[0] * 1.02, u = x / w, dy = py - lipMid[1];
            if (u < 1 && dy < (lipTop[1] - lipMid[1]) && dy > -(lipMid[1] - lipLow[1])) rough = 0.3;
            // Nothing shines back out of a closed mouth: a wet crease there reads as a bright line between the lips.
            if (insideMouth) rough = 0.9;
        }
        rough += (0.8 - rough) * smooth(0.25, 0.75, underHair);
        out[3] = clamp01(rough);
    };

    const rgba = new Uint8Array(size * size * 4);
    // Occlusion, roughness, metal, as a model's surface map has them: all of the skin is open and none of it metal.
    const surface = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) { surface[i * 4] = 255; surface[i * 4 + 1] = 148; surface[i * 4 + 2] = 0; surface[i * 4 + 3] = 255; }
    const done = new Uint8Array(size * size);
    const color = new Float32Array(4);
    for (let i = 0; i < size * size; i++) { rgba[i * 4] = Math.round(skin[0] * 255); rgba[i * 4 + 1] = Math.round(skin[1] * 255); rgba[i * 4 + 2] = Math.round(skin[2] * 255); rgba[i * 4 + 3] = 255; }
    base.faces.forEach((face) => {
        if (face.group !== 'body' || face.uv.length !== face.v.length) return;
        for (let k = 1; k + 1 < face.v.length; k++) {
            const tri = [0, k, k + 1];
            const u = tri.map((c) => base.uvs[face.uv[c]! * 2]! * size), v = tri.map((c) => (1 - base.uvs[face.uv[c]! * 2 + 1]!) * size);
            const p = tri.map((c) => face.v[c]! * 3);
            const area = (u[1]! - u[0]!) * (v[2]! - v[0]!) - (u[2]! - u[0]!) * (v[1]! - v[0]!);
            if (Math.abs(area) < 1e-9) continue;
            const x0 = Math.max(0, Math.floor(Math.min(u[0]!, u[1]!, u[2]!)) - 1), x1 = Math.min(size - 1, Math.ceil(Math.max(u[0]!, u[1]!, u[2]!)) + 1);
            const y0 = Math.max(0, Math.floor(Math.min(v[0]!, v[1]!, v[2]!)) - 1), y1 = Math.min(size - 1, Math.ceil(Math.max(v[0]!, v[1]!, v[2]!)) + 1);
            for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
                const cx = x + 0.5, cy = y + 0.5;
                const w0 = ((u[1]! - cx) * (v[2]! - cy) - (u[2]! - cx) * (v[1]! - cy)) / area;
                const w1 = ((u[2]! - cx) * (v[0]! - cy) - (u[0]! - cx) * (v[2]! - cy)) / area;
                const w2 = 1 - w0 - w1;
                // A texel just outside the triangle is painted too, unless a triangle that holds it has painted it: the
                // mapping's seams then read their own side's colour and not the page's.
                const within = w0 >= 0 && w1 >= 0 && w2 >= 0;
                if (!within && (done[y * size + x] || w0 < -0.6 || w1 < -0.6 || w2 < -0.6)) continue;
                shade(
                    w0 * positions[p[0]!]! + w1 * positions[p[1]!]! + w2 * positions[p[2]!]!,
                    w0 * positions[p[0]! + 1]! + w1 * positions[p[1]! + 1]! + w2 * positions[p[2]! + 1]!,
                    w0 * positions[p[0]! + 2]! + w1 * positions[p[1]! + 2]! + w2 * positions[p[2]! + 2]!, color,
                    w0 * hairAt[p[0]! / 3]! + w1 * hairAt[p[1]! / 3]! + w2 * hairAt[p[2]! / 3]!,
                    w0 * hollowAt[p[0]! / 3]! + w1 * hollowAt[p[1]! / 3]! + w2 * hollowAt[p[2]! / 3]!);
                const at = (y * size + x) * 4;
                rgba[at] = Math.round(color[0]! * 255); rgba[at + 1] = Math.round(color[1]! * 255); rgba[at + 2] = Math.round(color[2]! * 255);
                surface[at + 1] = Math.round(color[3]! * 255);
                if (within) done[y * size + x] = 1;
            }
        }
    });
    // What no face uses takes what is beside it, so no seam reads the page's colour.
    const used = usedTexels(base, size);
    padTexels(rgba, used, size);
    padTexels(surface, used, size);
    return { size, rgba, surface };
}

/**
 * Pores, as a normal map that repeats: laid many times over the skin by the Skin shader's detail map. Read as data.
 * Its bumps are the same size all over the picture and come round at its edges.
 */
export function poreNormals(size = 256, depth = 1): Uint8Array {
    if (!Number.isInteger(size) || size < 16 || size > 2048) throw new Error(`size ${size} must be a whole number, 16..2048`);
    // A height that repeats: cells of a jittered grid, each a small pit.
    const cells = Math.max(4, Math.round(size / 9));
    const pit = (cx: number, cy: number): [number, number, number] => {
        let h = Math.imul(((cx % cells) + cells) % cells, 374761393) ^ Math.imul(((cy % cells) + cells) % cells, 668265263);
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        const a = ((h ^ (h >>> 16)) >>> 0) / 4294967295;
        h = Math.imul(h ^ 0x9e3779b9, 2246822519);
        const b = ((h ^ (h >>> 15)) >>> 0) / 4294967295;
        return [cx + 0.2 + a * 0.6, cy + 0.2 + b * 0.6, 0.5 + 0.5 * a];
    };
    const height = (x: number, y: number): number => {
        const gx = (x / size) * cells, gy = (y / size) * cells;
        let out = 0;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
            const [px, py, deep] = pit(Math.floor(gx) + i, Math.floor(gy) + j);
            const d = Math.hypot(gx - px, gy - py) / 0.42;
            if (d < 1) out -= deep * (1 - d * d) ** 2;
        }
        return out;
    };
    const out = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const dx = (height(x + 1, y) - height(x - 1, y)) * depth * 1.4, dy = (height(x, y - 1) - height(x, y + 1)) * depth * 1.4;
        const l = Math.hypot(dx, dy, 1), at = (y * size + x) * 4;
        out[at] = Math.round((-dx / l * 0.5 + 0.5) * 255); out[at + 1] = Math.round((-dy / l * 0.5 + 0.5) * 255); out[at + 2] = Math.round((1 / l * 0.5 + 0.5) * 255); out[at + 3] = 255;
    }
    return out;
}
