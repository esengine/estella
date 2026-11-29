// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A prefab instance is placed by the root the cook read off disk.
 *
 * An instance that overrides nothing carries no position of its own, so where it
 * stands is a fact only its asset holds. Reading it is the one half of the cut a
 * package does not share with an editor Play session — the realm fetches the same
 * prefab over http — so the reading itself is pinned here, against real files.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cookWorlds, streamedScenes } from '../src/world/cookWorld';
import { StreamPlane, type WorldManifest } from 'esengine';
import { scanAssetDatabase } from '../src/assets/assetDb';

vi.mock('node:fs/promises', async importOriginal => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    return { ...fs, readFile: vi.fn(fs.readFile) };
});

const SIZE = 1000;
const UUID = 'aaaabbbb-cccc-dddd-eeee-ffff00001111';

let project = '';
afterEach(async () => {
    if (project) await rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    project = '';
});

/** A project holding one prefab whose root sits at `at`, and a scene instancing it. */
async function projectWith(at: [number, number, number], override: number[] | null, ref = `@uuid:${UUID}`,
    rootId: string | number = 'r'): Promise<string> {
    project = await mkdtemp(path.join(tmpdir(), 'cook-world-'));
    await mkdir(path.join(project, 'assets', 'scenes'), { recursive: true });
    await mkdir(path.join(project, 'assets', 'prefabs'), { recursive: true });
    await writeFile(path.join(project, 'assets', 'prefabs', 'Hut.esprefab'), JSON.stringify({
        rootEntityId: rootId,
        entities: [{
            prefabEntityId: rootId, name: 'Hut',
            components: [{ type: 'Transform', data: { position: { x: at[0], y: at[1], z: at[2] } } }],
        }],
    }));
    await writeFile(path.join(project, 'assets', 'prefabs', 'Hut.esprefab.meta'),
        JSON.stringify({ uuid: UUID, type: 'prefab' }));
    await writeFile(path.join(project, 'assets', 'scenes', 'main.esscene'), JSON.stringify({
        version: 4, name: 'main',
        entities: [
            { id: 0, name: 'World', parent: null, children: [], visible: true,
              components: [{ type: 'StreamedWorld', data: { cellSize: SIZE } }] },
            {
                id: 1, name: 'Hut', parent: null, prefab: ref,
                overrides: override === null ? [] : [{
                    type: 'property', prefabEntityId: String(rootId),
                    componentType: 'Transform', propertyName: 'position',
                    value: { x: override[0], y: override[1], z: override[2] },
                }],
            },
        ],
    }));
    await writeFile(path.join(project, 'project.esproject'), JSON.stringify({
        formatVersion: '1', name: 'Cooked', defaultScene: 'assets/scenes/main.esscene',
    }));
    return project;
}

/** Cook the project in place — the payload IS the project here, which is all the cut reads. */
async function cellsOf(root: string): Promise<string[]> {
    const result = await cookWorlds(root, root, [{ name: 'main', path: 'assets/scenes/main.esscene' }]);
    expect(result.worlds).toHaveLength(1);
    const manifest = JSON.parse(
        await readFile(path.join(root, result.worlds[0].manifest), 'utf8'),
    ) as WorldManifest;
    return manifest.cells.map((c) => c.name);
}

