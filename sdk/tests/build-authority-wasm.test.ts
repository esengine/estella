// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  build-authority-wasm.test.ts
 * @brief Two players and a server: what is built is what the server checked, and everyone ends up with the same base.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { App } from '../src/app/app';
import type { Assets } from '../src/asset/Assets';
import { Parent, Transform } from '../src/ecs/component';
import type { World } from '../src/ecs/world';
import { BuildCatalog, BuildClient, BuildServer, type BuildServerOptions, type BuildVerdict } from '../src/gameplay/buildAuthority';
import { keepPieceZones, syncPieceZones } from '../src/gameplay/pieceZones';
import { syncBuildIndex } from '../src/gameplay/buildIndex';
import { Zones } from '../src/worldgen/zones';
import { BuildPiece, BuildSocket, builtSockets, composeFrame, mateFrame, pieceFrame, socketsOf, type BuildFrame } from '../src/gameplay/building';
import { q } from '../src/math/quat';
import { MemoryTransport } from '../src/net/MemoryTransport';
import { Net, registerReplicationArchetype, Replicated, replicationPlugin } from '../src/net/replication';
import { clearReplicationArchetypes } from '../src/net/replication/archetype';
import { MemoryStore, Persistent, WorldPersistence } from '../src/persist';
import { BodySync3D, type BodyMap } from '../src/physics3d/BodySync3D';
import { BoxCollider3D } from '../src/physics3d/Physics3DComponents';
import type { Physics3DWasmModule } from '../src/physics3d/Physics3DModule';
import { Physics3DQueries } from '../src/physics3d/Physics3DQueries';
import type { PrefabData } from '../src/prefab';
import { preparePrefab } from '../src/prefab/preparedPrefab';
import { PrefabServer } from '../src/prefab/prefabServer';
import type { Entity, Quat, Vec3 } from '../src/types';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule, WASM_DIR } from './helpers/loadWasm';

const STEP = 1 / 60;
const FLOOR = 'floor.esprefab', WALL = 'wall.esprefab';
const wxyz = (r: Quat) => ({ w: r.w, x: r.x, y: r.y, z: r.z });
const facing = (x: number, z: number) => wxyz(q.axis('y', Math.atan2(x, z)));

function prefab(name: string, size: Vec3, grounded: boolean, sockets: Array<{ kind: string; mates: string; position: Vec3; rotation: Quat }>): PrefabData {
    return {
        version: '2', name, rootEntityId: 'root', entities: [
            { prefabEntityId: 'root', name, parent: null, children: sockets.map((_, i) => `s${i}`), visible: true, components: [
                { type: 'Transform', data: {} },
                { type: 'BuildPiece', data: { size, centre: { x: 0, y: size.y / 2, z: 0 }, inset: 5, grounded, clearance: 60 } },
                { type: 'BoxCollider3D', data: { halfExtents: { x: size.x / 2, y: size.y / 2, z: size.z / 2 }, center: { x: 0, y: size.y / 2, z: 0 } } },
            ] },
            ...sockets.map((s, i) => ({ prefabEntityId: `s${i}`, name: s.kind, parent: 'root', children: [], visible: true, components: [
                { type: 'Transform', data: { position: s.position, rotation: s.rotation } },
                { type: 'BuildSocket', data: { kind: s.kind, mates: s.mates } },
            ] })),
        ],
    } as PrefabData;
}

/** A wall stands inside the edge of the floor it closes. */
const WALL_FOOT = { position: { x: 0, y: -20, z: 20 }, rotation: facing(0, 1) };
const EDGES: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const PREFABS: Record<string, PrefabData> = {
    [FLOOR]: prefab('Floor', { x: 400, y: 20, z: 400 }, true, EDGES.map(([x, z]) => ({ kind: 'floor-edge', mates: 'floor-edge, wall-base', position: { x: x * 200, y: 0, z: z * 200 }, rotation: facing(x, z) }))),
    [WALL]: prefab('Wall', { x: 380, y: 300, z: 20 }, false, [{ kind: 'wall-base', mates: 'floor-edge', ...WALL_FOOT }]),
};

