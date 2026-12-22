// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  physics3d-body-sync-wasm.test.ts
 * @brief The solver's bodies after following what changed are the ones a first look at the same world would make.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { TweenAPI, TweenTarget } from '../src/animation/Tween';
import type { App } from '../src/app/app';
import { Disabled, Transform } from '../src/ecs/component';
import { World } from '../src/ecs/world';
import { q } from '../src/math/quat';
import { BodySync3D, type BodyMap } from '../src/physics3d/BodySync3D';
import { BoxCollider3D, CharacterController3D, RigidBody3D, SphereCollider3D } from '../src/physics3d/Physics3DComponents';
import type { Physics3DWasmModule } from '../src/physics3d/Physics3DModule';
import { Physics3DQueries } from '../src/physics3d/Physics3DQueries';
import type { Entity, Vec3 } from '../src/types';
import type { CppRegistry, ESEngineModule } from '../src/wasm';
import { HAS_WASM, loadWasmModule, WASM_DIR } from './helpers/loadWasm';

const PPU = 100;
const NONE = 0 as Entity;

/** A solver that only remembers what it was given. */
function recorder() {
    const held = new Map<number, { entity: number; shape: string; kind: number; pose: number[] }>();
    let next = 1;
    const calls = { add: 0, place: 0, remove: 0 };
    const add = (shape: string, at: number) => (entity: number, ...args: number[]) => {
        calls.add++;
        held.set(next, { entity, shape, kind: args[at + 7]!, pose: args.slice(at, at + 7) });
        return next++;
    };
    const module = {
        _physics3d_addBox: add('box', 3), _physics3d_addSphere: add('sphere', 1),
        _physics3d_removeBody: (id: number) => { calls.remove++; held.delete(id); },
        _physics3d_setTransform: (id: number, ...pose: number[]) => { calls.place++; held.get(id)!.pose = pose; },
        _physics3d_setMass: () => {}, _physics3d_removeJoint: () => {},
    } as unknown as Physics3DWasmModule;
    /** A dynamic body is the solver's once made, so only what the world still places is told. */
    const told = () => [...held.values()].map((b) => `${b.entity} ${b.shape} ${b.kind} ${b.kind === 2 ? '' : b.pose.map((v) => v.toFixed(4)).join()}`).sort();
    return { module, held, calls, told };
}