describe('cooking a world that instances a prefab', () => {
    it('surfaces invalid joint slots in the package warnings and preserves the staged list', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const scenePath = 'assets/scenes/main.esscene';
        const file = path.join(root, scenePath);
        const document = JSON.parse(await readFile(file, 'utf8'));
        const joints = [null, '1', 0, 99];
        document.entities.push({
            id: 2, name: 'Skin', parent: null, children: [], components: [{ type: 'MeshSkin', data: { joints } }],
        });
        await writeFile(file, JSON.stringify(document));

        const result = await cookWorlds(root, root, [{ name: 'main', path: scenePath }]);
        expect(result.warnings).toEqual([
            expect.stringMatching(/^main: .*MeshSkin\.joints\[1\]/),
            expect.stringMatching(/^main: .*MeshSkin\.joints\[3\]/),
        ]);
        const staged = JSON.parse(await readFile(file, 'utf8'));
        expect(staged.entities.find((row: { id: number }) => row.id === 2)?.components[0].data.joints).toEqual(joints);
    });

    it.each(['scene', 'prefab'] as const)('partitions a streamed world with a UTF-8 BOM in its %s', async document => {
        const root = await projectWith([1500, 0, 500], null);
        const scenePath = 'assets/scenes/main.esscene';
        const file = path.join(root, document === 'scene' ? scenePath : 'assets/prefabs/Hut.esprefab');
        await writeFile(file, `\uFEFF${await readFile(file, 'utf8')}`);

        expect(await streamedScenes(root, [{ name: 'main', path: scenePath }])).toEqual(['main']);
        expect(await cellsOf(root)).toEqual(['main.cell_1_0']);
    });

    const references = [UUID, UUID.toUpperCase(), `@uuid:${UUID}`, `@uuid:${UUID.toUpperCase()}`, 'assets/prefabs/Hut.esprefab'];
    it.each(references)('places the instance of %s in the cell containing its asset root', async ref => {
        expect(await cellsOf(await projectWith([1500, 0, 500], null, ref))).toEqual(['main.cell_1_0']);
    });

    it.each(['r', 7])('places a prefab with root ID %j in the cell the override moves it to', async rootId => {
        expect(await cellsOf(await projectWith([1500, 0, 500], [500, 0, 500], undefined, rootId)))
            .toEqual(['main.cell_0_0']);
    });

    it('ships a compact nested prefab in the cell selected by its root slot override', async () => {
        const root = await projectWith([500, 500, 500], [2500, 3500, 4500], undefined, 'slot');
        const prefabPath = 'assets/prefabs/Hut.esprefab';
        const nestedPath = 'assets/prefabs/Inner.esprefab';
        const inner = JSON.parse(await readFile(path.join(root, prefabPath), 'utf8'));
        inner.entities[0].children = ['sign'];
        inner.entities.push({ prefabEntityId: 'sign', name: 'Sign', parent: 'slot', children: [], components: [
            { type: 'Transform', data: { position: { x: 0, y: 3000, z: 0 } } },
        ] });
        await writeFile(path.join(root, nestedPath), JSON.stringify(inner));
        await writeFile(path.join(root, `${nestedPath}.meta`), JSON.stringify({
            uuid: 'aaaabbbb-cccc-dddd-eeee-ffff00002222', type: 'prefab',
        }));
        await writeFile(path.join(root, prefabPath), JSON.stringify({ rootEntityId: 'slot', entities: [
            { prefabEntityId: 'slot', name: 'Mount', components: [], nestedPrefab: { prefabPath: nestedPath, overrides: [] } },
        ] }));
        const sceneFile = path.join(root, 'assets/scenes/main.esscene');
        const authored = JSON.parse(await readFile(sceneFile, 'utf8'));
        authored.entities[0].components[0].data.plane = StreamPlane.Screen;
        await writeFile(sceneFile, JSON.stringify(authored));

        expect(await streamedScenes(root, [{ name: 'main', path: 'assets/scenes/main.esscene' }])).toEqual(['main']);
        expect(await cellsOf(root)).toEqual(['main.cell_2_3']);
        const manifest = JSON.parse(await readFile(path.join(root, 'world/main.world.json'), 'utf8')) as WorldManifest;
        expect(manifest.cells[0]).toMatchObject({ minZ: 3000, maxZ: 6500 });
        const packed = JSON.parse(await readFile(path.join(root, 'world/main.cell_2_3.json'), 'utf8'));
        expect(packed.entities).toEqual([authored.entities[1]]);
    });

    it('shares prefab roots across scenes without sharing per-instance overrides or keeping them across cooks', async () => {
        const root = await projectWith([1500, 2500, 3500], null);
        const prefabFile = path.join(root, 'assets/prefabs/Hut.esprefab');
        const ground = 'assets/scenes/main.esscene';
        const screen = 'assets/scenes/screen.esscene';
        const original = await readFile(path.join(root, ground), 'utf8');
        const screenDoc = JSON.parse(original);
        screenDoc.name = 'screen';
        screenDoc.entities[0].components[0].data.plane = StreamPlane.Screen;
        screenDoc.entities[1].overrides = [{ prefabEntityId: 'r', type: 'property', componentType: 'Transform',
            propertyName: 'position', value: { x: 4500, y: 5500, z: 6500 } }];
        const resetScenes = async () => {
            await writeFile(path.join(root, ground), original);
            await writeFile(path.join(root, screen), JSON.stringify(screenDoc));
        };
        await resetScenes();
        await scanAssetDatabase(root);
        const reads = vi.mocked(readFile);
        const prefab = JSON.parse(await readFile(prefabFile, 'utf8'));
        const scenes = [{ name: 'screen', path: screen }, { name: 'main', path: ground }];
        const cellNames = async () => {
            const result = await cookWorlds(root, root, scenes);
            return Promise.all(result.worlds.map(async world => {
                const manifest = JSON.parse(await readFile(path.join(root, world.manifest), 'utf8')) as WorldManifest;
                return manifest.cells.map(cell => cell.name);
            }));
        };
        const prefabReads = () => reads.mock.calls.filter(([file]) => file === prefabFile).length;
        reads.mockClear();
        expect(await streamedScenes(root, scenes)).toEqual(['screen', 'main']);
        expect(prefabReads()).toBe(0);
        reads.mockClear();
        expect(await cellNames()).toEqual([['screen.cell_4_5'], ['main.cell_1_3']]);
        expect(prefabReads()).toBe(1);

        await resetScenes();
        prefab.entities[0].components[0].data.position.x = 2500;
        await writeFile(prefabFile, JSON.stringify(prefab));
        reads.mockClear();
        expect(await cellNames()).toEqual([['screen.cell_4_5'], ['main.cell_2_3']]);
        expect(prefabReads()).toBe(1);
    });

    it('finds a declaration inherited from a prefab without reading a descendant needed only for cell bounds', async () => {
        const root = await projectWith([100, 100, 100], null);
        const prefabFile = path.join(root, 'assets/prefabs/Hut.esprefab');
        const inner = 'assets/prefabs/Inner.esprefab';
        const innerFile = path.join(root, inner);
        const prefab = JSON.parse(await readFile(prefabFile, 'utf8'));
        await writeFile(innerFile, JSON.stringify(prefab));
        await writeFile(`${innerFile}.meta`, JSON.stringify({ uuid: 'aaaabbbb-cccc-dddd-eeee-ffff00002222', type: 'prefab' }));
        prefab.entities[0].components.push({ type: 'StreamedWorld', data: { cellSize: SIZE } });
        prefab.entities[0].children = ['mount'];
        prefab.entities.push({ prefabEntityId: 'mount', name: 'Mount', parent: 'r', children: [], components: [],
            nestedPrefab: { prefabPath: inner, overrides: [] } });
        await writeFile(prefabFile, JSON.stringify(prefab));
        const scenePath = 'assets/scenes/main.esscene';
        const sceneFile = path.join(root, scenePath);
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities.shift();
        await writeFile(sceneFile, JSON.stringify(scene));
        await scanAssetDatabase(root);
        const reads = vi.mocked(readFile);
        reads.mockClear();

        expect(await streamedScenes(root, [{ name: 'main', path: scenePath }])).toEqual(['main']);
        expect(reads.mock.calls.filter(([file]) => file === prefabFile || file === innerFile).map(([file]) => file)).toEqual([prefabFile]);

        scene.entities[0].overrides = [{ type: 'component_removed', prefabEntityId: 'r', componentType: 'StreamedWorld' }];
        await writeFile(sceneFile, JSON.stringify(scene));
        expect(await streamedScenes(root, [{ name: 'main', path: scenePath }])).toEqual([]);
    });

    it('writes legacy scene entities and prefab instances into their authored cells', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const prefabFile = path.join(root, 'assets/prefabs/Hut.esprefab');
        const prefab = JSON.parse(await readFile(prefabFile, 'utf8'));
        prefab.entities[0].components[0].type = 'WorldTransform';
        await writeFile(prefabFile, JSON.stringify(prefab));
        const sceneFile = path.join(root, 'assets/scenes/main.esscene');
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities.push({ id: 2, parent: null, children: [], name: 'Tower', components: [
            { type: 'LocalTransform', data: { position: { x: 2500, y: 0, z: 500 } } },
        ] });
        await writeFile(sceneFile, JSON.stringify(scene));

        expect(await cellsOf(root)).toEqual(['main.cell_1_0', 'main.cell_2_0']);
        const tower = JSON.parse(await readFile(path.join(root, 'world/main.cell_2_0.json'), 'utf8'));
        expect(tower.entities[0].components[0]).toEqual({
            type: 'Transform', data: { position: { x: 2500, y: 0, z: 500 } },
        });
    });

    it('writes a compact instance with a legacy transform override into its 2D cell', async () => {
        const root = await projectWith([500, 500, 500], null);
        const prefabFile = path.join(root, 'assets/prefabs/Hut.esprefab');
        const prefab = JSON.parse(await readFile(prefabFile, 'utf8'));
        prefab.entities[0].components = [];
        await writeFile(prefabFile, JSON.stringify(prefab));
        const sceneFile = path.join(root, 'assets/scenes/main.esscene');
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities[0].components[0].data.plane = StreamPlane.Screen;
        const instance = scene.entities[1];
        instance.overrides = [{ prefabEntityId: 'r', type: 'component_added', componentData: {
            type: 'WorldTransform', data: { position: { x: 2500, y: 3500, z: 4500 } },
        } }];
        await writeFile(sceneFile, JSON.stringify(scene));

        expect(await cellsOf(root)).toEqual(['main.cell_2_3']);
        const cell = JSON.parse(await readFile(path.join(root, 'world/main.cell_2_3.json'), 'utf8'));
        expect(cell.entities).toEqual([instance]);
    });

    it('cooks a stable member attachment using its member transform', async () => {
        const root = await projectWith([900, 0, 500], null);
        const prefabPath = path.join(root, 'assets/prefabs/Hut.esprefab');
        const prefab = JSON.parse(await readFile(prefabPath, 'utf8'));
        prefab.entities[0].children = ['socket'];
        prefab.entities.push({ prefabEntityId: 'socket', name: 'Socket', parent: 'r', children: [], components: [
            { type: 'Transform', data: { position: { x: 250, y: 0, z: 0 } } },
        ] });
        await writeFile(prefabPath, JSON.stringify(prefab));
        const scenePath = path.join(root, 'assets/scenes/main.esscene');
        const scene = JSON.parse(await readFile(scenePath, 'utf8'));
        scene.entities.push({ id: 2, name: 'Lamp', parent: 1, parentPrefabMember: 'socket', children: [], components: [
            { type: 'Transform', data: { position: { x: 400, y: 0, z: 0 } } },
        ] });
        await writeFile(scenePath, JSON.stringify(scene));

        expect(await cellsOf(root)).toEqual(['main.cell_0_0']);
        const cell = JSON.parse(await readFile(path.join(root, 'world/main.cell_0_0.json'), 'utf8'));
        const manifest = JSON.parse(await readFile(path.join(root, 'world/main.world.json'), 'utf8')) as WorldManifest;
        expect(cell.entities[1]).toMatchObject({ id: 2, parent: 1, parentPrefabMember: 'socket' });
        expect(manifest.cells[0].maxX).toBe(1550);
    });

    it('writes ordered child lists and texture settings into streamed output files', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const sceneFile = path.join(root, 'assets/scenes/main.esscene');
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities[0].children = [1];
        scene.entities[1].children = [5, 2];
        scene.entities.push(
            { id: 2, parent: 1, name: 'Group', children: [4, 0, 3], components: [] },
            { id: 3, parent: 2, name: 'Sign', children: [], components: [] },
            { id: 4, parent: 2, name: 'Wall', children: [], components: [] },
            { id: 5, parent: 1, name: 'Lamp', children: [], components: [] },
        );
        scene.textureImporterSettings = { 'assets/sign.png': { sRGB: false } };
        await writeFile(sceneFile, JSON.stringify(scene));

        expect(await cellsOf(root)).toEqual(['main.cell_1_0']);
        const persistent = JSON.parse(await readFile(sceneFile, 'utf8'));
        const cell = JSON.parse(await readFile(path.join(root, 'world/main.cell_1_0.json'), 'utf8'));
        expect(persistent.entities[0].children).toEqual([]);
        expect(cell.entities.find((row: { id: number }) => row.id === 2).children).toEqual([4, 3]);
        expect(cell.entities.find((row: { id: number }) => row.id === 1).children).toEqual([5, 2]);
        expect(persistent.textureImporterSettings).toEqual(scene.textureImporterSettings);
        expect(cell.textureImporterSettings).toEqual(scene.textureImporterSettings);
    });

    it('rejects overflowing cell bounds before replacing the staged scene or writing a manifest', async () => {
        const root = await projectWith([Number.MAX_VALUE, 0, 0], null);
        const scenePath = 'assets/scenes/main.esscene';
        const sceneFile = path.join(root, scenePath);
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities[0].components[0].data.cellSize = Number.MAX_VALUE;
        const staged = JSON.stringify(scene);
        await writeFile(sceneFile, staged);

        await expect(cookWorlds(root, root, [{ name: 'main', path: scenePath }])).rejects.toThrow(/cell \(1, 0\).*non-finite bounds/);
        expect(await readFile(sceneFile, 'utf8')).toBe(staged);
        await expect(readFile(path.join(root, 'world/main.world.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('refuses a cyclic source hierarchy before writing any world files', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const scenePath = 'assets/scenes/main.esscene';
        const sceneFile = path.join(root, scenePath);
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities.push(
            { id: 2, name: 'First', parent: 3, children: [], components: [] },
            { id: 3, name: 'Second', parent: 2, children: [], components: [] },
        );
        const staged = JSON.stringify(scene);
        await writeFile(sceneFile, staged);

        await expect(cookWorlds(root, root, [{ name: 'main', path: scenePath }])).rejects.toThrow(/parent cycle/);
        expect(await readFile(sceneFile, 'utf8')).toBe(staged);
        await expect(readFile(path.join(root, 'world/main.world.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each([
        ['streamed', 'overrides'], ['persistent', 'overrides'], ['streamed', 'source'], ['persistent', 'source'],
    ])('refuses cyclic prefab parents in a %s subtree (%s)', async (residency, origin) => {
        const root = await projectWith([1500, 0, 500], null);
        const prefabFile = path.join(root, 'assets/prefabs/Hut.esprefab');
        const prefab = JSON.parse(await readFile(prefabFile, 'utf8'));
        const fromSource = origin === 'source';
        prefab.entities[0].children = fromSource ? [] : ['door', 'frame'];
        if (residency === 'persistent') prefab.entities[0].components.push({ type: 'WorldPersistent', data: {} });
        prefab.entities.push(
            { prefabEntityId: 'door', name: 'Door', parent: fromSource ? 'frame' : 'r', children: fromSource ? ['frame'] : [], components: [] },
            { prefabEntityId: 'frame', name: 'Frame', parent: fromSource ? 'door' : 'r', children: fromSource ? ['door'] : [], components: [] },
        );
        await writeFile(prefabFile, JSON.stringify(prefab));
        const scenePath = 'assets/scenes/main.esscene';
        const sceneFile = path.join(root, scenePath);
        const document = JSON.parse(await readFile(sceneFile, 'utf8'));
        if (!fromSource) document.entities[1].overrides = [
            { type: 'parent', prefabEntityId: 'door', value: 'frame' },
            { type: 'parent', prefabEntityId: 'frame', value: 'door' },
        ];
        const staged = JSON.stringify(document);
        await writeFile(sceneFile, staged);

        await expect(cookWorlds(root, root, [{ name: 'main', path: scenePath }])).rejects.toThrow(/parent cycle.*door.*frame/);
        expect(await readFile(sceneFile, 'utf8')).toBe(staged);
        await expect(readFile(path.join(root, 'world/main.world.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('refuses competing world declarations without writing cells or a manifest', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const scenePath = 'assets/scenes/main.esscene';
        const sceneFile = path.join(root, scenePath);
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities.push({ id: 2, name: 'Overlay', parent: null, children: [], components: [
            { type: 'StreamedWorld', data: { cellSize: 250, plane: StreamPlane.Screen, farProxies: true } },
        ] });
        const staged = JSON.stringify(scene);
        await writeFile(sceneFile, staged);

        await expect(cookWorlds(root, root, [{ name: 'main', path: scenePath }])).rejects.toThrow(/only one StreamedWorld.*Overlay/);
        expect(await readFile(sceneFile, 'utf8')).toBe(staged);
        await expect(readFile(path.join(root, 'world/main.world.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('recognizes a prefab child declaration during target checks and refuses to cook it', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const scenePath = 'assets/scenes/main.esscene';
        const sceneFile = path.join(root, scenePath);
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities.shift();
        scene.entities[0].added = [{ prefabEntityId: 'settings', name: 'Settings', parentId: null, visible: true,
            components: [{ type: 'StreamedWorld', data: { cellSize: SIZE } }] }];
        const staged = JSON.stringify(scene);
        await writeFile(sceneFile, staged);
        const scenes = [{ name: 'main', path: scenePath }];

        expect(await streamedScenes(root, scenes)).toEqual(['main']);
        await expect(cookWorlds(root, root, scenes)).rejects.toThrow(/StreamedWorld.*must target its prefab root.*"settings"/);
        expect(await readFile(sceneFile, 'utf8')).toBe(staged);
        await expect(readFile(path.join(root, 'world/main.world.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('rejects persistence on an added prefab member before writing world files', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const scenePath = 'assets/scenes/main.esscene';
        const sceneFile = path.join(root, scenePath);
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities[1].added = [{ prefabEntityId: 'lamp', name: 'Lamp', parentId: 'r', visible: true,
            components: [{ type: 'WorldPersistent', data: {} }] }];
        const staged = JSON.stringify(scene);
        await writeFile(sceneFile, staged);

        await expect(cookWorlds(root, root, [{ name: 'main', path: scenePath }]))
            .rejects.toThrow(/prefab member "lamp" \("Lamp"\).*WorldPersistent but is not top-level/);
        expect(await readFile(sceneFile, 'utf8')).toBe(staged);
        await expect(readFile(path.join(root, 'world/main.world.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('writes only the effective persistent entity links from instance components into the world manifest', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const sceneFile = path.join(root, 'assets/scenes/main.esscene');
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities[1].overrides.push(
            { prefabEntityId: 'r', type: 'component_added', componentData: { type: 'MeshSkin', data: { joints: [3, 4] } } },
            { prefabEntityId: 'r', type: 'property', componentType: 'MeshSkin', propertyName: 'joints', value: ['r', 2, 0] },
        );
        scene.entities[1].added = [];
        scene.entities[1].removed = [];
        scene.entities.push({ id: 2, name: 'Persistent joint', parent: null, children: [], components: [] });
        scene.entities.push({ id: 3, name: 'Other cell', parent: null, children: [], components: [
            { type: 'Transform', data: { position: { x: 2500, y: 0, z: 500 } } },
        ] }, { id: 4, name: 'Old persistent joint', parent: null, children: [], components: [] });
        await writeFile(sceneFile, JSON.stringify(scene));

        expect(await cellsOf(root)).toEqual(['main.cell_1_0', 'main.cell_2_0']);
        const manifest = JSON.parse(await readFile(path.join(root, 'world/main.world.json'), 'utf8')) as WorldManifest;
        expect(manifest.persistentRefs).toEqual([2]);
    });

    it('exports a prefab instance with a root persistence override in the persistent scene', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const sceneFile = path.join(root, 'assets/scenes/main.esscene');
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities[1].overrides.push({ prefabEntityId: 'r', type: 'component_added',
            componentData: { type: 'WorldPersistent', data: {} } });
        scene.entities.push({ id: 2, name: 'Streamed mesh', parent: null, children: [], components: [
            { type: 'Transform', data: { position: { x: 2500, y: 0, z: 500 } } },
            { type: 'MeshSkin', data: { joints: [1] } },
        ] });
        await writeFile(sceneFile, JSON.stringify(scene));

        expect(await cellsOf(root)).toEqual(['main.cell_2_0']);
        const persistent = JSON.parse(await readFile(sceneFile, 'utf8'));
        expect(persistent.entities.map((entity: { id: number }) => entity.id)).toEqual([0, 1]);
        const manifest = JSON.parse(await readFile(path.join(root, 'world/main.world.json'), 'utf8')) as WorldManifest;
        expect(manifest.persistentRefs).toEqual([1]);
    });

    it('cooks a world declared by a prefab instance root override', async () => {
        const root = await projectWith([1500, 0, 500], null);
        const sceneFile = path.join(root, 'assets/scenes/main.esscene');
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities[1].overrides.push({ prefabEntityId: 'r', type: 'component_added',
            componentData: { type: 'StreamedWorld', data: { cellSize: 1000, plane: StreamPlane.Screen } } });
        scene.entities[1].added = [];
        scene.entities[1].removed = [];
        scene.entities.splice(0, 1, { id: 2, name: 'Streamed sprite', parent: null, children: [], components: [
            { type: 'Transform', data: { position: { x: 2500, y: 1500, z: 500 } } },
        ] });
        await writeFile(sceneFile, JSON.stringify(scene));

        expect(await cellsOf(root)).toEqual(['main.cell_2_1']);
        const persistent = JSON.parse(await readFile(sceneFile, 'utf8'));
        expect(persistent.entities.map((entity: { id: number }) => entity.id)).toEqual([1]);
        const manifest = JSON.parse(await readFile(path.join(root, 'world/main.world.json'), 'utf8')) as WorldManifest;
        expect(manifest.plane).toBe('xy');
    });

    it.each([
        { axes: 'XY', plane: StreamPlane.Screen, rotation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }, edge: 'maxZ' as const, extent: 1300 },
        { axes: 'XZ', plane: StreamPlane.Ground, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, edge: 'minZ' as const, extent: -1100 },
    ])('places a replaced root Transform and composes child bounds in $axes', async ({ plane, rotation, edge, extent }) => {
        const root = await projectWith([500, 0, 500], null);
        const sceneFile = path.join(root, 'assets/scenes/main.esscene');
        const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
        scene.entities[0].components[0].data.plane = plane;
        scene.entities[1].overrides = [{ prefabEntityId: 'r', type: 'component_replaced', componentData: {
            type: 'Transform', data: { position: { x: 2500, y: 100, z: 100 }, rotation, scale: { x: 2, y: 1, z: 1 } },
        } }];
        scene.entities.push({ id: 2, parent: 1, name: 'Child', children: [], components: [
            { type: 'Transform', data: { position: { x: 600, y: 0, z: 0 } } },
        ] });
        await writeFile(sceneFile, JSON.stringify(scene));

        expect(await cellsOf(root)).toEqual(['main.cell_2_0']);
        const manifest = JSON.parse(await readFile(path.join(root, 'world/main.world.json'), 'utf8')) as WorldManifest;
        expect(manifest.cells[0][edge]).toBeCloseTo(extent);
        expect(manifest.cells[0].entityCount).toBe(2);
    });

    it.each([
        { axes: 'XY', plane: StreamPlane.Screen, cell: 'main.cell_2_3' },
        { axes: 'XZ', plane: StreamPlane.Ground, cell: 'main.cell_2_4' },
    ])(
        'cuts a variant using its effective root in the $axes plane even if a replaced mount asset is missing',
        async ({ plane, cell }) => {
            const root = await projectWith([1500, 500, 500], null);
            const prefabs = path.join(root, 'assets', 'prefabs');
            const hut = path.join(prefabs, 'Hut.esprefab');
            const base = JSON.parse(await readFile(hut, 'utf8'));
            const mount = { prefabEntityId: 'mount', name: 'Mount', parent: 'r', children: [], components: [], visible: true };
            base.entities[0].children = ['mount'];
            base.entities.push({ ...mount, nestedPrefab: { prefabPath: 'assets/prefabs/Removed.esprefab', overrides: [] } });
            await writeFile(path.join(prefabs, 'Base.esprefab'), JSON.stringify(base));
            await writeFile(hut, JSON.stringify({ name: 'Variant', rootEntityId: 'r', basePrefab: 'assets/prefabs/Base.esprefab',
                entities: [mount], overrides: [{ type: 'property', prefabEntityId: 'r', componentType: 'Transform',
                    propertyName: 'position', value: { x: 2500, y: 3500, z: 4500 } }],
            }));
            const sceneFile = path.join(root, 'assets/scenes/main.esscene');
            const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
            scene.entities[0].components[0].data.plane = plane;
            await writeFile(sceneFile, JSON.stringify(scene));

            expect(await cellsOf(root)).toEqual([cell]);
        },
    );
});
