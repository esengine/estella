// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  faceProject.ts
 * @brief Projects the fitted pictures onto the head's skin texture through each picture's camera (faceFit.ts).
 *
 * Square-on views weigh most, glancing ones little, occluded ones not at all; an unseen side mirrors the other. The rest of
 * the body keeps its texture, matched to the face's tone. Baked-in picture lighting is partly removed (`flatten`).
 */
import { pictureRows, type FaceCamera } from './faceFit';
import type { BaseMesh } from './makehumanData';
import { padTexels, usedTexels } from './skinTexels';
import { FACE_MESH_EDGE } from './faceMeshMap';

export interface SkinPicture {
    /** RGBA (sRGB), rows from the top. */
    rgba: Uint8Array;
    width: number;
    height: number;
    /** The fit's camera for this picture. */
    camera: FaceCamera;
    /** The detected face mesh in pixels; when given, only pixels inside the face edge are used (not hair or collar). */
    mesh?: readonly (readonly [number, number])[];
    /** Relative weight among the pictures. Default 1. */
    weight?: number;
}

export interface SkinProjectOptions {
    /** Head skin vertices; only faces among them are painted. */
    region: readonly number[];
    /** Blend of projected over existing colour, 0..1. Default 1. */
    strength?: number;
    /** Weight of the mirrored side where no picture saw a place, relative to a seen place. Default 0.6; 0 disables. */
    mirror?: number;
    /**
     * How much baked picture lighting is removed, 0..1: broad patches lighter or darker than the whole are pulled toward it
     * (brows, lids and lips are too small to count). Default 0.5; 0 copies the picture as is.
     */
    flatten?: number;
    /** Match the unseen body's tone to the projected face. Default true. */
    matchTone?: boolean;
}

export interface SkinProjection {
    size: number;
    rgba: Uint8Array;
    /** Per-texel share from the pictures, 0..255. */
    coverage: Uint8Array;
    /** Per-channel multiplier applied to the rest of the body; [1, 1, 1] when not matched. */
    tone: [number, number, number];
}

const RAD = Math.PI / 180;
const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };


/** A prepared picture: camera rows, a depth buffer of the head, and its face mask. */
interface Seen {
    picture: SkinPicture;
    rows: number[];
    toward: [number, number, number];
    weight: number;
    /** Nearest-skin depth per cell of a grid over the picture, `fine` cells per pixel. */
    depth: Float32Array;
    fine: number;
    cols: number;
    lines: number;
    /** Per pixel, 0..1 how far inside the face edge; null without a mesh. */
    inside: Float32Array | null;
}

/**
 * @p under (square RGBA in template UVs) with the head painted from @p pictures. @p positions is the shaped body, in metres,
 * the pictures' cameras were fitted on.
 */
