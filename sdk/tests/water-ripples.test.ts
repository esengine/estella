// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { RippleField } from '../src/water/ripples';
import { rippleCoefficients } from '../src/water/rippleKernel';
import { waterGravity } from '../src/water/waves';
import { worldUnitsPerMeter } from '../src/ecs/worldUnits';
import { wakeStrength, type FloatingData } from '../src/water/floating';
import type { WaterSample } from '../src/water/waterPlugin';

const field = (): RippleField => new RippleField(64, 64);

describe('RippleField', () => {
    it('dies away the same whether frames are even or a hitch comes every few', () => {
        // Each step used to read the last one's height change as a velocity under its own length, so a long frame after short ones multiplied
        // every wave: a 0.1 s hitch every fourth frame took this ripple past 1e29 in twelve seconds, and the water shook.
        const settle = (dts: number[]): number => {
            const f = new RippleField(128, 256);
            f.disturb(128, 128, 6, 1);
            for (let t = 0, i = 0; t < 12; i++) { const dt = dts[i % dts.length]!; f.step(dt, 12, 0.3, 1); t += dt; }
            return f.peak();
        };
        const even = settle([1 / 60]);
        // Dispersed, the long slow waves of the bump are the last to leave the window: under 2% of it after twelve seconds.
        expect(even).toBeLessThan(0.02);
        for (const uneven of [[0.004, 1 / 30], [1 / 120, 1 / 120, 1 / 120, 0.1]]) {
            const peak = settle(uneven);
            expect(Number.isFinite(peak)).toBe(true);
            expect(peak).toBeLessThan(even * 2);
        }
    });

    it('is still until something disturbs it', () => {
        const f = field();
        f.step(0.1, 6, 0.5, 0.4);
        expect(f.peak()).toBe(0);
        expect(f.heightAt(10, 10)).toBe(0);
    });

    it('puts a smooth bump where it is disturbed, and feeds the foam there', () => {
        const f = field();
        f.disturb(32, 32, 4, 1);
        expect(f.heightAt(32, 32)).toBeGreaterThan(0.8);
        expect(f.heightAt(32 + 6, 32)).toBe(0);
        expect(f.foamAt(32, 32)).toBeGreaterThan(0.5);
        f.disturb(32, 32, 4, -1);
        expect(f.heightAt(32, 32)).toBeCloseTo(0, 6);
    });

    it('spreads a bump out as a train of round rings, its front past where a wave eight cells long has gone', () => {
        const f = field();
        f.disturb(32, 32, 2, 1);
        // One second, a wave eight cells long carried at 8 units a second: water's shorter waves run ahead of it, its longer ones lag.
        for (let i = 0; i < 60; i++) f.step(1 / 60, 8, 0, 0);
        const profile = Array.from({ length: 24 }, (_, r) => f.heightAt(32.5 + r, 32.5));
        const top = Math.max(...profile.map(Math.abs));
        const front = profile.reduce((far, h, r) => (Math.abs(h) > 0.2 * top ? r : far), 0);
        expect(front).toBeGreaterThanOrEqual(8);
        // A train, not one ring: the height changes sign more than twice going out.
        let turns = 0;
        for (let r = 1; r < profile.length; r++) if (Math.abs(profile[r]!) > 0.05 * top && profile[r]! * profile[r - 1]! < 0) turns++;
        expect(turns).toBeGreaterThan(2);
        // The same a quarter turn round (the diagonal's roundness is the next test's: a wave there swings as one along an axis).
        for (const r of [3, 6, 9]) expect(f.heightAt(32.5, 32.5 + r)).toBeCloseTo(f.heightAt(32.5 + r, 32.5), 3);
    });

    it('carries each length at the speed gravity and surface tension give it on water', () => {
        // A standing wave cos(k x) across the window, at rest: it swings as cos(omega t), omega^2 = g k + (sigma / rho) k^3 (scaled together
        // so a wave eight cells long runs at the speed asked for). Its first time through 0 at the middle gives omega.
        const n = 128, speed = 8;
        const swing = (cells: number, diagonal = false): number => {
            const f = new RippleField(n, n);
            const k = (2 * Math.PI) / cells;
            const height = (f as unknown as { height: Float32Array }).height, previous = (f as unknown as { previous: Float32Array }).previous;
            for (let j = 0; j < n; j++) {
                for (let i = 0; i < n; i++) {
                    const x = i + 0.5 - n / 2, z = j + 0.5 - n / 2;
                    height[j * n + i] = previous[j * n + i] = Math.cos(k * (diagonal ? (x + z) / Math.SQRT2 : x));
                }
            }
            const dt = 1 / 600;
            let last = f.heightAt(n / 2 + 0.5, n / 2 + 0.5), t = 0;
            for (let s = 0; s < 6000; s++) {
                f.step(dt, speed, 0, 0);
                t += dt;
                const now = f.heightAt(n / 2 + 0.5, n / 2 + 0.5);
                if (now <= 0) return Math.PI / 2 / (t - dt * now / (now - last));
                last = now;
            }
            return NaN;
        };
        const { g, tension } = rippleCoefficients(1, speed, waterGravity(), worldUnitsPerMeter());
        const water = (cells: number) => { const k = (2 * Math.PI) / cells; return Math.sqrt(g * k + tension * k ** 3); };
        // Within 10%: the kernel's spectrum is fitted (rippleKernel.ts); measured 1.075, 1.034 and 0.938 of water's at 8, 12 and 16 cells.
        // Longer waves run slow (0.78 at 24 cells): no kernel this small has |k|'s corner at 0.
        for (const cells of [8, 12, 16]) expect(Math.abs(swing(cells) / water(cells) - 1)).toBeLessThan(0.1);
        // Round: along the diagonal a length swings as it does along an axis.
        // Measured 0.934 and 0.960: the square stencil shows a little in the shortest.
        for (const cells of [8, 16]) expect(Math.abs(swing(cells, true) / swing(cells) - 1)).toBeLessThan(0.08);
        // Dispersion: the phase speeds (omega / k) of two lengths differ as water's do, not as one wave speed would have them.
        const speedOf = (cells: number, omega: number) => omega * cells / (2 * Math.PI);
        const measured = speedOf(8, swing(8)) / speedOf(16, swing(16));
        const expected = speedOf(8, water(8)) / speedOf(16, water(16));
        // The two errors above compound (1.075 and 0.938): within 15% of water's ratio, and clearly not 1.
        expect(Math.abs(measured - expected)).toBeLessThan(0.15 * expected);
        expect(Math.abs(expected - 1)).toBeGreaterThan(0.05);
    });

    it('stays stable at a large step by taking substeps', () => {
        const f = field();
        f.disturb(32, 32, 3, 1);
        for (let i = 0; i < 40; i++) f.step(0.1, 20, 0, 0);
        expect(Number.isFinite(f.peak())).toBe(true);
        expect(f.peak()).toBeLessThan(1.5);
    });

    it('loses height to damping, and the foam fades', () => {
        const f = field();
        f.disturb(32, 32, 4, 1);
        const before = f.foamAt(32, 32);
        for (let i = 0; i < 120; i++) f.step(1 / 60, 6, 2, 1);
        expect(f.peak()).toBeLessThan(0.1);
        expect(f.foamAt(32, 32)).toBeLessThan(before * 0.2);
    });

    it('lets waves out at the window\'s edge instead of reflecting them', () => {
        const f = field();
        f.disturb(32, 32, 2, 1);
        for (let i = 0; i < 360; i++) f.step(1 / 60, 10, 0, 0);
        // Six seconds at 10 units a second is far past the 32 units to the edge: what is left is the tail, not a ring coming back.
        expect(f.peak()).toBeLessThan(0.25);
    });

    it('moves its window in whole cells and carries the ripples with it', () => {
        const f = field();
        f.disturb(32, 32, 3, 1);
        const at = f.heightAt(32, 32);
        expect(f.recenter(32 + 10, 32)).toBe(true);
        expect(f.originX).toBeCloseTo(10, 6);
        expect(f.heightAt(32, 32)).toBeCloseTo(at, 6);
        expect(f.recenter(32 + 10, 32)).toBe(false);
        // Far away, nothing is carried: the water there is still.
        f.recenter(5000, 5000);
        expect(f.peak()).toBe(0);
    });

    it('is encoded for the shader: 128 at rest, the foam in green', () => {
        const f = field();
        let px = f.encode(1);
        expect(px[0]).toBe(128);
        expect(px[1]).toBe(0);
        expect(px[3]).toBe(255);
        f.disturb(32, 32, 4, 1);
        px = f.encode(1);
        const at = (Math.floor(32 / f.cell) * f.n + Math.floor(32 / f.cell)) * 4;
        expect(px[at]).toBeGreaterThan(220);
        expect(px[at + 1]).toBeGreaterThan(100);
        f.disturb(32, 32, 4, -2);
        expect(f.encode(1)[at]).toBeLessThan(100);
    });
});

