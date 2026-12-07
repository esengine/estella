import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { decodeMesh } from '../../sdk/src/asset/meshFormat';
import { bakeMeshSdf, meshPositions, sampleMeshSdf, type MeshSdf } from '../src/assets/meshSdf';

// The scanned castle door and fort pieces of examples/dusk-fort: open shells, sheets a few centimetres thick, walls a metre thick.
const DIR = path.resolve(__dirname, '../../examples/dusk-fort/assets/models');
// REAL_MESHES=all measures every mesh of the example (a minute); the test itself takes the door and two pieces of the fort.
const CHOSEN = ['large_castle_door_2k_0_0', 'large_castle_door_2k_1_0', 'large_castle_door_2k_2_0', 'modular_fort_01_2k_19_1', 'modular_fort_01_2k_13_1'];
type V = [number, number, number];

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

/** Where a ray first crosses a triangle of the mesh, from either side (Moller-Trumbore), or Infinity. */
function hitMesh(pos: Float32Array, idx: ArrayLike<number>, o: V, d: V): number {
    let best = Infinity;
    for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t]! * 3, b = idx[t + 1]! * 3, c = idx[t + 2]! * 3;
        const e1x = pos[b]! - pos[a]!, e1y = pos[b + 1]! - pos[a + 1]!, e1z = pos[b + 2]! - pos[a + 2]!;
        const e2x = pos[c]! - pos[a]!, e2y = pos[c + 1]! - pos[a + 1]!, e2z = pos[c + 2]! - pos[a + 2]!;
        const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det, tx = o[0] - pos[a]!, ty = o[1] - pos[a + 1]!, tz = o[2] - pos[a + 2]!;
        const u = (tx * px + ty * py + tz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (dist > 1e-6 && dist < best) best = dist;
    }
    return best;
}
/** The trace the dynamic GI runs: a step is what the field says, never under a quarter cell; under a quarter cell is a hit. */
function trace(sdf: MeshSdf, o: V, d: V, maxT: number): number {
    let t = 0;
    for (let i = 0; i < 20000 && t < maxT; i++) {
        const v = sampleMeshSdf(sdf, [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]);
        if (v < sdf.cell * 0.25) return t;
        t += Math.max(v, sdf.cell * 0.25);
    }
    return Infinity;
}

describe('the distance field of a real model', () => {
    it('stops the rays its triangles stop, and stops fewer that pass it by than a field grown all round', () => {
        const all = process.env.REAL_MESHES === 'all';
        const files = readdirSync(DIR).filter((f) => f.endsWith('.esmesh') && (all || CHOSEN.includes(f.replace('.esmesh', '')))).sort();
        expect(files.length).toBeGreaterThanOrEqual(CHOSEN.length);
        // Per way of growing: rays the mesh stops and the field lets by, rays that miss the mesh and the field stops, hits, cells too early summed.
        const sum = { rays: 0, none: [0, 0, 0, 0], round: [0, 0, 0, 0], thin: [0, 0, 0, 0] };
        for (const f of files) {
            const data = decodeMesh(new Uint8Array(readFileSync(path.join(DIR, f))));
            const pos = meshPositions(data)!;
            const ext = [0, 1, 2].map((k) => data.aabbMax[k]! - data.aabbMin[k]!);
            const none = bakeMeshSdf(data, { cellSize: 0.1, inflate: 0 })!, thin = bakeMeshSdf(data, { cellSize: 0.1 })!;
            const round: MeshSdf = { ...none, inflate: thin.inflate, distance: none.distance.map((v) => v - thin.inflate) };
            const centre = [0, 1, 2].map((k) => (data.aabbMin[k]! + data.aabbMax[k]!) / 2), radius = Math.hypot(...ext) / 2 + 3 * none.cell;
            const rand = rng(12345 + f.length * 977 + data.indices.length);
            const rays = Math.min(all ? 1500 : 500, Math.floor(6e7 / data.indices.length));
            const stat = { none: [0, 0, 0, 0], round: [0, 0, 0, 0], thin: [0, 0, 0, 0] };
            for (let r = 0; r < rays; r++) {
                const z = rand() * 2 - 1, a = rand() * Math.PI * 2, s = Math.sqrt(1 - z * z);
                const o: V = [centre[0]! + radius * s * Math.cos(a), centre[1]! + radius * s * Math.sin(a), centre[2]! + radius * z];
                const to: V = [data.aabbMin[0]! + rand() * ext[0]! - o[0], data.aabbMin[1]! + rand() * ext[1]! - o[1], data.aabbMin[2]! + rand() * ext[2]! - o[2]];
                const l = Math.hypot(...to), d: V = [to[0] / l, to[1] / l, to[2] / l];
                const truth = hitMesh(pos, data.indices, o, d);
                for (const [name, sdf] of [['none', none], ['round', round], ['thin', thin]] as const) {
                    const t = trace(sdf, o, d, radius * 2.2), st = stat[name];
                    if (truth < Infinity && t === Infinity) st[0]++;
                    else if (truth === Infinity && t < Infinity) st[1]++;
                    else if (truth < Infinity) { st[2]++; st[3] += (truth - t) / none.cell; }
                }
            }
            sum.rays += rays;
            for (const k of ['none', 'round', 'thin'] as const) for (let j = 0; j < 4; j++) sum[k][j]! += stat[k][j]!;
            if (all) console.log(`${f.padEnd(34)} ${String(data.indices.length / 3).padStart(5)} tris  ${ext.map((e) => e.toFixed(2)).join(' x ').padEnd(22)} let by / stopped wrongly: none ${stat.none[0]}/${stat.none[1]}  all round ${stat.round[0]}/${stat.round[1]}  where thin ${stat.thin[0]}/${stat.thin[1]}`);
        }
        const line = (st: number[]) => `let by ${st[0]} (${(100 * st[0]! / sum.rays).toFixed(2)}%), stopped wrongly ${st[1]} (${(100 * st[1]! / sum.rays).toFixed(2)}%), hits ${(st[3]! / Math.max(st[2]!, 1)).toFixed(2)} cells early`;
        console.log(`${sum.rays} rays over ${files.length} meshes\n  not grown:        ${line(sum.none)}\n  grown all round:  ${line(sum.round)}\n  grown where thin: ${line(sum.thin)}`);
        // Ungrown, the door's planks (a tenth of a cell thick in places) let a ray in a hundred through. Grown where thin, one in a thousand at most.
        expect(sum.thin[0]! / sum.rays).toBeLessThan(0.001);
        expect(sum.none[0]! / sum.rays).toBeGreaterThan(sum.thin[0]! / sum.rays);
        // And it stops fewer rays that miss the mesh, and stops the rest nearer where they are stopped, than a field grown all round.
        expect(sum.thin[1]!).toBeLessThan(sum.round[1]!);
        expect(sum.thin[3]! / sum.thin[2]!).toBeLessThan(sum.round[3]! / sum.round[2]! - 0.1);
    }, 300000);
});
