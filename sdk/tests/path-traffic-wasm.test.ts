// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  path-traffic-wasm.test.ts
 * @brief Items on their way along paths, through the real engine: what comes and goes, and where each is by the clock.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/app/app';
import { MeshRenderer, Parent, RuntimeOnly, Transform } from '../src/ecs/component';
import { setPlayMode } from '../src/ecs/env';
import { GameplayPlugin } from '../src/gameplay/GameplayPlugin';
import { PathTraffic, samplePath, type PathTrafficAPI } from '../src/gameplay/pathTraffic';
import { q } from '../src/math/quat';
import { DrawnContent } from '../src/render/renderDemand';
import { SplineCurve } from '../src/spline/curve';
import type { Vec3 } from '../src/types';
import type { ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

const curveOf = (points: Vec3[], type: 'linear' | 'smooth' = 'linear') => new SplineCurve(points.map((p) => ({ ...p, width: 1, type })) as never);

describe('a path cut into even pieces', () => {
    it('is its two ends where it is straight', () => {
        const samples = samplePath(curveOf([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 500 }]), 40);
        expect(samples.length).toBe(14);
        expect([...samples.slice(7, 10)]).toEqual([0, 0, 500]);
        expect([...samples.slice(3, 7)].map((v) => Math.abs(v))).toEqual([0, 0, 0, 1]);
    });

    it('stays within a hair of the curve, and turns with it', () => {
        const curve = curveOf([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 300 }, { x: 300, y: 60, z: 300 }], 'smooth');
        const samples = samplePath(curve, 40), pieces = samples.length / 7 - 1, step = curve.length / pieces;
        let worst = 0;
        for (let i = 0; i < 400; i++) {
            const s = curve.length * (i + 0.5) / 400, piece = Math.floor(s / step), t = s / step - piece;
            const p = curve.position(s);
            worst = Math.max(worst, Math.hypot(...[0, 1, 2].map((c) => samples[piece * 7 + c]! * (1 - t) + samples[(piece + 1) * 7 + c]! * t - p[c]!)));
        }
        expect(worst).toBeLessThan(40 * 0.0075);
        for (let i = 1; i < pieces; i++) {
            const [x, y, z, w] = samples.slice(i * 7 + 3, i * 7 + 7) as unknown as [number, number, number, number];
            const ahead = q.rotate({ x, y, z, w }, { x: 0, y: 0, z: 1 }), up = q.rotate({ x, y, z, w }, { x: 0, y: 1, z: 0 });
            const a = curve.position((i - 0.5) * step), b = curve.position((i + 0.5) * step), l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
            expect(ahead.x * (b[0] - a[0]) / l + ahead.y * (b[1] - a[1]) / l + ahead.z * (b[2] - a[2]) / l).toBeCloseTo(1, 5);
            expect(up.y).toBeGreaterThan(0.9);
        }
    });

    it('goes straight up without its items spinning', () => {
        const samples = samplePath(curveOf([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 100 }, { x: 0, y: 200, z: 100 }]), 40);
        for (let i = 0; i < samples.length; i += 7) {
            const [x, y, z, w] = samples.slice(i + 3, i + 7) as unknown as [number, number, number, number];
            expect(Math.abs(q.rotate({ x, y, z, w }, { x: 1, y: 0, z: 0 }).x)).toBeCloseTo(1, 5);
        }
    });
});

