// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The claim a bake exists to make: light that a frame cannot carry still reaches
 * the picture. Sixteen lights is the engine's ceiling, so the cases here run
 * past it — and the shadows, the bounce and the atlas layout are what make the
 * result worth reading rather than a flat wash.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { bakeKeepsDirect, MAX_SURFACE_LAMPS, meshLightmapFields,
    unwrapLightmapUV, bakeLightmap, decodeLightmap, flatSky, LIGHTMAP_RANGE,
    type BakeSurface, type BakeLight,
} from '../src/lightmap';
import { packBeside } from '../src/lightmap/pack';
import { MeshChannel, MeshChannelType, type MeshData } from '../src/asset/meshFormat';

const IDENTITY = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function translated(x: number, y: number, z: number): Float32Array {
    const m = IDENTITY.slice();
    m[12] = x; m[13] = y; m[14] = z;
    return m;
}

/** A quad on the XZ plane facing +Y, `half` units out from its centre. */
function floor(half: number): MeshData {
    const p = [[-half, 0, -half], [half, 0, -half], [half, 0, half], [-half, 0, half]];
    const stride = 24;
    const vertices = new Uint8Array(p.length * stride);
    const view = new DataView(vertices.buffer);
    p.forEach((q, i) => {
        for (let k = 0; k < 3; k++) view.setFloat32(i * stride + k * 4, q[k], true);
        view.setFloat32(i * stride + 12, 0, true);
        view.setFloat32(i * stride + 16, 1, true);
        view.setFloat32(i * stride + 20, 0, true);
    });
    return {
        channels: [
            { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32, offset: 0 },
            { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32, offset: 12 },
        ],
        vertexStride: stride,
        vertexCount: 4,
        vertices,
        indices: Uint32Array.from([0, 2, 1, 0, 3, 2]),
        aabbMin: [-half, 0, -half],
        aabbMax: [half, 0, half],
    };
}

