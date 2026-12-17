// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { MeshChannel, MeshChannelType, packChannels, type MeshData } from '../src/asset/meshFormat';
import { bindSplatsToSkin, readMeshChannel } from '../src/splat/splatBind';
import {
    decodeSplatFile, decodeSplatPly, decodeSplatRecords, decodeSpz, decodeSpzPayload, splatFormatOf, turnSplatsOver, SH_C0,
    type SplatCloud,
} from '../src/splat/splatFormat';
import { buildSplatMesh, SplatSorter, SPLAT_INDICES, SPLAT_VERTICES } from '../src/splat/splatMesh';
import { SPLAT_SHADER_TEMPLATE } from '../src/splat/splatShader';
import { GaussianSplat } from '../src/splat/splatPlugin';
import { transpileFragment, transpileVertexHook } from '../src/shaders/wgsl/transpile';
import { ENGINE_SHADER_API } from '../src/shaders/wgsl/engineApi.generated';

/** Two splats as a 3DGS trainer writes them, with one property it does not need in the middle. */
function plyFile(): Uint8Array {
    const props = ['x', 'y', 'z', 'nx', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
    const header = `ply\nformat binary_little_endian 1.0\nelement vertex 2\n${props.map((p) => `property float ${p}`).join('\n')}\nend_header\n`;
    const rows = [
        [1, 2, 3, 0, 0, 0, 0, 0, Math.log(0.5), Math.log(0.25), Math.log(0.125), 1, 0, 0, 0],
        [-1, 0.5, 4, 0, 1 / SH_C0 * 0.5, -0.5 / SH_C0, 0, 10, 0, 0, 0, 0, 0, 0, 2],
    ];
    const bytes = new Uint8Array(header.length + rows.length * props.length * 4);
    for (let i = 0; i < header.length; i++) bytes[i] = header.charCodeAt(i);
    const view = new DataView(bytes.buffer);
    rows.flat().forEach((v, i) => view.setFloat32(header.length + i * 4, v, true));
    return bytes;
}

describe('splat files', () => {
    it('are known by their extension', () => {
        expect(splatFormatOf('a/Person.PLY')).toBe('ply');
        expect(splatFormatOf('x.splat?v=2')).toBe('splat');
        expect(splatFormatOf('x.spz')).toBe('spz');
        expect(splatFormatOf('x.esmesh')).toBeNull();
    });

    it('read a 3DGS .ply: exp scales, sigmoid opacity, rot_0 as w, the first band as colour', () => {
        const cloud = decodeSplatPly(plyFile());
        expect(cloud.count).toBe(2);
        expect([...cloud.positions.slice(0, 3)]).toEqual([1, 2, 3]);
        expect(cloud.scales[0]).toBeCloseTo(0.5, 5);
        expect(cloud.scales[2]).toBeCloseTo(0.125, 5);
        expect([...cloud.rotations.slice(0, 4)]).toEqual([0, 0, 0, 1]);
        // rot_3 = 2 is z: normalised to a half turn about z.
        expect([...cloud.rotations.slice(4, 8)]).toEqual([0, 0, 1, 0]);
        expect([...cloud.colors.slice(0, 4)]).toEqual([128, 128, 128, 128]);
        expect([...cloud.colors.slice(4, 8)]).toEqual([255, 0, 128, 255]);
    });

    it('refuse a plain point cloud and an ASCII .ply, saying why', () => {
        const ascii = new TextEncoder().encode('ply\nformat ascii 1.0\nelement vertex 0\nend_header\n');
        expect(() => decodeSplatPly(ascii)).toThrow(/binary_little_endian/);
        const points = new TextEncoder().encode('ply\nformat binary_little_endian 1.0\nelement vertex 0\nproperty float x\nproperty float y\nproperty float z\nend_header\n');
        expect(() => decodeSplatPly(points)).toThrow(/not a Gaussian splat/);
    });

    it('read the 32-byte .splat record: linear scale, rgba, turn as w x y z', () => {
        const bytes = new Uint8Array(32);
        const view = new DataView(bytes.buffer);
        [1, 2, 3, 0.5, 0.25, 0.125].forEach((v, i) => view.setFloat32(i * 4, v, true));
        bytes.set([10, 20, 30, 40], 24);
        bytes.set([128, 128 + 127, 128, 128], 28);
        const cloud = decodeSplatRecords(bytes);
        expect(cloud.count).toBe(1);
        expect([...cloud.scales]).toEqual([0.5, 0.25, 0.125]);
        expect([...cloud.colors]).toEqual([10, 20, 30, 40]);
        expect(cloud.rotations[0]).toBeCloseTo(1, 6);
        expect(cloud.rotations[3]).toBeCloseTo(0, 6);
        expect(() => decodeSplatRecords(new Uint8Array(33))).toThrow(/32 bytes/);
    });

    it('read a .spz of version 2 and 3, and refuse version 4 saying what to do', async () => {
        const payload = (version: number): Uint8Array => {
            const rotationBytes = version >= 3 ? 4 : 3;
            const out = new Uint8Array(16 + 9 + 1 + 3 + 3 + rotationBytes);
            const view = new DataView(out.buffer);
            view.setUint32(0, 0x5053474e, true); view.setUint32(4, version, true); view.setUint32(8, 1, true);
            out[12] = 0; out[13] = 12;
            // x = 1.0 (4096 at 12 fractional bits), y = -0.5, z = 0.
            out.set([0x00, 0x10, 0x00, 0x00, 0xf8, 0xff, 0, 0, 0], 16);
            out[25] = 200;
            out.set([Math.round(0.5 * 255), 255, 0], 26);
            out.set([160, 160, 160], 29);
            if (version >= 3) {
                // Smallest three with w dropped (index 3): x, y, z all zero, so w is 1.
                view.setUint32(32, (3 << 30) >>> 0, true);
            } else out.set([127.5, 127.5, 127.5].map(Math.round), 32);
            return out;
        };
        for (const version of [2, 3]) {
            const cloud = decodeSpzPayload(payload(version));
            expect([...cloud.positions]).toEqual([1, -0.5, 0]);
            expect(cloud.colors[3]).toBe(200);
            expect(cloud.colors[0]).toBe(Math.round((0.5 + SH_C0 * ((Math.round(0.5 * 255) / 255 - 0.5) / 0.15)) * 255));
            expect(cloud.scales[0]).toBeCloseTo(Math.exp(0), 6);
            expect(cloud.rotations[3]).toBeCloseTo(1, 2);
        }
        const fromDisk = await decodeSpz(gzipSync(payload(3)));
        expect([...fromDisk.positions]).toEqual([1, -0.5, 0]);
        const v4 = new Uint8Array(32);
        new DataView(v4.buffer).setUint32(0, 0x5053474e, true);
        await expect(decodeSpz(v4)).rejects.toThrow(/version 4/);
    });

    it('turn a .ply over into the engine axes, and a .spz only when asked', async () => {
        const ply = await decodeSplatFile(plyFile(), 'ply');
        expect([...ply.positions.slice(0, 3)]).toEqual([1, -2, -3]);
        // A half turn about z, turned over about x, is still a half turn about an axis in the xy plane: z flips sign.
        expect([...ply.rotations.slice(4, 8)]).toEqual([0, -0, -1, 0]);
        const kept = await decodeSplatFile(plyFile(), 'ply', true);
        expect([...kept.positions.slice(0, 3)]).toEqual([1, 2, 3]);
    });
});

function cloudOf(points: [number, number, number][]): SplatCloud {
    const n = points.length;
    const cloud: SplatCloud = { count: n, positions: new Float32Array(points.flat()), scales: new Float32Array(n * 3).fill(0.1),
        rotations: new Float32Array(n * 4), colors: new Uint8Array(n * 4).fill(255) };
    for (let i = 0; i < n; i++) cloud.rotations[i * 4 + 3] = 1;
    return cloud;
}

describe('a splat mesh', () => {
    it('puts each splat in four vertices: sigmas in the normal, correlations in uv1 and the colour, the colour packed in uv', () => {
        const cloud = cloudOf([[0, 0, 0]]);
        cloud.scales.set([0.2, 0.1, 0.05]);
        // A quarter turn about z swaps the x and y deviations.
        cloud.rotations.set([0, 0, Math.SQRT1_2, Math.SQRT1_2]);
        cloud.colors.set([1, 2, 3, 4]);
        const built = buildSplatMesh(cloud, 100)!;
        const { mesh } = built;
        expect(mesh.vertexCount).toBe(SPLAT_VERTICES);
        expect([...mesh.indices]).toEqual([0, 1, 2, 2, 1, 3]);
        const f32 = new Float32Array(mesh.vertices.buffer);
        const at = (s: number): number => mesh.channels.find((c) => c.semantic === s)!.offset;
        const v = (k: number, s: number, c: number): number => f32[(k * mesh.vertexStride + at(s)) / 4 + c]!;
        expect(v(0, MeshChannel.Normal, 0)).toBeCloseTo(10, 4);
        expect(v(0, MeshChannel.Normal, 1)).toBeCloseTo(20, 4);
        expect(v(0, MeshChannel.Normal, 2)).toBeCloseTo(5, 4);
        expect(Math.abs(v(0, MeshChannel.TexCoord1, 0))).toBeLessThan(1e-6);
        expect(v(3, MeshChannel.TexCoord0, 0)).toBe(1 * 256 + 2);
        expect(v(3, MeshChannel.TexCoord0, 1)).toBe(3 * 256 + 4);
        const corner = (k: number): number[] => [...mesh.vertices.slice(k * mesh.vertexStride + at(MeshChannel.Color), k * mesh.vertexStride + at(MeshChannel.Color) + 4)];
        expect(corner(0).slice(0, 2)).toEqual([0, 0]);
        expect(corner(3).slice(0, 2)).toEqual([255, 255]);
        // rho yz = 0, written as the middle of 16 bits.
        expect(corner(1)[2]! * 256 + corner(1)[3]!).toBe(32768);
        expect(mesh.aabbMax![1]).toBeGreaterThan(20 * 2.8);
        expect(mesh.aabbMax![0]).toBeLessThan(10 * 2.9);
    });

    it('keeps a tilted splat\'s correlation', () => {
        const cloud = cloudOf([[0, 0, 0]]);
        cloud.scales.set([1, 0.01, 0.01]);
        // An eighth turn about z: the long axis runs along x = y, so x and y move together.
        cloud.rotations.set([0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)]);
        const { mesh } = buildSplatMesh(cloud, 1)!;
        const f32 = new Float32Array(mesh.vertices.buffer);
        const uv1 = mesh.channels.find((c) => c.semantic === MeshChannel.TexCoord1)!.offset / 4;
        expect(f32[uv1]).toBeGreaterThan(0.99);
    });

    it('is drawn from the farthest splat to the nearest', () => {
        const cloud = cloudOf([[0, 0, -5], [0, 0, -1], [0, 0, -9], [0, 0, -3]]);
        const { centres } = buildSplatMesh(cloud, 1)!;
        const order = new Uint32Array(4 * SPLAT_INDICES);
        const sorter = new SplatSorter();
        sorter.sort(centres, [0, 0, 0], [0, 0, -1], order);
        const splats = [0, 1, 2, 3].map((k) => order[k * SPLAT_INDICES]! / SPLAT_VERTICES);
        expect(splats).toEqual([2, 0, 3, 1]);
        // Looking the other way round, from beyond the far end.
        sorter.sort(centres, [0, 0, -20], [0, 0, 1], order);
        expect([0, 1, 2, 3].map((k) => order[k * SPLAT_INDICES]! / SPLAT_VERTICES)).toEqual([1, 3, 0, 2]);
    });
});

