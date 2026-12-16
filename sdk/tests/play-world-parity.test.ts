// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Play cuts the world it was handed, and cuts it the way a package will.
 *
 * The deliberate gap this closes was that a package streamed its world and the
 * editor played the whole thing — so an author could only find out what the
 * world does after building it. What is pinned here is that Play now boots the
 * PERSISTENT half, holds the same manifest a cook would write, and refuses the
 * same worlds a build refuses.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

// The runtime itself is not under test here; what it was HANDED is.
const initRuntime = vi.hoisted(() => vi.fn());
vi.mock('../src/runtime/runtimeLoader', () => ({ initRuntime }));
const startPackagedRendering = vi.hoisted(() => vi.fn());
vi.mock('../src/runtime/packagedRuntime', () => ({ applyAssetRefResolvers: vi.fn(), startPackagedRendering }));

import { cutPlayWorld, initPlayRealmRuntime } from '../src/runtime/playRealmRuntime';
import type { RuntimeInitConfig } from '../src/runtime/runtimeLoader';
import { cellDocumentPath } from '../src/residency/cutWorld';
import { farProxySettings } from '../src/residency/farProxy';
import { defineComponent } from '../src/ecs/component';
import type { Entity } from '../src/types';
import type { SceneData } from '../src/scene/scene';
import type { PrefabData } from '../src/prefab/types';
import { decodeMesh, encodeMesh, type MeshData } from '../src/asset/meshFormat';
import { builtinMeshTemplate } from '../src/asset/builtinMeshes';
import { setPlatform } from '../src/platform/base';
import { webAdapter } from '../src/platform/web';

// A project component registered in Play before the partition is built.
defineComponent('Watchtower', { watches: 0 as Entity, targets: [] as Entity[] },
    { entityFields: ['watches', 'targets'] });

const SIZE = 1000;
const PREFAB = '@uuid:aaaabbbb-cccc-dddd-eeee-ffff00001111';

type Component = { type: string; data: Record<string, unknown> };

function entity(
    id: number, name: string, at: [number, number, number] | null,
    extra: { parent?: number | null; components?: Component[] } = {},
): Record<string, unknown> {
    const components: Component[] = [...(extra.components ?? [])];
    if (at !== null) {
        components.unshift({ type: 'Transform', data: { position: { x: at[0], y: at[1], z: at[2] } } });
    }
    return { id, name, parent: extra.parent ?? null, children: [], visible: true, components };
}

const declaration: Component = { type: 'StreamedWorld', data: { cellSize: SIZE } };

function scene(...entities: Array<Record<string, unknown>>): SceneData {
    return { version: 4, name: 'main', entities } as unknown as SceneData;
}

/** Nothing in this realm is fetchable unless a case says otherwise. */
const refuseFetch = (): never => { throw new Error('nothing should have been fetched'); };
const resolveRef = (ref: string): string => `estella://project/${ref}`;

const names = (document: SceneData): string[] =>
    (document.entities as unknown as Array<{ name: string }>).map((e) => e.name);

afterEach(() => vi.unstubAllGlobals());