export function projectSkin(base: BaseMesh, positions: Float32Array, under: { size: number; rgba: Uint8Array }, pictures: readonly SkinPicture[], options: SkinProjectOptions): SkinProjection {
    const size = under.size;
    if (under.rgba.length !== size * size * 4) throw new Error(`the skin's picture is ${size} a side and has ${under.rgba.length} bytes, not ${size * size * 4}`);
    if (pictures.length === 0) throw new Error('painting skin from pictures needs at least one picture');
    if (options.region.length === 0) throw new Error('`region` names no vertex to paint');
    pictures.forEach((p, i) => { if (p.rgba.length !== p.width * p.height * 4) throw new Error(`picture ${i} is ${p.width}x${p.height} and has ${p.rgba.length} bytes, not ${p.width * p.height * 4}`); });
    const strength = options.strength ?? 1, mirror = options.mirror ?? 0.6, flatten = options.flatten ?? 0.5;
    const count = positions.length / 3;
    const inRegion = new Uint8Array(count);
    for (const v of options.region) { if (!(v >= 0 && v < count)) throw new Error(`the template has no vertex ${v}`); inRegion[v] = 1; }

    // Head skin triangles and area-weighted vertex normals.
    const triangles: number[] = [], corners: number[] = [];
    const normals = new Float32Array(count * 3);
    for (const face of base.faces) {
        if (face.group !== 'body' || !face.v.every((v) => inRegion[v])) continue;
        for (let k = 1; k + 1 < face.v.length; k++) {
            const [a, b, c] = [face.v[0]!, face.v[k]!, face.v[k + 1]!];
            triangles.push(a, b, c);
            if (face.uv.length === face.v.length) corners.push(face.uv[0]!, face.uv[k]!, face.uv[k + 1]!);
            else corners.push(-1, -1, -1);
            const ux = positions[b * 3]! - positions[a * 3]!, uy = positions[b * 3 + 1]! - positions[a * 3 + 1]!, uz = positions[b * 3 + 2]! - positions[a * 3 + 2]!;
            const vx = positions[c * 3]! - positions[a * 3]!, vy = positions[c * 3 + 1]! - positions[a * 3 + 1]!, vz = positions[c * 3 + 2]! - positions[a * 3 + 2]!;
            const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
            for (const v of [a, b, c]) for (let i = 0; i < 3; i++) normals[v * 3 + i] = normals[v * 3 + i]! + n[i]!;
        }
    }
    for (let v = 0; v < count; v++) {
        const long = Math.hypot(normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!) || 1;
        for (let i = 0; i < 3; i++) normals[v * 3 + i] = normals[v * 3 + i]! / long;
    }

    const seen: Seen[] = pictures.map((picture) => {
        const c = picture.camera, rows = pictureRows(c.yaw * RAD, c.pitch * RAD, c.roll * RAD);
        const toward: [number, number, number] = [rows[1]! * -rows[5]! - rows[2]! * -rows[4]!, rows[2]! * -rows[3]! - rows[0]! * -rows[5]!, rows[0]! * -rows[4]! - rows[1]! * -rows[3]!];
        // A small picture's pixels can be coarser than the nose, so the depth grid is finer than the pixels.
        const fine = Math.max(1, Math.min(8, Math.ceil(1 / (0.0008 * c.scale))));
        const cols = picture.width * fine, lines = picture.height * fine;
        const depth = new Float32Array(cols * lines).fill(-Infinity);
        const px = new Float64Array(3), py = new Float64Array(3), pz = new Float64Array(3);
        for (let t = 0; t < triangles.length; t += 3) {
            for (let k = 0; k < 3; k++) {
                const v = triangles[t + k]! * 3;
                px[k] = (c.scale * (rows[0]! * positions[v]! + rows[1]! * positions[v + 1]! + rows[2]! * positions[v + 2]!) + c.offset[0]) * fine;
                py[k] = (c.scale * (rows[3]! * positions[v]! + rows[4]! * positions[v + 1]! + rows[5]! * positions[v + 2]!) + c.offset[1]) * fine;
                pz[k] = toward[0] * positions[v]! + toward[1] * positions[v + 1]! + toward[2] * positions[v + 2]!;
            }
            const area = (px[1]! - px[0]!) * (py[2]! - py[0]!) - (px[2]! - px[0]!) * (py[1]! - py[0]!);
            if (Math.abs(area) < 1e-9) continue;
            const x0 = Math.max(0, Math.floor(Math.min(px[0]!, px[1]!, px[2]!))), x1 = Math.min(cols - 1, Math.ceil(Math.max(px[0]!, px[1]!, px[2]!)));
            const y0 = Math.max(0, Math.floor(Math.min(py[0]!, py[1]!, py[2]!))), y1 = Math.min(lines - 1, Math.ceil(Math.max(py[0]!, py[1]!, py[2]!)));
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const cx = x + 0.5, cy = y + 0.5;
                    const w0 = ((px[1]! - cx) * (py[2]! - cy) - (px[2]! - cx) * (py[1]! - cy)) / area;
                    const w1 = ((px[2]! - cx) * (py[0]! - cy) - (px[0]! - cx) * (py[2]! - cy)) / area;
                    const w2 = 1 - w0 - w1;
                    if (w0 < -0.01 || w1 < -0.01 || w2 < -0.01) continue;
                    const z = w0 * pz[0]! + w1 * pz[1]! + w2 * pz[2]!;
                    if (z > depth[y * cols + x]!) depth[y * cols + x] = z;
                }
            }
        }
        return { picture, rows, toward, weight: picture.weight ?? 1, depth, fine, cols, lines, inside: insideFace(picture) };
    });

    /** Sums the pictures' weighted colour at a place with a normal into @p out; returns the total weight. */
    const look = (x: number, y: number, z: number, nx: number, ny: number, nz: number, share: number, out: Float64Array): number => {
        let total = 0;
        for (const s of seen) {
            const facing = nx * s.toward[0] + ny * s.toward[1] + nz * s.toward[2];
            if (facing < 0.12) continue;
            const c = s.picture.camera, w = s.picture.width, h = s.picture.height;
            const u = c.scale * (s.rows[0]! * x + s.rows[1]! * y + s.rows[2]! * z) + c.offset[0] - 0.5;
            const v = c.scale * (s.rows[3]! * x + s.rows[4]! * y + s.rows[5]! * z) + c.offset[1] - 0.5;
            if (!(u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) continue;
            // Occluded, beyond the depth grid's tolerance.
            const cell = Math.min(s.lines - 1, Math.floor((v + 0.5) * s.fine)) * s.cols + Math.min(s.cols - 1, Math.floor((u + 0.5) * s.fine));
            if (s.toward[0] * x + s.toward[1] * y + s.toward[2] * z < s.depth[cell]! - 0.002) continue;
            const iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv;
            const at = (iv * w + iu) * 4, w00 = (1 - fu) * (1 - fv), w10 = fu * (1 - fv), w01 = (1 - fu) * fv, w11 = fu * fv;
            // Squared, so a slanted view loses to a square-on view of the same place.
            let weight = s.weight * share * smooth(0.12, 0.75, facing) ** 2;
            if (s.inside) weight *= s.inside[iv * w + iu]! * w00 + s.inside[iv * w + iu + 1]! * w10 + s.inside[(iv + 1) * w + iu]! * w01 + s.inside[(iv + 1) * w + iu + 1]! * w11;
            if (weight <= 0) continue;
            for (let k = 0; k < 3; k++) out[k] = out[k]! + weight * (s.picture.rgba[at + k]! * w00 + s.picture.rgba[at + 4 + k]! * w10 + s.picture.rgba[at + w * 4 + k]! * w01 + s.picture.rgba[at + w * 4 + 4 + k]! * w11);
            total += weight;
        }
        return total;
    };

    // Per head texel: the seen colour and its weight.
    const got = new Float32Array(size * size * 3), sure = new Float32Array(size * size);
    // The mirrored side's view, kept separate until the sides are combined.
    const other = mirror > 0 ? new Float32Array(size * size * 3) : null, otherSure = mirror > 0 ? new Float32Array(size * size) : null;
    const done = new Uint8Array(size * size);
    const sum = new Float64Array(3);
    for (let t = 0; t < triangles.length; t += 3) {
        if (corners[t]! < 0) continue;
        const u = [0, 1, 2].map((k) => base.uvs[corners[t + k]! * 2]! * size), v = [0, 1, 2].map((k) => (1 - base.uvs[corners[t + k]! * 2 + 1]!) * size);
        const p = [triangles[t]! * 3, triangles[t + 1]! * 3, triangles[t + 2]! * 3];
        const area = (u[1]! - u[0]!) * (v[2]! - v[0]!) - (u[2]! - u[0]!) * (v[1]! - v[0]!);
        if (Math.abs(area) < 1e-9) continue;
        const x0 = Math.max(0, Math.floor(Math.min(u[0]!, u[1]!, u[2]!)) - 1), x1 = Math.min(size - 1, Math.ceil(Math.max(u[0]!, u[1]!, u[2]!)) + 1);
        const y0 = Math.max(0, Math.floor(Math.min(v[0]!, v[1]!, v[2]!)) - 1), y1 = Math.min(size - 1, Math.ceil(Math.max(v[0]!, v[1]!, v[2]!)) + 1);
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const cx = x + 0.5, cy = y + 0.5;
                const w0 = ((u[1]! - cx) * (v[2]! - cy) - (u[2]! - cx) * (v[1]! - cy)) / area;
                const w1 = ((u[2]! - cx) * (v[0]! - cy) - (u[0]! - cx) * (v[2]! - cy)) / area;
                const w2 = 1 - w0 - w1;
                // Texels just outside a triangle are painted too unless an owning triangle did, so seams read their own side.
                const within = w0 >= 0 && w1 >= 0 && w2 >= 0;
                const texel = y * size + x;
                if (!within && (done[texel] || w0 < -0.6 || w1 < -0.6 || w2 < -0.6)) continue;
                const at = (k: number, from: Float32Array): number => w0 * from[p[0]! + k]! + w1 * from[p[1]! + k]! + w2 * from[p[2]! + k]!;
                const [px, py, pz, nx, ny, nz] = [at(0, positions), at(1, positions), at(2, positions), at(0, normals), at(1, normals), at(2, normals)];
                sum.fill(0);
                const weight = look(px, py, pz, nx, ny, nz, 1, sum);
                sure[texel] = weight;
                if (weight > 0) for (let k = 0; k < 3; k++) got[texel * 3 + k] = sum[k]! / weight;
                if (other && otherSure) {
                    sum.fill(0);
                    const across = look(-px, py, pz, -nx, ny, nz, mirror, sum);
                    otherSure[texel] = across;
                    if (across > 0) for (let k = 0; k < 3; k++) other[texel * 3 + k] = sum[k]! / across;
                }
                if (within) done[texel] = 1;
            }
        }
    }

    // Skin tone in the pictures: the median of well-seen texels.
    const middle = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;
    const skin = [0, 1, 2].map((k) => { const values: number[] = []; for (let i = 0; i < size * size; i += 7) if (sure[i]! > 0.7) values.push(got[i * 3 + k]!); return middle(values); });
    if (other && otherSure) {
        // Blend both sides by weight. Picking one where they differ is worse: the sides are lit differently, so an outlier
        // rule drops the lips and leaves edges.
        for (let i = 0; i < size * size; i++) {
            const a = sure[i]!, b = otherSure[i]!;
            if (b <= 0) continue;
            for (let k = 0; k < 3; k++) got[i * 3 + k] = (got[i * 3 + k]! * a + other[i * 3 + k]! * b) / (a + b);
            sure[i] = a + b;
        }
    }

    if (flatten > 0) {
        // Broad-patch lightness against the whole is the picture's own lighting; the renderer adds the body's own back.
        const light = (i: number): number => 0.3 * got[i * 3]! + 0.59 * got[i * 3 + 1]! + 0.11 * got[i * 3 + 2]!;
        const whole = 0.3 * skin[0]! + 0.59 * skin[1]! + 0.11 * skin[2]!;
        const sumOf = new Float32Array(size * size), countOf = new Float32Array(size * size), line = new Float32Array(size * 2);
        for (let i = 0; i < size * size; i++) if (sure[i]! > 0) { const w = Math.min(1, sure[i]!); sumOf[i] = light(i) * w; countOf[i] = w; }
        const reach = Math.max(1, Math.round(size * 0.02));
        for (const field of [sumOf, countOf]) {
            for (let pass = 0; pass < 4; pass++) {
                const step = pass % 2 === 0 ? 1 : size;
                for (let row = 0; row < size; row++) {
                    const first = pass % 2 === 0 ? row * size : row;
                    let run = 0;
                    for (let i = -reach; i <= reach; i++) run += field[first + Math.min(size - 1, Math.max(0, i)) * step]!;
                    for (let i = 0; i < size; i++) {
                        line[i] = run / (reach * 2 + 1);
                        run += field[first + Math.min(size - 1, i + reach + 1) * step]! - field[first + Math.max(0, i - reach) * step]!;
                    }
                    for (let i = 0; i < size; i++) field[first + i * step] = line[i]!;
                }
            }
        }
        if (whole > 0) {
            for (let i = 0; i < size * size; i++) {
                if (sure[i]! <= 0 || countOf[i]! < 1e-3) continue;
                // Weaker where little around was seen: a few edge texels do not make a patch.
                const gain = 1 + (Math.min(1.6, Math.max(0.6, (whole / Math.max(1, sumOf[i]! / countOf[i]!)) ** flatten)) - 1) * Math.min(1, countOf[i]! * 2);
                for (let k = 0; k < 3; k++) got[i * 3 + k] = Math.min(255, got[i * 3 + k]! * gain);
            }
        }
    }

    // Unseen slivers between seen places (lip crease, lid fold) take their neighbours' colour, or they show as old-skin lines.
    // Each pass reaches one texel further at lower weight.
    for (let pass = Math.max(1, Math.round(size * 0.004)); pass > 0; pass--) {
        const filled: number[] = [];
        for (let y = 1; y < size - 1; y++) {
            for (let x = 1; x < size - 1; x++) {
                const texel = y * size + x;
                if (!done[texel] || sure[texel]! > 0) continue;
                let weight = 0, from = 0, r = 0, g = 0, b = 0;
                for (const beside of [texel - 1, texel + 1, texel - size, texel + size]) {
                    const w = sure[beside]!;
                    if (w <= 0) continue;
                    weight += w; from++; r += got[beside * 3]! * w; g += got[beside * 3 + 1]! * w; b += got[beside * 3 + 2]! * w;
                }
                if (weight > 0) filled.push(texel, r / weight, g / weight, b / weight, weight / from * 0.9);
            }
        }
        for (let i = 0; i < filled.length; i += 5) {
            const texel = filled[i]!;
            got[texel * 3] = filled[i + 1]!; got[texel * 3 + 1] = filled[i + 2]!; got[texel * 3 + 2] = filled[i + 3]!;
            sure[texel] = filled[i + 4]!;
        }
    }

    // Tone ratio of the seen face to what it replaces, applied to the unseen body.
    const tone: [number, number, number] = [1, 1, 1];
    if (options.matchTone ?? true) {
        // Medians, not means: brows, eyes and lips are well seen too but are not skin tone.
        const saw: number[][] = [[], [], []], was: number[][] = [[], [], []];
        for (let i = 0; i < size * size; i += 7) {
            if (sure[i]! < 0.7) continue;
            for (let k = 0; k < 3; k++) { saw[k]!.push(got[i * 3 + k]!); was[k]!.push(under.rgba[i * 4 + k]!); }
        }
        for (let k = 0; k < 3; k++) { const [a, b] = [middle(saw[k]!), middle(was[k]!)]; if (a > 0 && b > 0) tone[k] = a / b; }
    }
    // Fade the projection out over a width inside the seen area, full only where everything around was seen.
    const soft = Float32Array.from(sure, (value) => Math.min(1, value * 2)), line = new Float32Array(size);
    const reach = Math.max(1, Math.round(size * 0.012));
    for (let pass = 0; pass < 4; pass++) {
        const step = pass % 2 === 0 ? 1 : size;
        for (let row = 0; row < size; row++) {
            const first = pass % 2 === 0 ? row * size : row;
            let run = 0;
            for (let i = -reach; i <= reach; i++) run += soft[first + Math.min(size - 1, Math.max(0, i)) * step]!;
            for (let i = 0; i < size; i++) {
                line[i] = run / (reach * 2 + 1);
                run += soft[first + Math.min(size - 1, i + reach + 1) * step]! - soft[first + Math.max(0, i - reach) * step]!;
            }
            for (let i = 0; i < size; i++) soft[first + i * step] = line[i]!;
        }
    }
    const rgba = new Uint8Array(under.rgba.length), coverage = new Uint8Array(size * size);
    for (let i = 0; i < size * size; i++) {
        const share = strength * Math.min(smooth(0, 0.5, sure[i]!), smooth(0.5, 1, soft[i]!));
        coverage[i] = Math.round(share * 255);
        for (let k = 0; k < 3; k++) {
            const was = Math.min(255, under.rgba[i * 4 + k]! * tone[k]!);
            rgba[i * 4 + k] = Math.round(was + (got[i * 3 + k]! - was) * share);
        }
        rgba[i * 4 + 3] = under.rgba[i * 4 + 3]!;
    }
    // Dilate into unused texels again.
    padTexels(rgba, usedTexels(base, size), size);
    return { size, rgba, coverage, tone };
}