describe('the Splat shader', () => {
    it('transpiles to WGSL, fragment and vertex hook', () => {
        expect(() => transpileFragment(SPLAT_SHADER_TEMPLATE.source, ENGINE_SHADER_API)).not.toThrow();
        expect(() => transpileVertexHook(SPLAT_SHADER_TEMPLATE.source, ENGINE_SHADER_API)).not.toThrow();
    });

    it('declares the params the component writes', () => {
        for (const name of ['u_opacity', 'u_splatScale', 'u_screenBlur']) expect(SPLAT_SHADER_TEMPLATE.source).toContain(`#pragma param ${name} `);
        expect(GaussianSplat._default).toMatchObject({ splat: '', turnOver: false, opacity: 1, splatScale: 1 });
    });
});

it('turning over twice gives the cloud back', () => {
    const cloud = cloudOf([[1, 2, 3]]);
    cloud.rotations.set([0.1, 0.2, 0.3, Math.sqrt(1 - 0.14)]);
    const before = [...cloud.positions, ...cloud.rotations];
    turnSplatsOver(cloud);
    turnSplatsOver(cloud);
    expect([...cloud.positions, ...cloud.rotations]).toEqual(before);
});

/** A strip along x in 20-unit sections, the first half on joint 0 and the second on joint 1, with its bind pose. */
function armMesh(): MeshData {
    const { channels, vertexStride } = packChannels([
        { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
        { semantic: MeshChannel.Joints, components: 4, type: MeshChannelType.UInt8 },
        { semantic: MeshChannel.Weights, components: 4, type: MeshChannelType.UNorm8 },
    ]);
    const verts: [number, number, number][] = [];
    for (let x = 0; x <= 200; x += 20) for (const y of [-10, 10]) verts.push([x, y, x < 100 || (x === 100 && y < 0) ? 0 : 1]);
    const bytes = new Uint8Array(verts.length * vertexStride);
    const view = new DataView(bytes.buffer);
    const at = (s: number): number => channels.find((c) => c.semantic === s)!.offset;
    verts.forEach(([x, y, joint], i) => {
        view.setFloat32(i * vertexStride + at(MeshChannel.Position), x, true);
        view.setFloat32(i * vertexStride + at(MeshChannel.Position) + 4, y, true);
        bytes[i * vertexStride + at(MeshChannel.Joints)] = joint;
        bytes[i * vertexStride + at(MeshChannel.Weights)] = 255;
    });
    return {
        channels, vertexStride, vertexCount: verts.length, vertices: bytes, indices: new Uint32Array([0, 1, 2]),
        aabbMin: [0, -10, 0], aabbMax: [200, 10, 0],
        inverseBindMatrices: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -100, 0, 0, 1]),
    };
}

