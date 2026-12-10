// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { worldUnitsPerMeter, setWorldUnitsPerMeter, worldGravity } from '../src/ecs/worldUnits';
import { SURF_BREAKS_AT, WAVE_SET, surfBroken, surfCrest, surfHeight, waveBend, waveFade, waveHeight, waveSlope, type WaveParams } from '../src/water/waves';
import { WATER_SHADER_TEMPLATE } from '../src/water/waterShader';
import { withWgslTwin } from '../src/shaders/wgsl/twin';

/** The shader as a device that draws through WebGPU has it: its GLSL, and the WGSL written from it as it compiles. */
const twinned = (): string => withWgslTwin(WATER_SHADER_TEMPLATE.source);
import { buildOceanMesh, oceanReach, oceanSnap } from '../src/water/waterMesh';
import { MeshChannel } from '../src/asset/meshFormat';
import type { MeshData } from '../src/asset/meshFormat';

const params: WaveParams = { height: 0.8, length: 14, speed: 1, direction: 30 };

it('uses ascending GLSL edges for the grazing normal fade', () => {
    expect(WATER_SHADER_TEMPLATE.source).toContain('smoothstep(-0.3, 0.1, -dot(N, viewDir))');
});

function positions(mesh: MeshData): Float32Array {
    const channel = mesh.channels.find((c) => c.semantic === MeshChannel.Position)!;
    const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset);
    const out = new Float32Array(mesh.vertexCount * 3);
    for (let i = 0; i < mesh.vertexCount; i++) {
        for (let k = 0; k < 3; k++) out[i * 3 + k] = view.getFloat32(i * mesh.vertexStride + channel.offset + k * 4, true);
    }
    return out;
}

function colorRed(mesh: MeshData, i: number): number {
    const channel = mesh.channels.find((c) => c.semantic === MeshChannel.Color)!;
    return mesh.vertices[i * mesh.vertexStride + channel.offset]! / 255;
}

/** Twice the signed area of a triangle on the xz plane, and the sign of its normal's y: positive faces up. */
function facing(p: Float32Array, a: number, b: number, c: number): number {
    const ux = p[b * 3]! - p[a * 3]!, uz = p[b * 3 + 2]! - p[a * 3 + 2]!;
    const vx = p[c * 3]! - p[a * 3]!, vz = p[c * 3 + 2]! - p[a * 3 + 2]!;
    return uz * vx - ux * vz;
}

