// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A system the engine installs on first use belongs to the App, whoever asks first: asked for inside the build of a
 *        plugin with `activeWhen`, it must not take that plugin's gate (issue #246).
 */
import { describe, expect, it } from 'vitest';
import { App, type Plugin } from '../src/app/app';
import { defineSystem, Schedule } from '../src/ecs/system';
import { defineTag } from '../src/ecs/component';
import { chunksOf } from '../src/residency/chunks';
import { bakesOf } from '../src/runtime/bakes';
import { plantGrowthOf } from '../src/foliage/plantGrowth';
import { Assets } from '../src/asset/AssetPlugin';
import { pendingScenePreparation } from '../src/render/shaderWarmup';
import { plantInteractionOf } from '../src/foliage/plantInteraction';

const Absent = defineTag('ChunkRegistrationAbsent');

/** How many frames of five called `owner[method]`. */
async function stepped<T extends object>(app: App, owner: T, method: keyof T): Promise<number> {
    const real = (owner[method] as unknown as (...args: unknown[]) => unknown).bind(owner);
    let steps = 0;
    owner[method] = ((...args: unknown[]) => { steps++; return real(...args); }) as T[keyof T];
    await app.stepFrames(5);
    return steps;
}

/** An App whose first asker is a plugin gated on a component no entity has. */
function askedByAGatedPlugin(ask: (app: App) => void): App {
    const app = App.new();
    const gated: Plugin = { name: 'gated', activeWhen: [Absent], build: ask };
    app.addPlugin(gated);
    return app;
}

describe('a system installed on first use', () => {
    it('holds scene preparation for plant parts queued after chunks publish, only on rendering hosts', async () => {
        const app = App.new();
        const growth = plantGrowthOf(app);
        let made = 0;
        growth.queue.push({ cell: { entity: null, handles: [], dead: false }, run: () => { made++; } });
        expect(pendingScenePreparation(app)).toBe(0);
        app.insertResource(Assets, {} as never);
        expect(pendingScenePreparation(app)).toBe(1);
        await app.stepFrames(1);
        expect(made).toBe(1);
        expect(pendingScenePreparation(app)).toBe(0);
    });

    it('steps the chunks when a running system asks first', async () => {
        const app = App.new();
        app.addSystemToSchedule(Schedule.Update, defineSystem([], () => { chunksOf(app); }, { name: 'Asker' }));
        await app.stepFrames(1);
        expect(await stepped(app, chunksOf(app), 'step')).toBe(5);
    });

    it('steps the chunks and the jobs when a gated plugin asks first', async () => {
        const app = askedByAGatedPlugin((a) => { chunksOf(a); });
        expect(await stepped(app, chunksOf(app), 'step')).toBe(5);
        expect(await stepped(app, bakesOf(app), 'step')).toBe(5);
    });

    it('grows the plants when a gated plugin asks first', async () => {
        const app = askedByAGatedPlugin((a) => { plantInteractionOf(a); });
        for (const name of ['PlantGrowthSystem', 'PlantInteractionSystem']) {
            const entry = [...(app as unknown as { systems_: Map<Schedule, { system: { _name: string }; gate?: unknown }[]> }).systems_.values()]
                .flat().find((e) => e.system._name === name);
            expect(entry, name).toBeDefined();
            expect(entry!.gate, name).toBeUndefined();
        }
        expect(plantGrowthOf(app)).toBeDefined();
    });
});