function prefabsFor(world: World): PrefabServer {
    const assets = {
        loadPrefab: async (ref: string) => ({ data: structuredClone(PREFABS[ref]) }),
        preloadSceneAssets: async () => ({ missing: [], scope: { releaseAll() {} } }),
        resolveSceneAssetPaths() {}, trackSceneAssetReferences() {},
    } as unknown as Assets;
    return new PrefabServer(world, () => ({ ...assets, preparePrefab: (ref: string) => preparePrefab(assets, ref) }) as unknown as Assets);
}

const at = (x: number, y: number, z: number, turn = 0): BuildFrame => ({ position: { x, y, z }, rotation: q.axis('y', turn) });

describe.skipIf(!HAS_WASM || !existsSync(resolve(WASM_DIR, 'physics3d.wasm')))('building with a server', () => {
    let core: ESEngineModule;
    const cleanups: Array<() => void> = [];
    beforeAll(async () => { core = await loadWasmModule(); });
    beforeEach(() => { clearReplicationArchetypes(); });
    afterEach(() => { for (const undo of cleanups.splice(0).reverse()) undo(); });

    function open(): App {
        const app = App.new();
        app.connectCpp(new core.Registry() as unknown as CppRegistry, core, { strict: false });
        app.addPlugin(replicationPlugin);
        cleanups.push(() => app.world.disconnectCpp());
        return app;
    }

    async function solverOf(app: App): Promise<Physics3DQueries> {
        const { default: factory } = await import(/* @vite-ignore */ resolve(WASM_DIR, 'physics3d.js'));
        const module = await factory({ wasmBinary: readFileSync(resolve(WASM_DIR, 'physics3d.wasm')) }) as Physics3DWasmModule;
        module._physics3d_init(0, -9.81, 0, 1024);
        const bodies: BodyMap = new Map(), sync = new BodySync3D(app, module, bodies, new Map(), 100);
        cleanups.push(() => { sync.dispose(); module._physics3d_shutdown(); });
        return new Physics3DQueries(module, 100, new Map(), bodies, undefined, undefined, null, () => sync.sync());
    }

    async function game(players = 2, options: Partial<BuildServerOptions> = {}) {
        const catalogs = new Map<World, BuildCatalog>();
        const load = async (world: World) => {
            const catalog = await BuildCatalog.load(world, prefabsFor(world), [FLOOR, WALL]);
            catalogs.set(world, catalog);
            return catalog;
        };
        // Every machine registers its own; here they share a process, so the builder asks whose world it is.
        for (const key of [FLOOR, WALL]) registerReplicationArchetype(key, (world, entity) => catalogs.get(world)!.builder(key)(world, entity));

        const host = open(), net = host.getResource(Net).startServer();
        const ground = host.world.spawn('ground');
        host.world.insert(ground, Transform, { position: { x: 0, y: -50, z: 0 } });
        host.world.insert(ground, BoxCollider3D, { halfExtents: { x: 5000, y: 50, z: 5000 } });
        const physics = await solverOf(host);
        const server = new BuildServer(host.world, net, await load(host.world), { queries: () => physics, ...options });
        const clients: Array<{ app: App; build: BuildClient; id: number }> = [];
        for (let i = 0; i < players; i++) {
            const app = open(), [a, b] = MemoryTransport.pair();
            await load(app.world);
            const id = net.attachConnection(a);
            const link = await app.getResource(Net).connect(b, { interpolationDelayTicks: 0 });
            const build = new BuildClient(app.world, link);
            cleanups.push(() => build.dispose());
            clients.push({ app, build, id });
        }
        const step = async (n = 4) => {
            for (let i = 0; i < n; i++) { await host.tick(STEP); for (const c of clients) await c.app.tick(STEP); }
        };
        const settle = async (...asked: Array<Promise<BuildVerdict>>): Promise<BuildVerdict[]> => { await step(); return Promise.all(asked); };
        await step();
        return { host, net, server, clients, step, settle, physics, load, world: host.world };
    }

    const pieces = (world: World) => world.getEntitiesWithComponents([BuildPiece]);
    /** What stands, by place: entity numbers differ between machines. */
    const base = (world: World) => {
        world.ensureTransformsComposed();
        return pieces(world).map((e) => {
            const { position: p } = pieceFrame(world, e), up = world.get(e, BuildPiece).size.y;
            return `${up} @ ${[p.x, p.y, p.z].map((v) => Math.round(v)).join()} with ${socketsOf(world, e).length}`;
        }).sort();
    };

    it('puts a piece in everyone\'s world, sockets and all', async () => {
        const { clients: [a, b], world, settle } = await game();
        expect(await settle(a!.build.place(FLOOR, at(0, 0, 0)))).toEqual([{ ok: true }]);
        const first = pieces(a!.app.world)[0]!;
        expect(await settle(a!.build.place(FLOOR, at(400, 0, 0), first))).toEqual([{ ok: true }]);
        expect(base(world)).toEqual(['20 @ 0,0,0 with 4', '20 @ 400,0,0 with 4']);
        expect(base(a!.app.world)).toEqual(base(world));
        expect(base(b!.app.world)).toEqual(base(world));
        expect(builtSockets(world).filter((s) => s.link)).toHaveLength(2);
    });

    it('gives a spot to one of two who ask in the same moment', async () => {
        const { clients: [a, b], world, settle } = await game();
        const answers = await settle(a!.build.place(FLOOR, at(0, 0, 0)), b!.build.place(FLOOR, at(30, 0, 30)));
        expect(answers).toEqual([{ ok: true }, { ok: false, reason: 'blocked' }]);
        expect(pieces(world)).toHaveLength(1);
        const floor = (c: typeof a) => pieces(c!.app.world)[0]!;
        const beside = await settle(b!.build.place(FLOOR, at(400, 0, 0), floor(b)), a!.build.place(FLOOR, at(400, 0, 0), floor(a)));
        expect(beside.filter((v) => v.ok)).toHaveLength(1);
        expect(base(world)).toEqual(['20 @ 0,0,0 with 4', '20 @ 400,0,0 with 4']);
    });

    it('squares a pose that is nearly right, and refuses one that is not', async () => {
        const { clients: [a], world, settle } = await game(1);
        await settle(a!.build.place(FLOOR, at(0, 0, 0)));
        expect(await settle(a!.build.place(FLOOR, at(400.7, 0.4, -0.5, 0.01)))).toEqual([{ ok: true }]);
        expect(base(world)).toContain('20 @ 400,0,0 with 4');
        const no = async (key: string, pose: BuildFrame) => (await settle(a!.build.place(key, pose)))[0];
        expect(await no(WALL, at(0, 900, 0))).toEqual({ ok: false, reason: 'no-fit' });
        expect(await no(FLOOR, at(2000, 700, 0))).toEqual({ ok: false, reason: 'no-fit' });
        expect(await no(FLOOR, { position: { x: 2000, y: 0, z: 0 }, rotation: q.axis('x', 0.5) })).toEqual({ ok: false, reason: 'no-fit' });
        expect(await no(FLOOR, at(NaN, 0, 0))).toEqual({ ok: false, reason: 'no-fit' });
        expect(await no('roof.esprefab', at(2000, 0, 0))).toEqual({ ok: false, reason: 'unknown-piece' });
        expect(pieces(world)).toHaveLength(2);
    });

    it('asks the game before it builds or takes down, and tells it after', async () => {
        const said: string[] = [];
        const { clients: [a, b], world, settle } = await game(2, {
            canPlace: (player, { pose }) => { said.push(`${player} may?`); return pose.position.x < 1000; },
            canRemove: (player) => player === 1,
            onPlaced: (_piece, player) => { said.push(`${player} built`); },
        });
        expect(await settle(a!.build.place(FLOOR, at(2000, 0, 0)))).toEqual([{ ok: false, reason: 'not-allowed' }]);
        expect(await settle(a!.build.place(FLOOR, at(0, 0, 0)))).toEqual([{ ok: true }]);
        expect(said).toEqual([`${a!.id} may?`, `${a!.id} may?`, `${a!.id} built`]);
        const [mine, theirs] = [pieces(a!.app.world)[0]!, pieces(b!.app.world)[0]!];
        expect(await settle(b!.build.remove(theirs))).toEqual([{ ok: false, reason: 'not-allowed' }]);
        expect(await settle(a!.build.remove(mine))).toEqual([{ ok: true }]);
        expect([pieces(world), pieces(a!.app.world), pieces(b!.app.world)]).toEqual([[], [], []]);
        expect(await settle(a!.build.remove(mine))).toEqual([{ ok: false, reason: 'gone' }]);
    });

    it('opens the sockets of a piece\'s neighbours when it goes', async () => {
        const { clients: [a], world, settle } = await game(1);
        await settle(a!.build.place(FLOOR, at(0, 0, 0)));
        await settle(a!.build.place(FLOOR, at(400, 0, 0)));
        const far = pieces(a!.app.world).find((e) => pieceFrame(a!.app.world, e).position.x > 200)!;
        await settle(a!.build.remove(far));
        expect(builtSockets(world).map((s) => s.link)).toEqual([0, 0, 0, 0]);
    });

    it('fits a wall to the base it was aimed at, though that has moved since', async () => {
        const { clients: [a], world, server, step } = await game(1);
        const ship = world.spawn('ship');
        world.insert(ship, Transform, { position: { x: 3000, y: 800, z: 0 }, rotation: q.axis('y', 0.7) });
        world.insert(ship, Replicated, { owner: 0, archetype: '' });
        const entity = world.spawn();
        server['catalog_'].builder(FLOOR)(world, entity);
        world.insert(entity, Replicated, { owner: 0, archetype: FLOOR });
        world.setParent(entity, ship);
        await step();

        const mine = a!.app.world, floor = pieces(mine)[0]!;
        mine.ensureTransformsComposed();
        const edge = socketsOf(mine, floor)[2]!;
        const pose = mateFrame(WALL_FOOT, composeFrame(pieceFrame(mine, floor), edge));
        const asked = a!.build.place(WALL, pose, floor);
        world.update(ship, Transform, (t) => { t.position = { x: 3900, y: 860, z: 400 }; t.rotation = q.axis('y', 1.9); });
        await step();
        expect(await asked).toEqual({ ok: true });

        world.ensureTransformsComposed();
        const put = pieces(world).find((e) => e !== entity)!;
        expect(world.get(put, Parent).entity).toBe(ship);
        const here = composeFrame(pieceFrame(world, entity), socketsOf(world, entity)[2]!).position;
        const there = composeFrame(pieceFrame(world, put), socketsOf(world, put)[0]!).position;
        expect(Math.hypot(here.x - there.x, here.y - there.y, here.z - there.z)).toBeLessThan(0.1);
        expect(base(mine)).toEqual(base(world));
    });

    it('says a request is lost when there is nobody to ask', async () => {
        const { world } = open();
        const lost = { ok: false, reason: 'lost' };
        const silent = (sent: boolean, patience?: number) => new BuildClient(world, { message: () => sent, onMessage: () => () => {} }, patience);
        expect(await silent(false).place(FLOOR, at(0, 0, 0))).toEqual(lost);
        expect(await silent(true, 0.02).place(FLOOR, at(0, 0, 0))).toEqual(lost);
        const left = silent(true), waiting = left.place(FLOOR, at(0, 0, 0));
        left.dispose();
        expect(await waiting).toEqual(lost);
    });

    /** The ground a machine keeps clear, by the ids its plants thin out by. */
    const keeping = (world: World) => {
        const zones = new Zones();
        cleanups.push(keepPieceZones(world, () => zones));
        return () => {
            syncBuildIndex(world);
            syncPieceZones(world);
            return [...zones.all()].map((z) => `${z.id} at ${Math.round(z.shape.x)},${Math.round(z.shape.z)}`).sort();
        };
    };

    it('clears the same ground for everyone, turned pieces and all, and gives it back', async () => {
        const { clients: [a, b], world, settle, step } = await game();
        const [host, mine, theirs] = [keeping(world), keeping(a!.app.world), keeping(b!.app.world)];
        await settle(a!.build.place(FLOOR, at(0, 0, 0)));
        await settle(a!.build.place(FLOOR, at(400, 0, 0, Math.PI)));
        await settle(a!.build.place(FLOOR, at(0, 0, 400, Math.PI / 2)));
        expect(host().map((z) => z.split(' at ')[1])).toEqual(['0,0', '0,400', '400,0']);
        expect([mine(), theirs()]).toEqual([host(), host()]);

        // One goes, and in the same step another takes its place.
        const stood = (x: number, z: number) => pieces(world).find((e) => { const { position: p } = pieceFrame(world, e); return Math.hypot(p.x - x, p.z - z) < 1; })!;
        const first = stood(0, 0), second = stood(400, 0);
        world.update(first, Transform, (t) => { t.position = { x: 400, y: 0, z: 0 }; t.rotation = q.axis('y', Math.PI); });
        world.update(second, Transform, (t) => { t.position.x = -900; });
        await step();
        expect(host()).toHaveLength(3);
        expect([mine(), theirs()]).toEqual([host(), host()]);

        for (const piece of pieces(world)) world.despawn(piece);
        await step();
        expect([host(), mine(), theirs()]).toEqual([[], [], []]);
    });

    it('clears the ground of a base that stood before the world was there', async () => {
        const { clients: [a], world, settle } = await game(1);
        await settle(a!.build.place(FLOOR, at(0, 0, 0)));
        let zones: Zones | null = null;
        const stop = keepPieceZones(world, () => zones);
        syncPieceZones(world);
        zones = new Zones();
        syncPieceZones(world);
        expect([...zones.all()]).toHaveLength(1);
        stop();
        expect([...zones.all()]).toHaveLength(0);
    });

    it('waits for physics rather than building blind', async () => {
        const { clients: [a], settle } = await game(1, { queries: () => null });
        expect(await settle(a!.build.place(FLOOR, at(0, 0, 0)))).toEqual([{ ok: false, reason: 'not-ready' }]);
    });

    it('stands again after a restart as it was saved', async () => {
        const store = new MemoryStore();
        const before = await game(1, { onPlaced: (piece) => { before.world.insert(piece, Persistent, { key: '' }); } });
        await before.settle(before.clients[0]!.build.place(FLOOR, at(0, 0, 0)));
        await before.settle(before.clients[0]!.build.place(FLOOR, at(400, 0, 0)));
        await new WorldPersistence({ store, schema: 1 }).flush(before.world);

        const after = await game(1);
        const catalog = after.server['catalog_'];
        const saved = new WorldPersistence({ store, schema: 1, build: (world, entity, archetype) => catalog.builder(archetype)(world, entity) });
        expect(await saved.restore(after.world)).toBe(2);
        after.server.adopt();
        await after.step();
        expect(base(after.world)).toEqual(base(before.world));
        expect(base(after.clients[0]!.app.world)).toEqual(base(before.world));
        expect(builtSockets(after.world).filter((s) => s.link)).toHaveLength(2);
        expect(await after.settle(after.clients[0]!.build.place(FLOOR, at(400, 0, 0)))).toEqual([{ ok: false, reason: 'blocked' }]);
    });
});
