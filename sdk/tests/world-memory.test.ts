// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What a streamed world remembers of a cell: the document it is brought back in with.
 */
import { describe, it, expect } from 'vitest';
import { RememberState, WorldMemory, WorldMemoryRes, type WorldMemoryData } from '../src/residency/worldMemory';
import { App } from '../src/app/app';
import { defineComponent, unregisterComponent } from '../src/ecs/component';
import { enableSceneOrigins, recordSceneOrigins, sceneOriginOf, SceneOrigins } from '../src/scene/sceneOrigins';
import { loadSceneData } from '../src/scene/scene';
import { SceneManager, SceneManagerState } from '../src/scene/sceneManager';
import type { SceneData } from '../src/scene/scene';
import type { WorldManifest } from '../src/residency/cells';
import { WorldStreaming, type WorldStreamer } from '../src/residency/WorldStreamer';
import { EmbeddedBackend } from '../src/asset/Backend';
import { loadRuntimeScene } from '../src/runtime/runtimeLoader';

const cell = { name: 'w.cell_1_0', path: '', x: 1, z: 0, minX: 0, minZ: 0, maxX: 1, maxZ: 1, entityCount: 3, rootCount: 2 };
const manifest: WorldManifest = { version: 1, scene: 'w', cellSize: 100, persistentRefs: [], cells: [cell] };
const entity = (id: number, children: number[], components: Array<{ type: string; data: Record<string, unknown> }>, parent: number | null = null) =>
    ({ id, name: `e${id}`, parent, children, visible: true, components });
const document = (): SceneData => ({
    version: 4, name: 'w.cell_1_0', entities: [
        entity(1, [], [{ type: 'Transform', data: { position: { x: 1, y: 0, z: 0 } } }, { type: 'Health', data: { current: 100, max: 100 } }]),
        entity(2, [3], [{ type: 'Transform', data: {} }]),
        entity(3, [], [{ type: 'Transform', data: {} }], 2),
    ],
} as unknown as SceneData);

function remembered(entries: WorldMemoryData['entries'], world = 'w'): WorldMemory {
    const memory = new WorldMemory({} as never, () => manifest);
    memory.read({ version: 1, world, entries });
    return memory;
}