describe('the waves', () => {
    it('keeps wind waves and surf on the same physical clock across project units', () => {
        const saved = worldUnitsPerMeter();
        const sample = (units: number) => {
            setWorldUnitsPerMeter(units);
            const p = { ...params, length: 5.55 * units, height: 0.4 * units };
            return [waveHeight(p, 2 * units, units, 0.73) / units,
                ...waveSlope(p, 2 * units, units, 0.73),
                surfHeight(units, 0.5 * units, 4 * units, 1, 0.73) / units];
        };
        try {
            const metres = sample(1);
            for (const units of [10, 100, 1000]) sample(units).forEach((v, i) => expect(v).toBeCloseTo(metres[i]!, 9));
        } finally { setWorldUnitsPerMeter(saved); }
    });

    it('is the sum of the set\'s peaked sines', () => {
        const t = 1.3;
        const [x, z] = waveBend(3.7, -2.2, params.length);
        let expected = 0;
        for (const [heading, lengthShare, heightShare, speedShare] of WAVE_SET) {
            const k = 2 * Math.PI / (params.length * lengthShare);
            const a = (params.direction + heading) * Math.PI / 180;
            const theta = k * (Math.sin(a) * x + Math.cos(a) * z) - Math.sqrt(worldGravity() * worldUnitsPerMeter() * k) * params.speed * speedShare * t;
            expected += params.height * heightShare * Math.exp(Math.sin(theta) - 1);
        }
        expect(waveHeight(params, 3.7, -2.2, t)).toBeCloseTo(expected, 10);
    });

    it("bends its crests: one wave's crest is no straight line", () => {
        // Walk along the first wave's crest line as a straight sine would have it, and read how far the phase moves off it.
        const a = params.direction * Math.PI / 180;
        const along = [Math.cos(a), -Math.sin(a)];
        const k = 2 * Math.PI / params.length;
        const phases: number[] = [];
        for (let s = 0; s <= 40; ++s) {
            const [bx, bz] = waveBend(along[0]! * s * params.length, along[1]! * s * params.length, params.length);
            phases.push(k * (Math.sin(a) * bx + Math.cos(a) * bz));
        }
        expect(Math.max(...phases) - Math.min(...phases)).toBeGreaterThan(Math.PI);
    });

    it('bends by no more than keeps the surface from folding over itself', () => {
        for (let u = -50; u < 50; u += 0.37) {
            const [, , xAlongZ, zAlongX] = waveBend(u * params.length, -u * 1.7 * params.length, params.length);
            expect(Math.abs(xAlongZ)).toBeLessThan(0.4);
            expect(Math.abs(zAlongX)).toBeLessThan(0.4);
        }
    });

    it('is bent by the same numbers in the shader, in both languages and both stages', () => {
        // The transpiler writes every operation in brackets, so the terms are compared without them.
        const bare = (s: string): string => s.replace(/[()\s]/g, '');
        const source = bare(twinned());
        for (const term of ['span * 0.45 * sin(q.y * 0.73 + 1.3)', 'span * 0.45 * sin(q.x * 0.61 + 2.7)', '0.3285 * cos(q.y * 0.73 + 1.3)', '0.2745 * cos(q.x * 0.61 + 2.7)']) {
            expect(source.split(bare(term)).length - 1, term).toBeGreaterThanOrEqual(4);
        }
        expect(twinned().split('vec4 waterBend(').length - 1).toBe(2);
        expect(twinned().split('fn waterBend(').length - 1).toBe(2);
    });

    it('has its waves written into the shader as the numbers the set gives, in both languages', () => {
        const source = twinned();
        WAVE_SET.forEach(([heading, lengthShare, heightShare, speedShare]) => {
            const radians = heading * Math.PI / 180;
            const numbers = [Math.cos(radians), Math.sin(radians), 1 / lengthShare, speedShare / Math.sqrt(lengthShare)].map((n) => n.toFixed(6));
            // The last argument is where the chop's squeeze is summed: by reference in WGSL (&squeeze), inout in GLSL.
            const call = `run, far, ${numbers.join(', ')}, ${heightShare.toFixed(6)}, `;
            expect(source.split(call).length - 1, call).toBe(2);
        });
    });

    it('has a slope that is the derivative of its height', () => {
        const e = 1e-4;
        for (const [x, z, t] of [[0, 0, 0], [5.5, -3.1, 2.4], [-12, 9, 7.7]] as const) {
            const [sx, sz] = waveSlope(params, x, z, t);
            expect(sx).toBeCloseTo((waveHeight(params, x + e, z, t) - waveHeight(params, x - e, z, t)) / (2 * e), 4);
            expect(sz).toBeCloseTo((waveHeight(params, x, z + e, t) - waveHeight(params, x, z - e, t)) / (2 * e), 4);
        }
    });

    it('moves with time and is calm without height', () => {
        expect(waveHeight(params, 1, 1, 0)).not.toBeCloseTo(waveHeight(params, 1, 1, 3), 3);
        expect(waveHeight({ ...params, height: 0 }, 1, 1, 5)).toBe(0);
    });

    it('leaves out the waves a coarse cell cannot draw', () => {
        expect(waveFade(14, 0)).toBe(1);
        expect(waveFade(14, 1)).toBe(1);
        expect(waveFade(14, 14 / 3)).toBe(0);
        expect(waveFade(14, 14 / 4.5)).toBeCloseTo(0.5, 10);
        const fine = waveHeight(params, 2, 3, 1, 0);
        const coarse = waveHeight(params, 2, 3, 1, 8);
        expect(coarse).not.toBeCloseTo(fine, 3);
    });
});

describe('an ocean\'s apron', () => {
    it('runs from the rings to the horizon, facing up, with no gap and no overlap', () => {
        const cells = 16, rings = 3, cell = 1, far = 1000;
        const plain = buildOceanMesh(cells, rings, cell), mesh = buildOceanMesh(cells, rings, cell, far);
        const p = positions(mesh), reach = oceanReach(cells, rings, cell);
        expect(mesh.aabbMax[0]).toBeCloseTo(far, 3);
        expect(mesh.aabbMin[2]).toBeCloseTo(-far, 3);
        let area = 0;
        for (let t = plain.indices.length; t < mesh.indices.length; t += 3) {
            const f = facing(p, mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!);
            expect(f).toBeGreaterThan(0);
            area += f / 2;
        }
        expect(area).toBeCloseTo((2 * far) ** 2 - (2 * reach) ** 2, 1);
    });

    it('is marked (green 0) and the rings are not, and the shader lays what is marked at the open sea’s level', () => {
        const plain = buildOceanMesh(16, 3, 1), mesh = buildOceanMesh(16, 3, 1, 1000);
        const channel = mesh.channels.find((c) => c.semantic === MeshChannel.Color)!;
        const green = (i: number): number => mesh.vertices[i * mesh.vertexStride + channel.offset + 1]!;
        for (let i = 0; i < plain.vertexCount; i++) expect(green(i)).toBe(255);
        for (let i = plain.vertexCount; i < mesh.vertexCount; i++) expect(green(i)).toBe(0);
        // A river over a cliff under the rings' edge otherwise lifts its strip of the apron, out to the horizon, to the river's height.
        const source = WATER_SHADER_TEMPLATE.source;
        expect(source).toContain('float rest = es_vertexColor.g < 0.5 && u_oceanOn > 0.5 ? waterOceanHeight(heightReference) : zone.x;');
        expect(source).toContain('if (es_vertexColor.g < 0.5 && mc.u_oceanOn > 0.5) { rest = waterOceanHeight(heightReference); }');
    });

    it('is not there when it would end inside the rings', () => {
        expect(buildOceanMesh(16, 3, 1, 10).indices.length).toBe(buildOceanMesh(16, 3, 1).indices.length);
    });
});

