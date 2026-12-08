// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { terrainPage, type TerrainPageRequest } from '../src/worldgen/planWorker';
import { FieldSource, ModifiedSource } from '../src/terrain/source';
import { makePage, type PageImage } from '../src/terrain/pages';
import { applyBuildRuntimeConfig, parseRuntimeBuildConfig, RuntimeConfig } from '../src/defaults';

// A terrain whose cells are centimetres makes a page every step of the way: a millisecond each, which the frame no longer pays.
describe('a terrain\'s pages made in a worker', () => {
    const n = 33;
    const data = new Float32Array(n * n).map((_, k) => Math.sin(k * 0.37) * 0.3 + Math.cos((k % n) * 0.21) * 0.2 + 0.5);
    const splat = { width: 4, height: 4, pixels: new Uint8Array(64).map((_, k) => (k * 53) % 256) };
    const field = (smooth: boolean): FieldSource => new FieldSource({ width: n, height: n, data },
        { sizeX: 64, sizeZ: 64, height: 6, rockSlope: 0.5, dirtHeight: 0.3, snowHeight: 0.9, smooth }, splat, null);
    const same = (away: PageImage, mine: PageImage): void => {
        expect(away.min).toBe(mine.min);
        expect(away.max).toBe(mine.max);
        expect(away.heightRange).toEqual(mine.heightRange);
        expect(Buffer.from(away.heights).equals(Buffer.from(mine.heights))).toBe(true);
        expect(Buffer.from(away.paint).equals(Buffer.from(mine.paint))).toBe(true);
        expect(Buffer.from(away.paint2).equals(Buffer.from(mine.paint2))).toBe(true);
    };

    it('are the pages the terrain makes itself, flat between samples or curved, sent the ground once', async () => {
        for (const smooth of [false, true]) {
            const source = field(smooth);
            // What the terrain reads with nothing laid over it.
            const terrain = new ModifiedSource(source, () => [], { x: 0, y: 0, z: 0 }, 0.5);
            const key = `ground:${smooth}`;
            let sends = 0;
            for (const [x0, z0, size] of [[0, 0, 2], [-32, -32, 64], [30, 30, 4], [-3.5, 7.25, 0.25]] as const) {
                const ground = sends++ === 0 ? structuredClone({ kind: 'field' as const, data: source.toData() }) : undefined;
                const request: TerrainPageRequest = { id: 1, type: 'terrainPage', key, x0, z0, size, ...(ground ? { ground } : {}) };
                const away = await terrainPage(request);
                same(away.result, makePage(terrain, x0, z0, size) as PageImage);
                expect(away.transfer).toHaveLength(3);
            }
        }
    });

    it('says so when it is asked a ground it was never sent, and keeps only the last few it was', async () => {
        await expect(terrainPage({ id: 1, type: 'terrainPage', key: 'never', x0: 0, z0: 0, size: 2 })).rejects.toThrow(/was not sent/);
        const ground = () => structuredClone({ kind: 'field' as const, data: field(false).toData() });
        for (const key of ['a', 'b', 'c']) await terrainPage({ id: 1, type: 'terrainPage', key, ground: ground(), x0: 0, z0: 0, size: 2 });
        // An edited ground names a new key each time; the oldest is let go.
        await expect(terrainPage({ id: 1, type: 'terrainPage', key: 'a', x0: 0, z0: 0, size: 2 })).rejects.toThrow(/was not sent/);
        await expect(terrainPage({ id: 1, type: 'terrainPage', key: 'c', x0: 0, z0: 0, size: 2 })).resolves.toBeDefined();
    });

    it('stay on the main thread for a project that says so, written only when off', () => {
        expect(RuntimeConfig.terrainPagesOnWorkers).toBe(true);
        expect(parseRuntimeBuildConfig({ terrainPagesOnWorkers: false })).toEqual({ terrainPagesOnWorkers: false });
        expect(parseRuntimeBuildConfig({ terrainPagesOnWorkers: true })).toEqual({});
        expect(parseRuntimeBuildConfig({ terrainPagesOnWorkers: 'no' })).toEqual({});
        const app = { setMaxDeltaTime: () => {}, setMaxFixedSteps: () => {} };
        applyBuildRuntimeConfig(app, { terrainPagesOnWorkers: false });
        expect(RuntimeConfig.terrainPagesOnWorkers).toBe(false);
        // A realm booted again with a project that does not say is on again.
        applyBuildRuntimeConfig(app, {});
        expect(RuntimeConfig.terrainPagesOnWorkers).toBe(true);
    });
});