describe('the snapshot Play boots', () => {
    it('is left whole when the scene never declared itself a world', async () => {
        vi.stubGlobal('fetch', refuseFetch);
        expect(await cutPlayWorld(scene(entity(0, 'Ground', [0, 0, 0])), '__play', resolveRef))
            .toBeNull();
    });

    it('is the persistent half, with the places in cells that carry their ship paths', async () => {
        vi.stubGlobal('fetch', refuseFetch);
        const cut = (await cutPlayWorld(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'Player', [10, 0, 10], { components: [{ type: 'WorldPersistent', data: {} }] }),
            entity(2, 'RockA', [500, 0, 500]),
            entity(3, 'RockB', [1500, 0, 500]),
        ), 'main', resolveRef))!;

        expect(names(cut.persistent).sort()).toEqual(['Player', 'World']);
        expect(cut.manifest.cellSize).toBe(SIZE);
        expect(cut.manifest.cells.map((c) => c.name)).toEqual(['main.cell_0_0', 'main.cell_1_0']);
        // The path a package would fetch. Play never does, but a manifest that
        // differed in a field one host ignores is still a different manifest.
        for (const cell of cut.manifest.cells) {
            expect(cell.path).toBe(cellDocumentPath(cell.name));
        }
        // And every cell the manifest names is actually deliverable from memory.
        expect([...cut.documents.keys()].sort()).toEqual(cut.manifest.cells.map((c) => c.name).sort());
        expect(names(cut.documents.get('main.cell_0_0')!)).toEqual(['RockA']);
        expect(names(cut.documents.get('main.cell_1_0')!)).toEqual(['RockB']);
    });

    it('retains the saved sibling order in the cell document passed to Play', async () => {
        vi.stubGlobal('fetch', refuseFetch);
        const document = scene(
            entity(0, 'World', null, { components: [declaration] }),
            { ...entity(1, 'Panel', [10, 0, 10]), children: [3, 2] },
            entity(2, 'Content', null, { parent: 1 }),
            entity(3, 'Background', null, { parent: 1 }),
        );
        const cut = (await cutPlayWorld(document, 'main', resolveRef))!;
        const cell = cut.documents.get('main.cell_0_0')!;
        expect(cell.entities.map(row => row.id)).toEqual([1, 2, 3]);
        expect(cell.entities[0].children).toEqual([3, 2]);
    });

    it.each([false, true])('places a fetched prefab root with WorldPersistent=%s', async persistent => {
        const fetched: string[] = [];
        vi.stubGlobal('fetch', (url: string) => {
            fetched.push(url);
            return Promise.resolve({
                ok: true,
                json: () => Promise.resolve({
                    rootEntityId: 'r',
                    entities: [{
                        prefabEntityId: 'r',
                        components: [{ type: 'Transform', data: { position: { x: 1500, y: 0, z: 500 } } }],
                    }],
                }),
            });
        });
        const cut = (await cutPlayWorld(scene(
            entity(0, 'World', null, { components: [declaration] }),
            { id: 1, name: 'Hut', parent: null, prefab: PREFAB, overrides: persistent ? [{
                type: 'component_added', prefabEntityId: 'r', componentData: { type: 'WorldPersistent', data: {} },
            }] : [] },
        ), 'main', resolveRef))!;

        expect(fetched).toEqual([`estella://project/${PREFAB}`]);
        expect(cut.errors).toEqual([]);
        expect(cut.manifest.cells.map((c) => c.name)).toEqual(persistent ? [] : ['main.cell_1_0']);
        expect(names(cut.persistent)).toEqual(persistent ? ['World', 'Hut'] : ['World']);
    });

    it('fetches an inherited root once and uses the variant position for all its instances', async () => {
        const base = 'assets/prefabs/Base.esprefab';
        const documents = new Map<string, unknown>([
            [PREFAB, { rootEntityId: 'r', basePrefab: base, entities: [], overrides: [{ type: 'property',
                prefabEntityId: 'r', componentType: 'Transform', propertyName: 'position', value: { x: 2500, y: 0, z: 1500 },
            }] }],
            [base, { rootEntityId: 'r', entities: [{ prefabEntityId: 'r', ...entity(9, 'Base', [500, 0, 500]) }] }],
        ]);
        const fetch = vi.fn(async (url: string) => {
            const document = documents.get(url.slice('estella://project/'.length));
            return { ok: document !== undefined, json: async () => document };
        });
        vi.stubGlobal('fetch', fetch);
        const cut = await cutPlayWorld(scene(
            entity(0, 'World', null, { components: [declaration] }),
            { id: 1, name: 'First Hut', parent: null, prefab: PREFAB, overrides: [] },
            { id: 2, name: 'Second Hut', parent: null, prefab: PREFAB, overrides: [] },
        ), 'main', resolveRef);

        expect(fetch.mock.calls.flat()).toEqual([resolveRef(PREFAB), resolveRef(base)]);
        expect(cut?.manifest.cells.map(cell => cell.name)).toEqual(['main.cell_2_1']);
        expect(names(cut!.documents.get('main.cell_2_1')!)).toEqual(['First Hut', 'Second Hut']);
    });

    it('rejects a cut whose cell bounds would overflow', async () => {
        vi.stubGlobal('fetch', refuseFetch);
        await expect(cutPlayWorld(scene(
            entity(0, 'World', null, { components: [{ ...declaration, data: { cellSize: Number.MAX_VALUE } }] }),
            entity(1, 'Rock', [Number.MAX_VALUE, 0, 0]),
        ), 'main', resolveRef)).rejects.toThrow(/cell \(1, 0\).*non-finite bounds/);
    });

    it('refuses competing world declarations in Play', async () => {
        vi.stubGlobal('fetch', refuseFetch);
        await expect(cutPlayWorld(scene(
            entity(1, 'Landscape', null, { components: [declaration] }),
            entity(2, 'Overlay', null, { components: [{ ...declaration, data: { cellSize: SIZE / 2, plane: 1 } }] }),
        ), 'main', resolveRef)).rejects.toThrow(/only one StreamedWorld.*Landscape.*Overlay/);
    });

    it('refuses persistence on an added prefab member in Play', async () => {
        const prefab = { rootEntityId: 'r', entities: [{ prefabEntityId: 'r', ...entity(0, 'Root', [0, 0, 0]) }] };
        const document = scene(entity(0, 'World', null, { components: [declaration] }), {
            id: 1, name: 'Prop', parent: null, prefab: PREFAB, overrides: [], removed: [], added: [
                { prefabEntityId: 'member', name: 'Marker', parentId: null, visible: true,
                    components: [{ type: 'WorldPersistent', data: {} }] },
            ],
        });
        await expect(cutPlayWorld(document, 'main', resolveRef, async () => prefab))
            .rejects.toThrow(/prefab member "member" \("Marker"\).*WorldPersistent but is not top-level/);
    });

    it.each(['r', 7])('cuts Play when the world declaration overrides prefab root ID %j', async rootId => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({
            rootEntityId: rootId, entities: [{ prefabEntityId: rootId, ...entity(0, 'Settings', [0, 0, 0]) }],
        }) })));
        const cut = (await cutPlayWorld(scene({ id: 1, name: 'Settings', parent: null, prefab: PREFAB, added: [], removed: [],
            overrides: [{ type: 'component_added', prefabEntityId: String(rootId), componentData: declaration }],
        }, entity(2, 'Rock', [1500, 0, 0])), 'main', resolveRef))!;
        expect(names(cut.persistent)).toEqual(['Settings']);
        expect(cut.manifest.cells.map(cell => cell.name)).toEqual(['main.cell_1_0']);
    });

    it('inherits world settings from a prefab variant and honors a scene instance removal', async () => {
        const base = 'base.esprefab';
        const fetch = vi.fn(async (url: string) => ({ ok: true, json: async () =>
            url === resolveRef(base)
                ? { rootEntityId: 'r', entities: [{ prefabEntityId: 'r', ...entity(0, 'Settings', [0, 0, 0], {
                    components: [{ type: 'StreamedWorld', data: { cellSize: SIZE, farProxies: true } }],
                }) }] }
                : { rootEntityId: 'r', basePrefab: base, entities: [], overrides: [{ type: 'property', prefabEntityId: 'r',
                    componentType: 'StreamedWorld', propertyName: 'plane', value: 1 }] },
        }));
        vi.stubGlobal('fetch', fetch);
        const settings = { id: 1, name: 'Settings', parent: null, prefab: PREFAB, added: [], removed: [] };
        const prop = entity(2, 'Sprite', [1500, 2500, 0]);
        const document = scene({ ...settings, overrides: [{ type: 'property', prefabEntityId: 'r',
            componentType: 'StreamedWorld', propertyName: 'cellSize', value: 500 }] }, prop);
        const cut = (await cutPlayWorld(document, 'main', resolveRef))!;
        expect(cut.manifest.plane).toBe('xy');
        expect(cut.manifest.cells.map(cell => cell.name)).toEqual(['main.cell_3_5']);
        expect(names(cut.persistent)).toEqual(['Settings']);
        expect(farProxySettings(document, cut)?.farDistance).toBe(8000);
        expect(fetch.mock.calls.flat()).toEqual([resolveRef(PREFAB), resolveRef(base)]);
        await expect(cutPlayWorld(scene({ ...settings, overrides: [{ type: 'component_removed', prefabEntityId: 'r',
            componentType: 'StreamedWorld' }] }, prop), 'main', resolveRef)).resolves.toBeNull();
    });

    it('refuses a world a build would refuse, rather than playing it whole', async () => {
        vi.stubGlobal('fetch', refuseFetch);
        await expect(cutPlayWorld(scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'Watcher', [500, 0, 500], {
                components: [{ type: 'Watchtower', data: { watches: 2, targets: [0, 2] } }],
            }),
            entity(2, 'Quarry', [1500, 0, 500]),
        ), 'main', resolveRef)).rejects.toThrow(/cannot be cut into cells[\s\S]*Watchtower\.targets\[1\].*entity 2/);
    });
});