describe('wakeStrength', () => {
    const floating: FloatingData = { buoyancy: 1, drag: 0, radius: 50, points: [], wake: 1 };
    const sample = (depth: number): WaterSample => ({ entity: 1 as never, depth, normal: [0, 1, 0], flow: [0, 0, 0], surface: [0, 0, 0], waterDepth: 1e6, audioIntensity: 1, bodyId: "", inside: true });

    it('is a dip for what goes down into the water, and a bump for what comes up', () => {
        expect(wakeStrength(sample(-10), [0, -300, 0], floating, 1 / 60)).toBeLessThan(0);
        expect(wakeStrength(sample(-10), [0, 300, 0], floating, 1 / 60)).toBeGreaterThan(0);
    });

    it('is made by moving along the surface too, and not by standing still', () => {
        expect(wakeStrength(sample(0), [200, 0, 0], floating, 1 / 60)).toBeLessThan(0);
        expect(wakeStrength(sample(0), [0, 0, 0], floating, 1 / 60)).toBeCloseTo(0, 12);
    });

    it('is nothing away from the surface, or with the multiplier at 0, and is capped', () => {
        expect(wakeStrength(sample(-500), [0, -300, 0], floating, 1 / 60)).toBe(0);
        expect(wakeStrength(sample(200), [0, -300, 0], floating, 1 / 60)).toBe(0);
        expect(wakeStrength(sample(-10), [0, -300, 0], { ...floating, wake: 0 }, 1 / 60)).toBe(0);
        expect(wakeStrength(null, [0, -300, 0], floating, 1 / 60)).toBe(0);
        expect(wakeStrength(sample(-10), [0, -1e9, 0], floating, 1 / 60)).toBeCloseTo(-10, 6);
    });
});
