// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  build-index.test.ts
 * @brief Asking the grid about a place answers what reading every built piece answers, whatever happened to the base.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { World } from '../src/ecs/world';
import { Transform } from '../src/ecs/component';
import { BuildGhost, BuildPiece, BuildSocket, builtSockets, linkPiece, socketsNear, type BuildSocketData, type BuiltSocket } from '../src/gameplay/building';
import { q } from '../src/math/quat';
import type { Entity, Vec3 } from '../src/types';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule } from './helpers/loadWasm';

const NONE = 0 as Entity;
const SIDES: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

describe.skipIf(!HAS_WASM)('the grid of built pieces', () => {
    let module: ESEngineModule;
    beforeAll(async () => { module = await loadWasmModule(); });

    function makeWorld(): World {
        const world = new World();
        world.connectCpp(new module.Registry() as unknown as CppRegistry, module);
        return world;
    }

    function child(world: World, parent: Entity, position: Vec3, turn = 0): Entity {
        const e = world.spawn();
        world.insert(e, Transform, { position, rotation: q.axis('y', turn) });
        world.setParent(e, parent);
        return e;
    }

    /** A floor with a socket on each side; one of them hangs under a plain entity in between. */
    function floor(world: World, at: Vec3, parent = NONE, size = 4): { piece: Entity; sockets: Entity[]; arm: Entity } {
        const piece = world.spawn();
        world.insert(piece, Transform, { position: at });
        world.insert(piece, BuildPiece, { size: { x: size, y: 0.2, z: size }, centre: { x: 0, y: 0, z: 0 }, inset: 0.01 });
        const arm = child(world, piece, { x: size / 4, y: 0, z: 0 });
        const sockets = SIDES.map(([x, z], i) => {
            const s = i === 0 ? child(world, arm, { x: size / 4, y: 0, z: 0 }, Math.atan2(x, z)) : child(world, piece, { x: x * size / 2, y: 0, z: z * size / 2 }, Math.atan2(x, z));
            world.insert(s, BuildSocket, { kind: 'edge', mates: 'edge' });
            return s;
        });
        if (parent) world.setParent(piece, parent);
        return { piece, sockets, arm };
    }

    const told = (sockets: BuiltSocket[]) => sockets
        .map((s) => `${s.socket}/${s.piece}/${s.link}@${[s.position.x, s.position.y, s.position.z].map((v) => v.toFixed(3)).join()}`).sort();

    function agree(world: World, points: Vec3[], reach: number, what: string): void {
        world.ensureTransformsComposed();
        for (const p of points) {
            const all = builtSockets(world).filter((s) => Math.hypot(s.position.x - p.x, s.position.y - p.y, s.position.z - p.z) <= reach);
            expect(told(socketsNear(world, p, reach)), `${what} at ${p.x},${p.y},${p.z}`).toEqual(told(all));
        }
    }

    it('answers as reading every piece does, through a long run of edits', () => {
        const world = makeWorld();
        let seed = 7;
        const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        const at = (spread: number): Vec3 => ({ x: (rand() - 0.5) * spread, y: (rand() - 0.5) * 8, z: (rand() - 0.5) * spread });
        const ships = [0, 1].map(() => {
            const e = world.spawn();
            world.insert(e, Transform, { position: at(60), rotation: q.axis('y', rand() * 6), scale: { x: 1.5, y: 1, z: 0.8 } });
            return e;
        });
        const parents = [NONE, NONE, ...ships];
        const pick = <T>(list: T[]): T => list[Math.floor(rand() * list.length)]!;
        const floors = Array.from({ length: 60 }, () => floor(world, at(80), pick(parents)));
        const steps: Record<string, () => void> = {
            'a new piece': () => { floors.push(floor(world, at(80), pick(parents))); },
            'a much larger piece': () => { floors.push(floor(world, at(80), pick(parents), 4 + rand() * 20)); },
            'a removed piece': () => { world.despawn(floors.splice(Math.floor(rand() * floors.length), 1)[0]!.piece); },
            'a moved piece': () => { world.update(pick(floors).piece, Transform, (t) => { t.position = at(80); }); },
            'a turned ship': () => { world.update(pick(ships), Transform, (t) => { t.position = at(60); t.rotation = q.axis('y', rand() * 6); }); },
            'a piece changing ship': () => { world.setParent(pick(floors).piece, pick(parents)); },
            'a moved socket': () => { world.update(pick(pick(floors).sockets.filter((s) => world.valid(s))), Transform, (t) => { t.position = { x: rand() * 3, y: 0, z: rand() * 3 }; }); },
            'an arm moved to another piece': () => { world.setParent(pick(floors).arm, pick(floors).piece); },
            'a renamed kind': () => { world.update(pick(pick(floors).sockets.filter((s) => world.valid(s))), BuildSocket, (s: BuildSocketData) => { s.kind = pick(['edge', 'roof']); }); },
            'a ghost': () => {
                const piece = pick(floors).piece;
                if (world.has(piece, BuildGhost)) world.remove(piece, BuildGhost); else world.insert(piece, BuildGhost);
            },
            'a piece put inside another': () => {
                const arm = pick(floors).arm;
                if (world.has(arm, BuildPiece)) world.remove(arm, BuildPiece); else world.insert(arm, BuildPiece, { size: { x: 1, y: 1, z: 1 }, centre: { x: 0, y: 0, z: 0 } });
            },
        };
        for (let i = 0; i < 400; i++) {
            const what = pick(Object.keys(steps));
            steps[what]!();
            // An arm that hung under a removed piece went with it.
            for (let f = floors.length - 1; f >= 0; f--) if (!world.valid(floors[f]!.arm)) floors.splice(f, 1);
            agree(world, [at(80), at(80)], 2 + rand() * 12, `${i}: ${what}`);
        }
        world.disconnectCpp();
    });

    it('reads a base only once a ship it stands on has moved', () => {
        const world = makeWorld();
        const ship = world.spawn();
        world.insert(ship, Transform);
        const { piece } = floor(world, { x: 100, y: 0, z: 0 }, ship);
        agree(world, [{ x: 102, y: 0, z: 0 }], 3, 'at rest');
        world.update(ship, Transform, (t) => { t.position = { x: 5000, y: 0, z: 0 }; });
        world.ensureTransformsComposed();
        expect(socketsNear(world, { x: 102, y: 0, z: 0 }, 3)).toEqual([]);
        const there = socketsNear(world, { x: 5102, y: 0, z: 0 }, 3);
        expect(there.length).toBeGreaterThan(0);
        expect(there.every((s) => s.piece === piece)).toBe(true);
        world.disconnectCpp();
    });

    it('starts over when the world is given another core', () => {
        const world = makeWorld();
        floor(world, { x: 0, y: 0, z: 0 });
        expect(socketsNear(world, { x: 0, y: 0, z: 0 }, 3)).toHaveLength(4);
        world.disconnectCpp();
        world.connectCpp(new module.Registry() as unknown as CppRegistry, module);
        expect(socketsNear(world, { x: 0, y: 0, z: 0 }, 3)).toEqual([]);
        floor(world, { x: 9, y: 0, z: 0 });
        expect(socketsNear(world, { x: 9, y: 0, z: 0 }, 3)).toHaveLength(4);
        world.disconnectCpp();
    });

    it('joins a piece to what it lands beside', () => {
        const world = makeWorld();
        const a = floor(world, { x: 0, y: 0, z: 0 }), b = floor(world, { x: 4, y: 0, z: 0 });
        expect(linkPiece(world, b.piece, 0.1)).toBe(1);
        expect(world.get(a.sockets[0]!, BuildSocket).link).toBe(b.sockets[1]);
        expect(world.get(b.sockets[1]!, BuildSocket).link).toBe(a.sockets[0]);
        world.disconnectCpp();
    });
});