/** A quad on the XZ plane facing DOWN — the side a lamp above it cannot reach. */
function ceiling(half: number): MeshData {
    const flat = floor(half);
    const view = new DataView(flat.vertices.buffer);
    for (let i = 0; i < flat.vertexCount; i++) view.setFloat32(i * flat.vertexStride + 16, -1, true);
    return { ...flat, indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
}

/** A wall on the XY plane facing +Z, standing at the origin. */
function wall(half: number, height: number): MeshData {
    const p = [[-half, 0, 0], [half, 0, 0], [half, height, 0], [-half, height, 0]];
    const stride = 24;
    const vertices = new Uint8Array(p.length * stride);
    const view = new DataView(vertices.buffer);
    p.forEach((q, i) => {
        for (let k = 0; k < 3; k++) view.setFloat32(i * stride + k * 4, q[k], true);
        view.setFloat32(i * stride + 12, 0, true);
        view.setFloat32(i * stride + 16, 0, true);
        view.setFloat32(i * stride + 20, 1, true);
    });
    return {
        channels: [
            { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32, offset: 0 },
            { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32, offset: 12 },
        ],
        vertexStride: stride,
        vertexCount: 4,
        vertices,
        indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
        aabbMin: [-half, 0, 0],
        aabbMax: [half, height, 0],
    };
}

/** The unwrap's own output, which is also what an import would hand a bake. */
const baked = (mesh: MeshData): MeshData => unwrapLightmapUV(mesh).mesh;

/** Brightness of the texel a world point lands on. */
function brightnessAt(result: ReturnType<typeof bakeLightmap>, surface: number,
                      u: number, v: number): number {
    const [su, sv, ou, ov] = result.scaleOffset[surface];
    const x = Math.floor((ou + u * su) * result.size);
    const y = Math.floor((ov + v * sv) * result.size);
    const [r, g, b] = decodeLightmap(result.pixels, y * result.size + x);
    return (r + g + b) / 3;
}

/**
 * The lightmap UV of a world point, found by the triangle it lands in.
 *
 * Looked up and not derived: an unwrap splits and reorders vertices, so a case
 * that assumed corner 0 stayed corner 0 would be asserting about the wrong
 * texel and could pass on a bake that lit nothing.
 */
function uvAtWorld(mesh: MeshData, wx: number, wy: number, wz: number): [number, number] | null {
    const pos = mesh.channels.find((c) => c.semantic === MeshChannel.Position)!;
    const uvc = mesh.channels.find((c) => c.semantic === MeshChannel.TexCoord1)!;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
    const at = (v: number, c: { offset: number }, k: number): number =>
        view.getFloat32(v * mesh.vertexStride + c.offset + k * 4, true);
    for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
        const v = [0, 1, 2].map((k) => mesh.indices[i + k]);
        const p = v.map((x) => [at(x, pos, 0), at(x, pos, 1), at(x, pos, 2)]);
        const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
        const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
        const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2],
                   e1[0] * e2[1] - e1[1] * e2[0]];
        const area2 = Math.hypot(n[0], n[1], n[2]);
        if (area2 < 1e-12) continue;
        const d = [wx - p[0][0], wy - p[0][1], wz - p[0][2]];
        if (Math.abs((d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / area2) > 1e-4) continue;
        const cross = (a: number[], b: number[]): number[] =>
            [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const dot = (a: number[], b: number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        const u = dot(cross(d, e2), n) / (area2 * area2);
        const w = dot(cross(e1, d), n) / (area2 * area2);
        if (u < -1e-6 || w < -1e-6 || u + w > 1 + 1e-6) continue;
        const b0 = 1 - u - w;
        return [
            b0 * at(v[0], uvc, 0) + u * at(v[1], uvc, 0) + w * at(v[2], uvc, 0),
            b0 * at(v[0], uvc, 1) + u * at(v[1], uvc, 1) + w * at(v[2], uvc, 1),
        ];
    }
    return null;
}

const LIT = { atlasSize: 256, texelsPerUnit: 3, bounces: 0, samples: 16, dilate: 0 };

describe('a baked lightmap', () => {
    it('carries more lights than a frame can', () => {
        // Twenty, where the renderer stops at sixteen and drops the rest by
        // brightness. Each is small and directly over its own patch of floor, so
        // twenty separate bright spots is the whole claim.
        const ground = baked(floor(20));
        const surfaces: BakeSurface[] = [{ mesh: ground, transform: IDENTITY }];
        const lights: BakeLight[] = [];
        for (let i = 0; i < 20; i++) {
            const t = (i + 0.5) / 20;
            lights.push({
                kind: 'point',
                position: [-18 + 36 * t, 1.5, 0],
                color: [1, 1, 1], intensity: 1, radius: 3,
            });
        }
        const result = bakeLightmap(surfaces, lights, { ...LIT, texelsPerUnit: 2 });
        expect(result.lumels).toBeGreaterThan(1000);

        let brightSpots = 0;
        for (let i = 0; i < 20; i++) {
            const x = -18 + 36 * ((i + 0.5) / 20);
            const uv = uvAtWorld(ground, x, 0, 0);
            expect(uv).not.toBeNull();
            if (brightnessAt(result, 0, uv![0], uv![1]) > 0.08) brightSpots++;
        }
        expect(brightSpots).toBe(20);
    });

    it('leaves a shadow where something stands in the way', () => {
        const ground = baked(floor(8));
        const blocker = baked(wall(8, 4));
        const result = bakeLightmap(
            [{ mesh: ground, transform: IDENTITY }, { mesh: blocker, transform: translated(0, 0, 0) }],
            [{ kind: 'point', position: [0, 3, -6], color: [1, 1, 1], intensity: 4, radius: 40 }],
            LIT,
        );
        // The wall stands on z = 0 and the light is behind it, so the floor in
        // front is in shadow and the floor behind is not.
        const lightSide = sampleFloor(result, ground, -4);
        const shadowed = sampleFloor(result, ground, 4);
        expect(lightSide).toBeGreaterThan(0.08);
        expect(shadowed).toBeLessThan(lightSide / 3);
    });

    it('reaches what no light points at, once light is allowed to bounce', () => {
        // The panel faces DOWN and the lamp is above it, so its lit side is the
        // one no light points at. Everything it gets is what the floor sends up —
        // the term a real-time frame here has no way to compute at all.
        const ground = baked(floor(8));
        const panel = baked(ceiling(2));
        const surfaces: BakeSurface[] = [
            { mesh: ground, transform: IDENTITY, albedo: [1, 1, 1] },
            { mesh: panel, transform: translated(0, 3, 0), albedo: [1, 1, 1] },
        ];
        const lights: BakeLight[] = [
            { kind: 'point', position: [0, 6, 0], color: [1, 1, 1], intensity: 8, radius: 40 },
        ];
        const dark = bakeLightmap(surfaces, lights, { ...LIT, bounces: 0 });
        const lit = bakeLightmap(surfaces, lights, { ...LIT, bounces: 2, samples: 64 });
        expect(brightestOf(dark, 1)).toBe(0);
        expect(brightestOf(lit, 1)).toBeGreaterThan(0);
    });

    it('carries the colour of what the light bounced off', () => {
        // The reason a bounce takes an albedo at all. A white panel over a red
        // floor comes back red, and over a white floor it does not — colour
        // bleeding is most of what separates a bounce from a flat ambient term.
        const ground = baked(floor(8));
        const panel = baked(ceiling(2));
        const lights: BakeLight[] = [
            { kind: 'point', position: [0, 6, 0], color: [1, 1, 1], intensity: 8, radius: 40 },
        ];
        const under = (albedo: [number, number, number]): [number, number, number] => {
            const r = bakeLightmap([
                { mesh: ground, transform: IDENTITY, albedo },
                { mesh: panel, transform: translated(0, 3, 0), albedo: [1, 1, 1] },
            ], lights, { ...LIT, bounces: 1, samples: 64 });
            return brightestChannels(r, 1);
        };
        const [rr, rg] = under([1, 0.1, 0.1]);
        const [wr, wg] = under([1, 1, 1]);
        expect(rr).toBeGreaterThan(0);
        expect(rr / Math.max(rg, 1e-3)).toBeGreaterThan(3);
        expect(wr / Math.max(wg, 1e-3)).toBeLessThan(1.2);
    });

    it('gives each object its own patch of the atlas', () => {
        const a = baked(floor(4));
        const b = baked(floor(4));
        const result = bakeLightmap(
            [{ mesh: a, transform: translated(-6, 0, 0) }, { mesh: b, transform: translated(6, 0, 0) }],
            [{ kind: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
            LIT,
        );
        expect(result.scaleOffset).toHaveLength(2);
        const [, , ax, ay] = result.scaleOffset[0];
        const [, , bx, by] = result.scaleOffset[1];
        expect(ax === bx && ay === by).toBe(false);
    });

    it('answers the same twice', () => {
        // A bake that differs between runs cannot be told from one that is wrong
        // once. The scene has to BOUNCE for this to be about the sample set: over
        // a lone plane every ray misses and a random hemisphere passes too.
        const ground = baked(floor(8));
        const panel = baked(ceiling(2));
        const args: [BakeSurface[], BakeLight[]] = [
            [{ mesh: ground, transform: IDENTITY, albedo: [1, 1, 1] },
             { mesh: panel, transform: translated(0, 3, 0), albedo: [1, 1, 1] }],
            [{ kind: 'point', position: [0, 6, 0], color: [1, 0.5, 0.25], intensity: 8, radius: 40 }],
        ];
        const first = bakeLightmap(...args, { ...LIT, bounces: 1, samples: 32 });
        const second = bakeLightmap(...args, { ...LIT, bounces: 1, samples: 32 });
        expect(brightestOf(first, 1)).toBeGreaterThan(0);
        expect(Array.from(first.pixels)).toEqual(Array.from(second.pixels));
    });
});

/** A quad whose lightmap UVs fill their square corner to corner, split on the diagonal. */
function tile(): MeshData {
    const flat = floor(1);
    const stride = 32;
    const vertices = new Uint8Array(4 * stride);
    const src = new DataView(flat.vertices.buffer);
    const view = new DataView(vertices.buffer);
    const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (let i = 0; i < 4; i++) {
        for (let k = 0; k < 6; k++) view.setFloat32(i * stride + k * 4, src.getFloat32(i * 24 + k * 4, true), true);
        view.setFloat32(i * stride + 24, uv[i][0], true);
        view.setFloat32(i * stride + 28, uv[i][1], true);
    }
    return {
        ...flat, vertices, vertexStride: stride,
        channels: [...flat.channels,
            { semantic: MeshChannel.TexCoord1, components: 2, type: MeshChannelType.Float32, offset: 24 }],
    };
}

describe('what a bake reports about a layout', () => {
    it('does not count texels on an edge two triangles share as laid twice', () => {
        // Three texels across: the diagonal runs through three of the nine centres.
        const result = bakeLightmap([{ mesh: tile(), transform: IDENTITY }], [], { ...LIT, texelsPerUnit: 1.5 });
        expect(result.shared[0]).toBe(0);
    });
});

describe('the indirect half of a bake', () => {
    it('lets the sky in only where it can see the sky', () => {
        // A roof half a unit over the middle of an open floor, and no lamp: what
        // the floor gets is the sky, and under the roof most of it is hidden.
        const ground = baked(floor(8));
        const roof = baked(ceiling(1));
        const result = bakeLightmap(
            [{ mesh: ground, transform: IDENTITY }, { mesh: roof, transform: translated(0, 0.5, 0) }],
            [], { ...LIT, samples: 256, ambient: [1, 1, 1] },
        );
        const open = sampleFloor(result, ground, 7);
        const covered = sampleFloor(result, ground, 0);
        expect(open).toBeGreaterThan(0.9);
        expect(covered).toBeLessThan(open * 0.5);
    });

    it('reads the sky by direction', () => {
        // Bright only straight up: a floor facing it is lit and a wall facing
        // sideways gets half its hemisphere's worth at most.
        const ground = baked(floor(8));
        const up = flatSky([0, 0, 0]);
        const zenith = (dx: number, dy: number, dz: number, out: Float32Array, at: number): void => {
            up(dx, dy, dz, out, at);
            const v = dy > 0 ? 2 : 0;
            out[at] = v; out[at + 1] = v; out[at + 2] = v;
        };
        const result = bakeLightmap([{ mesh: ground, transform: IDENTITY }], [],
                                    { ...LIT, samples: 64, sky: zenith });
        expect(sampleFloor(result, ground, 0)).toBeCloseTo(2, 1);
    });

    it('leaves the lamps out of a surface the frame lights itself, and still bounces them', () => {
        const ground = baked(floor(8));
        const panel = baked(ceiling(2));
        const lamp: BakeLight[] = [
            { kind: 'point', position: [0, 6, 0], color: [1, 1, 1], intensity: 8, radius: 40 },
        ];
        const bake = (realtimeDirect: boolean) => bakeLightmap([
            { mesh: ground, transform: IDENTITY, albedo: [1, 1, 1], realtimeDirect },
            { mesh: panel, transform: translated(0, 3, 0), albedo: [1, 1, 1] },
        ], lamp, { ...LIT, bounces: 1, samples: 64 });
        const whole = bake(false);
        const indirect = bake(true);
        // The floor's own patch drops the lamp it faces; what it sends up does not.
        expect(sampleFloor(whole, ground, 6)).toBeGreaterThan(0.1);
        expect(sampleFloor(indirect, ground, 6)).toBeLessThan(sampleFloor(whole, ground, 6) * 0.2);
        expect(brightestOf(indirect, 1)).toBeCloseTo(brightestOf(whole, 1), 5);
        expect(brightestOf(indirect, 1)).toBeGreaterThan(0);
    });

    it('keeps a static light\'s direct light in a lit surface\'s patch, and only the static light\'s', () => {
        const ground = baked(floor(4));
        const point = (mobility?: 'static'): BakeLight => ({ kind: 'point', position: [0, 6, 0], color: [1, 1, 1], intensity: 8,
            radius: 40, ...(mobility ? { mobility } : {}) });
        const sun: BakeLight = { kind: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 2 };
        const floorOf = (lights: BakeLight[], realtimeDirect: boolean) => sampleFloor(
            bakeLightmap([{ mesh: ground, transform: IDENTITY, albedo: [1, 1, 1], realtimeDirect }], lights, LIT), ground, 0);
        const unlit = floorOf([point(), sun], false);
        // Lit: the realtime lamps are the draw's to add, the static one is the patch's to keep.
        expect(floorOf([point(), sun], true)).toBeLessThan(unlit * 0.05);
        expect(floorOf([point('static'), sun], true)).toBeCloseTo(floorOf([point()], false), 3);
        // All of them static: the same as a surface that takes no lamps at all.
        expect(floorOf([point('static'), { ...sun, mobility: 'static' }], true)).toBeCloseTo(unlit, 3);
        expect(bakeKeepsDirect(point('static'))).toBe(true);
        expect(bakeKeepsDirect(point())).toBe(false);
    });

    it('keeps each stationary light apart, so a draw can add it at the brightness it has then', () => {
        const ground = baked(floor(4));
        const surface = { mesh: ground, transform: IDENTITY, albedo: [1, 1, 1] as [number, number, number], realtimeDirect: true };
        const lamp = (source: number, x: number, intensity: number): BakeLight => ({ kind: 'point', position: [x, 2, 0], color: [1, 0.5, 0.25],
            intensity, radius: 12, mobility: 'stationary', source });
        const four = [lamp(11, -2, 1), lamp(12, 2, 4), lamp(13, 0, 2), lamp(14, 1, 3)];
        const together = bakeLightmap([surface], four, LIT);
        const lamps = together.lamps[0]!;
        expect(lamps.sources).toEqual([12, 14, 13, 11]);
        // The surface's own patch holds none of their direct light.
        expect(sampleFloor(together, ground, 0)).toBe(0);
        const [su, sv, ou, ov] = together.scaleOffset[0]!;
        lamps.sources.forEach((source, n) => {
            const light = four.find((l) => l.source === source)!;
            const alone = bakeLightmap([surface], [{ ...light, color: [1, 1, 1], intensity: 1, mobility: 'static' }], LIT);
            const [u, v] = uvAtWorld(ground, 1, 0, 0.5)!;
            const page = Math.floor(n / 3) * 2;
            const at = (r: typeof together, du: number, dv: number) => decodeLightmap(r.pixels,
                Math.floor((ov + dv + v * sv) * r.size) * r.size + Math.floor((ou + du + u * su) * r.size));
            const share = at(together, lamps.patches[page]!, lamps.patches[page + 1]!)[n % 3]! / LIGHTMAP_RANGE;
            const [au, av, aou, aov] = alone.scaleOffset[0]!;
            const direct = decodeLightmap(alone.pixels,
                Math.floor((aov + v * av) * alone.size) * alone.size + Math.floor((aou + u * au) * alone.size))[0]!;
            expect(direct).toBeGreaterThan(0.01);
            expect(Math.abs(share * lamps.peaks[n]! - direct)).toBeLessThan(0.02);
        });
        expect(meshLightmapFields(together.scaleOffset[0]!, lamps)).toMatchObject({ lamps: lamps.sources, lampPeaks: lamps.peaks });
        expect(meshLightmapFields(together.scaleOffset[0]!, null)).not.toHaveProperty('lamps');
        // A realtime light is still the frame's, and one that reaches nothing here is not listed.
        expect(bakeLightmap([surface], [{ ...four[0]!, mobility: undefined }, { ...lamp(9, 500, 4) }], LIT).lamps[0]).toBeNull();
    });

    it('holds what a surface cannot follow at the brightness it was baked at, and says so', () => {
        const ground = baked(floor(4));
        const surface = { mesh: ground, transform: IDENTITY, albedo: [1, 1, 1] as [number, number, number], realtimeDirect: true, label: 'Floor' };
        const lights = Array.from({ length: MAX_SURFACE_LAMPS + 2 }, (_, i): BakeLight => ({ kind: 'point', position: [0, 2, 0], color: [1, 1, 1],
            intensity: 1 + i, radius: 12, mobility: 'stationary', source: i }));
        const result = bakeLightmap([surface], lights, LIT);
        expect(result.lamps[0]!.sources).toEqual([7, 6, 5, 4, 3, 2]);
        expect(result.notes.join()).toMatch(/Floor: 8 Stationary lights/);
        const weakest = bakeLightmap([surface], lights.slice(0, 2).map((l) => ({ ...l, mobility: 'static' as const })), LIT);
        expect(sampleFloor(result, ground, 0)).toBeCloseTo(sampleFloor(weakest, ground, 0), 2);
        // No room beside the patches: every one of them is held, none lost.
        const tight = { ...LIT, atlasSize: 32 };
        const crowded = bakeLightmap([surface], lights, tight);
        const whole = bakeLightmap([surface], lights.map((l) => ({ ...l, mobility: 'static' as const })), tight);
        expect(crowded.lamps[0]).toBeNull();
        expect(crowded.notes.join()).toMatch(/atlasSize/);
        expect(sampleFloor(crowded, ground, 3)).toBeCloseTo(sampleFloor(whole, ground, 3), 2);
    });

    it('lets no light of one patch spread into another', () => {
        // Half a floor, so half of each patch is empty for a neighbour's light to spread into.
        const quad = floor(4), ground = baked({ ...quad, indices: quad.indices.slice(0, 3) });
        const at = (x: number, light: Partial<BakeLight>): BakeLight => ({ kind: 'point', position: [x, 2, 0], color: [1, 1, 1],
            intensity: 2, radius: 12, mobility: 'stationary', ...light });
        // One floor lit red as it shines, one that only follows a lamp: their patches, and the lamps', all touch or nearly do.
        const surfaces = [0, 100, 200].map((x) => ({ mesh: ground, transform: translated(x, 0, 0), albedo: [1, 1, 1] as [number, number, number],
            realtimeDirect: true }));
        const result = bakeLightmap(surfaces, [at(0, { color: [1, 0, 0], mobility: 'static' }), at(100, { source: 1 }), at(200, { source: 2 })],
            { ...LIT, dilate: 4 });
        const texels = (surface: number, du: number, dv: number, ring: number): number[][] => {
            const [su, , ou, ov] = result.scaleOffset[surface]!, side = Math.round(su * result.size), out: number[][] = [];
            const x0 = Math.round((ou + du) * result.size), y0 = Math.round((ov + dv) * result.size);
            for (let y = Math.max(y0 - ring, 0); y < y0 + side + ring; y++) {
                for (let x = Math.max(x0 - ring, 0); x < x0 + side + ring; x++) out.push(decodeLightmap(result.pixels, y * result.size + x));
            }
            return out;
        };
        expect(Math.max(...texels(0, 0, 0, 0).map((c) => c[0]!))).toBeGreaterThan(0.1);
        for (const surface of [1, 2]) {
            expect(Math.max(...texels(surface, 0, 0, 0).flat())).toBe(0);
            const [u, v] = result.lamps[surface]!.patches;
            // The lamp's one channel, and nothing of a neighbour's even a texel past the patch.
            expect(Math.max(...texels(surface, u, v, 1).flatMap((c) => c.slice(1)))).toBe(0);
        }
    });

    it('packs beside what an atlas already holds, over none of it', () => {
        const held = [{ x: 0, y: 0, width: 40, height: 40 }, { x: 40, y: 0, width: 24, height: 24 }];
        const sides = [24, 40, 12, 70, 24];
        const placed = packBeside(100, held, sides);
        expect(placed.map((p) => p !== null)).toEqual([true, true, true, false, true]);
        const all = [...held, ...placed.flatMap((p, i) => (p ? [{ ...p, width: sides[i]!, height: sides[i]! }] : []))];
        for (const [i, a] of all.entries()) {
            expect(a.x + a.width <= 100 && a.y + a.height <= 100).toBe(true);
            for (const b of all.slice(i + 1)) {
                expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
            }
        }
    });

    it('keeps light brighter than one', () => {
        const ground = baked(floor(4));
        const result = bakeLightmap([{ mesh: ground, transform: IDENTITY }],
            [{ kind: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 7 }], LIT);
        expect(sampleFloor(result, ground, 0)).toBeCloseTo(7, 1);
    });

    it('is decoded by the shader with the range it was encoded with', () => {
        const src = ['GLSL', 'WGSL']
            .map((l) => readFileSync(path.resolve(__dirname, `../../src/esengine/resource/ShaderHeaders${l}.cpp`), 'utf8')).join('');
        const ranges = [...src.matchAll(/return c \* c \* ([\d.]+);/g)].map((m) => Number(m[1]));
        expect(ranges).toHaveLength(2);
        for (const r of ranges) expect(r).toBe(LIGHTMAP_RANGE);
    });
});

describe('what a bake lets through', () => {
    it('lets a cutout pass the share of the sky it does not cover', () => {
        const ground = baked(floor(8));
        const roof = baked(ceiling(1));
        const under = (coverage: number): number => sampleFloor(bakeLightmap(
            [{ mesh: ground, transform: IDENTITY }, { mesh: roof, transform: translated(0, 0.5, 0), coverage }],
            [], { ...LIT, samples: 256, ambient: [1, 1, 1] }), ground, 0);
        const solid = under(1), half = under(0.5), none = under(0);
        expect(none).toBeGreaterThan(0.9);
        expect(solid).toBeLessThan(none * 0.5);
        expect(half).toBeGreaterThan(solid + (none - solid) * 0.35);
        expect(half).toBeLessThan(solid + (none - solid) * 0.65);
    });

    it('passes the back of a layer lying a hair above a surface', () => {
        // A second floor two centimetres over the first, facing up as a decal or a
        // wet sheen does: finer than a lumel, so the floor under it keeps its sky.
        // A roof half a unit up (above) still hides it — that is resolvable.
        const ground = baked(floor(8));
        const layer = baked(floor(8));
        const result = bakeLightmap(
            [{ mesh: ground, transform: IDENTITY }, { mesh: layer, transform: translated(0, 0.02, 0) }],
            [], { ...LIT, samples: 64, ambient: [1, 1, 1] });
        expect(sampleFloor(result, ground, 0)).toBeGreaterThan(0.9);
    });

    it('reads the back of a two-sided surface as lit', () => {
        // A lit panel over the floor, facing the lamp: the floor under it sees only
        // the panel's back, which a one-sided panel does not give off light from.
        const ground = baked(floor(8));
        const panel = baked(floor(2));
        const lamp: BakeLight[] = [
            { kind: 'point', position: [0, 6, 0], color: [1, 1, 1], intensity: 8, radius: 40 },
        ];
        const under = (twoSided: boolean): number => sampleFloor(bakeLightmap([
            { mesh: ground, transform: IDENTITY, albedo: [1, 1, 1] },
            { mesh: panel, transform: translated(0, 3, 0), albedo: [1, 1, 1], twoSided },
        ], lamp, { ...LIT, bounces: 1, samples: 64 }), ground, 0);
        expect(under(false)).toBeLessThan(0.01);
        expect(under(true)).toBeGreaterThan(0.05);
    });
});

/** Brightest texel in one surface's patch of the atlas. */
function brightestOf(result: ReturnType<typeof bakeLightmap>, surface: number): number {
    const [su, sv, ou, ov] = result.scaleOffset[surface];
    let best = 0;
    const x0 = Math.floor(ou * result.size), x1 = Math.ceil((ou + su) * result.size);
    const y0 = Math.floor(ov * result.size), y1 = Math.ceil((ov + sv) * result.size);
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const [r, g, b] = decodeLightmap(result.pixels, y * result.size + x);
            best = Math.max(best, (r + g + b) / 3);
        }
    }
    return best;
}

/** The channels of the brightest texel in one surface's patch. */
function brightestChannels(result: ReturnType<typeof bakeLightmap>,
                           surface: number): [number, number, number] {
    const [su, sv, ou, ov] = result.scaleOffset[surface];
    let best = -1;
    let out: [number, number, number] = [0, 0, 0];
    const x0 = Math.floor(ou * result.size), x1 = Math.ceil((ou + su) * result.size);
    const y0 = Math.floor(ov * result.size), y1 = Math.ceil((ov + sv) * result.size);
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const rgb = decodeLightmap(result.pixels, y * result.size + x);
            const sum = rgb[0] + rgb[1] + rgb[2];
            if (sum > best) {
                best = sum;
                out = rgb;
            }
        }
    }
    return out;
}