// Mesh point rings round facial features that are not skin-coloured: lips, each eye, each brow.
const FEATURES = [
    [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
    [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
    [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
    [300, 293, 334, 296, 336, 285, 295, 282, 283, 276],
];
// Points that are usually bare skin: under each eye, nose bridge and sides, chin.
const BARE = [50, 280, 6, 199, 118, 347, 205, 425];

/** Whether [x, y] is inside a ring of points, and how far from its edge. */
function ringAt(ring: readonly (readonly [number, number])[], x: number, y: number): [boolean, number] {
    let within = false, near = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i]!, b = ring[j]!;
        if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) within = !within;
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const t = Math.min(1, Math.max(0, ((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey || 1)));
        near = Math.min(near, Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t));
    }
    return [within, near];
}

/**
 * Per pixel, 0..1 how much is the face's own skin: inside the face edge (faded in) and either bare-skin coloured or on a
 * brow, eye or lips. Anything else (usually hair) is excluded. Null without a mesh.
 */
function insideFace(picture: SkinPicture): Float32Array | null {
    const mesh = picture.mesh;
    if (!mesh) return null;
    const ring = (indices: readonly number[]): (readonly [number, number])[] => indices.map((i) => { const q = mesh[i]; if (!q) throw new Error(`a detected face mesh has point ${i}, and this has ${mesh.length} points`); return q; });
    const edge = ring(FACE_MESH_EDGE), features = FEATURES.map(ring);
    const { width, height, rgba } = picture;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of edge) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
    const across = x1 - x0;
    // Fade in from the edge over a tenth of the face width, so no line shows.
    const fade = Math.max(1, across * 0.1);

    // Chromaticity (r, g share) and log lightness: shading changes the last and hardly the first two.
    const tint = (at: number): [number, number, number] => {
        const r = rgba[at]! + 1, g = rgba[at + 1]! + 1, b = rgba[at + 2]! + 1;
        return [r / (r + g + b), g / (r + g + b), Math.log(0.3 * r + 0.59 * g + 0.11 * b)];
    };
    const samples: number[][] = [[], [], []];
    const reach = Math.max(1, Math.round(across * 0.035));
    for (const q of ring(BARE)) {
        for (let dy = -reach; dy <= reach; dy++) {
            for (let dx = -reach; dx <= reach; dx++) {
                const x = Math.round(q[0]) + dx, y = Math.round(q[1]) + dy;
                if (x < 0 || y < 0 || x >= width || y >= height || dx * dx + dy * dy > reach * reach) continue;
                tint((y * width + x) * 4).forEach((value, k) => samples[k]!.push(value));
            }
        }
    }
    const middle = (values: number[]): number => { const sorted = [...values].sort((a, b) => a - b); return sorted[sorted.length >> 1] ?? 0; };
    const centre = samples.map(middle);
    // Bare-skin spread around its median, floored at picture noise.
    const stray = samples.map((values, k) => Math.max(k < 2 ? 0.006 : 0.12, middle(values.map((value) => Math.abs(value - centre[k]!))) * 1.5));

    const out = new Float32Array(width * height);
    const [fx, fy, tx, ty] = [Math.max(0, Math.floor(x0)), Math.max(0, Math.floor(y0)), Math.min(width - 1, Math.ceil(x1)), Math.min(height - 1, Math.ceil(y1))];
    for (let y = fy; y <= ty; y++) {
        for (let x = fx; x <= tx; x++) {
            const [within, near] = ringAt(edge, x, y);
            if (!within) continue;
            const t = tint((y * width + x) * 4);
            // Shading changes lightness far more than chroma: lighter gets three times the tolerance, darker nine.
            const off = Math.max(Math.abs(t[0] - centre[0]!) / stray[0]!, Math.abs(t[1] - centre[1]!) / stray[1]!, (t[2] - centre[2]!) / stray[2]! / 3, (centre[2]! - t[2]) / stray[2]! / 9);
            let skin = 1 - smooth(3, 5, off);
            for (const feature of features) {
                const [inFeature, far] = ringAt(feature, x, y);
                skin = Math.max(skin, inFeature ? 1 : 1 - smooth(across * 0.015, across * 0.04, far));
            }
            out[y * width + x] = smooth(0, fade, near) * skin;
        }
    }
    return out;
}
