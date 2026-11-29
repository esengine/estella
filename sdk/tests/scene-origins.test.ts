// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A live entity can name the document row it was loaded from.
 *
 * The editor's tree and the running world's are the same tree only if this
 * mapping exists. It hangs off the App on purpose: an editor runs its own world
 * beside the game's, and a module-scoped table is one bundle chunk away from
 * being two tables that never meet.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Entity } from '../src';
import { App as RuntimeApp } from '../src/app/app';
import { SceneManagerState } from '../src/scene/sceneManager';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';
import {
    SceneOrigins,
    enableSceneOrigins,
    sceneOriginsEnabled,
    recordSceneOrigins,
    recordSceneDocumentOrigins,
    sceneDocumentOriginOf,
    sceneOriginOf,
    visitSceneOrigins,
} from '../src/scene/sceneOrigins';

type App = Parameters<typeof enableSceneOrigins>[0];

/** The four members the origins table asks of an App. */
function fakeApp(alive: Set<number>, population = { lifetime: Symbol(), removals: 0 }): App {
    const resources = new Map<symbol, unknown>();
    return {
        world: {
            valid: (e: Entity) => alive.has(e as unknown as number),
            get entityLifetime() { return population.lifetime; },
            get entityRemovalRevision() { return population.removals; },
            visitEntityRemovals: () => false,
        },
        hasResource: (def: { _id: symbol }) => resources.has(def._id),
        getResource: (def: { _id: symbol }) => resources.get(def._id),
        insertResource: (def: { _id: symbol }, v: unknown) => resources.set(def._id, v),
    } as unknown as App;
}

const ent = (n: number): Entity => n as unknown as Entity;

describe('scene origins', () => {
    it('records nothing until an App asks for it', () => {
        const app = fakeApp(new Set([10]));
        recordSceneOrigins(app, new Map([[1, ent(10)]]));
        expect(sceneOriginOf(app, ent(10))).toBeUndefined();
        expect(sceneOriginsEnabled(app)).toBe(false);
    });

    it('maps a live entity back to its document id once enabled', () => {
        const app = fakeApp(new Set([10, 11]));
        enableSceneOrigins(app);
        recordSceneOrigins(app, new Map([[1, ent(10)], [7, ent(11)]]));
        expect(sceneOriginOf(app, ent(10))).toBe(1);
        expect(sceneOriginOf(app, ent(11))).toBe(7);
    });

    it('has no answer for an entity the game spawned', () => {
        const app = fakeApp(new Set([10, 99]));
        enableSceneOrigins(app);
        recordSceneOrigins(app, new Map([[1, ent(10)]]));
        expect(sceneOriginOf(app, ent(99))).toBeUndefined();
    });

    it.each([false, true])('reads only the current population in a batch (host map: %s)', supplied => {
        const population = { lifetime: Symbol(), removals: 0 };
        const app = fakeApp(new Set([10, 11, 12]), population);
        if (supplied) app.insertResource(SceneOrigins, new Map());
        enableSceneOrigins(app);
        recordSceneDocumentOrigins(app, new Map([[0, ent(10)], [7, ent(11)]]), 'main');
        const found = vi.fn();
        visitSceneOrigins(app, [ent(11), ent(12), ent(10)], found);
        expect(found.mock.calls).toEqual([[ent(11), 7], [ent(10), 0]]);

        found.mockClear();
        population.lifetime = Symbol();
        visitSceneOrigins(app, [ent(10), ent(11)], found);
        expect(found).not.toHaveBeenCalled();
    });

    it('drops dead rows on the next load rather than growing per restart', () => {
        const alive = new Set([10]);
        const population = { lifetime: Symbol(), removals: 0 };
        const app = fakeApp(alive, population);
        enableSceneOrigins(app);
        recordSceneDocumentOrigins(app, new Map([[1, ent(10)]]), 'old');

        alive.delete(10); // the scene unloaded; its entities are gone
        population.removals++;
        alive.add(20);
        expect(sceneDocumentOriginOf(app, ent(10))).toBe('old');
        recordSceneDocumentOrigins(app, new Map([[1, ent(20)]]), 'current');

        expect(sceneOriginOf(app, ent(20))).toBe(1);
        expect(sceneOriginOf(app, ent(10))).toBeUndefined();
        expect(sceneDocumentOriginOf(app, ent(10))).toBeUndefined();
        expect(sceneDocumentOriginOf(app, ent(20))).toBe('current');
    });

    it('keeps two Apps apart', () => {
        const a = fakeApp(new Set([10]));
        const b = fakeApp(new Set([10]));
        enableSceneOrigins(a);
        enableSceneOrigins(b);
        recordSceneOrigins(a, new Map([[3, ent(10)]]));
        expect(sceneOriginOf(a, ent(10))).toBe(3);
        expect(sceneOriginOf(b, ent(10))).toBeUndefined();
    });

    it('enabling twice keeps what is already recorded', () => {
        const app = fakeApp(new Set([10]));
        enableSceneOrigins(app);
        recordSceneOrigins(app, new Map([[5, ent(10)]]));
        enableSceneOrigins(app);
        expect(sceneOriginOf(app, ent(10))).toBe(5);
        recordSceneDocumentOrigins(app, new Map([[5, ent(10)]]), 'old');
        expect(sceneDocumentOriginOf(app, ent(10))).toBe('old');
        expect(app.getResource(SceneOrigins).size).toBe(1);
    });

    it('clears a host-supplied map before recording the next population', () => {
        const population = { lifetime: Symbol(), removals: 0 };
        const app = fakeApp(new Set([10, 11]), population);
        const table = new Map([[ent(10), 5]]);
        app.insertResource(SceneOrigins, table);
        enableSceneOrigins(app);
        expect(sceneOriginOf(app, ent(10))).toBe(5);

        population.lifetime = Symbol();
        recordSceneOrigins(app, new Map([[7, ent(11)]]));
        expect([...table]).toEqual([[ent(11), 7]]);
        expect(sceneDocumentOriginOf(app, ent(10))).toBeUndefined();
    });

    it('prunes dead caller-supplied IDs on the following batch even without an SDK removal', () => {
        const app = fakeApp(new Set([10]));
        enableSceneOrigins(app);
        const table = app.getResource(SceneOrigins);
        recordSceneOrigins(app, new Map([[1, ent(10)]]));
        table.set(ent(11), 2);
        recordSceneOrigins(app, new Map([[3, ent(12)]]));
        expect([...table]).toEqual([[ent(10), 1], [ent(12), 3]]);
        recordSceneOrigins(app, new Map());
        expect([...table]).toEqual([[ent(10), 1]]);
    });
});