describe('splats bound to a skin', () => {
    it('take the joints of the body vertices nearest each, weighted by how near', () => {
        const skin = bindSplatsToSkin(new Float32Array([30, 0, 0, 170, 5, 0, 100, 40, 0]), armMesh());
        expect(skin.jointCount).toBe(2);
        expect([skin.joints[0], skin.weights[0]]).toEqual([0, 1]);
        expect([skin.joints[4], skin.weights[4]]).toEqual([1, 1]);
        // Over the elbow, between the two halves: both joints, the weights summing to one.
        const elbow = [0, 1, 2, 3].map((k) => [skin.joints[8 + k], skin.weights[8 + k]] as const).filter(([, w]) => w > 0);
        expect(elbow.map(([j]) => j).sort()).toEqual([0, 1]);
        expect(elbow.reduce((a, [, w]) => a + w, 0)).toBeCloseTo(1, 6);
    });

    it('refuse a body that is not skinned', () => {
        const body = armMesh();
        delete body.inverseBindMatrices;
        expect(() => bindSplatsToSkin(new Float32Array(3), body)).toThrow(/not skinned/);
    });

    it('read a mesh channel as the shader reads it', () => {
        const weights = readMeshChannel(armMesh(), MeshChannel.Weights)!;
        expect(weights.components).toBe(4);
        expect([...weights.values.slice(0, 4)]).toEqual([1, 0, 0, 0]);
    });

    it('carry their covariance through the placement, and their joints, weights and bind pose into the mesh', () => {
        const cloud = cloudOf([[1, 0, 0]]);
        cloud.scales.set([0.2, 0.05, 0.05]);
        // A quarter turn about z and a move of 10 along y: the long axis runs along y.
        const place = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 10, 0, 1];
        const skin = { joints: new Uint16Array([1, 0, 0, 0]), weights: new Float32Array([1, 0, 0, 0]), jointCount: 2, inverseBindMatrices: new Float32Array(32) };
        const { mesh, centres } = buildSplatMesh(cloud, 100, { place, skin })!;
        expect([...centres].map((v) => Math.round(v * 1e4) / 1e4)).toEqual([0, 110, 0]);
        const f32 = new Float32Array(mesh.vertices.buffer);
        const normal = mesh.channels.find((c) => c.semantic === MeshChannel.Normal)!.offset / 4;
        expect(f32[normal]).toBeCloseTo(5, 4);
        expect(f32[normal + 1]).toBeCloseTo(20, 4);
        const joints = mesh.channels.find((c) => c.semantic === MeshChannel.Joints)!;
        const weights = mesh.channels.find((c) => c.semantic === MeshChannel.Weights)!;
        expect(joints.type).toBe(MeshChannelType.UInt8);
        expect(mesh.vertices[joints.offset]).toBe(1);
        expect(new DataView(mesh.vertices.buffer).getUint16(weights.offset, true)).toBe(65535);
        expect(mesh.inverseBindMatrices).toBe(skin.inverseBindMatrices);
    });
});

it('the Splat shader carries the covariance through the blend of bones it is drawn with', () => {
    expect(SPLAT_SHADER_TEMPLATE.source).toContain('es_vertexToWorld');
    expect(SPLAT_SHADER_TEMPLATE.source).not.toContain('esInstanceModel()');
    expect(GaussianSplat._default).toMatchObject({ body: 0 });
});