describe.skipIf(!HAS_WASM)('items on their way along paths', () => {
    let core: ESEngineModule, app: App, traffic: PathTrafficAPI;

    beforeAll(async () => { core = await loadWasmModule(); });
    beforeEach(() => {
        app = App.new();
        app.connectCpp(new core.Registry(), core, { ownedRegistry: true });
        setPlayMode(true);
        app.addPlugin(new GameplayPlugin());
        traffic = app.getResource(PathTraffic);
        traffic.followsTime = false;
        traffic.setClock(0);
    });
    afterEach(() => { app.quit(); setPlayMode(false); });

    const belt = (over: Partial<Parameters<PathTrafficAPI['addPath']>[0]> = {}) =>
        traffic.addPath({ along: [{ x: 0, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 }], speed: 100, spacing: 50, ...over });
    const holders = () => app.world.getEntitiesWithComponents([RuntimeOnly, MeshRenderer]);

    it('draws while the clock runs under items, and lets the screen rest when it stands or the belts are empty', () => {
        const registry = app.world.getCppRegistry()!, drawn = new DrawnContent();
        const moved = (now: number) => { drawn.take(registry, 0); traffic.setClock(now); return drawn.changed(registry, 0); };
        const path = belt(), kind = traffic.addKind({ look: { mesh: 1 } });
        expect(moved(1)).toBe(false);
        const item = traffic.enter(path, kind);
        expect(item).not.toBe(0);
        expect(moved(2)).toBe(true);
        expect(moved(2)).toBe(false);
        drawn.take(registry, 0);
        traffic.leave(item);
        expect(drawn.changed(registry, 0)).toBe(true);
        expect(moved(3)).toBe(false);
    });

    it('run at the speed, stop at the end and queue behind each other', () => {
        const path = belt(), kind = traffic.addKind({ look: { mesh: 1 } });
        const first = traffic.enter(path, kind, 200), second = traffic.enter(path, kind, 100);
        expect(first && second).toBeTruthy();
        expect(traffic.enter(path, kind, 130)).toBe(0);
        expect(traffic.count(path)).toBe(2);
        expect(traffic.arrival(path)).toBeCloseTo(8, 9);
        traffic.setClock(3);
        expect(traffic.distance(first)).toBeCloseTo(500, 9);
        expect(traffic.distance(second)).toBeCloseTo(400, 9);
        traffic.setClock(20);
        expect(traffic.distance(first)).toBeCloseTo(1000, 9);
        expect(traffic.distance(second)).toBeCloseTo(950, 9);
        expect(traffic.front(path)).toBe(first);
        expect(traffic.behind(first)).toBe(second);
        expect(traffic.behind(second)).toBe(0);
    });

    it('move up when the one in front is taken, and go on when the path runs again', () => {
        const path = belt({ stop: 500 }), kind = traffic.addKind({ look: { mesh: 1 } });
        const items = [400, 350, 300].map((at) => traffic.enter(path, kind, at));
        traffic.setClock(10);
        expect(items.map((item) => traffic.distance(item))).toEqual([500, 450, 400]);
        expect(traffic.leave(items[0]!)).toBe(true);
        expect(traffic.leave(items[0]!)).toBe(false);
        expect(traffic.distance(items[0]!)).toBeLessThan(0);
        traffic.setClock(10.2);
        expect(traffic.distance(items[1]!)).toBeCloseTo(470, 9);
        traffic.setSpeed(path, 0);
        traffic.setClock(15);
        expect(traffic.distance(items[1]!)).toBeCloseTo(470, 9);
        traffic.setSpeed(path, 100);
        traffic.setClock(16);
        expect(items.slice(1).map((item) => traffic.distance(item))).toEqual([500, 450]);
    });

    it('are drawn by one entity for a kind and a region, not one each', () => {
        const near = [belt(), belt({ along: [{ x: 0, y: 0, z: 200 }, { x: 1000, y: 0, z: 200 }] })];
        const far = belt({ along: [{ x: 0, y: 0, z: 50000 }, { x: 1000, y: 0, z: 50000 }] });
        const crate = traffic.addKind({ look: { mesh: 1 } }), ore = traffic.addKind({ look: { mesh: 2 } });
        const before = app.world.entityCount();
        for (const path of near) for (let i = 0; i < 20; i++) expect(traffic.enter(path, crate, 950 - i * 50)).toBeGreaterThan(0);
        expect(app.world.entityCount() - before).toBe(1);
        traffic.enter(far, crate, 0);
        traffic.enter(far, ore, 100);
        expect(app.world.entityCount() - before).toBe(3);
        traffic.clear();
        expect(app.world.entityCount()).toBe(before);
        expect(traffic.enter(near[0]!, crate, 0)).toBe(0);
    });

    it('stand in the space of what carries the path', () => {
        const ship = app.world.spawn('ship');
        app.world.insert(ship, Transform, { position: { x: 5000, y: 0, z: 0 } });
        const path = belt({ parent: ship }), kind = traffic.addKind({ look: { mesh: 1 } });
        traffic.enter(path, kind);
        const [holder] = holders();
        expect(app.world.get(holder!, Parent).entity).toBe(ship);
    });

    it('are drawn again after a scene takes away what drew them', () => {
        const path = belt(), kind = traffic.addKind({ look: { mesh: 1 } });
        const item = traffic.enter(path, kind, 500);
        app.world.despawn(holders()[0]!);
        expect(traffic.enter(path, kind, 100)).toBeGreaterThan(0);
        expect(holders()).toHaveLength(1);
        // The one that was on it went with the entity.
        expect(traffic.leave(item)).toBe(false);
        expect(traffic.count(path)).toBe(1);
    });

    it('follow the time of the game', async () => {
        traffic.followsTime = true;
        const path = belt(), kind = traffic.addKind({ look: { mesh: 1 } });
        await app.tick(1 / 50);
        const item = traffic.enter(path, kind);
        for (let i = 0; i < 50; i++) await app.tick(1 / 50);
        expect(traffic.distance(item)).toBeCloseTo(100, 3);
    });

    it('have no path where there is none to be had', () => {
        expect(belt({ along: [{ x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }] })).toBe(0);
        expect(belt({ spacing: 0 })).toBe(0);
        expect(belt({ speed: -1 })).toBe(0);
        const path = belt(), kind = traffic.addKind({ look: { mesh: 1 } });
        const item = traffic.enter(path, kind);
        traffic.removePath(path);
        expect(traffic.leave(item)).toBe(false);
        expect(traffic.enter(path, kind)).toBe(0);
    });
});