it.skipIf(!HAS_WASM)('retires authored origins before a replacement registry can reuse the same handles', async () => {
    const engine = await loadWasmModule();
    const app = RuntimeApp.new();
    const first = new engine.Registry(), next = new engine.Registry();
    app.connectCpp(first, engine);
    const scenes = new SceneManagerState(app);
    enableSceneOrigins(app);
    scenes.register({ name: 'area', data: { version: 4, name: 'area', entities: [
        { id: 15, name: 'Authored actor', parent: null, children: [], components: [] },
    ] } });
    try {
        const area = await scenes.loadAdditive('area');
        const [authored] = area.entities;
        expect(sceneOriginOf(app, authored)).toBe(15);
        const map = app.getResource(SceneOrigins);
        expect([...map]).toEqual([[authored, 15]]);

        app.connectCpp(next, engine);
        const spawned = app.world.spawn('Runtime actor');
        expect(spawned).toBe(authored);
        expect(map.get(spawned)).toBeUndefined();
        expect(sceneOriginOf(app, spawned)).toBeUndefined();
        expect(sceneOriginsEnabled(app)).toBe(true);

        const reloaded = await scenes.loadAdditive('area');
        const [nextAuthored] = reloaded.entities;
        expect(nextAuthored).not.toBe(spawned);
        expect([...map]).toEqual([[nextAuthored, 15]]);
        expect(sceneOriginOf(app, nextAuthored)).toBe(15);
    } finally {
        await scenes.unload('area');
        app.quit({ keepRenderer: true });
        first.delete();
        next.delete();
    }
});

it('checks new batches without rescanning live origins and prunes removals after despawn observers run', () => {
    const app = RuntimeApp.new();
    const { world } = app;
    enableSceneOrigins(app);
    const early = world.spawn(), later = world.spawn();
    recordSceneOrigins(app, new Map([[15, early]]));

    const valid = vi.spyOn(world, 'valid');
    try {
        recordSceneOrigins(app, new Map([[25, later]]));
        expect(valid).not.toHaveBeenCalledWith(early);
        expect(sceneOriginOf(app, early)).toBe(15);
        expect(sceneOriginOf(app, later)).toBe(25);
    } finally { valid.mockRestore(); }

    const removed = vi.fn((entity: Entity) => sceneOriginOf(app, entity));
    const unsubscribe = world.onDespawn(removed);
    try { world.despawn(early); } finally { unsubscribe(); }
    expect(removed.mock.results[0]?.value).toBe(15);
    const next = world.spawn();
    const afterRemoval = vi.spyOn(world, 'valid');
    try {
        recordSceneOrigins(app, new Map([[35, next]]));
        expect(afterRemoval).not.toHaveBeenCalledWith(later);
    } finally { afterRemoval.mockRestore(); }
    expect([...app.getResource(SceneOrigins)]).toEqual([[later, 25], [next, 35]]);
});

it('still prunes every stale origin if removals outrun the retained history', () => {
    const app = RuntimeApp.new();
    enableSceneOrigins(app);
    const { world } = app;
    const gone = world.spawn(), remaining = world.spawn();
    recordSceneOrigins(app, new Map([[1, gone], [2, remaining]]));
    world.despawn(gone);
    for (let i = 0; i < 8_192; ++i) world.despawn(world.spawn());
    recordSceneOrigins(app, new Map());
    expect([...app.getResource(SceneOrigins)]).toEqual([[remaining, 2]]);
});
