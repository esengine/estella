// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';

/** A port of the Water shader's `waterCurl` (waterShader.ts, GLSL and WGSL twins): keep the constants in step with it. */
function waterCurl(ahead: number, height: number, crest: number, over: number, leaned: number, leanedCrest: number, surfLength: number) {
    if (ahead <= 0 || over <= 0 || crest <= 0) return { on: 0, up: 0, faces: [0, 1] };
    const skin = 0.15 * crest, r = (crest - 0.94 * skin) / 1.94;
    const start = 1.9199, tip = start - 2.4435 * over, foot = 4.3633;
    const c = [leanedCrest - (r + skin) * Math.cos(start), crest - (r + skin) * Math.sin(start)];
    const t = Math.min(Math.max(ahead / (0.35 * surfLength), 0), 1);
    const outer = (start - tip) * (r + 0.5 * skin), inner = (foot - tip) * r;
    const along = Math.min(t / 0.85, 1) * (outer + inner);
    const here = [ahead + leaned, height];
    let to: number[], faces: number[];
    if (along < outer) {
        const k = along / Math.max(outer, 1e-6), a = start + (tip - start) * k;
        faces = [Math.cos(a), Math.sin(a)];
        to = [0, 1].map(i => c[i] + (r + skin * (1 - k)) * faces[i]);
    } else {
        const a = tip + (foot - tip) * ((along - outer) / Math.max(inner, 1e-6));
        faces = [-Math.cos(a), -Math.sin(a)];
        to = [0, 1].map(i => c[i] - r * faces[i]);
    }
    const s = Math.min(Math.max((t - 0.85) / 0.15, 0), 1);
    const past = t > 0.85 ? s * s * (3 - 2 * s) : 0, w = ((o) => o * o * (3 - 2 * o))(Math.min(Math.max(over, 0), 1));
    const turn = w * (1 - past);
    faces = [faces[0] * turn, 1 + (faces[1] - 1) * turn];
    const l = Math.hypot(faces[0], faces[1]);
    return {
        on: (to[0] + (here[0] - to[0]) * past - here[0]) * w,
        up: (to[1] + (here[1] - to[1]) * past - here[1]) * w,
        faces: l > 1e-3 ? faces.map(v => v / l) : [1, 0],
    };
}

describe('breaker curl profile', () => {
    const crest = 100, length = 800;
    const aheads = Array.from({ length: 41 }, (_, i) => (i / 40) * 0.35 * length);

    it('moves nothing before the lip starts to go over', () => {
        for (const ahead of aheads) {
            const p = waterCurl(ahead, 20, crest, 0, 30, 50, length);
            expect([p.on, p.up]).toEqual([0, 0]);
        }
    });

    it('carries a wave only beginning to break a small part of the way', () => {
        const furthest = (over: number) => Math.max(...aheads.map((ahead) => {
            const p = waterCurl(ahead, 0, crest, over, 0, 0, length);
            return Math.hypot(p.on, p.up);
        }));
        expect(furthest(0.2)).toBeLessThan(0.15 * furthest(1));
    });

    it('spreads a full curl evenly, keeps it above the rest level and faces with unit length', () => {
        // The stretch laid along the profile: the first 85% of the reach, the rest eases back to where the water lay.
        const points = Array.from({ length: 33 }, (_, i) => {
            const ahead = Math.max((i / 32) * 0.85 * 0.35 * length, 1e-6);
            const p = waterCurl(ahead, 0, crest, 1, 0, 0, length);
            expect(Math.hypot(p.faces[0], p.faces[1])).toBeCloseTo(1, 6);
            return [ahead + p.on, p.up];
        });
        const steps = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
        const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
        // The profile folds back on itself at the lip's tip, so the one chord across the tip is shorter than the water along it.
        const uneven = steps.filter(step => Math.abs(step - mean) / mean >= 0.25);
        expect(uneven.length).toBeLessThanOrEqual(1);
        for (const step of uneven) expect(step).toBeLessThan(mean);
        for (const [, up] of points) expect(up).toBeGreaterThanOrEqual(-0.05 * crest);
    });
});