describe('a cell brought back from memory', () => {
    it('takes out a deep branch without a JavaScript call-stack limit', () => {
        const depth = 20_000;
        const rows = { ...document(), entities: [
            entity(1, [], []),
            ...Array.from({ length: depth }, (_, i) => entity(i + 2, i + 1 < depth ? [i + 3] : [], [], i === 0 ? null : i + 1)),
        ] };
        const memory = remembered({ [`${cell.name}:2`]: { gone: true } });
        expect(memory.adapt(cell.name, rows).entities.map(row => row.id)).toEqual([1]);
        expect(rows.entities).toHaveLength(depth + 1);
    });

    it('follows authored parent links instead of deleting siblings named in stale child lists', () => {
        const rows = { ...document(), entities: [
            entity(1, [2, 3], []),
            entity(2, [3], [], 1),
            entity(3, [], [], 1),
            entity(4, [], [], 2),
            entity(5, [], [], 4),
        ] };
        const memory = remembered({ [`${cell.name}:2`]: { gone: true } });
        const adapted = memory.adapt(cell.name, rows);
        expect(adapted.entities.map(row => row.id)).toEqual([1, 3]);
        expect(adapted.entities[0].children).toEqual([3]);
        expect(rows.entities[0].children).toEqual([2, 3]);
        expect([...loadSceneData(App.new().world, adapted).keys()]).toEqual([1, 3]);
    });

    it('does not hide a duplicate ID by removing it from the document', () => {
        const rows = { ...document(), entities: [entity(2, [], []), entity(2, [], [])] };
        const memory = remembered({ [`${cell.name}:2`]: { gone: true } });
        expect(() => memory.adapt(cell.name, rows)).toThrow(/duplicate-id/);
    });

    it('keeps a local entity whose parent is outside the cell', () => {
        const rows = { ...document(), entities: [entity(3, [], [], 42)] };
        const memory = remembered({ [`${cell.name}:42`]: { gone: true } });
        expect(memory.adapt(cell.name, rows).entities).toEqual(rows.entities);
    });

    it('can reuse the authored hierarchy after clearing a remembered deletion', () => {
        const rows = document(), memory = remembered({ 'w.cell_1_0:3': { gone: true } });
        const parent = (scene: SceneData) => scene.entities.find(e => e.id === 2)!;
        expect(parent(memory.adapt(cell.name, rows)).children).toEqual([]);
        memory.clear();
        expect(parent(memory.adapt(cell.name, rows)).children).toEqual([3]);
    });

    it('keeps remembered data independent of imported saves, exported saves and loaded cells', () => {
        const key = 'w.cell_1_0:1', items = ['key'];
        const memory = remembered({ [key]: { components: [{ type: 'Bag', data: { items } }] } });
        const exportedItems = () => memory.toJSON().entries[key].components![0].data.items as string[];
        items.push('input');
        expect(exportedItems()).toEqual(['key']);
        exportedItems().push('output');
        const loadItems = () => memory.adapt(cell.name, document()).entities[0].components.find(c => c.type === 'Bag')!.data.items as string[];
        expect(loadItems()).toEqual(['key']);
        loadItems().push('cell');
        expect(exportedItems()).toEqual(['key']);
    });

    it('restores only the matching cell when two cells share authored IDs', () => {
        const other = { ...cell, name: 'w:annex.cell_2_0', x: 2 };
        const active = { ...manifest, cells: [cell, other] };
        const memory = new WorldMemory({} as never, () => active);
        const key = `${other.name}:1`;
        const entries = { [key]: { components: [{ type: 'Health', data: { current: 9 } }] }, [`${cell.name}:01`]: { gone: true as const } };
        memory.read({ version: 1, world: 'w', entries });
        const first = document(), second = { ...document(), name: other.name };
        expect(memory.adapt(cell.name, first)).toEqual(first);
        expect(memory.adapt(other.name, second).entities[0]!.components).toContainEqual(entries[key]!.components![0]);
        expect(memory.toJSON()).toEqual({ version: 1, world: 'w', entries });
    });

    it('restores remembered target lists by authored id after the cell receives new entity handles', () => {
        const app = App.new(), w = app.world, memory = new WorldMemory(app, () => manifest);
        const type = 'RememberedTargetList', defaults = { targets: [] as number[], values: [] as number[] };
        const definition = defineComponent(type, defaults, { entityFields: ['targets'] });
        enableSceneOrigins(app);
        const rows = { ...document(), entities: [entity(1, [], []), entity(3, [], [])] };
        const actor = w.spawn(), target = w.spawn(), dynamic = w.spawn();
        memory.adapt(cell.name, rows);
        recordSceneOrigins(app, new Map([[1, actor], [3, target]]));
        const values = [target, dynamic, 0, target];
        w.insert(actor, RememberState, { keepTransform: false });
        w.insert(actor, definition, { targets: values, values });
        try {
            unregisterComponent(type);
            memory.despawned(actor);
            const saved = JSON.parse(JSON.stringify(memory.toJSON())) as WorldMemoryData;
            expect(saved.entries[cell.name + ':1'].components).toContainEqual({
                type, data: { targets: [3, 0, 0, 3], values },
            });
            const again = new WorldMemory(app, () => manifest);
            again.read(saved);
            w.despawn(actor);
            w.despawn(target);
            const restored = defineComponent(type, defaults, { entityFields: ['targets'] });
            const ids = loadSceneData(w, again.adapt(cell.name, rows));
            expect(ids.get(3)).not.toBe(target);
            expect(w.get(ids.get(1)!, restored)).toEqual({ targets: [ids.get(3), 0, 0, ids.get(3)], values });
        } finally { unregisterComponent(type); }
    });

    it('remembers removed and added game components across reloads and a JSON save', async () => {
        const app = App.new(), w = app.world, memory = new WorldMemory(app, () => manifest);
        const status = defineComponent('CellPoison', { damage: 5 });
        const reward = defineComponent('CellReward', { count: 0 });
        const upgrade = defineComponent('CellUpgrade', { enabled: true });
        const rows = { ...document(), entities: [entity(1, [], [{ type: 'CellPoison', data: { damage: 7 } }])] };
        enableSceneOrigins(app);
        app.insertResource(WorldStreaming, { manifest } as WorldStreamer);
        const source = { backend: new EmbeddedBackend({}), decodePixels: async () => { throw new Error('unexpected image'); } };
        const load = async (state: WorldMemory, sceneData = rows) => {
            app.insertResource(WorldMemoryRes, state);
            const phases: string[] = [];
            await loadRuntimeScene({ app, source, module: null, sceneName: cell.name, sceneData, onPhase: phase => phases.push(phase) });
            expect(phases).toContain('spawn.memory');
            expect(phases.indexOf('spawn.memory')).toBeLessThan(phases.indexOf('origins'));
            return w.findEntityByName('e1')!;
        };
        try {
            const first = await load(memory);
            w.insert(first, RememberState, { keepTransform: false });
            w.remove(first, status);
            w.insert(first, reward, { count: 3 });
            memory.despawned(first);
            w.despawn(first);

            const reopened = new WorldMemory(app, () => manifest);
            reopened.read(JSON.parse(JSON.stringify(memory.toJSON())) as WorldMemoryData);
            const updated = { ...rows, entities: [entity(1, [], [...rows.entities[0].components, { type: 'CellUpgrade', data: {} }])] };
            const second = await load(reopened, updated);
            expect(w.has(second, status)).toBe(false);
            expect(w.get(second, reward)).toEqual({ count: 3 });
            expect(w.has(second, upgrade)).toBe(true);

            reopened.despawned(second);
            w.despawn(second);
            const third = await load(reopened, updated);
            expect(w.has(third, status)).toBe(false);
            w.insert(third, status, { damage: 2 });
            w.remove(third, upgrade);
            reopened.despawned(third);
            w.despawn(third);
            const fourth = await load(reopened, updated);
            expect(w.get(fourth, status)).toEqual({ damage: 2 });
            expect(w.get(fourth, reward)).toEqual({ count: 3 });
            expect(w.has(fourth, upgrade)).toBe(false);
        } finally {
            for (const component of [status, reward, upgrade]) unregisterComponent(component._name);
            app.quit();
        }
    });

    it.each([
        { staggered: false, supplied: false }, { staggered: true, supplied: false }, { staggered: true, supplied: true },
    ])('keeps in-scope references when unloading with staggered=$staggered and a supplied origin map=$supplied', async ({ staggered, supplied }) => {
        const app = App.new(), w = app.world, scenes = new SceneManagerState(app);
        const late = { ...cell, name: 'late', x: 2 };
        const active = { ...manifest, persistentRefs: [42], cells: [cell, late] };
        const memory = new WorldMemory(app, () => active);
        const type = 'ScopedRememberedTargets';
        const refs = defineComponent(type, { targets: [] as number[] }, { entityFields: ['targets'] });
        if (supplied) app.insertResource(SceneOrigins, new Map());
        enableSceneOrigins(app);
        app.insertResource(SceneManager, scenes);
        const rows = { ...document(), entities: [entity(3, [], []), entity(1, [], [])] };
        scenes.register({ name: cell.name, data: rows, async retire(doomed, retirement) {
            retirement!.despawn(doomed[0]);
            const [, unrelated] = [...scenes.getScene('overlay')!.entities];
            w.despawn(unrelated);
            // A neighboring load prunes old origins between the two retirement steps.
            await scenes.loadAdditive('late');
            expect(sceneOriginOf(app, doomed[0])).toBe(3);
            expect(sceneOriginOf(app, unrelated)).toBeUndefined();
        } });
        scenes.register({ name: manifest.scene, data: { ...document(), entities: [entity(42, [], []), entity(43, [], [])] } });
        scenes.register({ name: 'overlay', data: { ...document(), entities: [entity(3, [], []), entity(8, [], [])] } });
        const neighbor = { ...document(), entities: [entity(3, [], []), entity(1, [], [])] };
        scenes.register({ name: late.name, data: neighbor });
        const stop = w.onDespawn(value => memory.despawned(value));
        try {
            const [local, actor] = [...(await scenes.loadAdditive(cell.name)).entities];
            const [persistent, unlisted] = [...(await scenes.loadAdditive(manifest.scene)).entities];
            const [other] = [...(await scenes.loadAdditive('overlay')).entities];
            memory.adapt(cell.name, rows);
            memory.adapt(late.name, neighbor);
            w.insert(actor, RememberState, { keepTransform: false });
            w.insert(actor, refs, { targets: [local, other, persistent, unlisted, local] });

            // The target was removed before the actor's snapshot was taken.
            await scenes.unload(cell.name, { staggered });
            expect(memory.toJSON().entries[`${cell.name}:1`].components).toContainEqual({
                type, data: { targets: [3, 0, 42, 0, 3] },
            });
            if (staggered) expect(sceneOriginOf(app, local)).toBeUndefined();
            const restored = loadSceneData(w, memory.adapt(cell.name, rows), new Map([[42, persistent]]));
            expect(restored.get(3)).not.toBe(local);
            expect(w.get(restored.get(1)!, refs).targets).toEqual([restored.get(3), 0, persistent, 0, restored.get(3)]);
        } finally { stop(); unregisterComponent(type); app.quit(); }
    });

    it('comes in as it was left, and without what was destroyed and everything under it', () => {
        const memory = remembered({
            'w.cell_1_0:1': { components: [{ type: 'Health', data: { current: 25, max: 100 } }, { type: 'Transform', data: { position: { x: 7, y: 0, z: 0 } } }] },
            'w.cell_1_0:2': { gone: true },
        });
        const out = memory.adapt('w.cell_1_0', document());
        expect(out.entities.map((e) => e.id)).toEqual([1]);
        const health = out.entities[0]!.components.find((c) => c.type === 'Health')!.data as { current: number };
        expect(health.current).toBe(25);
        expect((out.entities[0]!.components.find((c) => c.type === 'Transform')!.data as { position: { x: number } }).position.x).toBe(7);
        expect(memory.isGone('w.cell_1_0', 2)).toBe(true);
    });

    it('leaves another scene, and another world\'s save, alone', () => {
        const memory = remembered({ 'w.cell_1_0:2': { gone: true } });
        expect(memory.adapt('menu', document()).entities).toHaveLength(3);
        expect(remembered({ 'w.cell_1_0:2': { gone: true } }, 'other').adapt('w.cell_1_0', document()).entities).toHaveLength(3);
    });

    it('goes through a save as JSON and comes back the same', () => {
        const memory = remembered({ 'w.cell_1_0:2': { gone: true } });
        const again = new WorldMemory({} as never, () => manifest);
        again.read(JSON.parse(JSON.stringify(memory.toJSON())) as WorldMemoryData);
        expect(again.adapt('w.cell_1_0', document()).entities.map((e) => e.id)).toEqual([1]);
        expect(() => again.read({ version: 2 } as never)).toThrow();
    });

    it('keeps a separate save for each visited world even when their cell names and authored ids match', () => {
        let active: WorldManifest | null = manifest;
        const memory = new WorldMemory({} as never, () => active);
        const entries = { [cell.name + ':2']: { gone: true as const } };
        memory.read({ version: 1, world: 'w', entries });
        expect(memory.adapt(cell.name, document()).entities).toHaveLength(1);
        active = { ...manifest, scene: 'other' };
        expect(memory.adapt(cell.name, document()).entities).toHaveLength(3);
        expect(memory.toJSON()).toEqual({ version: 1, world: 'other', entries: {} });
        active = null;
        expect(memory.size).toBe(0);
        active = manifest;
        expect(memory.toJSON()).toEqual({ version: 1, world: 'w', entries });
        expect(memory.adapt(cell.name, document()).entities).toHaveLength(1);
    });
});