describe('what Play hands the shipping runtime', () => {
    /** The realm's boot, reduced to the one argument this is about. */
    async function boot(data: SceneData, extra: Partial<Parameters<typeof initPlayRealmRuntime>[0]> = {}): Promise<RuntimeInitConfig> {
        initRuntime.mockClear();
        vi.stubGlobal('fetch', refuseFetch);
        await initPlayRealmRuntime({
            app: { enableStats: vi.fn(), run: vi.fn(), signal: new AbortController().signal } as never,
            module: {} as never,
            canvas: { width: 800, height: 600 } as never,
            sceneData: data,
            entrySceneName: 'main',
            assetManifest: {},
            ...extra,
        });
        return initRuntime.mock.calls[0][0] as RuntimeInitConfig;
    }

    it('loads the captured text through path and UUID refs in its own game instance', async () => {
        const path = 'assets/motion/shot.estimeline';
        const url = 'estella://project/' + path;
        const contents = '{"name":"镜头"}\n';
        const options = { assetBaseUrl: 'estella://project', assetManifest: { abc: url } };
        const { source } = await boot(scene(), { ...options, assetDocuments: [{ path, contents }] });
        expect(await source.backend.fetchText(path)).toBe(contents);
        expect(await source.backend.fetchBinary(source.resolveRef!('@uuid:abc'))).toEqual(new TextEncoder().encode(contents).buffer);
        const standalone = await boot(scene(), options);
        setPlatform(webAdapter);
        const fetchFile = vi.fn(() => Promise.resolve(new Response('saved')));
        vi.stubGlobal('fetch', fetchFile);
        expect(await standalone.source.backend.fetchText(url)).toBe('saved');
        expect(await source.backend.fetchText('estella://project/other.json')).toBe('saved');
        expect(fetchFile).toHaveBeenCalledTimes(2);
    });

    // A game that animates only while it asks for frames stops in the build; it has to stop in Play too.
    it('warms shaders and draws on demand by the package\'s quality block before its loop starts', async () => {
        startPackagedRendering.mockClear();
        const quality = { mode: 'off' as const, targetFps: 60, renderOnDemand: true, asyncShaderCompile: true, prewarmShaders: true };
        await boot(scene(), { quality });
        expect(startPackagedRendering).toHaveBeenCalledTimes(1);
        expect(startPackagedRendering.mock.calls[0][1].quality).toEqual(quality);
    });

    // A developer's scene opens in Play; a package does not ship it, so the switch that works here fails there.
    it('warns once when the game switches to a scene an exported build does not ship', async () => {
        const { log } = await import('../src/util/logger');
        const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
        try {
            const config = await boot(scene(), { unshippedScenes: ['Sandbox'] });
            await config.prepareWorld!(scene(), 'Sandbox');
            await config.prepareWorld!(scene(), 'Sandbox');
            await config.prepareWorld!(scene(), 'main');
            const said = warn.mock.calls.filter(([tag]) => tag === 'play');
            expect(said).toHaveLength(1);
            expect(String(said[0]![1])).toContain('"Sandbox"');
        } finally {
            warn.mockRestore();
        }
    });

    it('checks declared achievements in Play using its local provider', async () => {
        const settings = { achievements: ['FIRST_MAP'], steamAppId: 42 };
        const config = await boot(scene(), settings);
        expect(config.achievements).toEqual(settings.achievements);
        expect(config.steamAppId).toBeUndefined();
    });

    it.each(['main', 'levels/next'])('cuts the requested scene %s into its persistent rows and cell documents', async name => {
        const data = scene(
            entity(0, 'World', null, { components: [declaration] }),
            entity(1, 'Player', [10, 0, 10], { components: [{ type: 'WorldPersistent', data: {} }] }),
            entity(2, 'RockA', [500, 0, 500]),
            entity(3, 'RockB', [1500, 0, 500]),
        );
        const config = await boot(data, { extraScenes: [{ name: 'levels/next', data }] });
        const requested = config.scenes.find(scene => scene.name === name)!;
        const cut = (await config.prepareWorld!(requested.data!, name))!;
        expect(names(cut.persistent).sort()).toEqual(['Player', 'World']);
        expect(cut.manifest.scene).toBe(name);
        expect(cut.manifest.cells.map(c => c.name)).toEqual([`${name}.cell_0_0`, `${name}.cell_1_0`]);
        // Registered by path and delivered from memory: without the documents the
        // realm would reach for `world/main.cell_0_0.json`, which only a package has.
        for (const cell of cut.manifest.cells) {
            expect(cut.documents.get(cell.name)).toBeDefined();
        }
    });

    it.each([false, true])('serves the same lazy far proxy as the build with a captured prefab declaration=%s', async inherited => {
        const cube: Component = { type: 'MeshRenderer', data: { mesh: 'builtin:cube', opaque: true } };
        // The editor's simplifier, stood in for: what it hands back is what the proxy draws.
        const simplify = vi.fn(async (mesh: MeshData) => ({ ...mesh, indices: mesh.indices.slice(0, 3) }));
        const settings = entity(0, 'World', null, { components: [{ type: 'StreamedWorld',
            data: { cellSize: SIZE, farProxies: true, farDistance: 4000 } }] });
        const prefab = 'assets/World.esprefab';
        const config = await boot(scene(
            inherited ? { id: 0, prefab, parent: null, overrides: [], added: [], removed: [] } : settings,
            entity(1, 'Player', [10, 0, 10], { components: [{ type: 'WorldPersistent', data: {} }] }),
            entity(2, 'RockA', [500, 0, 500], { components: [cube] }),
            entity(3, 'RockB', [1500, 0, 500]),
        ), { simplifyFarProxy: simplify, ...(inherited ? { assetDocuments: [{ path: prefab, contents: JSON.stringify({
            rootEntityId: 'r', entities: [{ prefabEntityId: 'r', ...settings }],
        }) }] } : {}) });
        const world = (await config.prepareWorld!(config.scenes[0].data!, 'main'))!.manifest;
        expect(world.farDistance).toBe(4000);
        expect(world.cells.map((c) => c.proxy)).toEqual(['world/main.cell_0_0.far.json', undefined]);
        // Nothing simplified before the game starts: a large world would make it wait.
        expect(simplify).not.toHaveBeenCalled();
        // Fetching anything would throw: the proxy's document and mesh are the realm's own.
        const proxy = JSON.parse(await config.source.backend.fetchText(world.cells[0]!.proxy!)) as SceneData;
        expect(simplify).toHaveBeenCalledTimes(1);
        const mesh = (proxy.entities[0]!.components.find((c) => c.type === 'MeshRenderer')!.data as { mesh: string }).mesh;
        expect(decodeMesh(new Uint8Array(await config.source.backend.fetchBinary(mesh))).indices.length).toBe(3);
    });

    it('rebuilds a lazy proxy after its mesh fetch recovers and still skips missing meshes', async () => {
        const props = (mesh: string, layer: number): Component[] => [{ type: 'MeshRenderer', data: { mesh, layer, opaque: true } }];
        const document = scene(
            entity(1, 'World', null, { components: [{ type: 'StreamedWorld',
                data: { cellSize: SIZE, farProxies: true } }] }),
            entity(2, 'Cube', [100, 0, 100], { components: props('builtin:cube', 0) }),
            entity(3, 'Temporary failure', [200, 0, 100], { components: props('assets/prop.esmesh', 1) }),
            entity(4, 'Missing', [300, 0, 100], { components: props('assets/missing.esmesh', 2) }),
            entity(5, 'Unreadable', [400, 0, 100], { components: props('assets/unreadable.esmesh', 3) }),
            entity(6, 'Out-of-range index', [450, 0, 100], { components: props('assets/outside.esmesh', 4) }),
        );
        const config = await boot(document, { assetBaseUrl: 'estella://project' });
        const cube = builtinMeshTemplate('builtin:cube')!.build();
        const mesh = encodeMesh(cube);
        // Corrupt the final 16-bit index on disk so the decoder gets the malformed input.
        const outside = mesh.slice();
        new DataView(outside.buffer, outside.byteOffset).setUint16(outside.byteLength - 2, cube.vertexCount, true);
        expect(() => decodeMesh(outside)).toThrow(/index .*out of range/);
        let recovered = false;
        const fetchMesh = vi.fn(async (url: string) => {
            if (url.endsWith('/missing.esmesh')) return new Response(null, { status: 404 });
            if (url.endsWith('/unreadable.esmesh')) return new Response('not a mesh');
            if (url.endsWith('/outside.esmesh')) return new Response(outside.slice().buffer as ArrayBuffer);
            return recovered ? new Response(mesh.slice().buffer as ArrayBuffer) : new Response(null, { status: 503 });
        });
        setPlatform(webAdapter);
        vi.stubGlobal('fetch', fetchMesh);

        const cut = (await config.prepareWorld!(document, 'main'))!;
        const path = cut.manifest.cells[0]!.proxy!;
        await Promise.all([
            expect(config.source.backend.fetchText(path)).rejects.toThrow(/503/),
            expect(config.source.backend.fetchText(path)).rejects.toThrow(/503/),
        ]);
        recovered = true;
        const proxy = JSON.parse(await config.source.backend.fetchText(path)) as SceneData;
        expect(proxy.entities.map(row => row.components.find(component => component.type === 'MeshRenderer')?.data.layer))
            .toEqual([0, 1]);
        expect(fetchMesh.mock.calls.filter(([url]) => url.endsWith('/prop.esmesh'))).toHaveLength(2);
        await expect(config.source.backend.fetchText(path)).resolves.toBe(JSON.stringify(proxy));
        expect(fetchMesh).toHaveBeenCalledTimes(5);
    });

    it.each(['captured document', 'runtime asset reader'] as const)('uses the %s for a streamed prefab and its lazy proxy', async from => {
        const path = 'assets/Hut.esprefab';
        const prefab: PrefabData = { version: '2', name: 'Hut', rootEntityId: 'r', entities: [{
            prefabEntityId: 'r', name: 'Hut', parent: null, children: [], visible: true, components: [
                { type: 'Transform', data: { position: { x: 1500, y: 0, z: 500 } } },
                { type: 'MeshRenderer', data: { mesh: 'builtin:cube', opaque: true } },
            ],
        }] };
        const data = scene(
            entity(1, 'World', null, { components: [{ type: 'StreamedWorld',
                data: { cellSize: SIZE, farProxies: true, farDistance: 4000 } }] }),
            { id: 2, prefab: PREFAB, parent: null, overrides: [], added: [], removed: [] },
        );
        const useSnapshot = from === 'captured document';
        const config = await boot(data, useSnapshot ? {
            assetBaseUrl: 'estella://project',
            assetManifest: { [PREFAB.slice('@uuid:'.length)]: `estella://project/${path}` },
            assetDocuments: [{ path, contents: JSON.stringify(prefab) }],
        } : {});
        let preparing = true;
        const runtimeRead = vi.fn(async (ref: string) => {
            expect(preparing).toBe(true);
            expect(ref).toBe(PREFAB);
            return prefab;
        });
        const cut = (await config.prepareWorld!(data, 'main', useSnapshot ? undefined : runtimeRead))!;
        const readsDuringPreparation = runtimeRead.mock.calls.length;
        preparing = false;
        expect(cut.manifest.cells.map(cell => [cell.name, cell.proxy])).toEqual([
            ['main.cell_1_0', 'world/main.cell_1_0.far.json'],
        ]);
        const proxy = JSON.parse(await config.source.backend.fetchText('world/main.cell_1_0.far.json')) as SceneData;
        const mesh = proxy.entities[0]?.components.find(component => component.type === 'MeshRenderer')?.data.mesh;
        expect(typeof mesh).toBe('string');
        expect(decodeMesh(new Uint8Array(await config.source.backend.fetchBinary(String(mesh)))).indices.length).toBeGreaterThan(0);
        expect(runtimeRead).toHaveBeenCalledTimes(readsDuringPreparation);
    });

    it('carries no world at all for a scene that is not one', async () => {
        const config = await boot(scene(entity(0, 'Ground', [0, 0, 0])));
        expect(await config.prepareWorld!(config.scenes[0].data!, 'main')).toBeNull();
        expect(names(config.scenes[0].data!)).toEqual(['Ground']);
    });

    it('keeps near cells in Play and leaves out proxies at zero far distance', async () => {
        const config = await boot(scene(
            entity(0, 'World', null, { components: [{
                type: 'StreamedWorld', data: { cellSize: SIZE, farProxies: true, farDistance: 0 },
            }] }),
            entity(2, 'Rock', [500, 0, 500], { components: [{
                type: 'MeshRenderer', data: { mesh: 'builtin:cube', opaque: true },
            }] }),
        ));
        const cut = (await config.prepareWorld!(config.scenes[0].data!, 'main'))!;
        expect(cut.manifest.farDistance).toBeUndefined();
        expect(cut.manifest.cells).toHaveLength(1);
        expect(cut.manifest.cells[0].proxy).toBeUndefined();
        expect(names(cut.documents.get('main.cell_0_0')!)).toEqual(['Rock']);
    });
});