/** Brightness of the floor at world z, on its centre line. */
function sampleFloor(result: ReturnType<typeof bakeLightmap>, mesh: MeshData, z: number): number {
    const uv = uvAtWorld(mesh, 0, 0, z);
    if (!uv) throw new Error(`no floor triangle at z=${z}`);
    return brightnessAt(result, 0, uv[0], uv[1]);
}

/** The same mesh with its lightmap UVs squeezed into a corner of their square. */
function squeezed(mesh: MeshData, by: number): MeshData {
    const uv1 = mesh.channels.find((c) => c.semantic === MeshChannel.TexCoord1)!;
    const vertices = mesh.vertices.slice();
    const view = new DataView(vertices.buffer);
    for (let i = 0; i < mesh.vertexCount; i++) {
        for (let k = 0; k < 2; k++) {
            const at = i * mesh.vertexStride + uv1.offset + k * 4;
            view.setFloat32(at, view.getFloat32(at, true) * by, true);
        }
    }
    return { ...mesh, vertices };
}

describe('a bake that does not fit', () => {
    it('names the surfaces taking the most room, and says a sparse lightmap UV set is why', () => {
        const surfaces: BakeSurface[] = [
            { mesh: squeezed(baked(floor(10)), 0.1), transform: IDENTITY, label: 'Road' },
            { mesh: baked(floor(10)), transform: translated(30, 0, 0), label: 'Square' },
        ];
        expect(() => bakeLightmap(surfaces, [], { atlasSize: 256, texelsPerUnit: 2 }))
            .toThrow(/The largest: Road \(256x256, its lightmap UVs cover \d\.\d%\).*Generate Lightmap UVs/);
        // Without the squeeze the same two fit.
        expect(() => bakeLightmap([{ ...surfaces[0]!, mesh: baked(floor(10)) }, surfaces[1]!], [],
                                  { atlasSize: 256, texelsPerUnit: 2, bounces: 0 })).not.toThrow();
    });
});