describe('the surface\'s mesh', () => {
    const cells = 16, rings = 4, cell = 1;
    const mesh = buildOceanMesh(cells, rings, cell);
    const p = positions(mesh);

    it('reaches as far as it says and tiles its square exactly once', () => {
        const reach = oceanReach(cells, rings, cell);
        expect(reach).toBe(64);
        expect(mesh.aabbMax[0]).toBe(reach);
        let area = 0;
        for (let t = 0; t < mesh.indices.length; t += 3) {
            const f = facing(p, mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!);
            expect(f).toBeGreaterThan(0);
            area += f / 2;
        }
        expect(area).toBeCloseTo((2 * reach) ** 2, 3);
    });

    it('marks each vertex with its ring, which the shader turns into a cell size', () => {
        const reds = new Set<number>();
        for (let i = 0; i < mesh.vertexCount; i++) reds.add(Math.round(colorRed(mesh, i) * 7));
        expect([...reds].sort()).toEqual([0, 1, 2, 3]);
    });

    it('snaps to the lattice its coarsest ring lines up on', () => {
        expect(oceanSnap(rings, cell)).toBe(8);
    });
});

describe('the surf over ground whose depth is known', () => {
    const height = 1.2, length = 16;

    it('is as it was where the depth is not known', () => {
        expect(surfCrest(height, length, Infinity)).toBe(height);
        expect(surfBroken(height, length, Infinity)).toBe(0);
        expect(surfHeight(6, height, length, 1, 0.4)).toBe(surfHeight(6, height, length, 1, 0.4, 6, Infinity));
    });

    it('stands as it came in deep water, and grows as the water shoals, by a half at most', () => {
        expect(surfCrest(height, length, 40)).toBeCloseTo(height, 9);
        expect(surfCrest(height, length, length / 2)).toBeCloseTo(height, 9);
        const at4 = surfCrest(height, length, 4), at3 = surfCrest(height, length, 3);
        expect(at4).toBeGreaterThan(height);
        expect(at3).toBeGreaterThan(at4);
        expect(at3).toBeLessThanOrEqual(height * 1.5);
        expect(surfBroken(height, length, 3)).toBe(0);
    });

    it('breaks where it would stand taller than 0.78 of the depth, and runs on as a bore no taller than that', () => {
        // Where the shoaled wave meets the limit: nothing taken seaward of it, more and more inshore.
        let breaksAt = 0;
        for (let d = 6; d > 0; d -= 0.01) if (surfBroken(height, length, d) > 0) { breaksAt = d; break; }
        expect(breaksAt).toBeGreaterThan(height / SURF_BREAKS_AT);
        expect(breaksAt).toBeLessThan(1.5 * height / SURF_BREAKS_AT + 0.02);
        expect(surfCrest(height, length, 1)).toBeCloseTo(SURF_BREAKS_AT, 9);
        expect(surfBroken(height, length, 1)).toBeGreaterThan(surfBroken(height, length, 1.5));
        expect(surfBroken(height, length, 0)).toBe(1);
    });

    it('leaves a sheet at the waterline to run up the ground', () => {
        expect(surfCrest(height, length, 0)).toBeCloseTo(0.18 * height, 9);
        expect(surfCrest(height, length, -3)).toBeCloseTo(0.18 * height, 9);
    });

    it('is the same water at any world scale', () => {
        for (const units of [1, 100]) {
            expect(surfCrest(height * units, length * units, 2 * units) / units).toBeCloseTo(surfCrest(height, length, 2), 9);
            expect(surfBroken(height * units, length * units, 1 * units)).toBeCloseTo(surfBroken(height, length, 1), 9);
        }
    });

    it('is what the Water shader draws: the same numbers in its GLSL and in the WGSL written beside it', () => {
        const source = WATER_SHADER_TEMPLATE.source;
        for (const text of ['0.78 * d', '0.18 * height', '1.0, 1.5)', 'u_zoneRange.w * 0.99']) expect(source.split(text).length).toBeGreaterThanOrEqual(3);
    });
});