describe.skipIf(!HAS_WASM)('bodies that follow the world', () => {
    let core: ESEngineModule;
    const worlds: World[] = [];
    beforeAll(async () => { core = await loadWasmModule(); });
    afterEach(() => { for (const world of worlds.splice(0)) world.disconnectCpp(); vi.restoreAllMocks(); });

    function scene() {
        const world = new World(), registry = new core.Registry() as unknown as CppRegistry;
        world.connectCpp(registry, core);
        worlds.push(world);
        const app = { world } as App;
        const solver = recorder(), bodies: BodyMap = new Map();
        const sync = new BodySync3D(app, solver.module, bodies, new Map(), PPU);
        const spawn = (position: Vec3, parent = NONE): Entity => {
            const e = world.spawn();
            world.insert(e, Transform, { position });
            if (parent) world.setParent(e, parent);
            return e;
        };
        const firstLook = () => {
            const other = recorder(), fresh = new BodySync3D(app, other.module, new Map(), new Map(), PPU);
            fresh.sync(); fresh.dispose();
            return other.told();
        };
        return { world, registry, app, solver, bodies, sync, spawn, firstLook };
    }

    it('answers as a first look does, through a long run of edits', () => {
        const { world, sync, solver, spawn, firstLook } = scene();
        let seed = 11;
        const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        const at = (): Vec3 => ({ x: rand() * 4000, y: rand() * 400, z: rand() * 4000 });
        const pick = <T>(list: T[]): T => list[Math.floor(rand() * list.length)]!;
        const roots = [0, 1, 2].map(() => spawn(at()));
        const make = (): Entity => {
            const e = spawn(at(), rand() < 0.6 ? pick(roots) : NONE);
            if (rand() < 0.5) world.insert(e, BoxCollider3D); else world.insert(e, SphereCollider3D);
            if (rand() < 0.4) world.insert(e, RigidBody3D, { bodyType: Math.floor(rand() * 3) });
            return e;
        };
        const all = Array.from({ length: 80 }, make);
        const toggle = (e: Entity, def: Parameters<World['insert']>[1]) => { if (world.has(e, def)) world.remove(e, def); else world.insert(e, def); };
        const holds = new Map<Entity, symbol>();
        const steps: Record<string, () => void> = {
            'a new collider': () => { all.push(make()); },
            'one gone': () => { world.despawn(all.splice(Math.floor(rand() * all.length), 1)[0]!); },
            'one moved': () => { world.update(pick(all), Transform, (t) => { t.position = at(); }); },
            'a root moved': () => { world.update(pick(roots), Transform, (t) => { t.position = at(); t.rotation = q.axis('y', rand() * 6); }); },
            'one under another root': () => { world.setParent(pick(all), rand() < 0.3 ? NONE : pick(roots)); },
            'a root gains or loses a body of its own': () => { toggle(pick(roots), RigidBody3D); },
            'a body gained or lost': () => { toggle(pick(all), RigidBody3D); },
            'a body switched off or on': () => {
                const e = pick(all);
                if (world.has(e, RigidBody3D)) world.update(e, RigidBody3D, (b) => { b.enabled = !b.enabled; });
            },
            'a root switched off or on': () => { toggle(pick(roots), Disabled); },
            'a character': () => { toggle(pick(all), CharacterController3D); },
            'one held back, as a streamed cell is, or let in': () => {
                const e = pick(all), hold = holds.get(e) ?? Symbol();
                world.setEntityActivityHeld(e, hold, !holds.has(e));
                if (!holds.delete(e)) holds.set(e, hold);
            },
        };
        for (let i = 0; i < 300; i++) {
            const did = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => { const what = pick(Object.keys(steps)); steps[what]!(); return what; });
            for (let k = all.length - 1; k >= 0; k--) if (!world.valid(all[k]!)) all.splice(k, 1);
            sync.sync();
            expect(solver.told(), `${i}: ${did.join(', ')}`).toEqual(firstLook());
        }
        sync.dispose();
    });

    it('asks nothing of a resting base', () => {
        const { world, sync, solver, spawn } = scene();
        for (let i = 0; i < 200; i++) world.insert(spawn({ x: i * 100, y: 0, z: 0 }), BoxCollider3D);
        const other = spawn({ x: 0, y: 0, z: 0 });
        sync.sync();
        expect(solver.held.size).toBe(200);
        world.update(other, Transform, (t) => { t.position.x = 5; });
        const get = vi.spyOn(world, 'get');
        sync.sync();
        expect(get.mock.calls.filter(([e]) => e !== other)).toEqual([]);
        expect(solver.calls).toEqual({ add: 200, place: 0, remove: 0 });
        sync.dispose();
    });

    it('composes what was hung elsewhere again, and not the world', () => {
        const { world, sync, solver, spawn, bodies } = scene();
        const holder = spawn({ x: 1000, y: 0, z: 0 }), wall = spawn({ x: 100, y: 0, z: 0 });
        world.insert(wall, BoxCollider3D);
        sync.sync();
        const everything = vi.spyOn(world, 'invalidateTransformComposition');
        world.setParent(wall, holder);
        sync.sync();
        expect(everything).not.toHaveBeenCalled();
        expect(solver.held.get(bodies.get(wall)!)!.pose[0]).toBeCloseTo(1100 / PPU);
        sync.dispose();
    });

    it('follows a move no script wrote', () => {
        const { world, registry, sync, solver, spawn } = scene();
        const e = spawn({ x: 100, y: 0, z: 0 });
        world.insert(e, BoxCollider3D);
        sync.sync();
        const tween = new TweenAPI(core, registry);
        tween.to(e, TweenTarget.PositionX, 100, 700, 1);
        tween.update(1);
        sync.sync();
        expect([...solver.held.values()][0]!.pose[0]).toBeCloseTo(7);
        sync.dispose();
    });

    it('catches up after a pause without keeping records during it', () => {
        const { world, sync, solver, spawn, firstLook } = scene();
        const a = spawn({ x: 0, y: 0, z: 0 });
        world.insert(a, BoxCollider3D);
        sync.sync();
        sync.pause();
        world.update(a, Transform, (t) => { t.position.x = 300; });
        world.insert(spawn({ x: 900, y: 0, z: 0 }), SphereCollider3D);
        expect(world.bufferedWriteRows(Transform)).toBe(0);
        sync.sync();
        expect(solver.told()).toEqual(firstLook());
        sync.dispose();
    });

    for (const backend of ['physics3d', 'physics3d-physx']) {
        it.skipIf(!existsSync(resolve(WASM_DIR, `${backend}.wasm`)))(`${backend}: finds what was set down a moment ago, before any step`, async () => {
            const { default: factory } = await import(/* @vite-ignore */ resolve(WASM_DIR, `${backend}.js`));
            const module = await factory({ wasmBinary: readFileSync(resolve(WASM_DIR, `${backend}.wasm`)) }) as Physics3DWasmModule;
            module._physics3d_init(0, -9.81, 0, 1024);
            const { world, app, spawn } = scene(), bodies: BodyMap = new Map();
            const sync = new BodySync3D(app, module, bodies, new Map(), PPU);
            const physics = new Physics3DQueries(module, PPU, new Map(), bodies, undefined, undefined, null, () => sync.sync());
            const touching = () => physics.overlapBox({ x: 100, y: 0, z: 0 }, { x: 40, y: 40, z: 40 }).map((h) => h.entity);
            const wall = spawn({ x: 100, y: 0, z: 0 });
            world.insert(wall, BoxCollider3D, { halfExtents: { x: 50, y: 50, z: 50 } });
            expect(touching()).toEqual([]);
            physics.syncBodies();
            expect(touching()).toEqual([wall]);
            world.update(wall, Transform, (t) => { t.position.x = 900; });
            physics.syncBodies();
            expect(touching()).toEqual([]);
            world.update(wall, Transform, (t) => { t.position.x = 100; });
            physics.syncBodies();
            expect(touching()).toEqual([wall]);
            world.despawn(wall);
            physics.syncBodies();
            expect(touching()).toEqual([]);
            sync.dispose();
            module._physics3d_shutdown();
        });
    }
});
