// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    splatFormat.ts
 * @brief   Gaussian splat files read into one cloud: the 3DGS `.ply`, the 32-byte `.splat` and Niantic's `.spz` (versions 1 to 3).
 *
 * A cloud is in metres and in the engine's axes (y up, the eye looking down -z). Its colour is the view-independent part of the
 * splat's light (the first band of its spherical harmonics) in sRGB; the bands that change with the view are not kept.
 */

/** Gaussian splats as the engine draws them. @experimental */
export interface SplatCloud {
    count: number;
    /** Centres, x y z per splat, in metres. */
    positions: Float32Array;
    /** Standard deviation along each of the splat's own axes, in metres. */
    scales: Float32Array;
    /** The splat's turn, x y z w per splat, unit length. */
    rotations: Float32Array;
    /** Colour (sRGB) and opacity, a byte each, per splat. */
    colors: Uint8Array;
}

/** The files a splat can be read from. @experimental */
export type SplatFileFormat = 'ply' | 'splat' | 'spz';

/** The file format a path names by its extension, or null. @experimental */
export function splatFormatOf(path: string): SplatFileFormat | null {
    const m = /\.(ply|splat|spz)(?:[?#].*)?$/i.exec(path);
    return m ? m[1]!.toLowerCase() as SplatFileFormat : null;
}

/** The first band of spherical harmonics as a colour: 0.5 + C0 * coefficient. */
export const SH_C0 = 0.28209479177387814;

const SPZ_MAGIC = 0x5053474e;
const SPZ_COLOR_SCALE = 0.15;

function emptyCloud(count: number): SplatCloud {
    return {
        count,
        positions: new Float32Array(count * 3),
        scales: new Float32Array(count * 3),
        rotations: new Float32Array(count * 4),
        colors: new Uint8Array(count * 4),
    };
}

const byte = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
const sigmoid = (v: number): number => 1 / (1 + Math.exp(-v));

function setRotation(cloud: SplatCloud, i: number, x: number, y: number, z: number, w: number): void {
    const len = Math.hypot(x, y, z, w);
    const r = cloud.rotations, o = i * 4;
    if (!(len > 0)) { r[o] = 0; r[o + 1] = 0; r[o + 2] = 0; r[o + 3] = 1; return; }
    r[o] = x / len; r[o + 1] = y / len; r[o + 2] = z / len; r[o + 3] = w / len;
}

/**
 * Turns a cloud over, 180 degrees about x: from the y-down, z-forward axes a camera solve leaves a `.ply` in (and a `.splat`
 * converted from one) to the engine's. In place.
 * @experimental
 */
export function turnSplatsOver(cloud: SplatCloud): void {
    const p = cloud.positions, r = cloud.rotations;
    for (let i = 0; i < cloud.count; i++) {
        p[i * 3 + 1] = -p[i * 3 + 1]!;
        p[i * 3 + 2] = -p[i * 3 + 2]!;
        // The same half turn on the splat's own turn: q' = X q X^-1 keeps x and w and negates y and z.
        r[i * 4 + 1] = -r[i * 4 + 1]!;
        r[i * 4 + 2] = -r[i * 4 + 2]!;
    }
}

/** Whether a file's axes are y down and z forward, as a camera solve leaves them; `.spz` keeps the engine's own. @experimental */
export function splatFormatIsYDown(format: SplatFileFormat): boolean {
    return format !== 'spz';
}

// ---- .ply ----

const PLY_TYPES: Record<string, { size: number; read: (v: DataView, at: number) => number }> = {
    char: { size: 1, read: (v, at) => v.getInt8(at) }, int8: { size: 1, read: (v, at) => v.getInt8(at) },
    uchar: { size: 1, read: (v, at) => v.getUint8(at) }, uint8: { size: 1, read: (v, at) => v.getUint8(at) },
    short: { size: 2, read: (v, at) => v.getInt16(at, true) }, int16: { size: 2, read: (v, at) => v.getInt16(at, true) },
    ushort: { size: 2, read: (v, at) => v.getUint16(at, true) }, uint16: { size: 2, read: (v, at) => v.getUint16(at, true) },
    int: { size: 4, read: (v, at) => v.getInt32(at, true) }, int32: { size: 4, read: (v, at) => v.getInt32(at, true) },
    uint: { size: 4, read: (v, at) => v.getUint32(at, true) }, uint32: { size: 4, read: (v, at) => v.getUint32(at, true) },
    float: { size: 4, read: (v, at) => v.getFloat32(at, true) }, float32: { size: 4, read: (v, at) => v.getFloat32(at, true) },
    double: { size: 8, read: (v, at) => v.getFloat64(at, true) }, float64: { size: 8, read: (v, at) => v.getFloat64(at, true) },
};

interface PlyElement { name: string; count: number; properties: { name: string; type: string }[] }

function plyHeader(bytes: Uint8Array): { elements: PlyElement[]; format: string; dataStart: number } {
    // The header is ASCII and ends at the line "end_header".
    const limit = Math.min(bytes.length, 1 << 16);
    let text = '';
    for (let i = 0; i < limit; i++) text += String.fromCharCode(bytes[i]!);
    const end = text.indexOf('end_header');
    if (!text.startsWith('ply') || end < 0) throw new Error('not a PLY file: it does not start with "ply" and an "end_header" line');
    let dataStart = end + 'end_header'.length;
    if (text[dataStart] === '\r') dataStart++;
    if (text[dataStart] === '\n') dataStart++;
    const elements: PlyElement[] = [];
    let format = '';
    for (const raw of text.slice(0, end).split(/\r?\n/)) {
        const words = raw.trim().split(/\s+/);
        if (words[0] === 'format') format = words[1] ?? '';
        else if (words[0] === 'element') elements.push({ name: words[1] ?? '', count: Number(words[2]), properties: [] });
        else if (words[0] === 'property') {
            const element = elements[elements.length - 1];
            if (!element) throw new Error('a PLY property comes before any element');
            if (words[1] === 'list') throw new Error(`the PLY element "${element.name}" has a list property, which a splat file does not`);
            element.properties.push({ type: words[1] ?? '', name: words[2] ?? '' });
        }
    }
    return { elements, format, dataStart };
}

/** A 3DGS `.ply`: binary little endian, a vertex per splat with its centre, colour coefficients, opacity, log scales and turn. @experimental */
export function decodeSplatPly(data: ArrayBuffer | Uint8Array): SplatCloud {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const { elements, format, dataStart } = plyHeader(bytes);
    if (format !== 'binary_little_endian') throw new Error(`the PLY is ${format || 'of no format'}: only binary_little_endian splat files are read`);
    if (elements.some((e) => e.name === 'chunk')) throw new Error('the PLY is a compressed (chunked) splat file, which is not read: export it uncompressed, or as .spz');
    let offset = dataStart;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (const element of elements) {
        const layout: Record<string, { at: number; read: (v: DataView, at: number) => number }> = {};
        let stride = 0;
        for (const prop of element.properties) {
            const type = PLY_TYPES[prop.type];
            if (!type) throw new Error(`the PLY property ${prop.name} is of an unknown type "${prop.type}"`);
            layout[prop.name] = { at: stride, read: type.read };
            stride += type.size;
        }
        if (element.name !== 'vertex') { offset += stride * element.count; continue; }
        for (const need of ['x', 'y', 'z', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']) {
            if (!layout[need]) throw new Error(`the PLY has no "${need}" on its vertices, so it is not a Gaussian splat file (a plain point cloud has no scales or turns)`);
        }
        const n = element.count;
        if (offset + stride * n > bytes.length) throw new Error(`the PLY says it holds ${n} splats, but the file ends before them`);
        const cloud = emptyCloud(n);
        const get = (name: string): ((at: number) => number) | null => {
            const p = layout[name];
            return p ? (at) => p.read(view, at + p.at) : null;
        };
        const x = get('x')!, y = get('y')!, z = get('z')!;
        const s0 = get('scale_0')!, s1 = get('scale_1')!, s2 = get('scale_2')!;
        const r0 = get('rot_0')!, r1 = get('rot_1')!, r2 = get('rot_2')!, r3 = get('rot_3')!;
        const dc0 = get('f_dc_0'), dc1 = get('f_dc_1'), dc2 = get('f_dc_2');
        const red = get('red'), green = get('green'), blue = get('blue');
        const opacity = get('opacity');
        for (let i = 0; i < n; i++) {
            const at = offset + i * stride;
            cloud.positions[i * 3] = x(at); cloud.positions[i * 3 + 1] = y(at); cloud.positions[i * 3 + 2] = z(at);
            cloud.scales[i * 3] = Math.exp(s0(at)); cloud.scales[i * 3 + 1] = Math.exp(s1(at)); cloud.scales[i * 3 + 2] = Math.exp(s2(at));
            // rot_0 is w.
            setRotation(cloud, i, r1(at), r2(at), r3(at), r0(at));
            const c = cloud.colors, o = i * 4;
            if (dc0 && dc1 && dc2) {
                c[o] = byte(0.5 + SH_C0 * dc0(at)); c[o + 1] = byte(0.5 + SH_C0 * dc1(at)); c[o + 2] = byte(0.5 + SH_C0 * dc2(at));
            } else if (red && green && blue) {
                c[o] = byte(red(at) / 255); c[o + 1] = byte(green(at) / 255); c[o + 2] = byte(blue(at) / 255);
            } else {
                c[o] = 255; c[o + 1] = 255; c[o + 2] = 255;
            }
            // Stored as a logit.
            c[o + 3] = opacity ? byte(sigmoid(opacity(at))) : 255;
        }
        return cloud;
    }
    throw new Error('the PLY has no "vertex" element');
}

// ---- .splat ----

/** The `.splat` record: centre (3 floats), scale (3 floats, linear), colour and opacity (4 bytes), turn (4 bytes w x y z as q*128+128). */
export const SPLAT_RECORD_BYTES = 32;

/** A `.splat`: 32 bytes a splat. @experimental */
export function decodeSplatRecords(data: ArrayBuffer | Uint8Array): SplatCloud {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length % SPLAT_RECORD_BYTES !== 0) throw new Error(`a .splat is ${SPLAT_RECORD_BYTES} bytes a splat, and this one is ${bytes.length} bytes`);
    const n = bytes.length / SPLAT_RECORD_BYTES;
    const cloud = emptyCloud(n);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < n; i++) {
        const at = i * SPLAT_RECORD_BYTES;
        for (let k = 0; k < 3; k++) {
            cloud.positions[i * 3 + k] = view.getFloat32(at + k * 4, true);
            cloud.scales[i * 3 + k] = view.getFloat32(at + 12 + k * 4, true);
        }
        for (let k = 0; k < 4; k++) cloud.colors[i * 4 + k] = bytes[at + 24 + k]!;
        const q = (k: number): number => (bytes[at + 28 + k]! - 128) / 128;
        setRotation(cloud, i, q(1), q(2), q(3), q(0));
    }
    return cloud;
}

// ---- .spz ----

function halfToFloat(h: number): number {
    const sign = h & 0x8000 ? -1 : 1;
    const exp = (h >> 10) & 0x1f, frac = h & 0x3ff;
    if (exp === 0) return sign * frac * 2 ** -24;
    if (exp === 31) return frac ? NaN : sign * Infinity;
    return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

/** A gunzipped `.spz` of version 1, 2 or 3. @experimental */
export function decodeSpzPayload(data: ArrayBuffer | Uint8Array): SplatCloud {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length < 16) throw new Error('the .spz is shorter than its header');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== SPZ_MAGIC) throw new Error('not a .spz: its header does not start with "NGSP"');
    const version = view.getUint32(4, true);
    if (version < 1 || version > 3) throw new Error(`a .spz of version ${version}, which is not read (versions 1 to 3 are)`);
    const n = view.getUint32(8, true);
    const shDegree = bytes[12]!, fractionalBits = bytes[13]!;
    const shDim = [0, 3, 8, 15, 24][shDegree];
    if (shDim === undefined) throw new Error(`the .spz has spherical harmonics of degree ${shDegree}, which there are none of`);
    const positionBytes = version === 1 ? 6 : 9, rotationBytes = version >= 3 ? 4 : 3;
    const need = 16 + n * (positionBytes + 1 + 3 + 3 + rotationBytes + shDim * 3);
    if (bytes.length < need) throw new Error(`the .spz says it holds ${n} splats, but it ends before them`);
    const cloud = emptyCloud(n);
    let at = 16;
    const fixed = 2 ** -fractionalBits;
    for (let i = 0; i < n * 3; i++) {
        if (version === 1) cloud.positions[i] = halfToFloat(view.getUint16(at + i * 2, true));
        else {
            const b = at + i * 3;
            cloud.positions[i] = (((bytes[b]! | (bytes[b + 1]! << 8) | (bytes[b + 2]! << 16)) << 8) >> 8) * fixed;
        }
    }
    at += n * positionBytes;
    const alphaAt = at;
    at += n;
    for (let i = 0; i < n; i++) {
        cloud.colors[i * 4 + 3] = bytes[alphaAt + i]!;
        for (let k = 0; k < 3; k++) {
            const coefficient = (bytes[at + i * 3 + k]! / 255 - 0.5) / SPZ_COLOR_SCALE;
            cloud.colors[i * 4 + k] = byte(0.5 + SH_C0 * coefficient);
        }
    }
    at += n * 3;
    for (let i = 0; i < n * 3; i++) cloud.scales[i] = Math.exp(bytes[at + i]! / 16 - 10);
    at += n * 3;
    for (let i = 0; i < n; i++) {
        const b = at + i * rotationBytes;
        if (rotationBytes === 3) {
            const x = bytes[b]! / 127.5 - 1, y = bytes[b + 1]! / 127.5 - 1, z = bytes[b + 2]! / 127.5 - 1;
            setRotation(cloud, i, x, y, z, Math.sqrt(Math.max(0, 1 - (x * x + y * y + z * z))));
        } else {
            // Smallest three: the top two bits name the dropped component; ten bits each (nine of size, one of sign) for the rest, highest index first.
            let comp = (bytes[b]! | (bytes[b + 1]! << 8) | (bytes[b + 2]! << 16) | (bytes[b + 3]! << 24)) >>> 0;
            const largest = comp >>> 30;
            const q = [0, 0, 0, 0];
            let sum = 0;
            for (let k = 3; k >= 0; k--) {
                if (k === largest) continue;
                const mag = comp & 0x1ff, negative = (comp >>> 9) & 1;
                comp >>>= 10;
                const v = Math.SQRT1_2 * mag / 511;
                q[k] = negative ? -v : v;
                sum += v * v;
            }
            q[largest] = Math.sqrt(Math.max(0, 1 - sum));
            setRotation(cloud, i, q[0]!, q[1]!, q[2]!, q[3]!);
        }
    }
    return cloud;
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
    if (typeof DecompressionStream !== 'function' || typeof Response !== 'function') {
        throw new Error('this platform cannot unpack a .spz (it has no DecompressionStream): use a .ply or .splat');
    }
    const stream = new Response(bytes as BufferSource).body!.pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A `.spz` file as it is on disk. @experimental */
export async function decodeSpz(data: ArrayBuffer | Uint8Array): Promise<SplatCloud> {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === SPZ_MAGIC) {
        throw new Error('a .spz of version 4 (zstd), which is not read yet: save it as .spz version 3, .ply or .splat');
    }
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new Error('not a .spz: it is neither gzip nor an "NGSP" header');
    return decodeSpzPayload(await gunzip(bytes));
}

/**
 * Any splat file, read into the engine's axes: a `.ply` or `.splat` is turned over from the camera solve's y-down axes, and
 * `turnOver` turns it once more for a file that does not keep its format's usual axes.
 * @experimental
 */
export async function decodeSplatFile(data: ArrayBuffer | Uint8Array, format: SplatFileFormat, turnOver = false): Promise<SplatCloud> {
    const cloud = format === 'ply' ? decodeSplatPly(data) : format === 'splat' ? decodeSplatRecords(data) : await decodeSpz(data);
    if (splatFormatIsYDown(format) !== turnOver) turnSplatsOver(cloud);
    return cloud;
}
